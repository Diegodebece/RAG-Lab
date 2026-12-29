import "./relaxedLimits.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import request from "supertest";
import { chat, embeddingsFor, startFakeOllama } from "../doubles/fakeOllama.js";

// The questions of one user in a day (MAX_QUESTIONS_PER_DAY, 3 here): searches and answers count together, from the
// question_usage rows of the last 24 hours, and never from the stored runs.
process.env.SECRET_KEY = "test-secret-only-for-these-tests-0123456789";
process.env.MAX_QUESTIONS_PER_DAY = "3";

const fake = await startFakeOllama();
process.env.OLLAMA_BASE_URL = fake.url;

const { app } = await import("../../src/app.js");
const { closeTestPools, ownerPool, resetTestDatabase } = await import("../db/testDatabase.js");
const { countRows, seedQuestionUsage, seedRun } = await import("../documentsFixtures.js");
const { ANSWER, FAR_VECTORS, QUESTION, seedAskable } = await import("./askSetup.js");

const DAILY = { message: "You have reached the daily limit of questions, please try again later" };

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

const post = (route: "ask" | "search", auth: [string, string], documentId: string) =>
    request(app).post(`/v1/documents/${documentId}/${route}`).set(...auth).send({ question: QUESTION });

describe("the questions of the day, searches and answers together (MAX_QUESTIONS_PER_DAY, 3 here)", () => {
    it("lets the third question of the day in and answers 429 to the fourth, ask or search, sending and storing nothing for it", { timeout: 30_000 }, async () => {
        const { user, document } = await seedAskable("ana@example.com");
        await seedQuestionUsage(user.id, 1, 2);

        assert.equal((await post("search", user.auth, document.id)).status, 200, "the second question of the day");
        const third = await post("ask", user.auth, document.id);
        assert.equal(third.status, 200, JSON.stringify(third.body));
        const sent = fake.requests.length;

        for (const route of ["ask", "search"] as const) {
            const refused = await post(route, user.auth, document.id);

            assert.equal(refused.status, 429, `${route}: ${JSON.stringify(refused.body)}`);
            assert.deepEqual(refused.body, DAILY, route);
        }

        assert.equal(fake.requests.length, sent, "a refused question sends nothing");
        assert.equal(await countRows("question_usage"), 3);
        assert.equal(await countRows("runs"), 2);
    });

    it("counts an answer that matched nothing", { timeout: 30_000 }, async () => {
        const { user, document } = await seedAskable("ana@example.com", { vectors: FAR_VECTORS });
        await seedQuestionUsage(user.id, 2, 1);

        const third = await post("ask", user.auth, document.id);

        assert.equal(third.status, 200, JSON.stringify(third.body));
        assert.equal(third.body.data.status, "no_match");
        assert.equal((await post("ask", user.auth, document.id)).status, 429);
    });

    it("counts the usage rows and not the stored answer runs: three seeded answer runs are not a day's limit", { timeout: 30_000 }, async () => {
        const { user, document } = await seedAskable("ana@example.com");

        for (const status of ["answered", "insufficient_evidence", "no_match"] as const) {
            await seedRun(user.id, { kind: "answer", status });
        }

        const response = await post("ask", user.auth, document.id);

        assert.equal(response.status, 200, JSON.stringify(response.body));
        assert.equal(await countRows("question_usage"), 1);
    });
});
