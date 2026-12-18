import { EMBEDDING_BATCH_SIZE, EMBEDDING_DIMENSIONS, FLOAT4_MAX } from "../config/indexing.config.js";
import { MAX_OLLAMA_ANSWER_BYTES, MAX_REPORTED_TOKENS, OLLAMA_BASE_URL } from "../config/ollama.config.js";
import { MalformedModelAnswerError } from "../utils/malformedModelAnswerError.util.js";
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

interface OllamaRequest {
    method: "GET" | "POST";
    path: string;
    // sent as JSON; a GET has none
    body?: unknown;
}

// The text of an error answer to a GET shown in the message: 200 characters, read from at most 800 bytes. slice(0, 200) counts
// UTF-16 code units, and a unit takes at most 3 bytes in UTF-8 (a character of 4 bytes is 2 units), so 600 bytes would be
// enough for 200 units and 800 leaves room.
const ERROR_DETAIL_MAX_CHARACTERS = 200;
const ERROR_BODY_MAX_BYTES = 4 * ERROR_DETAIL_MAX_CHARACTERS;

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

// Sends one request to Ollama and returns its JSON body. Expected failures are errors with messages that are safe to
// show: RequestCancelledError when the caller's signal aborted (also one that was aborted before the call, which sends
// nothing), ModelUnavailableError (503) when Ollama cannot be reached or its answer is cut in the middle of the body (the
// caller may retry later), ModelTimeoutError (504) when it does not answer in time. A non-OK answer is a plain Error: it
// means a model or version mismatch that retrying will not fix, and a body that arrives whole and is not JSON is a
// MalformedModelAnswerError, which is a plain Error too.
//
// The body is never read without a limit. A Content-Length over MAX_OLLAMA_ANSWER_BYTES is refused before reading; a body
// without one (chunked) is read as a stream and cut when it passes the limit. Both are a MalformedModelAnswerError whose
// message has no text of the body. The body of a non-OK answer is read only for a GET, at most 800 bytes (the 200 characters
// shown, at up to 4 bytes each); that of a POST is cancelled unread.
const requestOllama = async ({ method, path, body }: OllamaRequest, { timeoutMs, signal }: RequestOptions): Promise<unknown> => {
    if (signal?.aborted) {
        throw new RequestCancelledError();
    }

    const timeout = AbortSignal.timeout(timeoutMs);

    try {
        // A redirect is not followed: a model server that redirects is misconfigured or has been taken over, and
        // following it would send the request to an address nobody chose. A 3xx answer is not OK, so it is handled
        // below like any other error answer.
        const response = await fetch(`${OLLAMA_BASE_URL}${path}`, {
            method,
            signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
            redirect: "manual",
            ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
        });

        if (!response.ok) {
            if (method === "GET") {
                // the text of an error answer is shown only for a GET: the answer to a POST may quote what was sent
                const { text } = await readLimitedText(response.body, ERROR_BODY_MAX_BYTES);
                throw new Error(`Ollama answered HTTP ${response.status}: ${text.slice(0, ERROR_DETAIL_MAX_CHARACTERS)}`);
            }

            // the body is not read, and the connection is let go
            await cancelBody(response.body);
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

    // an integer from 0 to what an integer column holds: it is stored as it is, and a bigger one is the model server's fault
    if (typeof promptTokens !== "number" || !Number.isSafeInteger(promptTokens) || promptTokens < 0 || promptTokens > MAX_REPORTED_TOKENS) {
        throw new MalformedModelAnswerError("Ollama must return the number of tokens it embedded");
    }

    return { embeddings: vectors, promptTokens };
};
