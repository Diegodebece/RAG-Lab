import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as evaluationSet from "../../src/eval/evaluationSet.js";
import { loadEvaluationSet } from "../../src/eval/evaluationSet.js";

// The loader of an evaluation set (D15 and the orchestrator's refinements). The set is a JSON file of cases; every set and text in
// this file is invented, and lives in a folder of os.tmpdir().
//
// The contract this file gives the implementation (src/eval/evaluationSet.ts):
//   loadEvaluationSet(filePath): Promise<{ sha256: string; cases: EvaluationCase[] }>
//     sha256: of the bytes of the file, in lowercase hexadecimal
//     EvaluationCase = { id, question, document, answerable, evidence, questionType }, and nothing else:
//       document:   the name of the document, from the file name of indexPath without its extension ("data/eval-1000/foo.json" -> "foo")
//       answerable: false only for a case with unanswerable: true
//       evidence:   the passages: evidence.quote, then each evidence.additional[].quote; [] for an unanswerable case
//       questionType: the optional field questionType of the case, one of direct, paraphrase, two-passage, cross-reference, unanswerable
//                   (QUESTION_TYPES, in that fixed order), exactly as written; null for a case that has none
//     Fields it does not use (expectedAnswer, mustInclude, mustNotInclude, section, page, chapter, offset, ...) are ignored, not refused.
//   It rejects, naming every case by its id and never quoting a question or a passage (they are private data), for: a case without an
//   id (named by its position), indexPath or question, an answerable case without evidence.quote, an indexPath whose document name is
//   unsafe, and an id that is used twice; and for a file that is not JSON or has no list of cases.
//   Question types (D3, D4, D5 of the plan):
//     a questionType that is not exactly one of the five lowercase strings (null, "", another case, spaces around, a non-string,
//       "two_passage", ...): "case <id> has a questionType that is not one of direct, paraphrase, two-passage, cross-reference,
//       unanswerable"; the message never repeats the value
//     a set where some cases have a type and some do not: "questionType is given to N of M cases; these have none: <ids>"
//     the type unanswerable if and only if unanswerable: true, both directions refused naming the id; a case typed two-passage or
//       cross-reference needs at least two passages (evidence.quote and at least one evidence.additional), naming the id
//     the problems are listed together with the other problems of the loader, as ever

let folder = "";
let counter = 0;

before(async () => {
    folder = await mkdtemp(path.join(tmpdir(), "rag-lab-set-"));
});

after(() => rm(folder, { recursive: true, force: true }));

const writeSet = async (content: unknown): Promise<string> => {
    counter += 1;
    const file = path.join(folder, `set-${counter}.json`);
    await writeFile(file, typeof content === "string" ? content : JSON.stringify(content), "utf8");
    return file;
};

const answerable = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    indexPath: "data/eval-1000/guide-one.json",
    question: `INVENTED-QUESTION-${id}`,
    expectedAnswer: "INVENTED-ANSWER",
    mustInclude: [["x"]],
    mustNotInclude: [],
    evidence: { quote: `INVENTED-QUOTE-${id}`, section: "2.1", page: 4, chapter: 2, offset: 120 },
    ...extra
});

const messageOf = async (file: string): Promise<string> => {
    try {
        await loadEvaluationSet(file);
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }

    throw new Error("the set was loaded, and it should have been refused");
};

describe("loadEvaluationSet: what it reads", () => {
    it("reads an answerable case into { id, question, document, answerable, evidence, questionType } and nothing else", async () => {
        const file = await writeSet({ version: 1, description: "An invented set.", cases: [answerable("q-1")] });

        const { cases } = await loadEvaluationSet(file);

        assert.deepEqual(cases, [{ id: "q-1", question: "INVENTED-QUESTION-q-1", document: "guide-one", answerable: true, evidence: ["INVENTED-QUOTE-q-1"], questionType: null }]);
        assert.deepEqual(Object.keys(cases[0]).sort(), ["answerable", "document", "evidence", "id", "question", "questionType"]);
    });

    it("takes the passages of a case as evidence.quote followed by each additional quote, in order", async () => {
        const file = await writeSet({
            cases: [answerable("q-1", { evidence: { quote: "first passage", additional: [{ quote: "second passage", page: 9 }, { quote: "third passage" }] } })]
        });

        assert.deepEqual((await loadEvaluationSet(file)).cases[0].evidence, ["first passage", "second passage", "third passage"]);
    });

    it("takes a case with an empty list of additional passages, or none, as a case with one passage", async () => {
        const file = await writeSet({
            cases: [
                answerable("q-1", { evidence: { quote: "only one", additional: [] } }),
                answerable("q-2", { evidence: { quote: "again only one" } })
            ]
        });

        assert.deepEqual((await loadEvaluationSet(file)).cases.map((item) => item.evidence), [["only one"], ["again only one"]]);
    });

    it("reads a case with unanswerable: true as not answerable, with no passages, whether or not it has the fields of an answerable one", async () => {
        const file = await writeSet({
            cases: [
                { id: "u-1", indexPath: "data/eval-1000/guide-one.json", question: "An invented question nobody can answer?", mustInclude: [], mustNotInclude: ["x"], unanswerable: true },
                answerable("u-2", { unanswerable: true })
            ]
        });

        const { cases } = await loadEvaluationSet(file);

        assert.deepEqual(cases.map((item) => [item.id, item.answerable, item.evidence]), [["u-1", false, []], ["u-2", false, []]]);
    });

    it("names the document of each case by the file name of its indexPath, without the extension", async () => {
        const file = await writeSet({
            cases: [
                answerable("q-1", { indexPath: "data/eval-1000/guide-one.json" }),
                answerable("q-2", { indexPath: "data\\eval-500\\Guide Two.json" }),
                answerable("q-3", { indexPath: "guide.three.json" })
            ]
        });

        assert.deepEqual((await loadEvaluationSet(file)).cases.map((item) => item.document), ["guide-one", "Guide Two", "guide.three"]);
    });

    it("keeps the cases in the order of the file, and ignores the fields it does not use, the unknown ones included", async () => {
        const file = await writeSet({
            version: 3,
            note: "ignored",
            cases: [answerable("q-b", { foo: { nested: true }, tags: ["x"] }), answerable("q-a"), answerable("q-c")]
        });

        assert.deepEqual((await loadEvaluationSet(file)).cases.map((item) => item.id), ["q-b", "q-a", "q-c"]);
    });

    it("gives the SHA-256 of the bytes of the file, in lowercase hexadecimal", async () => {
        const text = JSON.stringify({ cases: [answerable("q-1")] }, null, 2);
        const file = await writeSet(text);

        const { sha256 } = await loadEvaluationSet(file);

        assert.equal(sha256, createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex"));
        assert.match(sha256, /^[0-9a-f]{64}$/);
    });

    it("accepts a set with no cases", async () => {
        assert.deepEqual((await loadEvaluationSet(await writeSet({ cases: [] }))).cases, []);
    });
});

describe("loadEvaluationSet: what it refuses", () => {
    it("refuses a case without an indexPath, naming the case by its id", async () => {
        const { indexPath: _removed, ...withoutPath } = answerable("q-nopath");

        const message = await messageOf(await writeSet({ cases: [answerable("q-fine"), withoutPath] }));

        assert.ok(message.includes("q-nopath"), message);
        assert.ok(!message.includes("q-fine"), "the sound case is not named");
    });

    it("refuses a case without a question, or with an empty one, naming it", async () => {
        const { question: _removed, ...withoutQuestion } = answerable("q-noquestion");

        for (const bad of [withoutQuestion, answerable("q-emptyquestion", { question: "" })]) {
            const message = await messageOf(await writeSet({ cases: [bad] }));

            assert.ok(message.includes(String(bad.id)), message);
        }
    });

    it("refuses a case without an id, saying which one by its position", async () => {
        const { id: _removed, ...withoutId } = answerable("x");

        const message = await messageOf(await writeSet({ cases: [answerable("q-1"), withoutId] }));

        assert.match(message, /\b2\b/, `the second case: ${message}`);
    });

    it("refuses an answerable case without evidence, with an evidence without a quote, or with an empty quote, naming it", async () => {
        const { evidence: _removed, ...withoutEvidence } = answerable("q-noevidence");
        const cases = [
            withoutEvidence,
            answerable("q-noquote", { evidence: { section: "1" } }),
            answerable("q-emptyquote", { evidence: { quote: "" } }),
            answerable("q-spacesquote", { evidence: { quote: "   " } })
        ];

        for (const bad of cases) {
            const message = await messageOf(await writeSet({ cases: [bad] }));

            assert.ok(message.includes(String(bad.id)), message);
        }
    });

    it("lists every case that is wrong, not only the first", async () => {
        const { indexPath: _removed, ...withoutPath } = answerable("q-nopath");

        const message = await messageOf(await writeSet({ cases: [withoutPath, answerable("q-noquestion", { question: "" }), answerable("q-ok"), answerable("q-noquote", { evidence: {} })] }));

        for (const id of ["q-nopath", "q-noquestion", "q-noquote"]) {
            assert.ok(message.includes(id), `${id} is named: ${message}`);
        }

        assert.ok(!message.includes("q-ok"));
    });

    it("refuses a case whose indexPath gives an unsafe document name, naming the case", async () => {
        for (const indexPath of ["data/eval/..", "data/eval/a..b.json", "C:guide.json", "data/eval/"]) {
            const message = await messageOf(await writeSet({ cases: [answerable("q-unsafe", { indexPath })] }));

            assert.ok(message.includes("q-unsafe"), `${indexPath}: ${message}`);
        }
    });

    it("refuses an id that two cases share, naming it", async () => {
        const message = await messageOf(await writeSet({ cases: [answerable("q-twice"), answerable("q-other"), answerable("q-twice")] }));

        assert.ok(message.includes("q-twice"), message);
    });

    it("never writes a question, an answer or a passage in the message of a refusal", async () => {
        const { indexPath: _removed, ...withoutPath } = answerable("q-nopath");
        const message = await messageOf(await writeSet({ cases: [withoutPath, answerable("q-emptyquote", { evidence: { quote: "" } })] }));

        for (const privateText of ["INVENTED-QUESTION", "INVENTED-ANSWER", "INVENTED-QUOTE"]) {
            assert.ok(!message.includes(privateText), `the message holds ${privateText}: ${message}`);
        }
    });

    it("refuses a file that is not JSON, a JSON value that is not an object, and an object without a list of cases", async () => {
        for (const content of ["{\"cases\": [", "[]", "\"text\"", "null", "{}", "{\"cases\": {}}", "{\"cases\": \"x\"}"]) {
            await assert.rejects(loadEvaluationSet(await writeSet(content)), Error, content);
        }
    });

    it("refuses a case that is not an object", async () => {
        await assert.rejects(loadEvaluationSet(await writeSet({ cases: [5] })));
        await assert.rejects(loadEvaluationSet(await writeSet({ cases: [null] })));
    });

    it("rejects with an error for a file that does not exist", async () => {
        await assert.rejects(loadEvaluationSet(path.join(folder, "no-such-set.json")));
    });
});

const NOT_ONE_OF = "has a questionType that is not one of direct, paraphrase, two-passage, cross-reference, unanswerable";

const unanswerableCase = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    indexPath: "data/eval-1000/guide-one.json",
    question: `INVENTED-QUESTION-${id}`,
    mustInclude: [],
    mustNotInclude: ["x"],
    unanswerable: true,
    ...extra
});

const twoPassages = { quote: "INVENTED-FIRST-PASSAGE", additional: [{ quote: "INVENTED-SECOND-PASSAGE", page: 3 }] };

describe("loadEvaluationSet: question types", () => {
    it("exports QUESTION_TYPES: the five values, in the fixed order", () => {
        assert.deepEqual(Reflect.get(evaluationSet, "QUESTION_TYPES"), ["direct", "paraphrase", "two-passage", "cross-reference", "unanswerable"]);
    });

    it("reads each of the five types as it is written", async () => {
        const file = await writeSet({
            cases: [
                answerable("q-direct", { questionType: "direct" }),
                answerable("q-paraphrase", { questionType: "paraphrase" }),
                answerable("q-two", { questionType: "two-passage", evidence: twoPassages }),
                answerable("q-cross", { questionType: "cross-reference", evidence: twoPassages }),
                unanswerableCase("q-none", { questionType: "unanswerable" })
            ]
        });

        const { cases } = await loadEvaluationSet(file);

        assert.deepEqual(cases.map((item) => [item.id, item.questionType]), [
            ["q-direct", "direct"],
            ["q-paraphrase", "paraphrase"],
            ["q-two", "two-passage"],
            ["q-cross", "cross-reference"],
            ["q-none", "unanswerable"]
        ]);
        assert.deepEqual(cases[2].evidence, ["INVENTED-FIRST-PASSAGE", "INVENTED-SECOND-PASSAGE"], "the rest of the case is read as before");
        assert.equal(cases[4].answerable, false);
    });

    it("gives questionType null to every case of a set that has no types, answerable or not, and reads the rest as before", async () => {
        const file = await writeSet({ cases: [answerable("q-1"), unanswerableCase("q-2")] });

        const { cases } = await loadEvaluationSet(file);

        assert.deepEqual(cases, [
            { id: "q-1", question: "INVENTED-QUESTION-q-1", document: "guide-one", answerable: true, evidence: ["INVENTED-QUOTE-q-1"], questionType: null },
            { id: "q-2", question: "INVENTED-QUESTION-q-2", document: "guide-one", answerable: false, evidence: [], questionType: null }
        ]);
    });

    it("accepts a direct and a paraphrase case with two passages, and a two-passage and a cross-reference case with exactly two", async () => {
        const file = await writeSet({
            cases: [
                answerable("q-direct", { questionType: "direct", evidence: twoPassages }),
                answerable("q-paraphrase", { questionType: "paraphrase" }),
                answerable("q-two", { questionType: "two-passage", evidence: twoPassages }),
                answerable("q-cross", { questionType: "cross-reference", evidence: twoPassages })
            ]
        });

        assert.equal((await loadEvaluationSet(file)).cases.length, 4);
    });

    it("refuses a questionType that is not exactly one of the five values, naming the case and never repeating the value", async () => {
        const values: unknown[] = ["Direct", "DIRECT", " direct", "direct ", "two_passage", "multi-hop", "", null, 3, true, ["direct"], { type: "direct" }, "INVENTED-QUESTION-q-x"];

        for (const value of values) {
            const message = await messageOf(await writeSet({ cases: [answerable("q-x", { questionType: value })] }));

            assert.ok(message.includes(`case q-x ${NOT_ONE_OF}`), `${JSON.stringify(value)}: ${message}`);
        }
    });

    it("never repeats the value it refuses, whatever it is", async () => {
        const message = await messageOf(await writeSet({ cases: [answerable("q-x", { questionType: "INVENTED-QUESTION-q-x" })] }));

        assert.ok(message.includes("q-x"), message);
        assert.ok(!message.includes("INVENTED-QUESTION"), `the message holds the value: ${message}`);
    });

    it("lists every bad type together with the other problems of the set, and not the sound case", async () => {
        const message = await messageOf(await writeSet({
            cases: [
                answerable("q-badone", { questionType: "Direct" }),
                answerable("q-badtwo", { questionType: "multi-hop" }),
                answerable("q-noquestion", { question: "", questionType: "direct" }),
                answerable("q-ok", { questionType: "paraphrase" })
            ]
        }));

        for (const id of ["q-badone", "q-badtwo", "q-noquestion"]) {
            assert.ok(message.includes(id), `${id} is named: ${message}`);
        }

        assert.ok(!message.includes("q-ok"), message);
    });

    it("refuses a set where only some of the cases have a type, saying how many and naming the ones without", async () => {
        const file = await writeSet({
            cases: [
                answerable("q-a", { questionType: "direct" }),
                answerable("q-b", { questionType: "paraphrase" }),
                answerable("q-c"),
                answerable("q-d")
            ]
        });

        const message = await messageOf(file);

        assert.ok(message.includes("questionType is given to 2 of 4 cases; these have none: q-c, q-d"), message);
        assert.ok(!message.includes("q-a") && !message.includes("q-b"), "the cases that have a type are not named");
    });

    it("counts an unanswerable case without a type as a case without one when the set is mixed", async () => {
        const file = await writeSet({ cases: [answerable("q-a", { questionType: "direct" }), unanswerableCase("q-none")] });

        const message = await messageOf(file);

        assert.ok(message.includes("questionType is given to 1 of 2 cases; these have none: q-none"), message);
    });

    it("refuses a case typed unanswerable that does not say unanswerable: true, naming it", async () => {
        const message = await messageOf(await writeSet({ cases: [answerable("q-ok", { questionType: "direct" }), answerable("q-typeonly", { questionType: "unanswerable" })] }));

        assert.ok(message.includes("q-typeonly"), message);
        assert.ok(!message.includes("q-ok"), "the sound case is not named");
    });

    it("refuses a case with unanswerable: true that is typed as another type, naming it", async () => {
        const message = await messageOf(await writeSet({ cases: [answerable("q-ok", { questionType: "direct" }), unanswerableCase("q-flagonly", { questionType: "paraphrase" })] }));

        assert.ok(message.includes("q-flagonly"), message);
        assert.ok(!message.includes("q-ok"), "the sound case is not named");
    });

    it("refuses a two-passage case and a cross-reference case with a single passage, naming each", async () => {
        const message = await messageOf(await writeSet({
            cases: [
                answerable("q-ok", { questionType: "direct" }),
                answerable("q-twoalone", { questionType: "two-passage" }),
                answerable("q-crossalone", { questionType: "cross-reference", evidence: { quote: "INVENTED-ONLY-PASSAGE", additional: [] } })
            ]
        }));

        assert.ok(message.includes("q-twoalone"), message);
        assert.ok(message.includes("q-crossalone"), message);
        assert.ok(!message.includes("q-ok"), "the sound case is not named");
        assert.ok(!message.includes("INVENTED-ONLY-PASSAGE"), "no passage in the message");
    });
});

// An id is printed in the reports and the logs, so it cannot hold a control character (an escape sequence, a line break): the loader
// refuses it and names the case by its position, never by the id. The characters are built from their code points, so that this file
// holds none of them.
describe("loadEvaluationSet: ids with a control character", () => {
    const at = (...codePoints: number[]): string => String.fromCodePoint(...codePoints);
    const REFUSED = (position: number) => `case ${position} has an id with a control character`;

    const BAD_CHARACTERS: [string, number][] = [
        ["U+000A, a line feed", 0x0a],
        ["U+001B, an escape that starts a terminal sequence", 0x1b],
        ["U+0009, a tab", 0x09],
        ["U+0000, a null", 0x00],
        ["U+007F, a delete", 0x7f],
        ["U+0085, a next line of the C1 block", 0x85],
        ["U+009B, a control sequence introducer of the C1 block", 0x9b]
    ];

    for (const [name, codePoint] of BAD_CHARACTERS) {
        it(`refuses an id with ${name}, naming the case by its position and not echoing the id`, async () => {
            const character = at(codePoint);
            const badId = `a${character}[2Jb`;

            const message = await messageOf(await writeSet({ cases: [answerable("q-fine"), answerable(badId)] }));

            assert.ok(message.includes(REFUSED(2)), message);
            assert.ok(!message.includes(badId), "the id is not in the message");
            assert.ok(!message.includes("[2J"), "no piece of the id is in the message");
            assert.ok(!message.includes(character), "the control character is not in the message");
            assert.ok(!message.includes("q-fine"), "the sound case is not named");
        });
    }

    it("counts the position from 1 in the file, whatever the cases before it", async () => {
        const message = await messageOf(await writeSet({ cases: [answerable(`a${at(0x0a)}b`), answerable("q-2"), answerable("q-3"), answerable(`c${at(0x1b)}d`)] }));

        assert.ok(message.includes(REFUSED(1)), message);
        assert.ok(message.includes(REFUSED(4)), message);
        assert.ok(!message.includes(REFUSED(2)) && !message.includes(REFUSED(3)), message);
    });

    it("does not call a repeated unsafe id a duplicate, which would print it", async () => {
        const badId = `a${at(0x1b)}[2Jb`;

        const message = await messageOf(await writeSet({ cases: [answerable(badId), answerable(badId)] }));

        assert.ok(message.includes(REFUSED(1)) && message.includes(REFUSED(2)), message);
        assert.ok(!message.includes("more than one case"), message);
        assert.ok(!message.includes(badId), "the id is not in the message");
    });

    it("lists the case with the unsafe id together with the other problems of the set", async () => {
        const message = await messageOf(await writeSet({ cases: [answerable(`a${at(0x0a)}b`), answerable("q-noquestion", { question: "" }), answerable("q-ok")] }));

        assert.ok(message.includes(REFUSED(1)), message);
        assert.ok(message.includes("q-noquestion"), message);
        assert.ok(!message.includes("q-ok"), message);
    });

    it("still loads ordinary ids: slugs, with dots, underscores, digits, capitals and an inner space", async () => {
        const ids = ["q-1", "doc.v2_final", "Q_007", "q 1"];

        const { cases } = await loadEvaluationSet(await writeSet({ cases: ids.map((id) => answerable(id)) }));

        assert.deepEqual(cases.map((item) => item.id), ids);
    });
});
