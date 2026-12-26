import type { RETRIEVAL_SETTING_KEYS } from "../config/configuration.config.js";
import type { ConfigurationSettings } from "./configuration.type.js";

// the kinds of run: a search (retrieval only) and an answer
export type RunKind = "retrieval" | "answer";
// the statuses of a search; those of an answer are AnswerStatus (answers.type.ts)
export type RunStatus = "matched" | "no_match";

// the six settings a search runs with: the five answer settings do not apply to it
export type RetrievalSettings = Pick<ConfigurationSettings, (typeof RETRIEVAL_SETTING_KEYS)[number]>;

// what a search stores and hashes: the kind, the configuration version and the six settings, and nothing else
export interface RetrievalSnapshot {
    kind: "retrieval";
    version: number;
    settings: Readonly<RetrievalSettings>;
}

// a chunk of the document placed in the result: a match, or the neighbor of one (ported from RAG Web, where the model cites it as [F1])
export interface Fragment {
    id: string;
    chunkIndex: number;
    text: string;
    retrieval: "match" | "neighbor";
    score?: number;
}

// milliseconds, written with two decimals
export interface RunTimings {
    // waiting for the model's turn, measured after the question was admitted
    waitMs: number;
    embeddingMs: number;
    retrievalMs: number;
    totalMs: number;
}

// the response of a search: the run as stored, plus the fragments (their text is never stored)
export interface RetrievalRun {
    id: string;
    kind: Extract<RunKind, "retrieval">;
    status: RunStatus;
    documentId: string;
    indexId: string;
    profileId: string | null;
    configuration: Readonly<RetrievalSnapshot>;
    configurationHash: string;
    fragments: Fragment[];
    tokens: { embedding: number };
    timings: RunTimings;
    createdAt: string;
}
