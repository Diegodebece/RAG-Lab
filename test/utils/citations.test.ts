import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { extractCitationIds, hasValidCitations } from "../../src/v1/utils/citations.util.js";
import type { Fragment } from "../../src/v1/types/runs.type.js";

// Ported from RAG Web (test/utils/citations.test.ts): the citation rule is the evaluated one.
const fragment = (id: string, text: string): Fragment => ({ id, chunkIndex: 0, text, retrieval: "match", score: 0.8 });

const fragments: Fragment[] = [
    fragment("F1", "Press F5 to refresh the page."),
    fragment("F2", "The settings menu is under the gear icon."),
    fragment("F3", "Changes are saved automatically.")
];

describe("extractCitationIds", () => {
    it("returns cited ids in order of first appearance, without duplicates", () => {
        assert.deepEqual(extractCitationIds("A [F2]. B [F1][F2]. C [F10]."), ["F2", "F1", "F10"]);
    });

    it("reads lists of ids inside one pair of brackets", () => {
        assert.deepEqual(extractCitationIds("A [F1, F2]. B [F3; F1]. C [ F4 ]."), ["F1", "F2", "F3", "F4"]);
    });

    it("ignores ids that are not in brackets", () => {
        assert.deepEqual(extractCitationIds("See F1 and (F2)."), []);
    });

    it("ignores brackets that hold anything besides ids", () => {
        assert.deepEqual(extractCitationIds("Press [F5 key] or [see F2]."), []);
    });

    it("returns nothing for an answer without citations", () => {
        assert.deepEqual(extractCitationIds("No citations here."), []);
    });
});

describe("citation parsing on hostile input", () => {
    // guards against regular expressions whose running time explodes on crafted text (ReDoS)
    it("handles 200,000 characters of near-citations in well under a second", () => {
        const started = performance.now();

        extractCitationIds(`[F1${", F1".repeat(50000)}`);
        hasValidCitations("[F1 ".repeat(50000), fragments);

        assert.ok(performance.now() - started < 1000);
    });
});

describe("hasValidCitations", () => {
    it("accepts an answer whose citations were all provided", () => {
        assert.equal(hasValidCitations("Open the gear icon [F2]; changes save themselves [F3].", fragments), true);
    });

    it("accepts a list citation", () => {
        assert.equal(hasValidCitations("Open the gear icon; changes save themselves [F2, F3].", fragments), true);
    });

    it("rejects an answer without any citation", () => {
        assert.equal(hasValidCitations("Open the gear icon.", fragments), false);
    });

    it("rejects an invented citation id, alone or inside a list", () => {
        assert.equal(hasValidCitations("Open the gear icon [F2] [F7].", fragments), false);
        assert.equal(hasValidCitations("Open the gear icon [F2, F7].", fragments), false);
    });

    it("accepts an F-term from the document, such as a key name, next to a valid citation", () => {
        assert.equal(hasValidCitations("Press F5 to refresh the page [F1].", fragments), true);
    });

    it("accepts a known id mentioned without brackets", () => {
        assert.equal(hasValidCitations("As F2 says, open the gear icon [F2].", fragments), true);
    });

    it("rejects an unknown id outside brackets that does not appear in the document", () => {
        assert.equal(hasValidCitations("Open the gear icon [F2], see also F9.", fragments), false);
    });
});

// A citation turned into a link (audit finding O1): a Markdown viewer would show "[F1]" as a link to an address the document or
// the model chose, so the answer does not count as cited. This goes beyond RAG Web's rule; every case above still holds.
describe("hasValidCitations: a citation turned into a link", () => {
    // every one is asked about, and those the rule accepts are listed
    const assertAll = (answers: string[], expected: boolean): void => {
        assert.deepEqual(answers.filter((answer) => hasValidCitations(answer, fragments) !== expected), []);
    };

    it("rejects a known citation with '(' right after it, whatever follows, a list and an image included", () => {
        assertAll([
            "Open the gear icon [F2](https://bad.example/x).",
            "Open the gear icon [F2](page.html).",
            "Open the gear icon [F2](<https://bad.example>).",
            "Open the gear icon [F2](page 3).",
            "Open the gear icon [F2](",
            "Both say so [F2, F3](//bad.example).",
            "Look ![F2](https://bad.example/p.png)",
            "Saved [F3], see [F1][F2](https://bad.example)."
        ], false);
    });

    it("rejects a known citation followed by a label that is not a list of F-ids", () => {
        assertAll([
            "Open the gear icon [F2][1].",
            "Open the gear icon [F2][here].",
            "Open the gear icon [F2][F1 and more].",
            "Both say so [F2, F3][ref]."
        ], false);
    });

    it("rejects a reference definition for a citation: any case, up to 3 leading spaces, <...>, //host, a title, or the URL on the next line", () => {
        assertAll([
            "Open the gear icon [F2].\n\n[F2]: https://bad.example/x",
            "Open the gear icon [F2].\n\n[f2]: https://bad.example/x",
            "Open the gear icon [F2].\n\n [F2]: https://bad.example",
            "Open the gear icon [F2].\n\n   [F2]: https://bad.example",
            "Open the gear icon [F2].\n\n[F2]: <https://bad.example>",
            "Open the gear icon [F2].\n\n[F2]: <page.html>",
            "Open the gear icon [F2].\n\n[F2]: //bad.example/x",
            "Open the gear icon [F2].\n\n[F2]:https://bad.example",
            "Open the gear icon [F2].\n\n[F2]: https://bad.example \"a title\"",
            "Open the gear icon [F2].\n\n[F2]:\nhttps://bad.example",
            "Open the gear icon [F2].\n\n[F2]:\n   https://bad.example",
            "Open the gear icon [F2].\n\n[F2]:\r\nhttps://bad.example",
            "[F2]: https://bad.example"
        ], false);
    });

    // a definition inside a block quote or a list item defines the link for the whole answer too
    it("rejects a reference definition inside a block quote or a list item, nested ones too", () => {
        const prefixes = ["> ", ">", "- ", "* ", "+ ", "1. ", "12) ", "> - ", "- > ", "> > ", "- - ", "> 1. ", "  > ", "   - "];

        assertAll(prefixes.map((prefix) => `Open the gear icon [F2].\n\n${prefix}[F2]: https://bad.example/x`), false);
        assertAll([
            "> Open the gear icon [F2].\n>\n> [F2]: <https://bad.example>",
            "Open the gear icon [F2].\n\n- [f2]: //bad.example",
            "- [F2]: https://bad.example"
        ], false);
    });

    it("still accepts a colon after a citation that has prose before it on its line, in a block quote or a list item too", () => {
        assertAll([
            "See [F2]: https://example.com",
            "> See [F2]: https://example.com",
            "- See [F2]: https://example.com",
            "1. See [F2]: https://example.com",
            "The gear icon - [F2]: https://example.com",
            "- [F2]: The lantern is green",
            "> [F2]: The lantern is green"
        ], true);
    });

    // "[F2][]" points to a definition of F2: without one it is only text, with one the definition is already refused
    it("accepts '[F2][]' with no definition, and rejects it with one", () => {
        assertAll(["Open the gear icon [F2][]."], true);
        assertAll(["Open the gear icon [F2][].\n\n[F2]: https://bad.example"], false);
    });

    it("rejects an answer with one linked citation even when another citation is a plain one", () => {
        assertAll([
            "Saved automatically [F3]. Open the gear icon [F2](https://bad.example).",
            "[F2](https://bad.example) Saved automatically [F3]."
        ], false);
    });

    it("still accepts adjacent citations, a parenthesis after a space, a colon followed by a sentence, and links that are not made of a citation", () => {
        assertAll([
            "Open the gear icon [F2][F3].",
            "Open the gear icon [F2][F1, F3].",
            "Open the gear icon [F2] (page 3).",
            "[F2]: The lantern is green",
            "As the manual says [F2]: the lantern is green.",
            "Open the gear icon [F2].\n\n[F3]: The lantern is green",
            "Open the gear icon [F2] https://example.com",
            "Read [the manual](https://example.com) and open the gear icon [F2].",
            "Open the gear icon [F2].\n\n    [F2]: https://in-a-code-block.example"
        ], true);
    });

    it("takes well under a second on each hostile text of near-links", () => {
        const hostile = [
            `[F1][${"[".repeat(200_000)}`,
            "[F1][".repeat(50_000),
            "[F1](".repeat(50_000),
            `[F1]:${" ".repeat(200_000)}`,
            `[F1]:${"\n".repeat(200_000)}`,
            `[F1]: <${"a".repeat(200_000)}`,
            "\n   [F1]: ".repeat(20_000),
            `${"\n ".repeat(100_000)}[F1]`,
            `[F1] ${"[".repeat(200_000)}`,
            // long runs of block quote and list markers, with and without a definition at the end
            `[F1]\n${">".repeat(200_000)}`,
            `[F1]\n${"> ".repeat(100_000)}x`,
            `[F1]\n${"- ".repeat(100_000)}x`,
            `[F1]\n${"> - ".repeat(50_000)}[F1]x`,
            `[F1]\n${"1. ".repeat(70_000)}x`,
            `[F1]\n${"1".repeat(200_000)}`,
            "[F1]\n> - 1. ".repeat(15_000),
            `[F1]\n${"-   ".repeat(50_000)}`
        ];

        for (const [position, text] of hostile.entries()) {
            const started = performance.now();

            hasValidCitations(text, fragments);

            assert.ok(performance.now() - started < 1000, `text ${position} took ${performance.now() - started} ms`);
        }
    });
});
