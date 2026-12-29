import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { NextFunction, Request, Response } from "express";
import { chat, embeddingsFor, holdRequest, startFakeOllama } from "../doubles/fakeOllama.js";

// The search controller (finding F9, round 2): it aborts the search when the client goes away, through res.on("close"). A request whose
// socket is already closed when the controller starts (the client hung up while the request waited in the middleware before it) never
// gets a "close" event again, so nothing would abort the search: it would embed the question, store a run and count it for nobody. The
// controller aborts at once when res.closed or req.socket.destroyed is already true. req.destroyed says nothing about the client: it is
// also true of a request whose body was read to its end, which is how a gzip body arrives (audit finding F2). The request and the
// response are small stand-ins (the controller reads req.user, req.params.id, req.validatedBody, req.socket.destroyed and res.closed /
// res.writableFinished / res.on / res.status / res.json); the service behind them is the real one, with the real database and the fake
// Ollama.
//
// Contract chosen: a closed request is not answered at all (res.json is never called); what the controller does with the
// cancellation (next(error) or nothing) is not asserted.
process.env.SECRET_KEY = "test-secret-only-for-these-tests-0123456789";

const fake = await startFakeOllama();
process.env.OLLAMA_BASE_URL = fake.url;

const { searchDocument } = await import("../../src/v1/controllers/runs.controller.js");
const { closeTestPools, ownerPool, resetTestDatabase } = await import("../db/testDatabase.js");
const { createTestUser } = await import("../routes/testUsers.js");
const { countRows, seedDocument, seedIndex } = await import("../documentsFixtures.js");
const { beforeTheAnswer, within } = await import("../routes/askSetup.js");

const QUESTION = "What colour is the sky?";

before(resetTestDatabase);

beforeEach(async () => {
    await ownerPool.query("TRUNCATE users CASCADE");
    fake.requests.splice(0);
    fake.respond("/api/embed", embeddingsFor({ [QUESTION]: [1, 0] }));
});

after(async () => {
    await fake.close();
    await closeTestPools();
});

const embedRequests = () => fake.requests.filter((entry) => entry.path === "/api/embed");

interface FakeResponse extends EventEmitter {
    closed: boolean;
    writableFinished: boolean;
    statusCode: number | undefined;
    body: unknown;
    status: (code: number) => FakeResponse;
    json: (body: unknown) => FakeResponse;
}

const makeResponse = (closed: boolean): FakeResponse => {
    const response = new EventEmitter() as FakeResponse;

    response.closed = closed;
    response.writableFinished = false;
    response.statusCode = undefined;
    response.body = undefined;
    response.status = (code) => {
        response.statusCode = code;
        return response;
    };
    response.json = (body) => {
        response.body = body;
        return response;
    };

    return response;
};

// destroyed is the request stream's flag, socketDestroyed the connection's: a client that is gone has both
const makeRequest = (userId: string, documentId: string, destroyed: boolean, socketDestroyed = destroyed): Request<{ id: string }> =>
    ({
        user: { id: userId, role: "user", expiresAt: 0 },
        params: { id: documentId },
        validatedBody: { question: QUESTION },
        destroyed,
        socket: { destroyed: socketDestroyed }
    }) as unknown as Request<{ id: string }>;

const seedSearcher = async () => {
    const user = await createTestUser({ email: "ana@example.com" });
    const document = await seedDocument(user.id, { filename: "notes.txt" });
    await seedIndex(document.id, { status: "ready", chunkSize: 1000, chunks: ["one", "two", "three"], vectors: [[1, 0], [3, 4], [0, 1]] });

    return { user, documentId: document.id };
};

// runs the controller and gives back what it did with the response and with next
const run = async (request: Request<{ id: string }>, response: FakeResponse): Promise<{ errors: unknown[] }> => {
    const errors: unknown[] = [];
    const next: NextFunction = (error?: unknown) => {
        if (error !== undefined) {
            errors.push(error);
        }
    };

    await searchDocument(request, response as unknown as Response, next);

    return { errors };
};

describe("searchDocument: a client that is already gone when the controller starts", () => {
    it("does not embed the question, store a run or count the question when the response is already closed", { timeout: 20_000 }, async () => {
        const { user, documentId } = await seedSearcher();
        const response = makeResponse(true);

        await run(makeRequest(user.id, documentId, false), response);

        assert.deepEqual(embedRequests(), [], "nothing was sent to Ollama for a client that is not there");
        assert.equal(await countRows("runs"), 0);
        assert.equal(await countRows("question_usage"), 0, "the question never reached the model, so it is free");
        assert.equal(response.body, undefined, "nobody is answered");
    });

    it("does not embed the question, store a run or count the question when the request is already destroyed", { timeout: 20_000 }, async () => {
        const { user, documentId } = await seedSearcher();
        const response = makeResponse(false);

        await run(makeRequest(user.id, documentId, true), response);

        assert.deepEqual(embedRequests(), []);
        assert.equal(await countRows("runs"), 0);
        assert.equal(await countRows("question_usage"), 0);
        assert.equal(response.body, undefined);
    });

    it("does not embed the question when the socket is destroyed, whatever the request stream says", { timeout: 20_000 }, async () => {
        const { user, documentId } = await seedSearcher();
        const response = makeResponse(false);

        await run(makeRequest(user.id, documentId, false, true), response);

        assert.deepEqual(embedRequests(), []);
        assert.equal(await countRows("question_usage"), 0);
        assert.equal(response.body, undefined);
    });

    it("answers a client whose socket is open although the request stream is destroyed, as one whose body was read to its end is", { timeout: 20_000 }, async () => {
        const { user, documentId } = await seedSearcher();
        const response = makeResponse(false);

        const outcome = await run(makeRequest(user.id, documentId, true, false), response);

        assert.deepEqual(outcome.errors, []);
        assert.equal(response.statusCode, 200);
        assert.equal(await countRows("runs"), 1);
    });

    it("frees the user's place: a live request of the same user is answered right after, not refused with 409", { timeout: 20_000 }, async () => {
        const { user, documentId } = await seedSearcher();

        await run(makeRequest(user.id, documentId, true), makeResponse(false));
        const live = makeResponse(false);
        const outcome = await run(makeRequest(user.id, documentId, false), live);

        assert.deepEqual(outcome.errors, []);
        assert.equal(live.statusCode, 200);
    });
});

// askDocument (layer 6) has the same abort handling as searchDocument. It is read from the module object, so that the tests of
// searchDocument run while it does not exist.
const controller = await import("../../src/v1/controllers/runs.controller.js");

const runAsk = async (request: Request<{ id: string }>, response: FakeResponse): Promise<{ errors: unknown[] }> => {
    const askDocument = (controller as Record<string, unknown>).askDocument as typeof searchDocument | undefined;

    assert.equal(typeof askDocument, "function", "askDocument is not exported by runs.controller.ts yet");

    const errors: unknown[] = [];
    await askDocument?.(request, response as unknown as Response, (error?: unknown) => {
        if (error !== undefined) {
            errors.push(error);
        }
    });

    return { errors };
};

const chatRequests = () => fake.requests.filter((entry) => entry.path === "/api/chat");

describe("askDocument: a client that goes away", () => {
    beforeEach(() => fake.respond("/api/chat", chat()));

    for (const [label, closed, destroyed] of [["the response is already closed", true, false], ["the request is already destroyed", false, true]] as const) {
        it(`calls no model, stores and counts nothing and answers nobody when ${label}`, { timeout: 20_000 }, async () => {
            const { user, documentId } = await seedSearcher();
            const response = makeResponse(closed);

            await runAsk(makeRequest(user.id, documentId, destroyed), response);

            assert.deepEqual(fake.requests, []);
            assert.equal(await countRows("runs"), 0);
            assert.equal(await countRows("question_usage"), 0);
            assert.equal(response.body, undefined);
        });
    }

    it("calls no model when the socket is destroyed, whatever the request stream says", { timeout: 20_000 }, async () => {
        const { user, documentId } = await seedSearcher();
        const response = makeResponse(false);

        await runAsk(makeRequest(user.id, documentId, false, true), response);

        assert.deepEqual(fake.requests, []);
        assert.equal(await countRows("question_usage"), 0);
        assert.equal(response.body, undefined);
    });

    it("answers a client whose socket is open although the request stream is destroyed", { timeout: 20_000 }, async () => {
        const { user, documentId } = await seedSearcher();
        const response = makeResponse(false);

        const outcome = await runAsk(makeRequest(user.id, documentId, true, false), response);

        assert.deepEqual(outcome.errors, []);
        assert.equal(response.statusCode, 200);
        assert.equal(await countRows("runs"), 1);
    });

    // The client goes away after the question was embedded and before the chat: the connection is closed at the moment the API
    // counts the question, which is between the two, so nothing has to be timed.
    it("sends no chat when the connection closes between the embedding and the chat: the question counted, no run, nobody answered", { timeout: 20_000 }, async (t) => {
        const { user, documentId } = await seedSearcher();
        const response = makeResponse(false);
        const { pool } = await import("../../src/v1/config/db.config.js");
        const query = pool.query.bind(pool) as (...args: unknown[]) => Promise<unknown>;
        let closedAtTheCount = false;

        t.mock.method(pool, "query", ((...args: unknown[]) => {
            if (typeof args[0] === "string" && args[0].includes("INSERT INTO question_usage")) {
                closedAtTheCount = true;
                response.closed = true;
                response.emit("close");
            }

            return query(...args);
        }) as unknown as typeof pool.query);

        await within(10_000, "the controller to end", runAsk(makeRequest(user.id, documentId, false), response));

        assert.equal(closedAtTheCount, true, "the connection was closed at the count");
        assert.equal(embedRequests().length, 1);
        assert.deepEqual(chatRequests(), []);
        assert.equal(await countRows("question_usage"), 1);
        assert.equal(await countRows("runs"), 0);
        assert.equal(response.body, undefined);
    });

    it("aborts the chat when the connection closes before the response is finished: no run, nobody answered, the question counted", { timeout: 20_000 }, async () => {
        const { user, documentId } = await seedSearcher();
        const held = holdRequest();
        fake.respond("/api/chat", held.handler);
        const response = makeResponse(false);

        const outcome = runAsk(makeRequest(user.id, documentId, false), response);
        await beforeTheAnswer("the chat reached the model server", held.arrived, outcome.then(() => ({ status: response.statusCode ?? 0, body: response.body })));
        response.closed = true;
        response.emit("close");

        await within(10_000, "the API to close its chat request", held.closed);
        await within(10_000, "the controller to end", outcome);
        assert.equal(response.body, undefined);
        assert.equal(await countRows("runs"), 0);
        assert.equal(await countRows("question_usage"), 1);
    });

    it("answers 200 with the run for a client that is there: the control of the tests above", { timeout: 20_000 }, async () => {
        const { user, documentId } = await seedSearcher();
        const response = makeResponse(false);

        const outcome = await runAsk(makeRequest(user.id, documentId, false), response);

        assert.deepEqual(outcome.errors, []);
        assert.equal(response.statusCode, 200);
        assert.equal(chatRequests().length, 1);
        assert.equal(await countRows("runs"), 1);
    });
});

// the control: the same stand-ins with a client that is there, so the tests above fail for the closed socket and not for the stand-ins
describe("searchDocument: a client that is there", () => {
    it("answers 200 with the run, sends one embedding to Ollama and stores the run", { timeout: 20_000 }, async () => {
        const { user, documentId } = await seedSearcher();
        const response = makeResponse(false);

        const outcome = await run(makeRequest(user.id, documentId, false), response);

        assert.deepEqual(outcome.errors, []);
        assert.equal(response.statusCode, 200);
        assert.equal((response.body as { success: boolean }).success, true);
        assert.equal(embedRequests().length, 1);
        assert.equal(await countRows("runs"), 1);
    });

    it("still aborts a search when the connection closes later, before the response is finished: nothing is stored for a question that was never sent", { timeout: 20_000 }, async () => {
        const { user, documentId } = await seedSearcher();
        const response = makeResponse(false);
        // a client that hangs up as soon as the controller is running
        const outcome = run(makeRequest(user.id, documentId, false), response);
        response.closed = true;
        response.emit("close");
        await outcome;

        // the abort came before the question reached the model, so nothing was sent, stored or counted, and nobody was answered
        assert.equal(response.body, undefined);
        assert.deepEqual(embedRequests(), []);
        assert.equal(await countRows("runs"), 0);
    });
});
