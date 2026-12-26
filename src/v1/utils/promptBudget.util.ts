import { ANSWER_NUM_CTX, CHAT_TEMPLATE_TOKENS, PROMPT_TOKEN_MARGIN } from "../config/answers.config.js";
import type { AnswerLanguage, AnswerMode, ChatMessage, ChunkMeasure, IndexTextMeasures, IndexTextRatio } from "../types/answers.type.js";
import type { Fragment } from "../types/runs.type.js";
import { buildAnswerMessages } from "./answerPrompt.util.js";
import { filterPromptText, toPromptJson } from "./promptText.util.js";

// An estimate of a prompt's tokens, made without the model's tokenizer, so that a prompt and its answer that cannot fit in
// the context are refused before anything is spent. It has two parts: the messages built with every chunk's text empty
// (system text, question, filename, JSON scaffolding), counted by their UTF-8 bytes, which is an upper bound of their
// tokens; and each chunk's text, estimated with the index's own ratio of embedding tokens to characters.

const utf8Bytes = (text: string): number => Buffer.byteLength(text, "utf8");

export const measureChunkText = (text: string): ChunkMeasure => {
    const { text: read } = filterPromptText(text);
    const bytes = utf8Bytes(read);

    // what toPromptJson writes between the quotes of the string, beyond the text itself
    return { characters: Array.from(read).length, bytes, escapedExtra: utf8Bytes(toPromptJson(read)) - 2 - bytes };
};

// The tokens of one chunk's text. An index that reports fewer tokens than it has chunks has no count to take a ratio from
// (a chunk is at least one token), so its text is counted by bytes, which no tokenizer exceeds.
const estimateChunkTokens = (chunk: ChunkMeasure, index: IndexTextRatio): number => {
    const hasRatio = index.embeddingTokens >= index.chunkCount && index.totalCharacters > 0;
    const textTokens = hasRatio
        ? Math.ceil(chunk.characters * index.embeddingTokens * PROMPT_TOKEN_MARGIN / index.totalCharacters)
        : chunk.bytes;

    return textTokens + chunk.escapedExtra;
};

// messages are those of a prompt whose chunk texts are empty, and chunks measures the texts that go in them
export const estimatePromptTokens = (messages: readonly ChatMessage[], chunks: readonly ChunkMeasure[], index: IndexTextRatio): number =>
    messages.reduce((sum, message) => sum + utf8Bytes(message.content), 0)
    + chunks.reduce((sum, chunk) => sum + estimateChunkTokens(chunk, index), 0)
    + CHAT_TEMPLATE_TOKENS;

// the most fragments a question can get: every match with all its neighbors, and no more than the index has
export const countWorstCaseFragments = (chunkCount: number, topK: number, neighborWindow: number): number =>
    Math.min(chunkCount, topK * (1 + 2 * neighborWindow));

// the chunks that add the most to an estimate, which are not always the longest ones
export const selectCostliestChunks = (chunks: readonly ChunkMeasure[], count: number, index: IndexTextRatio): ChunkMeasure[] =>
    [...chunks]
        .sort((first, second) => estimateChunkTokens(second, index) - estimateChunkTokens(first, index))
        .slice(0, count);

// The estimate of the largest prompt a question could get from this index, so it does not depend on what retrieval finds:
// the costliest chunks, as many as can be returned, each with the largest chunk number of the index. The exact estimate of
// any selection is never above it.
export const estimateWorstCasePromptTokens = (
    prompt: { mode: AnswerMode; language: AnswerLanguage; question: string; source: string },
    index: IndexTextMeasures,
    retrieval: { topK: number; neighborWindow: number }
): number => {
    const count = countWorstCaseFragments(index.chunkCount, retrieval.topK, retrieval.neighborWindow);
    const costliest = selectCostliestChunks(index.chunks, count, index);
    const fragments: Fragment[] = costliest.map((_, position) => ({ id: `F${position + 1}`, chunkIndex: index.chunkCount - 1, text: "", retrieval: "match" }));
    const { messages } = buildAnswerMessages(prompt.mode, prompt.language, prompt.question, fragments, prompt.source);

    return estimatePromptTokens(messages, costliest, index);
};

// the prompt and the longest answer allowed have to fit in the context together
export const fitsContext = (estimate: number, maxTokens: number): boolean => estimate + maxTokens <= ANSWER_NUM_CTX;
