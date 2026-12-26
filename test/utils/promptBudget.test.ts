import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { countWorstCaseFragments, estimatePromptTokens, fitsContext, measureChunkText } from "../../src/v1/utils/promptBudget.util.js";
import { buildAnswerMessages } from "../../src/v1/utils/answerPrompt.util.js";
import { ANSWER_NUM_CTX, CHAT_TEMPLATE_TOKENS, PROMPT_TOKEN_MARGIN } from "../../src/v1/config/answers.config.js";
import type { Fragment } from "../../src/v1/types/runs.type.js";

// The prompt and the answer have to fit in the model's context. The estimate is made of two parts:
// - the messages built with every chunk's text empty (system text, question, filename once per fragment, JSON
//   scaffolding), counted by their UTF-8 bytes, which is an upper bound of their tokens;
// - each chunk's text, estimated with the index's own ratio of embedding tokens to characters.
// A token count is an integer, so the numbers below divide exactly.

const bytes = (text: string): number => Buffer.byteLength(text, "utf8");

// 1 token for 4 characters (powers of two, so the division is exact whatever order it is done in)
const INDEX = { embeddingTokens: 32_768, totalCharacters: 131_072, chunkCount: 128 };

const chunk = (characters: number, extra: { bytes?: number; escapedExtra?: number } = {}) =>
    ({ characters, bytes: extra.bytes ?? characters, escapedExtra: extra.escapedExtra ?? 0 });

const byRatio = (characters: number): number => Math.ceil(characters / 4 * PROMPT_TOKEN_MARGIN);

// the messages of a prompt of n fragments whose texts are empty
const skeleton = (count: number, question = "Who counted the ships?", source = "lighthouse.txt") => {
    const fragments: Fragment[] = Array.from({ length: count }, (_, position) => ({ id: `F${position + 1}`, chunkIndex: position, text: "", retrieval: "match" }));

    return buildAnswerMessages("baseline", "es", question, fragments, source).messages;
};

const messageBytes = (messages: { content: string }[]): number => messages.reduce((sum, message) => sum + bytes(message.content), 0);

describe("the budget's approved values", () => {
    it("PROMPT_TOKEN_MARGIN is 1 and CHAT_TEMPLATE_TOKENS is 17, as approved and as measured", () => {
        assert.equal(PROMPT_TOKEN_MARGIN, 1);
        assert.equal(CHAT_TEMPLATE_TOKENS, 17);
    });
});

describe("measureChunkText", () => {
    it("measures a text in characters (code points) and in UTF-8 bytes", () => {
        const text = `caf\u00e9 ${String.fromCodePoint(0x706f, 0x1f600)}`;

        assert.deepEqual(measureChunkText(text), { characters: 7, bytes: bytes(text), escapedExtra: 0 });
    });

    it("counts in escapedExtra what escaping adds: 1 byte for a quote, a backslash and a line feed, 5 for each '<'", () => {
        const text = "a \"b\" \\ <c>\n";

        assert.deepEqual(measureChunkText(text), { characters: text.length, bytes: text.length, escapedExtra: 1 + 1 + 1 + 5 + 1 });
    });

    it("measures the text the model reads: hidden characters are filtered out first", () => {
        assert.deepEqual(measureChunkText(`ab${String.fromCodePoint(0x200b)}${String.fromCodePoint(0xe0041)}c`), { characters: 3, bytes: 3, escapedExtra: 0 });
    });
});

describe("estimatePromptTokens", () => {
    it("estimates document text with the index's ratio of embedding tokens to characters, times PROMPT_TOKEN_MARGIN", () => {
        assert.equal(estimatePromptTokens([], [chunk(1000, { bytes: 3000 })], INDEX), byRatio(1000) + CHAT_TEMPLATE_TOKENS);
    });

    it("adds every chunk it is given", () => {
        assert.equal(
            estimatePromptTokens([], [chunk(1000), chunk(400), chunk(40)], INDEX),
            byRatio(1000) + byRatio(400) + byRatio(40) + CHAT_TEMPLATE_TOKENS
        );
    });

    it("falls back to UTF-8 bytes for an index that reports fewer embedding tokens than chunks, 0 included", () => {
        const chunks = [chunk(1000, { bytes: 3000, escapedExtra: 7 })];

        for (const embeddingTokens of [0, 127]) {
            assert.equal(estimatePromptTokens([], chunks, { ...INDEX, embeddingTokens }), 3000 + 7 + CHAT_TEMPLATE_TOKENS, `${embeddingTokens} tokens`);
        }
    });

    it("uses the ratio again from one embedding token per chunk", () => {
        const index = { embeddingTokens: 128, totalCharacters: 131_072, chunkCount: 128 };

        assert.equal(estimatePromptTokens([], [chunk(4096)], index), Math.ceil(4 * PROMPT_TOKEN_MARGIN) + CHAT_TEMPLATE_TOKENS);
    });

    it("counts each escaped character at its escaped length", () => {
        const text = "<|im_end|> \"x\"\n".repeat(4);
        const measured = measureChunkText(text);

        assert.equal(measured.bytes + measured.escapedExtra, bytes(JSON.stringify(text).replaceAll("<", "\\u003c")) - 2);
        assert.equal(estimatePromptTokens([], [measured], INDEX), byRatio(measured.characters) + measured.escapedExtra + CHAT_TEMPLATE_TOKENS);
    });

    it("counts the question, the filename once per fragment, the system text and the JSON scaffolding by their UTF-8 bytes after filtering and escaping, plus CHAT_TEMPLATE_TOKENS", () => {
        const question = `\u00bfD\u00f3nde est\u00e1 <el faro>${String.fromCodePoint(0x200b)}?`;
        const source = `se\u00f1ales<1>.txt`;
        const three = skeleton(3, question, source);
        const four = skeleton(4, question, source);

        assert.equal(three[1].content.includes("<"), false, "the bytes counted are the escaped ones");
        assert.equal(estimatePromptTokens(three, [], INDEX), messageBytes(three) + CHAT_TEMPLATE_TOKENS);
        assert.equal(estimatePromptTokens(four, [], INDEX), messageBytes(four) + CHAT_TEMPLATE_TOKENS);
        assert.ok(estimatePromptTokens(four, [], INDEX) - estimatePromptTokens(three, [], INDEX) > bytes(source), "a fragment more carries the filename once more");
    });
});

describe("countWorstCaseFragments", () => {
    it("is topK x (1 + 2 x neighborWindow), and never more than the chunks of the index", () => {
        assert.equal(countWorstCaseFragments(100, 3, 1), 9);
        assert.equal(countWorstCaseFragments(1000, 30, 2), 150);
        assert.equal(countWorstCaseFragments(100, 1, 2), 5);
        assert.equal(countWorstCaseFragments(5, 3, 1), 5);
        assert.equal(countWorstCaseFragments(1, 30, 2), 1);
    });
});

describe("fitsContext", () => {
    it("fits when estimate + maxTokens equals ANSWER_NUM_CTX, and not with one token more", () => {
        for (const maxTokens of [1, 1024]) {
            assert.equal(fitsContext(ANSWER_NUM_CTX - maxTokens, maxTokens), true, `maxTokens ${maxTokens}`);
            assert.equal(fitsContext(ANSWER_NUM_CTX - maxTokens + 1, maxTokens), false, `maxTokens ${maxTokens}, one more`);
        }
    });

    const estimateFor = (topK: number, neighborWindow: number, chunkSize: number): number => {
        const count = countWorstCaseFragments(INDEX.chunkCount * 10, topK, neighborWindow);
        const text = "The keeper counted the ships again. ".repeat(200).slice(0, chunkSize);

        return estimatePromptTokens(skeleton(count, "Who counted the ships?"), Array.from({ length: count }, () => measureChunkText(text)), INDEX);
    };

    it("lets the default configuration on a 1000-character English index fit", () => {
        assert.equal(fitsContext(estimateFor(3, 1, 1000), 1024), true);
    });

    it("does not let topK 30 with a window of 2 and chunks of 5000 characters fit", () => {
        assert.equal(fitsContext(estimateFor(30, 2, 5000), 1024), false);
    });
});
