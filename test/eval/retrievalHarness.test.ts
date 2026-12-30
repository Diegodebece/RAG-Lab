import "../routes/relaxedLimits.js";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fakeTokenCount, modelList, startFakeOllama } from "../doubles/fakeOllama.js";
import { CASES, DOCUMENT_NAME, DOCUMENT_TEXT, INSTALLED_MODELS, SECOND_CASES, SECOND_DOCUMENT_NAME, SECOND_DOCUMENT_TEXT, TYPED_CASES, keywordEmbeddings, keywordVector, sentence, startRecordingServer, writeDataFolder } from "./harnessFixtures.js";
import type { InventedCase, RecordedRequest, RecordingServer } from "./harnessFixtures.js";

// The retrieval harness (layer 5): it runs the evaluation questions of a set through the API as an account of its own, builds one
// index for each chunk size, searches each question twice (a wide run and a reference run), and writes numbers to a folder in the data
// directory. Here it runs against the real app, in this process, on a free port, with the model server double giving each text a
// vector by its keywords, the indexing worker running and a data folder in os.tmpdir(). The harness itself is run through
// runRetrievalSweep(options), whose every input is an explicit option.
//
// The contract this file gives the implementation (src/eval/retrievalHarness.ts):
//   runRetrievalSweep({ apiUrl, email, password, dataDirectory, setName, sizes, questionIds?, repeat?, check?, repositoryRoot?, sleep?,
//                       buildTimeoutMs?, pollIntervalMs?, now?, output? }): Promise<{ exitCode, folder, message, unmatched }>
//     exitCode: 0 done, 1 refused before spending anything or aborted, 2 done with failed questions
//     folder:   the sweep folder it wrote to (null for a check and for a refusal); message: why it refused (null when it did not)
//     unmatched: the ids of the answerable cases whose evidence was not found in their document
//     output(line): where the printed lines go (the default is console.log); no line has a password, a token, a question, a passage or
//       a piece of a document
//     it never throws for a refusal: the outcome says it. check: true loads the set and matches the evidence offline, with no request
//       to the API
//   the files of the sweep folder: manifest.json, runs.jsonl (one JSON object a line) and summary.json. A line of runs.jsonl has, among
//     other fields, questionId, answerable, chunkSize, runId, kind ("wide" or "reference"), matches ([{ chunkIndex, score }], best first),
//     rank (of the first match on the evidence, from 1, or null), warmup (true for the first search of the sweep and no other)
//     summary.json has sizes[<chunkSize>] with chunkCount, unmatched (ids), and hitAtK and fullAtK, each an object with the keys "1", "3",
//     "5", "10", "20" and "30" whose values are fractions of the answerable questions whose evidence was found (0 to 1)
//     No line of any file has a question, a passage or any text of a document.
//   Question types (the optional field questionType of a case: direct, paraphrase, two-passage, cross-reference, unanswerable):
//     every line of runs.jsonl has questionType: the type of its case, or null for a set without types
//     summary.json: each sizes[<chunkSize>] keeps its keys and gains byType last: null for a set without types, else one group for each
//       type that has a case in the sweep, in that fixed order, with the metrics of its own lines (hitAtK, fullAtK, ... as in the entry)
//     manifest.json: set = { name, sha256, cases, questionTypes }, questionTypes the count of the cases of the sweep (after
//       questionIds) for each type, in the fixed order, or null for a set without types
//     printed: for a set with types, after the overall lines of each size, "  by question type:" and a line for each type present
//       ("    <type>: <n> questions, hit@k <1: 0.50  3: ...>"; for unanswerable "    unanswerable: <n> questions, searches that
//       found nothing at the default configuration: <n>, top-1 score (p50/p95): <p50/p95>"); nothing for a set without types
//     --check prints, after its "Check:" line, "Question type <type>: N cases, A answerable, evidence not found for U" for each type
//       present, in the fixed order, or "Question types: none in this set"
//     a set with a questionType that is not one of the five, or with a type on some cases and not on others (checked over the whole
//       set, whatever questionIds says), is refused before any request, exit code 1, naming the cases and never the value
//   Retrieval mode (the option retrievalMode, default "vector"; the flag --retrieval-mode=<value> of src/eval/retrieval.ts):
//     one of the three modes the API's caps allow, checked in prepare, so a check refuses an unknown one too, before any request (exit 1,
//       folder null, a message that names the allowed modes)
//     the preflight reads GET /v1/configuration, data.settings[], finds retrievalMode and needs the mode in its "allowed" list, else it stops
//       before any upload, build or search, naming the mode
//     every search (wide and reference, also in vector mode) sends it in its overrides, and the configuration the API reports for each
//       search must have the mode asked for, else the sweep stops at that search (exit 1, manifest.aborted says the API ran another mode)
//     the folder is <time>-<set> for vector and <time>-<set>-<mode> for another mode; manifest.json has retrievalMode right after
//       repeat, summary.json right after sweepId, and the printed summary has the line "Retrieval mode: <mode>" right after "Sweep <id>"
// Never reads RAG_LAB_DATA_DIR or any other private folder: the data folder is made here, with invented texts.

process.env.SECRET_KEY = "test-secret-only-for-these-tests-0123456789";
process.env.MAX_QUESTIONS_PER_DAY = "1000";
process.env.MAX_INDEX_BUILDS_PER_DAY = "100";
process.env.MAX_INDEX_BUILDS_PER_DAY_TOTAL = "1000";

const fake = await startFakeOllama();
process.env.OLLAMA_BASE_URL = fake.url;

const { app } = await import("../../src/app.js");
const { closeTestPools, ownerPool, resetTestDatabase } = await import("../db/testDatabase.js");
const { createTestUser, makePasswordHash } = await import("../routes/testUsers.js");
const { countRows, readIndex, readRuns, seedDocumentWithIndex, sha256Of, waitFor } = await import("../documentsFixtures.js");
const { chunkText } = await import("../../src/v1/utils/chunkText.util.js");
const queue = await import("../../src/v1/services/indexingQueue.service.js");
const { runRetrievalSweep } = await import("../../src/eval/retrievalHarness.js");

const EMAIL = "harness@example.com";
const PASSWORD = "invented-harness-password-Qx92";
const SET = "invented";
const SIZES = [300, 500];

let work = "";
let server: RecordingServer;
let passwordHash = "";

before(async () => {
    await resetTestDatabase();
    passwordHash = await makePasswordHash(PASSWORD);
    server = await startRecordingServer(app);
    work = await mkdtemp(path.join(tmpdir(), "rag-lab-harness-"));
    queue.startIndexingWorkerService();
});

after(async () => {
    await queue.stopIndexingWorkerService();
    await server.close();
    await fake.close();
    await rm(work, { recursive: true, force: true });
    await closeTestPools();
});

const resetWorld = async (): Promise<void> => {
    await ownerPool.query("TRUNCATE users CASCADE");
    await createTestUser({ email: EMAIL, passwordHash });
    server.requests.splice(0);
    server.tokens.clear();
    server.tamperWithUploads = false;
    server.reportOnlyVectorMode = false;
    server.tamperWithSearchMode = false;
    server.tamperWithReferenceSearchMode = false;
    server.refuseUploads = null;
    server.refuseLaterDocumentLists = null;
    server.reportMaxActivePerUser = null;
    server.onRequest = null;
    fake.requests.splice(0);
    fake.respond("/api/embed", keywordEmbeddings);
    fake.respond("/api/tags", modelList(INSTALLED_MODELS));
};

const newDataFolder = async (cases: InventedCase[] = CASES, documents?: Record<string, string>): Promise<string> => {
    const folder = await mkdtemp(path.join(work, "data-"));
    await writeDataFolder(folder, SET, cases, documents);
    return folder;
};

const START = Date.UTC(2026, 10, 27, 10, 0, 0);

const sweepOptions = (dataDirectory: string, lines: string[], changes: Record<string, unknown> = {}) => ({
    apiUrl: server.url,
    email: EMAIL,
    password: PASSWORD,
    dataDirectory,
    setName: SET,
    sizes: SIZES,
    buildTimeoutMs: 60_000,
    pollIntervalMs: 40,
    now: () => new Date(START),
    output: (line: string) => { lines.push(line); },
    ...changes
});

interface RunLine {
    questionId: string;
    answerable: boolean;
    chunkSize: number;
    runId: string | null;
    kind: "wide" | "reference";
    status: string;
    error: string | null;
    questionType: string | null;
    matches: { chunkIndex: number; score: number }[];
    rank: number | null;
    tokens: number | null;
    warmup: boolean;
}

const readLines = async (folder: string): Promise<RunLine[]> =>
    (await readFile(path.join(folder, "runs.jsonl"), "utf8")).split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line) as RunLine);

const readJson = async (file: string): Promise<Record<string, unknown>> => JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;

// ---- what the sweep should find, worked out here on its own: the server's chunker, the text of the passages, and the database's own order ----

interface Expectation {
    chunkCount: number;
    // the chunks each passage of the case touches
    passageChunks: number[][];
    // the chunks of the index in the order of their similarity to the question (the database's own: cosine distance, ties by position)
    order: number[];
    rank: number | null;
}

const expectationFor = async (item: InventedCase, size: number): Promise<Expectation> => {
    const chunks = chunkText(DOCUMENT_TEXT, size);
    const starts: number[] = [];
    let position = 0;

    for (const chunk of chunks) {
        starts.push(position);
        position += chunk.length + 1;
    }

    const collapsed = chunks.join(" ");
    const passageChunks = item.passages.map((quote) => {
        const start = collapsed.indexOf(quote);
        assert.notEqual(start, -1, "the invented passage is in the invented document");
        return chunks.flatMap((chunk, index) => (starts[index] < start + quote.length && start < starts[index] + chunk.length ? [index] : []));
    });

    const { rows } = await ownerPool.query<{ chunk_index: number }>(
        `SELECT c.chunk_index FROM chunks c JOIN document_indexes di ON di.id = c.index_id
         WHERE di.chunk_size = $1 AND di.embedding_model = 'qwen3-embedding:0.6b'
         ORDER BY c.embedding <=> $2::vector, c.chunk_index`,
        [size, JSON.stringify([...keywordVector(item.question), ...new Array<number>(1024 - 5).fill(0)])]
    );
    const order = rows.map((row) => row.chunk_index);
    const evidence = new Set(passageChunks.flat());
    const first = order.findIndex((index) => evidence.has(index));

    return { chunkCount: chunks.length, passageChunks, order, rank: first === -1 ? null : first + 1 };
};

const KS = [1, 3, 5, 10, 20, 30];

describe("--check", () => {
    beforeEach(resetWorld);

    it("lists the answerable cases whose evidence is not in their document, without any request to the API", { timeout: 30_000 }, async () => {
        const broken: InventedCase = { ...CASES[0], id: "q-broken", passages: [sentence("alpha", 3).toUpperCase()] };
        const lines: string[] = [];
        const dataDirectory = await newDataFolder([CASES[0], CASES[1], broken, CASES[2]]);

        const outcome = await runRetrievalSweep(sweepOptions(dataDirectory, lines, { check: true }));

        assert.deepEqual(outcome.unmatched, ["q-broken"], "a different case does not match: the evidence of q-broken is not found");
        assert.equal(outcome.folder, null, "a check writes no sweep");
        assert.deepEqual(server.requests, [], "no request reached the API, not even a login");
        assert.deepEqual(fake.requests, [], "nor the model server");
        assert.ok(lines.some((line) => line.includes("q-broken")), "the printed lines name the case");
        assert.equal(await countRows("documents"), 0);
    });

    it("lists nothing when every passage is found, in every size it checks, the second passage of a case included", { timeout: 30_000 }, async () => {
        const lines: string[] = [];

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines, { check: true }));

        assert.deepEqual(outcome.unmatched, []);
        assert.equal(outcome.exitCode, 0);
        assert.deepEqual(server.requests, []);
    });

    it("names a case whose second passage is not found, and not the cases whose passages are all found", { timeout: 30_000 }, async () => {
        const lines: string[] = [];
        const half: InventedCase = { ...CASES[1], id: "q-half", passages: [sentence("bravo", 1), "A sentence that is not in the invented document."] };

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder([CASES[0], half]), lines, { check: true }));

        assert.deepEqual(outcome.unmatched, ["q-half"]);
    });

    it("prints, after the Check line, a line for each question type present, in the fixed order, and sends no request", { timeout: 30_000 }, async () => {
        const lines: string[] = [];

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(TYPED_CASES), lines, { check: true }));

        const expected = [
            "Question type direct: 1 cases, 1 answerable, evidence not found for 0",
            "Question type two-passage: 1 cases, 1 answerable, evidence not found for 0",
            "Question type unanswerable: 1 cases, 0 answerable, evidence not found for 0"
        ];
        const first = lines.indexOf(expected[0]);
        const check = lines.findIndex((line) => line.startsWith("Check:"));

        assert.equal(outcome.exitCode, 0);
        assert.ok(check >= 0 && first > check, `after the Check line: ${lines.join("\n")}`);
        assert.deepEqual(lines.slice(first, first + 3), expected, "one line for each type present, in the fixed order, one after the other");
        assert.ok(!lines.some((line) => line.includes("Question types: none")), "a set with types does not say it has none");
        assert.deepEqual(server.requests, [], "no request reached the API");
        assert.deepEqual(fake.requests, [], "nor the model server");
    });

    it("counts, for each type, the answerable cases whose evidence is not found in their document", { timeout: 30_000 }, async () => {
        const broken: InventedCase = { ...TYPED_CASES[0], id: "q-broken", passages: [sentence("alpha", 3).toUpperCase()] };
        const lines: string[] = [];

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder([TYPED_CASES[0], broken, TYPED_CASES[2]]), lines, { check: true }));

        assert.deepEqual(outcome.unmatched, ["q-broken"]);
        assert.ok(lines.includes("Question type direct: 2 cases, 2 answerable, evidence not found for 1"), lines.join("\n"));
        assert.ok(lines.includes("Question type unanswerable: 1 cases, 0 answerable, evidence not found for 0"), lines.join("\n"));
        assert.ok(!lines.some((line) => line.startsWith("Question type two-passage")), "a type that has no case is not printed");
    });

    it("says a set without types has none", { timeout: 30_000 }, async () => {
        const lines: string[] = [];

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines, { check: true }));

        assert.equal(outcome.exitCode, 0);
        assert.ok(lines.includes("Question types: none in this set"), lines.join("\n"));
        assert.ok(!lines.some((line) => line.startsWith("Question type ")), "no line for a type");
        assert.deepEqual(server.requests, []);
    });

    it("refuses a set with a type that is not one of the five before any request, naming the case and never the value", { timeout: 30_000 }, async () => {
        const wrong: InventedCase = { ...TYPED_CASES[1], questionType: "INVENTED-TYPE-ZZ" };
        const lines: string[] = [];

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder([TYPED_CASES[0], wrong, TYPED_CASES[2]]), lines, { check: true }));

        assert.equal(outcome.exitCode, 1);
        assert.ok(outcome.message?.includes("q-bravo"), String(outcome.message));
        assert.ok(!outcome.message?.includes("INVENTED-TYPE-ZZ"), "the value is not repeated");
        assert.ok(!outcome.message?.includes("q-alpha"), "the sound cases are not named");
        assert.ok(!lines.some((line) => line.includes("INVENTED-TYPE-ZZ")), "nor printed");
        assert.deepEqual(server.requests, [], "no request reached the API");
        assert.deepEqual(fake.requests, [], "nor the model server");
    });
});

describe("what the harness refuses before it spends anything", () => {
    beforeEach(resetWorld);

    it("refuses a data folder inside the repository, before any request, and writes nothing in it", { timeout: 30_000 }, async () => {
        const inside = await mkdtemp(path.join(import.meta.dirname, "..", ".harness-data-"));

        try {
            await writeDataFolder(inside, SET, CASES);
            const lines: string[] = [];

            const outcome = await runRetrievalSweep(sweepOptions(inside, lines));

            assert.equal(outcome.exitCode, 1);
            assert.equal(outcome.folder, null);
            assert.equal(typeof outcome.message, "string");
            assert.deepEqual(server.requests, [], "no request, not even a login");
            assert.ok(!(await readdir(inside)).includes("results"), "nothing was written in the repository");
        } finally {
            await rm(inside, { recursive: true, force: true });
        }
    });

    it("refuses a data folder that does not exist, and a set name that would leave the data folder, before any request", { timeout: 30_000 }, async () => {
        const lines: string[] = [];

        const missing = await runRetrievalSweep(sweepOptions(path.join(work, "no-such-folder"), lines));
        const escaping = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines, { setName: "../invented" }));

        assert.equal(missing.exitCode, 1);
        assert.equal(escaping.exitCode, 1);
        assert.deepEqual(server.requests, []);
    });

    it("stops, naming the cases, when a document of the set has no file, before any request", { timeout: 30_000 }, async () => {
        const ghost: InventedCase = { ...CASES[0], id: "q-ghost", indexPath: "data/eval-1000/ghost.json" };
        const lines: string[] = [];

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder([CASES[0], ghost, CASES[2]]), lines));

        assert.equal(outcome.exitCode, 1);
        assert.ok(outcome.message?.includes("q-ghost"), String(outcome.message));
        assert.ok(!outcome.message?.includes("q-alpha"), "the cases whose document is there are not named");
        assert.deepEqual(server.requests, [], "no request, not even a login");
    });

    for (const [label, changes] of [["a sweep", {}], ["a check", { check: true }]] as const) {
        it(`stops ${label} on a document with 31 combining marks in a row, naming the document and the reason and none of its text, before any request`, { timeout: 60_000 }, async () => {
            const lines: string[] = [];
            const text = `${DOCUMENT_TEXT}\n\nAn invented ending a${String.fromCodePoint(0x301).repeat(31)} here.`;
            const dataDirectory = await newDataFolder(CASES, { [DOCUMENT_NAME]: text });

            const outcome = await runRetrievalSweep(sweepOptions(dataDirectory, lines, changes));

            assert.equal(outcome.exitCode, 1, JSON.stringify(outcome));
            assert.equal(outcome.folder, null);
            assert.equal(outcome.message, `The document ${DOCUMENT_NAME} cannot be used: The text has more than 30 combining marks in a row`);
            for (const piece of [sentence("alpha", 0), sentence("alpha", 3), "An invented ending"]) {
                assert.ok(!lines.join("\n").includes(piece), `a printed line holds "${piece}"`);
            }
            assert.deepEqual(server.requests, [], "no request, not even a login");
            assert.deepEqual(fake.requests, [], "nor to the model server");
        });
    }

    it("refuses a chunk size that is not one of the allowed sizes, naming it, and uploads nothing", { timeout: 30_000 }, async () => {
        const lines: string[] = [];

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines, { sizes: [300, 400] }));

        assert.equal(outcome.exitCode, 1);
        assert.ok(outcome.message?.includes("400"), String(outcome.message));
        assert.equal(server.requests.filter((request) => request.method === "POST" && request.url === "/v1/documents").length, 0);
        assert.equal(await countRows("documents"), 0);
    });

    it("stops when the content hash the server gives for the uploaded document is not the one it worked out, and searches nothing", { timeout: 60_000 }, async () => {
        const lines: string[] = [];
        server.tamperWithUploads = true;

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines));

        assert.equal(outcome.exitCode, 1);
        assert.match(String(outcome.message), /content ?hash/i);
        assert.equal(server.requests.filter((request) => request.url.endsWith("/search")).length, 0, "the offsets of the evidence would have been wrong, so nothing was searched");
        assert.equal(await countRows("runs"), 0);
    });

    it("refuses a set with a type that is not one of the five, in a sweep as in a check, before any request, naming the case and never the value", { timeout: 30_000 }, async () => {
        const wrong: InventedCase = { ...TYPED_CASES[1], questionType: "INVENTED-TYPE-ZZ" };
        const lines: string[] = [];

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder([TYPED_CASES[0], wrong, TYPED_CASES[2]]), lines));

        assert.equal(outcome.exitCode, 1);
        assert.equal(outcome.folder, null);
        assert.ok(outcome.message?.includes("q-bravo"), String(outcome.message));
        assert.ok(!outcome.message?.includes("INVENTED-TYPE-ZZ"), "the value is not repeated");
        assert.deepEqual(server.requests, [], "no request, not even a login");
    });

    it("refuses a set where only some cases have a type, naming the ones without, even when the questions asked for are all typed", { timeout: 30_000 }, async () => {
        const lines: string[] = [];
        const mixed = [TYPED_CASES[0], CASES[1], TYPED_CASES[2]];

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(mixed), lines, { questionIds: ["q-alpha", "q-none"] }));

        assert.equal(outcome.exitCode, 1);
        assert.equal(outcome.folder, null);
        assert.ok(outcome.message?.includes("questionType is given to 2 of 3 cases; these have none: q-bravo"), String(outcome.message));
        assert.deepEqual(server.requests, [], "no request, not even a login");
    });
});

describe("a sweep at chunk sizes 300 and 500", () => {
    let dataDirectory = "";
    let outcome: Awaited<ReturnType<typeof runRetrievalSweep>>;
    const lines: string[] = [];
    let runLines: RunLine[] = [];
    let summary: Record<string, unknown> = {};
    let manifestText = "";

    before(async () => {
        await resetWorld();
        dataDirectory = await newDataFolder();
        outcome = await runRetrievalSweep(sweepOptions(dataDirectory, lines));
        assert.ok(outcome.folder, `the sweep did not write a folder: ${JSON.stringify(outcome)}`);
        runLines = await readLines(outcome.folder);
        summary = await readJson(path.join(outcome.folder, "summary.json"));
        manifestText = await readFile(path.join(outcome.folder, "manifest.json"), "utf8");
    });

    it("ends with exit code 0, in a folder results/retrieval/<UTC time>-<set> of the data folder, with the three files", { timeout: 120_000 }, async () => {
        assert.equal(outcome.exitCode, 0, JSON.stringify(outcome));
        assert.equal(outcome.message, null);
        assert.equal(path.resolve(String(outcome.folder)), path.join(dataDirectory, "results", "retrieval", "20261127T100000Z-invented"));
        assert.deepEqual((await readdir(String(outcome.folder))).sort(), ["manifest.json", "runs.jsonl", "summary.json"]);
        assert.deepEqual(outcome.unmatched, []);
    });

    it("uploads the document once, and builds the two indexes, one after the other, before the first search", { timeout: 120_000 }, async () => {
        assert.equal(server.requests.filter((request) => request.method === "POST" && request.url === "/v1/documents").length, 1, "one upload");

        const { rows: indexes } = await ownerPool.query<{ chunk_size: number; status: string; started_at: Date; finished_at: Date }>(
            "SELECT chunk_size, status, started_at, finished_at FROM document_indexes ORDER BY started_at"
        );

        for (const size of SIZES) {
            assert.equal(indexes.find((index) => index.chunk_size === size)?.status, "ready", `the index of size ${size} is ready`);
        }

        for (let position = 1; position < indexes.length; position++) {
            assert.ok(indexes[position - 1].finished_at.getTime() <= indexes[position].started_at.getTime(), "one build ends before the next starts");
        }

        const firstSearch = server.requests.findIndex((request) => request.url.endsWith("/search"));
        let lastIndexRequest = -1;

        for (const [position, request] of server.requests.entries()) {
            if (request.url.includes("/indexes")) {
                lastIndexRequest = position;
            }
        }

        assert.ok(firstSearch > lastIndexRequest, "every build finished before the first search, so no batch got in the way of a timing");
        assert.equal(await countRows("documents"), 1);
    });

    it("runs a wide and a reference search for each question at each size, one line each in runs.jsonl, and flags only the first search as a warm-up", { timeout: 120_000 }, async () => {
        assert.equal(runLines.length, CASES.length * SIZES.length * 2);

        for (const item of CASES) {
            for (const size of SIZES) {
                const kinds = runLines.filter((line) => line.questionId === item.id && line.chunkSize === size).map((line) => line.kind).sort();

                assert.deepEqual(kinds, ["reference", "wide"], `${item.id} at ${size}`);
            }
        }

        assert.equal(runLines.filter((line) => line.warmup).length, 1, "the first search of the sweep, and no other");
        assert.equal(runLines.filter((line) => line.answerable).length, 2 * SIZES.length * 2);
    });

    it("stores the runs in the API: every runId of runs.jsonl is a row of runs, and every row of runs is on a line", { timeout: 120_000 }, async () => {
        const rows = await readRuns();

        assert.deepEqual(runLines.map((line) => line.runId).sort(), rows.map((row) => row.id).sort());
        assert.equal(rows.filter((row) => row.kind === "retrieval").length, rows.length);
    });

    it("searches wide (topK 30 and minScore 0) and with the default profile for the reference, as two configurations", { timeout: 120_000 }, async () => {
        const rows = await readRuns();
        const byId = new Map(rows.map((row) => [row.id, row]));

        for (const line of runLines) {
            assert.ok(line.runId, "every line of a finished sweep carries the id of its run");

            const settings = (byId.get(line.runId)?.configuration.settings ?? {}) as Record<string, unknown>;

            assert.equal(settings.chunkSize, line.chunkSize, "the size of the line is the size the run used");
            assert.equal(settings.retrievalMode, "vector", "a sweep that is not given a mode runs in vector mode, and says so in every search");

            if (line.kind === "wide") {
                assert.equal(settings.topK, 30);
                assert.equal(settings.minScore, 0);
            } else {
                assert.equal(settings.topK, 3, "the default profile");
                assert.equal(settings.minScore, 0.3);
            }
        }

        assert.equal(new Set(rows.map((row) => row.configurationHash)).size, SIZES.length * 2, "a configuration for each kind and size");
    });

    it("gives in a wide run the matches in the order of the database's own ranking, and the rank of the first match on the evidence", { timeout: 120_000 }, async () => {
        for (const item of CASES.filter((candidate) => candidate.answerable)) {
            for (const size of SIZES) {
                const expected = await expectationFor(item, size);
                const wide = runLines.find((line) => line.questionId === item.id && line.chunkSize === size && line.kind === "wide");

                assert.ok(wide, `${item.id} at ${size}`);
                assert.deepEqual(wide.matches.map((match) => match.chunkIndex), expected.order, `${item.id} at ${size}: the order of the matches`);
                assert.equal(wide.rank, expected.rank, `${item.id} at ${size}: the rank`);
            }
        }
    });

    it("computes hit@k and full@k in summary.json as the fractions the test works out for itself, for each size", { timeout: 120_000 }, async () => {
        const sizes = summary.sizes as Record<string, { chunkCount: number; unmatched: string[]; hitAtK: Record<string, number>; fullAtK: Record<string, number> }>;

        for (const size of SIZES) {
            const answerable = CASES.filter((candidate) => candidate.answerable);
            const expectations = await Promise.all(answerable.map((item) => expectationFor(item, size)));
            const entry = sizes[String(size)];

            assert.ok(entry, `a summary for size ${size}`);
            assert.equal(entry.chunkCount, expectations[0].chunkCount);
            assert.deepEqual(entry.unmatched, []);

            for (const k of KS) {
                const hits = expectations.filter((expected) => expected.rank !== null && expected.rank <= k).length;
                const fulls = expectations.filter((expected) => expected.passageChunks.every((chunks) => chunks.every((index) => expected.order.slice(0, k).includes(index)))).length;

                assert.equal(entry.hitAtK[String(k)], hits / answerable.length, `hit@${k} at ${size}`);
                assert.equal(entry.fullAtK[String(k)], fulls / answerable.length, `full@${k} at ${size}`);
            }
        }
    });

    it("finds no difference between the reference runs and what is derived from the wide runs, and prints no warning of one", { timeout: 120_000 }, async () => {
        assert.ok(!lines.some((line) => /mismatch|differs? from/i.test(line)), lines.join("\n"));
    });

    it("writes no question, passage or text of the document, and no password or token, in any file or in any printed line", { timeout: 120_000 }, async () => {
        const everything = [
            ...(await Promise.all(["manifest.json", "runs.jsonl", "summary.json"].map((name) => readFile(path.join(String(outcome.folder), name), "utf8")))),
            ...lines
        ].join("\n");
        const secrets = [
            PASSWORD,
            ...server.tokens,
            ...CASES.map((item) => item.question),
            ...CASES.flatMap((item) => item.passages),
            sentence("alpha", 0),
            sentence("delta", 8),
            DOCUMENT_TEXT.slice(0, 60),
            "copper lantern",
            "Who painted the moon"
        ];

        assert.ok(server.tokens.size >= 1, "the test saw the harness's token");

        for (const secret of secrets) {
            assert.ok(!everything.includes(secret), `a file or a line holds "${secret.slice(0, 40)}"`);
        }
    });

    it("records in manifest.json what the sweep ran on: the set's hash, the document, the indexes and the models' digests, with no credentials", { timeout: 120_000 }, async () => {
        const setBytes = await readFile(path.join(dataDirectory, "eval", "sets", `${SET}.json`));
        const { rows: documents } = await ownerPool.query<{ id: string; content_hash: string }>("SELECT id, content_hash FROM documents");
        const { rows: indexes } = await ownerPool.query<{ id: string }>("SELECT id FROM document_indexes WHERE chunk_size = ANY($1::int[])", [SIZES]);

        assert.doesNotThrow(() => JSON.parse(manifestText), "it is JSON");
        assert.ok(manifestText.includes(createHash("sha256").update(setBytes).digest("hex")), "the SHA-256 of the set file");
        assert.ok(manifestText.includes(documents[0].content_hash), "the content hash of the document");
        assert.equal(documents[0].content_hash, sha256Of(DOCUMENT_TEXT));
        assert.ok(manifestText.includes(documents[0].id), "the id of the document");

        for (const index of indexes) {
            assert.ok(manifestText.includes(index.id), `the index ${index.id}`);
        }

        for (const model of INSTALLED_MODELS) {
            assert.ok(manifestText.includes(model.digest), `the digest of ${model.name}`);
        }

        assert.ok(manifestText.includes(server.url), "the API address");
        assert.ok(!manifestText.includes(PASSWORD), "no credentials");
    });

    it("for a set without types: questionType null on every line, byType null at every size, set.questionTypes null, and no per-type block printed", { timeout: 120_000 }, async () => {
        assert.ok(runLines.length > 0);

        for (const line of runLines) {
            assert.ok(Object.hasOwn(line, "questionType"), `${line.questionId} has the field`);
            assert.equal(line.questionType, null, line.questionId);
        }

        const sizes = summary.sizes as Record<string, Record<string, unknown>>;

        for (const size of SIZES) {
            assert.ok(Object.hasOwn(sizes[String(size)], "byType"), `size ${size} has the field`);
            assert.equal(sizes[String(size)].byType, null, `size ${size}`);
            assert.equal(Object.keys(sizes[String(size)]).at(-1), "byType", "last");
        }

        const set = (JSON.parse(manifestText) as { set: Record<string, unknown> }).set;

        assert.deepEqual(Object.keys(set), ["name", "sha256", "cases", "questionTypes"]);
        assert.equal(set.questionTypes, null);
        assert.equal(set.cases, CASES.length);
        assert.ok(!lines.some((line) => line.includes("by question type")), lines.join("\n"));
    });

    it("reuses the document of the first sweep in a second one: no upload, no 409, and a folder of its own", { timeout: 120_000 }, async () => {
        const before = server.requests.length;
        const secondLines: string[] = [];

        const second = await runRetrievalSweep(sweepOptions(dataDirectory, secondLines, { now: () => new Date(START + 60_000) }));

        assert.equal(second.exitCode, 0, JSON.stringify(second));
        assert.notEqual(second.folder, outcome.folder);
        assert.equal(server.requests.slice(before).filter((request) => request.method === "POST" && request.url === "/v1/documents").length, 0, "the document is there already, found by its content hash");
        assert.equal(await countRows("documents"), 1);
        assert.equal((await readLines(String(second.folder))).length, CASES.length * SIZES.length * 2);
        assert.ok(!secondLines.some((line) => line.includes(PASSWORD)));
    });

    it("never overwrites a sweep: a second sweep that would write the same folder is refused, and the first one is untouched", { timeout: 120_000 }, async () => {
        const before = await readFile(path.join(String(outcome.folder), "runs.jsonl"), "utf8");

        const again = await runRetrievalSweep(sweepOptions(dataDirectory, [], { now: () => new Date(START) }));

        assert.equal(again.exitCode, 1);
        assert.equal(await readFile(path.join(String(outcome.folder), "runs.jsonl"), "utf8"), before);
    });
});

describe("a sweep of some of the questions", () => {
    beforeEach(resetWorld);

    it("runs only the questions asked for by id, and repeats each run as many times as asked", { timeout: 120_000 }, async () => {
        const lines: string[] = [];
        const dataDirectory = await newDataFolder();

        const outcome = await runRetrievalSweep(sweepOptions(dataDirectory, lines, { sizes: [500], questionIds: ["q-alpha"], repeat: 2 }));

        assert.equal(outcome.exitCode, 0, JSON.stringify(outcome));
        const runLines = await readLines(String(outcome.folder));
        assert.deepEqual([...new Set(runLines.map((line) => line.questionId))], ["q-alpha"]);
        assert.equal(runLines.length, 1 * 1 * 2 * 2, "one question, one size, a wide and a reference run, twice");
        assert.equal(await countRows("runs"), 4);
    });

    it("counts the types of the questions asked for only, and leaves out of byType a type that has none of them", { timeout: 120_000 }, async () => {
        const lines: string[] = [];
        const dataDirectory = await newDataFolder(TYPED_CASES);

        const outcome = await runRetrievalSweep(sweepOptions(dataDirectory, lines, { sizes: [300], questionIds: ["q-alpha", "q-none"] }));

        assert.equal(outcome.exitCode, 0, JSON.stringify(outcome));
        const manifest = await readJson(path.join(String(outcome.folder), "manifest.json"));
        const summary = await readJson(path.join(String(outcome.folder), "summary.json"));
        const entry = (summary.sizes as Record<string, { byType: Record<string, unknown> }>)["300"];

        assert.deepEqual(manifest.set, { name: SET, sha256: createHash("sha256").update(await readFile(path.join(dataDirectory, "eval", "sets", `${SET}.json`))).digest("hex"), cases: 2, questionTypes: { direct: 1, unanswerable: 1 } });
        assert.deepEqual(Object.keys(entry.byType), ["direct", "unanswerable"]);
        assert.ok(!lines.some((line) => line.startsWith("    two-passage:")), "no line for a type that is not in the sweep");
    });
});

// The question-time instruction: the same document and the same indexes, searched with the question embedded as an instructed query. The
// text is written here as a literal, with a real line feed, and never read from the app.
const DOCUMENT_MODE = "vector_query_instruction_document";
const DOCUMENT_PREFIX = "Instruct: Given a question about a document, retrieve the passages of the document that answer the question\nQuery:";
const ALLOWED_MODES = ["vector", "vector_query_instruction_document", "vector_query_instruction_web_search"];

const questionOf = (id: string): string => String(CASES.find((item) => item.id === id)?.question);

const embedInputs = (): string[][] =>
    fake.requests.filter((entry) => entry.path === "/api/embed").map((entry) => (entry.body as { input: string[] }).input);

describe("a sweep in an instructed retrieval mode, a minute after one in vector mode, at chunk size 500", () => {
    let dataDirectory = "";
    const vectorLines: string[] = [];
    const documentLines: string[] = [];
    let vectorOutcome: Awaited<ReturnType<typeof runRetrievalSweep>>;
    let documentOutcome: Awaited<ReturnType<typeof runRetrievalSweep>>;
    let vectorRuns: RunLine[] = [];
    let documentRuns: RunLine[] = [];
    let vectorManifest: Record<string, unknown> = {};
    let documentManifest: Record<string, unknown> = {};
    let vectorSummary: Record<string, unknown> = {};
    let documentSummary: Record<string, unknown> = {};
    let documentText = "";
    // what the document sweep alone did: the requests it made to the API and to the model server, and the rows it added
    let documentServerRequests: { method: string; url: string }[] = [];
    let documentEmbedInputs: string[][] = [];
    const rowsBeforeDocument: Record<string, number> = {};
    const rowsAfterDocument: Record<string, number> = {};

    const countAll = async (): Promise<Record<string, number>> => ({
        documents: await countRows("documents"),
        indexes: await countRows("document_indexes"),
        chunks: await countRows("chunks"),
        builds: await countRows("index_build_usage")
    });

    before(async () => {
        await resetWorld();
        dataDirectory = await newDataFolder();

        vectorOutcome = await runRetrievalSweep(sweepOptions(dataDirectory, vectorLines, { sizes: [500] }));
        assert.ok(vectorOutcome.folder, `the vector sweep did not write a folder: ${JSON.stringify(vectorOutcome)}`);

        Object.assign(rowsBeforeDocument, await countAll());
        const serverMark = server.requests.length;
        const fakeMark = fake.requests.length;

        documentOutcome = await runRetrievalSweep(sweepOptions(dataDirectory, documentLines, { sizes: [500], retrievalMode: DOCUMENT_MODE, now: () => new Date(START + 60_000) }));
        assert.ok(documentOutcome.folder, `the document-mode sweep did not write a folder: ${JSON.stringify(documentOutcome)}`);

        Object.assign(rowsAfterDocument, await countAll());
        documentServerRequests = server.requests.slice(serverMark);
        documentEmbedInputs = fake.requests.slice(fakeMark).filter((entry) => entry.path === "/api/embed").map((entry) => (entry.body as { input: string[] }).input);

        vectorRuns = await readLines(vectorOutcome.folder);
        documentRuns = await readLines(documentOutcome.folder);
        vectorManifest = await readJson(path.join(vectorOutcome.folder, "manifest.json"));
        documentManifest = await readJson(path.join(documentOutcome.folder, "manifest.json"));
        vectorSummary = await readJson(path.join(vectorOutcome.folder, "summary.json"));
        documentSummary = await readJson(path.join(documentOutcome.folder, "summary.json"));
        documentText = [
            ...(await Promise.all(["manifest.json", "runs.jsonl", "summary.json"].map((name) => readFile(path.join(String(documentOutcome.folder), name), "utf8")))),
            ...documentLines
        ].join("\n");
    }, { timeout: 180_000 });

    it("ends both sweeps with exit code 0, the second in a folder that names the mode: <time>-<set>-<mode>", { timeout: 120_000 }, () => {
        assert.equal(vectorOutcome.exitCode, 0, JSON.stringify(vectorOutcome));
        assert.equal(documentOutcome.exitCode, 0, JSON.stringify(documentOutcome));
        assert.equal(documentOutcome.message, null);
        assert.equal(path.resolve(String(vectorOutcome.folder)), path.join(dataDirectory, "results", "retrieval", "20261127T100000Z-invented"), "vector mode keeps the name it had");
        assert.equal(path.resolve(String(documentOutcome.folder)), path.join(dataDirectory, "results", "retrieval", "20261127T100100Z-invented-vector_query_instruction_document"));
    });

    it("uploads nothing, builds nothing and embeds no chunk again: the document and its index are the ones the vector sweep used", { timeout: 120_000 }, () => {
        assert.equal(documentServerRequests.filter((request) => request.method === "POST" && request.url === "/v1/documents").length, 0, "no upload");
        assert.deepEqual(rowsAfterDocument, rowsBeforeDocument, "no document, index, chunk or build was added");
        assert.deepEqual(rowsAfterDocument, { documents: 1, indexes: 1, chunks: rowsBeforeDocument.chunks, builds: rowsBeforeDocument.builds });

        for (const input of documentEmbedInputs.flat()) {
            assert.ok(!input.includes("copper lantern") && !DOCUMENT_TEXT.includes(input), "a piece of the document went to the model server");
        }
    });

    it("stores every run of each sweep with the mode it ran in: wide and reference, vector for the first sweep and the instructed mode for the second", { timeout: 120_000 }, async () => {
        const rows = await readRuns();
        const byId = new Map(rows.map((row) => [row.id, row]));

        assert.equal(rows.length, vectorRuns.length + documentRuns.length);
        assert.deepEqual(new Set(documentRuns.map((line) => line.kind)), new Set(["wide", "reference"]));

        for (const [lines, mode] of [[vectorRuns, "vector"], [documentRuns, DOCUMENT_MODE]] as const) {
            assert.ok(lines.length > 0);

            for (const line of lines) {
                assert.ok(line.runId, `${line.questionId} (${line.kind}) carries the id of its run`);

                const settings = (byId.get(line.runId)?.configuration.settings ?? {}) as Record<string, unknown>;

                assert.equal(settings.retrievalMode, mode, `${line.questionId} (${line.kind})`);
            }
        }
    });

    it("sends the instructed question to the model server for every search of the second sweep, and nothing else: the prefix, then the case's question", { timeout: 120_000 }, () => {
        assert.equal(documentEmbedInputs.length, CASES.length * 2, "one embedding for each wide and reference search");

        for (const input of documentEmbedInputs) {
            assert.equal(input.length, 1, "one text a request");
            assert.ok(input[0].startsWith(DOCUMENT_PREFIX), "starts with the instruction");
        }

        const expected = CASES.flatMap((item) => [`${DOCUMENT_PREFIX}${item.question}`, `${DOCUMENT_PREFIX}${item.question}`]).sort();

        assert.deepEqual(documentEmbedInputs.map((input) => input[0]).sort(), expected, "each ends with its question, exactly once per search");
    });

    it("records the mode in manifest.json (right after repeat) and in summary.json (right after sweepId), vector for the first sweep", { timeout: 120_000 }, () => {
        assert.equal(vectorManifest.retrievalMode, "vector");
        assert.equal(documentManifest.retrievalMode, DOCUMENT_MODE);
        assert.equal(vectorSummary.retrievalMode, "vector");
        assert.equal(documentSummary.retrievalMode, DOCUMENT_MODE);

        for (const manifest of [vectorManifest, documentManifest]) {
            const keys = Object.keys(manifest);

            assert.equal(keys[keys.indexOf("repeat") + 1], "retrievalMode", keys.join(", "));
        }

        for (const summary of [vectorSummary, documentSummary]) {
            assert.deepEqual(Object.keys(summary).slice(0, 2), ["sweepId", "retrievalMode"]);
        }
    });

    it("prints 'Retrieval mode: <mode>' right after the Sweep line, in both sweeps", { timeout: 120_000 }, () => {
        for (const [lines, mode] of [[vectorLines, "vector"], [documentLines, DOCUMENT_MODE]] as const) {
            const sweep = lines.findIndex((line) => line.startsWith("Sweep "));

            assert.notEqual(sweep, -1, lines.join("\n"));
            assert.equal(lines[sweep + 1], `Retrieval mode: ${mode}`);
            assert.equal(lines.filter((line) => line.startsWith("Retrieval mode:")).length, 1);
        }
    });

    it("finds no difference in the hashes: no warning of one, and the wide configuration of the second sweep has a hash of its own", { timeout: 120_000 }, () => {
        assert.deepEqual(documentSummary.warnings, []);
        assert.ok(!documentLines.some((line) => /mismatch|differs? from|hash of the wide/i.test(line)), documentLines.join("\n"));

        const wideHash = (manifest: Record<string, unknown>): unknown => ((manifest.configurationHashes as Record<string, { wide: unknown }>)["500"]).wide;

        assert.match(String(wideHash(vectorManifest)), /^[0-9a-f]{64}$/);
        assert.match(String(wideHash(documentManifest)), /^[0-9a-f]{64}$/);
        assert.notEqual(wideHash(documentManifest), wideHash(vectorManifest), "the mode is part of the configuration, so its hash changes");
    });

    it("reports on each line the tokens of the instructed text in the second sweep and of the raw question in the first", { timeout: 120_000 }, () => {
        assert.ok(documentRuns.length > 0 && vectorRuns.length > 0);

        for (const line of documentRuns) {
            assert.equal(line.tokens, fakeTokenCount(`${DOCUMENT_PREFIX}${questionOf(line.questionId)}`), `${line.questionId} (${line.kind})`);
        }

        for (const line of vectorRuns) {
            assert.equal(line.tokens, fakeTokenCount(questionOf(line.questionId)), `${line.questionId} (${line.kind})`);
        }
    });

    it("writes no question, passage or text of the document, and no password or token, in any file or printed line of the instructed sweep", { timeout: 120_000 }, () => {
        const secrets = [
            PASSWORD,
            ...server.tokens,
            ...CASES.map((item) => item.question),
            ...CASES.flatMap((item) => item.passages),
            sentence("alpha", 0),
            sentence("delta", 8),
            DOCUMENT_TEXT.slice(0, 60),
            "copper lantern",
            "Who painted the moon"
        ];

        assert.ok(server.tokens.size >= 1, "the test saw the harness's token");

        for (const secret of secrets) {
            assert.ok(!documentText.includes(secret), `a file or a line holds "${secret.slice(0, 40)}"`);
        }
    });
});

describe("a retrieval mode the harness refuses before any request", () => {
    beforeEach(resetWorld);

    for (const mode of ["hybrid", "Vector", "vector_query_instruction", ""]) {
        for (const check of [false, true]) {
            it(`refuses the mode ${JSON.stringify(mode)}${check ? " in a check" : ""}: exit 1, no folder, the allowed modes named, and no request to the API or the model server`, { timeout: 60_000 }, async () => {
                const lines: string[] = [];

                const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines, { sizes: [500], questionIds: ["q-alpha"], retrievalMode: mode, check }));

                assert.equal(outcome.exitCode, 1, JSON.stringify(outcome));
                assert.equal(outcome.folder, null);
                assert.equal(typeof outcome.message, "string");

                for (const allowed of ALLOWED_MODES) {
                    assert.ok(String(outcome.message).includes(allowed), `the message names ${allowed}: ${String(outcome.message)}`);
                }

                assert.deepEqual(server.requests, [], "no request, not even a login");
                assert.deepEqual(fake.requests, [], "nor to the model server");
                assert.equal(await countRows("documents"), 0);
            });
        }
    }

    it("prints the retrieval mode of a check on the line right after the Check line, vector included, and the other lines do not change with the mode, and sends no request", { timeout: 30_000 }, async () => {
        const dataDirectory = await newDataFolder(TYPED_CASES);
        const plain: string[] = [];

        const without = await runRetrievalSweep(sweepOptions(dataDirectory, plain, { check: true }));

        assert.equal(without.exitCode, 0);
        assert.match(plain[0], /^Check: /, "the first line is the Check line");
        assert.equal(plain[1], "Retrieval mode: vector", `the mode is the line right after the Check line: ${plain.join("\n")}`);
        assert.equal(plain.filter((line) => line.startsWith("Retrieval mode:")).length, 1, "the mode is printed once");

        const rest = plain.filter((_line, index) => index !== 1);

        for (const mode of ["vector", DOCUMENT_MODE, "vector_query_instruction_web_search"]) {
            const lines: string[] = [];

            const outcome = await runRetrievalSweep(sweepOptions(dataDirectory, lines, { check: true, retrievalMode: mode }));

            assert.equal(outcome.exitCode, 0, `${mode}: ${JSON.stringify(outcome)}`);
            assert.equal(outcome.folder, null);
            assert.equal(lines[1], `Retrieval mode: ${mode}`, `${mode}: ${lines.join("\n")}`);
            assert.deepEqual(lines.filter((_line, index) => index !== 1), rest, `${mode}: every other line is the same as without the option`);
        }

        assert.deepEqual(server.requests, [], "no request reached the API");
        assert.deepEqual(fake.requests, [], "nor the model server");
    });
});

describe("a retrieval mode the API does not offer, or does not run", () => {
    beforeEach(resetWorld);

    it("stops before any upload, build or search, naming the mode, when the API lists only vector among the modes it allows", { timeout: 60_000 }, async () => {
        const lines: string[] = [];
        server.reportOnlyVectorMode = true;

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines, { sizes: [500], retrievalMode: DOCUMENT_MODE }));

        assert.equal(outcome.exitCode, 1, JSON.stringify(outcome));
        assert.equal(outcome.folder, null, "nothing was spent, so no folder was made");
        assert.ok(String(outcome.message).includes(DOCUMENT_MODE), String(outcome.message));
        assert.equal(server.requests.filter((request) => request.method === "POST" && request.url === "/v1/documents").length, 0, "no upload");
        assert.equal(server.requests.filter((request) => request.url.includes("/indexes")).length, 0, "no build");
        assert.equal(server.requests.filter((request) => request.url.endsWith("/search")).length, 0, "no search");
        assert.equal(await countRows("documents"), 0);
        assert.equal(await countRows("runs"), 0);
        assert.deepEqual(embedInputs(), [], "nothing was embedded");
    });

    it("still runs a vector sweep against an API that lists only vector", { timeout: 120_000 }, async () => {
        const lines: string[] = [];
        server.reportOnlyVectorMode = true;

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines, { sizes: [500], questionIds: ["q-alpha"] }));

        assert.equal(outcome.exitCode, 0, JSON.stringify(outcome));
        assert.equal(await countRows("runs"), 2);
    });

    it("stops at the first search, with exit 1, when the API reports another retrieval mode than the one asked for, keeps the run that showed it as the one failed line of runs.jsonl, and says so in manifest.json", { timeout: 120_000 }, async () => {
        const lines: string[] = [];
        server.tamperWithSearchMode = true;
        const rowsBefore = await countRows("runs");

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines, { sizes: [500], questionIds: ["q-alpha"], retrievalMode: DOCUMENT_MODE }));

        assert.equal(outcome.exitCode, 1, JSON.stringify(outcome));
        assert.ok(outcome.folder, "what was measured is kept, with the reason it stopped");
        assert.match(String(outcome.message), /another retrieval mode/i);
        assert.equal(server.requests.filter((request) => request.url.endsWith("/search")).length, 1, "the sweep stopped at the first search: the reference search was not sent");

        const manifest = await readJson(path.join(String(outcome.folder), "manifest.json"));
        const summary = await readJson(path.join(String(outcome.folder), "summary.json"));

        assert.match(String(manifest.aborted), /another retrieval mode/i);
        assert.equal(manifest.aborted, outcome.message);
        assert.equal(summary.aborted, manifest.aborted);
        assert.equal(manifest.retrievalMode, DOCUMENT_MODE, "the mode that was asked for");
        assert.ok(lines.some((line) => line.startsWith("Stopped before the end:")), lines.join("\n"));

        // the API stored and counted the run that showed the mismatch, so it must be in runs.jsonl
        const runLines = await readLines(String(outcome.folder));
        const rows = await readRuns();

        assert.equal(await countRows("runs"), rowsBefore + 1, "the API stored the one run it answered");
        assert.equal(rows.length, 1);
        assert.equal(runLines.length, 1, "the run is in runs.jsonl");
        assert.equal(runLines[0].runId, rows[0].id, "the line carries the id the API gave to the run");
        assert.equal(runLines[0].kind, "wide");
        assert.match(String(runLines[0].error), /another retrieval mode/i);
    });

    it("keeps the finished wide line and adds the reference line with its run id and error when only the reference search reports another mode", { timeout: 120_000 }, async () => {
        const lines: string[] = [];
        server.tamperWithReferenceSearchMode = true;

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines, { sizes: [500], questionIds: ["q-alpha"], retrievalMode: DOCUMENT_MODE }));

        assert.equal(outcome.exitCode, 1, JSON.stringify(outcome));
        assert.ok(outcome.folder);
        assert.match(String(outcome.message), /another retrieval mode/i);
        assert.equal(server.requests.filter((request) => request.url.endsWith("/search")).length, 2, "the wide and the reference search were sent");

        const runLines = await readLines(String(outcome.folder));
        const rows = await readRuns();

        assert.equal(rows.length, 2, "the API stored both runs");
        assert.deepEqual(runLines.map((line) => line.kind), ["wide", "reference"], "both lines, the wide one first");
        assert.deepEqual(runLines.map((line) => line.runId).sort(), rows.map((row) => row.id).sort(), "each line carries the id of a stored run");
        assert.equal(runLines[0].error, null, "the wide search was fine");
        assert.notEqual(runLines[0].status, "failed");
        assert.match(String(runLines[1].error), /another retrieval mode/i);

        const manifest = await readJson(path.join(String(outcome.folder), "manifest.json"));

        assert.match(String(manifest.aborted), /another retrieval mode/i);
        assert.equal(manifest.aborted, outcome.message);
    });
});

describe("a sweep of a set with question types, at chunk size 300", () => {
    let dataDirectory = "";
    let outcome: Awaited<ReturnType<typeof runRetrievalSweep>>;
    const lines: string[] = [];
    let runLines: RunLine[] = [];
    let summary: Record<string, unknown> = {};
    let manifest: Record<string, unknown> = {};
    let allText = "";

    before(async () => {
        await resetWorld();
        dataDirectory = await newDataFolder(TYPED_CASES);
        outcome = await runRetrievalSweep(sweepOptions(dataDirectory, lines, { sizes: [300] }));
        assert.ok(outcome.folder, `the sweep did not write a folder: ${JSON.stringify(outcome)}`);
        runLines = await readLines(outcome.folder);
        summary = await readJson(path.join(outcome.folder, "summary.json"));
        manifest = await readJson(path.join(outcome.folder, "manifest.json"));
        allText = (await Promise.all(["manifest.json", "runs.jsonl", "summary.json"].map((name) => readFile(path.join(String(outcome.folder), name), "utf8")))).join("\n");
    }, { timeout: 120_000 });

    const sizeEntry = (): Record<string, unknown> => (summary.sizes as Record<string, Record<string, unknown>>)["300"];
    const groups = (): Record<string, Record<string, unknown>> => sizeEntry().byType as Record<string, Record<string, unknown>>;
    const nulls = Object.fromEntries(KS.map((k) => [String(k), null]));

    // the fraction of the one answerable case of a type that the sweep should find at each k, worked out here on its own
    const expectedFractions = async (item: InventedCase) => {
        const expected = await expectationFor(item, 300);

        return {
            hit: Object.fromEntries(KS.map((k) => [String(k), expected.rank !== null && expected.rank <= k ? 1 : 0])),
            full: Object.fromEntries(KS.map((k) => [String(k), expected.passageChunks.every((chunks) => chunks.every((index) => expected.order.slice(0, k).includes(index))) ? 1 : 0])),
            rank: expected.rank
        };
    };

    it("ends with exit code 0", { timeout: 120_000 }, () => {
        assert.equal(outcome.exitCode, 0, JSON.stringify(outcome));
    });

    it("records on every line of runs.jsonl the type of its case", { timeout: 120_000 }, () => {
        const typeOf = new Map(TYPED_CASES.map((item) => [item.id, item.questionType]));

        assert.equal(runLines.length, TYPED_CASES.length * 2);

        for (const line of runLines) {
            assert.equal(line.questionType, typeOf.get(line.questionId), `${line.questionId} (${line.kind})`);
        }
    });

    it("gives summary.json one group for each type, in the fixed order, after the keys of the size, with hit@k and full@k as the test works out for itself", { timeout: 120_000 }, async () => {
        assert.equal(Object.keys(sizeEntry()).at(-1), "byType", "byType is the last key of the size");
        assert.deepEqual(Object.keys(groups()), ["direct", "two-passage", "unanswerable"]);

        for (const [type, item] of [["direct", TYPED_CASES[0]], ["two-passage", TYPED_CASES[1]]] as const) {
            const expected = await expectedFractions(item);
            const entry = groups()[type];

            assert.deepEqual([entry.questions, entry.answerable, entry.evidenceFound, entry.unmatched, entry.failed], [1, 1, 1, [], []], type);
            assert.deepEqual(entry.hitAtK, expected.hit, `${type}: hit@k`);
            assert.deepEqual(entry.fullAtK, expected.full, `${type}: full@k`);
            assert.deepEqual(entry.rank, { mean: expected.rank, median: expected.rank, notInTop30: expected.rank === null ? 1 : 0 }, `${type}: rank`);
            assert.ok(!Object.hasOwn(entry, "latency") && !Object.hasOwn(entry, "tokens") && !Object.hasOwn(entry, "chunkCount"), `${type}: no latency, tokens or chunk count in a group`);
        }
    });

    it("gives the unanswerable group null recall and rank, its default-configuration searches that found nothing and its one top-1 score", { timeout: 120_000 }, () => {
        const entry = groups().unanswerable;
        const wide = runLines.find((line) => line.questionId === "q-none" && line.kind === "wide");
        const reference = runLines.find((line) => line.questionId === "q-none" && line.kind === "reference");

        assert.ok(wide && reference);
        assert.ok(wide.matches.length > 0, "the wide run of the unanswerable question has matches, so there is a top-1 score");

        const top = Math.max(...wide.matches.map((match) => match.score));

        assert.deepEqual([entry.questions, entry.answerable, entry.evidenceFound, entry.unmatched, entry.failed], [1, 0, 0, [], []]);
        assert.deepEqual(entry.hitAtK, nulls);
        assert.deepEqual(entry.fullAtK, nulls);
        assert.deepEqual(entry.contextAtK, { 1: nulls, 2: nulls });
        assert.deepEqual(entry.rank, { mean: null, median: null, notInTop30: 0 });
        assert.deepEqual(entry.reference, { contextRecall: null, noMatch: reference.status === "no_match" ? 1 : 0 });
        assert.deepEqual(entry.topScore, { answerable: null, unanswerable: { n: 1, p50: top, p95: top } });
    });

    it("records in manifest.json the number of cases of each type, in the fixed order, in set.questionTypes", { timeout: 120_000 }, () => {
        const set = manifest.set as Record<string, unknown>;

        assert.deepEqual(Object.keys(set), ["name", "sha256", "cases", "questionTypes"]);
        assert.equal(set.cases, 3);
        assert.deepEqual(set.questionTypes, { direct: 1, "two-passage": 1, unanswerable: 1 });
        assert.deepEqual(Object.keys(set.questionTypes as object), ["direct", "two-passage", "unanswerable"]);
    });

    it("prints, after the overall lines, the header and one line for each type present, in the fixed order", { timeout: 120_000 }, async () => {
        const rendering = (values: Record<string, number>): string => KS.map((k) => `${k}: ${values[String(k)].toFixed(2)}`).join("  ");
        const direct = await expectedFractions(TYPED_CASES[0]);
        const twoPassage = await expectedFractions(TYPED_CASES[1]);
        const wide = runLines.find((line) => line.questionId === "q-none" && line.kind === "wide");
        const noMatch = runLines.filter((line) => line.questionId === "q-none" && line.kind === "reference" && line.status === "no_match").length;
        const top = Math.max(...(wide?.matches ?? []).map((match) => match.score)).toFixed(1);

        const header = lines.indexOf("  by question type:");

        assert.notEqual(header, -1, lines.join("\n"));
        assert.ok(lines.findIndex((line) => line.startsWith("  top-1 score")) < header, "after the overall lines");
        assert.deepEqual(lines.slice(header + 1, header + 4), [
            `    direct: 1 questions, hit@k ${rendering(direct.hit)}`,
            `    two-passage: 1 questions, hit@k ${rendering(twoPassage.hit)}`,
            `    unanswerable: 1 questions, searches that found nothing at the default configuration: ${noMatch}, top-1 score (p50/p95): ${top}/${top}`
        ]);
        assert.ok(!lines.some((line) => line.startsWith("    paraphrase:") || line.startsWith("    cross-reference:")), "no line for a type that is not in the set");
    });

    it("writes no question, passage or text of the document, and no password or token, in any file or printed line of the typed sweep", { timeout: 120_000 }, () => {
        const secrets = [
            PASSWORD,
            ...server.tokens,
            ...TYPED_CASES.map((item) => item.question),
            ...TYPED_CASES.flatMap((item) => item.passages),
            sentence("alpha", 0),
            sentence("delta", 8),
            DOCUMENT_TEXT.slice(0, 60),
            "copper lantern",
            "Who painted the moon"
        ];
        const everything = [allText, ...lines].join("\n");

        assert.ok(server.tokens.size >= 1, "the test saw the harness's token");

        for (const secret of secrets) {
            assert.ok(!everything.includes(secret), `a file or a line holds "${secret.slice(0, 40)}"`);
        }
    });
});

// ---- Uploads while the account's builds are limited (MAX_ACTIVE_INDEX_BUILDS_PER_USER is 1 in the tests) ----
//
// Each upload queues an index, and the account may have only one build queued or in progress, so a second upload while the first
// document's index is still being built is a 409. The contract this section gives the implementation:
//   before each upload of a document that is not found by its content hash, the harness reads GET /v1/documents, counts the indexes of
//     the account that are queued or indexing, and waits (options.sleep(options.pollIntervalMs), then reads again) until the count is
//     below the cap the preflight read (data.indexes.maxActivePerUser of GET /v1/configuration); the deadline for each upload is
//     options.buildTimeoutMs, taken when the wait for that upload starts
//   at the deadline the sweep stops (exit 1, manifest.aborted is the message) with a message that holds the count, the name of the cap
//     (MAX_ACTIVE_INDEX_BUILDS_PER_USER), the words "build timeout" and the file name of the document; a GET /v1/documents that is not a
//     200 stops the sweep too, before the upload
//   it prints one line the first time an upload has to wait, naming the document (by its name) and the cap; nothing for an upload that
//     did not wait
//   the count is worded "<n> builds of the account are in progress", and "1 build of the account is in progress" for one, in the line
//     printed when an upload waits and in the message at the deadline
//   an upload that the API answers with a 503 (the shared queue is full, or the database is down) is sent again by the API client, three
//     times, after 2, 5 and 10 seconds (its own sleep, which is options.sleep), and the sweep stops with the server's message when the
//     fourth answer is a 503 too (decision D6); any other answer but 202 stops the sweep at once with the server's message: the body
//     is sent once, no sleep, no new try
//   the cap the preflight read (data.indexes.maxActivePerUser) must be a whole number of at least 1: another value (0, 1.5) stops the
//     sweep in the preflight, naming the cap, before anything is uploaded and without any wait
// Only Ollama is faked: the app, the queue and the worker are the real ones.

const CAP = "MAX_ACTIVE_INDEX_BUILDS_PER_USER";
const TWO_DOCUMENTS = { [DOCUMENT_NAME]: DOCUMENT_TEXT, [SECOND_DOCUMENT_NAME]: SECOND_DOCUMENT_TEXT };
const BOTH_CASES = [...CASES, ...SECOND_CASES];

const isUpload = (request: RecordedRequest): boolean => request.method === "POST" && request.url === "/v1/documents";
const isDocumentList = (request: RecordedRequest): boolean => request.method === "GET" && /^\/v1\/documents(\?.*)?$/.test(request.url);
const uploads = (): RecordedRequest[] => server.requests.filter(isUpload);

// a sleep that really waits: the harness's deadline is read from performance.now(), so a sleep that returned at once would burn the
// whole build timeout in a few polls. onCall runs with the number of the call, before the wait.
const spySleep = (onCall: (count: number) => void = () => {}): { calls: number[]; sleep: (milliseconds: number) => Promise<void> } => {
    const calls: number[] = [];

    return {
        calls,
        sleep: async (milliseconds: number): Promise<void> => {
            calls.push(milliseconds);
            onCall(calls.length);
            await delay(milliseconds);
        }
    };
};

// The model server holds every request to embed until release() is called: the build of an index cannot end before the test lets it.
// The test releases it from an event (the requests the harness makes), never from a timer, and always in a finally.
const holdEmbeddings = (): { release: () => void } => {
    let release: () => void = () => {};
    const open = new Promise<void>((resolve) => {
        release = resolve;
    });

    fake.respond("/api/embed", (req, res, body) => {
        void (async () => {
            await open;
            keywordEmbeddings(req, res, body);
        })();
    });

    return { release };
};

const harnessUserId = async (): Promise<string> =>
    (await ownerPool.query<{ id: string }>("SELECT id FROM users WHERE email = $1", [EMAIL])).rows[0].id;

// What a test that stopped the worker does at its end: its documents are deleted first, so no build runs into the next TRUNCATE, and
// then the worker runs again for the tests that follow, once it has looked at the (empty) queue.
const deleteDocumentsAndRestartWorker = async (): Promise<void> => {
    await ownerPool.query("DELETE FROM documents");
    queue.startIndexingWorkerService();
    // the worker's first look at the queue ends here, not inside the next test's TRUNCATE (a look that overlaps it can deadlock with it)
    await queue.processQueuedIndexesService();
};

const everythingWritten = async (folder: string, lines: string[]): Promise<string> =>
    [...(await Promise.all(["manifest.json", "runs.jsonl", "summary.json"].map((name) => readFile(path.join(folder, name), "utf8")))), ...lines].join("\n");

const PRIVATE_TEXT = [
    ...BOTH_CASES.map((item) => item.question),
    ...BOTH_CASES.flatMap((item) => item.passages),
    DOCUMENT_TEXT.slice(0, 60),
    SECOND_DOCUMENT_TEXT.slice(0, 60),
    "copper lantern",
    "striped flag"
];

describe("a sweep that uploads documents while the account may have one build at a time", () => {
    beforeEach(resetWorld);

    it("waits for the index of the first document before it uploads the second, so no upload is refused, and the sweep ends with both documents indexed and searched", { timeout: 120_000 }, async () => {
        const lines: string[] = [];
        const { calls, sleep } = spySleep();
        const hold = holdEmbeddings();
        // the first build is held until the harness has made two more requests after the upload that started it: it had to look twice
        let uploadSeen = false;
        let requestsAfterUpload = 0;

        server.onRequest = (request) => {
            if (uploadSeen) {
                requestsAfterUpload += 1;

                if (requestsAfterUpload >= 2) {
                    hold.release();
                }
            }

            if (isUpload(request)) {
                uploadSeen = true;
            }
        };

        let outcome: Awaited<ReturnType<typeof runRetrievalSweep>>;

        try {
            outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(BOTH_CASES, TWO_DOCUMENTS), lines, { sizes: [500], buildTimeoutMs: 30_000, sleep }));
        } finally {
            hold.release();
            server.onRequest = null;
            // a sweep that stopped early leaves the held build to finish: it ends here, not inside the next test's TRUNCATE
            await waitFor("the builds of this test to end", async () => (await countRows("document_indexes", "status IN ('queued', 'indexing')")) === 0);
        }

        assert.equal(outcome.exitCode, 0, JSON.stringify(outcome));
        assert.equal(outcome.message, null);
        assert.deepEqual(outcome.unmatched, [], "the evidence of the case on the second document is found in it");
        assert.deepEqual(uploads().map((request) => request.status), [202, 202], "two uploads, both accepted");
        assert.deepEqual(server.requests.filter((request) => request.status === 409), [], "no request of the sweep was refused with a 409");

        const { rows } = await ownerPool.query<{ filename: string; created_at: Date; status: string; finished_at: Date | null }>(
            `SELECT d.filename, d.created_at, di.status, di.finished_at
             FROM documents d JOIN document_indexes di ON di.document_id = d.id
             ORDER BY d.created_at, di.created_at`
        );

        assert.equal(rows.length, 2, "one document with one index each");
        assert.deepEqual(rows.map((row) => row.status), ["ready", "ready"]);
        assert.ok(rows[0].finished_at !== null, "the first index finished");
        assert.ok(rows[1].created_at.getTime() >= (rows[0].finished_at as Date).getTime(), "the second document was uploaded after the first document's index finished");

        const runLines = await readLines(String(outcome.folder));
        const manifest = await readJson(path.join(String(outcome.folder), "manifest.json"));
        const documents = manifest.documents as { name: string; reused: boolean }[];
        const indexes = manifest.indexes as { status: string }[];

        assert.deepEqual([...new Set(runLines.map((line) => line.questionId))].sort(), BOTH_CASES.map((item) => item.id).sort(), "the cases of both documents were searched");
        assert.equal(runLines.length, BOTH_CASES.length * 1 * 2);
        assert.deepEqual(documents.map((document) => document.name).sort(), [DOCUMENT_NAME, SECOND_DOCUMENT_NAME].sort());
        assert.deepEqual(documents.map((document) => document.reused), [false, false], "both were uploaded by this sweep");
        assert.deepEqual(indexes.map((index) => index.status), ["ready", "ready"]);
        assert.ok(calls.length >= 1, "the harness waited");
        assert.ok(calls.every((milliseconds) => milliseconds === 40), `every wait is the poll interval: ${calls.join(", ")}`);

        // one line, the first time an upload has to wait: it names the document that waited (the second one) and the cap, and the
        // document that did not wait is not named by it
        const second = rows[1].filename.replace(/\.txt$/, "");
        const first = rows[0].filename.replace(/\.txt$/, "");
        const waiting = lines.filter((line) => line.includes(CAP));

        assert.equal(waiting.length, 1, lines.join("\n"));
        assert.ok(waiting[0].includes(second), waiting[0]);
        assert.ok(!waiting[0].includes(first), waiting[0]);
        assert.ok(waiting[0].includes("1 build of the account is in progress"), `the count of one is worded in the singular: ${waiting[0]}`);
        assert.ok(!waiting[0].includes("1 builds"), waiting[0]);

        const everything = await everythingWritten(String(outcome.folder), lines);

        for (const secret of [PASSWORD, ...server.tokens, ...PRIVATE_TEXT]) {
            assert.ok(!everything.includes(secret), `a file or a line holds "${secret.slice(0, 40)}"`);
        }
    });

    it("waits out a build that was in progress before the sweep, then uploads its one document", { timeout: 120_000 }, async () => {
        const lines: string[] = [];
        const worker = spySleep((count) => {
            // the harness is waiting: the worker runs again, and the earlier document's index is built
            if (count === 1) {
                queue.startIndexingWorkerService();
            }
        });

        await queue.stopIndexingWorkerService();

        try {
            const earlier = await seedDocumentWithIndex(await harnessUserId(), { filename: "earlier.txt", text: "An invented earlier note about a lamp." }, { status: "queued" });

            const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines, { sizes: [500], questionIds: ["q-alpha"], buildTimeoutMs: 30_000, sleep: worker.sleep }));

            assert.equal(outcome.exitCode, 0, JSON.stringify(outcome));
            assert.deepEqual(uploads().map((request) => request.status), [202], "one upload, accepted");
            assert.deepEqual(server.requests.filter((request) => request.status === 409), [], "nothing was refused with a 409");
            assert.ok(worker.calls.length >= 1, "the harness waited for the build that was in progress");

            const built = await readIndex(earlier.index.id);
            const { rows } = await ownerPool.query<{ created_at: Date }>("SELECT created_at FROM documents WHERE filename = $1", [`${DOCUMENT_NAME}.txt`]);

            assert.equal(built?.status, "ready", "the earlier build finished");
            assert.equal(rows.length, 1);
            assert.ok(built?.finishedAt !== null && rows[0].created_at.getTime() >= (built?.finishedAt as Date).getTime(), "the document was uploaded after the earlier build finished");
            assert.equal(lines.filter((line) => line.includes(CAP)).length, 1, lines.join("\n"));
            assert.ok(lines.filter((line) => line.includes(CAP))[0].includes(DOCUMENT_NAME));
            assert.ok(lines.filter((line) => line.includes(CAP))[0].includes("1 build of the account is in progress"), `the count of one is worded in the singular: ${lines.join("\n")}`);
        } finally {
            await deleteDocumentsAndRestartWorker();
        }
    });

    it("stops at the deadline when the build never finishes: the message names the cap, the build timeout and the document, only the first document was uploaded, and manifest.aborted says the same", { timeout: 60_000 }, async () => {
        const lines: string[] = [];
        const { sleep } = spySleep();

        // the worker does not run: the first document's index stays queued for ever
        await queue.stopIndexingWorkerService();

        try {
            const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(BOTH_CASES, TWO_DOCUMENTS), lines, { sizes: [500], buildTimeoutMs: 2000, sleep }));
            const message = String(outcome.message);

            assert.equal(outcome.exitCode, 1, JSON.stringify(outcome));
            assert.ok(message.includes(CAP), message);
            assert.match(message, /build timeout/i);
            assert.ok(message.includes("1 build of the account is in progress"), `the count of builds in progress, in the singular: ${message}`);
            assert.ok(!message.includes("1 builds"), message);

            // the one that was not uploaded is the one that waited, and its file name is in the message
            const stored = (await ownerPool.query<{ filename: string }>("SELECT filename FROM documents")).rows.map((row) => row.filename);
            const waited = [`${DOCUMENT_NAME}.txt`, `${SECOND_DOCUMENT_NAME}.txt`].filter((filename) => !stored.includes(filename));

            assert.equal(stored.length, 1, "one document was stored");
            assert.equal(waited.length, 1);
            assert.ok(message.includes(waited[0]), `the message names ${waited[0]}: ${message}`);
            assert.ok(!message.includes(stored[0]), "and not the document that was uploaded");

            assert.deepEqual(uploads().map((request) => request.status), [202], "only the first upload was sent");
            assert.deepEqual(server.requests.filter((request) => request.status === 409), [], "no 409: the second upload was never sent");

            const afterFirstUpload = server.requests.slice(server.requests.findIndex(isUpload) + 1);

            assert.ok(afterFirstUpload.filter(isDocumentList).length > 1, "the harness read the list of documents more than once while it waited");
            assert.equal(server.requests.filter((request) => request.url.includes("/indexes")).length, 0, "no index was asked for");
            assert.equal(server.requests.filter((request) => request.url.endsWith("/search")).length, 0, "nothing was searched");

            const manifest = await readJson(path.join(String(outcome.folder), "manifest.json"));

            assert.equal(manifest.aborted, outcome.message);

            for (const secret of PRIVATE_TEXT) {
                assert.ok(!(await everythingWritten(String(outcome.folder), lines)).includes(secret), `a file or a line holds "${secret.slice(0, 40)}"`);
            }
        } finally {
            await deleteDocumentsAndRestartWorker();
        }
    });

    it("stops before the upload, naming the answer, when the first list of documents of the wait is refused (no sleep yet)", { timeout: 60_000 }, async () => {
        const lines: string[] = [];
        const { calls, sleep } = spySleep();
        server.refuseLaterDocumentLists = { status: 500, message: "The invented list failed" };

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines, { sizes: [500], questionIds: ["q-alpha"], sleep }));

        assert.equal(outcome.exitCode, 1, JSON.stringify(outcome));
        assert.ok(String(outcome.message).includes("500"), String(outcome.message));
        assert.equal(uploads().length, 0, "nothing was uploaded without knowing whether there was room");
        assert.equal(await countRows("documents"), 0);
        assert.equal(server.requests.filter((request) => request.url.includes("/indexes")).length, 0);
        assert.equal(server.requests.filter((request) => request.url.endsWith("/search")).length, 0);
        assert.deepEqual(calls, [], "a refused list is not waited out");
    });

    it("stops before the upload, naming the answer, when the list of documents is refused after the harness has already slept once while it waits for a build to end", { timeout: 60_000 }, async () => {
        const lines: string[] = [];
        const { calls, sleep } = spySleep();

        // the worker does not run: the earlier document's index stays queued, so the harness has to wait; the preflight's list and the
        // first list of the wait are answered, and every list after those two is refused
        await queue.stopIndexingWorkerService();
        server.refuseLaterDocumentLists = { status: 500, message: "The invented list failed", after: 2 };

        try {
            await seedDocumentWithIndex(await harnessUserId(), { filename: "earlier.txt", text: "An invented earlier note about a lamp." }, { status: "queued" });

            const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines, { sizes: [500], questionIds: ["q-alpha"], buildTimeoutMs: 30_000, sleep }));

            assert.equal(outcome.exitCode, 1, JSON.stringify(outcome));
            assert.ok(String(outcome.message).includes("500"), `the status of the refused list is in the message: ${String(outcome.message)}`);
            assert.ok(calls.length >= 1, "the harness slept at least once before the list was refused");
            assert.equal(server.requests.filter(isDocumentList).length, 3, "the preflight's list, the list of the wait that answered, and the one that was refused");
            assert.equal(uploads().length, 0, "nothing was uploaded without knowing whether there was room");
            assert.equal(await countRows("documents"), 1, "only the earlier document is stored");
            assert.equal(server.requests.filter((request) => request.url.includes("/indexes")).length, 0);
            assert.equal(server.requests.filter((request) => request.url.endsWith("/search")).length, 0);
        } finally {
            await deleteDocumentsAndRestartWorker();
        }
    });

    it("words the count of builds in progress in the plural when the account has two", { timeout: 60_000 }, async () => {
        const lines: string[] = [];
        const { sleep } = spySleep();

        await queue.stopIndexingWorkerService();

        try {
            const userId = await harnessUserId();

            await seedDocumentWithIndex(userId, { filename: "earlier-a.txt", text: "An invented earlier note about a lamp." }, { status: "queued" });
            await seedDocumentWithIndex(userId, { filename: "earlier-b.txt", text: "Another invented earlier note about a kettle." }, { status: "queued" });

            const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines, { sizes: [500], questionIds: ["q-alpha"], buildTimeoutMs: 2000, sleep }));
            const message = String(outcome.message);

            assert.equal(outcome.exitCode, 1, JSON.stringify(outcome));
            assert.ok(message.includes("2 builds of the account are in progress"), message);
            assert.ok(lines.some((line) => line.includes("2 builds of the account are in progress")), lines.join("\n"));
            assert.equal(uploads().length, 0);
        } finally {
            await deleteDocumentsAndRestartWorker();
        }
    });

    it("prints no line about waiting for an upload that did not have to wait", { timeout: 120_000 }, async () => {
        const lines: string[] = [];

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines, { sizes: [500], questionIds: ["q-alpha"] }));

        assert.equal(outcome.exitCode, 0, JSON.stringify(outcome));
        assert.deepEqual(uploads().map((request) => request.status), [202]);
        assert.ok(!lines.some((line) => line.includes(CAP)), lines.join("\n"));
    });
});

// The API's own refusals of an upload are final, but for a 503 (decision D6, the last test of this section): the harness sends the body
// once and stops with the server's message. The server here is the recording one, answering the upload itself. The account has room in
// every one of them (it has no build and no document), so the harness has nothing to wait for and does not sleep.
describe("an upload the API refuses", () => {
    beforeEach(resetWorld);

    const refusals = [
        { reason: "the account has the most documents it may keep", message: "You have reached the maximum number of documents" },
        { reason: "the account already has a document with this text", message: "You already have a document with this text" },
        { reason: "another client has a build in progress although the harness's account had room", message: "You have reached the maximum number of index builds in progress; try again when one finishes" }
    ];

    for (const { reason, message } of refusals) {
        it(`stops at once with the server's message, sending the body once, with no sleep, build or search, when ${reason} (409)`, { timeout: 60_000 }, async () => {
            const lines: string[] = [];
            const { calls, sleep } = spySleep();
            server.refuseUploads = { status: 409, message };

            const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines, { sizes: [500], questionIds: ["q-alpha"], sleep }));

            assert.equal(outcome.exitCode, 1, JSON.stringify(outcome));
            assert.ok(String(outcome.message).includes(message), `the server's message is in it: ${String(outcome.message)}`);
            assert.deepEqual(uploads().map((request) => request.status), [409], "the body was sent once");
            assert.deepEqual(calls, [], "no wait, no new try");
            assert.equal(server.requests.filter((request) => request.url.includes("/indexes")).length, 0, "no index was asked for");
            assert.equal(server.requests.filter((request) => request.url.endsWith("/search")).length, 0, "nothing was searched");
            assert.equal(await countRows("documents"), 0);
            assert.ok(!lines.some((line) => line.includes(CAP)), "an upload that did not wait prints no line about waiting");
        });
    }

    // Decision D6: a 503 is the API saying it is busy (the queue it shares is full, or the database is down), which may pass, so the
    // API client sends the same request again three times, after 2, 5 and 10 seconds, and the sweep stops when the fourth answer is a 503 too.
    it("sends the body of an upload four times when the API answers 503 each time, waiting 2, 5 and 10 seconds between them, then stops with the server's message", { timeout: 60_000 }, async () => {
        const lines: string[] = [];
        const calls: number[] = [];
        // the waits are recorded and not waited: this test is about how many times and after how long, not about the clock
        const sleep = async (milliseconds: number): Promise<void> => {
            calls.push(milliseconds);
        };
        const message = "The indexing queue is full";
        server.refuseUploads = { status: 503, message };

        const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines, { sizes: [500], questionIds: ["q-alpha"], sleep }));

        assert.equal(outcome.exitCode, 1, JSON.stringify(outcome));
        assert.ok(String(outcome.message).includes(message), `the server's message is in it: ${String(outcome.message)}`);
        assert.deepEqual(uploads().map((request) => request.status), [503, 503, 503, 503], "the first try and three more");
        assert.deepEqual(calls, [2000, 5000, 10_000], "the waits of the API client between the tries");
        assert.equal(server.requests.filter((request) => request.url.includes("/indexes")).length, 0, "no index was asked for");
        assert.equal(server.requests.filter((request) => request.url.endsWith("/search")).length, 0, "nothing was searched");
        assert.equal(await countRows("documents"), 0);
    });
});

// The cap the preflight reads from GET /v1/configuration is the number the harness waits for room against: one that is not a whole number
// of at least 1 can never be waited for (0) or means nothing (1.5), so the sweep stops in the preflight, naming the cap, before it uploads
// anything or waits for anything. buildTimeoutMs is short so that a harness that waits anyway ends quickly.
describe("a cap on builds in progress that the harness cannot work with", () => {
    beforeEach(resetWorld);

    for (const reported of [0, 1.5]) {
        it(`stops in the preflight, naming the cap, with no upload, no wait and no build timeout, when the API reports ${reported}`, { timeout: 120_000 }, async () => {
            const lines: string[] = [];
            const { calls, sleep } = spySleep();
            server.reportMaxActivePerUser = reported;

            const outcome = await runRetrievalSweep(sweepOptions(await newDataFolder(), lines, { sizes: [500], questionIds: ["q-alpha"], buildTimeoutMs: 300, sleep }));
            const message = String(outcome.message);

            assert.equal(outcome.exitCode, 1, JSON.stringify(outcome));
            assert.match(message, /maxActivePerUser|MAX_ACTIVE_INDEX_BUILDS_PER_USER/, `the message names the cap: ${message}`);
            assert.ok(!/build timeout/i.test(message), `the sweep did not wait until the build timeout: ${message}`);
            assert.equal(uploads().length, 0, "nothing was uploaded");
            assert.deepEqual(calls, [], "no wait");
            assert.equal(await countRows("documents"), 0);
            assert.equal(server.requests.filter((request) => request.url.includes("/indexes")).length, 0);
            assert.equal(server.requests.filter((request) => request.url.endsWith("/search")).length, 0);
        });
    }
});
