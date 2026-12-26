import { after, afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { chat, embeddings, holdRequest, startFakeOllama, waitForRequests } from "../doubles/fakeOllama.js";

// The warm-up of layer 6 (decision D8): at startup the API loads the answer model (an empty chat) and the embedding model (a tiny
// embed), through the model's turn, with OLLAMA_TIMEOUT_MS; a shutdown stops it. The model server is the double. The warm-up
// needs no database.
const fake = await startFakeOllama();
process.env.OLLAMA_BASE_URL = fake.url;
process.env.OLLAMA_TIMEOUT_MS = "3000";

const { runWithModelTurnService, getModelTurnWaitingCount } = await import("../../src/v1/services/modelTurn.service.js");

// loaded by each test, so that a missing module fails the tests and not the file
const warmUpService = () => import("../../src/v1/services/modelWarmup.service.js");

// what a test leaves held or running, let go after it
let cleanups: (() => Promise<unknown> | void)[] = [];

beforeEach(() => {
    fake.requests.splice(0);
    fake.respond("/api/chat", chat());
    fake.respond("/api/embed", embeddings());
    cleanups = [];
});

afterEach(async () => {
    for (const cleanup of cleanups) {
        await cleanup();
    }
});

after(() => fake.close());

const within = async <T>(milliseconds: number, what: string, promise: Promise<T>): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;

    try {
        return await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error(`${what} did not happen within ${milliseconds} ms`)), milliseconds);
            })
        ]);
    } finally {
        clearTimeout(timer);
    }
};

const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const paths = (): string[] => fake.requests.map((entry) => entry.path).sort();

// the turn is free when a task given to it runs
const assertTurnIsFree = async (): Promise<void> => {
    await within(5000, "the model's turn to be free", runWithModelTurnService(async () => {}));
};

describe("warmUpModelsService", () => {
    it("loads the answer model with an empty chat and the embedding model with one short text, and frees the turn", { timeout: 10_000 }, async () => {
        const { warmUpModelsService } = await warmUpService();

        await within(5000, "the warm-up", Promise.resolve(warmUpModelsService()));

        assert.deepEqual(paths(), ["/api/chat", "/api/embed"]);
        const load = fake.requests.find((entry) => entry.path === "/api/chat")?.body as { model: string; messages: unknown[] };
        assert.equal(load.model, "qwen3.5:4b");
        assert.deepEqual(load.messages, []);
        const embed = fake.requests.find((entry) => entry.path === "/api/embed")?.body as { model: string; input: string[]; truncate: boolean };
        assert.equal(embed.model, "qwen3-embedding:0.6b");
        assert.equal(embed.truncate, false);
        assert.equal(embed.input.length, 1);
        assert.ok(embed.input[0].length > 0 && embed.input[0].length <= 100, "a tiny text");
        await assertTurnIsFree();
    });

    it("sends nothing while another request holds the model's turn, and sends when the turn is free", { timeout: 10_000 }, async () => {
        const { warmUpModelsService } = await warmUpService();
        let release: () => void = () => {};
        const holder = runWithModelTurnService(() => new Promise<void>((resolve) => {
            release = resolve;
        }));
        cleanups.push(() => release());

        const warming = Promise.resolve(warmUpModelsService());
        await sleep(200);
        assert.deepEqual(fake.requests, []);
        assert.equal(getModelTurnWaitingCount(), 1, "the warm-up waits in the model's line");

        release();
        await holder;
        await within(5000, "the warm-up", warming);
        assert.deepEqual(paths(), ["/api/chat", "/api/embed"]);
    });

    it("holds the turn while the load is in flight: a task queued behind it runs only when the load has ended", { timeout: 10_000 }, async () => {
        const { warmUpModelsService } = await warmUpService();
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        fake.respond("/api/chat", chat({ beforeAnswer: () => gate }));
        cleanups.push(() => release());

        const warming = Promise.resolve(warmUpModelsService());
        await waitForRequests(fake, "/api/chat", 1, 5000);
        let ran = false;
        const next = runWithModelTurnService(async () => {
            ran = true;
        });
        await sleep(200);

        assert.equal(ran, false);
        release();
        await within(5000, "the warm-up and the task behind it", Promise.all([warming, next]));
        assert.equal(ran, true);
    });

    it("gives the load OLLAMA_TIMEOUT_MS (3 seconds here): a load that never answers is given up, and the turn is freed", { timeout: 20_000 }, async () => {
        const { warmUpModelsService } = await warmUpService();
        const held = holdRequest();
        fake.respond("/api/chat", held.handler);

        const startedAt = Date.now();
        const warming = Promise.resolve(warmUpModelsService());
        warming.catch(() => {});
        await within(5000, "the load to reach the model server", held.arrived);
        await within(10_000, "the load to be given up", held.closed);

        assert.ok(Date.now() - startedAt >= 2500, "not before OLLAMA_TIMEOUT_MS");
        await within(10_000, "the warm-up to end", warming.catch(() => {}));
        await assertTurnIsFree();
    });
});

describe("stopModelWarmupService", () => {
    it("aborts a load in flight: the model server sees it closed, the turn is freed and the warm-up ends", { timeout: 10_000 }, async () => {
        const { warmUpModelsService, stopModelWarmupService } = await warmUpService();
        const held = holdRequest();
        fake.respond("/api/chat", held.handler);
        const warming = Promise.resolve(warmUpModelsService());
        warming.catch(() => {});
        await within(5000, "the load to reach the model server", held.arrived);

        await within(2000, "the stop", Promise.resolve(stopModelWarmupService()));

        await within(2000, "the load to be closed, well before OLLAMA_TIMEOUT_MS", held.closed);
        await within(2000, "the warm-up to end", warming.catch(() => {}));
        await assertTurnIsFree();
    });

    it("takes a warm-up that waits for the turn out of the line: nothing is sent", { timeout: 10_000 }, async () => {
        const { warmUpModelsService, stopModelWarmupService } = await warmUpService();
        let release: () => void = () => {};
        const holder = runWithModelTurnService(() => new Promise<void>((resolve) => {
            release = resolve;
        }));
        cleanups.push(() => release());
        const warming = Promise.resolve(warmUpModelsService());
        warming.catch(() => {});

        await within(2000, "the stop", Promise.resolve(stopModelWarmupService()));
        assert.equal(getModelTurnWaitingCount(), 0);
        release();
        await holder;
        await within(2000, "the warm-up to end", warming.catch(() => {}));

        assert.deepEqual(fake.requests, []);
    });
});
