import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { PAD_MARKER, bodyThenSilence, chat, cutResponse, dropConnection, holdRequest, httpError, jsonBody, neverAnswer, redirectTo, sizedBody, startFakeOllama } from "../doubles/fakeOllama.js";
import type { ChatOptions, FakeOllamaHandler, HeldRequest } from "../doubles/fakeOllama.js";

// The fake answers on a free port of this computer; the base URL is read when the service loads, so it is set first.
const fake = await startFakeOllama();
// a second server, where the first one sends redirects: it must never receive a request
const redirectTarget = await startFakeOllama();
process.env.OLLAMA_BASE_URL = fake.url;

const service = await import("../../src/v1/services/ollama.service.js");
const { AppError } = await import("../../src/v1/utils/appError.util.js");
const { ModelUnavailableError } = await import("../../src/v1/utils/modelUnavailableError.util.js");
const { RequestCancelledError } = await import("../../src/v1/utils/requestCancelledError.util.js");
const { MalformedModelAnswerError } = await import("../../src/v1/utils/malformedModelAnswerError.util.js");
const { MAX_OLLAMA_ANSWER_BYTES: cap } = await import("../../src/v1/config/ollama.config.js");

after(async () => {
    await fake.close();
    await redirectTarget.close();
});

const MODEL = "qwen3.5:4b";

const MESSAGES = [
    { role: "system" as const, content: "Answer briefly." },
    { role: "user" as const, content: "{\"question\":\"Where is the lighthouse?\",\"fragments\":[]}" }
];

const BODY_MARKER = "BODY-MARKER-7c1d";

interface Options {
    temperature?: number;
    maxTokens?: number;
    format?: "json";
    timeoutMs?: number;
    signal?: AbortSignal;
}

// Not async on purpose: while chatService does not exist this throws where it is called, so no assert.rejects can take the
// failure for the error it expects.
const callChat = ({ temperature = 0, maxTokens = 1024, format, timeoutMs = 2000, signal }: Options = {}) => {
    assert.equal(typeof service.chatService, "function", "chatService is not exported by ollama.service.ts yet");

    return service.chatService(MODEL, MESSAGES, {
        temperature,
        maxTokens,
        timeoutMs,
        ...(format === undefined ? {} : { format }),
        ...(signal === undefined ? {} : { signal })
    });
};

const chatRequests = () => fake.requests.filter((request) => request.path === "/api/chat");

const isPlainError = (error: unknown): boolean => error instanceof Error && !(error instanceof AppError);

const failureOf = async (promise: Promise<unknown>): Promise<unknown> => {
    try {
        await promise;
    } catch (error) {
        return error;
    }

    return assert.fail("Missing expected rejection: the call returned an answer");
};

const describeError = (error: unknown): string => (error instanceof Error ? `${error.name}: ${error.message}` : String(error));

const closedWithin = async (held: HeldRequest, milliseconds: number): Promise<void> => {
    let timer: NodeJS.Timeout | undefined;

    try {
        await Promise.race([
            held.closed,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error(`the double did not see the caller hang up within ${milliseconds} ms`)), milliseconds);
            })
        ]);
    } finally {
        clearTimeout(timer);
    }
};

// an answer with the right shape, for a test to damage one part of; the marker is what an error must not repeat
const goodAnswer = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    model: BODY_MARKER,
    created_at: "2026-01-01T00:00:00Z",
    message: { role: "assistant", content: `${BODY_MARKER} the answer [F1].` },
    done: true,
    done_reason: "stop",
    total_duration: 2_000_000_000,
    load_duration: 5_000_000,
    prompt_eval_count: 40,
    prompt_eval_duration: 100_000_000,
    eval_count: 8,
    eval_duration: 300_000_000,
    ...overrides
});

const without = (field: string): Record<string, unknown> => {
    const answer = goodAnswer();
    delete answer[field];

    return answer;
};

// loadChatModelService (layer 6, decision D8): an empty chat that loads the model with the fixed options of an answer, so the first
// question does not wait for the load and no other context size makes Ollama load the model again. Not async on purpose, as
// callChat below.
const callLoad = ({ timeoutMs = 2000, signal }: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<void> => {
    const load = (service as Record<string, unknown>).loadChatModelService;

    assert.equal(typeof load, "function", "loadChatModelService is not exported by ollama.service.ts yet");

    return (load as (model: string, options: { timeoutMs: number; signal?: AbortSignal }) => Promise<void>)(MODEL, { timeoutMs, ...(signal === undefined ? {} : { signal }) });
};

// Ollama's answer to a load: no counts and no durations
const loadAnswer = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    model: BODY_MARKER,
    created_at: "2026-01-01T00:00:00Z",
    message: { role: "assistant", content: "" },
    done: true,
    done_reason: "load",
    ...overrides
});

describe("loadChatModelService", () => {
    it("sends POST /api/chat with the model, no messages and the fixed values of an answer: seed 42, num_ctx 8192, think false, no format, tools or keep_alive", { timeout: 5000 }, async () => {
        fake.requests.splice(0);
        fake.respond("/api/chat", chat());

        assert.equal(await callLoad(), undefined, "it accepts done true with done_reason load, with no counts or durations");

        assert.deepEqual(fake.requests.map((entry) => [entry.method, entry.path]), [["POST", "/api/chat"]]);
        const body = fake.requests[0].body as Record<string, unknown> & { options: Record<string, unknown> };
        assert.equal(body.model, MODEL);
        assert.deepEqual(body.messages, []);
        assert.equal(body.stream, false);
        assert.equal(body.think, false);
        assert.deepEqual([body.options.seed, body.options.num_ctx], [42, 8192]);
        assert.deepEqual(Object.keys(body).filter((key) => !["model", "messages", "stream", "think", "options", "truncate", "shift"].includes(key)), []);
    });

    it("refuses as malformed every answer that is not done true with done_reason load, with no word of the body", { timeout: 10_000 }, async () => {
        const wrong: Record<string, FakeOllamaHandler> = {
            "done_reason stop": jsonBody(loadAnswer({ done_reason: "stop" })),
            "no done_reason": jsonBody(loadAnswer({ done_reason: undefined })),
            "done false": jsonBody(loadAnswer({ done: false })),
            "done missing": jsonBody(loadAnswer({ done: undefined })),
            "done a text": jsonBody(loadAnswer({ done: "true" })),
            "null": jsonBody(null),
            "not JSON": sizedBody(`<html>${BODY_MARKER}</html>`)
        };

        for (const [label, handler] of Object.entries(wrong)) {
            fake.respond("/api/chat", handler);

            const error = await failureOf(callLoad());

            assert.ok(error instanceof MalformedModelAnswerError, `${label}: ${describeError(error)}`);
            assert.ok(!describeError(error).includes(BODY_MARKER), `${label}: the body is in the message`);
        }
    });

    it("fails like every other call: a 500 is a plain Error and a dropped connection is ModelUnavailableError", { timeout: 10_000 }, async () => {
        fake.respond("/api/chat", httpError(500));
        const refused = await failureOf(callLoad());
        assert.ok(isPlainError(refused), describeError(refused));

        fake.respond("/api/chat", dropConnection);
        const dropped = await failureOf(callLoad());
        assert.ok(dropped instanceof ModelUnavailableError, describeError(dropped));
    });

    it("gives up after its timeoutMs with the 504, and closes the request", { timeout: 10_000 }, async () => {
        const held = holdRequest();
        fake.respond("/api/chat", held.handler);

        const error = await failureOf(callLoad({ timeoutMs: 200 }));

        assert.ok(error instanceof AppError && error.status === 504, describeError(error));
        await closedWithin(held, 5000);
    });

    it("is cancelled by its signal: the model server sees the request closed, and an aborted signal sends nothing", { timeout: 10_000 }, async () => {
        const held = holdRequest();
        fake.respond("/api/chat", held.handler);
        const controller = new AbortController();
        const pending = failureOf(callLoad({ signal: controller.signal, timeoutMs: 8000 }));
        await held.arrived;
        controller.abort();

        assert.ok(await pending instanceof RequestCancelledError);
        await closedWithin(held, 5000);

        fake.requests.splice(0);
        assert.ok(await failureOf(callLoad({ signal: controller.signal })) instanceof RequestCancelledError);
        assert.deepEqual(fake.requests, []);
    });
});

describe("chatService: the request", () => {
    it("sends POST /api/chat with exactly the model, the messages, stream false, think false, the options with seed 42 and num_ctx 8192, truncate false and shift false: no tools, keep_alive or format", { timeout: 5000 }, async () => {
        fake.respond("/api/chat", chat());
        const before = fake.requests.length;

        await callChat({ temperature: 0.35, maxTokens: 77 });

        assert.equal(fake.requests.length, before + 1, "one request");
        assert.deepEqual(fake.requests.at(-1), {
            method: "POST",
            path: "/api/chat",
            body: {
                model: MODEL,
                messages: MESSAGES,
                stream: false,
                think: false,
                options: { temperature: 0.35, seed: 42, num_ctx: 8192, num_predict: 77 },
                truncate: false,
                shift: false
            }
        });
    });

    it("sends format 'json' only when asked", { timeout: 5000 }, async () => {
        fake.respond("/api/chat", chat());

        await callChat({ format: "json" });
        assert.equal((chatRequests().at(-1)?.body as { format?: string }).format, "json");

        await callChat();
        assert.equal(Object.hasOwn(chatRequests().at(-1)?.body as object, "format"), false);
    });
});

describe("chatService: the answer", () => {
    it("returns the trimmed content, promptTokens, evalTokens, finishReason and the three durations in ms with two decimals, and nothing else", { timeout: 5000 }, async () => {
        fake.respond("/api/chat", chat({
            content: "  \n The pier is closed [F1].  \n",
            promptTokens: 321,
            evalTokens: 12,
            durationsNs: { load_duration: 1_234_567, prompt_eval_duration: 987_654_321, eval_duration: 2_000_004_000 }
        }));

        assert.deepEqual(await callChat(), {
            content: "The pier is closed [F1].",
            promptTokens: 321,
            evalTokens: 12,
            finishReason: "stop",
            loadMs: 1.23,
            promptMs: 987.65,
            evalMs: 2000
        });
    });

    it("accepts done_reason 'length' and reports it", { timeout: 5000 }, async () => {
        fake.respond("/api/chat", chat({ doneReason: "length" }));

        assert.equal((await callChat()).finishReason, "length");
    });

    it("never returns message.thinking", { timeout: 5000 }, async () => {
        fake.respond("/api/chat", chat({ thinking: "THINKING-MARKER", content: "Yes [F1]." }));

        const result = await callChat();

        assert.equal(result.content, "Yes [F1].");
        assert.equal(JSON.stringify(result).includes("THINKING-MARKER"), false);
    });

    it("accepts counts and durations of 0, and counts of 2147483647, the largest an integer column holds", { timeout: 5000 }, async () => {
        fake.respond("/api/chat", jsonBody(goodAnswer({ prompt_eval_count: 0, eval_count: 0, load_duration: 0, prompt_eval_duration: 0, eval_duration: 0 })));
        const zero = await callChat();
        assert.deepEqual([zero.promptTokens, zero.evalTokens, zero.loadMs, zero.promptMs, zero.evalMs], [0, 0, 0, 0, 0]);

        fake.respond("/api/chat", jsonBody(goodAnswer({ prompt_eval_count: 2_147_483_647, eval_count: 2_147_483_647 })));
        const largest = await callChat();
        assert.deepEqual([largest.promptTokens, largest.evalTokens], [2_147_483_647, 2_147_483_647]);
    });

    it("takes the very answer the damaged ones below are made from, so each is refused for what is wrong with it", { timeout: 5000 }, async () => {
        fake.respond("/api/chat", jsonBody(goodAnswer()));

        assert.equal((await callChat()).content, `${BODY_MARKER} the answer [F1].`);
    });
});

describe("chatService: an answer that is not what the API needs", () => {
    const damaged: Record<string, FakeOllamaHandler> = {
        "a body that is not JSON": sizedBody(`<html>${BODY_MARKER}</html>`),
        "an answer that is not an object": jsonBody([BODY_MARKER]),
        "no message": jsonBody({ ...without("message"), note: BODY_MARKER }),
        "a message that is null": jsonBody(goodAnswer({ message: null })),
        "no content": jsonBody(goodAnswer({ message: { role: "assistant", note: BODY_MARKER } })),
        "a content that is not a string": jsonBody(goodAnswer({ message: { role: "assistant", content: [BODY_MARKER] } })),
        "an empty content": jsonBody(goodAnswer({ message: { role: "assistant", content: "" } })),
        "a content that is only whitespace": jsonBody(goodAnswer({ message: { role: "assistant", content: "  \n\t " } })),
        "done false": jsonBody(goodAnswer({ done: false })),
        "no done": jsonBody(without("done")),
        "done written as text": jsonBody(goodAnswer({ done: "true" })),
        "done_reason load": jsonBody(goodAnswer({ done_reason: "load" })),
        "done_reason unload": jsonBody(goodAnswer({ done_reason: "unload" })),
        "no done_reason": jsonBody(without("done_reason"))
    };

    for (const count of ["prompt_eval_count", "eval_count"]) {
        damaged[`no ${count}`] = jsonBody(without(count));
        damaged[`a negative ${count}`] = jsonBody(goodAnswer({ [count]: -1 }));
        damaged[`a fractional ${count}`] = jsonBody(goodAnswer({ [count]: 2.5 }));
        damaged[`a ${count} written as text`] = jsonBody(goodAnswer({ [count]: "7" }));
        damaged[`a ${count} of 2147483648`] = jsonBody(goodAnswer({ [count]: 2 ** 31 }));
    }

    for (const duration of ["load_duration", "prompt_eval_duration", "eval_duration"]) {
        damaged[`no ${duration}`] = jsonBody(without(duration));
        damaged[`a negative ${duration}`] = jsonBody(goodAnswer({ [duration]: -1 }));
        damaged[`a ${duration} written as text`] = jsonBody(goodAnswer({ [duration]: "5" }));
        // the column that stores it takes at most an hour: a longer one is refused where the answer is read
        damaged[`a ${duration} of more than an hour`] = jsonBody(goodAnswer({ [duration]: 3_600_001_000_000 }));
    }

    for (const [label, handler] of Object.entries(damaged)) {
        it(`throws a MalformedModelAnswerError with no word of the body for ${label}`, { timeout: 5000 }, async () => {
            fake.respond("/api/chat", handler);

            const error = await failureOf(callChat());

            assert.ok(error instanceof MalformedModelAnswerError, `expected a MalformedModelAnswerError, got ${describeError(error)}`);
            assert.ok(isPlainError(error));
            assert.equal(error.message.includes(BODY_MARKER), false, "the error repeats nothing of the body");
        });
    }
});

describe("chatService: the limit on the size of the answer", () => {
    for (const chunked of [false, true]) {
        const how = chunked ? "chunked" : "with its Content-Length";

        it(`accepts an answer padded to exactly MAX_OLLAMA_ANSWER_BYTES, ${how}`, { timeout: 10_000 }, async () => {
            fake.respond("/api/chat", chat({ padToBytes: cap, chunked }));

            assert.equal((await callChat({ timeoutMs: 5000 })).content, "The answer [F1].");
        });

        it(`refuses one byte more as malformed, without a word of the body, ${how}`, { timeout: 10_000 }, async () => {
            const options: ChatOptions = { padToBytes: cap + 1, chunked };
            fake.respond("/api/chat", chat(options));

            const error = await failureOf(callChat({ timeoutMs: 5000 }));

            assert.ok(error instanceof MalformedModelAnswerError, `expected a MalformedModelAnswerError, got ${describeError(error)}`);
            assert.match(error.message, /^Ollama answered with a body larger than \d+ bytes$/);
            assert.equal(error.message.includes(PAD_MARKER), false);
        });
    }
});

describe("chatService: when Ollama cannot be used", () => {
    it("throws ModelUnavailableError when the connection drops, before or in the middle of the body", { timeout: 5000 }, async () => {
        for (const handler of [dropConnection, cutResponse]) {
            fake.respond("/api/chat", handler);

            const error = await failureOf(callChat());

            assert.ok(error instanceof ModelUnavailableError, describeError(error));
            assert.ok(!(error instanceof MalformedModelAnswerError));
        }
    });

    it("throws a 504 AppError when Ollama does not answer within the time given", { timeout: 5000 }, async () => {
        fake.respond("/api/chat", neverAnswer);

        const error = await failureOf(callChat({ timeoutMs: 200 }));

        assert.ok(error instanceof AppError && !(error instanceof ModelUnavailableError), describeError(error));
        assert.equal(error.status, 504);
        assert.equal(error.message, "The model server did not answer in time");
    });

    it("throws a plain Error for an error status (400 and 500), without the text of the body", { timeout: 5000 }, async () => {
        for (const status of [400, 500]) {
            fake.respond("/api/chat", sizedBody(`{"error":"${BODY_MARKER}"}`, { status }));

            const error = await failureOf(callChat());

            assert.ok(isPlainError(error) && !(error instanceof MalformedModelAnswerError), describeError(error));
            assert.equal((error as Error).message, `Ollama answered HTTP ${status}`);
        }
    });

    // a chat's 400 is the one error body that is read (see "a 400 that says the prompt does not fit" below)
    it("cancels the body of an error answer of a chat unread, for every status but 400: it hangs up at once on a body held open", { timeout: 10_000 }, async () => {
        for (const status of [404, 413, 422, 500, 503]) {
            const held = bodyThenSilence("{\"error\":\"", { status });
            fake.respond("/api/chat", held.handler);
            const startedAt = Date.now();

            // a timeout of 30 s: only giving up on the body can close the connection
            const error = await failureOf(callChat({ timeoutMs: 30_000 }));

            assert.ok(isPlainError(error), describeError(error));
            assert.ok(Date.now() - startedAt < 800, `status ${status}: it took ${Date.now() - startedAt} ms, so the body was waited for`);
            await closedWithin(held, 2000);
        }
    });

    it("does not follow a redirect: throws a plain Error and the target receives nothing", { timeout: 5000 }, async () => {
        redirectTarget.respond("/api/chat", chat());

        for (const status of [301, 302, 303, 307, 308]) {
            fake.respond("/api/chat", redirectTo(`${redirectTarget.url}/api/chat`, status));

            const error = await failureOf(callChat());

            assert.ok(isPlainError(error), describeError(error));
            assert.deepEqual(redirectTarget.requests, [], `status ${status}: the redirect target was asked`);
        }
    });

    it("throws MalformedModelAnswerError for a 204 with no body at all", { timeout: 5000 }, async () => {
        fake.respond("/api/chat", httpError(204));

        await assert.rejects(callChat(), (error: unknown) => error instanceof MalformedModelAnswerError);
    });
});

// The one bounded exception to "the body of a POST's error answer is cancelled unread" (audit finding F1): a chat's 400 is read,
// at most 800 bytes for at most about 1 s, to tell a prompt that does not fit the context from every other refusal. Nothing of the
// body ever leaves the wrapper.
describe("chatService: a 400 that says the prompt does not fit the context", () => {
    // what Ollama answers, word for word
    const OVERFLOW_TEXT = "request (13518 tokens) exceeds the available context size (8192 tokens), try increasing it";
    const PLAIN_MESSAGE = "Ollama answered HTTP 400";

    // loaded by the tests that need it, so a missing module fails those tests and not the file
    const overflowClass = async () => (await import("../../src/v1/utils/modelContextOverflowError.util.js")).ModelContextOverflowError;

    const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

    const refuseWith = (body: string, status = 400): void => {
        fake.respond("/api/chat", sizedBody(body, { status, contentLength: true }));
    };

    // a body of exactly this many bytes whose error text matches
    const bodyOfBytes = (bytes: number): string => {
        const empty = JSON.stringify({ error: "context size", pad: "" });

        return JSON.stringify({ error: "context size", pad: "x".repeat(bytes - Buffer.byteLength(empty)) });
    };

    const assertPlain400 = (error: unknown, label: string): void => {
        assert.ok(isPlainError(error) && !(error instanceof MalformedModelAnswerError), `${label}: ${describeError(error)}`);
        assert.equal((error as Error).message, PLAIN_MESSAGE, label);
    };

    it("throws ModelContextOverflowError, a 400 AppError with a fixed message naming the four settings to lower and nothing of the body", { timeout: 10_000 }, async () => {
        refuseWith(JSON.stringify({ error: OVERFLOW_TEXT, trace: BODY_MARKER }));
        const first = await failureOf(callChat());
        refuseWith(JSON.stringify({ error: "the prompt is larger than the Context Size" }));
        const second = await failureOf(callChat());
        const ModelContextOverflowError = await overflowClass();

        assert.ok(first instanceof ModelContextOverflowError, describeError(first));
        assert.ok(first instanceof AppError);
        assert.equal(first.status, 400);
        assert.equal(first.name, "ModelContextOverflowError");

        for (const word of [/context/i, /topK/, /neighborWindow/, /chunkSize/, /maxTokens/]) {
            assert.match(first.message, word);
        }

        for (const fromBody of ["13518", BODY_MARKER, "try increasing"]) {
            assert.ok(!`${first.message} ${JSON.stringify(first)} ${first.stack}`.includes(fromBody), `the error holds "${fromBody}" of the body`);
        }

        assert.ok(second instanceof ModelContextOverflowError, `the match ignores case: ${describeError(second)}`);
        assert.equal((second as Error).message, (first as Error).message, "the message is fixed");
    });

    it("reads a body of exactly 800 bytes", { timeout: 10_000 }, async () => {
        refuseWith(bodyOfBytes(800));
        const error = await failureOf(callChat());

        assert.ok(error instanceof (await overflowClass()), describeError(error));
    });

    it("reads a body that arrives in two pieces, a little apart", { timeout: 10_000 }, async () => {
        fake.respond("/api/chat", (req, res) => {
            res.on("error", () => {});
            res.writeHead(400, { "Content-Type": "application/json" });
            res.write("{\"error\":\"exceeds the available context ");
            setTimeout(() => res.end("size\"}"), 150);
        });

        const error = await failureOf(callChat({ timeoutMs: 5000 }));

        assert.ok(error instanceof (await overflowClass()), describeError(error));
    });

    it("keeps the plain Error, with no text of the body, for every other 400 body", { timeout: 10_000 }, async () => {
        const others: Record<string, string> = {
            "another text": JSON.stringify({ error: `${BODY_MARKER}: invalid option` }),
            "context_size, not the two words": JSON.stringify({ error: "context_size is invalid" }),
            "not JSON": `${BODY_MARKER} exceeds the available context size`,
            "a JSON string": JSON.stringify("context size"),
            "a list": JSON.stringify([{ error: "context size" }]),
            "null": "null",
            "no error field": JSON.stringify({ message: "context size" }),
            "error an object": JSON.stringify({ error: { message: "context size" } }),
            "error a list": JSON.stringify({ error: ["context size"] }),
            "empty": ""
        };

        for (const [label, body] of Object.entries(others)) {
            refuseWith(body);
            assertPlain400(await failureOf(callChat()), label);
        }
    });

    it("keeps the plain Error for a body over 800 bytes, also when its first 800 bytes are a matching JSON, declared or chunked", { timeout: 10_000 }, async () => {
        const large: Record<string, string> = {
            "801 bytes": bodyOfBytes(801),
            "a matching JSON followed by spaces": `${JSON.stringify({ error: "context size" })}${" ".repeat(900)}`
        };

        for (const [label, body] of Object.entries(large)) {
            for (const contentLength of [true, false]) {
                fake.respond("/api/chat", sizedBody(body, { status: 400, contentLength }));
                assertPlain400(await failureOf(callChat()), `${label}, contentLength ${contentLength}`);
            }
        }
    });

    it("gives up on a body held open after about 1 s, long before the call's timeout, with the plain Error, and hangs up", { timeout: 10_000 }, async () => {
        // the JSON so far is whole and matches: a body that never ends is still not read as one
        const held = bodyThenSilence(JSON.stringify({ error: "context size" }), { status: 400 });
        fake.respond("/api/chat", held.handler);
        const startedAt = Date.now();

        const error = await failureOf(callChat({ timeoutMs: 30_000 }));

        assert.ok(Date.now() - startedAt < 3000, `it took ${Date.now() - startedAt} ms`);
        assertPlain400(error, "a body held open");
        await closedWithin(held, 2000);
    });

    it("keeps the plain Error when the connection is cut in the middle of the body of the 400", { timeout: 10_000 }, async () => {
        fake.respond("/api/chat", (req, res) => {
            res.on("error", () => {});
            res.writeHead(400, { "Content-Type": "application/json" });
            res.write("{\"error\":\"context size", () => req.socket.destroy());
        });

        assertPlain400(await failureOf(callChat()), "a cut body");
    });

    it("gives RequestCancelledError, not the 400, when the caller aborts while the body is being read", { timeout: 10_000 }, async () => {
        const held = bodyThenSilence("{\"error\":\"", { status: 400 });
        fake.respond("/api/chat", held.handler);
        const controller = new AbortController();
        const pending = failureOf(callChat({ timeoutMs: 30_000, signal: controller.signal }));

        await held.arrived;
        // long enough for the status to reach the caller, well under the 1 s given to the body
        await sleep(200);
        controller.abort();

        const error = await pending;
        assert.ok(error instanceof RequestCancelledError, describeError(error));
        await closedWithin(held, 2000);
    });

    it("gives the 504, not the 400, when the call's timeout ends while the body is being read", { timeout: 10_000 }, async () => {
        const held = bodyThenSilence("{\"error\":\"", { status: 400 });
        fake.respond("/api/chat", held.handler);

        const error = await failureOf(callChat({ timeoutMs: 300 }));

        assert.ok(error instanceof AppError && error.status === 504, describeError(error));
        await closedWithin(held, 2000);
    });

    it("reads the body of a chat only: an embed and the warm-up's load cancel the same 400 unread", { timeout: 10_000 }, async () => {
        const calls: [string, string, () => Promise<unknown>][] = [
            ["embed", "/api/embed", () => service.embedTextsService("qwen3-embedding:0.6b", ["a"], { timeoutMs: 30_000 })],
            ["load", "/api/chat", () => callLoad({ timeoutMs: 30_000 })]
        ];

        for (const [label, path, call] of calls) {
            const held = bodyThenSilence(JSON.stringify({ error: OVERFLOW_TEXT }), { status: 400 });
            fake.respond(path, held.handler);
            const startedAt = Date.now();

            assertPlain400(await failureOf(call()), label);
            assert.ok(Date.now() - startedAt < 800, `${label}: it took ${Date.now() - startedAt} ms, so the body was waited for`);
            await closedWithin(held, 2000);

            fake.respond(path, sizedBody(JSON.stringify({ error: OVERFLOW_TEXT }), { status: 400, contentLength: true }));
            assertPlain400(await failureOf(call()), `${label}, the whole body`);
        }
    });
});

describe("chatService: a caller that gives up", () => {
    it("throws RequestCancelledError and sends nothing when the signal was aborted before the call", { timeout: 5000 }, async () => {
        fake.respond("/api/chat", chat());
        const before = fake.requests.length;
        const controller = new AbortController();
        controller.abort();

        await assert.rejects(callChat({ signal: controller.signal }), (error: unknown) => error instanceof RequestCancelledError);

        assert.equal(fake.requests.length, before, "no request reached Ollama");
    });

    it("throws RequestCancelledError on an abort in the middle, and the double sees the connection close", { timeout: 8000 }, async () => {
        const held = holdRequest();
        fake.respond("/api/chat", held.handler);
        const controller = new AbortController();

        // a timeout much longer than the test: only the abort can end this call
        const pending = callChat({ timeoutMs: 60_000, signal: controller.signal });
        pending.catch(() => {});
        await held.arrived;
        controller.abort();

        await assert.rejects(pending, (error: unknown) => error instanceof RequestCancelledError);
        await closedWithin(held, 3000);
    });
});
