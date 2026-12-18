import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { PAD_MARKER, bodyThenSilence, chunkedCut, cutResponse, declaredLengthThenHold, dropConnection, endlessBody, gzipBody, httpError, jsonBody, malformedBody, modelList, neverAnswer, redirectTo, sizedBody, startFakeOllama, trickleBody } from "../doubles/fakeOllama.js";
import type { FakeOllamaHandler, HeldRequest } from "../doubles/fakeOllama.js";

// The fake answers on a free port of this computer; the base URL is read when the service loads, so it is set first.
const fake = await startFakeOllama();
// a second server, where the first one sends redirects: it must never receive a request
const redirectTarget = await startFakeOllama();
process.env.OLLAMA_BASE_URL = fake.url;

const { listInstalledModelsService, listInstalledModelDigestsService } = await import("../../src/v1/services/ollama.service.js");
const { AppError } = await import("../../src/v1/utils/appError.util.js");
const { ModelUnavailableError } = await import("../../src/v1/utils/modelUnavailableError.util.js");
const { MalformedModelAnswerError } = await import("../../src/v1/utils/malformedModelAnswerError.util.js");
const { MAX_OLLAMA_ANSWER_BYTES: cap } = await import("../../src/v1/config/ollama.config.js");

after(async () => {
    await fake.close();
    await redirectTarget.close();
});

// Failures that are not the client's fault and not "Ollama is down": a plain Error, which errorMiddleware answers with a 500.
const isPlainError = (error: unknown): boolean => error instanceof Error && !(error instanceof AppError);

// The digest of each installed model (decision D2 of layer 5): the evaluation harness records them at the start and the end of a
// sweep, to see whether a model was pulled again in the middle of it. The health and indexing callers keep using the names only.
describe("listInstalledModelDigestsService", () => {
    it("returns the name and the digest of each installed model, in the order Ollama lists them", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", modelList([{ name: "qwen3.5:4b", digest: "aaa111" }, { name: "qwen3-embedding:0.6b", digest: "bbb222" }]));

        const models = await listInstalledModelDigestsService({ timeoutMs: 2000 });

        assert.deepEqual(models, [{ name: "qwen3.5:4b", digest: "aaa111" }, { name: "qwen3-embedding:0.6b", digest: "bbb222" }]);
        assert.deepEqual(fake.requests.at(-1), { method: "GET", path: "/api/tags", body: null });
    });

    it("returns a digest of null, and not a missing one, for a model whose entry has no digest, and for one whose digest is not text", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", jsonBody({ models: [{ name: "no-digest:1" }, { name: "number:1", digest: 5 }, { name: "kept:1", digest: "ccc333" }] }));

        const models = await listInstalledModelDigestsService({ timeoutMs: 2000 });

        assert.deepEqual(models, [
            { name: "no-digest:1", digest: null },
            { name: "number:1", digest: null },
            { name: "kept:1", digest: "ccc333" }
        ]);
        assert.ok(Object.hasOwn(models[0], "digest"), "the key is there, with a null");
    });

    it("returns an empty list when no model is installed", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", modelList([]));

        assert.deepEqual(await listInstalledModelDigestsService({ timeoutMs: 2000 }), []);
    });

    it("throws a plain Error, not an AppError, when the answer is not a list of models with names", { timeout: 5000 }, async () => {
        for (const body of [{ models: "x" }, { models: [{ digest: "abc" }] }, { models: [5] }, { nothing: true }, "text", null]) {
            fake.respond("/api/tags", jsonBody(body));

            await assert.rejects(listInstalledModelDigestsService({ timeoutMs: 2000 }), isPlainError, JSON.stringify(body));
        }
    });

    it("fails like listInstalledModelsService when Ollama cannot be reached or does not answer: ModelUnavailableError for a dropped connection, a 504 for silence, a plain Error for an error status", { timeout: 10_000 }, async () => {
        fake.respond("/api/tags", dropConnection);
        await assert.rejects(listInstalledModelDigestsService({ timeoutMs: 2000 }), (error: unknown) => error instanceof ModelUnavailableError);

        fake.respond("/api/tags", neverAnswer);
        await assert.rejects(listInstalledModelDigestsService({ timeoutMs: 200 }), (error: unknown) => error instanceof AppError && error.status === 504);

        fake.respond("/api/tags", httpError(500));
        await assert.rejects(listInstalledModelDigestsService({ timeoutMs: 2000 }), isPlainError);
    });

    it("does not change what listInstalledModelsService returns for the same answer: the names", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", modelList([{ name: "a:1", digest: "d1" }, "b:2"]));

        assert.deepEqual(await listInstalledModelsService({ timeoutMs: 2000 }), ["a:1", "b:2"]);
    });
});

describe("listInstalledModelsService", () => {
    it("returns the names of the installed models", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", modelList(["qwen3.5:4b", "qwen3-embedding:0.6b", "other-model:latest"]));

        const names = await listInstalledModelsService({ timeoutMs: 2000 });

        assert.deepEqual(names, ["qwen3.5:4b", "qwen3-embedding:0.6b", "other-model:latest"]);
        assert.deepEqual(fake.requests.at(-1), { method: "GET", path: "/api/tags", body: null });
    });

    it("returns an empty list when no model is installed", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", modelList([]));

        assert.deepEqual(await listInstalledModelsService({ timeoutMs: 2000 }), []);
    });

    it("throws ModelUnavailableError when the connection drops", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", dropConnection);

        await assert.rejects(
            listInstalledModelsService({ timeoutMs: 2000 }),
            (error: unknown) => error instanceof ModelUnavailableError
        );
    });

    // a connection that closes in the middle of the body is the connection failing, as much as one that never opened: it is
    // not an answer that is wrong (MalformedModelAnswerError), and the caller must be able to treat it as "away"
    it("throws ModelUnavailableError, not MalformedModelAnswerError, when the connection closes in the middle of the body", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", cutResponse);

        await assert.rejects(
            listInstalledModelsService({ timeoutMs: 2000 }),
            (error: unknown) => error instanceof ModelUnavailableError && !(error instanceof MalformedModelAnswerError)
        );
    });

    it("throws a 504 AppError when Ollama never answers", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", neverAnswer);

        await assert.rejects(
            listInstalledModelsService({ timeoutMs: 200 }),
            (error: unknown) => error instanceof AppError
                && !(error instanceof ModelUnavailableError)
                && error.status === 504
                && error.message === "The model server did not answer in time"
        );
    });

    it("throws a plain Error, not an AppError, when Ollama answers with an error status", { timeout: 5000 }, async () => {
        for (const status of [500, 404]) {
            fake.respond("/api/tags", httpError(status));

            await assert.rejects(listInstalledModelsService({ timeoutMs: 2000 }), isPlainError, `status ${status}`);
        }
    });

    // A model server that redirects is misconfigured or has been taken over: following it would send the request
    // to an address nobody chose. The redirect is an error answer like any other, and its target is never asked.
    it("does not follow a redirect: throws a plain Error and the target receives nothing", { timeout: 5000 }, async () => {
        redirectTarget.respond("/api/tags", modelList(["qwen3.5:4b", "qwen3-embedding:0.6b"]));

        for (const status of [301, 302, 303, 307, 308]) {
            fake.respond("/api/tags", redirectTo(`${redirectTarget.url}/api/tags`, status));

            await assert.rejects(listInstalledModelsService({ timeoutMs: 2000 }), isPlainError, `status ${status}`);
            assert.deepEqual(redirectTarget.requests, [], `status ${status}: the redirect target was asked`);
        }
    });

    it("throws a plain Error, not an AppError, when the answer has an unexpected shape", { timeout: 5000 }, async () => {
        const answers: Record<string, FakeOllamaHandler> = {
            "models is not a list": jsonBody({ models: "x" }),
            "a model name is not a string": jsonBody({ models: [{ name: 1 }] }),
            "the body is not JSON": malformedBody
        };

        for (const [label, handler] of Object.entries(answers)) {
            fake.respond("/api/tags", handler);

            await assert.rejects(listInstalledModelsService({ timeoutMs: 2000 }), isPlainError, label);
        }
    });

    it("throws MalformedModelAnswerError, and not ModelUnavailableError, when the whole body arrives and is not JSON", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", malformedBody);

        await assert.rejects(
            listInstalledModelsService({ timeoutMs: 2000 }),
            (error: unknown) => error instanceof MalformedModelAnswerError && !(error instanceof ModelUnavailableError)
        );
    });
});

// The size of what Ollama answers is limited: the body is read as a stream and refused once it passes MAX_OLLAMA_ANSWER_BYTES, so
// a model server that is wrong, or taken over, cannot fill the memory of the API. The answer is then a MalformedModelAnswerError
// that never repeats what was sent. The bodies here are far above the limit (2 MiB and more, against about 468 KiB), so each test
// shows the behavior and not an arithmetic of the limit; only the boundary tests read the constant.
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

// the error of an answer that is too large: a MalformedModelAnswerError (a plain Error, and not "Ollama is away"), whose message
// says only how large the limit is
const assertTooLarge = (error: unknown): void => {
    assert.ok(error instanceof MalformedModelAnswerError, `expected a MalformedModelAnswerError, got ${describeError(error)}`);
    assert.ok(isPlainError(error), "a plain Error, not an AppError");
    assert.ok(!(error instanceof ModelUnavailableError), "the answer is wrong, the server is not away");
    assert.match(error.message, /^Ollama answered with a body larger than \d+ bytes$/);
    assert.ok(!error.message.includes(PAD_MARKER), "the error repeats nothing of the body");
};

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

// a valid answer of /api/tags with both required models, `bytes` bytes long, with the marker at both ends of the text
const bigModelList = (bytes: number): string => {
    const head = `{"marker":"${PAD_MARKER}","models":[{"name":"qwen3.5:4b"},{"name":"qwen3-embedding:0.6b"}],"pad":"`;
    const tail = `${PAD_MARKER}"}`;

    return head + "p".repeat(bytes - head.length - tail.length) + tail;
};

// the same answer in its smallest form, followed by spaces up to `bytes` bytes (JSON allows whitespace after a value)
const modelListPaddedTo = (bytes: number): string => {
    const base = JSON.stringify({ models: [{ name: "qwen3.5:4b" }, { name: "qwen3-embedding:0.6b" }] });

    return base + " ".repeat(bytes - base.length);
};

describe("listInstalledModelsService: an answer larger than the limit", () => {
    it("throws MalformedModelAnswerError, without a word of the body, for a chunked body of 2 MiB that is valid JSON with both models", { timeout: 10_000 }, async () => {
        fake.respond("/api/tags", sizedBody(bigModelList(2 * MiB)));

        assertTooLarge(await failureOf(listInstalledModelsService({ timeoutMs: 5000 })));
    });

    it("throws the same error for a body of 2 MiB that declares its Content-Length", { timeout: 10_000 }, async () => {
        fake.respond("/api/tags", sizedBody(bigModelList(2 * MiB), { contentLength: true }));

        assertTooLarge(await failureOf(listInstalledModelsService({ timeoutMs: 5000 })));
    });

    it("refuses a Content-Length over the limit from the header, without waiting for the body, and hangs up: a 2 MiB length with only one byte sent is not the 504 of the timeout", { timeout: 10_000 }, async () => {
        const held = declaredLengthThenHold(2 * MiB, "{");
        fake.respond("/api/tags", held.handler);

        assertTooLarge(await failureOf(listInstalledModelsService({ timeoutMs: 2000 })));
        await closedWithin(held, 3000);
    });

    it("counts the bytes after they are inflated: a gzip body of a few KB that inflates to 4 MiB is too large", { timeout: 10_000 }, async () => {
        fake.respond("/api/tags", gzipBody(bigModelList(4 * MiB)));

        assertTooLarge(await failureOf(listInstalledModelsService({ timeoutMs: 5000 })));
    });

    it("stops reading a body that never ends, and hangs up on the model server: Malformed and not the 504, and the double sees the caller go", { timeout: 15_000 }, async () => {
        const endless = endlessBody({ ceilingBytes: 8 * MiB });
        fake.respond("/api/tags", endless.handler);

        assertTooLarge(await failureOf(listInstalledModelsService({ timeoutMs: 3000 })));
        await closedWithin(endless, 3000);
    });

    // the text of an error answer is read for a GET only, at most 800 bytes of it, and its first 200 characters go in the message
    it("reads only the start of an error answer that never ends: a plain Error with the first 200 characters, and the model server is hung up on", { timeout: 15_000 }, async () => {
        const prefix = "E".repeat(150);
        const endless = endlessBody({ ceilingBytes: 8 * MiB, status: 500, prefix });
        fake.respond("/api/tags", endless.handler);

        const error = await failureOf(listInstalledModelsService({ timeoutMs: 3000 }));

        assert.ok(isPlainError(error) && !(error instanceof MalformedModelAnswerError), `expected a plain Error, got ${describeError(error)}`);
        assert.equal((error as Error).message, `Ollama answered HTTP 500: ${prefix}${"a".repeat(50)}`);
        await closedWithin(endless, 3000);
    });

    for (const contentLength of [false, true]) {
        const how = contentLength ? "with its Content-Length" : "chunked";

        it(`parses a body of exactly the limit, ${how}: the limit is what is refused beyond, not at`, { timeout: 10_000 }, async () => {
            assert.equal(typeof cap, "number", "MAX_OLLAMA_ANSWER_BYTES is exported by ollama.config.ts");
            fake.respond("/api/tags", sizedBody(modelListPaddedTo(cap), { contentLength }));

            assert.deepEqual(await listInstalledModelsService({ timeoutMs: 5000 }), ["qwen3.5:4b", "qwen3-embedding:0.6b"]);
        });

        it(`throws MalformedModelAnswerError for a body one byte over the limit, ${how}, with the limit in the message`, { timeout: 10_000 }, async () => {
            assert.equal(typeof cap, "number", "MAX_OLLAMA_ANSWER_BYTES is exported by ollama.config.ts");
            fake.respond("/api/tags", sizedBody(modelListPaddedTo(cap + 1), { contentLength }));

            const error = await failureOf(listInstalledModelsService({ timeoutMs: 5000 }));

            assertTooLarge(error);
            assert.equal((error as Error).message, `Ollama answered with a body larger than ${cap} bytes`);
        });
    }

    // 2 * (10 vectors * (1024 numbers * (22 bytes + 1 comma) + 3) + 2 + 4 KiB): twice the largest answer a batch of 10 can make
    it("has the limit the plan approved, 479296 bytes (about 468 KiB)", () => {
        assert.equal(typeof cap, "number", "MAX_OLLAMA_ANSWER_BYTES is exported by ollama.config.ts");
        assert.equal(cap, 479_296);
    });
});

// What the limit must not change: an answer that arrives and is read the way it was before.
describe("listInstalledModelsService: answers read as before", () => {
    it("throws ModelUnavailableError, not MalformedModelAnswerError, when a chunked body is cut in the middle", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", chunkedCut("{\"models\":[{\"na"));

        await assert.rejects(
            listInstalledModelsService({ timeoutMs: 2000 }),
            (error: unknown) => error instanceof ModelUnavailableError && !(error instanceof MalformedModelAnswerError)
        );
    });

    it("throws the 504, and hangs up, when the headers and the start of the body arrive and then nothing", { timeout: 8000 }, async () => {
        const stalled = bodyThenSilence("{\"models\":[");
        fake.respond("/api/tags", stalled.handler);

        await assert.rejects(
            listInstalledModelsService({ timeoutMs: 500 }),
            (error: unknown) => error instanceof AppError && !(error instanceof ModelUnavailableError) && error.status === 504
        );
        await closedWithin(stalled, 3000);
    });

    it("returns multibyte model names exactly when the body arrives one byte at a time", { timeout: 10_000 }, async () => {
        const names = ["m\u00f1-\u65e5\u672c:1", "emoji-\u{1F600}:2"];
        fake.respond("/api/tags", trickleBody(JSON.stringify({ models: names.map((name) => ({ name })) })));

        assert.deepEqual(await listInstalledModelsService({ timeoutMs: 8000 }), names);
    });

    it("parses a body that starts with a byte order mark", { timeout: 5000 }, async () => {
        const byteOrderMark = String.fromCodePoint(0xfeff);
        fake.respond("/api/tags", sizedBody(`${byteOrderMark}${JSON.stringify({ models: [{ name: "a:1" }] })}`, { contentLength: true }));

        assert.deepEqual(await listInstalledModelsService({ timeoutMs: 2000 }), ["a:1"]);
    });

    it("puts the text of a short error answer of a GET in the message", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", sizedBody("{\"error\":\"model is loading\"}", { status: 503, contentLength: true }));

        const error = await failureOf(listInstalledModelsService({ timeoutMs: 2000 }));

        assert.ok(isPlainError(error));
        assert.equal((error as Error).message, "Ollama answered HTTP 503: {\"error\":\"model is loading\"}");
    });

    it("keeps the first 200 characters of a longer error answer of a GET", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", sizedBody("z".repeat(1000), { status: 500, contentLength: true }));

        const error = await failureOf(listInstalledModelsService({ timeoutMs: 2000 }));

        assert.ok(isPlainError(error));
        assert.equal((error as Error).message, `Ollama answered HTTP 500: ${"z".repeat(200)}`);
    });
});
