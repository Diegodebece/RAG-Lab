import { SETTING_CAPS } from "../config/configuration.config.js";
import { OLLAMA_TIMEOUT_MS } from "../config/ollama.config.js";
import { describeErrorByNameAndCode } from "../utils/describeError.util.js";
import { runWithModelTurnService } from "./modelTurn.service.js";
import { embedTextsService, loadChatModelService } from "./ollama.service.js";

// Loads the answer model and the embedding model into Ollama's memory when the server starts, so the first question does not
// wait for a load. It is a convenience: nothing depends on it, and a failure is only logged.

// the only model each setting allows today
const ANSWER_MODEL = SETTING_CAPS.smallModel.allowed[0];
const EMBEDDING_MODEL = SETTING_CAPS.embeddingModel.allowed[0];

// an embed loads its model only when it has a text
const WARM_UP_TEXT = "warm up";

interface WarmUp {
    controller: AbortController;
    done: Promise<void>;
}

// the warm-up that is running, if any
let running: WarmUp | null = null;

// Runs one load in a turn of the model server, like any other request to it. One that fails does not keep the other from being
// tried; a load that was stopped, also while waiting for its turn, is not a failure.
const tryLoad = async (model: string, load: () => Promise<unknown>, signal: AbortSignal): Promise<void> => {
    try {
        await runWithModelTurnService(load, { signal });
    } catch (error) {
        if (!signal.aborted) {
            console.warn(`Could not load ${model} ahead of time (${describeErrorByNameAndCode(error)}): the first question will wait for it`);
        }
    }
};

// Each load takes a turn of its own, and the second is asked for only when the first has ended, so a question that arrives
// meanwhile waits for one load and not for both. The embedding model goes first: it is the one a question and an index need
// first. Each has OLLAMA_TIMEOUT_MS (the first load after a boot takes far longer than a question may).
const loadModels = async (signal: AbortSignal): Promise<void> => {
    const options = { timeoutMs: OLLAMA_TIMEOUT_MS, signal };

    await tryLoad(EMBEDDING_MODEL, () => embedTextsService(EMBEDDING_MODEL, [WARM_UP_TEXT], options), signal);
    await tryLoad(ANSWER_MODEL, () => loadChatModelService(ANSWER_MODEL, options), signal);
};

// Never rejects, so server.ts can start it in the background. A call made while one runs shares it.
export const warmUpModelsService = (): Promise<void> => {
    if (running) {
        return running.done;
    }

    const controller = new AbortController();
    const done = loadModels(controller.signal).finally(() => {
        running = null;
    });

    running = { controller, done };

    return done;
};

// For the shutdown: takes a warm-up out of the line for the turn, or aborts its request in flight, and waits until it has
// ended. Safe to call when none is running, and more than once.
export const stopModelWarmupService = async (): Promise<void> => {
    const current = running;

    if (current) {
        current.controller.abort();
        await current.done;
    }
};
