import type { Fragment } from "../types/runs.type.js";
import { hasLinkDefinition } from "./answerMarkup.util.js";

// The citation rules are a copy of RAG Web's, with one change (audit finding O1): a citation that the answer turns into a link
// does not count, because a viewer would show "[F1]" leading to an address that the document or the model chose.

// one citation: [F1], or a list such as [F1, F2] or [F1; F3]
const CITATION = /\[\s*(F\d+(?:\s*[,;]\s*F\d+)*)\s*\]/g;

const FRAGMENT_ID = /\bF\d+\b/g;

// the label of a link right after a citation, as in "[F1][label]"
const LINK_LABEL = /\[([^[\]\\]*(?:\\[\s\S][^[\]\\]*)*)\]/y;

// a label that is itself a citation: "[F1][F2]" is two citations side by side
const CITED_IDS_LABEL = /^\s*F\d+(?:\s*[,;]\s*F\d+)*\s*$/i;

// a definition of a citation, in any case (the labels of Markdown ignore it), after up to 3 spaces: more is a code block
const DEFINITION_INDENT = / {0,3}/y;
const CITATION_DEFINITION = /\[\s*F\d+(?:\s*[,;]\s*F\d+)*\s*\]:/iy;

// Whether a citation is a link: an address or a label right after it, or a reference definition anywhere in the answer. A check
// of its own, since a lookahead in CITATION would leave the linked id to pass as a bare one.
const hasLinkedCitation = (answer: string): boolean => {
    const followedByLink = [...answer.matchAll(CITATION)].some((match) => {
        const end = match.index + match[0].length;

        if (answer[end] === "(") {
            return true;
        }

        LINK_LABEL.lastIndex = end;
        const label = LINK_LABEL.exec(answer)?.[1];

        // "[F1][]" is a link only with a definition, which is looked for below
        return label !== undefined && label.trim() !== "" && !CITED_IDS_LABEL.test(label);
    });

    return followedByLink || hasLinkDefinition(answer, DEFINITION_INDENT, CITATION_DEFINITION);
};

// Ids cited in brackets, in order of first appearance, without duplicates.
export const extractCitationIds = (answer: string): string[] => [
    ...new Set([...answer.matchAll(CITATION)].flatMap((match) => match[1].match(FRAGMENT_ID) ?? []))
];

// Structured-mode rule: at least one citation, none of them turned into a link, and every cited id must belong to a fragment
// sent to the model. An F-id outside brackets ("see F9") also counts as a citation attempt, unless the same term appears in the
// fragments' text: then it is document content, such as the F5 key or an F16 jet, not a reference.
export const hasValidCitations = (answer: string, fragments: Fragment[]): boolean => {
    const citedIds = extractCitationIds(answer);

    if (citedIds.length === 0 || hasLinkedCitation(answer)) {
        return false;
    }

    const knownIds = new Set(fragments.map((fragment) => fragment.id));
    const sourceTerms = new Set(fragments.flatMap((fragment) => fragment.text.match(FRAGMENT_ID) ?? []));
    const bareIds = answer.replace(CITATION, " ").match(FRAGMENT_ID) ?? [];

    return citedIds.every((id) => knownIds.has(id))
        && bareIds.every((id) => knownIds.has(id) || sourceTerms.has(id));
};
