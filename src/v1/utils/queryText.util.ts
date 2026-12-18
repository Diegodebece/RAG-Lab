import type { RetrievalSettings } from "../types/runs.type.js";

type RetrievalMode = RetrievalSettings["retrievalMode"];

// The task of each instructed mode. The text of a value is fixed: a new wording is a new value of the retrievalMode setting (see
// SETTING_CAPS), never an edit of one of these, so a stored run always says which text its question was embedded with. `satisfies`
// makes an instructed value with no text here fail typecheck.
const INSTRUCTION_TASKS = {
    vector_query_instruction_document: "Given a question about a document, retrieve the passages of the document that answer the question",
    vector_query_instruction_web_search: "Given a web search query, retrieve relevant passages that answer the query"
} as const satisfies Record<Exclude<RetrievalMode, "vector">, string>;

// What is embedded for a question in a retrieval mode. "vector" is the question as it is, with no instruction or prefix: RAG Web's
// evaluated behavior. An instructed mode is the query helper of the Qwen3-Embedding model card: "Instruct: " + task + a line feed +
// "Query:" + the question (one space after "Instruct:", none after "Query:", nothing after the question). The question is never
// trimmed or normalized here: the caller passes the trimmed question. The switch has a case for every mode, so widening the
// enumeration without writing its case fails typecheck.
export const toQueryText = (mode: RetrievalMode, question: string): string => {
    switch (mode) {
        case "vector":
            return question;
        case "vector_query_instruction_document":
            return `Instruct: ${INSTRUCTION_TASKS.vector_query_instruction_document}\nQuery:${question}`;
        case "vector_query_instruction_web_search":
            return `Instruct: ${INSTRUCTION_TASKS.vector_query_instruction_web_search}\nQuery:${question}`;
    }
};
