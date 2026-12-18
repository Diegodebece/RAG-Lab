import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { formatSummary, summarizeSize } from "../../src/eval/results.js";
import type { RunLine, Summary } from "../../src/eval/results.js";

// The numbers of a sweep, by question type (the per-type report of the harness). Pure unit tests over invented run lines: no database, no
// server. Every id, chunk and score here is made up, and every expected number is worked out by hand in the comments.
//
// The contract this file gives the implementation (src/eval/results.ts):
//   RunLine gains questionType: the type of the line's case, or null for a case of an untyped set
//   summarizeSize(lines, chunkCount, failedAtThisSize, sweepCases): SizeSummary
//     sweepCases = [{ id, questionType }]: every case of the sweep (the ones of --questions only), in any order
//     SizeSummary keeps today's keys in today's order and gains byType last:
//       byType: null when no case has a type, else an object with one group (a GroupSummary) for each type that has a case in the sweep,
//       built by walking the five types in the fixed order (direct, paraphrase, two-passage, cross-reference, unanswerable), never by
//       the order of the cases or the lines
//     GroupSummary keys, in this order: questions, answerable, evidenceFound, unmatched, failed, hitAtK, fullAtK, contextAtK, rank,
//       reference, topScore (the keys of the overall entry, minus chunkCount, latency and tokens); each group is computed over its own
//       lines alone, with the same rules as the overall entry
//     a type whose cases all failed stays in byType, with its ids in failed and null fractions
//   formatSummary(summary): after the overall lines of a size, when byType is not null, the line "  by question type:" and one line for
//     each type present, in the fixed order:
//       "    <type>: <questions> questions, hit@k <1: 0.50  3: ...>"  (the rendering of the overall hit@k line)
//       "    unanswerable: <questions> questions, searches that found nothing at the default configuration: <n>, top-1 score (p50/p95): <p50/p95>"
//     nothing at all for a size whose byType is null

type TypeName = "direct" | "paraphrase" | "two-passage" | "cross-reference" | "unanswerable";

const TYPES: TypeName[] = ["direct", "paraphrase", "two-passage", "cross-reference", "unanswerable"];
const SCORES = [0.9, 0.8, 0.7, 0.6, 0.5, 0.45, 0.4, 0.35];

interface Search {
    // the chunks of the matches, best first, and their scores (default: the first scores of SCORES)
    chunks: number[];
    scores?: number[];
    // the status of a reference search (a wide one is "matched" when it has matches)
    status?: "matched" | "no_match";
}

interface Spec {
    id: string;
    type: TypeName;
    answerable: boolean;
    // for each passage, the chunks each occurrence touches; [] for an unanswerable case
    evidence: number[][][];
    // false for an answerable case whose evidence is not in its document
    found?: boolean;
    rank: number | null;
    wide: Search | "failed" | "absent";
    reference: Search | "failed" | "absent";
}

const searchLine = (spec: Spec, kind: "wide" | "reference", typed: boolean): RunLine | null => {
    const search = kind === "wide" ? spec.wide : spec.reference;

    if (search === "absent") {
        return null;
    }

    const base = {
        questionId: spec.id,
        questionType: typed ? spec.type : null,
        answerable: spec.answerable,
        chunkSize: 300,
        repeat: 1,
        kind,
        evidenceFound: spec.answerable ? spec.found ?? true : null,
        evidenceChunks: spec.evidence,
        roundTripMs: 10,
        warmup: false,
        attempts: 1
    };

    if (search === "failed") {
        return { ...base, runId: null, configurationHash: null, status: "failed", httpStatus: 500, error: "The server failed", matches: [], rank: null, tokens: null, timings: null };
    }

    const scores = search.scores ?? SCORES.slice(0, search.chunks.length);

    return {
        ...base,
        runId: `run-${spec.id}-${kind}`,
        configurationHash: `hash-${kind}`,
        status: search.status ?? (search.chunks.length === 0 ? "no_match" : "matched"),
        httpStatus: 200,
        error: null,
        matches: search.chunks.map((chunkIndex, position) => ({ chunkIndex, score: scores[position] })),
        rank: kind === "wide" ? spec.rank : null,
        tokens: 10,
        timings: { waitMs: 0, embeddingMs: 5, retrievalMs: 2, totalMs: 8 }
    };
};

const linesOf = (specs: Spec[], typed: boolean): RunLine[] =>
    specs.flatMap((spec) => [searchLine(spec, "wide", typed), searchLine(spec, "reference", typed)].flatMap((line) => (line === null ? [] : [line])));

const sweepOf = (specs: Spec[], typed: boolean): { id: string; questionType: TypeName | null }[] =>
    specs.map((spec) => ({ id: spec.id, questionType: typed ? spec.type : null }));

// The scenario. Chunks are the numbers of the chunks; the best match is first and has the score 0.9 (but for the unanswerable cases).
//   d1: direct, one passage in chunk 5, matches 5, 1, 2: rank 1; the default configuration finds 5
//   d2: direct, passage in chunk 7, matches 1, 2, 3, 7, 4: rank 4; the default configuration finds only 2
//   p1: paraphrase, passage in chunk 9, matches 1, 2, 3: not found, rank null; the default configuration finds nothing
//   t1: two-passage, passages in chunks 10 and 20, matches 10, 3, 20: rank 1; the default configuration finds 10 and 20
//   x1: cross-reference, passages in chunks 30 and 33, matches 31, 8, 33: rank 3; the default configuration finds only 31
//   u1: unanswerable, one match of score 0.4; the default configuration finds it; u2: one match of score 0.1, the default finds nothing
const D1: Spec = { id: "d1", type: "direct", answerable: true, evidence: [[[5]]], rank: 1, wide: { chunks: [5, 1, 2] }, reference: { chunks: [5] } };
const D2: Spec = { id: "d2", type: "direct", answerable: true, evidence: [[[7]]], rank: 4, wide: { chunks: [1, 2, 3, 7, 4] }, reference: { chunks: [2] } };
const P1: Spec = { id: "p1", type: "paraphrase", answerable: true, evidence: [[[9]]], rank: null, wide: { chunks: [1, 2, 3] }, reference: { chunks: [] } };
const T1: Spec = { id: "t1", type: "two-passage", answerable: true, evidence: [[[10]], [[20]]], rank: 1, wide: { chunks: [10, 3, 20] }, reference: { chunks: [10, 20] } };
const X1: Spec = { id: "x1", type: "cross-reference", answerable: true, evidence: [[[30]], [[33]]], rank: 3, wide: { chunks: [31, 8, 33] }, reference: { chunks: [31] } };
const U1: Spec = { id: "u1", type: "unanswerable", answerable: false, evidence: [], rank: null, wide: { chunks: [1], scores: [0.4] }, reference: { chunks: [1], scores: [0.4] } };
const U2: Spec = { id: "u2", type: "unanswerable", answerable: false, evidence: [], rank: null, wide: { chunks: [1], scores: [0.1] }, reference: { chunks: [] } };

const SCENARIO = [D1, D2, P1, T1, X1, U1, U2];

const CHUNK_COUNT = 40;

const ks = (values: (number | null)[]): Record<string, number | null> => ({ 1: values[0], 3: values[1], 5: values[2], 10: values[3], 20: values[4], 30: values[5] });

const percentiles = (n: number, p50: number, p95: number) => ({ n, p50, p95 });

interface GroupArgs {
    questions: number;
    answerable: number;
    evidenceFound: number;
    unmatched?: string[];
    failed?: string[];
    hit: (number | null)[];
    full: (number | null)[];
    window1: (number | null)[];
    window2: (number | null)[];
    rank: { mean: number | null; median: number | null; notInTop30: number };
    reference: { contextRecall: number | null; noMatch: number };
    topScore: { answerable: ReturnType<typeof percentiles> | null; unanswerable: ReturnType<typeof percentiles> | null };
}

// the keys of a group, in order: those of the overall entry minus chunkCount, latency and tokens
const group = (args: GroupArgs) => ({
    questions: args.questions,
    answerable: args.answerable,
    evidenceFound: args.evidenceFound,
    unmatched: args.unmatched ?? [],
    failed: args.failed ?? [],
    hitAtK: ks(args.hit),
    fullAtK: ks(args.full),
    contextAtK: { 1: ks(args.window1), 2: ks(args.window2) },
    rank: args.rank,
    reference: args.reference,
    topScore: args.topScore
});

const GROUP_KEYS = ["questions", "answerable", "evidenceFound", "unmatched", "failed", "hitAtK", "fullAtK", "contextAtK", "rank", "reference", "topScore"];
const SIZE_KEYS = ["chunkCount", "questions", "answerable", "evidenceFound", "unmatched", "failed", "hitAtK", "fullAtK", "contextAtK", "rank", "reference", "latency", "tokens", "topScore"];

const same = (n: number) => ({ embeddingMs: percentiles(n, 5, 5), retrievalMs: percentiles(n, 2, 2), totalMs: percentiles(n, 8, 8), roundTripMs: percentiles(n, 10, 10) });

// the overall numbers of the scenario, by hand (5 answerable cases, all with their evidence found):
//   ranks 1, 4, null, 1, 3: hit@1 = d1, t1 = 2/5; hit@3 adds x1 = 3/5; hit@5 adds d2 = 4/5, and p1 never
//   full@k: d1 at every k; d2 from k 5 (7 is the fourth match); t1 from k 3; x1 and p1 never: 1/5, 2/5, 3/5, 3/5, 3/5, 3/5
//   context@k, window 1: d1 always; d2 from k 5; t1 from k 3 (chunk 20 needs the third match); x1 from k 3 (chunk 33 needs the third)
//   context@k, window 2: as window 1, but x1 from k 1 (the match 31 covers 29 to 33)
//   rank: mean (1 + 4 + 1 + 3) / 4 = 2.25, median 1 (nearest rank of 1, 1, 3, 4), 1 not in the top 30
//   default configuration: context recall d1 and t1 of 5 = 0.4; searches that found nothing: p1 and u2
const OVERALL = {
    chunkCount: CHUNK_COUNT,
    questions: 7,
    answerable: 5,
    evidenceFound: 5,
    unmatched: [],
    failed: [],
    hitAtK: ks([0.4, 0.6, 0.8, 0.8, 0.8, 0.8]),
    fullAtK: ks([0.2, 0.4, 0.6, 0.6, 0.6, 0.6]),
    contextAtK: { 1: ks([0.2, 0.6, 0.8, 0.8, 0.8, 0.8]), 2: ks([0.4, 0.6, 0.8, 0.8, 0.8, 0.8]) },
    rank: { mean: 2.25, median: 1, notInTop30: 1 },
    reference: { contextRecall: 0.4, noMatch: 2 },
    latency: { wide: same(7), reference: same(7) },
    tokens: { mean: 10, total: 140 },
    topScore: { answerable: percentiles(5, 0.9, 0.9), unanswerable: percentiles(2, 0.1, 0.4) }
};

// the numbers of each type, by hand, from its own lines alone
const GROUPS = {
    // d1 ranks 1, d2 ranks 4: hit 1/2 at k 1 and 3, 2/2 from k 5; full the same (d2's passage is in the top 5); context the same
    direct: group({
        questions: 2, answerable: 2, evidenceFound: 2,
        hit: [0.5, 0.5, 1, 1, 1, 1], full: [0.5, 0.5, 1, 1, 1, 1], window1: [0.5, 0.5, 1, 1, 1, 1], window2: [0.5, 0.5, 1, 1, 1, 1],
        rank: { mean: 2.5, median: 1, notInTop30: 0 },
        reference: { contextRecall: 0.5, noMatch: 0 },
        topScore: { answerable: percentiles(2, 0.9, 0.9), unanswerable: null }
    }),
    // p1 is not in the top 30: nothing is found at any k (0 of 1, not null), one question not in the top 30, no rank
    paraphrase: group({
        questions: 1, answerable: 1, evidenceFound: 1,
        hit: [0, 0, 0, 0, 0, 0], full: [0, 0, 0, 0, 0, 0], window1: [0, 0, 0, 0, 0, 0], window2: [0, 0, 0, 0, 0, 0],
        rank: { mean: null, median: null, notInTop30: 1 },
        reference: { contextRecall: 0, noMatch: 1 },
        topScore: { answerable: percentiles(1, 0.9, 0.9), unanswerable: null }
    }),
    // t1 ranks 1, but its second passage is the third match: full and context from k 3
    "two-passage": group({
        questions: 1, answerable: 1, evidenceFound: 1,
        hit: [1, 1, 1, 1, 1, 1], full: [0, 1, 1, 1, 1, 1], window1: [0, 1, 1, 1, 1, 1], window2: [0, 1, 1, 1, 1, 1],
        rank: { mean: 1, median: 1, notInTop30: 0 },
        reference: { contextRecall: 1, noMatch: 0 },
        topScore: { answerable: percentiles(1, 0.9, 0.9), unanswerable: null }
    }),
    // x1 ranks 3; its first passage (chunk 30) is never a match, so full never; context window 1 from k 3, window 2 from k 1
    "cross-reference": group({
        questions: 1, answerable: 1, evidenceFound: 1,
        hit: [0, 1, 1, 1, 1, 1], full: [0, 0, 0, 0, 0, 0], window1: [0, 1, 1, 1, 1, 1], window2: [1, 1, 1, 1, 1, 1],
        rank: { mean: 3, median: 3, notInTop30: 0 },
        reference: { contextRecall: 0, noMatch: 0 },
        topScore: { answerable: percentiles(1, 0.9, 0.9), unanswerable: null }
    }),
    // no recall and no rank for questions that have no answer; u2's default search found nothing; top-1 scores 0.1 and 0.4
    unanswerable: group({
        questions: 2, answerable: 0, evidenceFound: 0,
        hit: [null, null, null, null, null, null], full: [null, null, null, null, null, null], window1: [null, null, null, null, null, null], window2: [null, null, null, null, null, null],
        rank: { mean: null, median: null, notInTop30: 0 },
        reference: { contextRecall: null, noMatch: 1 },
        topScore: { answerable: null, unanswerable: percentiles(2, 0.1, 0.4) }
    })
};

const typedSize = () => summarizeSize(linesOf(SCENARIO, true), CHUNK_COUNT, [], sweepOf(SCENARIO, true));

// the type of the size, which is a group or null: the field is not in the types until the implementation adds it
const byTypeOf = (size: unknown): Record<string, unknown> => {
    const byType = Reflect.get(Object(size), "byType");

    assert.ok(typeof byType === "object" && byType !== null, `byType is an object: ${JSON.stringify(byType)}`);

    return byType as Record<string, unknown>;
};

describe("summarizeSize: a sweep of cases with no type", () => {
    it("leaves every overall number as it was, and gives byType null", () => {
        const size = summarizeSize(linesOf(SCENARIO, false), CHUNK_COUNT, [], sweepOf(SCENARIO, false));

        assert.deepEqual(size, { ...OVERALL, byType: null });
    });
});

describe("summarizeSize: by question type", () => {
    it("keeps the keys of the size in today's order with byType last, and the keys of each group in the order of the contract", () => {
        const size = typedSize();

        assert.deepEqual(Object.keys(size), [...SIZE_KEYS, "byType"]);

        for (const [type, entry] of Object.entries(byTypeOf(size))) {
            assert.deepEqual(Object.keys(Object(entry)), GROUP_KEYS, type);
        }
    });

    it("does not change any overall number when the cases are typed", () => {
        const { byType: _byType, ...overall } = typedSize() as unknown as Record<string, unknown>;

        assert.deepEqual(overall, OVERALL);
    });

    it("builds the groups in the fixed order, even when the cases and the lines come shuffled", () => {
        const shuffled = [U2, X1, D2, T1, U1, P1, D1];

        const size = summarizeSize(linesOf(shuffled, true), CHUNK_COUNT, [], sweepOf(shuffled, true));

        assert.deepEqual(Object.keys(byTypeOf(size)), TYPES);
    });

    it("leaves out a type that has no case in the sweep", () => {
        const only = [D1, U1];

        const size = summarizeSize(linesOf(only, true), CHUNK_COUNT, [], sweepOf(only, true));

        assert.deepEqual(Object.keys(byTypeOf(size)), ["direct", "unanswerable"]);
    });

    it("leaves out every type but the one present, for a sweep of one type", () => {
        const only = [P1];

        const size = summarizeSize(linesOf(only, true), CHUNK_COUNT, [], sweepOf(only, true));

        assert.deepEqual(Object.keys(byTypeOf(size)), ["paraphrase"]);
    });

    for (const type of ["direct", "paraphrase", "two-passage", "cross-reference"] as const) {
        it(`computes the numbers of ${type} from its own lines alone`, () => {
            assert.deepEqual(byTypeOf(typedSize())[type], GROUPS[type]);
        });
    }

    it("computes the group of unanswerable with null recall and rank, the searches of its default configuration that found nothing and its top-1 scores", () => {
        assert.deepEqual(byTypeOf(typedSize()).unanswerable, GROUPS.unanswerable);
    });

    it("partitions the overall numbers: the questions, the answerable, the evidence found and every hit count add up across the types", () => {
        const size = typedSize();
        const groups = Object.values(byTypeOf(size)).map((entry) => entry as ReturnType<typeof group>);

        for (const key of ["questions", "answerable", "evidenceFound"] as const) {
            assert.equal(groups.reduce((sum, entry) => sum + entry[key], 0), size[key], key);
        }

        for (const k of ["1", "3", "5", "10", "20", "30"]) {
            // a fraction of the cases whose evidence was found, so the count is the fraction times that number
            const counted = (kind: "hitAtK" | "fullAtK") => groups.reduce((sum, entry) => sum + Math.round((entry[kind][k] ?? 0) * entry.evidenceFound), 0);

            assert.equal(counted("hitAtK"), Math.round((size.hitAtK[k] ?? 0) * size.evidenceFound), `hit@${k}`);
            assert.equal(counted("fullAtK"), Math.round((size.fullAtK[k] ?? 0) * size.evidenceFound), `full@${k}`);
        }
    });
});

describe("summarizeSize: the cases that did not give a number", () => {
    // a1 and a2 are direct: a2's evidence is not in its document. p1 is paraphrase and fine. t1 (two-passage) had both of its searches
    // fail. x1 (cross-reference) has no line at all: its index failed, so the size is skipped for it (failedAtThisSize).
    const A1: Spec = { id: "a1", type: "direct", answerable: true, evidence: [[[2]]], rank: 1, wide: { chunks: [2, 6] }, reference: { chunks: [2] } };
    const A2: Spec = { id: "a2", type: "direct", answerable: true, found: false, evidence: [[]], rank: null, wide: { chunks: [3, 4] }, reference: { chunks: [3] } };
    const B1: Spec = { id: "b1", type: "paraphrase", answerable: true, evidence: [[[8]]], rank: 2, wide: { chunks: [1, 8] }, reference: { chunks: [1] } };
    const F1: Spec = { ...T1, id: "f1", wide: "failed", reference: "failed" };
    const G1: Spec = { ...X1, id: "g1", wide: "absent", reference: "absent" };
    const SPECS = [A1, A2, B1, F1, G1];

    const size = () => summarizeSize(linesOf(SPECS, true), CHUNK_COUNT, ["g1"], sweepOf(SPECS, true));

    it("gives the unmatched case to its own type, and counts the fractions of that type over the cases whose evidence was found", () => {
        const direct = byTypeOf(size()).direct as ReturnType<typeof group>;

        assert.deepEqual(direct.unmatched, ["a2"]);
        assert.deepEqual([direct.questions, direct.answerable, direct.evidenceFound], [2, 2, 1]);
        assert.deepEqual(direct.hitAtK, ks([1, 1, 1, 1, 1, 1]), "a1 alone is scored: its rank is 1");
        assert.deepEqual((byTypeOf(size()).paraphrase as ReturnType<typeof group>).unmatched, [], "the other types do not get it");
    });

    it("gives the failed case to its own type, which stays with null fractions, and does not give it to the others", () => {
        const twoPassage = byTypeOf(size())["two-passage"] as ReturnType<typeof group>;

        assert.deepEqual(twoPassage.failed, ["f1"]);
        assert.equal(twoPassage.evidenceFound, 0);
        assert.deepEqual(twoPassage.hitAtK, ks([null, null, null, null, null, null]));
        assert.deepEqual(twoPassage.fullAtK, ks([null, null, null, null, null, null]));
        assert.deepEqual(twoPassage.contextAtK, { 1: ks([null, null, null, null, null, null]), 2: ks([null, null, null, null, null, null]) });
        assert.deepEqual(twoPassage.rank, { mean: null, median: null, notInTop30: 0 });
        assert.deepEqual(twoPassage.reference, { contextRecall: null, noMatch: 0 });
        assert.deepEqual((byTypeOf(size()).direct as ReturnType<typeof group>).failed, []);
    });

    it("keeps a type whose only case has no line at its size (its index failed), with the id in failed and null fractions", () => {
        const crossReference = byTypeOf(size())["cross-reference"] as ReturnType<typeof group>;

        assert.deepEqual(crossReference.failed, ["g1"]);
        assert.equal(crossReference.evidenceFound, 0);
        assert.deepEqual(crossReference.hitAtK, ks([null, null, null, null, null, null]));
        assert.deepEqual(crossReference.rank, { mean: null, median: null, notInTop30: 0 });
    });

    it("partitions the unmatched and the failed cases: the lists of the types, put together and sorted, are the overall lists sorted", () => {
        const result = size();
        const groups = Object.values(byTypeOf(result)).map((entry) => entry as ReturnType<typeof group>);

        // the scenario has one of each, so that the check is not an empty list against an empty list
        assert.deepEqual(result.unmatched, ["a2"]);
        assert.deepEqual([...result.failed].sort(), ["f1", "g1"]);
        assert.deepEqual(groups.flatMap((entry) => entry.unmatched).sort(), [...result.unmatched].sort());
        assert.deepEqual(groups.flatMap((entry) => entry.failed).sort(), [...result.failed].sort());
    });

    it("lists the failed cases of every type in the overall failed, and keeps the types in the fixed order", () => {
        const result = size();

        assert.deepEqual([...result.failed].sort(), ["f1", "g1"]);
        assert.deepEqual(Object.keys(byTypeOf(result)), ["direct", "paraphrase", "two-passage", "cross-reference"]);
    });
});

describe("formatSummary: by question type", () => {
    const HEADER = "  by question type:";
    const LINES = {
        direct: "    direct: 2 questions, hit@k 1: 0.50  3: 0.50  5: 1.00  10: 1.00  20: 1.00  30: 1.00",
        paraphrase: "    paraphrase: 1 questions, hit@k 1: 0.00  3: 0.00  5: 0.00  10: 0.00  20: 0.00  30: 0.00",
        "two-passage": "    two-passage: 1 questions, hit@k 1: 1.00  3: 1.00  5: 1.00  10: 1.00  20: 1.00  30: 1.00",
        "cross-reference": "    cross-reference: 1 questions, hit@k 1: 0.00  3: 1.00  5: 1.00  10: 1.00  20: 1.00  30: 1.00",
        unanswerable: "    unanswerable: 2 questions, searches that found nothing at the default configuration: 1, top-1 score (p50/p95): 0.1/0.4"
    };

    // the overall lines come from an untyped size, so what is under test is the printing alone: the groups are the ones worked out above
    const summaryWith = (byType: unknown): Summary => {
        const size = summarizeSize(linesOf(SCENARIO, false), CHUNK_COUNT, [], sweepOf(SCENARIO, false));

        return { sweepId: "20261127T100000Z-invented", retrievalMode: "vector", sizes: { 300: { ...size, byType } as unknown as Summary["sizes"][string] }, warnings: [], aborted: null };
    };

    it("prints the header and one line for each type, in the fixed order, after the overall lines of the size", () => {
        const lines = formatSummary(summaryWith(GROUPS));

        const header = lines.indexOf(HEADER);

        assert.notEqual(header, -1, lines.join("\n"));
        assert.ok(lines.findIndex((line) => line.startsWith("  top-1 score")) < header, "after the overall lines");
        assert.deepEqual(lines.slice(header), [HEADER, ...TYPES.map((type) => LINES[type]), "Warnings: none"]);
    });

    it("prints only the types that are present, in the fixed order whatever the order of the keys, with n/a for a fraction that is null", () => {
        const nothing = group({
            questions: 1, answerable: 1, evidenceFound: 0, failed: ["f1"],
            hit: [null, null, null, null, null, null], full: [null, null, null, null, null, null], window1: [null, null, null, null, null, null], window2: [null, null, null, null, null, null],
            rank: { mean: null, median: null, notInTop30: 0 },
            reference: { contextRecall: null, noMatch: 0 },
            topScore: { answerable: null, unanswerable: null }
        });
        const inAnotherOrder = { unanswerable: { ...GROUPS.unanswerable, topScore: { answerable: null, unanswerable: null } }, "two-passage": nothing, direct: GROUPS.direct };

        const lines = formatSummary(summaryWith(inAnotherOrder));

        assert.deepEqual(lines.slice(lines.indexOf(HEADER)), [
            HEADER,
            LINES.direct,
            "    two-passage: 1 questions, hit@k 1: n/a  3: n/a  5: n/a  10: n/a  20: n/a  30: n/a, failed: 1",
            "    unanswerable: 2 questions, searches that found nothing at the default configuration: 1, top-1 score (p50/p95): n/a",
            "Warnings: none"
        ]);
    });

    it("prints no per-type block when byType is null", () => {
        const lines = formatSummary(summaryWith(null));

        assert.ok(!lines.some((line) => line.includes("by question type")), lines.join("\n"));
        assert.ok(!lines.some((line) => /^ {4}(direct|paraphrase|two-passage|cross-reference|unanswerable):/.test(line)), lines.join("\n"));
    });
});

// A failed search must not read as an empty result: when a size or a type has failed cases, its printed line ends with ", failed: <n>".
describe("formatSummary: the failed cases", () => {
    const NO_K = "1: n/a  3: n/a  5: n/a  10: n/a  20: n/a  30: n/a";
    const ALL_K = "1: 1.00  3: 1.00  5: 1.00  10: 1.00  20: 1.00  30: 1.00";

    // the default search of u3 failed: its wide search answered, with a top-1 score of 0.1
    const U3: Spec = { ...U2, id: "u3", reference: "failed" };
    // f1 had both searches fail; g1 has no line at all, its index failed (it is in failedAtThisSize)
    const F1: Spec = { ...T1, id: "f1", wide: "failed", reference: "failed" };
    const G1: Spec = { ...X1, id: "g1", wide: "absent", reference: "absent" };

    const printed = (specs: Spec[], failedAtThisSize: string[]): string[] => {
        const size = summarizeSize(linesOf(specs, true), CHUNK_COUNT, failedAtThisSize, sweepOf(specs, true));

        return formatSummary({ sweepId: "20261127T100000Z-invented", retrievalMode: "vector", sizes: { 300: size }, warnings: [], aborted: null });
    };

    const sizeLine = (lines: string[]): string => {
        const found = lines.find((line) => line.startsWith("Chunk size 300:"));

        assert.ok(found !== undefined, lines.join("\n"));

        return found;
    };

    it("ends the line of the size with ', failed: <n>' when the size has failed cases, those with a failed search and those whose index failed", () => {
        const lines = printed([D1, F1, G1], ["g1"]);

        assert.equal(sizeLine(lines), "Chunk size 300: 40 chunks; 2 questions, 2 answerable, evidence found for 1, not found for 0, failed: 2");
    });

    it("leaves the line of the size as it was when nothing failed", () => {
        const lines = printed(SCENARIO, []);

        assert.equal(sizeLine(lines), "Chunk size 300: 40 chunks; 7 questions, 5 answerable, evidence found for 5, not found for 0");
    });

    it("ends the line of a type with ', failed: <n>' for the type that has failed cases, and only for it", () => {
        const lines = printed([D1, F1, G1], ["g1"]);

        assert.ok(lines.includes(`    two-passage: 1 questions, hit@k ${NO_K}, failed: 1`), lines.join("\n"));
        assert.ok(lines.includes(`    direct: 1 questions, hit@k ${ALL_K}`), lines.join("\n"));
    });

    it("shows a type whose index failed as '0 questions' with ', failed: <n>', so that it does not read as an empty type", () => {
        const lines = printed([D1, F1, G1], ["g1"]);

        assert.ok(lines.includes(`    cross-reference: 0 questions, hit@k ${NO_K}, failed: 1`), lines.join("\n"));
    });

    it("ends the line of unanswerable with ', failed: <n>' when the default search of one of its cases failed, after the top-1 score", () => {
        const lines = printed([D1, U1, U3], []);

        assert.ok(
            lines.includes("    unanswerable: 2 questions, searches that found nothing at the default configuration: 0, top-1 score (p50/p95): 0.1/0.4, failed: 1"),
            lines.join("\n")
        );
        assert.equal(sizeLine(lines), "Chunk size 300: 40 chunks; 3 questions, 1 answerable, evidence found for 1, not found for 0, failed: 1");
    });

    it("prints no ', failed' on any line of a sweep where nothing failed, typed or not", () => {
        for (const typed of [true, false]) {
            const size = summarizeSize(linesOf(SCENARIO, typed), CHUNK_COUNT, [], sweepOf(SCENARIO, typed));
            const lines = formatSummary({ sweepId: "20261127T100000Z-invented", retrievalMode: "vector", sizes: { 300: size }, warnings: [], aborted: null });

            assert.ok(!lines.some((line) => line.includes(", failed")), lines.join("\n"));
        }
    });
});

// The retrieval mode a sweep ran in is printed on the second line, right after the Sweep line, whatever the mode is.
describe("formatSummary: the retrieval mode", () => {
    const summaryIn = (retrievalMode: string): Summary => {
        const size = summarizeSize(linesOf(SCENARIO, false), CHUNK_COUNT, [], sweepOf(SCENARIO, false));

        return { sweepId: "20261127T100000Z-invented", retrievalMode, sizes: { 300: size }, warnings: [], aborted: null } as Summary;
    };

    it("prints 'Retrieval mode: <mode>' as the second line, right after the Sweep line, for vector and for an instructed mode", () => {
        for (const mode of ["vector", "vector_query_instruction_document", "vector_query_instruction_web_search"]) {
            const lines = formatSummary(summaryIn(mode));

            assert.equal(lines[0], "Sweep 20261127T100000Z-invented");
            assert.equal(lines[1], `Retrieval mode: ${mode}`);
            assert.ok(lines[2].startsWith("Chunk size 300:"), `the size follows: ${lines[2]}`);
            assert.equal(lines.filter((line) => line.startsWith("Retrieval mode:")).length, 1, "printed once");
        }
    });
});
