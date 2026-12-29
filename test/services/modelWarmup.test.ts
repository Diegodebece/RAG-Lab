import { after, afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { chat, dropConnection, embeddings, holdRequest, startFakeOllama, waitForRequests } from "../doubles/fakeOllama.js";

// The warm-up of layer 6 (decision D8): at startup the API loads the embedding model (a tiny embed) and then the answer model (an
// empty chat), with OLLAMA_TIMEOUT_MS; a shutdown stops it. Each load takes a turn of the model server of its own, and the second
// turn is asked for only when the first load has ended, so a question that arrives meanwhile does not wait for both (audit
// finding F5). The model server is the double. The warm-up needs no database.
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

// the paths of the requests, in the order they arrived
const paths = (): string[] => fake.requests.map((entry) => entry.path);

// the turn is free when a task given to it runs
const assertTurnIsFree = async (): Promise<void> => {
    await within(5000, "the model's turn to be free", runWithModelTurnService(async () => {}));
};

// a promise a test resolves itself, and that is resolved after the test whatever happens
const gate = (): { open: () => void; opened: Promise<void> } => {
    let open: () => void = () => {};
    const opened = new Promise<void>((resolve) => {
        open = resolve;
    });
    cleanups.push(() => open());

    return { open, opened };
};

// a task that holds the model's turn until the test lets it go
const holdTheTurn = (): { release: () => void; started: () => boolean; done: Promise<void> } => {
    const hold = gate();
    let running = false;
    const done = runWithModelTurnService(async () => {
        running = true;
        await hold.opened;
    });

    return { release: hold.open, started: () => running, done };
};

describe("warmUpModelsService", () => {
    it("loads the embedding model with one short text and then the answer model with an empty chat, and frees the turn", { timeout: 10_000 }, async () => {
        const { warmUpModelsService } = await warmUpService();

        await within(5000, "the warm-up", Promise.resolve(warmUpModelsService()));

        assert.deepEqual(paths(), ["/api/embed", "/api/chat"]);
        const embed = fake.requests[0].body as { model: string; input: string[]; truncate: boolean };
        assert.equal(embed.model, "qwen3-embedding:0.6b");
        assert.equal(embed.truncate, false);
        assert.equal(embed.input.length, 1);
        assert.ok(embed.input[0].length > 0 && embed.input[0].length <= 100, "a tiny text");
        const load = fake.requests[1].body as { model: string; messages: unknown[] };
        assert.equal(load.model, "qwen3.5:4b");
        assert.deepEqual(load.messages, []);
        await assertTurnIsFree();
    });

    it("sends nothing while another request holds the model's turn, and sends when the turn is free", { timeout: 10_000 }, async () => {
        const { warmUpModelsService } = await warmUpService();
        const holder = holdTheTurn();

        const warming = Promise.resolve(warmUpModelsService());
        await sleep(200);
        assert.deepEqual(fake.requests, []);
        assert.equal(getModelTurnWaitingCount(), 1, "the warm-up waits in the model's line");

        holder.release();
        await holder.done;
        await within(5000, "the warm-up", warming);
        assert.deepEqual(paths(), ["/api/embed", "/api/chat"]);
    });

    it("runs the work queued during the first load before the second load: the second turn is asked for only when the first load ended", { timeout: 10_000 }, async () => {
        const { warmUpModelsService } = await warmUpService();
        const firstLoad = gate();
        fake.respond("/api/embed", embeddings({ beforeAnswer: () => firstLoad.opened }));

        const warming = Promise.resolve(warmUpModelsService());
        await within(5000, "the first load to reach the model server", waitForRequests(fake, "/api/embed", 1, 5000));
        assert.equal(getModelTurnWaitingCount(), 0, "the warm-up holds no second place in the line");
        const queued = holdTheTurn();
        firstLoad.open();
        await sleep(200);

        assert.equal(queued.started(), true, "the queued work runs when the first load ends");
        assert.deepEqual(paths(), ["/api/embed"], "the second load waits behind it");

        queued.release();
        await within(5000, "the warm-up", Promise.all([warming, queued.done]));
        assert.deepEqual(paths(), ["/api/embed", "/api/chat"]);
    });

    it("holds the turn while the second load is in flight: a task queued behind it runs only when the load has ended", { timeout: 10_000 }, async () => {
        const { warmUpModelsService } = await warmUpService();
        const secondLoad = gate();
        fake.respond("/api/chat", chat({ beforeAnswer: () => secondLoad.opened }));

        const warming = Promise.resolve(warmUpModelsService());
        await waitForRequests(fake, "/api/chat", 1, 5000);
        let ran = false;
        const next = runWithModelTurnService(async () => {
            ran = true;
        });
        await sleep(200);

        assert.equal(ran, false);
        secondLoad.open();
        await within(5000, "the warm-up and the task behind it", Promise.all([warming, next]));
        assert.equal(ran, true);
    });

    it("loads the answer model also when the embedding model's load fails", { timeout: 10_000 }, async (t) => {
        t.mock.method(console, "warn", () => {});
        const { warmUpModelsService } = await warmUpService();
        fake.respond("/api/embed", dropConnection);

        await within(5000, "the warm-up", Promise.resolve(warmUpModelsService()));

        assert.deepEqual(paths(), ["/api/embed", "/api/chat"]);
        await assertTurnIsFree();
    });

    it("gives a load OLLAMA_TIMEOUT_MS (3 seconds here): a load that never answers is given up, and the turn is freed", { timeout: 20_000 }, async () => {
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
    it("aborts the second load in flight: the model server sees it closed, the turn is freed and the warm-up ends", { timeout: 10_000 }, async () => {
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

    it("aborts the first load in flight and sends no second load", { timeout: 10_000 }, async () => {
        const { warmUpModelsService, stopModelWarmupService } = await warmUpService();
        const held = holdRequest();
        fake.respond("/api/embed", held.handler);
        const warming = Promise.resolve(warmUpModelsService());
        warming.catch(() => {});
        await within(5000, "the load to reach the model server", held.arrived);

        await within(2000, "the stop", Promise.resolve(stopModelWarmupService()));

        await within(2000, "the load to be closed, well before OLLAMA_TIMEOUT_MS", held.closed);
        await within(2000, "the warm-up to end", warming.catch(() => {}));
        await assertTurnIsFree();
        assert.deepEqual(paths(), ["/api/embed"]);
    });

    it("takes a warm-up that waits for its first turn out of the line: nothing is sent", { timeout: 10_000 }, async () => {
        const { warmUpModelsService, stopModelWarmupService } = await warmUpService();
        const holder = holdTheTurn();
        const warming = Promise.resolve(warmUpModelsService());
        warming.catch(() => {});

        await within(2000, "the stop", Promise.resolve(stopModelWarmupService()));
        assert.equal(getModelTurnWaitingCount(), 0);
        holder.release();
        await holder.done;
        await within(2000, "the warm-up to end", warming.catch(() => {}));

        assert.deepEqual(fake.requests, []);
    });

    it("takes a warm-up that waits for its second turn out of the line: the second load is not sent", { timeout: 10_000 }, async () => {
        const { warmUpModelsService, stopModelWarmupService } = await warmUpService();
        const firstLoad = gate();
        fake.respond("/api/embed", embeddings({ beforeAnswer: () => firstLoad.opened }));
        const warming = Promise.resolve(warmUpModelsService());
        warming.catch(() => {});
        await waitForRequests(fake, "/api/embed", 1, 5000);
        const queued = holdTheTurn();
        firstLoad.open();
        await sleep(200);
        assert.equal(getModelTurnWaitingCount(), 1, "the warm-up waits for its second turn");

        await within(2000, "the stop", Promise.resolve(stopModelWarmupService()));

        assert.equal(getModelTurnWaitingCount(), 0);
        queued.release();
        await queued.done;
        await within(2000, "the warm-up to end", warming.catch(() => {}));
        assert.deepEqual(paths(), ["/api/embed"]);
    });
});
