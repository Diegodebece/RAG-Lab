import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { interpretStructuredAnswer } from "../../src/v1/utils/structuredAnswer.util.js";
import { INSUFFICIENT_EVIDENCE_ANSWERS } from "../../src/v1/utils/answerPrompt.util.js";
import type { Fragment } from "../../src/v1/types/runs.type.js";

// Ported from RAG Web (test/utils/structuredAnswer.test.ts). Where RAG Web threw a message, the result carries a reason
// code, which is stored with the run; nothing of the model's reply is in it.
const fragments: Fragment[] = [
    { id: "F1", chunkIndex: 0, text: "Holmes lived at 221B Baker Street.", retrieval: "match", score: 0.8 },
    { id: "F2", chunkIndex: 1, text: "Watson shared the rooms.", retrieval: "neighbor" }
];

const reply = (value: unknown): string => JSON.stringify(value);

const answerable = (answer: string): string => reply({ answerable: true, answer });

const assertFailure = (raw: string, failure: string, given: Fragment[] = fragments): void => {
    assert.deepEqual(interpretStructuredAnswer(raw, given, "en"), { ok: false, failure }, raw);
};

describe("interpretStructuredAnswer: a reply that keeps the contract", () => {
    it("returns the trimmed answer when it is answerable and correctly cited", () => {
        assert.deepEqual(interpretStructuredAnswer(answerable("  221B Baker Street [F1].  "), fragments, "en"), { ok: true, answer: "221B Baker Street [F1]." });
    });

    it("answerable false gives the fallback of the language", () => {
        for (const language of ["en", "es"] as const) {
            assert.deepEqual(
                interpretStructuredAnswer(reply({ answerable: false, answer: "" }), fragments, language),
                { ok: true, answer: INSUFFICIENT_EVIDENCE_ANSWERS[language] }
            );
        }
    });

    it("answerable false ignores whatever the answer field says", () => {
        assert.deepEqual(
            interpretStructuredAnswer(reply({ answerable: false, answer: "SECRET-MARKER [F9]" }), fragments, "en"),
            { ok: true, answer: INSUFFICIENT_EVIDENCE_ANSWERS.en }
        );
    });

    it("returns a Spanish answer that is correctly cited", () => {
        assert.deepEqual(
            interpretStructuredAnswer(answerable("En el 221B de Baker Street [F1]."), fragments, "es"),
            { ok: true, answer: "En el 221B de Baker Street [F1]." }
        );
    });

    it("accepts an F-term quoted from the document, such as a key name", () => {
        const keyFragments: Fragment[] = [{ id: "F1", chunkIndex: 0, text: "Press F5 to refresh the page.", retrieval: "match", score: 0.9 }];

        assert.deepEqual(
            interpretStructuredAnswer(answerable("Press F5 to refresh the page [F1]."), keyFragments, "en"),
            { ok: true, answer: "Press F5 to refresh the page [F1]." }
        );
    });

    it("counts an F9 that the fragment holds only with a zero-width space inside as a source term: the check reads the filtered text", () => {
        const hidden: Fragment[] = [{ id: "F1", chunkIndex: 0, text: `The F${String.fromCodePoint(0x200b)}9 lever opens the gate.`, retrieval: "match", score: 0.9 }];

        assert.deepEqual(
            interpretStructuredAnswer(answerable("Pull the F9 lever [F1]."), hidden, "en"),
            { ok: true, answer: "Pull the F9 lever [F1]." }
        );
    });
});

describe("interpretStructuredAnswer: each break of the contract has its reason code", () => {
    it("invalid_json for a reply that is not JSON", () => {
        assertFailure("Baker Street [F1]", "invalid_json");
        assertFailure("", "invalid_json");
        assertFailure("{\"answerable\":true,\"answer\":\"cut", "invalid_json");
    });

    it("invalid_shape when fields are missing or have the wrong type, or the reply is not an object", () => {
        for (const value of [{ answer: "x [F1]" }, { answerable: "yes", answer: "x [F1]" }, { answerable: true }, { answerable: true, answer: 1 }, null, [], "x [F1]", 7]) {
            assertFailure(reply(value), "invalid_shape");
        }
    });

    it("empty_answer when an answerable reply is empty or only spaces", () => {
        assertFailure(answerable(""), "empty_answer");
        assertFailure(answerable("  \n "), "empty_answer");
    });

    it("empty_answer when an answerable reply is a fallback sentence of any language", () => {
        assertFailure(answerable(INSUFFICIENT_EVIDENCE_ANSWERS.en), "empty_answer");
        assertFailure(answerable(INSUFFICIENT_EVIDENCE_ANSWERS.es), "empty_answer");
    });

    it("invalid_citations when an answerable reply cites nothing", () => {
        assertFailure(answerable("Baker Street."), "invalid_citations");
    });

    it("invalid_citations when it cites an id that was not sent", () => {
        assertFailure(answerable("Baker Street [F5]."), "invalid_citations");
        assertFailure(answerable("Baker Street [F1, F3]."), "invalid_citations");
        assertFailure(answerable("Baker Street [F1], see F9."), "invalid_citations");
    });
});
