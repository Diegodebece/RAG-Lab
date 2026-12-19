import { createServer } from "node:http";
import type { IncomingMessage, RequestListener, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fakeTokenCount, padVector } from "../doubles/fakeOllama.js";
import type { FakeOllamaHandler } from "../doubles/fakeOllama.js";

// What the tests of the retrieval harness share: an invented document with four sections, an invented evaluation set over it, a model
// server double that gives each text a vector by the keywords it holds, and a recording HTTP server around the app. Nothing here is a
// real document or question: every text is made up for the tests, and lives in os.tmpdir() once written.

const KEYWORDS = ["alpha", "bravo", "charlie", "delta"] as const;
const NOUNS: Record<(typeof KEYWORDS)[number], string> = { alpha: "station", bravo: "lighthouse", charlie: "harbour", delta: "mill" };
const TAILS = [
    "keeps a copper lantern burning", "stores spare nets in a red shed", "paints its shutters every spring", "sounds a fog horn twice an hour",
    "grows mint in clay pots", "hangs a brass bell by the door", "sells salted fish on market days", "guards a ledger of old visitors",
    "smells of cinnamon and smoke"
];

// the n-th sentence of a section: 'The alpha station keeps a copper lantern burning.'
export const sentence = (keyword: (typeof KEYWORDS)[number], position: number): string =>
    `The ${keyword} ${NOUNS[keyword]} ${TAILS[(position + KEYWORDS.indexOf(keyword)) % TAILS.length]}.`;

const section = (keyword: (typeof KEYWORDS)[number]): string => TAILS.map((_, position) => sentence(keyword, position)).join(" ");

// four sections of about 500 characters, one blank line between them (the server's cleaning keeps line breaks, the chunker collapses them)
export const DOCUMENT_TEXT = KEYWORDS.map(section).join("\n\n");

export const DOCUMENT_NAME = "guide";

export interface InventedCase {
    id: string;
    indexPath: string;
    question: string;
    answerable: boolean;
    // the passages of the evidence: the quote, then the additional ones
    passages: string[];
    // written in the case of the file when it is not undefined; unknown, so a test can write a value the harness must refuse
    questionType?: unknown;
}

// 'q-alpha' has one passage, 'q-bravo' has two (one in the bravo section and one in the charlie section), 'q-none' has none
export const CASES: InventedCase[] = [
    { id: "q-alpha", indexPath: `data/eval-1000/${DOCUMENT_NAME}.json`, question: "What does the alpha station do for its visitors?", answerable: true, passages: [sentence("alpha", 3)] },
    { id: "q-bravo", indexPath: `data/eval-1000/${DOCUMENT_NAME}.json`, question: "What does the bravo lighthouse keep, and where does the charlie harbour keep it?", answerable: true, passages: [sentence("bravo", 1), sentence("charlie", 5)] },
    { id: "q-none", indexPath: `data/eval-1000/${DOCUMENT_NAME}.json`, question: "Who painted the moon last winter?", answerable: false, passages: [] }
];

// A second invented document, with other text than the first (so its content hash is another and the account may keep both), for the
// tests of a sweep that uploads two documents. It has the same four keyword sections, with other nouns and other tails.
const NOUNS_OF_SECOND: Record<(typeof KEYWORDS)[number], string> = { alpha: "pier", bravo: "ferry", charlie: "market", delta: "bakery" };
const TAILS_OF_SECOND = [
    "lowers a striped flag at dusk", "keeps a tin of biscuits for guests", "polishes its brass rails each morning", "rings a small gong at noon",
    "waters a row of geraniums", "lends umbrellas to strangers", "weighs fresh bread on a wooden scale", "pins old timetables to a cork board",
    "smells of tar and lemon"
];

// the n-th sentence of a section of the second document: 'The alpha pier lowers a striped flag at dusk.'
export const secondSentence = (keyword: (typeof KEYWORDS)[number], position: number): string =>
    `The ${keyword} ${NOUNS_OF_SECOND[keyword]} ${TAILS_OF_SECOND[(position + KEYWORDS.indexOf(keyword)) % TAILS_OF_SECOND.length]}.`;

export const SECOND_DOCUMENT_TEXT = KEYWORDS.map((keyword) => TAILS_OF_SECOND.map((_, position) => secondSentence(keyword, position)).join(" ")).join("\n\n");

export const SECOND_DOCUMENT_NAME = "tidelog";

// one answerable case on the second document, with one passage
export const SECOND_CASES: InventedCase[] = [
    { id: "q-tide", indexPath: `data/eval-1000/${SECOND_DOCUMENT_NAME}.json`, question: "What does the alpha pier do at night?", answerable: true, passages: [secondSentence("alpha", 2)] }
];

// the same cases with a type each: 'q-alpha' is direct, 'q-bravo' is two-passage (it has its two passages), 'q-none' is unanswerable
export const TYPED_CASES: InventedCase[] = [
    { ...CASES[0], questionType: "direct" },
    { ...CASES[1], questionType: "two-passage" },
    { ...CASES[2], questionType: "unanswerable" }
];

// the set as it is written in the file: the shape of the real ones, with the fields the harness does not use
export const setFileOf = (cases: InventedCase[]): object => ({
    version: 1,
    description: "An invented set for the tests.",
    cases: cases.map((item) => ({
        ...(item.answerable
            ? {
                id: item.id,
                indexPath: item.indexPath,
                question: item.question,
                expectedAnswer: "An invented answer.",
                mustInclude: [["invented"]],
                mustNotInclude: [],
                evidence: { quote: item.passages[0], section: "1", page: 1, ...(item.passages.length > 1 ? { additional: item.passages.slice(1).map((quote) => ({ quote, page: 2 })) } : {}) }
            }
            : { id: item.id, indexPath: item.indexPath, question: item.question, mustInclude: [], mustNotInclude: ["x"], unanswerable: true }),
        ...(item.questionType !== undefined ? { questionType: item.questionType } : {})
    }))
});

// writes <data>/eval/sets/<setName>.json and <data>/eval/documents/<name>.txt for each document
export const writeDataFolder = async (dataDirectory: string, setName: string, cases: InventedCase[], documents: Record<string, string> = { [DOCUMENT_NAME]: DOCUMENT_TEXT }): Promise<string> => {
    await mkdir(path.join(dataDirectory, "eval", "sets"), { recursive: true });
    await mkdir(path.join(dataDirectory, "eval", "documents"), { recursive: true });

    const setFile = path.join(dataDirectory, "eval", "sets", `${setName}.json`);
    await writeFile(setFile, JSON.stringify(setFileOf(cases), null, 2), "utf8");

    for (const [name, text] of Object.entries(documents)) {
        await writeFile(path.join(dataDirectory, "eval", "documents", `${name}.txt`), text, "utf8");
    }

    return setFile;
};

// the vector of a text: one axis for each keyword it holds, and a fifth axis for a text that holds none (so no vector is ever zero)
export const keywordVector = (text: string): number[] => {
    const lower = text.toLowerCase();
    const flags = KEYWORDS.map((keyword) => (lower.includes(keyword) ? 1 : 0));

    return [...flags, flags.some((flag) => flag === 1) ? 0 : 1];
};

export const keywordEmbeddings: FakeOllamaHandler = (_req, res, body) => {
    const input = typeof body === "object" && body !== null && "input" in body && Array.isArray(body.input) ? (body.input as string[]) : [];

    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
        embeddings: input.map((text) => padVector(keywordVector(text))),
        prompt_eval_count: input.reduce((sum, text) => sum + fakeTokenCount(text), 0)
    }));
};

export const INSTALLED_MODELS = [{ name: "qwen3-embedding:0.6b", digest: "digest-of-the-embedding-model" }, { name: "qwen3.5:4b", digest: "digest-of-the-small-model" }];

export interface RecordedRequest {
    method: string;
    url: string;
    // the status of the answer, set when the answer has been written; null until then (and for a request that was cut off)
    status: number | null;
}

export interface RecordingServer {
    url: string;
    // every request the server received, in order
    requests: RecordedRequest[];
    // the bearer tokens it was given
    tokens: Set<string>;
    // when set, the content hash in the answer to an upload is replaced by another of the same length: a server that disagrees with the harness
    tamperWithUploads: boolean;
    // when set, GET /v1/configuration lists only "vector" as the allowed values of the retrieval mode: an API that has not got the instructed modes
    reportOnlyVectorMode: boolean;
    // when set, the answers to a search report "vector" as the retrieval mode of their configuration, whatever mode ran: a server that
    // does not run the mode that was asked for
    tamperWithSearchMode: boolean;
    // when set, only the answers to the reference searches (those whose configuration is not the wide run's topK 30 and minScore 0) report
    // "vector" as the retrieval mode: a server that ran the wide search as asked and then another mode
    tamperWithReferenceSearchMode: boolean;
    // when set, the server answers every POST /v1/documents itself, with this status and the body { message }, and the app never sees
    // the upload: an API that refuses an upload for a reason of its own
    refuseUploads: { status: number; message: string } | null;
    // when set, the server answers every GET /v1/documents after the first `after` ones (1 when not given: only the preflight's list is
    // answered by the app) itself, with this status and the body { message }: an API that stops listing the documents in the middle of
    // a sweep
    refuseLaterDocumentLists: { status: number; message: string; after?: number } | null;
    // when set, the data.indexes.maxActivePerUser of the answer to GET /v1/configuration is replaced by this value: an API that reports
    // a cap this harness cannot work with
    reportMaxActivePerUser: number | null;
    // called for each request as it arrives, after it is in `requests` and before the app sees it: a test uses it to release
    // something it holds when the harness has made a number of requests
    onRequest: ((request: RecordedRequest) => void) | null;
    close: () => Promise<void>;
}

const isUpload = (method: string | undefined, url: string | undefined): boolean => method === "POST" && url === "/v1/documents";
const isDocumentList = (method: string | undefined, url: string | undefined): boolean => method === "GET" && /^\/v1\/documents(\?.*)?$/.test(url ?? "");

// Replaces the body of the answer being written with what `change` makes of its text. The length header is worked out again, because
// the new text need not have the length of the old one.
const rewriteAnswer = (res: ServerResponse, change: (text: string) => string): void => {
    const originalEnd = res.end.bind(res) as (...args: unknown[]) => unknown;

    res.end = ((chunk?: unknown, ...rest: unknown[]) => {
        if (typeof chunk === "string" || Buffer.isBuffer(chunk)) {
            const text = change(chunk.toString("utf8"));

            if (!res.headersSent) {
                res.setHeader("Content-Length", Buffer.byteLength(text, "utf8"));
            }

            return originalEnd(text, "utf8");
        }

        return originalEnd(chunk, ...rest);
    }) as typeof res.end;
};

const onlyVectorMode = (text: string): string => {
    const body = JSON.parse(text) as { data?: { settings?: { key: string; allowed?: string[] }[] } };

    for (const setting of body.data?.settings ?? []) {
        if (setting.key === "retrievalMode") {
            setting.allowed = ["vector"];
        }
    }

    return JSON.stringify(body);
};

const withMaxActivePerUser = (value: number) => (text: string): string => {
    const body = JSON.parse(text) as { data?: { indexes?: { maxActivePerUser?: number } } };

    if (body.data?.indexes !== undefined) {
        body.data.indexes.maxActivePerUser = value;
    }

    return JSON.stringify(body);
};

const reportVectorMode = (text: string): string => {
    const body = JSON.parse(text) as { data?: { configuration?: { settings?: { retrievalMode?: string } } } };

    if (body.data?.configuration?.settings !== undefined) {
        body.data.configuration.settings.retrievalMode = "vector";
    }

    return JSON.stringify(body);
};

// the wide search is the one that reports topK 30 and minScore 0; any other search is a reference search
const reportVectorModeOnReference = (text: string): string => {
    const body = JSON.parse(text) as { data?: { configuration?: { settings?: { retrievalMode?: string; topK?: number; minScore?: number } } } };
    const settings = body.data?.configuration?.settings;

    if (settings !== undefined && !(settings.topK === 30 && settings.minScore === 0)) {
        settings.retrievalMode = "vector";
    }

    return JSON.stringify(body);
};

// A real HTTP server around the app, on a free port of this computer, that records what it is asked.
export const startRecordingServer = async (app: RequestListener): Promise<RecordingServer> => {
    const requests: RecordedRequest[] = [];
    const tokens = new Set<string>();
    const recording: RecordingServer = {
        url: "",
        requests,
        tokens,
        tamperWithUploads: false,
        reportOnlyVectorMode: false,
        tamperWithSearchMode: false,
        tamperWithReferenceSearchMode: false,
        refuseUploads: null,
        refuseLaterDocumentLists: null,
        reportMaxActivePerUser: null,
        onRequest: null,
        close: () => new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
        })
    };

    const refuse = (req: IncomingMessage, res: ServerResponse, refusal: { status: number; message: string }): void => {
        req.resume();
        res.writeHead(refusal.status, { "Content-Type": "application/json" }).end(JSON.stringify({ message: refusal.message }));
    };

    const server: Server = createServer((req, res) => {
        const recorded: RecordedRequest = { method: req.method ?? "", url: req.url ?? "", status: null };

        requests.push(recorded);
        res.on("finish", () => {
            recorded.status = res.statusCode;
        });
        recording.onRequest?.(recorded);

        if (recording.refuseUploads !== null && isUpload(req.method, req.url)) {
            refuse(req, res, recording.refuseUploads);
            return;
        }

        if (recording.refuseLaterDocumentLists !== null && isDocumentList(req.method, req.url) && requests.filter((request) => isDocumentList(request.method, request.url)).length > (recording.refuseLaterDocumentLists.after ?? 1)) {
            refuse(req, res, recording.refuseLaterDocumentLists);
            return;
        }

        const authorization = req.headers.authorization;

        if (authorization?.startsWith("Bearer ")) {
            tokens.add(authorization.slice("Bearer ".length));
        }

        if (recording.tamperWithUploads && req.method === "POST" && req.url === "/v1/documents") {
            const originalEnd = res.end.bind(res) as (...args: unknown[]) => unknown;

            res.end = ((chunk?: unknown, ...rest: unknown[]) => {
                if (typeof chunk === "string" || Buffer.isBuffer(chunk)) {
                    return originalEnd(chunk.toString("utf8").replace(/"contentHash":"[0-9a-f]{64}"/, `"contentHash":"${"0".repeat(64)}"`), ...rest);
                }

                return originalEnd(chunk, ...rest);
            }) as typeof res.end;
        }

        if (recording.reportOnlyVectorMode && req.method === "GET" && req.url === "/v1/configuration") {
            rewriteAnswer(res, onlyVectorMode);
        }

        if (recording.reportMaxActivePerUser !== null && req.method === "GET" && req.url === "/v1/configuration") {
            rewriteAnswer(res, withMaxActivePerUser(recording.reportMaxActivePerUser));
        }

        if (recording.tamperWithSearchMode && req.method === "POST" && /^\/v1\/documents\/[^/]+\/search$/.test(req.url ?? "")) {
            rewriteAnswer(res, reportVectorMode);
        } else if (recording.tamperWithReferenceSearchMode && req.method === "POST" && /^\/v1\/documents\/[^/]+\/search$/.test(req.url ?? "")) {
            rewriteAnswer(res, reportVectorModeOnReference);
        }

        app(req, res);
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    recording.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    return recording;
};
