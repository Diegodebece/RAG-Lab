import type { AnswerLanguage, StructuredAnswerResult } from "../types/answers.type.js";
import type { Fragment } from "../types/runs.type.js";
import { INSUFFICIENT_EVIDENCE_ANSWERS } from "./answerPrompt.util.js";
import { isInsufficientEvidenceAnswer } from "./answerStatus.util.js";
import { hasValidCitations } from "./citations.util.js";
import { filterPromptText } from "./promptText.util.js";

interface StructuredDecision {
    answerable: boolean;
    answer: string;
}

const isStructuredDecision = (value: unknown): value is StructuredDecision =>
    typeof value === "object" && value !== null
    && "answerable" in value && typeof value.answerable === "boolean"
    && "answer" in value && typeof value.answer === "string";

// Turns the model's raw structured-mode reply into the final answer text, like RAG1's baseline-structured variant:
// "answerable: false" becomes the fallback sentence in the requested language. A reply that breaks the contract (invalid
// JSON, wrong shape, empty answer, missing or invented citations) gives the reason, never anything of the reply. The
// parsed answer is filtered of invisible characters before the checks (JSON escapes can spell them), and the citations
// are checked against the fragments' text as the model read it, filtered too.
export const interpretStructuredAnswer = (raw: string, fragments: Fragment[], language: AnswerLanguage = "en"): StructuredAnswerResult => {
    let decision: unknown;

    try {
        decision = JSON.parse(raw);
    } catch {
        return { ok: false, failure: "invalid_json" };
    }

    if (!isStructuredDecision(decision)) {
        return { ok: false, failure: "invalid_shape" };
    }

    if (!decision.answerable) {
        return { ok: true, answer: INSUFFICIENT_EVIDENCE_ANSWERS[language], removed: 0 };
    }

    const { text, removed } = filterPromptText(decision.answer);
    const answer = text.trim();

    if (answer === "" || isInsufficientEvidenceAnswer(answer)) {
        return { ok: false, failure: "empty_answer" };
    }

    const readFragments = fragments.map((fragment) => ({ ...fragment, text: filterPromptText(fragment.text).text }));

    if (!hasValidCitations(answer, readFragments)) {
        return { ok: false, failure: "invalid_citations" };
    }

    return { ok: true, answer, removed };
};
