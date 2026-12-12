import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { documentNameForIndexPath } from "./dataPaths.js";

// An evaluation set is a JSON file of cases, in the shape of the sets of RAG1: the evaluation questions with their expected answers and
// the passage of the document that holds the evidence. The harness uses only what retrieval needs and ignores the rest (the expected
// answer, the phrases the answer must include, the page and the section), so a set of RAG1 loads as it is.
//
// A case may also say what kind of question it is (the optional field questionType), so the harness can report its metrics by type. The
// five types are fixed, in a fixed order; a set gives a type to all its cases or to none, and a case is typed unanswerable if and only if
// it says unanswerable: true.
//
// Questions and passages are private data. A refusal here names the cases by their ids and never quotes a question, an answer, a passage
// or the value of a questionType.

// the kinds of question, in the order every report lists them
export const QUESTION_TYPES = ["direct", "paraphrase", "two-passage", "cross-reference", "unanswerable"] as const;

export type QuestionType = (typeof QUESTION_TYPES)[number];

export interface EvaluationCase {
    id: string;
    question: string;
    // the name of the document: the file name of the case's indexPath without its extension
    document: string;
    // false only for a case that says unanswerable: true
    answerable: boolean;
    // the passages of the evidence: evidence.quote, then each additional quote; empty for an unanswerable case
    evidence: string[];
    // the kind of question, exactly as written in the set; null for a case that has none
    questionType: QuestionType | null;
}

export interface LoadedEvaluationSet {
    // of the bytes of the file, so a result can say which set it ran
    sha256: string;
    cases: EvaluationCase[];
}

// C0 (U+0000 to U+001F), DEL (U+007F) and C1 (U+0080 to U+009F): what can move a cursor, start a terminal sequence or break a line
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

// the quotes of an answerable case, or the problem with its evidence
const readEvidence = (evidence: unknown): { quotes: string[] } | { problem: string } => {
    if (!isRecord(evidence) || !isText(evidence.quote)) {
        return { problem: "has no evidence.quote" };
    }

    const quotes = [evidence.quote];

    if (evidence.additional !== undefined) {
        if (!Array.isArray(evidence.additional)) {
            return { problem: "has an evidence.additional that is not a list" };
        }

        for (const extra of evidence.additional) {
            if (!isRecord(extra) || !isText(extra.quote)) {
                return { problem: "has an additional passage without a quote" };
            }

            quotes.push(extra.quote);
        }
    }

    return { quotes };
};

const isQuestionType = (value: unknown): value is QuestionType => QUESTION_TYPES.some((type) => type === value);

// How many cases of each type, keyed in the fixed order and only for the types that have a case; null when no case has a type.
export const countQuestionTypes = (cases: EvaluationCase[]): Partial<Record<QuestionType, number>> | null => {
    const counts: Partial<Record<QuestionType, number>> = {};

    for (const type of QUESTION_TYPES) {
        const count = cases.filter((item) => item.questionType === type).length;

        if (count > 0) {
            counts[type] = count;
        }
    }

    return Object.keys(counts).length === 0 ? null : counts;
};

// Reads the set at `filePath`. Rejects, with every problem listed and each case named by its id (or by its position when it has none),
// for a file that is not JSON, one without a list of cases, a case without an id, an indexPath or a question, an answerable case
// without a quote, an indexPath that does not give a safe document name, an id with a control character (the case is named by its
// position, never by the id), an id that two cases share, a questionType that is not one of
// the five (the value is never repeated), a set that gives a type to some of its cases only, a type unanswerable that does not match
// unanswerable: true, and a two-passage or cross-reference case with fewer than two passages.
export const loadEvaluationSet = async (filePath: string): Promise<LoadedEvaluationSet> => {
    const bytes = await readFile(filePath);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    let parsed: unknown;

    try {
        parsed = JSON.parse(bytes.toString("utf8"));
    } catch {
        // the message of a JSON syntax error can quote the text around the mistake, which may be a question
        throw new Error("The evaluation set is not valid JSON");
    }

    if (!isRecord(parsed) || !Array.isArray(parsed.cases)) {
        throw new Error("The evaluation set must be a JSON object with a list of cases");
    }

    const problems: string[] = [];
    const cases: EvaluationCase[] = [];
    const seen = new Set<string>();
    // the ids of the cases that have a questionType field, valid or not
    const typed = new Set<string>();

    for (const [position, raw] of (parsed.cases as unknown[]).entries()) {
        if (!isRecord(raw)) {
            problems.push(`case ${position + 1} is not an object`);
            continue;
        }

        if (!isText(raw.id)) {
            problems.push(`case ${position + 1} has no id`);
            continue;
        }

        const id = raw.id;

        // checked before the duplicates, and the id is never repeated: it would reach the terminal and the logs
        if (CONTROL_CHARACTER.test(id)) {
            problems.push(`case ${position + 1} has an id with a control character`);
            continue;
        }

        if (seen.has(id)) {
            problems.push(`id ${id} is used by more than one case`);
            continue;
        }

        seen.add(id);

        let document = "";

        if (!isText(raw.indexPath)) {
            problems.push(`case ${id} has no indexPath`);
        } else {
            try {
                document = documentNameForIndexPath(raw.indexPath);
            } catch {
                problems.push(`case ${id} has an indexPath that does not give a safe document name`);
            }
        }

        if (!isText(raw.question)) {
            problems.push(`case ${id} has no question`);
        }

        const answerable = raw.unanswerable !== true;
        let evidence: string[] = [];
        let evidenceRead = !answerable;

        if (answerable) {
            const read = readEvidence(raw.evidence);

            if ("problem" in read) {
                problems.push(`case ${id} ${read.problem}`);
            } else {
                evidence = read.quotes;
                evidenceRead = true;
            }
        }

        // the type is whatever is written, or null when the field is missing; anything else is refused without repeating it
        let questionType: QuestionType | null = null;

        if (raw.questionType !== undefined) {
            typed.add(id);

            if (isQuestionType(raw.questionType)) {
                questionType = raw.questionType;
            } else {
                problems.push(`case ${id} has a questionType that is not one of ${QUESTION_TYPES.join(", ")}`);
            }
        }

        if (questionType === "unanswerable" && answerable) {
            problems.push(`case ${id} has the questionType unanswerable but does not say unanswerable: true`);
        }

        if (questionType !== null && questionType !== "unanswerable" && !answerable) {
            problems.push(`case ${id} says unanswerable: true but has a questionType other than unanswerable`);
        }

        if ((questionType === "two-passage" || questionType === "cross-reference") && answerable && evidenceRead && evidence.length < 2) {
            problems.push(`case ${id} has the questionType ${questionType} but fewer than two evidence passages`);
        }

        if (document !== "" && isText(raw.question) && (!answerable || evidence.length > 0)) {
            cases.push({ id, question: raw.question, document, answerable, evidence, questionType });
        }
    }

    // a set gives a type to all of its cases or to none, whatever the questions asked for later
    if (typed.size > 0 && typed.size < seen.size) {
        problems.push(`questionType is given to ${typed.size} of ${seen.size} cases; these have none: ${[...seen].filter((id) => !typed.has(id)).join(", ")}`);
    }

    if (problems.length > 0) {
        throw new Error(`The evaluation set has problems: ${problems.join("; ")}`);
    }

    return { sha256, cases };
};
