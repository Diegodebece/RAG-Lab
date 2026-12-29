import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { CHAT_CONTENT, PAD_MARKER, bodyThenSilence, chat, chunkedCut,cutResponse, declaredLengthThenHold, dropConnection, embeddings, embeddingsFor, endlessBody, fakeTokenCount, fakeVectorFor, gzipBody, holdRequest, httpError, jsonBody, malformedBody, modelList, neverAnswer, padVector, redirectTo, sizedBody, startFakeOllama, trickleBody, waitForRequests } from "./fakeOllama.js";

// The double itself: every other test that uses it trusts these behaviors.
const fake = await startFakeOllama();

after(() => fake.close());

const embed = (body: unknown): Promise<Response> =>
    fetch(`${fake.url}/api/embed`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(4000) });

describe("fake Ollama", () => {
    it("answers with the model list and records the request", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", modelList(["a:1", "b:2"]));

        const response = await fetch(`${fake.url}/api/tags`);

        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { models: [{ name: "a:1" }, { name: "b:2" }] });
        assert.deepEqual(fake.requests.at(-1), { method: "GET", path: "/api/tags", body: null });
    });

    it("modelList() reports a digest for a model given with one, and none for a model given as a plain name", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", modelList([{ name: "a:1", digest: "sha256:abc" }, "b:2", { name: "c:3" }]));

        const answer = await (await fetch(`${fake.url}/api/tags`)).json();

        assert.deepEqual(answer, { models: [{ name: "a:1", digest: "sha256:abc" }, { name: "b:2" }, { name: "c:3" }] });
        assert.equal(Object.hasOwn((answer as { models: object[] }).models[1], "digest"), false, "no digest key at all, not an undefined one");
    });

    it("answers a path nobody set up with a 404", { timeout: 5000 }, async () => {
        const response = await fetch(`${fake.url}/api/unknown`);

        assert.equal(response.status, 404);
    });

    it("can answer with an error status, a body of another shape, or a body that is not JSON", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", httpError(500));
        assert.equal((await fetch(`${fake.url}/api/tags`)).status, 500);

        fake.respond("/api/tags", jsonBody({ models: "x" }));
        assert.deepEqual(await (await fetch(`${fake.url}/api/tags`)).json(), { models: "x" });

        fake.respond("/api/tags", malformedBody);
        const response = await fetch(`${fake.url}/api/tags`);
        assert.equal(response.status, 200);
        await assert.rejects(response.json());
    });

    it("records the path exactly as received, so a doubled slash shows", { timeout: 5000 }, async () => {
        await fetch(`${fake.url}//api/tags?x=1`);

        assert.deepEqual(fake.requests.at(-1), { method: "GET", path: "//api/tags", body: null });
    });

    it("records the body of a request: the JSON it carried, the text when it is not JSON, null when there is none", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", jsonBody({}));

        await embed({ model: "m:1", input: ["a", "b"], truncate: false });
        assert.deepEqual(fake.requests.at(-1), { method: "POST", path: "/api/embed", body: { model: "m:1", input: ["a", "b"], truncate: false } });

        await fetch(`${fake.url}/api/embed`, { method: "POST", body: "plain words" });
        assert.deepEqual(fake.requests.at(-1), { method: "POST", path: "/api/embed", body: "plain words" });

        await fetch(`${fake.url}/api/embed`, { method: "POST" });
        assert.deepEqual(fake.requests.at(-1), { method: "POST", path: "/api/embed", body: null });
    });

    it("can redirect, without following it for the caller", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", redirectTo("http://127.0.0.1:1/elsewhere", 307));

        const response = await fetch(`${fake.url}/api/tags`, { redirect: "manual" });

        assert.equal(response.status, 307);
        assert.equal(response.headers.get("location"), "http://127.0.0.1:1/elsewhere");
    });

    it("can drop the connection", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", dropConnection);

        await assert.rejects(fetch(`${fake.url}/api/tags`));
    });

    it("can cut an answer in the middle of its body: the status arrives, and reading the body fails", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", cutResponse);

        const response = await fetch(`${fake.url}/api/tags`, { signal: AbortSignal.timeout(4000) });

        assert.equal(response.status, 200);
        await assert.rejects(response.json(), (error: unknown) => error instanceof TypeError, "a read that ends early, not text that is not JSON");
    });

    it("can stay silent, and the caller's timeout ends the wait", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", neverAnswer);

        await assert.rejects(fetch(`${fake.url}/api/tags`, { signal: AbortSignal.timeout(200) }), { name: "TimeoutError" });
    });
});

describe("fake Ollama: the embed endpoint", () => {
    it("embeddings() answers one 1024-dimension vector per input, in order, never all zero, with prompt_eval_count", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", embeddings());

        const response = await embed({ model: "m:1", input: ["first text", "second text here", "third"], truncate: false });
        const answer = await response.json() as { embeddings: number[][]; prompt_eval_count: number };

        assert.equal(response.status, 200);
        assert.equal(answer.embeddings.length, 3);

        for (const vector of answer.embeddings) {
            assert.equal(vector.length, 1024);
            assert.ok(vector.every((value) => Number.isFinite(value)));
            assert.ok(vector.some((value) => value !== 0), "never all zero");
        }

        assert.deepEqual(answer.embeddings[0], fakeVectorFor("first text"));
        assert.deepEqual(answer.embeddings[1], fakeVectorFor("second text here"));
        assert.notDeepEqual(answer.embeddings[0], answer.embeddings[1], "different texts, different vectors");
        assert.equal(answer.prompt_eval_count, fakeTokenCount("first text") + fakeTokenCount("second text here") + fakeTokenCount("third"));
    });

    it("embeddings() gives the same vector for the same text on every call", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", embeddings());

        const first = await (await embed({ model: "m:1", input: ["same"] })).json() as { embeddings: number[][] };
        const second = await (await embed({ model: "m:1", input: ["same"] })).json() as { embeddings: number[][] };

        assert.deepEqual(first.embeddings, second.embeddings);
    });

    it("embeddings() can answer with the wrong dimensions, a zero vector or no token count, and can run code before it answers", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", embeddings({ dimensions: 3 }));
        assert.equal(((await (await embed({ model: "m:1", input: ["a"] })).json()) as { embeddings: number[][] }).embeddings[0].length, 3);

        fake.respond("/api/embed", embeddings({ zeroVector: true }));
        assert.ok(((await (await embed({ model: "m:1", input: ["a"] })).json()) as { embeddings: number[][] }).embeddings[0].every((value) => value === 0));

        fake.respond("/api/embed", embeddings({ omitTokenCount: true }));
        assert.equal("prompt_eval_count" in (await (await embed({ model: "m:1", input: ["a"] })).json() as object), false);

        let seen: string[] = [];
        fake.respond("/api/embed", embeddings({ beforeAnswer: (input) => { seen = input; } }));
        await embed({ model: "m:1", input: ["x", "y"] });
        assert.deepEqual(seen, ["x", "y"]);
    });

    it("embeddings() can report a chosen prompt_eval_count instead of the sum of the inputs' counts", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", embeddings({ promptTokens: 2 ** 31 }));

        const answer = await (await embed({ model: "m:1", input: ["a", "b"] })).json() as { prompt_eval_count: number };

        assert.equal(answer.prompt_eval_count, 2 ** 31);

        fake.respond("/api/embed", embeddings({ promptTokens: 0 }));
        assert.equal(((await (await embed({ model: "m:1", input: ["a"] })).json()) as { prompt_eval_count: number }).prompt_eval_count, 0, "0 is a count, not 'no option'");
    });

    it("embeddings() can put a chosen number first in every vector", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", embeddings({ firstValue: 1e39 }));

        const answer = await (await embed({ model: "m:1", input: ["a", "b"] })).json() as { embeddings: number[][] };

        assert.deepEqual(answer.embeddings.map((vector) => vector[0]), [1e39, 1e39]);
        assert.deepEqual(answer.embeddings[0].slice(1), fakeVectorFor("a").slice(1), "the rest of the vector is the usual one");
    });

    it("padVector() fills a vector with zeros up to 1024 numbers, or up to the dimensions asked for, and refuses one that does not fit", () => {
        const padded = padVector([3, 4]);

        assert.equal(padded.length, 1024);
        assert.deepEqual(padded.slice(0, 4), [3, 4, 0, 0]);
        assert.ok(padded.slice(2).every((value) => value === 0));
        assert.deepEqual(padVector([1], 3), [1, 0, 0]);
        assert.throws(() => padVector([1, 2, 3, 4], 3));
    });

    it("embeddingsFor() answers the mapped vector, padded with zeros, for a text that is a key, and the usual vector for any other text", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", embeddingsFor({ "the question": [1, 0], "a chunk": [3, 4] }));

        const response = await embed({ model: "m:1", input: ["the question", "a chunk", "something else"], truncate: false });
        const answer = await response.json() as { embeddings: number[][]; prompt_eval_count: number };

        assert.equal(response.status, 200);
        assert.deepEqual(answer.embeddings[0], padVector([1, 0]));
        assert.deepEqual(answer.embeddings[1], padVector([3, 4]));
        assert.deepEqual(answer.embeddings[2], fakeVectorFor("something else"));
        assert.equal(answer.prompt_eval_count, fakeTokenCount("the question") + fakeTokenCount("a chunk") + fakeTokenCount("something else"), "the token count is the usual one");
    });

    it("embeddingsFor() keeps the other options, such as the dimensions asked for and the code that runs before the answer", { timeout: 5000 }, async () => {
        let seen: string[] = [];
        fake.respond("/api/embed", embeddingsFor({ x: [5, 6] }, { dimensions: 4, beforeAnswer: (input) => { seen = input; } }));

        const answer = await (await embed({ model: "m:1", input: ["x", "y"] })).json() as { embeddings: number[][] };

        assert.deepEqual(answer.embeddings[0], [5, 6, 0, 0]);
        assert.equal(answer.embeddings[1].length, 4);
        assert.deepEqual(seen, ["x", "y"]);
    });

    it("embeddings() answers 400 when the body has no list of inputs", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", embeddings());

        assert.equal((await embed({ model: "m:1" })).status, 400);
    });

    it("holdRequest() tells when a request arrived and when the caller hung up", { timeout: 5000 }, async () => {
        const held = holdRequest();
        fake.respond("/api/embed", held.handler);
        const controller = new AbortController();

        const pending = fetch(`${fake.url}/api/embed`, { method: "POST", body: "{}", signal: controller.signal });
        pending.catch(() => {});
        await held.arrived;
        controller.abort();

        await held.closed;
        await assert.rejects(pending);
    });

    it("waitForRequests() waits for the count and fails, instead of waiting for ever, when it does not come", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", embeddings());
        const before = fake.requests.filter((request) => request.path === "/api/embed").length;
        await embed({ model: "m:1", input: ["a"] });

        await waitForRequests(fake, "/api/embed", before + 1, 500);
        await assert.rejects(waitForRequests(fake, "/api/embed", before + 2, 200), /did not receive/);
    });
});

// The answers of bodies with a size or a shape of their own, which the tests of the limit on Ollama's answers rely on.
describe("fake Ollama: the answers with a body of their own", () => {
    const PENDING = Symbol("pending");
    const decoder = new TextDecoder();

    // what the promise gives, or PENDING when it has not settled after the time
    const settledWithin = <T>(promise: Promise<T>, milliseconds: number): Promise<T | typeof PENDING> =>
        Promise.race([promise, new Promise<typeof PENDING>((resolve) => setTimeout(() => resolve(PENDING), milliseconds))]);

    const hangupWithin = (closed: Promise<void>, milliseconds: number): Promise<void> =>
        Promise.race([closed, new Promise<void>((_, reject) => setTimeout(() => reject(new Error("the caller's hang-up never reached the double")), milliseconds))]);

    // reads until `bytes` bytes arrived (or the body ended), keeping the reader open
    const readAtLeast = async (reader: ReadableStreamDefaultReader<Uint8Array>, bytes: number): Promise<{ text: string; received: number }> => {
        const parts: string[] = [];
        let received = 0;

        while (received < bytes) {
            const { done, value } = await reader.read();

            if (done) {
                break;
            }

            received += value.length;
            parts.push(decoder.decode(value, { stream: true }));
        }

        return { text: parts.join(""), received };
    };

    const get = (path = "/api/tags"): Promise<Response> => fetch(`${fake.url}${path}`, { signal: AbortSignal.timeout(4000) });

    it("sizedBody() sends the text in chunks, with no Content-Length, and the status it was given (200 by default)", { timeout: 5000 }, async () => {
        const text = "x".repeat(300_000);
        fake.respond("/api/tags", sizedBody(text));

        const response = await get();

        assert.equal(response.status, 200);
        assert.equal(response.headers.get("content-length"), null);
        assert.equal(await response.text(), text);

        fake.respond("/api/tags", sizedBody("boom", { status: 503 }));
        const failed = await get();

        assert.equal(failed.status, 503);
        assert.equal(await failed.text(), "boom");
    });

    it("sizedBody() with contentLength declares the exact number of bytes of the text, not of its characters", { timeout: 5000 }, async () => {
        const text = `${"x".repeat(200_000)}\u00f1`;
        fake.respond("/api/tags", sizedBody(text, { contentLength: true }));

        const response = await get();

        assert.equal(response.headers.get("content-length"), String(200_002), "an n with a tilde is two bytes");
        assert.equal(await response.text(), text);
    });

    it("declaredLengthThenHold() declares the length, sends only the prefix, keeps the answer open, and tells when the caller hangs up", { timeout: 8000 }, async () => {
        const held = declaredLengthThenHold(5_000_000, "{");
        fake.respond("/api/tags", held.handler);

        const response = await get();
        const reader = response.body!.getReader();
        const first = await reader.read();

        assert.equal(response.headers.get("content-length"), "5000000");
        assert.equal(decoder.decode(first.value), "{");
        assert.equal(await settledWithin(reader.read(), 300), PENDING, "nothing else comes");

        await reader.cancel();
        await hangupWithin(held.closed, 3000);
    });

    it("gzipBody() sends a few KB that fetch inflates to the whole text, with the Content-Length of the compressed bytes", { timeout: 5000 }, async () => {
        const text = `{"pad":"${"p".repeat(1_000_000)}"}`;
        fake.respond("/api/tags", gzipBody(text));

        const response = await get();

        assert.equal(response.headers.get("content-encoding"), "gzip");
        assert.ok(Number(response.headers.get("content-length")) < 10_000, "the bytes on the wire are few");
        assert.equal(await response.text(), text);
    });

    it("endlessBody() sends the prefix and then filler up to the ceiling, never ends, and tells when the caller hangs up", { timeout: 8000 }, async () => {
        const held = endlessBody({ ceilingBytes: 300_000, prefix: "START" });
        fake.respond("/api/tags", held.handler);

        const response = await get();
        const reader = response.body!.getReader();
        const { text, received } = await readAtLeast(reader, 300_000);

        assert.equal(response.status, 200);
        assert.equal(response.headers.get("content-length"), null);
        assert.equal(received, 300_000, "it stops at the ceiling");
        assert.ok(text.startsWith("START" + "a".repeat(20)));
        assert.equal(await settledWithin(reader.read(), 300), PENDING, "and the body does not end");

        await reader.cancel();
        await hangupWithin(held.closed, 3000);
    });

    it("endlessBody() answers with the status it was given, and its closed resolves when the caller reads a little and gives up", { timeout: 8000 }, async () => {
        const held = endlessBody({ ceilingBytes: 8 * 1024 * 1024, status: 500 });
        fake.respond("/api/tags", held.handler);

        const response = await get();
        const reader = response.body!.getReader();
        const { text } = await readAtLeast(reader, 100);

        assert.equal(response.status, 500);
        assert.ok(text.startsWith("{\"pad\":\"aaaa"), "the default prefix");

        await reader.cancel();
        await hangupWithin(held.closed, 3000);
    });

    it("trickleBody() sends the body one byte per write, so a multibyte character arrives in pieces, and the caller gets the text whole", { timeout: 8000 }, async () => {
        const text = "{\"name\":\"\u00f1\u65e5\u672c\u{1F600}\"}";
        fake.respond("/api/tags", trickleBody(text));

        const response = await get();
        const reader = response.body!.getReader();
        const first = await reader.read();

        assert.ok(first.value !== undefined && first.value.length < Buffer.byteLength(text), "the first piece is not the whole body");

        const pieces: Uint8Array[] = first.value ? [first.value] : [];

        for (let next = await reader.read(); !next.done; next = await reader.read()) {
            pieces.push(next.value);
        }

        assert.equal(Buffer.concat(pieces).toString("utf8"), text);
    });

    it("bodyThenSilence() sends the prefix of a chunked body and then nothing, with the status it was given, and tells when the caller hangs up", { timeout: 8000 }, async () => {
        const held = bodyThenSilence("{\"models\":[", { status: 500 });
        fake.respond("/api/tags", held.handler);

        const response = await get();
        const reader = response.body!.getReader();
        const first = await reader.read();

        assert.equal(response.status, 500);
        assert.equal(response.headers.get("content-length"), null);
        assert.equal(decoder.decode(first.value), "{\"models\":[");
        assert.equal(await settledWithin(reader.read(), 300), PENDING);

        await reader.cancel();
        await hangupWithin(held.closed, 3000);
    });

    it("chunkedCut() sends the start of a chunked body and closes the connection: reading the body fails, and the answer declared no length", { timeout: 5000 }, async () => {
        fake.respond("/api/tags", chunkedCut("{\"models\":[{\"na"));

        const response = await get();

        assert.equal(response.status, 200);
        assert.equal(response.headers.get("content-length"), null);
        await assert.rejects(response.text(), (error: unknown) => error instanceof TypeError, "a read that ends early");
    });

    it("embeddings() with padToBytes answers a well-shaped body of exactly that many bytes, with a pad field that starts with PAD_MARKER, and declares its length", { timeout: 8000 }, async () => {
        fake.respond("/api/embed", embeddings({ padToBytes: 2 * 1024 * 1024 }));

        const response = await embed({ model: "m:1", input: ["first", "second"] });
        const raw = await response.text();
        const answer = JSON.parse(raw) as { embeddings: number[][]; prompt_eval_count: number; pad: string };

        assert.equal(Buffer.byteLength(raw), 2 * 1024 * 1024);
        assert.equal(response.headers.get("content-length"), String(2 * 1024 * 1024));
        assert.ok(answer.pad.startsWith(PAD_MARKER));
        assert.deepEqual(answer.embeddings, [fakeVectorFor("first"), fakeVectorFor("second")]);
        assert.equal(answer.prompt_eval_count, fakeTokenCount("first") + fakeTokenCount("second"));
    });

    it("embeddings() with chunked sends the usual answer without a Content-Length, and with padToBytes too", { timeout: 8000 }, async () => {
        fake.respond("/api/embed", embeddings({ chunked: true }));
        const plain = await embed({ model: "m:1", input: ["first"] });

        assert.equal(plain.headers.get("content-length"), null);
        assert.deepEqual(((await plain.json()) as { embeddings: number[][] }).embeddings, [fakeVectorFor("first")]);

        fake.respond("/api/embed", embeddings({ chunked: true, padToBytes: 1_000_000 }));
        const padded = await embed({ model: "m:1", input: ["first"] });

        assert.equal(padded.headers.get("content-length"), null);
        assert.equal(Buffer.byteLength(await padded.text()), 1_000_000);
    });

    it("embeddings() without padToBytes keeps its answer as before: no pad field", { timeout: 5000 }, async () => {
        fake.respond("/api/embed", embeddings());

        const response = await embed({ model: "m:1", input: ["first"] });

        assert.equal("pad" in ((await response.json()) as object), false);
    });
});

describe("fake Ollama: the chat endpoint", () => {
    const post = (body: unknown): Promise<Response> =>
        fetch(`${fake.url}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(4000) });

    const messages = [{ role: "system", content: "Be short." }, { role: "user", content: "Where is the lighthouse?" }];
    const request = { model: "m:1", messages, stream: false };

    const answerOf = async (body: unknown = request): Promise<Record<string, unknown>> => (await (await post(body)).json()) as Record<string, unknown>;

    it("chat() answers Ollama's shape: an assistant message, done, done_reason stop, the counts and the durations", { timeout: 5000 }, async () => {
        fake.respond("/api/chat", chat());

        const response = await post(request);
        const answer = (await response.json()) as Record<string, unknown>;

        assert.equal(response.status, 200);
        assert.deepEqual(answer, {
            model: "m:1",
            created_at: "2026-01-01T00:00:00.000000Z",
            message: { role: "assistant", content: CHAT_CONTENT },
            done: true,
            done_reason: "stop",
            total_duration: 1_500_000_000,
            load_duration: 5_000_000,
            prompt_eval_count: fakeTokenCount("Be short.") + fakeTokenCount("Where is the lighthouse?"),
            prompt_eval_duration: 200_000_000,
            eval_count: fakeTokenCount(CHAT_CONTENT),
            eval_duration: 900_000_000
        });
        assert.equal(CHAT_CONTENT, "The answer [F1].");
        assert.deepEqual(fake.requests.at(-1), { method: "POST", path: "/api/chat", body: request });
    });

    it("chat() takes the content as a text or as a function of the request, and eval_count follows it", { timeout: 5000 }, async () => {
        fake.respond("/api/chat", chat({ content: "a much longer invented answer" }));
        const fixed = await answerOf();

        assert.deepEqual(fixed.message, { role: "assistant", content: "a much longer invented answer" });
        assert.equal(fixed.eval_count, fakeTokenCount("a much longer invented answer"));

        fake.respond("/api/chat", chat({ content: (body) => `you asked: ${body.messages[1].content}` }));

        assert.deepEqual((await answerOf()).message, { role: "assistant", content: "you asked: Where is the lighthouse?" });
    });

    it("chat() can report chosen counts, done, done_reason, durations and a thinking field", { timeout: 5000 }, async () => {
        fake.respond("/api/chat", chat({ promptTokens: 0, evalTokens: 2 ** 31, done: false, doneReason: "length", thinking: "hmm", durationsNs: { load_duration: 7 } }));

        const answer = await answerOf();

        assert.equal(answer.prompt_eval_count, 0, "0 is a count, not 'no option'");
        assert.equal(answer.eval_count, 2 ** 31);
        assert.equal(answer.done, false);
        assert.equal(answer.done_reason, "length");
        assert.equal(answer.load_duration, 7);
        assert.equal(answer.eval_duration, 900_000_000, "the other durations are the usual ones");
        assert.deepEqual(answer.message, { role: "assistant", content: CHAT_CONTENT, thinking: "hmm" });
    });

    it("chat() leaves out the fields named in omit", { timeout: 5000 }, async () => {
        fake.respond("/api/chat", chat({ omit: ["eval_count", "message"] }));

        const answer = await answerOf();

        assert.equal("eval_count" in answer, false);
        assert.equal("message" in answer, false);
        assert.equal("prompt_eval_count" in answer, true);
    });

    it("chat() runs beforeAnswer with the request before it answers", { timeout: 5000 }, async () => {
        let seen: unknown;
        fake.respond("/api/chat", chat({ beforeAnswer: (body) => { seen = body; } }));

        await answerOf();

        assert.deepEqual(seen, request);
    });

    it("chat() with padToBytes answers a well-shaped body of exactly that many bytes, with its Content-Length or chunked", { timeout: 8000 }, async () => {
        for (const chunked of [false, true]) {
            fake.respond("/api/chat", chat({ padToBytes: 1_000_000, chunked }));

            const response = await post(request);
            const raw = await response.text();
            const answer = JSON.parse(raw) as { message: { content: string }; pad: string };

            assert.equal(Buffer.byteLength(raw), 1_000_000);
            assert.equal(response.headers.get("content-length"), chunked ? null : "1000000");
            assert.ok(answer.pad.startsWith(PAD_MARKER));
            assert.equal(answer.message.content, CHAT_CONTENT);
        }
    });

    it("chat() answers an empty list of messages like Ollama's load: empty content, done_reason load, no counts or durations", { timeout: 5000 }, async () => {
        fake.respond("/api/chat", chat({ content: "never sent", promptTokens: 5 }));

        const answer = await answerOf({ model: "m:1", messages: [] });

        assert.deepEqual(answer, {
            model: "m:1",
            created_at: "2026-01-01T00:00:00.000000Z",
            message: { role: "assistant", content: "" },
            done: true,
            done_reason: "load"
        });
    });

    it("chat() answers 400 when the body has no list of messages", { timeout: 5000 }, async () => {
        fake.respond("/api/chat", chat());

        assert.equal((await post({ model: "m:1" })).status, 400);
    });
});
