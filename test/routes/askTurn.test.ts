import "./relaxedLimits.js";
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { chat, embeddingsFor, holdRequest, startFakeOllama } from "../doubles/fakeOllama.js";

// An answer holds the model's turn once, for its embedding and its chat: no indexing batch or other question gets between them.
// One question at a time for each user, searches and answers together; at most one question waiting (MAX_WAITING_QUESTIONS, 1
// here); a client that hangs up closes the request to the model server, frees the turn and, once the embedding was sent, counts.
process.env.SECRET_KEY = "test-secret-only-for-these-tests-0123456789";
process.env.MAX_WAITING_QUESTIONS = "1";

const fake = await startFakeOllama();
process.env.OLLAMA_BASE_URL = fake.url;

const { app } = await import("../../src/app.js");
const { closeTestPools, ownerPool, resetTestDatabase } = await import("../db/testDatabase.js");
const { chunkTexts, countRows, readIndex, seedIndex, waitFor } = await import("../documentsFixtures.js");
const { ANSWER, QUESTION, beforeTheAnswer, seedAskable, within } = await import("./askSetup.js");
const { getModelTurnWaitingCount, runWithModelTurnService } = await import("../../src/v1/services/modelTurn.service.js");
const queue = await import("../../src/v1/services/indexingQueue.service.js");

const IN_PROGRESS = { message: "You already have a question in progress, please wait for it to finish" };
const BUSY = { message: "The server is busy, please try again in a few minutes" };

let server: Server;
let baseUrl = "";

// every request the double holds, in the order it arrived, and the way to let it go
interface Arrival {
    path: string;
    input: string[] | null;
    release: () => void;
}

let arrivals: Arrival[] = [];
// whatever a test holds that is not in the list above
let cleanups: (() => Promise<void> | void)[] = [];

// holds each request to the path until the test releases it
const holding = (path: "/api/embed" | "/api/chat") => new Promise<void>((resolve) => {
    arrivals.push({ path, input: null, release: resolve });
});

const holdEmbeddings = (): void => {
    fake.respond("/api/embed", embeddingsFor({ [QUESTION]: [1, 0] }, {
        beforeAnswer: async (input) => {
            const held = holding("/api/embed");
            arrivals[arrivals.length - 1].input = input;
            await held;
        }
    }));
};

const holdChats = (): void => {
    fake.respond("/api/chat", chat({ content: ANSWER, beforeAnswer: () => holding("/api/chat") }));
};

const answerAtOnce = (): void => {
    fake.respond("/api/embed", embeddingsFor({ [QUESTION]: [1, 0] }));
    fake.respond("/api/chat", chat({ content: ANSWER }));
};

before(async () => {
    await resetTestDatabase();
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(async () => {
    await ownerPool.query("TRUNCATE users CASCADE");
    fake.requests.splice(0);
    arrivals = [];
    cleanups = [];
    answerAtOnce();
});

afterEach(async () => {
    answerAtOnce();

    for (const arrival of arrivals) {
        arrival.release();
    }

    for (const cleanup of cleanups) {
        await cleanup();
    }

    await queue.stopIndexingWorkerService();
    await waitFor("the model's line to be empty", async () => (getModelTurnWaitingCount() === 0 ? true : undefined), 10_000);
});

after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await fake.close();
    await closeTestPools();
});

interface Answer {
    status: number;
    body: Record<string, unknown>;
}

const post = async (route: "ask" | "search", token: string, documentId: string, signal?: AbortSignal): Promise<Answer> => {
    const response = await fetch(`${baseUrl}/v1/documents/${documentId}/${route}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ question: QUESTION }),
        signal: signal ?? AbortSignal.timeout(25_000)
    });

    return { status: response.status, body: await response.json() as Record<string, unknown> };
};

const seedAsker = async (email: string) => {
    const { user, document } = await seedAskable(email);

    return { userId: user.id, token: user.token, documentId: document.id };
};

// waits until the double holds its number-th request, failing at once if the question is answered before that
const arrival = async (number: number, pending: Promise<Answer>): Promise<Arrival> => {
    await beforeTheAnswer(`request ${number} reached the model server`, waitFor(`request ${number}`, async () => arrivals[number - 1], 10_000), pending);

    return arrivals[number - 1];
};

const inLine = (count: number, pending: Promise<Answer>): Promise<void> =>
    beforeTheAnswer(`${count} in the model's line`, waitFor(`${count} in line`, async () => (getModelTurnWaitingCount() === count ? true : undefined), 10_000), pending);

const holdTheTurn = (): (() => Promise<void>) => {
    let release: () => void = () => {};
    const holder = runWithModelTurnService(() => new Promise<void>((resolve) => {
        release = resolve;
    }));
    const done = async () => {
        release();
        await holder;
    };
    cleanups.push(done);

    return done;
};

// the turn is free when a task given to it runs
const assertTurnIsFree = async (): Promise<void> => {
    await within(5_000, "the model's turn to be free", runWithModelTurnService(async () => {}));
};

describe("an answer and the model's turn", () => {
    it("holds one turn for the embedding and the chat: an indexing batch queued meanwhile is sent after the chat, never between", { timeout: 60_000 }, async () => {
        const ana = await seedAsker("ana@example.com");
        const building = await seedIndex(ana.documentId, { status: "queued", chunkSize: 500, chunks: chunkTexts("build", 5) });
        holdEmbeddings();
        holdChats();

        const asking = post("ask", ana.token, ana.documentId);
        const embedding = await arrival(1, asking);
        queue.startIndexingWorkerService();
        await inLine(1, asking);
        embedding.release();

        const second = await arrival(2, asking);
        assert.equal(second.path, "/api/chat", "the chat comes right after the embedding, before the batch that waits");
        assert.equal(arrivals.length, 2);
        second.release();

        assert.equal((await within(15_000, "the answer", asking)).status, 200);
        const batch = await waitFor("the batch to be sent", async () => arrivals[2], 15_000);
        assert.deepEqual(batch.input, building.chunks);
        batch.release();
        await waitFor("the build to be ready", async () => ((await readIndex(building.id))?.status === "ready" ? true : undefined), 15_000);
    });

    it("closes the chat and frees the turn when the client hangs up during the chat: the question counts, no run, and the user can ask again", { timeout: 60_000 }, async () => {
        const ana = await seedAsker("ana@example.com");
        const held = holdRequest();
        fake.respond("/api/chat", held.handler);

        const controller = new AbortController();
        const leaving = post("ask", ana.token, ana.documentId, controller.signal);
        leaving.catch(() => {});
        await beforeTheAnswer("the chat reached the model server", held.arrived, leaving);

        controller.abort();
        await assert.rejects(leaving);
        await within(10_000, "the API to close its chat request", held.closed);
        await assertTurnIsFree();
        assert.equal(await countRows("question_usage", "user_id = $1", [ana.userId]), 1);
        assert.equal(await countRows("runs"), 0);

        answerAtOnce();
        const next = await post("ask", ana.token, ana.documentId);

        assert.equal(next.status, 200, `neither a 409 nor a 503: ${JSON.stringify(next.body)}`);
    });

    it("counts the question, sends no chat and stores no run when the client hangs up during the embedding", { timeout: 60_000 }, async () => {
        const ana = await seedAsker("ana@example.com");
        const held = holdRequest();
        fake.respond("/api/embed", held.handler);

        const controller = new AbortController();
        const leaving = post("ask", ana.token, ana.documentId, controller.signal);
        leaving.catch(() => {});
        await beforeTheAnswer("the embedding reached the model server", held.arrived, leaving);

        controller.abort();
        await assert.rejects(leaving);
        await within(10_000, "the API to close its embedding request", held.closed);
        await waitFor("the question to be counted", async () => (await countRows("question_usage", "user_id = $1", [ana.userId]) === 1 ? true : undefined), 10_000);
        await assertTurnIsFree();

        assert.deepEqual(fake.requests.map((entry) => entry.path), ["/api/embed"]);
        assert.equal(await countRows("runs"), 0);
    });

    it("sends and counts nothing when the client hangs up while the question waits for the turn", { timeout: 60_000 }, async () => {
        const ana = await seedAsker("ana@example.com");
        const release = holdTheTurn();

        const controller = new AbortController();
        const leaving = post("ask", ana.token, ana.documentId, controller.signal);
        leaving.catch(() => {});
        await inLine(1, leaving);

        controller.abort();
        await assert.rejects(leaving);
        await waitFor("the question to leave the line", async () => (getModelTurnWaitingCount() === 0 ? true : undefined), 10_000);
        await release();
        await assertTurnIsFree();

        assert.deepEqual(fake.requests, []);
        assert.equal(await countRows("question_usage"), 0);
        assert.equal(await countRows("runs"), 0);
    });
});

describe("answers among the other questions", () => {
    for (const [first, second] of [["ask", "search"], ["search", "ask"], ["ask", "ask"]] as const) {
        it(`answers 409 to a user's ${second} while the same user's ${first} is in progress`, { timeout: 40_000 }, async () => {
            const ana = await seedAsker("ana@example.com");
            holdEmbeddings();

            const running = post(first, ana.token, ana.documentId);
            const embedding = await arrival(1, running);
            const refused = await post(second, ana.token, ana.documentId);

            assert.equal(refused.status, 409, JSON.stringify(refused.body));
            assert.deepEqual(refused.body, IN_PROGRESS);
            assert.equal(fake.requests.length, 1, "the refused one sent nothing");

            fake.respond("/api/embed", embeddingsFor({ [QUESTION]: [1, 0] }));
            embedding.release();
            assert.equal((await within(15_000, "the first answer", running)).status, 200);
        });
    }

    it("answers 503 busy to an answer that would have to wait in a full line, and sends and counts nothing for it", { timeout: 40_000 }, async () => {
        const [ana, bob] = [await seedAsker("ana@example.com"), await seedAsker("bob@example.com")];
        const release = holdTheTurn();

        const waiting = post("ask", ana.token, ana.documentId);
        await inLine(1, waiting);
        const refused = await post("ask", bob.token, bob.documentId);

        assert.equal(refused.status, 503, JSON.stringify(refused.body));
        assert.deepEqual(refused.body, BUSY);
        assert.equal(await countRows("question_usage", "user_id = $1", [bob.userId]), 0);

        await release();
        assert.equal((await within(15_000, "ana's answer", waiting)).status, 200);
        assert.deepEqual(fake.requests.map((entry) => entry.path), ["/api/embed", "/api/chat"], "only ana's question reached the model server");
    });
});
