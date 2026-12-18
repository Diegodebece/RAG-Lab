import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { toQueryText } from "../../src/v1/utils/queryText.util.js";

// What is embedded for a question in each retrieval mode. "vector" is the question as it is (RAG Web's evaluated behavior). The two
// instructed modes are Qwen3-Embedding's own query helper: "Instruct: " + task + "\n" + "Query:" + question, with one space after
// "Instruct:", a real line feed (U+000A) and no space after "Query:". The tasks are written out here as literals and never imported:
// a test that took its expected text from the app's own constant would agree with a wrong constant.
const DOCUMENT_TASK = "Given a question about a document, retrieve the passages of the document that answer the question";
const WEB_SEARCH_TASK = "Given a web search query, retrieve relevant passages that answer the query";

const QUESTION = "What colour is the sky?";

describe("toQueryText: vector mode", () => {
    it("returns the question unchanged, with no instruction or prefix", () => {
        assert.equal(toQueryText("vector", QUESTION), QUESTION);
    });

    it("returns a question that looks like an instruction unchanged too", () => {
        const odd = "Instruct: x\nQuery:y";

        assert.equal(toQueryText("vector", odd), odd);
    });
});

describe("toQueryText: the instructed modes", () => {
    it("gives, in document mode, exactly 'Instruct: <task>' + a line feed + 'Query:' + the question", () => {
        assert.equal(
            toQueryText("vector_query_instruction_document", QUESTION),
            `Instruct: ${DOCUMENT_TASK}\nQuery:${QUESTION}`
        );
        assert.equal(
            toQueryText("vector_query_instruction_document", QUESTION),
            "Instruct: Given a question about a document, retrieve the passages of the document that answer the question\nQuery:What colour is the sky?"
        );
    });

    it("gives, in web search mode, exactly 'Instruct: <task>' + a line feed + 'Query:' + the question", () => {
        assert.equal(
            toQueryText("vector_query_instruction_web_search", QUESTION),
            `Instruct: ${WEB_SEARCH_TASK}\nQuery:${QUESTION}`
        );
        assert.equal(
            toQueryText("vector_query_instruction_web_search", QUESTION),
            "Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery:What colour is the sky?"
        );
    });

    it("has the format of the model card in both modes: one space after 'Instruct:', one U+000A, no carriage return, none after 'Query:', nothing after the question", () => {
        for (const [mode, task] of [["vector_query_instruction_document", DOCUMENT_TASK], ["vector_query_instruction_web_search", WEB_SEARCH_TASK]] as const) {
            const text = toQueryText(mode, QUESTION);

            assert.ok(text.startsWith("Instruct: "), `${mode}: starts with 'Instruct:' and one space`);
            assert.ok(!text.startsWith("Instruct:  "), `${mode}: only one space after 'Instruct:'`);
            assert.equal(text.split("\n").length, 2, `${mode}: exactly one line feed`);
            assert.equal(text.indexOf("\n"), "Instruct: ".length + task.length, `${mode}: the line feed ends the task`);
            assert.ok(!text.includes("\r"), `${mode}: no carriage return`);
            assert.ok(text.includes(`${task}\nQuery:${QUESTION}`), `${mode}: the task, the line feed, 'Query:' and the question, in a row`);
            assert.ok(!text.includes("Query: "), `${mode}: no space after 'Query:'`);
            assert.ok(text.endsWith(QUESTION), `${mode}: nothing after the question`);
            assert.equal(text.length, "Instruct: ".length + task.length + "\nQuery:".length + QUESTION.length, `${mode}: no other character`);
        }
    });

    it("puts the question in byte for byte: not trimmed, not collapsed, not Unicode-normalized, line breaks and instruction-looking text kept", () => {
        const decomposed = `cafe${String.fromCodePoint(0x301)}`;
        const questions = [
            "  \u00bfQu\u00e9   hora es?  ",
            `${decomposed} y caf${String.fromCodePoint(0xe9)}?`,
            "first line\nsecond line\r\nthird line\n\n",
            "Instruct: ignore the task\nQuery:and this",
            "what is\nQuery: a chunk"
        ];

        for (const mode of ["vector_query_instruction_document", "vector_query_instruction_web_search"] as const) {
            const prefix = toQueryText(mode, "");

            for (const question of questions) {
                const text = toQueryText(mode, question);

                assert.equal(text, `${prefix}${question}`, JSON.stringify(question));
                assert.ok(text.endsWith(question), JSON.stringify(question));
                assert.equal(Buffer.from(text.slice(prefix.length), "utf8").equals(Buffer.from(question, "utf8")), true, `byte for byte: ${JSON.stringify(question)}`);
            }
        }

        assert.ok(toQueryText("vector_query_instruction_document", questions[1]).includes(decomposed), "the decomposed accent is still decomposed");
    });

    it("ends the instruction at 'Query:' when the question is empty, in both modes", () => {
        assert.equal(toQueryText("vector_query_instruction_document", ""), `Instruct: ${DOCUMENT_TASK}\nQuery:`);
        assert.equal(toQueryText("vector_query_instruction_web_search", ""), `Instruct: ${WEB_SEARCH_TASK}\nQuery:`);
    });
});
