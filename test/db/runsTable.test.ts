import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { closeTestPools, ownerPool, resetTestDatabase } from "./testDatabase.js";
import { sha256Of } from "../documentsFixtures.js";

// The runs table (layer 5, migration 009; widened by layer 6, migration 010): one row per question that was answered, the record of
// what ran and the count the daily limit of questions reads. Layer 5 stores retrieval runs, layer 6 adds answer runs with the chat's
// tokens, times and checks, and never any text. Everything is done as the owner, except what the API role may and may not do with
// it, which is done through the app's own pool on purpose.
const { pool } = await import("../../src/v1/config/db.config.js");

before(resetTestDatabase);

beforeEach(() => ownerPool.query("TRUNCATE users CASCADE"));

after(closeTestPools);

const HASH = sha256Of("some invented configuration");
const CONFIGURATION = JSON.stringify({
    kind: "retrieval",
    version: 1,
    settings: { chunkSize: 1000, embeddingModel: "qwen3-embedding:0.6b", retrievalMode: "vector", topK: 3, minScore: 0.3, neighborWindow: 1 }
});

interface Failure {
    code: string;
    message: string;
}

// what the database said when it refused the statement, or undefined when the statement worked
const failureOf = async (run: () => Promise<unknown>): Promise<Failure | undefined> => {
    try {
        await run();
        return undefined;
    } catch (error) {
        const details = error as { code?: string; message?: string };
        return { code: details.code ?? "not a database error", message: details.message ?? "" };
    }
};

const seedUser = async (email: string): Promise<string> => {
    const { rows } = await ownerPool.query<{ id: string }>("INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id", [email]);
    return rows[0].id;
};

// a complete, valid row for the user; every test changes the column it is about
const validRow = (userId: string): Record<string, unknown> => ({
    user_id: userId,
    kind: "retrieval",
    status: "matched",
    configuration: CONFIGURATION,
    configuration_hash: HASH,
    question_hash: HASH,
    question_characters: 20,
    fragments: "[]",
    embedding_tokens: 5,
    wait_ms: 0.5,
    embedding_ms: 40.25,
    retrieval_ms: 3.1,
    total_ms: 51.7
});

const insertRun = async (row: Record<string, unknown>, queryable: Pool = ownerPool): Promise<string> => {
    const names = Object.keys(row);
    const { rows } = await queryable.query<{ id: string }>(
        `INSERT INTO runs (${names.join(", ")}) VALUES (${names.map((name, index) => (["configuration", "fragments", "citations"].includes(name) ? `$${index + 1}::jsonb` : `$${index + 1}`)).join(", ")}) RETURNING id`,
        names.map((name) => row[name])
    );
    return rows[0].id;
};

const refusalOf = async (row: Record<string, unknown>): Promise<string | undefined> => (await failureOf(() => insertRun(row)))?.code;

const count = async (): Promise<number> => (await ownerPool.query<{ count: number }>("SELECT count(*)::int AS count FROM runs")).rows[0].count;

// the columns of each index of the table, in the order the index has them
const indexColumnsOf = async (table: string): Promise<string[][]> => {
    const { rows } = await ownerPool.query<{ columns: string[] }>(
        `SELECT array_agg(a.attname::text ORDER BY k.position) AS columns
         FROM pg_index i
         CROSS JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, position)
         JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
         WHERE i.indrelid = $1::regclass
         GROUP BY i.indexrelid`,
        [`public.${table}`]
    );
    return rows.map((row) => row.columns);
};

describe("the runs table: its shape", () => {
    it("has the planned columns, with these types, and only profile_id, document_id, index_id and the thirteen answer columns optional", async () => {
        const { rows } = await ownerPool.query(
            "SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'runs' ORDER BY column_name COLLATE \"C\""
        );

        assert.deepEqual(rows, [
            { column_name: "answer_characters", data_type: "integer", is_nullable: "YES" },
            { column_name: "chat_eval_ms", data_type: "double precision", is_nullable: "YES" },
            { column_name: "chat_eval_tokens", data_type: "integer", is_nullable: "YES" },
            { column_name: "chat_finish", data_type: "text", is_nullable: "YES" },
            { column_name: "chat_load_ms", data_type: "double precision", is_nullable: "YES" },
            { column_name: "chat_ms", data_type: "double precision", is_nullable: "YES" },
            { column_name: "chat_prompt_estimate", data_type: "integer", is_nullable: "YES" },
            { column_name: "chat_prompt_ms", data_type: "double precision", is_nullable: "YES" },
            { column_name: "chat_prompt_tokens", data_type: "integer", is_nullable: "YES" },
            { column_name: "citations", data_type: "jsonb", is_nullable: "YES" },
            { column_name: "citations_valid", data_type: "boolean", is_nullable: "YES" },
            { column_name: "configuration", data_type: "jsonb", is_nullable: "NO" },
            { column_name: "configuration_hash", data_type: "text", is_nullable: "NO" },
            { column_name: "created_at", data_type: "timestamp with time zone", is_nullable: "NO" },
            { column_name: "document_id", data_type: "uuid", is_nullable: "YES" },
            { column_name: "embedding_ms", data_type: "double precision", is_nullable: "NO" },
            { column_name: "embedding_tokens", data_type: "integer", is_nullable: "NO" },
            { column_name: "filtered_characters", data_type: "integer", is_nullable: "YES" },
            { column_name: "fragments", data_type: "jsonb", is_nullable: "NO" },
            { column_name: "id", data_type: "uuid", is_nullable: "NO" },
            { column_name: "index_id", data_type: "uuid", is_nullable: "YES" },
            { column_name: "kind", data_type: "text", is_nullable: "NO" },
            { column_name: "profile_id", data_type: "uuid", is_nullable: "YES" },
            { column_name: "question_characters", data_type: "integer", is_nullable: "NO" },
            { column_name: "question_hash", data_type: "text", is_nullable: "NO" },
            { column_name: "retrieval_ms", data_type: "double precision", is_nullable: "NO" },
            { column_name: "status", data_type: "text", is_nullable: "NO" },
            { column_name: "structured_failure", data_type: "text", is_nullable: "YES" },
            { column_name: "total_ms", data_type: "double precision", is_nullable: "NO" },
            { column_name: "user_id", data_type: "uuid", is_nullable: "NO" },
            { column_name: "wait_ms", data_type: "double precision", is_nullable: "NO" }
        ]);
    });

    it("defaults only the id (a generated UUID) and the creation time (now), and nothing else", async () => {
        const { rows } = await ownerPool.query<{ column_name: string; column_default: string | null }>(
            "SELECT column_name, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'runs' AND column_default IS NOT NULL ORDER BY column_name"
        );

        assert.deepEqual(rows.map((row) => row.column_name), ["created_at", "id"], "no other column has a default");
        assert.match(rows[0].column_default ?? "", /now\(\)/);
        assert.match(rows[1].column_default ?? "", /gen_random_uuid\(\)/);

        const userId = await seedUser("ana@example.com");
        const id = await insertRun(validRow(userId));
        const { rows: stored } = await ownerPool.query<{ id: string; created_at: Date }>("SELECT id, created_at FROM runs WHERE id = $1", [id]);

        assert.match(stored[0].id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
        assert.ok(Math.abs(Date.now() - stored[0].created_at.getTime()) < 60_000);
    });

    it("stores a valid row with no profile, document or index, and returns its numbers as they were written", async () => {
        const userId = await seedUser("ana@example.com");
        const id = await insertRun(validRow(userId));

        const { rows } = await ownerPool.query("SELECT profile_id, document_id, index_id, embedding_tokens, wait_ms, embedding_ms, retrieval_ms, total_ms, configuration FROM runs WHERE id = $1", [id]);

        assert.deepEqual(rows[0], {
            profile_id: null, document_id: null, index_id: null, embedding_tokens: 5, wait_ms: 0.5, embedding_ms: 40.25, retrieval_ms: 3.1, total_ms: 51.7, configuration: JSON.parse(CONFIGURATION)
        });
    });

    it("has the five indexes: user and creation time, configuration hash, profile, document and index", async () => {
        const indexes = (await indexColumnsOf("runs")).map((columns) => columns.join(","));

        for (const expected of ["user_id,created_at", "configuration_hash", "profile_id", "document_id", "index_id"]) {
            assert.ok(indexes.includes(expected), `an index on ${expected}; the table has ${JSON.stringify(indexes)}`);
        }
    });

    it("refuses a row of a user that does not exist (23503)", async () => {
        assert.equal(await refusalOf(validRow(randomUUID())), "23503");
    });
});

describe("the runs table: what its CHECKs refuse", () => {
    it("refuses a kind that is not retrieval or answer, and on a retrieval run a status that is not matched or no_match (23514), and accepts both statuses", async () => {
        const userId = await seedUser("ana@example.com");

        for (const kind of ["summary", "Retrieval", "", "retrieval "]) {
            assert.equal(await refusalOf({ ...validRow(userId), kind, configuration: CONFIGURATION.replace("\"retrieval\"", JSON.stringify(kind)) }), "23514", `kind ${JSON.stringify(kind)}`);
        }

        for (const status of ["error", "Matched", "", "answered"]) {
            assert.equal(await refusalOf({ ...validRow(userId), status }), "23514", `status ${JSON.stringify(status)}`);
        }

        assert.equal(await refusalOf({ ...validRow(userId), status: "matched" }), undefined);
        assert.equal(await refusalOf({ ...validRow(userId), status: "no_match" }), undefined);
        assert.equal(await count(), 2, "only the two valid rows were stored");
    });

    it("refuses a configuration hash and a question hash that are not 64 lowercase hexadecimal digits (23514), and accepts a real SHA-256", async () => {
        const userId = await seedUser("ana@example.com");
        const refused: Record<string, string> = {
            "empty": "",
            "63 digits": HASH.slice(1),
            "65 digits": `${HASH}0`,
            "upper case": HASH.toUpperCase(),
            "not hexadecimal": `${HASH.slice(0, 63)}g`,
            "with spaces around": ` ${HASH.slice(2)} `
        };

        for (const column of ["configuration_hash", "question_hash"]) {
            for (const [label, hash] of Object.entries(refused)) {
                assert.equal(await refusalOf({ ...validRow(userId), [column]: hash }), "23514", `${column}: ${label}`);
            }
        }

        assert.equal(await refusalOf({ ...validRow(userId), configuration_hash: HASH, question_hash: sha256Of("another") }), undefined);
    });

    it("refuses fragments that are not a JSON array (23514), and accepts an empty array and a list of fragments", async () => {
        const userId = await seedUser("ana@example.com");

        for (const fragments of ["{}", "\"text\"", "null", "5", "{\"chunkIndex\": 1}"]) {
            assert.equal(await refusalOf({ ...validRow(userId), fragments }), "23514", fragments);
        }

        assert.equal(await refusalOf({ ...validRow(userId), fragments: "[]" }), undefined);
        assert.equal(await refusalOf({ ...validRow(userId), fragments: "[{\"chunkIndex\": 3, \"retrieval\": \"match\", \"score\": 0.7}, {\"chunkIndex\": 2, \"retrieval\": \"neighbor\"}]" }), undefined);
    });

    it("refuses a configuration that is not a JSON object (23514)", async () => {
        const userId = await seedUser("ana@example.com");

        for (const configuration of ["[]", "\"retrieval\"", "null", "5"]) {
            assert.equal(await refusalOf({ ...validRow(userId), configuration }), "23514", configuration);
        }
    });

    it("refuses a configuration whose kind is not the row's kind (23514)", async () => {
        const userId = await seedUser("ana@example.com");

        assert.equal(await refusalOf({ ...validRow(userId), configuration: JSON.stringify({ kind: "answer", version: 1, settings: {} }) }), "23514", "another kind inside");
        assert.equal(await refusalOf({ ...validRow(userId), configuration: JSON.stringify({ kind: 1, version: 1, settings: {} }) }), "23514", "a kind that is not text");
        assert.equal(await refusalOf({ ...validRow(userId), configuration: CONFIGURATION }), undefined, "the matching one is stored");
    });

    // Added to the plan: a CHECK that compares configuration ->> 'kind' with kind is satisfied when the key is missing, because a
    // comparison with NULL is NULL and a CHECK lets NULL through. A configuration with no kind is not one "whose kind is the row's".
    it("refuses a configuration that has no kind at all (23514)", async () => {
        const userId = await seedUser("ana@example.com");

        assert.equal(await refusalOf({ ...validRow(userId), configuration: JSON.stringify({ version: 1, settings: {} }) }), "23514", "no kind key");
        assert.equal(await refusalOf({ ...validRow(userId), configuration: "{}" }), "23514", "an empty object");
        assert.equal(await count(), 0);
    });

    it("refuses a negative time, NaN, and a time over an hour (23514), in each of the four time columns, and accepts the ends of the range", async () => {
        const userId = await seedUser("ana@example.com");

        for (const column of ["wait_ms", "embedding_ms", "retrieval_ms", "total_ms"]) {
            for (const value of [-0.01, -1, "NaN", 3_600_000.01, 3_600_001, "Infinity", "-Infinity"]) {
                assert.equal(await refusalOf({ ...validRow(userId), [column]: value }), "23514", `${column} = ${String(value)}`);
            }

            assert.equal(await refusalOf({ ...validRow(userId), [column]: 0 }), undefined, `${column} = 0`);
            assert.equal(await refusalOf({ ...validRow(userId), [column]: 3_600_000 }), undefined, `${column} = 3600000`);
        }
    });

    it("refuses a question of 0 or more than 1000 characters (23514), and accepts 1 and 1000", async () => {
        const userId = await seedUser("ana@example.com");

        for (const characters of [0, -1, 1001, 5000]) {
            assert.equal(await refusalOf({ ...validRow(userId), question_characters: characters }), "23514", String(characters));
        }

        assert.equal(await refusalOf({ ...validRow(userId), question_characters: 1 }), undefined);
        assert.equal(await refusalOf({ ...validRow(userId), question_characters: 1000 }), undefined);
    });

    it("refuses a negative number of embedding tokens (23514), and accepts 0", async () => {
        const userId = await seedUser("ana@example.com");

        assert.equal(await refusalOf({ ...validRow(userId), embedding_tokens: -1 }), "23514");
        assert.equal(await refusalOf({ ...validRow(userId), embedding_tokens: 0 }), undefined);
    });
});

// ---- Answer runs (layer 6, migration 010) ----

const ANSWER_SETTINGS = {
    chunkSize: 1000, embeddingModel: "qwen3-embedding:0.6b", retrievalMode: "vector", topK: 3, minScore: 0.3, neighborWindow: 1,
    smallModel: "qwen3.5:4b", temperature: 0, maxTokens: 1024, answerLanguage: "en", answerMode: "baseline"
};
const FIXED = { numCtx: 8192, seed: 42, think: false, promptId: "answer-prompt-v1" };

const answerConfiguration = (answerMode = "baseline"): string =>
    JSON.stringify({ kind: "answer", version: 1, settings: { ...ANSWER_SETTINGS, answerMode }, fixed: FIXED });

// what a run that asked the chat holds, whether it was answered or not: none of these may be NULL on it
const CHAT_VALUES: Record<string, unknown> = {
    chat_prompt_estimate: 900,
    chat_prompt_tokens: 812,
    chat_eval_tokens: 25,
    chat_ms: 1250.5,
    chat_load_ms: 5,
    chat_prompt_ms: 200.25,
    chat_eval_ms: 900,
    chat_finish: "stop",
    answer_characters: 48,
    filtered_characters: 0
};
const CHAT_COLUMNS = Object.keys(CHAT_VALUES);

// a value each of the thirteen new columns accepts on some row
const ANSWER_VALUES: Record<string, unknown> = { ...CHAT_VALUES, citations: "[\"F1\"]", citations_valid: true, structured_failure: "invalid_json" };
const ANSWER_COLUMNS = Object.keys(ANSWER_VALUES);

type AnswerStatusName = "answered" | "insufficient_evidence" | "no_match";

// a complete, valid answer row of the status
const answerRow = (userId: string, status: AnswerStatusName, answerMode = "baseline"): Record<string, unknown> => ({
    ...validRow(userId),
    kind: "answer",
    status,
    configuration: answerConfiguration(answerMode),
    ...(status === "no_match"
        ? { citations: "[]" }
        : { ...CHAT_VALUES, citations: status === "answered" ? "[\"F1\",\"F2\"]" : "[]", citations_valid: status === "answered" ? true : null })
});

const constraintOf = async (row: Record<string, unknown>): Promise<string | undefined> => {
    try {
        await insertRun(row);
        return undefined;
    } catch (error) {
        const details = error as { code?: string; constraint?: string; message?: string };
        return details.code === "23514" ? details.constraint : `${details.code}: ${details.message}`;
    }
};

describe("the runs table: the answer runs it accepts", () => {
    it("accepts an answered run and an insufficient_evidence run with every chat column, and gives the values back", async () => {
        const userId = await seedUser("ana@example.com");

        const answered = await insertRun(answerRow(userId, "answered"));
        await insertRun(answerRow(userId, "insufficient_evidence"));

        const { rows } = await ownerPool.query(`SELECT ${ANSWER_COLUMNS.join(", ")} FROM runs WHERE id = $1`, [answered]);
        assert.deepEqual(rows[0], { ...CHAT_VALUES, citations: ["F1", "F2"], citations_valid: true, structured_failure: null });
        assert.equal(await count(), 2);
    });

    it("accepts an answered run whose citations are not valid and whose chat stopped at the token limit", async () => {
        const userId = await seedUser("ana@example.com");

        assert.equal(await refusalOf({ ...answerRow(userId, "answered"), citations: "[]", citations_valid: false, chat_finish: "length" }), undefined);
    });

    it("accepts an answer no_match run with the chat columns NULL and citations []", async () => {
        const userId = await seedUser("ana@example.com");

        for (const answerMode of ["baseline", "structured"]) {
            const id = await insertRun(answerRow(userId, "no_match", answerMode));
            const { rows } = await ownerPool.query<Record<string, unknown>>(`SELECT ${ANSWER_COLUMNS.join(", ")} FROM runs WHERE id = $1`, [id]);

            assert.deepEqual(rows[0], { ...Object.fromEntries(ANSWER_COLUMNS.map((column) => [column, null])), citations: [] });
        }
    });

    it("accepts each of the four reasons of a structured failure on an insufficient_evidence run of a structured configuration, and none at all", async () => {
        const userId = await seedUser("ana@example.com");

        for (const reason of ["invalid_json", "invalid_shape", "empty_answer", "invalid_citations", null]) {
            assert.equal(await refusalOf({ ...answerRow(userId, "insufficient_evidence", "structured"), structured_failure: reason }), undefined, String(reason));
        }
    });

    it("lets the API role insert and read an answer run, the way the answer route does", async () => {
        const userId = await seedUser("ana@example.com");

        const id = await insertRun(answerRow(userId, "answered"), pool);
        const { rows } = await pool.query<{ kind: string; status: string; chat_finish: string }>("SELECT kind, status, chat_finish FROM runs WHERE id = $1", [id]);

        assert.deepEqual(rows, [{ kind: "answer", status: "answered", chat_finish: "stop" }]);
    });
});

describe("the runs table: what it refuses of an answer run", () => {
    it("refuses an answer run with none of the answer columns, by runs_answer_columns_check: kind answer and its status are allowed", async () => {
        const userId = await seedUser("ana@example.com");
        const bare = { ...validRow(userId), kind: "answer", status: "no_match", configuration: answerConfiguration() };

        assert.equal(await constraintOf(bare), "runs_answer_columns_check");
    });

    it("refuses kind answer with status matched, and kind retrieval with status answered or insufficient_evidence (23514)", async () => {
        const userId = await seedUser("ana@example.com");

        for (const status of ["answered", "insufficient_evidence", "no_match"] as const) {
            assert.equal(await refusalOf(answerRow(userId, status)), undefined, `answer ${status} is stored`);
        }

        assert.equal(await refusalOf({ ...answerRow(userId, "answered"), status: "matched" }), "23514", "answer matched");
        assert.equal(await refusalOf({ ...answerRow(userId, "no_match"), status: "matched" }), "23514", "answer matched, with no chat");
        assert.equal(await refusalOf({ ...validRow(userId), status: "answered" }), "23514", "retrieval answered");
        assert.equal(await refusalOf({ ...validRow(userId), status: "insufficient_evidence" }), "23514", "retrieval insufficient_evidence");
        assert.equal(await count(), 3);
    });

    // a row that is wrong in its status only: the other checks take it, so the status check is what refuses it
    it("refuses an answer run with status matched by runs_status_check, on a row every other check accepts", async () => {
        const userId = await seedUser("ana@example.com");

        assert.equal(await constraintOf({ ...answerRow(userId, "insufficient_evidence"), status: "matched" }), "runs_status_check");
        assert.equal(await count(), 0);
    });

    // no row can break runs_kind_check alone (status and columns are checked by kind), so its definition is read
    it("defines runs_kind_check as the kinds retrieval and answer and no other", async () => {
        const { rows } = await ownerPool.query<{ definition: string }>(
            "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'public.runs'::regclass AND conname = 'runs_kind_check'"
        );

        assert.equal(rows.length, 1);
        assert.match(rows[0].definition, /^CHECK \(\(kind = ANY \(ARRAY\[/);
        assert.deepEqual([...rows[0].definition.matchAll(/'([^']*)'/g)].map((match) => match[1]), ["retrieval", "answer"]);
    });

    for (const status of ["answered", "insufficient_evidence"] as const) {
        for (const column of [...CHAT_COLUMNS, "citations"]) {
            it(`refuses an ${status} run whose ${column} is NULL (23514)`, async () => {
                const userId = await seedUser("ana@example.com");

                assert.equal(await refusalOf(answerRow(userId, status)), undefined, "the complete row is stored");
                assert.equal(await refusalOf({ ...answerRow(userId, status), [column]: null }), "23514");
                assert.equal(await count(), 1);
            });
        }
    }

    for (const column of [...CHAT_COLUMNS, "citations_valid", "structured_failure"]) {
        it(`refuses an answer no_match run with ${column} set (23514)`, async () => {
            const userId = await seedUser("ana@example.com");

            assert.equal(await refusalOf(answerRow(userId, "no_match", "structured")), undefined, "the empty row is stored");
            assert.equal(await refusalOf({ ...answerRow(userId, "no_match", "structured"), [column]: ANSWER_VALUES[column] }), "23514");
            assert.equal(await count(), 1);
        });
    }

    it("refuses an answer no_match run with citations in the list, or with no list at all (23514)", async () => {
        const userId = await seedUser("ana@example.com");

        assert.equal(await refusalOf(answerRow(userId, "no_match")), undefined);
        assert.equal(await refusalOf({ ...answerRow(userId, "no_match"), citations: "[\"F1\"]" }), "23514", "a citation");
        assert.equal(await refusalOf({ ...answerRow(userId, "no_match"), citations: null }), "23514", "NULL");
        assert.equal(await count(), 1);
    });

    for (const column of ANSWER_COLUMNS) {
        it(`refuses a retrieval run with ${column} set (23514)`, async () => {
            const userId = await seedUser("ana@example.com");

            assert.equal(await refusalOf({ ...validRow(userId), [column]: null }), undefined, "with the column NULL it is stored");

            for (const status of ["matched", "no_match"]) {
                assert.equal(await refusalOf({ ...validRow(userId), status, [column]: ANSWER_VALUES[column] }), "23514", status);
            }

            assert.equal(await count(), 1);
        });
    }

    it("refuses an answer run whose configuration has no fixed, and a retrieval run whose configuration has one (23514)", async () => {
        const userId = await seedUser("ana@example.com");
        const withoutFixed = JSON.stringify({ kind: "answer", version: 1, settings: ANSWER_SETTINGS });
        const retrievalWithFixed = JSON.stringify({ ...(JSON.parse(CONFIGURATION) as object), fixed: FIXED });

        for (const status of ["answered", "insufficient_evidence", "no_match"] as const) {
            assert.equal(await refusalOf({ ...answerRow(userId, status), configuration: withoutFixed }), "23514", `answer ${status} without fixed`);
        }

        assert.equal(await refusalOf({ ...validRow(userId), configuration: retrievalWithFixed }), "23514", "retrieval with fixed");
        assert.equal(await refusalOf(answerRow(userId, "answered")), undefined);
        assert.equal(await refusalOf(validRow(userId)), undefined);
        assert.equal(await count(), 2);
    });

    it("refuses citations_valid NULL on an answered run, and set on an insufficient_evidence or no_match run (23514)", async () => {
        const userId = await seedUser("ana@example.com");

        assert.equal(await refusalOf(answerRow(userId, "answered")), undefined);
        assert.equal(await refusalOf({ ...answerRow(userId, "answered"), citations_valid: null }), "23514", "answered, NULL");

        for (const value of [true, false]) {
            assert.equal(await refusalOf({ ...answerRow(userId, "insufficient_evidence"), citations_valid: value }), "23514", `insufficient_evidence, ${value}`);
            assert.equal(await refusalOf({ ...answerRow(userId, "no_match"), citations_valid: value }), "23514", `no_match, ${value}`);
        }

        assert.equal(await count(), 1);
    });

    it("refuses structured_failure on a baseline run and on an answered run of a structured configuration (23514)", async () => {
        const userId = await seedUser("ana@example.com");

        assert.equal(await refusalOf(answerRow(userId, "insufficient_evidence", "structured")), undefined);

        for (const reason of ["invalid_json", "invalid_shape", "empty_answer", "invalid_citations"]) {
            assert.equal(await refusalOf({ ...answerRow(userId, "insufficient_evidence", "baseline"), structured_failure: reason }), "23514", `baseline, ${reason}`);
            assert.equal(await refusalOf({ ...answerRow(userId, "answered", "structured"), structured_failure: reason }), "23514", `answered, ${reason}`);
        }

        assert.equal(await count(), 1);
    });

    // the CHECK's NULL trap: configuration -> 'settings' ->> 'answerMode' is NULL when the key is missing, a comparison with NULL is
    // NULL, and a CHECK lets NULL through
    it("refuses structured_failure on a configuration with no answerMode, no settings, or a settings that is not an object (23514)", async () => {
        const userId = await seedUser("ana@example.com");
        const withoutMode: Record<string, unknown> = { ...ANSWER_SETTINGS };
        delete withoutMode.answerMode;
        const configurations: Record<string, object> = {
            "no answerMode": { kind: "answer", version: 1, settings: withoutMode, fixed: FIXED },
            "answerMode null": { kind: "answer", version: 1, settings: { ...ANSWER_SETTINGS, answerMode: null }, fixed: FIXED },
            "no settings": { kind: "answer", version: 1, fixed: FIXED },
            "settings a text": { kind: "answer", version: 1, settings: "structured", fixed: FIXED }
        };

        assert.equal(await refusalOf({ ...answerRow(userId, "insufficient_evidence", "structured"), structured_failure: "invalid_json" }), undefined, "the control");

        for (const [label, configuration] of Object.entries(configurations)) {
            assert.equal(await refusalOf({ ...answerRow(userId, "insufficient_evidence"), configuration: JSON.stringify(configuration), structured_failure: "invalid_json" }), "23514", label);
        }

        assert.equal(await count(), 1);
    });

    it("refuses negative tokens and character counts (23514), and accepts 0", async () => {
        const userId = await seedUser("ana@example.com");
        const columns = ["chat_prompt_estimate", "chat_prompt_tokens", "chat_eval_tokens", "answer_characters", "filtered_characters"];

        for (const column of columns) {
            assert.equal(await refusalOf({ ...answerRow(userId, "answered"), [column]: -1 }), "23514", `${column} = -1`);
            assert.equal(await refusalOf({ ...answerRow(userId, "answered"), [column]: 0 }), undefined, `${column} = 0`);
        }
    });

    it("refuses a negative chat time, NaN, and a time over an hour (23514), in each of the four chat times, and accepts the ends of the range", async () => {
        const userId = await seedUser("ana@example.com");

        for (const column of ["chat_ms", "chat_load_ms", "chat_prompt_ms", "chat_eval_ms"]) {
            for (const value of [-0.01, "NaN", 3_600_000.01, "Infinity", "-Infinity"]) {
                assert.equal(await refusalOf({ ...answerRow(userId, "answered"), [column]: value }), "23514", `${column} = ${String(value)}`);
            }

            assert.equal(await refusalOf({ ...answerRow(userId, "answered"), [column]: 0 }), undefined, `${column} = 0`);
            assert.equal(await refusalOf({ ...answerRow(userId, "answered"), [column]: 3_600_000 }), undefined, `${column} = 3600000`);
        }
    });

    it("refuses an unknown chat_finish or structured_failure (23514)", async () => {
        const userId = await seedUser("ana@example.com");

        for (const finish of ["load", "Stop", "", "stop "]) {
            assert.equal(await refusalOf({ ...answerRow(userId, "answered"), chat_finish: finish }), "23514", `chat_finish ${JSON.stringify(finish)}`);
        }

        for (const reason of ["other", "", "Invalid_json", "the reply was not JSON"]) {
            assert.equal(await refusalOf({ ...answerRow(userId, "insufficient_evidence", "structured"), structured_failure: reason }), "23514", `structured_failure ${JSON.stringify(reason)}`);
        }

        assert.equal(await refusalOf(answerRow(userId, "answered")), undefined);
        assert.equal(await count(), 1);
    });

    it("refuses citations that are not an array (23514)", async () => {
        const userId = await seedUser("ana@example.com");

        for (const citations of ["{}", "\"F1\"", "null", "1", "{\"0\":\"F1\"}"]) {
            assert.equal(await refusalOf({ ...answerRow(userId, "answered"), citations }), "23514", citations);
        }

        assert.equal(await refusalOf(answerRow(userId, "answered")), undefined);
        assert.equal(await count(), 1);
    });

    it("refuses the API role every UPDATE of the thirteen answer columns (42501), and the row is unchanged", async () => {
        const userId = await seedUser("ana@example.com");
        const id = await insertRun(answerRow(userId, "answered"));
        const read = async () => (await ownerPool.query("SELECT * FROM runs WHERE id = $1", [id])).rows;
        const before = await read();

        assert.equal(ANSWER_COLUMNS.length, 13);

        for (const column of ANSWER_COLUMNS) {
            assert.equal((await failureOf(() => pool.query(`UPDATE runs SET ${column} = ${column} WHERE id = $1`, [id])))?.code, "42501", column);
        }

        assert.deepEqual(await read(), before);
    });
});

describe("the runs table: what the API role may do with it", () => {
    it("may insert and read a run, the way the search does, and the profile, document and index it names are kept as written", async () => {
        const userId = await seedUser("ana@example.com");
        const { rows: documents } = await ownerPool.query<{ id: string }>(
            "INSERT INTO documents (user_id, filename, text, character_count, content_hash) VALUES ($1, 'a.txt', 'abc', 3, $2) RETURNING id",
            [userId, sha256Of("abc")]
        );
        const { rows: indexes } = await ownerPool.query<{ id: string }>(
            "INSERT INTO document_indexes (document_id, chunk_size, embedding_model, chunk_count) VALUES ($1, 1000, 'qwen3-embedding:0.6b', 1) RETURNING id",
            [documents[0].id]
        );

        const id = await insertRun({ ...validRow(userId), document_id: documents[0].id, index_id: indexes[0].id }, pool);
        const { rows } = await pool.query<{ document_id: string; index_id: string; status: string }>("SELECT document_id, index_id, status FROM runs WHERE id = $1", [id]);

        assert.deepEqual(rows, [{ document_id: documents[0].id, index_id: indexes[0].id, status: "matched" }]);
    });

    it("is refused every UPDATE and DELETE (42501), also of one column set to itself, so a run cannot be rewritten or given back, and the row is unchanged", async () => {
        const userId = await seedUser("ana@example.com");
        const id = await insertRun(validRow(userId));
        const read = async () => (await ownerPool.query("SELECT * FROM runs WHERE id = $1", [id])).rows;
        const before = await read();
        const statements: Record<string, string> = {
            "UPDATE of the status": `UPDATE runs SET status = 'no_match' WHERE id = '${id}'`,
            "UPDATE of the creation time (the day's count)": `UPDATE runs SET created_at = now() - interval '2 days' WHERE id = '${id}'`,
            "UPDATE of the owner": `UPDATE runs SET user_id = '${randomUUID()}' WHERE id = '${id}'`,
            "UPDATE of fragments": `UPDATE runs SET fragments = '[]'::jsonb WHERE id = '${id}'`,
            "UPDATE of a column set to itself": `UPDATE runs SET status = status WHERE id = '${id}'`,
            "UPDATE of every row": "UPDATE runs SET total_ms = 0",
            "DELETE of one run": `DELETE FROM runs WHERE id = '${id}'`,
            "DELETE of every run": "DELETE FROM runs"
        };

        for (const [label, statement] of Object.entries(statements)) {
            assert.equal((await failureOf(() => pool.query(statement)))?.code, "42501", label);
        }

        assert.deepEqual(await read(), before, "the row is as it was written");
    });

    it("holds exactly SELECT and INSERT on the table, and no right to UPDATE any column of it", async () => {
        const holds = async (privilege: string): Promise<boolean> =>
            (await ownerPool.query<{ held: boolean }>("SELECT has_table_privilege('rag_lab_api', 'public.runs', $1) AS held", [privilege])).rows[0].held;
        const canUpdate = async (column: string): Promise<boolean> =>
            (await ownerPool.query<{ held: boolean }>("SELECT has_column_privilege('rag_lab_api', 'public.runs', $1, 'UPDATE') AS held", [column])).rows[0].held;

        assert.equal(await holds("SELECT"), true);
        assert.equal(await holds("INSERT"), true);

        for (const privilege of ["UPDATE", "DELETE", "TRUNCATE"]) {
            assert.equal(await holds(privilege), false, privilege);
        }

        const { rows } = await ownerPool.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'runs'");

        for (const { column_name: column } of rows) {
            assert.equal(await canUpdate(column), false, `UPDATE of ${column}`);
        }
    });
});

// The count of the day's questions (round 2, finding F6): one row of question_usage for every embedding that was done for a question,
// written whether or not the run was stored afterwards (a client that hangs up during the embedding still used the model). Like
// index_build_usage (migration 008): written once and only ever counted, and it goes with its user. It is part of migration 009,
// which was not merged yet, so there is no migration of its own.
describe("the question_usage table", () => {
    const usageCount = async (): Promise<number> => (await ownerPool.query<{ count: number }>("SELECT count(*)::int AS count FROM question_usage")).rows[0].count;

    it("has an identity id, the user and the time, and defaults the time to now", async () => {
        const { rows } = await ownerPool.query(
            "SELECT column_name, data_type, is_nullable, is_identity, identity_generation FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'question_usage' ORDER BY column_name"
        );

        assert.deepEqual(rows, [
            { column_name: "id", data_type: "bigint", is_nullable: "NO", is_identity: "YES", identity_generation: "ALWAYS" },
            { column_name: "used_at", data_type: "timestamp with time zone", is_nullable: "NO", is_identity: "NO", identity_generation: null },
            { column_name: "user_id", data_type: "uuid", is_nullable: "NO", is_identity: "NO", identity_generation: null }
        ]);

        const userId = await seedUser("ana@example.com");
        await ownerPool.query("INSERT INTO question_usage (user_id) VALUES ($1)", [userId]);
        const { rows: stored } = await ownerPool.query<{ used_at: Date }>("SELECT used_at FROM question_usage");

        assert.ok(Math.abs(Date.now() - stored[0].used_at.getTime()) < 60_000, "used_at is now");
    });

    it("has an index on the user and the time: the foreign key's, and the daily count's", async () => {
        const indexes = (await indexColumnsOf("question_usage")).map((columns) => columns.join(","));

        assert.ok(indexes.includes("user_id,used_at"), `an index on user_id, used_at; the table has ${JSON.stringify(indexes)}`);
    });

    it("refuses a row of a user that does not exist (23503), and removes the rows of a user, and only theirs, when the user is deleted", async () => {
        assert.equal((await failureOf(() => ownerPool.query("INSERT INTO question_usage (user_id) VALUES ($1)", [randomUUID()])))?.code, "23503");

        const ana = await seedUser("ana@example.com");
        const bob = await seedUser("bob@example.com");
        await ownerPool.query("INSERT INTO question_usage (user_id) VALUES ($1), ($1), ($2)", [ana, bob]);

        await ownerPool.query("DELETE FROM users WHERE id = $1", [ana]);

        assert.equal(await usageCount(), 1);
        assert.equal((await ownerPool.query("SELECT 1 FROM question_usage WHERE user_id = $1", [bob])).rowCount, 1, "bob's row is still there");
    });

    it("lets the API role insert and read it, the way the search does", async () => {
        const userId = await seedUser("ana@example.com");

        await pool.query("INSERT INTO question_usage (user_id) VALUES ($1)", [userId]);
        const { rows } = await pool.query<{ count: number }>("SELECT count(*)::int AS count FROM question_usage WHERE user_id = $1 AND used_at > now() - interval '24 hours'", [userId]);

        assert.equal(rows[0].count, 1);
    });

    it("is refused every UPDATE and DELETE by the API role (42501), so a question cannot be given back and the day's count cannot be rewritten, and the row is unchanged", async () => {
        const userId = await seedUser("ana@example.com");
        await ownerPool.query("INSERT INTO question_usage (user_id) VALUES ($1)", [userId]);
        const read = async () => (await ownerPool.query("SELECT * FROM question_usage")).rows;
        const before = await read();
        const statements: Record<string, string> = {
            "UPDATE of the time (the day's count)": "UPDATE question_usage SET used_at = now() - interval '2 days'",
            "UPDATE of the owner": `UPDATE question_usage SET user_id = '${randomUUID()}'`,
            "UPDATE of a column set to itself": "UPDATE question_usage SET user_id = user_id",
            "DELETE of one user's rows": `DELETE FROM question_usage WHERE user_id = '${userId}'`,
            "DELETE of every row": "DELETE FROM question_usage"
        };

        assert.equal(before.length, 1);

        for (const [label, statement] of Object.entries(statements)) {
            assert.equal((await failureOf(() => pool.query(statement)))?.code, "42501", label);
        }

        assert.deepEqual(await read(), before, "the row is as it was written");
    });
});

// The foreign keys of a run set to NULL when what they point at goes: a run is a record and the day's count, and it stays. The
// delete is made by the API role, which has no UPDATE on runs: the action of a foreign key runs with the rights of the table's owner.
describe("the runs table: what happens to a run when what it names is deleted", () => {
    // a user with a profile, a document and an index, and one run that names all three
    const seedEverything = async (email: string) => {
        const userId = await seedUser(email);
        const { rows: profiles } = await ownerPool.query<{ id: string }>("INSERT INTO profiles (user_id, name, version, settings) VALUES ($1, 'Mine', 1, '{}'::jsonb) RETURNING id", [userId]);
        const { rows: documents } = await ownerPool.query<{ id: string }>(
            "INSERT INTO documents (user_id, filename, text, character_count, content_hash) VALUES ($1, 'a.txt', $2, 3, $3) RETURNING id",
            [userId, `abc ${email}`, sha256Of(`abc ${email}`)]
        );
        const { rows: indexes } = await ownerPool.query<{ id: string }>(
            "INSERT INTO document_indexes (document_id, chunk_size, embedding_model, chunk_count) VALUES ($1, 1000, 'qwen3-embedding:0.6b', 1) RETURNING id",
            [documents[0].id]
        );
        const runId = await insertRun({ ...validRow(userId), profile_id: profiles[0].id, document_id: documents[0].id, index_id: indexes[0].id });

        return { userId, profileId: profiles[0].id, documentId: documents[0].id, indexId: indexes[0].id, runId };
    };

    const readLinks = async (runId: string) =>
        (await ownerPool.query<{ profile_id: string | null; document_id: string | null; index_id: string | null }>("SELECT profile_id, document_id, index_id FROM runs WHERE id = $1", [runId])).rows;

    it("sets profile_id to NULL when the API role deletes the profile, and keeps the document and the index", async () => {
        const ana = await seedEverything("ana@example.com");

        await pool.query("DELETE FROM profiles WHERE id = $1", [ana.profileId]);

        assert.deepEqual(await readLinks(ana.runId), [{ profile_id: null, document_id: ana.documentId, index_id: ana.indexId }]);
    });

    it("sets index_id to NULL when the API role deletes the index, and keeps the document and the profile", async () => {
        const ana = await seedEverything("ana@example.com");

        await pool.query("DELETE FROM document_indexes WHERE id = $1", [ana.indexId]);

        assert.deepEqual(await readLinks(ana.runId), [{ profile_id: ana.profileId, document_id: ana.documentId, index_id: null }]);
    });

    it("sets document_id to NULL, and index_id too (the index goes with its document), when the API role deletes the document", async () => {
        const ana = await seedEverything("ana@example.com");

        await pool.query("DELETE FROM documents WHERE id = $1", [ana.documentId]);

        assert.deepEqual(await readLinks(ana.runId), [{ profile_id: ana.profileId, document_id: null, index_id: null }]);
    });

    it("keeps the run itself in every one of those cases: it is still counted", async () => {
        const ana = await seedEverything("ana@example.com");

        await pool.query("DELETE FROM profiles WHERE id = $1", [ana.profileId]);
        await pool.query("DELETE FROM documents WHERE id = $1", [ana.documentId]);

        assert.equal(await count(), 1);
    });

    it("removes the runs of a user, and only theirs, when the user is deleted", async () => {
        const ana = await seedEverything("ana@example.com");
        const bob = await seedEverything("bob@example.com");

        await ownerPool.query("DELETE FROM users WHERE id = $1", [ana.userId]);

        assert.equal(await count(), 1);
        assert.deepEqual((await readLinks(bob.runId)).length, 1, "bob's run is still there");
        assert.equal((await ownerPool.query("SELECT 1 FROM runs WHERE user_id = $1", [ana.userId])).rowCount, 0);
    });
});
