import type { ConfigurationSettings } from "./configuration.type.js";
import type { Fragment, RunKind, RunTimings } from "./runs.type.js";

export type AnswerLanguage = ConfigurationSettings["answerLanguage"];
export type AnswerMode = ConfigurationSettings["answerMode"];

// one message of the chat: the fixed instructions, or the question and the fragments as data
export interface ChatMessage {
    role: "system" | "user";
    content: string;
}

export type AnswerStatus = "answered" | "insufficient_evidence" | "no_match";

// why a structured reply broke its contract; a reason code, with nothing of the reply in it
export type StructuredFailure = "invalid_json" | "invalid_shape" | "empty_answer" | "invalid_citations";

// a structured reply: the final answer and how many invisible characters were removed from it, or why it cannot be used
export type StructuredAnswerResult =
    | { ok: true; answer: string; removed: number }
    | { ok: false; failure: StructuredFailure };

// why the model stopped: it finished, or it reached the limit of tokens
export type ChatFinishReason = "stop" | "length";

// what one chat of the model server gives: the answer, its token counts and its own times in milliseconds (two decimals)
export interface ChatResult {
    content: string;
    promptTokens: number;
    evalTokens: number;
    finishReason: ChatFinishReason;
    loadMs: number;
    promptMs: number;
    evalMs: number;
}

// the values of a request that are not settings, stored with every answer
export interface FixedAnswerSettings {
    numCtx: number;
    seed: number;
    think: boolean;
    promptId: string;
}

// what an answer stores and hashes: the kind, the configuration version, the eleven settings and the fixed values
export interface AnswerSnapshot {
    kind: "answer";
    version: number;
    settings: Readonly<ConfigurationSettings>;
    fixed: Readonly<FixedAnswerSettings>;
}

// the times of the run, and those the model server reports about the chat (all null when no chat was sent)
export interface AnswerTimings extends RunTimings {
    chatMs: number | null;
    model: {
        loadMs: number | null;
        promptMs: number | null;
        evalMs: number | null;
    };
}

// a fragment as the answer's response shows it: the stored text, and how many of its characters were kept from the model
export interface AnswerFragment extends Fragment {
    hiddenCharacters: number;
}

// the response of an answer: the run as stored, plus the answer and the fragments (their text is never stored)
export interface AnswerRun {
    id: string;
    kind: Extract<RunKind, "answer">;
    status: AnswerStatus;
    answer: string;
    answerHiddenCharacters: number;
    // the returned answer holds something a viewer would turn into a link or an element; the text is not changed
    answerHasLinks: boolean;
    // the characters kept from the model in the question, the filename and the fragments; null when no chat was sent
    filteredCharacters: number | null;
    citations: string[];
    citationsValid: boolean | null;
    structuredFailure: StructuredFailure | null;
    finishReason: ChatFinishReason | null;
    documentId: string;
    indexId: string;
    profileId: string | null;
    configuration: Readonly<AnswerSnapshot>;
    configurationHash: string;
    fragments: AnswerFragment[];
    tokens: {
        embedding: number;
        chatPrompt: number | null;
        chatEval: number | null;
        chatPromptEstimate: number | null;
    };
    timings: AnswerTimings;
    createdAt: string;
}

// what the estimate of a prompt knows about the text of one chunk, as the model reads it (hidden characters filtered out):
// its characters (code points), its UTF-8 bytes, and the bytes that writing it as a JSON string adds
export interface ChunkMeasure {
    characters: number;
    bytes: number;
    escapedExtra: number;
}

// what an index says about its own text: the tokens the embedding model counted for it and how long it is
export interface IndexTextRatio {
    embeddingTokens: number;
    totalCharacters: number;
    chunkCount: number;
}

// the same with the measure of each of its chunks, for the worst case
export interface IndexTextMeasures extends IndexTextRatio {
    chunks: ChunkMeasure[];
}
