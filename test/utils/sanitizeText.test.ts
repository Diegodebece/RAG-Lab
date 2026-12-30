import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { sanitizeText } from "../../src/v1/utils/sanitizeText.util.js";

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
        ];
        for (const [name, input] of inputs) {
            const cleaned = sanitizeText(input);
            assert.equal(sanitizeText(cleaned), cleaned, name);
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
