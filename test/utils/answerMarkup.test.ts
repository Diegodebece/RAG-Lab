import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hasLinksOrMarkup } from "../../src/v1/utils/answerMarkup.util.js";

// What an answer holds that a viewer of Markdown or HTML would turn into a link, an image or an element (audit finding O1). The
// answer is never changed: the response only says so (answerHasLinks), so a client can show the text as text.

const assertAll = (answers: string[], expected: boolean): void => {
    assert.deepEqual(answers.filter((answer) => hasLinksOrMarkup(answer) !== expected), []);
};

describe("hasLinksOrMarkup: what it finds", () => {
    it("finds Markdown links and images, relative ones too", () => {
        assertAll([
            "Read [the manual](https://example.com) today.",
            "Read [the manual](page.html) today.",
            "Green [F1](//bad.example).",
            "![a lamp](https://example.com/lamp.png)",
            "![](lamp.png)"
        ], true);
    });

    it("finds reference definitions", () => {
        assertAll([
            "Green [1].\n\n[1]: https://example.com",
            "Green [F1].\n\n[F1]: <page.html>",
            "  [ref]: //host.example/x",
            "[ref]:\nhttps://example.com"
        ], true);
    });

    it("finds autolinks", () => {
        assertAll([
            "See <https://example.com>.",
            "Write to <mailto:keeper@example.com>.",
            "Write to <keeper@example.com>.",
            "Get <ftp://example.com/file>."
        ], true);
    });

    it("finds bare http, https and www addresses, in any case", () => {
        assertAll([
            "See http://example.com for more.",
            "https://example.com/a?b=1",
            "SEE HTTPS://EXAMPLE.COM",
            "Visit www.example.com now.",
            "(www.example.com)"
        ], true);
    });

    it("finds HTML tags: opening, closing, self-closing and with attributes", () => {
        assertAll([
            "<b>bold</b>",
            "one<br>two",
            "one<br/>two",
            "</div>",
            "<img src=x onerror=alert(1)>",
            "<a href='x'>here</a>",
            "<script>alert(1)</script>"
        ], true);
    });
});

describe("hasLinksOrMarkup: what it leaves alone", () => {
    it("says false for citations, comparisons, arrows and plain words", () => {
        assertAll([
            "",
            "The lantern is green [F1].",
            "Both say so [F1][F2].",
            "Both say so [F1, F2] (page 3).",
            "[F1]: The lantern is green",
            "3 < 5 and 7 > 2",
            "a <- b and b -> c",
            "I <3 lanterns",
            "See items [1] and [2].",
            "The http protocol and the www are old.",
            "Open notes.txt: the lamp is there."
        ], false);
    });
});

describe("hasLinksOrMarkup on hostile input", () => {
    it("takes well under a second on each text of near-links and near-tags", () => {
        const hostile = [
            "[".repeat(200_000),
            "![".repeat(100_000),
            "](".repeat(100_000),
            "[a](".repeat(50_000),
            "[".repeat(100_000) + "]".repeat(100_000),
            "<".repeat(200_000),
            "<a ".repeat(50_000),
            "<a b='".repeat(30_000),
            `<a ${" ".repeat(200_000)}`,
            `<${"a".repeat(200_000)}`,
            `<${"a".repeat(100_000)}@${"a".repeat(100_000)}`,
            `[x]:${" ".repeat(200_000)}`,
            `[x]:${"\n".repeat(200_000)}`,
            "\n   [x]".repeat(30_000),
            "http:/".repeat(30_000),
            "w".repeat(200_000)
        ];

        for (const [position, text] of hostile.entries()) {
            const started = performance.now();

            hasLinksOrMarkup(text);

            assert.ok(performance.now() - started < 1000, `text ${position} took ${performance.now() - started} ms`);
        }
    });
});
