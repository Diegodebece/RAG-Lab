import { EMBEDDING_BATCH_SIZE, EMBEDDING_DIMENSIONS } from "./indexing.config.js";
import { readIntegerSetting } from "./env.config.js";

// Where Ollama listens:localhost during development, host.docker.internal once the API runs in Docker.
// A trailing slash is accepted and dropped, so a request path never starts with a doubled slash. The value is
// checked at startup by getStartupConfigProblems (env.config.ts).
export const OLLAMA_BASE_URL = (process.env.OLLAMA_BASE_URL || "http://localhost:11434").replace(/\/+$/, "");

// How long the API waits for one answer of Ollama before it gives up, from one second to ten minutes. A loaded model can
// take a while to answer the first time, so the default is two minutes.
export const OLLAMA_TIMEOUT_MS = readIntegerSetting("OLLAMA_TIMEOUT_MS", 120_000, 1000, 600_000);

// The most tokens an answer of Ollama may report (prompt_eval_count): the largest value of the integer columns that store it
// (PostgreSQL integer, 2 ** 31 - 1). A larger count would be refused by the database after the work was done.
export const MAX_REPORTED_TOKENS = 2_147_483_647;

// The longest time an answer of Ollama may report, in nanoseconds: one hour, the most the timing columns that store it in
// milliseconds take. A longer one would be refused by the database after the work was done.
export const MAX_REPORTED_DURATION_NS = 3_600_000_000_000;

// The most bytes the API reads from the body of one answer of Ollama. It is a security bound, not a setting: it is derived
// from the size of a full batch of vectors (it cannot be changed from .env), so a model server that is broken or taken over
// cannot make the API hold an answer of any size in memory. A body over it is a MalformedModelAnswerError.
//
// The longest text of a float32 that Go's encoding/json writes is 22 bytes (a minus sign and 21 digits, for 1e20 <= |x| < 1e21;
// with an exponent it is at most 15, and the numbers of a real unit vector take 12 to 17). One more byte is the comma after it.
const LONGEST_NUMBER_BYTES = 22 + 1;
// The brackets of one vector and the comma after it
const VECTOR_FRAMING_BYTES = 3;
// The brackets of the list of vectors
const VECTOR_LIST_FRAMING_BYTES = 2;
// What is around the vectors: the model, total_duration, load_duration and prompt_eval_count take about 160 bytes
const OTHER_FIELDS_BYTES = 4096;
// The margin: a proxy that indents the JSON, numbers written as float64, new fields in a later version of Ollama
const ANSWER_MARGIN = 2;
// The answer to a full batch (EMBEDDING_BATCH_SIZE texts, the most the wrapper sends at once): 479,296 bytes.
// A chat answer is read with the same limit: with at most 1024 tokens (the cap of maxTokens) it is about 468 bytes per token
// after JSON escaping, far more than text takes; an answer over it is malformed like any other.
export const MAX_OLLAMA_ANSWER_BYTES = ANSWER_MARGIN
    * (EMBEDDING_BATCH_SIZE * (EMBEDDING_DIMENSIONS * LONGEST_NUMBER_BYTES + VECTOR_FRAMING_BYTES) + VECTOR_LIST_FRAMING_BYTES + OTHER_FIELDS_BYTES);

// The models the API needs installed to be fully healthy: the router and the embedding model. The models a profile may
// choose are limited by the caps in configuration.config.ts, and the answer models are added there when they exist.
export const REQUIRED_MODELS = ["qwen3.5:4b", "qwen3-embedding:0.6b"];
