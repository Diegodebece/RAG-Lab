import { MAX_COMBINING_MARKS_IN_A_ROW } from "../config/indexing.config.js";
import { AppError } from "./appError.util.js";

// C0 and C1 control characters that are simply deleted: all but tab (\u0009), line feed (\u000A), vertical tab (\u000B),
// form feed (\u000C), carriage return (\u000D) and next line (\u0085). Also removes \u0000, which PostgreSQL rejects in text
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000E-\u001F\u007F-\u0084\u0086-\u009F]/g;

// Vertical tab, form feed and next line can be all that separates two words, so a run of them with no whitespace on either side
// becomes a line feed. JavaScript's \s matches \u000B, \u000C and \uFEFF but not \u0085, so the lookarounds add it.
// They cover the run's own characters too: a match can only start where a run starts, which keeps the cost linear
const SEPARATING_RUN = /(?<![\s\u0085])[\u000B\u000C\u0085]+(?![\s\u0085])/g;

// what is left of the three after that is next to whitespace, and is deleted
const SEPARATORS_LEFT = /[\u000B\u000C\u0085]/g;

// half of a surrogate pair without its other half: not valid UTF-16, so it cannot become valid UTF-8
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

// the byte order mark (code point 65279), made from its number so that no invisible character has to appear in this file
const BYTE_ORDER_MARK = new RegExp(String.fromCodePoint(0xfeff), "g");

// one mark more than the most allowed in a row. The lookbehind lets a match start only where a run starts, which keeps the
// cost linear
const TOO_MANY_MARKS = new RegExp(`(?<!\\p{M})\\p{M}{${MAX_COMBINING_MARKS_IN_A_ROW + 1}}`, "u");

// Cleans text extracted by the browser before it is chunked and stored.
// Returns an empty string when nothing readable is left; the caller decides whether that is an error.
// Refuses (400) a text with too long a run of combining marks, before it is normalized.
export const sanitizeText = (text: string): string => {
    const cleaned = text
        // first, so that a deletion cannot join two halves into a pair
        .replace(LONE_SURROGATE, "\uFFFD")
        // deleted characters count as absent, so they go before line endings, runs and their neighbors are looked at
        .replace(CONTROL_CHARACTERS, "")
        .replace(BYTE_ORDER_MARK, "")
        .replace(/\r\n?/g, "\n")
        .replace(SEPARATING_RUN, "\n")
        .replace(SEPARATORS_LEFT, "");

    // after the deletions, which can join two runs, and before normalization, which is quadratic on a long one
    if (TOO_MANY_MARKS.test(cleaned)) {
        throw new AppError(400, `The text has more than ${MAX_COMBINING_MARKS_IN_A_ROW} combining marks in a row`);
    }

    return cleaned.normalize("NFC").trim();
};
