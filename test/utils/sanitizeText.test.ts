import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sanitizeText } from "../../src/v1/utils/sanitizeText.util.js";
import { AppError } from "../../src/v1/utils/appError.util.js";
import { HOSTILE_BRIDGED_RUNS, HOSTILE_JOINERS, HOSTILE_MARKS, HOSTILE_RUNS_JOINED_BY_DELETION, HOSTILE_TIME_BOUND_MS } from "../hostileMarks.js";

// U+FEFF, made from its number so that no invisible character has to appear in this file
const BYTE_ORDER_MARK = String.fromCodePoint(0xfeff);

// U+000B, U+000C and U+0085 can be all that separates two words. Here no run of them has whitespace on either side
const SEPARATED_WORDS: [name: string, input: string][] = [
    ["U+000B alone", "one\u000Btwo"],
    ["U+000C alone", "one\u000Ctwo"],
    ["U+0085 alone", "one\u0085two"],
    ["a run of U+000C and U+0085", "one\u000C\u0085two"],
    ["a byte order mark before U+000C", `one${BYTE_ORDER_MARK}\u000Ctwo`],
    ["a byte order mark after U+000C", `one\u000C${BYTE_ORDER_MARK}two`],
    ["U+000C between null bytes", "one\u0000\u000C\u0000two"],
    ["U+000C, a null byte, U+000C", "one\u000C\u0000\u000Ctwo"],
];

// characters that are simply deleted count as absent: the rule looks at what remains without them
const DELETED_NEXT_TO_WHITESPACE: [name: string, input: string, cleaned: string][] = [
    ["line feed, null byte, U+000C", "one\n\u0000\u000Ctwo", "one\ntwo"],
    ["space, null byte, U+000C", "one \u0000\u000Ctwo", "one two"],
    ["U+000C, null byte, line feed", "one\u000C\u0000\ntwo", "one\ntwo"],
    ["line feed, byte order mark, U+000C", `one\n${BYTE_ORDER_MARK}\u000Ctwo`, "one\ntwo"],
];

const NEXT_TO_WHITESPACE: [name: string, input: string, cleaned: string][] = [
    ["line feed, U+000C", "one\n\u000Ctwo", "one\ntwo"],
    ["CR LF, U+000C", "one\r\n\u000Ctwo", "one\ntwo"],
    ["U+000C, line feed", "one\u000C\ntwo", "one\ntwo"],
    ["U+0085, line feed", "one\u0085\ntwo", "one\ntwo"],
    ["blank line, U+000C", "one\n\n\u000Ctwo", "one\n\ntwo"],
    ["space, U+000C", "one \u000Ctwo", "one two"],
    ["U+000C, space", "one\u000C two", "one two"],
    ["tab, U+000B", "one\t\u000Btwo", "one\ttwo"],
    ["no-break space, U+0085", "one\u00A0\u0085two", "one\u00A0two"],
    ["line separator U+2028, U+000C", "one\u2028\u000Ctwo", "one\u2028two"],
    ["U+000B, line separator U+2028", "one\u000B\u2028two", "one\u2028two"],
    ["ideographic space U+3000, U+0085", "one\u3000\u0085two", "one\u3000two"],
    ["U+000C, ideographic space U+3000", "one\u000C\u3000two", "one\u3000two"],
];

// JavaScript's \s matches U+000B and U+000C but not U+0085, so each order of a mixed run is a case of its own
const RUNS_NEXT_TO_WHITESPACE: [name: string, input: string][] = [
    ["space, U+0085, U+000C", "one \u0085\u000Ctwo"],
    ["space, U+000C, U+0085", "one \u000C\u0085two"],
    ["U+0085, U+000C, space", "one\u0085\u000C two"],
    ["U+000C, U+0085, space", "one\u000C\u0085 two"],
];

const NUL = String.fromCodePoint(0x00);
const LINE_FEED = String.fromCodePoint(0x0a);
const VERTICAL_TAB = String.fromCodePoint(0x0b);
const CARRIAGE_RETURN = String.fromCodePoint(0x0d);
const ACUTE = String.fromCodePoint(0x301);
const E_ACUTE = String.fromCodePoint(0xe9);
// U+1D167, a nonspacing mark outside the basic plane: two UTF-16 units
const MARK_OUTSIDE_THE_BASIC_PLANE = String.fromCodePoint(0x1d167);

// a deleted character must not keep apart what belongs together: it goes before line endings and NFC are dealt with
const COMPOSED_ACROSS_A_DELETED_CHARACTER: [name: string, input: string, cleaned: string][] = [
    ["e, null byte, U+0301", `e${NUL}${ACUTE}`, E_ACUTE],
    ["e, byte order mark, U+0301", `e${BYTE_ORDER_MARK}${ACUTE}`, E_ACUTE],
];
const LINE_ENDING_ACROSS_A_DELETED_CHARACTER: [name: string, input: string, cleaned: string][] = [
    ["CR, null byte, LF", `one${CARRIAGE_RETURN}${NUL}${LINE_FEED}two`, `one${LINE_FEED}two`],
    ["CR, byte order mark, LF", `one${CARRIAGE_RETURN}${BYTE_ORDER_MARK}${LINE_FEED}two`, `one${LINE_FEED}two`],
];

const MARKS_MESSAGE = "The text has more than 30 combining marks in a row";

const assertRefusedForItsMarks = (input: string, name?: string): void => {
    assert.throws(() => sanitizeText(input), (error: unknown) => {
        assert.ok(error instanceof AppError, name);
        assert.equal(error.status, 400, name);
        assert.equal(error.message, MARKS_MESSAGE, name);
        return true;
    }, name);
};

const refusedQuickly = (input: string): void => {
    const started = performance.now();
    let thrown: unknown = null;

    try {
        sanitizeText(input);
    } catch (error) {
        thrown = error;
    }

    const elapsed = performance.now() - started;
    assert.ok(elapsed < HOSTILE_TIME_BOUND_MS, `it took ${elapsed} ms`);
    assert.ok(thrown instanceof AppError, "it is refused");
    assert.equal(thrown.message, MARKS_MESSAGE);
};

const hex = (codePoint: number): string => `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;

// The characters that can join the one before them, taken from the Unicode data of the runtime: every character that comes
// after the first in some NFD form, and every character whose NFD form starts with one of those
const joiningCodePoints = (): number[] => {
    const forms: [codePoint: number, decomposed: number[]][] = [];
    const after = new Set<number>();

    for (let codePoint = 0; codePoint <= 0x10ffff; codePoint++) {
        if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
            continue;
        }

        const decomposed = [...String.fromCodePoint(codePoint).normalize("NFD")].map((character) => character.codePointAt(0) ?? 0);
        forms.push([codePoint, decomposed]);
        decomposed.slice(1).forEach((later) => after.add(later));
    }

    const startingWithOne = forms.filter(([, decomposed]) => after.has(decomposed[0])).map(([codePoint]) => codePoint);

    return [...new Set([...after, ...startingWithOne])].sort((first, second) => first - second);
};

const HANGUL_VOWEL = String.fromCodePoint(0x1161);
// U+0344 is one mark that NFC writes as two, and U+0958 a letter that NFC writes as a letter and a mark
const DIALYTIKA_TONOS = String.fromCodePoint(0x344);
const DEVANAGARI_QA = String.fromCodePoint(0x958);
// ten ordinary Korean syllables, half of them with a final consonant, twice, with no space between them
const KOREAN_SYLLABLES = String.fromCodePoint(0xc548, 0xb155, 0xd558, 0xc138, 0xc694, 0xbc18, 0xac11, 0xc2b5, 0xb2c8, 0xb2e4).repeat(2);

// text people write: each one has marks or other characters that join, none has more than 30 in a row
const TEXTS_WITH_MARKS: [name: string, input: string][] = [
    ["a decomposed Korean sentence", `${KOREAN_SYLLABLES} ${String.fromCodePoint(0xd55c, 0xad6d, 0xb9d0)}`.normalize("NFD")],
    // how people stretch a word: the compatibility vowel does not join the one before it
    ["a syllable stretched with 40 compatibility vowels U+314F", String.fromCodePoint(0xc544) + String.fromCodePoint(0x314f).repeat(40)],
    ["a Kirat Rai text with U+16D67", String.fromCodePoint(0x16d45, 0x16d67, 0x20, 0x16d52, 0x16d67, 0x16d56, 0x16d63)],
    ["decomposed Vietnamese", String.fromCodePoint(0x54, 0x69, 0x1ebf, 0x6e, 0x67, 0x20, 0x56, 0x69, 0x1ec7, 0x74).normalize("NFD")],
    ["pointed Hebrew", String.fromCodePoint(0x5e9, 0x5c1, 0x5b8, 0x5dc, 0x5d5, 0x5b9, 0x5dd)],
    ["vocalized Arabic", String.fromCodePoint(0x628, 0x650, 0x633, 0x652, 0x645, 0x650, 0x20, 0x631, 0x628, 0x651, 0x64e)],
    ["Thai", String.fromCodePoint(0xe17, 0xe35, 0xe48, 0xe19, 0xe35, 0xe48)],
    ["a Tibetan stack", String.fromCodePoint(0xf62, 0xf92, 0xfb1, 0xf74)],
    ["a keycap emoji", `Press ${String.fromCodePoint(0x31, 0xfe0f, 0x20e3)} to start`],
    ["Zalgo-like text under the limit", [..."Zalgo"].map((letter) => letter + String.fromCodePoint(0x30d, 0x316, 0x300, 0x323, 0x334).repeat(5)).join("")],
];

describe("sanitizeText", () => {
    it("keeps ordinary text, tabs and line breaks", () => {
        assert.equal(sanitizeText("Line one\n\tLine two"), "Line one\n\tLine two");
    });

    it("converts Windows and old Mac line endings to \\n", () => {
        assert.equal(sanitizeText("a\r\nb\rc"), "a\nb\nc");
    });

    it("removes control characters, including the null byte PostgreSQL rejects", () => {
        assert.equal(sanitizeText("a\u0000b\u0007c\u001Bd\u007Fe\u0086f"), "abcdef");
        assert.equal(sanitizeText("a\u001Cb\u001Dc\u001Ed\u001Fe"), "abcde");
    });

    it("deletes every other C0 and C1 control between two letters without a trace", () => {
        // all of them but tab, line feed, carriage return and the three that can separate words
        const ranges: [first: number, last: number][] = [[0x0000, 0x0008], [0x000e, 0x001f], [0x007f, 0x0084], [0x0086, 0x009f]];

        for (const [first, last] of ranges) {
            for (let code = first; code <= last; code++) {
                const name = `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;
                assert.equal(sanitizeText(`a${String.fromCodePoint(code)}b`), "ab", name);
            }
        }
    });

    // one test for each case, so that a failure does not hide the cases after it
    for (const [name, input] of SEPARATED_WORDS) {
        it(`keeps two words apart with one line feed: ${name}`, () => {
            assert.equal(sanitizeText(input), "one\ntwo");
        });
    }

    it("removes U+000B, U+000C and U+0085 next to whitespace without adding a line feed", () => {
        for (const [name, input, cleaned] of NEXT_TO_WHITESPACE) {
            assert.equal(sanitizeText(input), cleaned, name);
        }
    });

    it("removes a whole run that has whitespace on one side, whichever character touches it", () => {
        for (const [name, input] of RUNS_NEXT_TO_WHITESPACE) {
            assert.equal(sanitizeText(input), "one two", name);
        }
    });

    it("ignores a deleted character between U+000C and the whitespace next to it", () => {
        for (const [name, input, cleaned] of DELETED_NEXT_TO_WHITESPACE) {
            assert.equal(sanitizeText(input), cleaned, name);
        }
    });

    it("changes nothing when it cleans its own output again", () => {
        const inputs: [name: string, input: string][] = [
            ...SEPARATED_WORDS,
            ...NEXT_TO_WHITESPACE.map(([name, input]): [string, string] => [name, input]),
            ...RUNS_NEXT_TO_WHITESPACE,
            ...DELETED_NEXT_TO_WHITESPACE.map(([name, input]): [string, string] => [name, input]),
            // U+000C keeps e and the combining acute accent apart while the text is normalized
            ["U+000C between e and U+0301", "e\u000C\u0301"],
            ...[...COMPOSED_ACROSS_A_DELETED_CHARACTER, ...LINE_ENDING_ACROSS_A_DELETED_CHARACTER].map(([name, input]): [string, string] => [name, input]),
        ];
        for (const [name, input] of inputs) {
            const cleaned = sanitizeText(input);
            assert.equal(sanitizeText(cleaned), cleaned, name);
        }
    });

    it("composes a letter and a mark that a deleted character kept apart", () => {
        for (const [name, input, cleaned] of COMPOSED_ACROSS_A_DELETED_CHARACTER) {
            assert.equal(sanitizeText(input), cleaned, name);
        }
    });

    it("reads a CR and an LF that a deleted character kept apart as one line ending", () => {
        for (const [name, input, cleaned] of LINE_ENDING_ACROSS_A_DELETED_CHARACTER) {
            assert.equal(sanitizeText(input), cleaned, name);
        }
    });

    it("removes byte order marks", () => {
        assert.equal(sanitizeText(`${BYTE_ORDER_MARK}hello${BYTE_ORDER_MARK} world`), "hello world");
    });

    it("replaces lone surrogates and keeps valid pairs", () => {
        assert.equal(sanitizeText("a\uD800b"), "a�b");
        assert.equal(sanitizeText("a\uDC00b"), "a�b");
        assert.equal(sanitizeText("emoji 😀"), "emoji 😀");
    });

    it("normalizes to NFC so equal-looking text has one encoding", () => {
        assert.equal(sanitizeText("Café"), "Café");
    });

    it("trims and returns an empty string when nothing readable is left", () => {
        assert.equal(sanitizeText("  \n hello \t "), "hello");
        assert.equal(sanitizeText(`\u0000\u0001 \r\n ${BYTE_ORDER_MARK}`), "");
        assert.equal(sanitizeText("\u000B\u000C\u0085"), "");
        for (const character of ["\u000B", "\u000C", "\u0085"]) {
            const name = `U+${character.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")} at both ends`;
            assert.equal(sanitizeText(`${character}hello${character}`), "hello", name);
        }
    });

    // a pattern that tries again from every position of such a run takes time that grows with the square of its length
    it("cleans a long run of U+000C or U+0085 before a space quickly", () => {
        for (const [name, character] of [["U+000C", "\u000C"], ["U+0085", "\u0085"]] as const) {
            const text = `one${character.repeat(40_000)} two`;
            const started = performance.now();

            const cleaned = sanitizeText(text);

            const elapsed = performance.now() - started;
            assert.ok(elapsed < 1000, `${name}: it took ${elapsed} ms`);
            assert.equal(cleaned, "one two", name);
        }
    });
});

describe("sanitizeText: a run of combining marks", () => {
    it("refuses a letter followed by 31 marks with a 400 AppError that says why", () => {
        assertRefusedForItsMarks(`a${ACUTE.repeat(31)}`);
    });

    it("counts spacing marks and enclosing marks like the others", () => {
        for (const [name, codePoint] of [["a spacing mark, U+0903", 0x903], ["an enclosing mark, U+20DD", 0x20dd]] as const) {
            assertRefusedForItsMarks(`a${String.fromCodePoint(codePoint).repeat(31)}`, name);
        }
    });

    it("refuses 31 marks outside the basic plane", () => {
        assertRefusedForItsMarks(`a${MARK_OUTSIDE_THE_BASIC_PLANE.repeat(31)}`);
    });

    it("counts one run across a null byte that is deleted: 16 marks, U+0000, 16 marks", () => {
        assertRefusedForItsMarks(`a${ACUTE.repeat(16)}${NUL}${ACUTE.repeat(16)}`);
    });

    it("counts one run across a byte order mark that is deleted: 16 marks, U+FEFF, 16 marks", () => {
        assertRefusedForItsMarks(`a${ACUTE.repeat(16)}${BYTE_ORDER_MARK}${ACUTE.repeat(16)}`);
    });

    // normalizing a long run of marks in the wrong order takes time that grows with the square of its length
    it("refuses a long run of marks in the wrong order quickly", () => {
        refusedQuickly(HOSTILE_MARKS);
    });

    // a check of the text as typed would let this through to normalize: the deletions make its long run
    it("refuses quickly short runs in the wrong order that only a deleted U+0000 keeps apart", () => {
        assert.doesNotMatch(HOSTILE_RUNS_JOINED_BY_DELETION, /\p{M}{31}/u, "no run is over the limit as typed");

        refusedQuickly(HOSTILE_RUNS_JOINED_BY_DELETION);
    });

    it("accepts a run of exactly 30 marks", () => {
        const input = `a${ACUTE.repeat(30)}`;

        assert.equal(sanitizeText(input), input.normalize("NFC"));
    });

    it("counts code points, not UTF-16 units: 30 marks outside the basic plane (60 units) are accepted", () => {
        const input = `a${MARK_OUTSIDE_THE_BASIC_PLANE.repeat(30)}`;
        assert.equal(input.length, 61);

        assert.equal(sanitizeText(input), input.normalize("NFC"));
    });

    it("counts each run on its own: two runs of 30 apart by a letter, a line feed or a vertical tab are accepted", () => {
        const run = `a${ACUTE.repeat(30)}`;
        const marks = ACUTE.repeat(30);

        assert.equal(sanitizeText(`${run}b${marks}`), `${run}b${marks}`.normalize("NFC"), "a letter");
        assert.equal(sanitizeText(`${run}${LINE_FEED}${marks}`), `${run}${LINE_FEED}${marks}`.normalize("NFC"), "a line feed");
        // the vertical tab is all that separates the two runs, so it becomes a line feed
        assert.equal(sanitizeText(`${run}${VERTICAL_TAB}${marks}`), `${run}${LINE_FEED}${marks}`.normalize("NFC"), "a vertical tab");
    });

    for (const [name, input] of TEXTS_WITH_MARKS) {
        it(`accepts ${name}, in NFC`, () => {
            assert.equal(sanitizeText(input), input.normalize("NFC"));
        });
    }
});

describe("sanitizeText: characters that join the one before them", () => {
    // a future Unicode version with a new character of this kind fails here instead of opening the hole again
    it("refuses 31 in a row of every character that the runtime's Unicode data says can join", () => {
        const joining = joiningCodePoints();
        assert.ok(joining.includes(0x301) && joining.includes(0x1161) && joining.includes(0x11a8), "the collection is not empty");

        const notRefused = joining.filter((codePoint) => {
            try {
                sanitizeText(`a${String.fromCodePoint(codePoint).repeat(31)}`);
                return true;
            } catch (error) {
                return !(error instanceof AppError && error.message === MARKS_MESSAGE);
            }
        });

        assert.equal(notRefused.length, 0, `${notRefused.length} of ${joining.length} are not refused: ${notRefused.map(hex).join(" ")}`);
    });

    it("counts two short runs bridged by a Hangul vowel as one: 16 marks, U+1161, 16 marks", () => {
        assertRefusedForItsMarks(`a${ACUTE.repeat(16)}${HANGUL_VOWEL}${ACUTE.repeat(16)}`);
    });

    it("refuses 40,000 times U+16D68 quickly", () => {
        refusedQuickly(HOSTILE_JOINERS);
    });

    it("refuses runs of 30 U+16D68 bridged by U+1161 quickly", () => {
        refusedQuickly(HOSTILE_BRIDGED_RUNS);
    });
});

describe("sanitizeText: a run that NFC makes longer", () => {
    it("refuses 16 times U+0344 after a letter: 16 marks as typed, 31 once normalized", () => {
        assertRefusedForItsMarks(`a${DIALYTIKA_TONOS.repeat(16)}`);
    });

    it("refuses U+0958 followed by 30 marks: NFC writes it as a letter and one more mark", () => {
        assertRefusedForItsMarks(`${DEVANAGARI_QA}${ACUTE.repeat(30)}`);
    });

    it("counts the normalized text by the same rule: runs of U+0344 bridged by U+1161", () => {
        assertRefusedForItsMarks(`a${DIALYTIKA_TONOS.repeat(8)}${HANGUL_VOWEL}${DIALYTIKA_TONOS.repeat(8)}`);
    });

    it("accepts 15 times U+0344 after a letter, and accepts its own output again unchanged", () => {
        const cleaned = sanitizeText(`a${DIALYTIKA_TONOS.repeat(15)}`);

        assert.equal(cleaned, `a${DIALYTIKA_TONOS.repeat(15)}`.normalize("NFC"));
        assert.equal(sanitizeText(cleaned), cleaned);
    });
});
