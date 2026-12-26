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

// Runs one load. One that fails does not keep the other from being tried; a load that was stopped is not a failure.
const tryLoad = async (model: string, load: () => Promise<unknown>, signal: AbortSignal): Promise<void> => {
    try {
        await load();
    } catch (error) {
        if (!signal.aborted) {
            console.warn(`Could not load ${model} ahead of time (${describeErrorByNameAndCode(error)}): the first question will wait for it`);
        }
    }
};

// Both loads take one turn of the model server, like any other request to it, each with OLLAMA_TIMEOUT_MS (the first load
// after a boot takes far longer than a question may).
const loadModels = async (signal: AbortSignal): Promise<void> => {
    try {
        await runWithModelTurnService(async () => {
            const options = { timeoutMs: OLLAMA_TIMEOUT_MS, signal };

            await tryLoad(ANSWER_MODEL, () => loadChatModelService(ANSWER_MODEL, options), signal);
            await tryLoad(EMBEDDING_MODEL, () => embedTextsService(EMBEDDING_MODEL, [WARM_UP_TEXT], options), signal);
        }, { signal });
    } catch (error) {
        // the wait for the turn ends with an error only when the warm-up is stopped
        if (!signal.aborted) {
            console.warn(`Could not load the models ahead of time (${describeErrorByNameAndCode(error)})`);
        }
    }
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
