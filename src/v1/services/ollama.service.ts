import { ANSWER_NUM_CTX, ANSWER_SEED, ANSWER_THINK, STRUCTURED_ANSWER_FORMAT } from "../config/answers.config.js";
import { EMBEDDING_BATCH_SIZE, EMBEDDING_DIMENSIONS, FLOAT4_MAX } from "../config/indexing.config.js";
import { MAX_OLLAMA_ANSWER_BYTES, MAX_REPORTED_DURATION_NS, MAX_REPORTED_TOKENS, OLLAMA_BASE_URL } from "../config/ollama.config.js";
import type { ChatMessage, ChatResult } from "../types/answers.type.js";
import { MalformedModelAnswerError } from "../utils/malformedModelAnswerError.util.js";
import { ModelContextOverflowError } from "../utils/modelContextOverflowError.util.js";
import { ModelTimeoutError } from "../utils/modelTimeoutError.util.js";
import { ModelUnavailableError } from "../utils/modelUnavailableError.util.js";
import { readLimitedText } from "../utils/readLimitedText.util.js";
import { RequestCancelledError } from "../utils/requestCancelledError.util.js";

// The wrapper every Ollama call goes through: nothing else in the API calls fetch with the model server's address.

interface RequestOptions {
    // gives up after this long
    timeoutMs: number;
    // the caller gives up when this signal aborts (the request is dropped, and the model server stops working on it)
    signal?: AbortSignal;
}

interface EmbedResult {
    // one vector per input text, in the order of the inputs
    embeddings: number[][];
    // the tokens Ollama counted in the inputs (prompt_eval_count)
    promptTokens: number;
}

interface ChatRequestOptions extends RequestOptions {
    // the two settings of a question that go to the model
    temperature: number;
    maxTokens: number;
    // makes Ollama return valid JSON (structured mode only)
    format?: typeof STRUCTURED_ANSWER_FORMAT;
}

interface OllamaRequest {
    method: "GET" | "POST";
    path: string;
    // sent as JSON; a GET has none
    body?: unknown;
    // for a chat only: the body of a 400 is looked at, to tell a prompt that does not fit the context from another refusal
    detectsContextOverflow?: boolean;
}

// The text of an error answer to a GET shown in the message: 200 characters, read from at most 800 bytes. slice(0, 200) counts
// UTF-16 code units, and a unit takes at most 3 bytes in UTF-8 (a character of 4 bytes is 2 units), so 600 bytes would be
// enough for 200 units and 800 leaves room.
const ERROR_DETAIL_MAX_CHARACTERS = 200;
const ERROR_BODY_MAX_BYTES = 4 * ERROR_DETAIL_MAX_CHARACTERS;

// How long the body of a chat's 400 is waited for (it is read to at most ERROR_BODY_MAX_BYTES), and what Ollama writes in it
// when the prompt does not fit the context
const ERROR_BODY_DEADLINE_MS = 1000;
const CONTEXT_OVERFLOW_TEXT = /context size/i;

// The same message for a declared length over the limit and for a body cut at it; it never has text of the body
const OVER_LIMIT_MESSAGE = `Ollama answered with a body larger than ${MAX_OLLAMA_ANSWER_BYTES} bytes`;

// Lets go of a body that is not read to its end. A body that fails to close changes nothing about the answer, which is already
// known, so the failure is ignored.
const cancelBody = async (body: ReadableStream<Uint8Array> | null): Promise<void> => {
    try {
        await body?.cancel();
    } catch {
        // the answer is already decided: a connection that does not close cleanly is not a reason to change it
    }
};

const isModelList = (value: unknown): value is { models: { name: string }[] } =>
    typeof value === "object" && value !== null
    && "models" in value && Array.isArray(value.models)
    && value.models.every((model: unknown) => typeof model === "object" && model !== null && "name" in model && typeof model.name === "string");

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

// an integer from 0 to what an integer column holds: it is stored as it is, and a bigger one is the model server's fault
const isTokenCount = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_REPORTED_TOKENS;

// a time as Ollama writes it: whole nanoseconds, up to what the timing columns take
const isDuration = (value: unknown): value is number =>
    typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= MAX_REPORTED_DURATION_NS;

// milliseconds with two decimals
const toMilliseconds = (nanoseconds: number): number => Math.round(nanoseconds / 10_000) / 100;

// whether the body of an error answer is a JSON object whose text `error` says that the context size is not enough
const saysContextOverflow = (text: string): boolean => {
    try {
        const body: unknown = JSON.parse(text);

        return isRecord(body) && typeof body.error === "string" && CONTEXT_OVERFLOW_TEXT.test(body.error);
    } catch {
        return false;
    }
};

// Sends one request to Ollama and returns its JSON body. Expected failures are errors with messages that are safe to
// show: RequestCancelledError when the caller's signal aborted (also one that was aborted before the call, which sends
// nothing), ModelUnavailableError (503) when Ollama cannot be reached or its answer is cut in the middle of the body (the
// caller may retry later), ModelTimeoutError (504) when it does not answer in time. A non-OK answer is a plain Error: it
// means a model or version mismatch that retrying will not fix, and a body that arrives whole and is not JSON is a
// MalformedModelAnswerError, which is a plain Error too.
//
// The body is never read without a limit. A Content-Length over MAX_OLLAMA_ANSWER_BYTES is refused before reading; a body
// without one (chunked) is read as a stream and cut when it passes the limit. Both are a MalformedModelAnswerError whose
// message has no text of the body. The body of a non-OK answer is shown only for a GET, at most 800 bytes (the 200 characters
// shown, at up to 4 bytes each); that of a POST is cancelled unread, with one bounded exception: the 400 of a chat
// (detectsContextOverflow) is read, at most 800 bytes and for at most ERROR_BODY_DEADLINE_MS, and only to know whether it is a
// ModelContextOverflowError. Nothing of its text goes into an error, a log or a response.
const requestOllama = async ({ method, path, body, detectsContextOverflow }: OllamaRequest, { timeoutMs, signal }: RequestOptions): Promise<unknown> => {
    if (signal?.aborted) {
        throw new RequestCancelledError();
    }

    const timeout = AbortSignal.timeout(timeoutMs);
    // gives up on the body of an error answer: cancel() cannot stop a body that a reader holds, so fetch's own signal does
    const errorBodyDeadline = new AbortController();
    const signals = [timeout, errorBodyDeadline.signal, ...(signal ? [signal] : [])];

    // throws ModelContextOverflowError when the answer's body says so; a body that is too large, too slow or cut says nothing
    const rejectContextOverflow = async (response: Response): Promise<void> => {
        const timer = setTimeout(() => errorBodyDeadline.abort(), ERROR_BODY_DEADLINE_MS);

        try {
            const { text, overLimit } = await readLimitedText(response.body, ERROR_BODY_MAX_BYTES);

            if (!overLimit && saysContextOverflow(text)) {
                throw new ModelContextOverflowError();
            }
        } catch (error) {
            // the caller's abort and the call's timeout keep their own errors; any other failure to read is the timer above or
            // a connection cut in the middle, and the answer stays the 400 it was
            if (error instanceof ModelContextOverflowError || signal?.aborted || timeout.aborted) {
                throw error;
            }
        } finally {
            clearTimeout(timer);
        }
    };

    try {
        // A redirect is not followed: a model server that redirects is misconfigured or has been taken over, and
        // following it would send the request to an address nobody chose. A 3xx answer is not OK, so it is handled
        // below like any other error answer.
        const response = await fetch(`${OLLAMA_BASE_URL}${path}`, {
            method,
            signal: AbortSignal.any(signals),
            redirect: "manual",
            ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
        });

        if (!response.ok) {
            if (method === "GET") {
                // the text of an error answer is shown only for a GET: the answer to a POST may quote what was sent
                const { text } = await readLimitedText(response.body, ERROR_BODY_MAX_BYTES);
                throw new Error(`Ollama answered HTTP ${response.status}: ${text.slice(0, ERROR_DETAIL_MAX_CHARACTERS)}`);
            }

            if (detectsContextOverflow && response.status === 400) {
                await rejectContextOverflow(response);
            } else {
                // the body is not read, and the connection is let go
                await cancelBody(response.body);
            }

            throw new Error(`Ollama answered HTTP ${response.status}`);
        }

        // a declared length over the limit is refused before a byte is read (a length that is not plain digits is ignored, and
        // the stream below is cut at the limit all the same). With a Content-Encoding the header is the compressed size, so this
        // is only an early refusal: the real guard is the count of the stream below, which is over decompressed bytes.
        const declaredLength = response.headers.get("Content-Length");

        if (declaredLength !== null && /^\d+$/.test(declaredLength) && Number(declaredLength) > MAX_OLLAMA_ANSWER_BYTES) {
            await cancelBody(response.body);
            throw new MalformedModelAnswerError(OVER_LIMIT_MESSAGE);
        }

        try {
            const { text, overLimit } = await readLimitedText(response.body, MAX_OLLAMA_ANSWER_BYTES);

            if (overLimit) {
                throw new MalformedModelAnswerError(OVER_LIMIT_MESSAGE);
            }

            const parsed: unknown = JSON.parse(text);

            return parsed;
        } catch (error) {
            // These two come first, before the abort and timeout check. The answer was already read to the point where it is
            // known to be wrong (over the limit, or whole and not JSON), and a timeout or an abort that arrives afterwards (while
            // the body is being cancelled, say) must not turn it into a 504 or a cancel. An abort or timeout during the read
            // makes read() reject, so it never yields overLimit or a cut text that parses as a SyntaxError: this order cannot
            // hide one.
            // An answer that is too large is wrong, not a connection that failed: retrying it would only repeat it.
            if (error instanceof MalformedModelAnswerError) {
                throw error;
            }

            // only a body that arrived whole and is not JSON is an answer that is wrong; a body that could not be read to
            // its end (the connection closed in the middle) is the connection failing, like one that never opened
            if (error instanceof SyntaxError) {
                throw new MalformedModelAnswerError("Ollama answered with a body that is not JSON");
            }

            // a read cut short by the timeout or the caller is handled below
            if (signal?.aborted || timeout.aborted) {
                throw error;
            }

            throw new ModelUnavailableError();
        }
    } catch (error) {
        // an answer already found wrong stays so, even if the timeout or the caller's abort came while it was being let go
        if (error instanceof MalformedModelAnswerError) {
            throw error;
        }

        if (signal?.aborted) {
            throw new RequestCancelledError();
        }

        if (timeout.aborted) {
            throw new ModelTimeoutError();
        }

        // fetch rejects with a TypeError when the connection fails; anything else is not a connection problem
        if (error instanceof TypeError) {
            throw new ModelUnavailableError();
        }

        throw error;
    }
};

// The names of the models installed in Ollama (GET /api/tags), exactly as Ollama writes them, tag included
// ("qwen3.5:4b"). An answer of another shape is a plain Error, for the same reason as a non-OK one.
export const listInstalledModelsService = async (options: RequestOptions): Promise<string[]> => {
    const models = await listInstalledModelDigestsService(options);

    return models.map((model) => model.name);
};

// The same list with the digest Ollama reports for each model (decision D2 of layer 5): the evaluation harness records it at the
// start and the end of a sweep, to see whether a model was pulled again in the middle of it. A model whose entry has no digest, or
// one that is not text, has a digest of null. Failures are the same as listInstalledModelsService's.
export const listInstalledModelDigestsService = async (options: RequestOptions): Promise<{ name: string; digest: string | null }[]> => {
    const body = await requestOllama({ method: "GET", path: "/api/tags" }, options);

    if (!isModelList(body)) {
        throw new Error("Ollama must return a list of models, each with a name");
    }

    return body.models.map((model) => ({ name: model.name, digest: "digest" in model && typeof model.digest === "string" ? model.digest : null }));
};

const isVector = (value: unknown): value is number[] =>
    Array.isArray(value)
    && value.length === EMBEDDING_DIMENSIONS
    // pgvector stores float4: a number beyond its range (Infinity included) would be refused by the database, which is the
    // model's fault and not the database's
    && value.every((item: unknown) => typeof item === "number" && Number.isFinite(item) && Math.abs(item) <= FLOAT4_MAX)
    // a vector of zeros has no direction: cosine similarity with it is undefined, and it means the model failed
    && value.some((item: number) => item !== 0);

// Embeds texts (POST /api/embed), with the whole text of each input: truncate is false, so an input longer than the
// model's window is an error answer and never a silently shortened vector. Returns one vector of 1024 numbers per text,
// in order, and the token count Ollama reported, so the caller can store it. An answer that does not have exactly that
// shape is a MalformedModelAnswerError.
export const embedTextsService = async (model: string, texts: string[], options: RequestOptions): Promise<EmbedResult> => {
    // MAX_OLLAMA_ANSWER_BYTES is sized for the answer to one batch: more texts than a batch would make a legitimate answer
    // larger than the limit, so it is refused before anything is sent. A caller that breaks this is a bug, not an input.
    if (texts.length > EMBEDDING_BATCH_SIZE) {
        throw new Error(`embedTextsService takes at most ${EMBEDDING_BATCH_SIZE} texts at a time`);
    }

    const body = await requestOllama({ method: "POST", path: "/api/embed", body: { model, input: texts, truncate: false } }, options);

    if (typeof body !== "object" || body === null || !("embeddings" in body) || !Array.isArray(body.embeddings)) {
        throw new MalformedModelAnswerError("Ollama must return a list of embeddings");
    }

    if (body.embeddings.length !== texts.length) {
        throw new MalformedModelAnswerError(`Ollama returned ${body.embeddings.length} embeddings for ${texts.length} texts`);
    }

    const vectors: unknown[] = body.embeddings;

    if (!vectors.every(isVector)) {
        throw new MalformedModelAnswerError(`Ollama must return vectors of ${EMBEDDING_DIMENSIONS} numbers, none of them all zeros`);
    }

    const promptTokens = "prompt_eval_count" in body ? body.prompt_eval_count : undefined;

    if (!isTokenCount(promptTokens)) {
        throw new MalformedModelAnswerError("Ollama must return the number of tokens it embedded");
    }

    return { embeddings: vectors, promptTokens };
};

// Asks the model (POST /api/chat) and returns its whole answer at once, with its token counts, why it stopped and its times,
// so the caller can store them. The request is the evaluated one: thinking off, a fixed seed and context size, and no tools.
// truncate and shift are false, so a prompt that does not fit in the context is an error answer and never a silently cut one.
// message.thinking is never read. An answer that does not have exactly that shape is a MalformedModelAnswerError, whose
// message has nothing of the answer. That error answer for a prompt that does not fit is a ModelContextOverflowError (400).
export const chatService = async (model: string, messages: ChatMessage[], options: ChatRequestOptions): Promise<ChatResult> => {
    const body = await requestOllama({
        method: "POST",
        path: "/api/chat",
        detectsContextOverflow: true,
        body: {
            model,
            messages,
            stream: false,
            think: ANSWER_THINK,
            options: { temperature: options.temperature, seed: ANSWER_SEED, num_ctx: ANSWER_NUM_CTX, num_predict: options.maxTokens },
            truncate: false,
            shift: false,
            ...(options.format === undefined ? {} : { format: options.format })
        }
    }, options);

    if (!isRecord(body) || !isRecord(body.message) || typeof body.message.content !== "string") {
        throw new MalformedModelAnswerError("Ollama must return a message with its content");
    }

    const content = body.message.content.trim();

    if (content === "") {
        throw new MalformedModelAnswerError("Ollama returned no answer text");
    }

    const { done, done_reason: finishReason, prompt_eval_count: promptTokens, eval_count: evalTokens } = body;

    if (done !== true || (finishReason !== "stop" && finishReason !== "length")) {
        throw new MalformedModelAnswerError("Ollama did not finish the answer");
    }

    if (!isTokenCount(promptTokens) || !isTokenCount(evalTokens)) {
        throw new MalformedModelAnswerError("Ollama must return the number of tokens of the chat");
    }

    const { load_duration: load, prompt_eval_duration: promptEval, eval_duration: evaluation } = body;

    if (!isDuration(load) || !isDuration(promptEval) || !isDuration(evaluation)) {
        throw new MalformedModelAnswerError("Ollama must return the times of the chat");
    }

    return {
        content,
        promptTokens,
        evalTokens,
        finishReason,
        loadMs: toMilliseconds(load),
        promptMs: toMilliseconds(promptEval),
        evalMs: toMilliseconds(evaluation)
    };
};

// Loads the model into Ollama's memory without generating anything (a chat with no messages), with the context size of an
// answer, because another one would make Ollama load the model again. The answer to a load has no counts and no times.
export const loadChatModelService = async (model: string, options: RequestOptions): Promise<void> => {
    const body = await requestOllama({
        method: "POST",
        path: "/api/chat",
        body: { model, messages: [], stream: false, think: ANSWER_THINK, options: { seed: ANSWER_SEED, num_ctx: ANSWER_NUM_CTX } }
    }, options);

    if (!isRecord(body) || body.done !== true || body.done_reason !== "load") {
        throw new MalformedModelAnswerError("Ollama did not confirm that it loaded the model");
    }
};
