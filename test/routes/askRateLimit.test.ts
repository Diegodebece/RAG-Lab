import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import request from "supertest";

// The per-minute counter of questions (QUESTIONS_PER_MINUTE, 3 here) is one for /search and /ask together: it counts before the
// body is read, the refused requests too, one counter per user id (a logout and a login do not reset it). The other limits are
// out of the way.
process.env.SECRET_KEY = "test-secret-only-for-these-tests-0123456789";
process.env.QUESTIONS_PER_MINUTE = "3";
process.env.AUTHENTICATED_REQUESTS_PER_MINUTE = "100000";
process.env.REQUESTS_PER_ADDRESS_PER_MINUTE = "100000";

const { app } = await import("../../src/app.js");
const { closeTestPools, ownerPool, resetTestDatabase } = await import("../db/testDatabase.js");
const { createTestUser, makePasswordHash } = await import("./testUsers.js");

const TOO_MANY = { message: "Too many requests, please try again later" };

before(resetTestDatabase);

beforeEach(() => ownerPool.query("TRUNCATE users CASCADE"));

after(closeTestPools);

type Auth = [string, string];

const post = (route: "ask" | "search", auth: Auth, documentId: string, body: unknown) =>
    request(app).post(`/v1/documents/${documentId}/${route}`).set(...auth).send(body as object);

describe("the questions per minute of one user, /search and /ask together", () => {
    it("counts both routes on one counter: two searches and an ask use up the minute, and the fourth of either is a 429", { timeout: 20_000 }, async () => {
        const ana = await createTestUser({ email: "ana@example.com" });
        const documentId = randomUUID();

        assert.equal((await post("search", ana.auth, documentId, {})).status, 400);
        assert.equal((await post("search", ana.auth, documentId, {})).status, 400);
        const third = await post("ask", ana.auth, documentId, {});
        assert.equal(third.status, 400, JSON.stringify(third.body));

        for (const route of ["ask", "search"] as const) {
            const fourth = await post(route, ana.auth, documentId, { question: "A valid question?" });

            assert.equal(fourth.status, 429, route);
            assert.deepEqual(fourth.body, TOO_MANY, route);
        }
    });

    it("counts an ask before its body is read: too large, broken JSON and empty bodies count, and the fourth is a 429", { timeout: 20_000 }, async () => {
        const ana = await createTestUser({ email: "ana@example.com" });
        const documentId = randomUUID();

        assert.equal((await post("ask", ana.auth, documentId, { question: "a".repeat(17_000) })).status, 413);
        assert.equal((await request(app).post(`/v1/documents/${documentId}/ask`).set(...ana.auth).set("Content-Type", "application/json").send("{\"question\": ")).status, 400);
        assert.equal((await post("ask", ana.auth, documentId, {})).status, 400);

        const fourth = await post("ask", ana.auth, documentId, { question: "a".repeat(17_000) });

        assert.equal(fourth.status, 429);
        assert.deepEqual(fourth.body, TOO_MANY);
    });

    it("keeps a separate count for each user", { timeout: 20_000 }, async () => {
        const ana = await createTestUser({ email: "ana@example.com" });
        const bob = await createTestUser({ email: "bob@example.com" });
        const documentId = randomUUID();

        for (let attempt = 1; attempt <= 3; attempt++) {
            assert.equal((await post("ask", ana.auth, documentId, {})).status, 400, `ask ${attempt}`);
        }

        assert.equal((await post("ask", ana.auth, documentId, {})).status, 429);
        assert.equal((await post("ask", bob.auth, documentId, {})).status, 400);
    });

    it("does not give a fresh count after a logout and a login", { timeout: 40_000 }, async () => {
        const password = "correct horse battery staple";
        await createTestUser({ email: "ana@example.com", passwordHash: await makePasswordHash(password) });
        const login = async (): Promise<Auth> => {
            const response = await request(app).post("/v1/auth/login").send({ email: "ana@example.com", password });

            assert.equal(response.status, 200, JSON.stringify(response.body));
            return ["Authorization", `Bearer ${response.body.token as string}`];
        };
        const documentId = randomUUID();
        const first = await login();

        for (let attempt = 1; attempt <= 3; attempt++) {
            assert.equal((await post("ask", first, documentId, {})).status, 400, `ask ${attempt}`);
        }

        assert.equal((await request(app).post("/v1/auth/logout").set(...first)).status, 200);
        const second = await login();
        const afterwards = await post("ask", second, documentId, { question: "A valid question?" });

        assert.equal(afterwards.status, 429, JSON.stringify(afterwards.body));
        assert.deepEqual(afterwards.body, TOO_MANY);
    });
});
