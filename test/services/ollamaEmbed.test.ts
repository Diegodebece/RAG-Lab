import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { PAD_MARKER, bodyThenSilence, cutResponse, dropConnection, embeddings, fakeTokenCount, fakeVectorFor, holdRequest, httpError, jsonBody, malformedBody, neverAnswer, redirectTo, sizedBody, startFakeOllama } from "../doubles/fakeOllama.js";
import type { FakeOllamaHandler, HeldRequest } from "../doubles/fakeOllama.js";
import { EMBEDDING_BATCH_SIZE, EMBEDDING_DIMENSIONS } from "../../src/v1/config/indexing.config.js";

// The fake answers on a free port of this computer; the base URL is read when the service loads, so it is set first.
const fake = await startFakeOllama();
// a second server, where the first one sends redirects: it must never receive a request
const redirectTarget = await startFakeOllama();
process.env.OLLAMA_BASE_URL = fake.url;

const { embedTextsService } = await import("../../src/v1/services/ollama.service.js");
const { AppError } = await import("../../src/v1/utils/appError.util.js");
const { ModelUnavailableError } = await import("../../src/v1/utils/modelUnavailableError.util.js");
const { RequestCancelledError } = await import("../../src/v1/utils/requestCancelledError.util.js");
const { MalformedModelAnswerError } = await import("../../src/v1/utils/malformedModelAnswerError.util.js");
const { MAX_OLLAMA_ANSWER_BYTES: cap } = await import("../../src/v1/config/ollama.config.js");

after(async () => {
    await fake.close();
    await redirectTarget.close();
});

const MODEL = "qwen3-embedding:0.6b";

// Failures that are not the client's fault and not "Ollama is down": a plain Error, which errorMiddleware answers with a 500.
const isPlainError = (error: unknown): boolean => error instanceof Error && !(error instanceof AppError);

const embedRequests = () => fake.requests.filter((request) => request.path === "/api/embed");

// an answer with the right shape for n inputs, for a test to damage one part of
const goodAnswer = (inputs: number, overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    model: MODEL,
    embeddings: Array.from({ length: inputs }, (_, index) => fakeVectorFor(`text ${index}`)),
    prompt_eval_count: 7,
    ...overrides
});

describe("embedTextsService: the request", () => {
    it("sends POST /api/embed with exactly the model, the inputs and truncate: false", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", embeddings());

        await embedTextsService(MODEL, ["first text", "second text"], { timeoutMs: 2000 });

        assert.deepEqual(embedRequests().at(-1), { method: "POST", path: "/api/embed", body: { model: MODEL, input: ["first text", "second text"], truncate: false } });
    });

    it("sends the model the caller names, whatever it is", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", embeddings());

        await embedTextsService("another-model:7b", ["text"], { timeoutMs: 2000 });

        assert.equal((embedRequests().at(-1)?.body as { model: string }).model, "another-model:7b");
    });
});

describe("embedTextsService: the answer", () => {
    it("returns the vectors in the order of the inputs, and promptTokens from prompt_eval_count", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", jsonBody(goodAnswer(3, { prompt_eval_count: 42 })));

        const result = await embedTextsService(MODEL, ["a", "b", "c"], { timeoutMs: 2000 });

        assert.deepEqual(result.embeddings, [fakeVectorFor("text 0"), fakeVectorFor("text 1"), fakeVectorFor("text 2")]);
        assert.equal(result.promptTokens, 42);
        assert.deepEqual(Object.keys(result).sort(), ["embeddings", "promptTokens"]);
    });

    it("returns what the double computes for each text, and the sum of the token counts", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", embeddings());

        const result = await embedTextsService(MODEL, ["one short text", "a second and somewhat longer text"], { timeoutMs: 2000 });

        assert.deepEqual(result.embeddings, [fakeVectorFor("one short text"), fakeVectorFor("a second and somewhat longer text")]);
        assert.equal(result.promptTokens, fakeTokenCount("one short text") + fakeTokenCount("a second and somewhat longer text"));
    });

    it("accepts the largest token count an integer column holds, 2147483647", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", jsonBody(goodAnswer(1, { prompt_eval_count: 2_147_483_647 })));

        assert.equal((await embedTextsService(MODEL, ["a"], { timeoutMs: 2000 })).promptTokens, 2_147_483_647);
    });

    it("accepts a token count of 0", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", jsonBody(goodAnswer(1, { prompt_eval_count: 0 })));

        assert.equal((await embedTextsService(MODEL, ["a"], { timeoutMs: 2000 })).promptTokens, 0);
    });
});

describe("embedTextsService: when Ollama cannot be used", () => {
    it("throws ModelUnavailableError when the connection drops", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", dropConnection);

        await assert.rejects(embedTextsService(MODEL, ["a"], { timeoutMs: 2000 }), (error: unknown) => error instanceof ModelUnavailableError);
    });

    // a connection that closes in the middle of the body is the connection failing, as much as one that never opened: it is
    // not an answer that is wrong (MalformedModelAnswerError), and the caller must be able to treat it as "away"
    it("throws ModelUnavailableError, not MalformedModelAnswerError, when the connection closes in the middle of the body", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", cutResponse);

        await assert.rejects(
            embedTextsService(MODEL, ["a"], { timeoutMs: 2000 }),
            (error: unknown) => error instanceof ModelUnavailableError && !(error instanceof MalformedModelAnswerError)
        );
    });

    it("throws a 504 AppError when Ollama does not answer within the time given (200 ms here)", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", neverAnswer);

        await assert.rejects(
            embedTextsService(MODEL, ["a"], { timeoutMs: 200 }),
            (error: unknown) => error instanceof AppError
                && !(error instanceof ModelUnavailableError)
                && !(error instanceof RequestCancelledError)
                && error.status === 504
                && error.message === "The model server did not answer in time"
        );
    });

    it("throws a plain Error, not an AppError, when Ollama answers an error status (400 and 500)", { timeout: 5000 }, async () => {
        for (const status of [400, 500]) {
            fake.respond("/api/embed", httpError(status));

            await assert.rejects(embedTextsService(MODEL, ["a"], { timeoutMs: 2000 }), isPlainError, `status ${status}`);
        }
    });

    // A model server that redirects is misconfigured or has been taken over: following it would send the texts of a
    // document to an address nobody chose. The redirect is an error answer like any other, and its target is never asked.
    it("does not follow a redirect: throws a plain Error and the target receives nothing", { timeout: 5000 }, async () => {
        redirectTarget.respond("/api/embed", embeddings());

        for (const status of [301, 302, 303, 307, 308]) {
            fake.respond("/api/embed", redirectTo(`${redirectTarget.url}/api/embed`, status));

            await assert.rejects(embedTextsService(MODEL, ["a secret document"], { timeoutMs: 2000 }), isPlainError, `status ${status}`);
            assert.deepEqual(redirectTarget.requests, [], `status ${status}: the redirect target was asked`);
        }
    });
});

describe("embedTextsService: an answer that is not what the API needs", () => {
    const damaged: Record<string, FakeOllamaHandler> = {
        "fewer vectors than inputs": jsonBody(goodAnswer(1)),
        "more vectors than inputs": jsonBody(goodAnswer(3)),
        "no vectors at all": jsonBody(goodAnswer(2, { embeddings: [] })),
        "vectors of 3 dimensions": jsonBody(goodAnswer(2, { embeddings: [[1, 2, 3], [1, 2, 3]] })),
        "a vector of 1023 numbers": jsonBody(goodAnswer(2, { embeddings: [fakeVectorFor("a"), fakeVectorFor("b", 1023)] })),
        "a vector of 1025 numbers": jsonBody(goodAnswer(2, { embeddings: [fakeVectorFor("a"), fakeVectorFor("b", 1025)] })),
        "a text where a number should be": jsonBody(goodAnswer(2, { embeddings: [fakeVectorFor("a"), [...fakeVectorFor("b").slice(0, 1023), "0.5"]] })),
        "a null where a number should be": jsonBody(goodAnswer(2, { embeddings: [fakeVectorFor("a"), [...fakeVectorFor("b").slice(0, 1023), null]] })),
        "a vector that is not a list": jsonBody(goodAnswer(2, { embeddings: [fakeVectorFor("a"), "not a vector"] })),
        "an all-zero vector": jsonBody(goodAnswer(2, { embeddings: [fakeVectorFor("a"), new Array<number>(1024).fill(0)] })),
        // pgvector stores float4: a number outside its range cannot be stored, and the model produced it, so it is its fault
        "a number above the float4 range": jsonBody(goodAnswer(2, { embeddings: [fakeVectorFor("a"), [3.5e38, ...fakeVectorFor("b").slice(1)]] })),
        "a number below the float4 range": jsonBody(goodAnswer(2, { embeddings: [fakeVectorFor("a"), [-3.5e38, ...fakeVectorFor("b").slice(1)]] })),
        "a number far above the float4 range": jsonBody(goodAnswer(2, { embeddings: [fakeVectorFor("a"), [1e39, ...fakeVectorFor("b").slice(1)]] })),
        "a number that is huge for a double too": jsonBody(goodAnswer(2, { embeddings: [fakeVectorFor("a"), [...fakeVectorFor("b").slice(1), -1e308]] })),
        "no prompt_eval_count": jsonBody((() => { const { prompt_eval_count: _unused, ...rest } = goodAnswer(2); return rest; })()),
        "a negative prompt_eval_count": jsonBody(goodAnswer(2, { prompt_eval_count: -1 })),
        "a fractional prompt_eval_count": jsonBody(goodAnswer(2, { prompt_eval_count: 2.5 })),
        "a prompt_eval_count written as text": jsonBody(goodAnswer(2, { prompt_eval_count: "7" })),
        "a prompt_eval_count that is null": jsonBody(goodAnswer(2, { prompt_eval_count: null })),
        // stored in an integer column (finding O5): a count that does not fit would be refused by the database after the work was done,
        // so it is refused where the answer is read, as the model's fault
        "a prompt_eval_count of 2 ** 31, one above what an integer column holds": jsonBody(goodAnswer(2, { prompt_eval_count: 2 ** 31 })),
        "a prompt_eval_count of 2 ** 53 - 1, a safe integer that no column holds": jsonBody(goodAnswer(2, { prompt_eval_count: Number.MAX_SAFE_INTEGER })),
        "a prompt_eval_count of 1e12": jsonBody(goodAnswer(2, { prompt_eval_count: 1e12 })),
        "embeddings that are not a list": jsonBody(goodAnswer(2, { embeddings: "x" })),
        "no embeddings key": jsonBody({ model: MODEL, prompt_eval_count: 7 }),
        "an answer that is not an object": jsonBody([1, 2, 3]),
        "a body that is not JSON": malformedBody
    };

    for (const [label, handler] of Object.entries(damaged)) {
        it(`throws a MalformedModelAnswerError, a plain Error and not an AppError, for ${label}`, { timeout: 5000 }, async () => {
            fake.respond("/api/embed", handler);

            await assert.rejects(
                embedTextsService(MODEL, ["a", "b"], { timeoutMs: 2000 }),
                (error: unknown) => error instanceof MalformedModelAnswerError && isPlainError(error)
            );
        });
    }

    it("accepts the largest number a float4 holds, and its negative: the range is refused only beyond it", { timeout: 5000 }, async () => {
        const largest = 3.4028234663852886e38;
        const vector = [largest, -largest, ...fakeVectorFor("b").slice(2)];
        fake.respond("/api/embed", jsonBody(goodAnswer(1, { embeddings: [vector] })));

        const result = await embedTextsService(MODEL, ["b"], { timeoutMs: 2000 });

        assert.deepEqual(result.embeddings, [vector]);
    });

    it("takes the very answer the double gives for the same two texts, so the cases above are refused for what is wrong with them", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", embeddings());

        const result = await embedTextsService(MODEL, ["a", "b"], { timeoutMs: 2000 });

        assert.equal(result.embeddings.length, 2);
    });
});

describe("embedTextsService: a caller that gives up", () => {
    it("throws RequestCancelledError, and not the 504 of the timeout, when the caller's signal aborts in the middle of the request", { timeout: 8000 }, async () => {
        const held = holdRequest();
        fake.respond("/api/embed", held.handler);
        const controller = new AbortController();

        // a timeout much longer than the test: only the abort can end this call
        const pending = embedTextsService(MODEL, ["a"], { timeoutMs: 60_000, signal: controller.signal });
        pending.catch(() => {});
        await held.arrived;
        controller.abort();

        await assert.rejects(pending, (error: unknown) => error instanceof RequestCancelledError);
        await Promise.race([held.closed, new Promise((_, reject) => setTimeout(() => reject(new Error("the request was still open at the double")), 3000))]);
    });

    it("throws RequestCancelledError and sends nothing when the signal was aborted before the call", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", embeddings());
        const before = embedRequests().length;
        const controller = new AbortController();
        controller.abort();

        await assert.rejects(embedTextsService(MODEL, ["a"], { timeoutMs: 2000, signal: controller.signal }), (error: unknown) => error instanceof RequestCancelledError);

        assert.equal(embedRequests().length, before, "no request reached Ollama");
    });

    it("still gives the 504 when only the timeout fires and a signal was given that never aborts", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", neverAnswer);
        const controller = new AbortController();

        await assert.rejects(
            embedTextsService(MODEL, ["a"], { timeoutMs: 200, signal: controller.signal }),
            (error: unknown) => error instanceof AppError && error.status === 504 && !(error instanceof RequestCancelledError)
        );
    });
});

// The size of what Ollama answers is limited (MAX_OLLAMA_ANSWER_BYTES, about 468 KiB), and so is what a call may ask: a batch of
// EMBEDDING_BATCH_SIZE texts at most, which is what the limit is worked out from.
const MiB = 1024 * 1024;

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
                timer = setTimeout(() => reject(new Error(`the double was still sending after ${milliseconds} ms: the caller did not hang up`)), milliseconds);
            })
        ]);
    } finally {
        clearTimeout(timer);
    }
};

const textsOf = (count: number): string[] => Array.from({ length: count }, (_, index) => `text ${index}`);

describe("embedTextsService: an answer larger than the limit", () => {
    for (const chunked of [true, false]) {
        it(`throws MalformedModelAnswerError, with no word of the body in it, for a well-shaped answer padded to 2 MiB, ${chunked ? "chunked" : "with its Content-Length"}`, { timeout: 10_000 }, async () => {
            fake.respond("/api/embed", embeddings({ padToBytes: 2 * MiB, chunked }));

            const error = await failureOf(embedTextsService(MODEL, ["a", "b"], { timeoutMs: 5000 }));

            assert.ok(error instanceof MalformedModelAnswerError, `expected a MalformedModelAnswerError, got ${describeError(error)}`);
            assert.ok(isPlainError(error) && !(error instanceof ModelUnavailableError));
            assert.match(error.message, /^Ollama answered with a body larger than \d+ bytes$/);
            assert.ok(!error.message.includes(PAD_MARKER), "the error repeats nothing of the body");
        });
    }

    // The worst answer a batch can make: 10 vectors of 1024 numbers, each the longest number Go's encoding/json writes for a float32
    // that the float4 check accepts (a minus sign and 21 digits: 22 bytes), and durations of 19 digits. The limit must hold it with
    // room to spare, or a good answer would be refused; this test is the arithmetic of the limit written out.
    for (const contentLength of [true, false]) {
        it(`accepts the largest answer a batch can make (every number 22 bytes), ${contentLength ? "with its Content-Length" : "chunked"}, and the limit is at least twice its size`, { timeout: 10_000 }, async () => {
            assert.equal(typeof cap, "number", "MAX_OLLAMA_ANSWER_BYTES is exported by ollama.config.ts");

            const longestNumber = -1.2345678e20;
            assert.equal(JSON.stringify(longestNumber).length, 22);

            const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(longestNumber);
            const text = JSON.stringify({
                model: MODEL,
                embeddings: Array.from({ length: EMBEDDING_BATCH_SIZE }, () => vector),
                total_duration: 1234567890123456789,
                load_duration: 1234567890123456789,
                prompt_eval_count: 7
            });
            const size = Buffer.byteLength(text);
            fake.respond("/api/embed", sizedBody(text, { contentLength }));

            assert.ok(size >= 235_541, `the body is ${size} bytes`);

            const result = await embedTextsService(MODEL, textsOf(EMBEDDING_BATCH_SIZE), { timeoutMs: 5000 });

            assert.equal(result.embeddings.length, EMBEDDING_BATCH_SIZE);
            assert.deepEqual(result.embeddings[EMBEDDING_BATCH_SIZE - 1], vector);
            assert.ok(cap >= 2 * size, `the limit, ${cap}, is less than twice the largest answer, ${size}`);
        });
    }

    it("accepts a batch of EMBEDDING_BATCH_SIZE texts", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", embeddings());

        const result = await embedTextsService(MODEL, textsOf(EMBEDDING_BATCH_SIZE), { timeoutMs: 2000 });

        assert.equal(result.embeddings.length, EMBEDDING_BATCH_SIZE);
    });

    it("throws a plain Error, not an answer error and not 'Ollama is away', for more than EMBEDDING_BATCH_SIZE texts, and sends nothing", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", embeddings());
        const before = fake.requests.length;

        const error = await failureOf(embedTextsService(MODEL, textsOf(EMBEDDING_BATCH_SIZE + 1), { timeoutMs: 2000 }));

        assert.ok(error instanceof Error && isPlainError(error), `expected a plain Error, got ${describeError(error)}`);
        assert.ok(!(error instanceof MalformedModelAnswerError) && !(error instanceof ModelUnavailableError));
        assert.equal(fake.requests.length, before, "nothing reached Ollama");
    });

    it("hangs up on the model server at once, and does not wait for the timeout, when it answers an error status to a POST and holds the body open", { timeout: 10_000 }, async () => {
        const held = bodyThenSilence("{\"error\":\"overloaded", { status: 500 });
        fake.respond("/api/embed", held.handler);

        // a timeout of 30 s: only giving up on the body can close the connection within the 2 s below
        const error = await failureOf(embedTextsService(MODEL, ["a"], { timeoutMs: 30_000 }));

        assert.ok(isPlainError(error) && !(error instanceof MalformedModelAnswerError), `expected a plain Error, got ${describeError(error)}`);
        await closedWithin(held, 2000);
    });
});

// What the limit must not change.
describe("embedTextsService: answers read as before", () => {
    it("never puts the text of an error answer of a POST in the message: the answer may quote what was sent", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", sizedBody("{\"error\":\"input too long: secret words\"}", { status: 400, contentLength: true }));

        const error = await failureOf(embedTextsService(MODEL, ["secret words"], { timeoutMs: 2000 }));

        assert.ok(isPlainError(error));
        assert.equal((error as Error).message, "Ollama answered HTTP 400");
    });

    it("throws RequestCancelledError, and the double sees the caller go, when the signal aborts while the body is streaming", { timeout: 10_000 }, async () => {
        const held = bodyThenSilence("{\"model\":\"x\",\"embeddings\":[[0.1, ");
        fake.respond("/api/embed", held.handler);
        const controller = new AbortController();

        const pending = embedTextsService(MODEL, ["a"], { timeoutMs: 60_000, signal: controller.signal });
        pending.catch(() => {});
        await held.arrived;
        // the start of the body has reached the caller: the abort is in the middle of reading it
        await new Promise((resolve) => setTimeout(resolve, 300));
        controller.abort();

        await assert.rejects(pending, (error: unknown) => error instanceof RequestCancelledError);
        await closedWithin(held, 3000);
    });

    it("throws the 504, and not 'Ollama is away', when the timeout fires in the middle of the body", { timeout: 8000 }, async () => {
        const held = bodyThenSilence("{\"model\":\"x\",\"embeddings\":[[0.1, ");
        fake.respond("/api/embed", held.handler);

        await assert.rejects(
            embedTextsService(MODEL, ["a"], { timeoutMs: 500 }),
            (error: unknown) => error instanceof AppError && !(error instanceof ModelUnavailableError) && error.status === 504
        );
        await closedWithin(held, 3000);
    });

    it("throws MalformedModelAnswerError for a 204 with no body at all", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", httpError(204));

        await assert.rejects(
            embedTextsService(MODEL, ["a"], { timeoutMs: 2000 }),
            (error: unknown) => error instanceof MalformedModelAnswerError && isPlainError(error)
        );
    });
});

// The answer is over the limit as soon as the last byte it may have arrives; closing the connection afterwards may be slow, and a
// timeout or an abort that lands in that time is not what is wrong with the answer. fetch is replaced by a function that returns a
// body whose data is all delivered at once and whose cancel() takes 300 ms (a timer, so the timing does not depend on a network):
// the signal given to fetch does not touch that body, only the slow cancel is in play.
describe("embedTextsService: an answer over the limit while the connection closes slowly", () => {
    const SLOW_CANCEL_MS = 300;

    const overLimitBodyWithSlowCancel = (): { response: Response; cancelled: Promise<void> } => {
        let markCancelled: () => void = () => {};
        const cancelled = new Promise<void>((resolve) => {
            markCancelled = resolve;
        });
        // no close(): the source has more to say, so reader.cancel() reaches this cancel()
        const stream = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(new Uint8Array(cap + 1).fill(97));
            },
            async cancel() {
                await new Promise((resolve) => setTimeout(resolve, SLOW_CANCEL_MS));
                markCancelled();
            }
        });

        return { response: new Response(stream, { status: 200, headers: { "Content-Type": "application/json" } }), cancelled };
    };

    it("throws MalformedModelAnswerError, not the 504, when the timeout fires while the body of an answer over the limit is being cancelled", { timeout: 10_000 }, async (t) => {
        const { response, cancelled } = overLimitBodyWithSlowCancel();
        t.mock.method(globalThis, "fetch", async () => response);

        const error = await failureOf(embedTextsService(MODEL, ["a"], { timeoutMs: 100 }));

        assert.ok(error instanceof MalformedModelAnswerError, `expected a MalformedModelAnswerError, got ${describeError(error)}`);
        assert.match(error.message, /^Ollama answered with a body larger than \d+ bytes$/);
        await cancelled;
    });

    it("throws MalformedModelAnswerError, not RequestCancelledError, when the caller aborts while the body of an answer over the limit is being cancelled", { timeout: 10_000 }, async (t) => {
        const { response, cancelled } = overLimitBodyWithSlowCancel();
        t.mock.method(globalThis, "fetch", async () => response);
        const controller = new AbortController();
        // the data is delivered at once: 100 ms in, the read is over and the cancel is in its 300 ms
        setTimeout(() => controller.abort(), 100);

        const error = await failureOf(embedTextsService(MODEL, ["a"], { timeoutMs: 60_000, signal: controller.signal }));

        assert.ok(error instanceof MalformedModelAnswerError, `expected a MalformedModelAnswerError, got ${describeError(error)}`);
        await cancelled;
    });
});
