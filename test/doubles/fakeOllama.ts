import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

// A fake Ollama: a real HTTP server on a free port of this computer, so the code under test runs its real
// fetch and timeout logic. Tests choose what each path answers with respond(path, handler).
//
// A handler receives the request, the response and the body the request carried (already read: the JSON it holds, the
// text when it is not JSON, null when there was none), so it can answer according to what it was sent.
export type FakeOllamaHandler = (req: IncomingMessage, res: ServerResponse, body: unknown) => void;

export interface FakeOllamaRequest {
    method: string;
    path: string;
    // the JSON the request carried; its text when that is not JSON; null when the request had no body
    body: unknown;
}

export interface FakeOllama {
    // base URL to put in OLLAMA_BASE_URL, without a trailing slash
    url: string;
    // every request received, in order, recorded before its handler runs
    requests: FakeOllamaRequest[];
    // replaces what a path answers with; paths without a handler answer 404
    respond: (path: string, handler: FakeOllamaHandler) => void;
    // stops the server and closes every connection, also the ones a handler left open
    close: () => Promise<void>;
}

// A model of the list: its name, and optionally the digest Ollama reports for it (the hash of its files).
export type FakeModel = string | { name: string; digest?: string };

// Ready: the models Ollama reports as installed (GET /api/tags). A model given as a plain name has no digest in the answer; one
// given as { name, digest } has it.
export const modelList = (models: FakeModel[]): FakeOllamaHandler => (req, res) => {
    const entries = models.map((model) => (typeof model === "string" ? { name: model } : model.digest === undefined ? { name: model.name } : { name: model.name, digest: model.digest }));

    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ models: entries }));
};

// An HTTP 200 with the given JSON value as its body, for answers of an unexpected shape.
export const jsonBody = (body: unknown): FakeOllamaHandler => (req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
};

// An error status with an empty body, such as a 500 while the models load.
export const httpError = (status = 500): FakeOllamaHandler => (req, res) => {
    res.writeHead(status).end();
};

// An HTTP 200 whose body is not JSON.
export const malformedBody: FakeOllamaHandler = (req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" }).end("<html>not json</html>");
};

// Accepts the request and never answers, like a model server that hangs.
export const neverAnswer: FakeOllamaHandler = () => {};

// A redirect to another address, like a model server behind a proxy that moved.
export const redirectTo = (location: string, status = 302): FakeOllamaHandler => (req, res) => {
    res.writeHead(status, { Location: location }).end();
};

// Closes the connection without answering, like a server that crashes mid-request.
export const dropConnection: FakeOllamaHandler = (req) => {
    req.socket.destroy();
};

// Sends the status and the start of a body that claims to be much longer, then closes the connection: a server that
// crashes or loses its connection in the middle of an answer. The caller gets its response, and fails reading the body.
// The length it claims, 300000 bytes, is under the limit on what Ollama may answer (MAX_OLLAMA_ANSWER_BYTES, 479296): a length
// over it would be refused from the header, before the body is read, and this is the answer that is cut in the middle of the body.
export const cutResponse: FakeOllamaHandler = (req, res) => {
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "300000" });
    // closed once the bytes have left, so the caller sees a body that stops and not a connection that never opened
    res.write("{\"embeddings\": [[0.1, 0.2, ", () => req.socket.destroy());
};

export interface HeldRequest {
    handler: FakeOllamaHandler;
    // resolves when a request reaches the handler
    arrived: Promise<void>;
    // resolves when the caller hangs up (an aborted fetch, a closed socket) before the double has answered
    closed: Promise<void>;
}

// Accepts the request, never answers, and tells the test when the request arrived and when the caller gave up on it:
// the way to see that an abort really reaches the model server.
export const holdRequest = (): HeldRequest => {
    let markArrived: () => void = () => {};
    let markClosed: () => void = () => {};
    const arrived = new Promise<void>((resolve) => {
        markArrived = resolve;
    });
    const closed = new Promise<void>((resolve) => {
        markClosed = resolve;
    });

    return {
        handler: (req, res) => {
            markArrived();
            res.on("close", markClosed);
        },
        arrived,
        closed
    };
};

// ---- Answers whose body has a size or a shape of its own (the byte limit on what Ollama answers) ----
//
// The writers below respect backpressure (they wait for "drain" before writing more), stop at a fixed ceiling and ignore the
// errors of a caller that hung up, so a caller that reads without a limit waits for the end until its timeout instead of
// filling the memory of the test process.

const CHUNK_BYTES = 64 * 1024;

// A text the answers of this section put at the start of the padding they add. A test that sends a body too large to be read
// asserts that this text is nowhere in the error: an error must not repeat what the model server sent.
export const PAD_MARKER = "PAD-MARKER-9f2c41";

// an answer to a caller that closed the connection is not an error of the double
const ignoreHangup = (req: IncomingMessage, res: ServerResponse): void => {
    res.on("error", () => {});
    req.socket.on("error", () => {});
};

const hungUp = (res: ServerResponse): boolean => res.destroyed || (res.socket?.destroyed ?? true);

const waitForDrain = (res: ServerResponse): Promise<void> =>
    new Promise<void>((resolve) => {
        if (hungUp(res)) {
            resolve();
            return;
        }

        const done = (): void => {
            res.off("drain", done);
            res.off("close", done);
            resolve();
        };

        res.once("drain", done);
        res.once("close", done);
    });

// writes the data in chunks, waiting for the caller to take each one; false when the caller hung up before the end
const writeInChunks = async (res: ServerResponse, data: Buffer): Promise<boolean> => {
    for (let offset = 0; offset < data.length; offset += CHUNK_BYTES) {
        if (hungUp(res)) {
            return false;
        }

        if (!res.write(data.subarray(offset, offset + CHUNK_BYTES))) {
            await waitForDrain(res);
        }
    }

    return !hungUp(res);
};

// a handler that tells the test when its request arrived and when the caller hung up on it
const heldWith = (answer: FakeOllamaHandler): HeldRequest => {
    let markArrived: () => void = () => {};
    let markClosed: () => void = () => {};
    const arrived = new Promise<void>((resolve) => {
        markArrived = resolve;
    });
    const closed = new Promise<void>((resolve) => {
        markClosed = resolve;
    });

    return {
        handler: (req, res, body) => {
            markArrived();
            res.on("close", markClosed);
            answer(req, res, body);
        },
        arrived,
        closed
    };
};

export interface SizedBodyOptions {
    // true: the answer declares its length (Content-Length, the way Ollama answers when it has the whole body at hand);
    // false: it is sent in chunks with no length, the way a streamed body is
    contentLength?: boolean;
    // 200 unless the test says otherwise
    status?: number;
}

// An answer whose body is exactly this text, chunked or with its exact Content-Length, written in 64 KiB pieces so that a body of
// megabytes does not need a socket buffer of its own.
export const sizedBody = (text: string, { contentLength = false, status = 200 }: SizedBodyOptions = {}): FakeOllamaHandler => (req, res) => {
    ignoreHangup(req, res);
    const data = Buffer.from(text, "utf8");

    res.writeHead(status, contentLength ? { "Content-Type": "application/json", "Content-Length": String(data.length) } : { "Content-Type": "application/json" });

    void (async () => {
        if (await writeInChunks(res, data)) {
            res.end();
        }
    })();
};

// Declares a body of `declared` bytes, sends only the prefix and then waits for ever: the answer of a caller that must refuse the
// body from its header, and does not wait for the bytes. closed tells when the caller hung up.
export const declaredLengthThenHold = (declared: number, prefix: string): HeldRequest =>
    heldWith((req, res) => {
        ignoreHangup(req, res);
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": String(declared) });
        res.write(prefix);
    });

// A gzip-compressed body (Content-Encoding: gzip) of this text, with the Content-Length of the compressed bytes: a few KB that
// inflate to megabytes. fetch inflates it, so the caller sees the text.
export const gzipBody = (text: string): FakeOllamaHandler => (req, res) => {
    const compressed = gzipSync(Buffer.from(text, "utf8"));

    res.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": "gzip", "Content-Length": String(compressed.length) }).end(compressed);
};

export interface EndlessBodyOptions {
    // stops writing after this many bytes, and then holds the connection open without ending the body
    ceilingBytes: number;
    status?: number;
    // what the body starts with; `a` until the ceiling after it
    prefix?: string;
}

// An answer with no Content-Length and a body that never ends: the prefix and then `a` up to the ceiling, then silence with the
// connection open. A caller with no limit waits for the end until its timeout; one that reads at most a few bytes and cancels
// makes `closed` resolve.
export const endlessBody = ({ ceilingBytes, status = 200, prefix = "{\"pad\":\"" }: EndlessBodyOptions): HeldRequest =>
    heldWith((req, res) => {
        ignoreHangup(req, res);
        res.writeHead(status, { "Content-Type": "application/json" });

        void (async () => {
            const filler = Buffer.alloc(CHUNK_BYTES, "a");
            let sent = Buffer.byteLength(prefix);

            if (!res.write(prefix)) {
                await waitForDrain(res);
            }

            while (sent < ceilingBytes && !hungUp(res)) {
                const chunk = filler.subarray(0, Math.min(CHUNK_BYTES, ceilingBytes - sent));

                if (!res.write(chunk)) {
                    await waitForDrain(res);
                }

                sent += chunk.length;
            }
        })();
    });

// The body one byte per write, with a pause between the writes: a multibyte character arrives split in pieces.
export const trickleBody = (text: string, { pauseMs = 2 }: { pauseMs?: number } = {}): FakeOllamaHandler => (req, res) => {
    ignoreHangup(req, res);
    res.writeHead(200, { "Content-Type": "application/json" });

    void (async () => {
        for (const byte of Buffer.from(text, "utf8")) {
            if (hungUp(res)) {
                return;
            }

            res.write(Buffer.from([byte]));
            await new Promise((resolve) => setTimeout(resolve, pauseMs));
        }

        res.end();
    })();
};

// The status and the start of a chunked body (no length), and then nothing, with the connection open: an answer that stalls in the
// middle. closed tells when the caller hung up.
export const bodyThenSilence = (prefix: string, { status = 200 }: { status?: number } = {}): HeldRequest =>
    heldWith((req, res) => {
        ignoreHangup(req, res);
        res.writeHead(status, { "Content-Type": "application/json" });
        res.write(prefix);
    });

// The start of a chunked body (no length), and then the connection is closed: like cutResponse, for an answer that did not declare
// its length.
export const chunkedCut = (prefix: string): FakeOllamaHandler => (req, res) => {
    ignoreHangup(req, res);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.write(prefix, () => req.socket.destroy());
};

// What the double calls the embedding of a text: always 1024 numbers (or the dimensions asked for), none of them zero
// unless the test asks for a zero vector, and the same numbers for the same text.
export const EMBEDDING_DIMENSIONS = 1024;

export const fakeVectorFor = (text: string, dimensions = EMBEDDING_DIMENSIONS): number[] => {
    const seed = [...text].reduce((sum, character) => sum + (character.codePointAt(0) ?? 0), 0);
    return Array.from({ length: dimensions }, (_, index) => ((seed + index) % 97) / 97 + 0.01);
};

// The first numbers of a vector, then zeros up to the dimensions: padVector([3, 4]) is (3, 4, 0, 0, ...). Integer vectors like this
// have exact cosine similarities (a question (1, 0, ...) and a chunk (3, 4, 0, ...) give exactly 0.6), so a test can put a score
// right on a threshold.
export const padVector = (head: number[], dimensions = EMBEDDING_DIMENSIONS): number[] => {
    if (head.length > dimensions) {
        throw new Error(`a vector of ${head.length} numbers does not fit in ${dimensions} dimensions`);
    }

    return [...head, ...new Array<number>(dimensions - head.length).fill(0)];
};

// The token count the double reports for one text: a quarter of its length, at least 1. A request reports the sum.
export const fakeTokenCount = (text: string): number => Math.max(1, Math.ceil(text.length / 4));

export interface EmbeddingsOptions {
    // vectors of this length instead of 1024
    dimensions?: number;
    // every number of every vector is 0
    zeroVector?: boolean;
    // the answer has no prompt_eval_count
    omitTokenCount?: boolean;
    // the answer reports this prompt_eval_count instead of the sum of fakeTokenCount of the inputs, for a count that is out of range
    promptTokens?: number;
    // the first number of every vector is this value instead of the usual one, for a number a float4 cannot hold
    firstValue?: number;
    // the vector of each text that is a key, padded with zeros to the dimensions; any other text gets the usual vector
    vectors?: Record<string, number[]>;
    // runs after the request arrived and before the answer is sent, for a test that changes the database in the middle of a batch
    beforeAnswer?: (input: string[]) => Promise<void> | void;
    // adds a `pad` field (it starts with PAD_MARKER) so that the whole body is this many bytes: a well-shaped answer that is far too
    // large. The body stays valid JSON, and the vectors are the usual ones.
    padToBytes?: number;
    // sends the body in chunks with no Content-Length; an answer with padToBytes declares its exact length unless this is true
    chunked?: boolean;
}

// The embed endpoint (POST /api/embed): one deterministic vector per input and a prompt_eval_count that is the sum of
// fakeTokenCount of the inputs.
export const embeddings = (options: EmbeddingsOptions = {}): FakeOllamaHandler => (req, res, body) => {
    const input = typeof body === "object" && body !== null && "input" in body && Array.isArray(body.input) ? (body.input as string[]) : null;

    if (input === null) {
        res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "input must be a list of texts" }));
        return;
    }

    const model = typeof body === "object" && body !== null && "model" in body ? body.model : undefined;

    void (async () => {
        await options.beforeAnswer?.(input);

        const dimensions = options.dimensions ?? EMBEDDING_DIMENSIONS;
        const vectors = input.map((text) => {
            const mapped = options.vectors !== undefined && Object.hasOwn(options.vectors, text) ? padVector(options.vectors[text], dimensions) : undefined;
            const vector = mapped ?? (options.zeroVector ? new Array<number>(dimensions).fill(0) : fakeVectorFor(text, dimensions));

            if (options.firstValue !== undefined) {
                vector[0] = options.firstValue;
            }

            return vector;
        });
        const answer: Record<string, unknown> = { model, embeddings: vectors };

        if (!options.omitTokenCount) {
            answer.prompt_eval_count = options.promptTokens ?? input.reduce((sum, text) => sum + fakeTokenCount(text), 0);
        }

        if (options.padToBytes !== undefined) {
            const withoutPad = Buffer.byteLength(JSON.stringify({ ...answer, pad: "" }));

            const padLength = Math.max(PAD_MARKER.length, options.padToBytes - withoutPad);

            answer.pad = PAD_MARKER + "p".repeat(padLength - PAD_MARKER.length);
        }

        if (options.padToBytes !== undefined || options.chunked) {
            sizedBody(JSON.stringify(answer), { contentLength: !options.chunked })(req, res, body);
            return;
        }

        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(answer));
    })();
};

// The embed endpoint with chosen vectors: the vector in the map for each text that is a key (padded with zeros to 1024
// numbers), and the usual one for any other text. The token count is the usual one.
export const embeddingsFor = (vectors: Record<string, number[]>, options: EmbeddingsOptions = {}): FakeOllamaHandler =>
    embeddings({ ...options, vectors });

// The body of a chat request, as far as the double reads it. The whole body is in fake.requests.
export interface FakeChatRequest {
    model?: unknown;
    messages: { role: string; content: string }[];
    [field: string]: unknown;
}

// The times of a chat answer, in nanoseconds, under the names Ollama gives them.
export interface FakeChatDurations {
    total_duration?: number;
    load_duration?: number;
    prompt_eval_duration?: number;
    eval_duration?: number;
}

export interface ChatOptions {
    // the content of the answer, or what to say according to the request
    content?: string | ((body: FakeChatRequest) => string);
    // the answer reports this prompt_eval_count instead of the sum of fakeTokenCount of the message contents
    promptTokens?: number;
    // the answer reports this eval_count instead of fakeTokenCount of the content
    evalTokens?: number;
    // done_reason, "stop" unless the test says otherwise
    doneReason?: string;
    // done, true unless the test says otherwise
    done?: boolean;
    // top-level fields left out of the answer
    omit?: string[];
    // a message.thinking next to the content, as a model that thinks sends it
    thinking?: string;
    // some of the times of the answer
    durationsNs?: FakeChatDurations;
    // runs after the request arrived and before the answer is sent
    beforeAnswer?: (body: FakeChatRequest) => Promise<void> | void;
    // as in embeddings: a `pad` field (it starts with PAD_MARKER) so that the whole body is this many bytes
    padToBytes?: number;
    // sends the body in chunks with no Content-Length; an answer with padToBytes declares its exact length unless this is true
    chunked?: boolean;
}

export const CHAT_CONTENT = "The answer [F1].";

const DEFAULT_CHAT_DURATIONS: Required<FakeChatDurations> = {
    total_duration: 1_500_000_000,
    load_duration: 5_000_000,
    prompt_eval_duration: 200_000_000,
    eval_duration: 900_000_000
};

const isChatRequest = (body: unknown): body is FakeChatRequest =>
    typeof body === "object" && body !== null && "messages" in body && Array.isArray(body.messages);

// The chat endpoint (POST /api/chat, stream false). An empty list of messages is answered the way Ollama answers a request
// that only loads the model: an empty content, done_reason "load", and no counts or durations.
export const chat = (options: ChatOptions = {}): FakeOllamaHandler => (req, res, body) => {
    if (!isChatRequest(body)) {
        res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "messages must be a list" }));
        return;
    }

    void (async () => {
        await options.beforeAnswer?.(body);

        const head = { model: body.model, created_at: "2026-01-01T00:00:00.000000Z" };

        if (body.messages.length === 0) {
            res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ ...head, message: { role: "assistant", content: "" }, done: true, done_reason: "load" }));
            return;
        }

        const content = typeof options.content === "function" ? options.content(body) : options.content ?? CHAT_CONTENT;
        const durations = { ...DEFAULT_CHAT_DURATIONS, ...options.durationsNs };
        const answer: Record<string, unknown> = {
            ...head,
            message: { role: "assistant", content, ...(options.thinking === undefined ? {} : { thinking: options.thinking }) },
            done: options.done ?? true,
            done_reason: options.doneReason ?? "stop",
            total_duration: durations.total_duration,
            load_duration: durations.load_duration,
            prompt_eval_count: options.promptTokens ?? body.messages.reduce((sum, message) => sum + fakeTokenCount(message.content), 0),
            prompt_eval_duration: durations.prompt_eval_duration,
            eval_count: options.evalTokens ?? fakeTokenCount(content),
            eval_duration: durations.eval_duration
        };

        for (const field of options.omit ?? []) {
            delete answer[field];
        }

        if (options.padToBytes !== undefined) {
            const withoutPad = Buffer.byteLength(JSON.stringify({ ...answer, pad: "" }));
            const padLength = Math.max(PAD_MARKER.length, options.padToBytes - withoutPad);

            answer.pad = PAD_MARKER + "p".repeat(padLength - PAD_MARKER.length);
        }

        if (options.padToBytes !== undefined || options.chunked) {
            sizedBody(JSON.stringify(answer), { contentLength: !options.chunked })(req, res, body);
            return;
        }

        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(answer));
    })();
};

// Waits until the double has received this many requests to the path (or more), failing instead of waiting for ever.
export const waitForRequests = async (fake: FakeOllama, path: string, count: number, timeoutMs = 10_000): Promise<void> => {
    const deadline = Date.now() + timeoutMs;

    while (fake.requests.filter((request) => request.path === path).length < count) {
        if (Date.now() > deadline) {
            throw new Error(`the fake Ollama did not receive ${count} request(s) to ${path} within ${timeoutMs} ms; it got ${fake.requests.length} in all`);
        }

        await new Promise((resolve) => setTimeout(resolve, 20));
    }
};

const parseBody = (raw: string): unknown => {
    if (raw === "") {
        return null;
    }

    try {
        return JSON.parse(raw) as unknown;
    } catch {
        return raw;
    }
};

export const startFakeOllama = async (): Promise<FakeOllama> => {
    const handlers = new Map<string, FakeOllamaHandler>();
    const requests: FakeOllamaRequest[] = [];

    const server = createServer((req, res) => {
        // the path exactly as received, without the query string: new URL() would read "//api/tags" as a host
        const path = (req.url ?? "/").split("?")[0];
        const parts: Buffer[] = [];

        req.on("data", (chunk: Buffer) => parts.push(chunk));
        req.on("error", () => {});
        req.on("end", () => {
            const body = parseBody(Buffer.concat(parts).toString("utf8"));
            requests.push({ method: req.method ?? "GET", path, body });

            const handler = handlers.get(path);

            if (!handler) {
                res.writeHead(404, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "not found" }));
                return;
            }

            handler(req, res, body);
        });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    return {
        url: `http://127.0.0.1:${port}`,
        requests,
        respond: (path, handler) => {
            handlers.set(path, handler);
        },
        close: () => new Promise<void>((resolve) => {
            server.close(() => resolve());
            // a handler that never answers keeps its connection open, and close() would wait for it
            server.closeAllConnections();
        })
    };
};
