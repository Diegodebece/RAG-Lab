import type { FixedAnswerSettings } from "../types/answers.type.js";

// The values of a request to the answer model that are not settings: no user and no .env changes them. They are RAG Web's
// evaluated request, so changing one changes what was evaluated (owner approval).

// the context window of the answer model, in tokens: the prompt and the answer have to fit in it
export const ANSWER_NUM_CTX = 8192;
export const ANSWER_SEED = 42;
export const ANSWER_THINK = false;
// the format asked for in structured mode only
export const STRUCTURED_ANSWER_FORMAT = "json";

// names the prompt texts of utils/answerPrompt.util.ts: a change to any of them takes a new id here
export const ANSWER_PROMPT_ID = "answer-prompt-v1";

// stored with every answer, next to its settings
export const ANSWER_FIXED: Readonly<FixedAnswerSettings> = Object.freeze({
    numCtx: ANSWER_NUM_CTX,
    seed: ANSWER_SEED,
    think: ANSWER_THINK,
    promptId: ANSWER_PROMPT_ID
});

// What the estimate of a chunk's tokens is multiplied by. 1 is interim: an underestimate is a loud error of the model server
// (truncate and shift are false), never a silent cut, and experiment E2 recalibrates it from the stored estimates and counts.
export const PROMPT_TOKEN_MARGIN = 1;

// the tokens of the chat template itself: the prompt_eval_count of an empty system message and an empty user message with
// think false, measured with qwen3.5:4b on Ollama 0.40.26
export const CHAT_TEMPLATE_TOKENS = 17;
