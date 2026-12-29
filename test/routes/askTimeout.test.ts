import "./relaxedLimits.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { chat, embeddings, embeddingsFor, holdRequest, startFakeOllama } from "../doubles/fakeOllama.js";

// The time an answer may take (MAX_QUESTION_SECONDS, 1 second here): one deadline covers the wait for the model's turn, the
// embedding and the chat, and each gets only what is left (never OLLAMA_TIMEOUT_MS, two minutes). Under 250 ms left, the chat is
// not sent. A question whose embedding was done counts toward the day, whatever becomes of the chat.
process.env.SECRET_KEY = "test-secret-only-for-these-tests-0123456789";
process.env.MAX_QUESTION_SECONDS = "1";

const fake = await startFakeOllama();
process.env.OLLAMA_BASE_URL = fake.url;

const { app } = await import("../../src/app.js");
const { closeTestPools, ownerPool, resetTestDatabase } = await import("../db/testDatabase.js");
const { countRows, waitFor } = await import("../documentsFixtures.js");
const { ANSWER, QUESTION, beforeTheAnswer, seedAskable, within } = await import("./askSetup.js");
const { getModelTurnWaitingCount, runWithModelTurnService } = await import("../../src/v1/services/modelTurn.service.js");

const TIMED_OUT = { message: "The model server did not answer in time" };

before(resetTestDatabase);

beforeEach(async () => {
    await ownerPool.query("TRUNCATE users CASCADE");
    fake.requests.splice(0);
    fake.respond("/api/embed", embeddingsFor({ [QUESTION]: [1, 0] }));
    fake.respond("/api/chat", chat({ content: ANSWER }));
});

after(async () => {
    await fake.close();
    await closeTestPools();
});

const sleep = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

const ask = (auth: [string, string], documentId: string) =>
    Promise.resolve(request(app).post(`/v1/documents/${documentId}/ask`).set(...auth).send({ question: QUESTION }));

const chatRequests = () => fake.requests.filter((entry) => entry.path === "/api/chat");

// takes the model's turn the way an indexing batch does, until the returned function is called
const holdTheTurn = (): (() => Promise<void>) => {
    let release: () => void = () => {};
    const holder = runWithModelTurnService(() => new Promise<void>((resolve) => {
        release = resolve;
    }));

    return async () => {
        release();
        await holder;
    };
};

// how long the model server saw the chat open: from its arrival until the API closed it
const chatOpenTime = async (held: ReturnType<typeof holdRequest>, pending: Promise<{ status: number; body: unknown }>): Promise<number> => {
    await beforeTheAnswer("the chat reached the model server", held.arrived, pending);
    const arrived = Date.now();
    await within(10_000, "the API to close its chat request", held.closed);

    return Date.now() - arrived;
};

describe("an answer that takes too long", () => {
    it("answers 504 to a chat that does not answer in the time left: the question counts, no run is stored, and the next question is answered", { timeout: 30_000 }, async () => {
        const { user, document } = await seedAskable("ana@example.com");
        const held = holdRequest();
        fake.respond("/api/chat", held.handler);

        const startedAt = Date.now();
        const response = await within(10_000, "the answer", ask(user.auth, document.id));
        const elapsed = Date.now() - startedAt;

        assert.equal(response.status, 504, JSON.stringify(response.body));
        assert.deepEqual(response.body, TIMED_OUT);
        assert.ok(elapsed < 5000, `it gave up after ${elapsed} ms: at MAX_QUESTION_SECONDS, not at OLLAMA_TIMEOUT_MS`);
        await within(5000, "the chat to be closed", held.closed);
        assert.equal(await countRows("runs"), 0);
        assert.equal(await countRows("question_usage"), 1, "the embedding was done");

        fake.respond("/api/chat", chat({ content: ANSWER }));
        const next = await within(10_000, "the next answer", ask(user.auth, document.id));

        assert.equal(next.status, 200, `neither a 409 nor a 503: ${JSON.stringify(next.body)}`);
    });

    it("does not send the chat when under 250 ms are left after the embedding: 504, and the question counts", { timeout: 30_000 }, async () => {
        const { user, document } = await seedAskable("ana@example.com");
        fake.respond("/api/embed", embeddingsFor({ [QUESTION]: [1, 0] }, { beforeAnswer: () => sleep(800) }));

        const response = await within(10_000, "the answer", ask(user.auth, document.id));

        assert.equal(response.status, 504, JSON.stringify(response.body));
        assert.deepEqual(response.body, TIMED_OUT);
        assert.deepEqual(chatRequests(), []);
        assert.equal(await countRows("runs"), 0);
        assert.equal(await countRows("question_usage"), 1);
    });

    it("gives the chat only the time left after the embedding, not the whole time of a question", { timeout: 30_000 }, async () => {
        const { user, document } = await seedAskable("ana@example.com");
        fake.respond("/api/embed", embeddingsFor({ [QUESTION]: [1, 0] }, { beforeAnswer: () => sleep(450) }));
        const held = holdRequest();
        fake.respond("/api/chat", held.handler);
        const pending = ask(user.auth, document.id);

        const open = await chatOpenTime(held, pending);

        assert.equal((await within(10_000, "the answer", pending)).status, 504);
        assert.ok(open < 850, `the chat was open ${open} ms with about 550 ms left of the question's 1000`);
    });

    it("takes the wait for the model's turn out of the chat's time", { timeout: 30_000 }, async () => {
        const { user, document } = await seedAskable("ana@example.com");
        const held = holdRequest();
        fake.respond("/api/chat", held.handler);
        const release = holdTheTurn();

        try {
            const pending = ask(user.auth, document.id);
            await beforeTheAnswer("the question waited for the turn", waitFor("a question in the line", async () => (getModelTurnWaitingCount() === 1 ? true : undefined), 10_000), pending);
            await sleep(450);
            await release();

            const open = await chatOpenTime(held, pending);

            assert.equal((await within(10_000, "the answer", pending)).status, 504);
            assert.ok(open < 850, `the chat was open ${open} ms after about 450 ms of waiting`);
        } finally {
            await release();
        }
    });

    it("answers 503 busy when the turn does not come in the time left, with nothing sent, counted or stored", { timeout: 30_000 }, async () => {
        const { user, document } = await seedAskable("ana@example.com");
        fake.respond("/api/embed", embeddings());
        const release = holdTheTurn();

        try {
            const response = await within(10_000, "the answer", ask(user.auth, document.id));

            assert.equal(response.status, 503, JSON.stringify(response.body));
            assert.deepEqual(response.body, { message: "The server is busy, please try again in a few minutes" });
            assert.deepEqual(fake.requests, []);
            assert.equal(await countRows("runs"), 0);
            assert.equal(await countRows("question_usage"), 0);
        } finally {
            await release();
        }
    });
});
