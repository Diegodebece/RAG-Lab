import { describe, it } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import request from "supertest";
import type { ObjectSchema } from "joi";
import * as runsValidator from "../../src/v1/validators/runs.validator.js";
import { validateBodyMiddleware } from "../../src/v1/middlewares/validateBody.middleware.js";
import { errorMiddleware } from "../../src/v1/middlewares/error.middleware.js";
import { QUESTION_MAX_CHARACTERS } from "../../src/v1/config/limits.config.js";
import { DEFAULT_SETTINGS, assertDetails } from "../configurationFixtures.js";

// The body of an answer: the question, the profile to start from and the settings that win over it. An answer runs with all
// eleven settings. Tested through validateBodyMiddleware, which is how the route reads it.
const askSchema = (): ObjectSchema => {
    const { askDocumentSchema } = runsValidator;
    assert.ok(askDocumentSchema, "askDocumentSchema is not exported by runs.validator.ts yet");

    return askDocumentSchema;
};

const validate = async (body: object) => {
    const app = express();
    app.use(express.json());
    app.post("/ask", validateBodyMiddleware(askSchema()), (req, res) => {
        res.json({ validatedBody: req.validatedBody });
    });
    app.use(errorMiddleware);

    return request(app).post("/ask").send(body);
};

const assertRefused = async (body: object, detail: string): Promise<void> => {
    const response = await validate(body);

    assert.equal(response.status, 400, detail);
    assert.equal(response.body.message, "Validation error");
    assertDetails(response.body.details, [detail]);
};

const PROFILE_ID = "3f2b8c1a-9d4e-4b7a-8c2d-1e5f6a7b8c9d";

describe("askDocumentSchema", () => {
    it("accepts a body with only a question", async () => {
        const response = await validate({ question: "Where is the lighthouse?" });

        assert.equal(response.status, 200);
        assert.deepEqual(response.body.validatedBody, { question: "Where is the lighthouse?" });
    });

    it("accepts a profileId and every one of the eleven settings in overrides", async () => {
        const overrides = {
            ...DEFAULT_SETTINGS,
            chunkSize: 500,
            retrievalMode: "vector_query_instruction_document",
            topK: 7,
            minScore: 0.45,
            neighborWindow: 2,
            temperature: 0.5,
            maxTokens: 200,
            answerLanguage: "es",
            answerMode: "structured"
        };
        assert.equal(Object.keys(overrides).length, 11);
        const body = { question: "Where is the lighthouse?", profileId: PROFILE_ID, overrides };

        const response = await validate(body);

        assert.equal(response.status, 200, JSON.stringify(response.body));
        assert.deepEqual(response.body.validatedBody, body);
    });

    it("refuses a value outside its cap", async () => {
        for (const overrides of [{ maxTokens: 1025 }, { temperature: 1.01 }, { answerMode: "evil" }, { answerLanguage: "fr" }, { smallModel: "gpt-oss:20b" }]) {
            const response = await validate({ question: "q", overrides });

            assert.equal(response.status, 400, JSON.stringify(overrides));
            assert.equal(response.body.details.length, 1, JSON.stringify(response.body));
        }
    });

    it("refuses configuration, configurationHash, kind and fixed at the top level: nothing a run stores comes from the client", async () => {
        for (const key of ["configuration", "configurationHash", "kind", "fixed"]) {
            await assertRefused({ question: "q", [key]: "x" }, `"${key}" is not allowed`);
        }
    });

    it("applies the question rules of the search: trimmed, required, a string, not empty and not too long", async () => {
        const trimmed = await validate({ question: "  Who?  " });
        assert.deepEqual(trimmed.body.validatedBody, { question: "Who?" });

        const longest = await validate({ question: ` ${"q".repeat(QUESTION_MAX_CHARACTERS)} ` });
        assert.equal(longest.status, 200);

        await assertRefused({}, "Question is required");
        await assertRefused({ question: 7 }, "Question must be a string");
        await assertRefused({ question: "   " }, "Question cannot be empty");
        await assertRefused({ question: "q".repeat(QUESTION_MAX_CHARACTERS + 1) }, `Question cannot have more than ${QUESTION_MAX_CHARACTERS} characters`);
    });

    it("echoes an unknown top-level key of 10,000 characters as its first 64 and an ellipsis", async () => {
        await assertRefused({ question: "q", ["k".repeat(10_000)]: 1 }, `"${"k".repeat(64)}${String.fromCodePoint(0x2026)}" is not allowed`);
    });
});
