import assert from "node:assert/strict";
import { fakeTokenCount } from "../doubles/fakeOllama.js";
import { seedDocument, seedIndex } from "../documentsFixtures.js";
import { createTestUser } from "./testUsers.js";

// Shared by the tests of POST /v1/documents/:id/ask (layer 6). Every text is invented; the markers let a test check that no
// question, answer or chunk text is stored or logged. Nothing here imports the app, so a test sets its environment first.

export const QUESTION = "QUESTION-MARKER-1a2b: what colour is the lantern?";
export const ANSWER = "ANSWER-MARKER-3c4d the lantern is green [F1].";

// the fallback sentences, written out (answerPrompt.test.ts pins the same literals)
export const FALLBACK_EN = "I cannot find enough information in the provided chunks to answer.";
export const FALLBACK_ES = "No encuentro suficiente informaci\u00f3n en los fragmentos proporcionados para responder.";

// The question is the vector (1, 0). The chunks score 0, 0.6, 0.8, 1, 0, 0 against it: at the default settings the matches are
// chunks 3, 2 and 1, and their neighbors are 4 and 0, so a prompt holds F1 to F5.
export const CHUNKS = Array.from({ length: 6 }, (_, position) => `CHUNK-MARKER-${position} the keeper wrote about the lantern on page ${position}.`);
export const CHUNK_VECTORS = [[0, 1], [3, 4], [4, 3], [1, 0], [0, 1], [0, 0, 1]];
// no chunk is close to the question: a no_match
export const FAR_VECTORS = [[0, 1], [0, 1], [0, 1], [0, 1], [0, 1], [0, 1]];

export const tokensOf = (chunks: string[]): number => chunks.reduce((sum, text) => sum + fakeTokenCount(text), 0);

export interface AskableOptions {
    chunkSize?: number;
    chunks?: string[];
    vectors?: number[][];
    filename?: string;
}

// a user with a document that has a ready index, whose embedding tokens are the double's count of its chunks (so the budget uses
// the index's ratio and not the bytes fallback)
export const seedAskable = async (email: string, options: AskableOptions = {}) => {
    const user = await createTestUser({ email });
    const document = await seedDocument(user.id, { filename: options.filename ?? "notes.txt" });
    const chunks = options.chunks ?? CHUNKS;
    const index = await seedIndex(document.id, {
        status: "ready",
        chunkSize: options.chunkSize ?? 1000,
        chunks,
        vectors: options.vectors ?? CHUNK_VECTORS,
        embeddingTokens: tokensOf(chunks)
    });

    return { user, document, index };
};

// fails instead of waiting for ever
export const within = async <T>(milliseconds: number, what: string, promise: Promise<T>): Promise<T> => {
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

// Waits for something the API does while it works on a request (a call to the model server, a place in the line). A request
// that is answered first fails the test at once and says what the answer was, instead of a wait that runs out.
export const beforeTheAnswer = async (what: string, event: Promise<unknown>, pending: Promise<{ status: number; body: unknown }>, milliseconds = 10_000): Promise<void> => {
    const happened = Symbol("happened");
    const first = await within(milliseconds, what, Promise.race([
        event.then(() => happened),
        pending.then((response) => `${response.status} ${JSON.stringify(response.body)}`)
    ]));

    if (first !== happened) {
        assert.fail(`the request was answered before ${what}: ${String(first)}`);
    }
};
