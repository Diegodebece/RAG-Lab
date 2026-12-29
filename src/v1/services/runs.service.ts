import { createHmac } from "node:crypto";
import { performance } from "node:perf_hooks";
import { ANSWER_NUM_CTX, STRUCTURED_ANSWER_FORMAT } from "../config/answers.config.js";
import { getSecretKey } from "../config/auth.config.js";
import { pool } from "../config/db.config.js";
import { MIN_MODEL_CALL_MS } from "../config/limits.config.js";
import { OLLAMA_TIMEOUT_MS } from "../config/ollama.config.js";
import type { AnswerLanguage, AnswerMode, AnswerRun, AnswerSnapshot, AnswerStatus, AnswerTimings, ChatFinishReason, ChatResult, IndexTextRatio, StructuredFailure } from "../types/answers.type.js";
import type { Fragment, RetrievalRun, RunKind, RunStatus, RunTimings } from "../types/runs.type.js";
import { buildAnswerMessages, INSUFFICIENT_EVIDENCE_ANSWERS } from "../utils/answerPrompt.util.js";
import { decideAnswerStatus } from "../utils/answerStatus.util.js";
import { AppError } from "../utils/appError.util.js";
import { hasLinksOrMarkup } from "../utils/answerMarkup.util.js";
import { extractCitationIds, hasValidCitations } from "../utils/citations.util.js";
import { hashSnapshotText, toAnswerSnapshot, toCanonicalJson, toRetrievalSnapshot } from "../utils/configurationSnapshot.util.js";
import { isForeignKeyViolation } from "../utils/dbErrors.util.js";
import { MalformedModelAnswerError } from "../utils/malformedModelAnswerError.util.js";
import { ModelTimeoutError } from "../utils/modelTimeoutError.util.js";
import { estimatePromptTokens, estimateWorstCasePromptTokens, fitsContext, measureChunkText } from "../utils/promptBudget.util.js";
import { filterPromptText } from "../utils/promptText.util.js";
import { toQueryText } from "../utils/queryText.util.js";
import { RequestCancelledError } from "../utils/requestCancelledError.util.js";
import { interpretStructuredAnswer } from "../utils/structuredAnswer.util.js";
import type { AskDocumentInput, SearchDocumentInput } from "../validators/runs.validator.js";
import { resolveConfigurationService } from "./configuration.service.js";
import { findReadyIndexService } from "./documentIndexes.service.js";
import { getDocumentFilenameService } from "./documents.service.js";
import { runWithModelTurnService } from "./modelTurn.service.js";
import { chatService, embedTextsService } from "./ollama.service.js";
import { admitQuestionService, createQuestionDeadline, recordQuestionUsageService } from "./questionAdmission.service.js";
import type { QuestionDeadline } from "./questionAdmission.service.js";
import { findFragmentsService, getIndexTextStatsService } from "./retrieval.service.js";

// milliseconds with two decimals, the unit and precision the runs table and the response use
const elapsedSince = (start: number): number => Math.round((performance.now() - start) * 100) / 100;

// The time a model call of a question gets: what the question has left, never more than any call may take. A question that
// finds almost no time left cannot be real work: it is the 504 of a model that was too slow, and nothing is sent.
const modelCallTimeout = (deadline: QuestionDeadline): number => {
    const timeLeft = deadline.timeLeft();

    if (timeLeft < MIN_MODEL_CALL_MS) {
        throw new ModelTimeoutError();
    }

    return Math.min(timeLeft, OLLAMA_TIMEOUT_MS);
};

// What names the key of the question hashes: a change to how they are made takes a new version here, so old and new hashes are
// never taken for each other.
const QUESTION_HASH_KEY_LABEL = "rag-lab:question-hash:v1";

// HMAC-SHA-256 of the trimmed question as UTF-8, keyed from SECRET_KEY: it pairs the same question across runs without keeping its
// text, and nobody who only holds the table can compute the hash of a guessed question. Rotating SECRET_KEY changes every hash, so
// the runs from before a rotation are no longer paired with the ones after it.
const hashQuestion = (question: string): string => {
    const secretKey = getSecretKey();

    if (!secretKey) {
        throw new Error("SECRET_KEY is not set");
    }

    const key = createHmac("sha256", secretKey).update(QUESTION_HASH_KEY_LABEL).digest();

    return createHmac("sha256", key).update(question, "utf8").digest("hex");
};

// what the table keeps of a fragment: where it was, why it was returned and its score, never its text
const toStoredFragment = (fragment: Fragment): { chunkIndex: number; retrieval: Fragment["retrieval"]; score?: number } => ({
    chunkIndex: fragment.chunkIndex,
    retrieval: fragment.retrieval,
    ...(fragment.score === undefined ? {} : { score: fragment.score })
});

// the columns only an answer run fills (migration 010): the chat's tokens, times and checks, and the citations as JSON text
interface AnswerColumns {
    chatPromptEstimate: number | null;
    chatPromptTokens: number | null;
    chatEvalTokens: number | null;
    chatMs: number | null;
    chatLoadMs: number | null;
    chatPromptMs: number | null;
    chatEvalMs: number | null;
    chatFinish: ChatFinishReason | null;
    answerCharacters: number | null;
    filteredCharacters: number | null;
    citationsText: string | null;
    citationsValid: boolean | null;
    structuredFailure: StructuredFailure | null;
}

// what a retrieval run has of them
const NO_ANSWER_COLUMNS: Readonly<AnswerColumns> = Object.freeze({
    chatPromptEstimate: null,
    chatPromptTokens: null,
    chatEvalTokens: null,
    chatMs: null,
    chatLoadMs: null,
    chatPromptMs: null,
    chatEvalMs: null,
    chatFinish: null,
    answerCharacters: null,
    filteredCharacters: null,
    citationsText: null,
    citationsValid: null,
    structuredFailure: null
});

interface RunToStore {
    userId: string;
    kind: RunKind;
    status: RunStatus | AnswerStatus;
    profileId: string | null;
    documentId: string;
    indexId: string;
    configurationText: string;
    configurationHash: string;
    questionHash: string;
    questionCharacters: number;
    fragmentsText: string;
    embeddingTokens: number;
    timings: RunTimings;
    answer: Readonly<AnswerColumns>;
}

// Inserts the run. The profile, the document and the index are named through subqueries that filter by the owner, so a row that
// was deleted since it was read gives NULL (the foreign keys set to NULL do the same later), and an id the user does not own can
// never be written. An insert that still fails on a foreign key (the row was deleted between the subquery and the check) is tried
// once more, and then the error is the caller's.
const insertRun = async (run: RunToStore): Promise<{ id: string; createdAt: Date }> => {
    const insert = async (): Promise<{ id: string; createdAt: Date }> => {
        const { answer, timings } = run;
        const { rows } = await pool.query<{ id: string; createdAt: Date }>(
            `INSERT INTO runs (
                 user_id, kind, status, profile_id, document_id, index_id, configuration, configuration_hash, question_hash,
                 question_characters, fragments, embedding_tokens, wait_ms, embedding_ms, retrieval_ms, total_ms,
                 chat_prompt_estimate, chat_prompt_tokens, chat_eval_tokens, chat_ms, chat_load_ms, chat_prompt_ms, chat_eval_ms,
                 chat_finish, answer_characters, filtered_characters, citations, citations_valid, structured_failure
             ) VALUES (
                 $1, $2, $3,
                 (SELECT id FROM profiles WHERE id = $4 AND user_id = $1),
                 (SELECT id FROM documents WHERE id = $5 AND user_id = $1),
                 (SELECT di.id FROM document_indexes di JOIN documents d ON d.id = di.document_id WHERE di.id = $6 AND d.user_id = $1),
                 $7::jsonb, $8, $9, $10, $11::jsonb, $12, $13, $14, $15, $16,
                 $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27::jsonb, $28, $29
             ) RETURNING id, created_at AS "createdAt"`,
            [
                run.userId, run.kind, run.status, run.profileId, run.documentId, run.indexId, run.configurationText, run.configurationHash,
                run.questionHash, run.questionCharacters, run.fragmentsText, run.embeddingTokens, timings.waitMs, timings.embeddingMs,
                timings.retrievalMs, timings.totalMs, answer.chatPromptEstimate, answer.chatPromptTokens, answer.chatEvalTokens,
                answer.chatMs, answer.chatLoadMs, answer.chatPromptMs, answer.chatEvalMs, answer.chatFinish, answer.answerCharacters,
                answer.filteredCharacters, answer.citationsText, answer.citationsValid, answer.structuredFailure
            ]
        );

        return rows[0];
    };

    try {
        return await insert();
    } catch (error) {
        if (isForeignKeyViolation(error)) {
            return await insert();
        }

        throw error;
    }
};

// Searches one of the caller's documents for a question, and stores the run. In this order, and a refusal at any step stores and
// counts nothing: the configuration is resolved (the profile and the caps), the ready index of the document at the resolved chunk
// size and model is found (it never builds one: a missing or unfinished index is a 409), the question is admitted (one at a time
// per user, a place in the line, the day's count of question_usage), it waits for the model's turn and is embedded within the time
// the question has left (under MIN_MODEL_CALL_MS left, nothing is sent), the question is counted (a row of question_usage) as soon
// as the embedding is done, the index is searched after the turn is released, and the run is inserted. The signal takes the
// question out of the line, or stops the embedding, when the client disconnects; a client that hangs up after the request was sent
// is counted too, because the model did the work. Once the embedding is back, the question stays counted whatever happens to the
// run: an index or a document that went meanwhile is the refusal it would have been before the embedding, and a question that ran
// out of time while the index was searched is a 504, both with no run stored.
export const searchDocumentService = async (userId: string, documentId: string, input: SearchDocumentInput, signal?: AbortSignal): Promise<RetrievalRun> => {
    const started = performance.now();
    const deadline = createQuestionDeadline();

    const resolved = await resolveConfigurationService(userId, {
        ...(input.profileId === undefined ? {} : { profileId: input.profileId }),
        ...(input.overrides === undefined ? {} : { overrides: input.overrides })
    });
    const snapshot = toRetrievalSnapshot(resolved.snapshot);
    const configurationText = toCanonicalJson(snapshot);
    const configurationHash = hashSnapshotText(configurationText);
    const { settings } = snapshot;
    const index = await findReadyIndexService(userId, documentId, settings);
    // The hash (and the character count stored below) are over the raw trimmed question, whatever the retrieval mode: the 1000-character
    // limit applies to that question, and the column's CHECK on question_characters must never see the instructed text.
    const questionHash = hashQuestion(input.question);

    const ticket = await admitQuestionService(userId);

    try {
        // the line is shared with the indexing batches, first come first served: a question waits for the batch in flight and the
        // questions ahead of it, and for no longer than it has left. Only Ollama's work is inside the turn.
        const queued = performance.now();
        const maxWaitMs = deadline.timeLeft();

        // true once the request is on its way to Ollama: from then on the model works for the question, whatever the client does
        const call = { requestSent: false };

        // what runs when the turn comes
        const embedInTurn = async (): Promise<{ vector: number[]; tokens: number; waitMs: number; embeddingMs: number }> => {
            ticket.started();
            const waitMs = elapsedSince(queued);
            const embeddingStarted = performance.now();
            const timeoutMs = modelCallTimeout(deadline);

            // an aborted signal sends nothing (the wrapper refuses before it calls fetch), and a question that was not sent is free
            call.requestSent = signal?.aborted !== true;

            // the text embedded is the instructed question of the mode; promptTokens (stored as embedding_tokens) is Ollama's count of
            // that text, instruction included
            const { embeddings, promptTokens } = await embedTextsService(settings.embeddingModel, [toQueryText(settings.retrievalMode, input.question)], {
                timeoutMs,
                signal
            });

            return { vector: embeddings[0], tokens: promptTokens, waitMs, embeddingMs: elapsedSince(embeddingStarted) };
        };

        let embedded: Awaited<ReturnType<typeof embedInTurn>>;

        try {
            embedded = await runWithModelTurnService(embedInTurn, { maxWaitMs, signal });
        } catch (error) {
            // the client hung up after the request was sent: Ollama did the work, so the question counts. A failure of the model
            // server (503, 504, a malformed answer) and a cancel before the request was sent cost nothing.
            if (call.requestSent && error instanceof RequestCancelledError) {
                await recordQuestionUsageService(userId);
            }

            throw error;
        }

        // the embedding is done: the question counts, whatever becomes of the run (the search below can fail, and the index can be gone)
        await recordQuestionUsageService(userId);

        const retrievalStarted = performance.now();
        const fragments = await findFragmentsService(userId, index.id, embedded.vector, {
            topK: settings.topK,
            minScore: settings.minScore,
            neighborWindow: settings.neighborWindow
        });
        const retrievalMs = elapsedSince(retrievalStarted);

        // nothing was close enough, or the index went while the question was being embedded: the same checks as before the
        // question was admitted tell them apart, and a gone document or index is the refusal it would have been then, with no run
        if (fragments.length === 0) {
            await findReadyIndexService(userId, documentId, settings);
        }

        const status: RunStatus = fragments.length === 0 ? "no_match" : "matched";
        const timings: RunTimings = { waitMs: embedded.waitMs, embeddingMs: embedded.embeddingMs, retrievalMs, totalMs: elapsedSince(started) };

        // the time of the question is up: the answer is the 504 of a model that was too slow, and no run is stored (the usage row stays)
        deadline.timeLeft();

        const stored = await insertRun({
            userId,
            kind: "retrieval",
            status,
            profileId: resolved.profileId,
            documentId: index.documentId,
            indexId: index.id,
            configurationText,
            configurationHash,
            questionHash,
            questionCharacters: input.question.length,
            fragmentsText: JSON.stringify(fragments.map(toStoredFragment)),
            embeddingTokens: embedded.tokens,
            timings,
            answer: NO_ANSWER_COLUMNS
        });

        return {
            id: stored.id,
            kind: "retrieval",
            status,
            documentId: index.documentId,
            indexId: index.id,
            profileId: resolved.profileId,
            configuration: snapshot,
            configurationHash,
            fragments,
            tokens: { embedding: embedded.tokens },
            timings,
            createdAt: stored.createdAt.toISOString()
        };
    } finally {
        ticket.release();
    }
};

// what a prompt is built from, besides the fragments
interface PromptParts {
    mode: AnswerMode;
    language: AnswerLanguage;
    question: string;
    // the document's filename
    source: string;
}

// what the chat of an answer gave, and what is known of the prompt it got
interface ChatWork {
    result: ChatResult;
    chatMs: number;
    promptEstimate: number;
    // the invisible characters kept out of the prompt, in all and from each fragment
    filteredCharacters: number;
    hiddenByFragment: number[];
}

// what the one turn of an answer gives
interface AnswerWork {
    waitMs: number;
    embeddingMs: number;
    embeddingTokens: number;
    fragments: Fragment[];
    retrievalMs: number;
    // null when no fragment was found: the model is not asked
    chat: ChatWork | null;
}

// Asks the model about the fragments. The prompt is estimated exactly as the worst case was: the messages with every chunk's
// text empty, plus each chunk measured. A selection never estimates above the worst case that passed before admission, so one
// that does not fit is a bug of this code, not a refusal of the request.
const askAboutFragments = async (
    settings: AnswerSnapshot["settings"],
    prompt: PromptParts,
    fragments: Fragment[],
    textRatio: IndexTextRatio,
    deadline: QuestionDeadline,
    signal: AbortSignal | undefined
): Promise<ChatWork> => {
    const { messages, filteredCharacters, hiddenByFragment } = buildAnswerMessages(prompt.mode, prompt.language, prompt.question, fragments, prompt.source);
    const skeleton = buildAnswerMessages(prompt.mode, prompt.language, prompt.question, fragments.map((fragment) => ({ ...fragment, text: "" })), prompt.source);
    const promptEstimate = estimatePromptTokens(skeleton.messages, fragments.map((fragment) => measureChunkText(fragment.text)), textRatio);

    if (!fitsContext(promptEstimate, settings.maxTokens)) {
        throw new Error(`The estimate of the prompt, ${promptEstimate} tokens, does not fit the context although the worst case did`);
    }

    const timeoutMs = modelCallTimeout(deadline);
    const chatStarted = performance.now();
    const result = await chatService(settings.smallModel, messages, {
        temperature: settings.temperature,
        maxTokens: settings.maxTokens,
        ...(prompt.mode === "structured" ? { format: STRUCTURED_ANSWER_FORMAT } : {}),
        timeoutMs,
        signal
    });

    return { result, chatMs: elapsedSince(chatStarted), promptEstimate, filteredCharacters, hiddenByFragment };
};

// what an answer is, from what the model wrote
interface AnswerReading {
    status: AnswerStatus;
    answer: string;
    // the invisible characters removed from what the model wrote
    hiddenCharacters: number;
    citations: string[];
    citationsValid: boolean | null;
    structuredFailure: StructuredFailure | null;
}

// Invisible characters are removed before any check, and from the text returned. A baseline answer is the model's text; a
// structured one must follow its contract, or it becomes the fallback with the reason. Citations are only those of an
// "answered" one, among the ids that were sent: a baseline answer keeps an invented id in its text, and citationsValid says
// so without changing the status. null content means the model was not asked.
const readAnswer = (content: string | null, fragments: Fragment[], mode: AnswerMode, language: AnswerLanguage): AnswerReading => {
    const unchecked = { citations: [], citationsValid: null, structuredFailure: null };

    if (content === null) {
        return { status: "no_match", answer: INSUFFICIENT_EVIDENCE_ANSWERS[language], hiddenCharacters: 0, ...unchecked };
    }

    let answer: string;
    let hiddenCharacters: number;

    if (mode === "structured") {
        const reply = interpretStructuredAnswer(content, fragments, language);

        if (!reply.ok) {
            return { status: "insufficient_evidence", answer: INSUFFICIENT_EVIDENCE_ANSWERS[language], hiddenCharacters: 0, ...unchecked, structuredFailure: reply.failure };
        }

        answer = reply.answer;
        hiddenCharacters = reply.removed;
    } else {
        const filtered = filterPromptText(content);
        answer = filtered.text.trim();
        hiddenCharacters = filtered.removed;

        // nothing a person can read is no answer, like the empty one the wrapper refuses
        if (answer === "") {
            throw new MalformedModelAnswerError("Ollama returned no visible answer text");
        }
    }

    const status = decideAnswerStatus(fragments.filter((fragment) => fragment.retrieval === "match").length, answer);

    if (status !== "answered") {
        return { status, answer, hiddenCharacters, ...unchecked };
    }

    const sentIds = new Set(fragments.map((fragment) => fragment.id));
    // the citations are checked against the fragments' text as the model read it
    const readFragments = fragments.map((fragment) => ({ ...fragment, text: filterPromptText(fragment.text).text }));

    return {
        status,
        answer,
        hiddenCharacters,
        citations: extractCitationIds(answer).filter((id) => sentIds.has(id)),
        citationsValid: hasValidCitations(answer, readFragments),
        structuredFailure: null
    };
};

// Answers a question about one of the caller's documents, and stores the run. It is a search with a chat after it, and follows
// the same order: resolve, ready index, admission, the model's turn, retrieval, stored run. Before admission, so that they
// cost nothing and are the same every time: a question with no readable text is a 400, and so is a configuration whose largest
// possible prompt, with maxTokens, does not fit the model's context. One turn holds the embedding, the search and the chat.
// The question counts as soon as the embedding is done (or when the client hung up after the request was sent), whatever
// becomes of the chat. With no fragment found the model is not asked. No deadline is checked after the chat: its own timeout
// bounds it, and refusing a finished, counted answer would waste it. The question is embedded, hashed and counted as asked,
// and enters the prompt filtered.
export const askDocumentService = async (userId: string, documentId: string, input: AskDocumentInput, signal?: AbortSignal): Promise<AnswerRun> => {
    const started = performance.now();
    const deadline = createQuestionDeadline();

    const resolved = await resolveConfigurationService(userId, {
        ...(input.profileId === undefined ? {} : { profileId: input.profileId }),
        ...(input.overrides === undefined ? {} : { overrides: input.overrides })
    });
    const snapshot = toAnswerSnapshot(resolved.snapshot);
    const configurationText = toCanonicalJson(snapshot);
    const configurationHash = hashSnapshotText(configurationText);
    const { settings } = snapshot;
    const index = await findReadyIndexService(userId, documentId, settings);
    const filename = await getDocumentFilenameService(userId, index.documentId);

    if (filterPromptText(input.question).text.trim() === "") {
        throw new AppError(400, "The question has no readable text");
    }

    const prompt: PromptParts = { mode: settings.answerMode, language: settings.answerLanguage, question: input.question, source: filename };
    const { chunks, totalCharacters, chunkCount } = await getIndexTextStatsService(userId, index.id);
    const textRatio: IndexTextRatio = { embeddingTokens: index.embeddingTokens, totalCharacters, chunkCount };
    const worstCase = estimateWorstCasePromptTokens(prompt, { ...textRatio, chunks }, settings);

    if (!fitsContext(worstCase, settings.maxTokens)) {
        // the filename goes with every fragment, so a long one takes room too
        throw new AppError(400, `The configuration does not fit the model's context of ${ANSWER_NUM_CTX} tokens: the prompt may take ${worstCase} and maxTokens is ${settings.maxTokens}. Lower topK, neighborWindow, chunkSize or maxTokens, or upload the document with a shorter filename`);
    }

    const questionHash = hashQuestion(input.question);
    const ticket = await admitQuestionService(userId);

    try {
        const queued = performance.now();
        const maxWaitMs = deadline.timeLeft();

        // what runs when the turn comes
        const answerInTurn = async (): Promise<AnswerWork> => {
            ticket.started();
            const waitMs = elapsedSince(queued);
            const embeddingStarted = performance.now();
            const timeoutMs = modelCallTimeout(deadline);
            // as in a search: from here on the model works for the question, unless the signal was already aborted
            const requestSent = signal?.aborted !== true;
            let embedded: Awaited<ReturnType<typeof embedTextsService>>;

            try {
                embedded = await embedTextsService(settings.embeddingModel, [toQueryText(settings.retrievalMode, input.question)], { timeoutMs, signal });
            } catch (error) {
                if (requestSent && error instanceof RequestCancelledError) {
                    await recordQuestionUsageService(userId);
                }

                throw error;
            }

            const embeddingMs = elapsedSince(embeddingStarted);
            await recordQuestionUsageService(userId);

            const retrievalStarted = performance.now();
            const fragments = await findFragmentsService(userId, index.id, embedded.embeddings[0], {
                topK: settings.topK,
                minScore: settings.minScore,
                neighborWindow: settings.neighborWindow
            });
            const found = { waitMs, embeddingMs, embeddingTokens: embedded.promptTokens, fragments, retrievalMs: elapsedSince(retrievalStarted) };

            // nothing close enough, or the document or the index went meanwhile: the usual refusal then, as in a search
            if (fragments.length === 0) {
                await findReadyIndexService(userId, documentId, settings);
                return { ...found, chat: null };
            }

            return { ...found, chat: await askAboutFragments(settings, prompt, fragments, textRatio, deadline, signal) };
        };

        const { chat, fragments, ...work } = await runWithModelTurnService(answerInTurn, { maxWaitMs, signal });

        if (chat === null) {
            // with no chat to bound it, the rule of a search: a question out of time is a 504 and stores no run
            deadline.timeLeft();
        } else if (chat.result.promptTokens > chat.promptEstimate) {
            console.warn(`The chat counted ${chat.result.promptTokens} prompt tokens, more than the ${chat.promptEstimate} estimated`);
        }

        const reading = readAnswer(chat?.result.content ?? null, fragments, settings.answerMode, settings.answerLanguage);
        const timings: AnswerTimings = {
            waitMs: work.waitMs,
            embeddingMs: work.embeddingMs,
            retrievalMs: work.retrievalMs,
            chatMs: chat?.chatMs ?? null,
            totalMs: elapsedSince(started),
            model: {
                loadMs: chat?.result.loadMs ?? null,
                promptMs: chat?.result.promptMs ?? null,
                evalMs: chat?.result.evalMs ?? null
            }
        };
        const tokens = {
            embedding: work.embeddingTokens,
            chatPrompt: chat?.result.promptTokens ?? null,
            chatEval: chat?.result.evalTokens ?? null,
            chatPromptEstimate: chat?.promptEstimate ?? null
        };
        const finishReason = chat?.result.finishReason ?? null;
        const citationsText = JSON.stringify(reading.citations);

        const stored = await insertRun({
            userId,
            kind: "answer",
            status: reading.status,
            profileId: resolved.profileId,
            documentId: index.documentId,
            indexId: index.id,
            configurationText,
            configurationHash,
            questionHash,
            questionCharacters: input.question.length,
            fragmentsText: JSON.stringify(fragments.map(toStoredFragment)),
            embeddingTokens: work.embeddingTokens,
            timings,
            answer: chat === null ? { ...NO_ANSWER_COLUMNS, citationsText } : {
                chatPromptEstimate: tokens.chatPromptEstimate,
                chatPromptTokens: tokens.chatPrompt,
                chatEvalTokens: tokens.chatEval,
                chatMs: timings.chatMs,
                chatLoadMs: timings.model.loadMs,
                chatPromptMs: timings.model.promptMs,
                chatEvalMs: timings.model.evalMs,
                chatFinish: finishReason,
                answerCharacters: reading.answer.length,
                filteredCharacters: chat.filteredCharacters,
                citationsText,
                citationsValid: reading.citationsValid,
                structuredFailure: reading.structuredFailure
            }
        });

        return {
            id: stored.id,
            kind: "answer",
            status: reading.status,
            answer: reading.answer,
            answerHiddenCharacters: reading.hiddenCharacters,
            answerHasLinks: hasLinksOrMarkup(reading.answer),
            filteredCharacters: chat?.filteredCharacters ?? null,
            citations: reading.citations,
            citationsValid: reading.citationsValid,
            structuredFailure: reading.structuredFailure,
            finishReason,
            documentId: index.documentId,
            indexId: index.id,
            profileId: resolved.profileId,
            configuration: snapshot,
            configurationHash,
            // the stored text of each fragment, with how much of it the model did not read
            fragments: fragments.map((fragment, position) => ({ ...fragment, hiddenCharacters: chat?.hiddenByFragment[position] ?? 0 })),
            tokens,
            timings,
            createdAt: stored.createdAt.toISOString()
        };
    } finally {
        ticket.release();
    }
};
