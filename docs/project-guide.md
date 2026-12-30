# Project guide

How RAG Lab is built and why. [design.md](design.md) is the source of truth for what the project is and how the agents work; this guide describes the code as it is, section by section, and records each decision taken while building it. The API contract is in [api/](api/). Every decision sits in a box that starts with **Decision:**.

## 1. Origin and goal

RAG Lab is a RAG API built by a team of Claude Code agents: two local models and a router answer questions about uploaded documents, every question is measured (accuracy, latency, tokens), and each signed-in user changes the configuration in a playground to see how precision and token use respond. It reuses the architecture and the evaluated settings of RAG Web (the deployed RAG API) and the evaluation harness of RAG1 (the original command-line app); see design section 1.

The work goes in layers, in the order of [design section 13](design.md#13-build-order). Layer 1, Foundations, is built: the app, the health check, the migrations, the middlewares and the test setup. Layer 2, Accounts and authentication, is built on top of it (section 6): accounts created by an admin, login and logout, tokens that can be revoked, the low-privilege database role of the API and the limits of the account routes. Layer 3, Configuration as data, is built on top of that (section 7): the settings users may change and their caps, the default profile in the database, each user's profiles, and a resolver that gives one complete configuration with a hash. Layer 4, Documents and indexes, is built on top of that (section 11): users upload a document as text, and a background queue cuts it in chunks, embeds them with `qwen3-embedding:0.6b` and stores the vectors, one index per chunk size. Layer 5, the retrieval endpoint, is built on top of that (section 12): a user searches one of their documents for a question and gets the matching fragments, each search is stored as a run, and a harness measures retrieval through the API. Layer 6, Questions, is built on top of that (section 14): a user asks a question about one of their documents, `qwen3.5:4b` answers it from the retrieved fragments with citations, and each answer is stored as a run, with the defences against prompt injection from document text.

> [!NOTE]
> **Decision (a public demo, layer 14):** a layer after hosting (layer 13) lets anyone ask questions about a few curated documents, in English and in Spanish, without creating an account (2026-12-11, the owner's decision). Nothing is built yet. Design section 13 lists what its planner settles with the owner: fixed documents indexed in advance, per-address caps and a global daily budget, a bot challenge, texts in the public domain in Uruguay and in the United States or published with permission, and what is stored of anonymous questions.

## 2. Stack

| Part | Choice |
|---|---|
| Runtime | Node.js 22.18 or later, ES modules |
| Language | TypeScript, `strict`, `NodeNext`; `tsc` compiles `src/` to `dist/`, `tsx` runs the sources in development |
| Web | Express 5, Joi for validation, `jsonwebtoken` (HS256) for tokens, `cors`, `express-rate-limit` |
| Passwords | scrypt from `node:crypto`; no dependency was added for accounts (section 6) |
| Data | PostgreSQL 17 with pgvector through `pg`; plain parameterized SQL, numbered migrations, no ORM |
| Models | Ollama on the host, always through `ollama.service.ts` |
| Tests | `node:test` with `tsx`, `supertest` for routes |

The database is the `db` service of `docker-compose.yml` (image `pgvector/pgvector:pg17`, project `rag-lab`), published on `127.0.0.1:25432` only. Its data lives in the `pgdata` volume. It has two roles: the owner `rag_lab` and the API's `rag_lab_api` (section 5, "Database roles").

## 3. Repository and workflow

- One `feature/*` branch and worktree per task; the owner merges. The feature loop (planner, test-writer, implementer, auditors, finding-verifier, implementer, docs-keeper) and the experiment loop are in [design sections 8 and 9](design.md#8-agent-team), and the working rules are in `CLAUDE.md`.
- Every fix or feature gets a test shown to fail without it, then the whole suite passes.
- Evaluation sets, documents and run results are private and live outside the repository (`RAG_LAB_DATA_DIR`).
- `.gitattributes` sets `* text=auto eol=lf`, so every text file has LF line endings on every computer.

> [!NOTE]
> **Decision:** the repository has a `.gitattributes` with LF line endings (2026-11-26). The owner works on Windows, where git would otherwise convert line endings and make the same file differ between the owner's checkout, the agents' worktrees and CI.

> [!NOTE]
> **Decision:** layer 1 has no linter (2026-11-26). The type checker (`npm run typecheck`), the tests and the independent audits cover what a linter would; one can be added later with the owner's approval as a new dependency.

## 4. Code conventions

The standards are in `CLAUDE.md` and the `layered-express-*` skills. In short: everything in English, 4-space indentation, double quotes, semicolons, named exports, arrow functions, `async/await`, relative imports ending in `.js`, no `any`. Expected errors are `new AppError(status, message)`; the success body is `{ success: true, message, data }` and the error body `{ message }` plus `details` for validation errors, written only by `errorMiddleware`. Source files are `<name>.<layer>.ts` under `src/v1/` (`config`, `routes`, `controllers`, `services`, `validators`, `middlewares`, `types`, `utils`).

Invisible characters are checked by a test, `test/repository/invisibleCharacters.test.ts`, which runs on every `npm test` and fails when a file of the project holds one.

> [!NOTE]
> **Decision:** an invisible-character test runs on every `npm test` (2026-11-26). It scans `src/`, `test/`, `migrations/`, `docs/`, `.claude/skills/`, `.claude/metrics/` (added 2026-11-26 with the process metrics, section 10) and the files of the project root for U+200B to U+200F, U+2028 to U+202F, U+2060 to U+206F, U+FEFF, U+00AD (soft hyphen), U+180E, U+FE00 to U+FE0F (variation selectors) and U+E0000 to U+E007F (tag characters), and reads UTF-16 files too. Such characters hide in pasted text and change what code or a document says without showing; checking by hand after each edit is not a guarantee, a test is. The test itself writes the ranges as numbers, so it never contains one.

## 5. Foundations (layer 1)

### Container and database

`docker-compose.yml` defines one service, `db`, with user `rag_lab` (the owner), database `rag_lab`, a health check with `pg_isready`, and `POSTGRES_PASSWORD` (the owner's) taken from `.env` (the compose file refuses to start without it). The development database is `rag_lab`; the test database `rag_lab_test` is created once by hand.

> [!NOTE]
> **Decision:** the databases are `rag_lab` and `rag_lab_test`, the user is `rag_lab`, and the compose project is `rag-lab` (2026-11-26). RAG Web uses other names for all of them, so a database URL copied from RAG Web fails loudly (wrong user, wrong database) instead of silently reaching the other project's data.

> [!NOTE]
> **Decision:** the database is published on `127.0.0.1:25432`, not on 5433 as first designed (2026-11-26). A native PostgreSQL service on this machine already uses 5433, and 25432 sits below Windows' dynamic port range, so another program cannot take it at random. Only the local address is published.

### Migrations and the wrong-database guard

`migrations/` holds numbered SQL files: `001_init.sql` creates the pgvector extension, `002_api_role.sql` gives the API's role its rights and `003_users.sql` creates the `users` table (see "Database roles" below and section 6); `004_default_profile.sql` creates and fills the default profile and `005_profiles.sql` creates the `profiles` table (section 7); `006_documents.sql`, `007_document_indexes.sql` (which also creates `chunks`) and `008_index_build_usage.sql` create the tables of layer 4 (section 11); `009_runs.sql` creates `runs` and `question_usage` (section 12); `010_answer_runs.sql` widens `runs` to answers (section 14). `npm run migrate` (`src/migrate.ts`) applies the pending ones, each together with its `schema_migrations` record in one transaction, under a PostgreSQL advisory lock so two processes cannot migrate at once. It connects as the owner with `MIGRATION_DATABASE_URL`, with its own pool (made by `createPool` in `pool.config.ts`), without the API's query timeout, because a migration can take longer than any query the API runs and waiting for the lock lasts as long as another process takes to migrate. It never imports `db.config.ts`, so it does not need `DATABASE_URL`, and neither URL is a fallback for the other.

`getMigrationStateService(targetPool)` (`schema.service.ts`) compares the files with the `schema_migrations` table and returns four lists: `applied`, `pending` (only in the files), `unknown` (recorded in the database but missing from the files) and `foreignTables` (tables of the public schema when there is no `schema_migrations` table at all). The pool is always passed: the server gives the API's, the migration script its own. Two of those mean the URL points at the wrong database:

- `unknown` is not empty: the database was made by another checkout or project.
- `foreignTables` is not empty: there are tables but this project's migrations never ran, so they are "another project's".

`npm run migrate` refuses both, and applies nothing, not even the `schema_migrations` table, so the database stays as it was. The server runs the same comparison at startup:

| What the server finds | What it does |
|---|---|
| The database cannot be reached (connection refused, timeout, host unknown, PostgreSQL still starting or restarting) | Starts with a warning and listens; `GET /v1/health` reports `down`, every other `/v1` route answers 503, and the full check (role and migrations) is repeated every 3 s in the background until it passes |
| The database answers and refuses (wrong password, missing database) | Stops with the reason (exit 1); it will not get better by itself |
| The role of `DATABASE_URL` has more rights than the API needs (see "Database roles") | Stops and lists what the role can do; never prints the URL |
| Pending migrations, unknown migrations or foreign tables | Stops and says to run `npm run migrate` or to check `DATABASE_URL` |
| The default profile is missing, is at another configuration version or is outside the caps, or a stored profile is at another configuration version (section 7, "Startup check") | Stops and lists every problem |
| Settings that are missing or unsafe (see Configuration) | Stops and lists every problem |

> [!NOTE]
> **Decision:** a wrong-database guard (2026-11-26). `migrate` refuses a database that has migrations this checkout does not have, or that has tables but no `schema_migrations` ("another project's"). The server refuses to start on pending, unknown or foreign state, and starts with a warning only when the database cannot be reached (health then reports `down`); any other database error, such as a wrong password, stops it. Pointing the API at the wrong database is the most expensive configuration mistake (migrations would mix two schemas), while a database that is merely starting is expected and recovers by itself.

> [!NOTE]
> **Decision:** layer 2 changes the startup behavior when the database is down (2026-11-26, decided by the orchestrator after the audit, without asking the owner; the owner can reverse it). The server still starts and still reports health as `down`, but it now also repeats the whole check (role and migrations) every 3 s, exits 1 on any problem it finds, and until the check passes every `/v1` route except health answers 503 (`databaseReady.middleware.ts`, `databaseReadiness.service.ts`). Before, a database that came up later was never checked against the role or the migrations, so the first requests would have run against a schema or a role nobody had verified. Unreachable also counts SQLSTATE 57P01, 57P02, 08000, 08003 and 08006 (a PostgreSQL that restarts ends the connection), so a restart is a reason to try again and not to stop.

### The connection: `pg`

`pool.config.ts` exports `createPool({ connectionString, queryTimeoutMs? })` and `runInTransaction(pool, callback)`; it reads no environment variable, so the migration script can use it without `DATABASE_URL`. `db.config.ts` builds the API's `pool` from `DATABASE_URL` (the module throws at import without it) exports `withTransaction(callback, targetPool?)` and `LOCK_KEYS`, the numbers of the advisory locks the API takes (one today, `indexingQueue`, 72617002; the migration script's lock is 72617001). The API's pool has a 5 s connection timeout, TCP keepAlive and a 30 s query timeout; an idle connection that breaks is logged, not fatal. `withTransaction` runs the callback on one connection in one transaction, and a connection that breaks or fails its `ROLLBACK` is discarded instead of going back to the pool.

### Database roles

The API connects as `rag_lab_api`; the owner `rag_lab` creates the schema. The owner creates the role once with `scripts/create-api-role.sql` (`CREATE ROLE ... LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, `REVOKE ALL ON DATABASE` from `PUBLIC`, `GRANT CONNECT`) and sets its password by hand with `\password rag_lab_api`; nothing in the repository holds that password. `migrations/002_api_role.sql` fails naming the script when the role is missing, then revokes `CREATE` on `public` from `PUBLIC`, grants `USAGE` on the schema and `SELECT` on `schema_migrations`, and sets default privileges so the tables and sequences the owner creates afterwards (`users`, and the tables of the next layers) are usable by the API without a new grant. The API role can read and change rows and nothing else: it cannot create, alter, drop or truncate anything, and it cannot change `schema_migrations`. Layer 3 narrows the default privileges where a table needs it: migration 004 revokes `INSERT`, `UPDATE` and `DELETE` on `default_profile` from the role, which leaves it `SELECT` only, and migration 005 revokes `UPDATE` on `profiles` and grants it back on four columns only (`name`, `settings`, `version`, `updated_at`), so the API can never change a profile's owner, id or creation time (section 7). Layer 4 narrows the privileges by what each table is (section 11): `documents` has `UPDATE` revoked and nothing granted back (immutable); `document_indexes` has `UPDATE` only on its state columns (`status`, `embedded_count`, `embedding_tokens`, `attempts`, `error`, `queued_at`, `started_at`, `finished_at`); `chunks` has `UPDATE` only on `embedding` and no `DELETE`, because its rows are removed only by the foreign key's cascade, which runs as the owner; `index_build_usage` is insert-only (`UPDATE` and `DELETE` revoked). Layer 5 adds two more insert-only tables (section 12): `runs` and `question_usage`.

Before it serves anything, the server asks the database what the role it connected as can do (`databaseRole.service.ts`, by capability and not by name) and stops if the role is a superuser, can create roles or databases, can create objects in the database or in `public`, owns relations in `public`, is a member of another role, or acts as another role than the one that logged in (the `role` connection option, or `SET ROLE`, would hide a login with more rights behind a harmless-looking current role).

> [!NOTE]
> **Decision:** the API runs as a low-privilege role, `rag_lab_api`, and the server stops when `DATABASE_URL` connects as anything with more rights (2026-11-26, the owner's decision, layer 2). A PostgreSQL superuser can run commands on the server, and an owner can drop the tables, so a flaw in any route that reaches the database would reach all of it. The check is by capability, not by name, so it also catches a role someone later gives a right it should not have.

> [!NOTE]
> **Decision:** the role script lives in `scripts/` and was written by the orchestrator (2026-11-26, the owner's decision). No agent role may write `scripts/`, and the auditors do not read it: the orchestrator pastes it into their prompts. Widening their read set is for layer 13 (deployment), when more of the repository is operational files.

> [!NOTE]
> **Decision:** the rights live in migration 002, not in the script (2026-11-26, the owner's decision), so the test and development databases get them again after every reset, and the script only holds what is outside any database (the role itself and its right to connect).

> [!NOTE]
> **Decision:** `npm run migrate` no longer needs `DATABASE_URL` (2026-11-26, decided by the orchestrator after the audit, without asking the owner; the owner can reverse it). The pool code was split into `pool.config.ts` (by the implementer, instead of making the API pool lazy, because the tests import the pool directly) so the migration script uses `MIGRATION_DATABASE_URL` alone and never imports `db.config.ts`, which throws at import without `DATABASE_URL`. Before the split, a shell or a CI job that set only the owner's URL crashed with "DATABASE_URL is not set" instead of migrating; the tests did not show it, because their helper passed the whole environment to the script.

Operational note for layer 13: `ALTER DEFAULT PRIVILEGES` in migration 002 applies only to objects created by the role that ran it, so migrations must always run as the same owner role. The explicit `REVOKE` on `default_profile` and the column grants on `profiles` (layer 3), and the revokes and column grants of migrations 006 to 009 (layers 4 and 5), rely on the same default privileges.

> [!NOTE]
> **Decision:** timeouts after the audit (2026-11-26). The API pool has a 30 s query timeout and keepAlive; the health probe has a 2 s timeout; `migrate` uses its own pool with no query timeout; shutdown waits at most 6 s for HTTP and 2 s for the pool (`closePoolGracefully`), under Docker's 10 s grace period. Without a query timeout, a connection that is open but no longer answers (a frozen PostgreSQL, a network dropping packets) holds its request forever. `closePoolGracefully` reads pg-pool's private client lists in one commented place (`getCheckedOutClients` in `shutdown.ts`), because the public API cannot list the clients lent out before it is called, and a stuck request is exactly one of those; if those fields ever disappear, it destroys nothing and gives up after one more second, so the process still exits.

### Shutdown

On SIGTERM (`docker stop`) or SIGINT the server stops the background database check, the warm-up of the models (section 14) and the indexing worker (the request it has in flight to Ollama is aborted, and its index goes back to the queue with the vectors already stored, to be continued at the next start), stops accepting connections, closes idle ones, lets the requests in progress finish, and then closes the pool, waiting up to 2 s before it destroys the connections still lent out. The stop of the worker and of the warm-up and the requests in progress share one budget of 6 s: the stop gets what it needs up to that, and the requests get what is left, so a worker stuck on a frozen database cannot take the time of the pool's close. `closePoolGracefully` never rejects, so the process always exits.

The indexing worker starts only after the startup check has passed (section 11, "The worker"), whether the check passed at once or from the background retry; it needs the database like every route does.

### Configuration

`config/` reads the server's own settings, validated at startup. `readIntegerSetting` accepts only plain decimal digits in range (not `1e3`, `0x10`, ` 5 ` or negatives) and throws otherwise, so an out-of-range value stops the app; it is never clamped. `readListSetting` reads comma-separated lists. `getStartupConfigProblems` (checked by `server.ts`) refuses a missing `SECRET_KEY`, the placeholder from `.env.example`, a `SECRET_KEY` under 32 characters, and an `OLLAMA_BASE_URL` that is not an absolute http or https URL. Every variable, default and range is in `.env.example`.

> [!NOTE]
> **Decision:** the operational defaults come from RAG Web (2026-11-26): `PORT` 3000, `HOST` 127.0.0.1, `TRUSTED_PROXIES` loopback, token lifetime 3600 s, 120 protected requests per minute per user, 30 health checks per minute per address and a 10 s health cache. After the audit two maximums were added: token lifetime 1 to 86400 s and health cache 0 to 300 s (a longer cache would show a stale state); integers are plain decimal only; an out-of-range value stops the app and is never clamped.

> [!NOTE]
> **Decision:** `OLLAMA_BASE_URL` must be an absolute http or https URL, and a trailing slash is stripped so a request path never starts with a doubled slash (2026-11-26). The Bearer scheme of the `Authorization` header is case-insensitive (RFC 9110) and anything after the token is rejected, so a malformed header is a 401 instead of being half-read. Model-server redirects are not followed (`redirect: "manual"`): a server that redirects is misconfigured or taken over, and following it would send the request to an address nobody chose.

### Middlewares

Layer 1 carried the whole starting set of the skills' middlewares, and layer 2 completed it with the account check:

| Middleware | What it does |
|---|---|
| `securityHeadersMiddleware` | First in `app.ts`: `Cache-Control: no-store`, `nosniff`, a closed `Content-Security-Policy`, `no-referrer`, `X-Frame-Options: DENY` on every response, errors included |
| per-address floor | In `app.ts`, after `cors` and before everything else: 300 requests per minute per client address, to any path (`REQUESTS_PER_ADDRESS_PER_MINUTE`). `OPTIONS` preflights end in `cors` and are not counted |
| `databaseReadyMiddleware` | In `v1.routes.ts`, after the health router and before everything else: 503 "The database is not available, please try again later" until the startup check has passed (see "Migrations"); health works without the database, because it is what reports it |
| `authenticateMiddleware` | `Authorization: Bearer <token>`; verifies the HS256 token through `verifyToken` (signature, algorithm, `iss`, `aud`, expiry, claim shapes) and sets `req.decoded` (`id`, `tokenVersion`, `expiresAt`); 401 when missing or invalid, 500 when `SECRET_KEY` is missing. Token only: it asks the database nothing |
| `rateLimitMiddleware` | Limits keyed by address (`ip`), email and address (`emailAndIp`), user and token version (`user`) or user id alone (`userId`, layer 5: a counter that a logout and a login do not reset); `RateLimit` headers in the draft-8 form; a 429 goes through `errorMiddleware` |
| per-user limit | In `v1.routes.ts`, right after authentication and before the database is asked: one counter per user and token version for every protected route (120 per minute by default), on top of each route's own limits |
| `currentUserMiddleware` | After the per-user limit: one query per request reads the account's role, status and token version; 401 "Invalid or expired authentication token" when the account does not exist, is disabled, or the token's version is not the current one; sets `req.user` (`id`, `role`, `expiresAt`) |
| `authorizeMiddleware(roles)` | 401 without `req.user`, 403 when `req.user.role` is not listed. The role is the database's, from this request |
| `validateBodyMiddleware` | Joi validation of `req.body`; 400 with `details` |
| `notFoundMiddleware`, `errorMiddleware` | Last in `app.ts`; the only place that writes error responses. `errorMiddleware` also answers 503 (and not 500) for a database that cannot be reached during a request |

`app.ts` sets `trust proxy` from `TRUSTED_PROXIES` (never `true`), applies `cors` (limited to `CORS_ORIGINS` when set), the per-address floor, and has no global body parser: each route that takes a body parses it itself after authentication and the per-user limit, so rejected requests never get their body read.

The order in `v1.routes.ts` is: health (public, no database needed) → readiness gate → public routes (login) → `authenticateMiddleware` → per-user limit → `currentUserMiddleware` → protected routes.

> [!NOTE]
> **Decision:** layer 1 included the skills' whole starting set of middlewares (authenticate, authorize, the rate limits and the per-user limit) (2026-11-26), even though no route needed authorization yet. They were tested against test tokens, so layer 2 adds accounts on top of code that was already proven, and the order of `v1.routes.ts` (public routes, authentication, per-user limit, protected routes) was fixed from the start. Layer 2 added two steps to it, the readiness gate and `currentUserMiddleware`, without changing that order.

### Health

`GET /v1/health` is public and limited to 30 checks per minute per address. It always answers 200 when the API answers; `data` holds `status`, `database` and `ollama`. The database is `up` when `SELECT 1` answers within 2 s. Ollama is `up` when `GET /api/tags` answers within 2 s and both required models are installed, matched by exact name. `status` is `down` when the database is down, `degraded` when only Ollama is, `ok` otherwise. The two checks run together and the report is cached for 10 s (requests that arrive during a check wait for the same one), so a flood of requests becomes one check every few seconds.

> [!NOTE]
> **Decision:** health requires exactly `qwen3.5:4b` and `qwen3-embedding:0.6b` (2026-11-26). `gpt-oss:20b` joins the list in layer 8, when the router needs it. The public report shows only three states (`ok`, `degraded`, `down`) and the two dependency states, never a model name or an error, so an anonymous caller learns nothing about the machine.

### Model calls

`ollama.service.ts` is the only code that calls the model server. Every call takes a timeout (`AbortSignal.timeout`) and an optional `AbortSignal` of the caller, and refuses redirects (`redirect: "manual"`). The errors are told apart by type, so callers decide by `instanceof` and never by a status:

| Error | When | Status if it reaches a client |
|---|---|---|
| `ModelUnavailableError` | the connection fails, or the answer's body is cut in the middle | 503 |
| `ModelTimeoutError` (an `AppError`) | the server did not answer within the timeout | 504 "The model server did not answer in time" |
| `RequestCancelledError` (an `AppError`) | the caller's signal aborted (also one aborted before the call, which sends nothing) | 503 "The request was cancelled"; nobody receives it |
| `ModelContextOverflowError` (an `AppError`) | a chat answered 400 and its body says the context size is not enough (the one error body of a POST that is read) | 400 "The prompt does not fit the model's context. Lower topK, neighborWindow, chunkSize or maxTokens" |
| `MalformedModelAnswerError` (a plain `Error`) | a body that arrived whole and is not JSON, the wrong number of vectors, a vector of the wrong size, a number beyond the float4 range or all zeros, or a token count that is missing, not a whole number, negative or over 2147483647 (what an integer column holds), or a body larger than `MAX_OLLAMA_ANSWER_BYTES`, or a `Content-Length` that says so | 500 |
| a plain `Error` | a non-OK answer, an answer of an unexpected shape, a redirect. The text of an error answer is added to the message only for a GET, at most 200 characters of the first 800 bytes (a POST's answer may quote the document, so its body is cancelled unread, except the bounded read of a chat's 400 above) | 500 |

Layer 1 used it for one call, the list of installed models (`listInstalledModelsService`, `GET /api/tags`); layer 4 adds the embed call (`embedTextsService`, `POST /api/embed`) with `truncate: false`, so a text longer than the model's window is an error answer and never a silently shortened vector. It returns one vector of 1024 numbers per text, in order, and the number of tokens Ollama counted (`prompt_eval_count`), which the caller stores. The timeout of an embed batch is `OLLAMA_TIMEOUT_MS` (120000 by default, 1000 to 600000); the check of the installed models after a failed batch has its own 2 s timeout.

Layer 6 adds two calls. `chatService` (`POST /api/chat`) sends `model`, `messages`, `stream: false`, `think: false`, `options` with the temperature, `seed` 42, `num_ctx` 8192 and `num_predict` (the `maxTokens` setting), `truncate: false`, `shift: false` and, in structured mode only, `format: "json"`; no tools. It returns the trimmed content, `prompt_eval_count`, `eval_count`, why the model stopped (`stop` or `length`) and the load, prompt and generation times in milliseconds with two decimals; `message.thinking` is never read. No message or content, `done` not true, another `done_reason`, a count or a duration that is missing or out of range, or content that is empty after trimming, is a `MalformedModelAnswerError`. `loadChatModelService` loads a model with an empty list of messages, for the warm-up (section 14). `modelTurn.service.ts` makes every request to Ollama wait for its turn, one at a time for the whole API, first come first served (section 11).

The body of every answer is read as a stream and cut at `MAX_OLLAMA_ANSWER_BYTES` (`config/ollama.config.ts`), 479,296 bytes (about 468 KiB). The number is derived from the largest real answer, not chosen: Ollama writes the vectors as `[][]float32` with Go's `encoding/json`, whose longest number is 22 bytes (a minus sign and 21 digits, for 1e20 up to 1e21; the exponent form is at most 15, and real unit vectors take 12 to 17). Add one comma per number, and 3 bytes per vector (brackets and comma): one vector of 1024 numbers is 23,553 bytes, and the batch of `EMBEDDING_BATCH_SIZE` (10) is 235,541 with the two outer brackets. The fields around it (`model`, `total_duration`, `load_duration`, `prompt_eval_count`) measure about 160 bytes, and 4,096 are left for them. The sum is doubled, as a margin for a proxy that indents the JSON, for float64 output and for new fields. The largest answer seen today is about 235,701 bytes, and the list of models of `GET /api/tags` fits about 800 models. A `Content-Length` over the cap is refused before anything is read; a body without one (chunked) is cut while it streams. Over the cap is a `MalformedModelAnswerError` with the message "Ollama answered with a body larger than 479296 bytes": it never repeats any of the body, and it is re-thrown before the mappings of abort, timeout and connection, so indexing fails the build at once ("Indexing failed") with no probe and no attempt counted. A client sees the generic 500. The reader is `readLimitedText` (`utils/readLimitedText.util.ts`), described in the decisions below.

> [!NOTE]
> **Decision (Ollama answer cap, D1: one cap for every request):** the same `MAX_OLLAMA_ANSWER_BYTES` applies to the embed call and to `GET /api/tags` (2026-12-18, the owner's decision). `embedTextsService` also refuses more than `EMBEDDING_BATCH_SIZE` texts with a plain `Error` before sending anything, because the cap is derived from a batch of that size; the callers send 1 text (a question) or at most 10 (indexing).

> [!NOTE]
> **Decision (Ollama answer cap, D2: derived, not a setting):** the cap is a constant in `ollama.config.ts`, computed from `EMBEDDING_BATCH_SIZE` and `EMBEDDING_DIMENSIONS`, and not a variable of `.env` (2026-12-18, the owner's decision). The precedent is `DOCUMENT_BODY_LIMIT`. A setting could be set below a real batch and make every indexing fail.

> [!NOTE]
> **Decision (Ollama answer cap, D3: the numbers):** 22 bytes per number (any float32 that the vector check accepts), 4 KiB for the other fields, and a margin of 2 (2026-12-18, the owner's decision). The arithmetic is in "Model calls" above.

> [!NOTE]
> **Decision (Ollama answer cap, D4: the header is an early refusal):** a `Content-Length` of plain digits that is over the cap is refused before the body is read; a body without one is cut while it streams (2026-12-18, the owner's decision). With a `Content-Encoding` the header is the compressed size, while the stream is counted on the decompressed bytes, so a gzip bomb is cut by the stream. The header check saves reading; the count of the stream is the guard.

> [!NOTE]
> **Decision (Ollama answer cap, D5: error bodies):** a non-OK answer to a GET reads at most 800 bytes and keeps 200 characters in the message; a non-OK answer to a POST cancels its body unread (2026-12-18, the owner's decision), with one bounded exception added on 2026-12-29 (the owner's decision, section 14, "F1"): the 400 of a chat is read, at most 800 bytes and about 1 s, only to recognise "context size". A function that shows only a part of a body reads only that part.

> [!NOTE]
> **Decision (Ollama answer cap, D6: decode once, not fatally):** the bytes are collected and decoded once with a non-fatal UTF-8 decoder (2026-12-18, the owner's decision). The BOM is dropped and an invalid byte becomes U+FFFD, as `response.json()` did, so the behaviour of an answer that was accepted before does not change.

> [!NOTE]
> **Decision (Ollama answer cap, D7: a util with its own tests):** `readLimitedText(body, maxBytes)` in `utils/readLimitedText.util.ts` returns `{ text, overLimit }` and has its own unit tests (2026-12-18, the owner's decision). It cancels the reader once the cap is passed, and it refuses a `maxBytes` that is not a non-negative safe integer with a `RangeError` (finding F1 of the audit, fixed in this change). Finding F2 of the audit, also fixed: the over-the-cap error is re-thrown ahead of the abort, timeout and connection mappings, so an oversized body is never mistaken for a cancel, a timeout or a lost connection and requeued.

### Logging

An unexpected error is logged as `describeError(error)` (`utils/describeError.util.ts`): its name, its code (a PostgreSQL error has one) and its message, and never the whole error object. A database error carries the failing row, the statement and its parameters, and any of them can hold the text of a document; a value that is not an error is logged as its type only. `errorMiddleware`, the indexing queue and the indexing service all log this way. Events about indexes name the index by id and carry no text. Since layer 5 every log call in `src/` does: `server.ts`, `events.service.ts`, `createAdmin.ts`, `migrate.ts` and `pool.config.ts` use the same util (the local `describeError` of `server.ts` is gone), and `test/repository/errorLogs.test.ts` scans `src/` so it cannot come back.

> [!NOTE]
> **Decision (layer 5, 2026-11-27, the owner's decision, D10):** no log call takes an error object, and a scan enforces it. Every call of `console.error`, `console.warn`, `console.log`, `console.info`, `console.debug`, `console.trace` and `console.dir`, and every `process.stdout.write` and `process.stderr.write`, in `src/` takes exactly one argument: a string literal, a template literal or a `describeError(...)` call. Layer 4 fixed two sites and nine more were found in layer 5 (among them `migrate.ts`, where the `detail` of a failed data migration can carry user rows); the same one-line fix everywhere, and the scan keeps it from coming back. The scan was widened after the audit (the `debug`, `trace`, `dir` and direct stream writes).

### Tests

`npm test` runs `node:test` through `tsx`, one file at a time against the test database; `npm run test:file -- <file>` runs one file.

- **The test database.** `test/setup.ts` runs before every file. It copies `RAG_LAB_TEST_API_DATABASE_URL` (the role `rag_lab_api`) into `DATABASE_URL` and `RAG_LAB_TEST_DATABASE_URL` (the owner `rag_lab`) into `MIGRATION_DATABASE_URL`, and deletes the target when its source is missing (the app then fails with "DATABASE_URL is not set" instead of touching the development database). `test/db/testDatabase.ts` adds a second line of defense: it refuses to empty a database whose name does not end in `_test`.
- **The owner-pool rule.** The app runs as the API role in the tests, as in production. Everything that changes or inspects the schema goes through an owner pool (`ownerPool` in `testDatabase.ts`): resetting the database, running the migration script, reading `pg_tables` or `to_regclass`. An inspection through the API pool can pass while checking nothing, because the role cannot see a table it has no rights on.
- **Fixed operational settings.** `test/operationalSettings.ts` sets `HOST`, `PORT`, `TRUSTED_PROXIES`, `CORS_ORIGINS`, the limits (the five of layer 2 included), the token lifetime and `OLLAMA_BASE_URL` to the app's defaults before any module loads, and the child processes the tests start get the same values (`test/childEnvironment.ts`). They are set to values, not deleted, because the app loads `.env` itself and would fill a deleted variable in again.
- **Test doubles** live in `test/doubles/`. `fakeOllama.ts` is a real HTTP server on a free port; `OLLAMA_BASE_URL` points at a closed port (`http://127.0.0.1:1`) in every test, so a test that forgets to start it gets "connection refused" and never reaches the real models. `pausableProxy.ts` is a TCP proxy that can go silent (connections stay open, no byte travels), which simulates a frozen database. For the byte cap on Ollama's answers (2026-12-18) the fake Ollama has handlers that send a body of a chosen size (`sizedBody`), declare a length and then hold (`declaredLengthThenHold`), gzip (`gzipBody`), never end (`endlessBody`), trickle (`trickleBody`), send a body and then go silent (`bodyThenSilence`) or cut a chunked answer (`chunkedCut`); `embeddings({ padToBytes, chunked })` pads a real answer to a size with `PAD_MARKER`, so a test can check that the marker never reaches an error message. `cutResponse` declares 300,000 bytes, under the cap. Layer 6 adds `chat()`, which answers `POST /api/chat` with a chosen content, counts, `done_reason` and durations, can leave fields out or pad the body, and answers an empty list of messages like a model load.
- **Repository checks** live in `test/repository/` (the invisible-character test).
- **The `SECRET_KEY` placeholder** is repeated in `test/config/placeholder.ts` and must equal the value in `.env.example`; the app refuses that exact value by name, because it is longer than 32 characters and the length rule would not catch it.

> [!NOTE]
> **Decision:** the test database comes from `RAG_LAB_TEST_DATABASE_URL`, set in `.env` and also as a Windows user environment variable, because worktrees have no `.env` (2026-11-26). `test/setup.ts` copies it into `DATABASE_URL`, or deletes `DATABASE_URL` when it is missing. The tests also get fixed operational settings, so the developer's `.env` cannot change them: a test that passes on one computer because of its `.env` and fails on another proves nothing. Layer 2 changed the mapping (next decision).

> [!NOTE]
> **Decision:** the test suite runs the app as the API role (2026-11-26, the owner's decision, layer 2). `RAG_LAB_TEST_API_DATABASE_URL` goes into `DATABASE_URL` and `RAG_LAB_TEST_DATABASE_URL` (the owner) into `MIGRATION_DATABASE_URL`; both are set in `.env` and as Windows user environment variables. Tests that ran as the owner would pass with rights the API does not have in production (a missing grant would show up only there), so the app is exercised with the rights it really has, and the schema work goes through an owner pool.

> [!NOTE]
> **Decision:** Ollama is replaced in tests by a shared fake HTTP server (`test/doubles/fakeOllama.ts`), and `OLLAMA_BASE_URL` points at a closed port in tests (2026-11-26). A pausable TCP proxy (`test/doubles/pausableProxy.ts`) simulates a frozen database. A real HTTP server lets the code under test run its real `fetch`, timeout and redirect logic, and the test suite never depends on the models installed on the developer's machine.

## 6. Accounts and authentication (layer 2)

Accounts, login, logout, tokens that can be revoked, and the limits that protect them. The routes follow the layered pattern (`auth.routes.ts`, `users.routes.ts`, their controllers, `auth.service.ts` and `users.service.ts`, `auth.validator.ts` and `users.validator.ts`); the exact bodies, messages and status codes are in the [API contract](api/openapi.yaml).

### Endpoints

| Method and path | Access | What it does |
|---|---|---|
| `POST /v1/auth/login` | Public | Checks email and password; returns the user and a token |
| `POST /v1/auth/logout` | Token | Ends every session of the account |
| `GET /v1/users/me` | Token | The signed-in user |
| `PATCH /v1/users/me/password` | Token | Changes the password; returns a new token |
| `POST /v1/users` | Admin | Creates an account (role `user` unless the request says `admin`) |
| `PATCH /v1/users/:id` | Admin | Changes another account's role or status |

### Accounts

The `users` table (migration `003_users.sql`) holds `id` (UUID), `email`, `password_hash`, `role` (`user` or `admin`), `status` (`active` or `disabled`), `token_version` and `created_at`. There is a unique index on `lower(email)`, so an email is one account whatever its capitalization, and a `CHECK` keeps it within 254 characters. Emails are trimmed, lowercased and normalized to Unicode NFC by the validator before they are checked and stored, and the same rule (`emailRule`) is used by login, by account creation and by `create-admin`. A value whose trimmed length is over 4 times the limit is refused before it is normalized (section 11, "The text"). The API never returns the hash or the token version (`User` type: `id`, `email`, `role`, `status`, `createdAt`).

There is no self-registration. The first admin comes from `npm run create-admin -- <email>` (`src/createAdmin.ts`): it connects with `DATABASE_URL` like the server, creates an `admin` account with a random 24-character password (18 random bytes in base64url, 144 bits) and prints it once; only its hash is stored. An existing email stops it without printing a password. The admin then creates the other accounts with `POST /v1/users`, and changes their role or status with `PATCH /v1/users/:id`.

`updateUserService` locks the actor's and the target's rows in id order in one transaction (`SELECT ... FOR UPDATE`) and checks again that the actor is still an active admin, before making the change. The route's permission check ran earlier, and two admins who change each other at the same moment would both pass it and could leave no admin at all; the second call now waits for the first one's commit and sees the actor as it is. An admin cannot change their own role or status (409, compared case-insensitively), and a role change needs no token bump because the role is read from the database on every request. Disabling an account raises its token version, so the old tokens stay dead if the account is enabled again.

### Tokens and revocation

Tokens are HS256 JWTs (`token.util.ts`, the only place that signs or verifies them) with the claims `sub` (the user's id), `ver` (the account's `token_version`), `iss` (`rag-lab`), `aud` (`rag-lab-api`), `iat` and `exp` (3600 s by default, at most 86400). There is no role in the token and no refresh token. `verifyToken` pins the algorithm, the issuer and the audience, and rejects a correctly signed token whose claims have another shape, so a token of RAG Web (same algorithm, no issuer or audience) or of the earlier design is a 401.

Revocation works by `token_version`. A token is good only while its `ver` equals the account's current `token_version`:

- logout raises it, so every token of the account stops working, on every device (a sessions table can come later, if one device's logout must not end the others);
- a password change raises it and returns a new token for the session that asked;
- disabling the account raises it.

The check is in `currentUserMiddleware` (`getActiveUserService`), one query per request that reads `role`, `status` and `token_version` and answers 401 "Invalid or expired authentication token" for a missing account, a disabled one or a version that is not current. It is the same message as for a forged token, so the client cannot tell the reasons apart. The same query gives the role, so a promotion, a demotion or a disabled account applies on the next request with the same token. Measured cost of that lookup: median 1.45 ms, p95 1.9 ms (500 calls against the Docker test database over loopback, one at a time; a floor, not a prediction under load).

`authenticateMiddleware` is token-only (`req.decoded`: `id`, `tokenVersion`, `expiresAt`); `currentUserMiddleware` sets `req.user` (`id`, `role`, `expiresAt`); `authorizeMiddleware` and `requireUserId` read `req.user`, so a request that was only authenticated and not checked against the account never counts as a signed-in user.

### Passwords

Passwords are hashed with scrypt from `node:crypto` (`password.util.ts`): N = 16384, r = 8, p = 5, 16 MiB per hash, a random 16-byte salt and a 64-byte key, stored as `scrypt$N$r$p$salt$hash`. The password is normalized to Unicode NFKC before hashing, so the same visible password typed on different keyboards is one password. Comparison uses `timingSafeEqual`. The parameters are stored with each hash, so raising them later keeps old passwords valid, and a successful login replaces a hash made with other parameters (a rehash).

New passwords have 8 to 64 characters and are not trimmed (spaces count). Login and the current password of a change have no minimum, only the maximum of 64, so an account made under an older rule can still log in. Hash parameters read from the database outside fixed ranges, hex that is not hex, or a value of another shape are a password that does not match, never an error or a huge allocation.

Login takes about as long whether or not the email exists: an unknown email, and a failure against an old or unusable stored hash, also run a dummy hash (computed on first use and cached). A wrong password and an unknown email give the same 401 "Invalid email or password". A disabled account gets 403 "This account is disabled" only after a correct password, so the answer does not reveal which accounts exist or are disabled. A wrong current password in a password change is a 400, not a 401, which the client would mistake for an expired session. A password change and a login rehash apply only while the stored hash is still the one that was checked: if another request changed it in between, the answer is 409 "The password was changed by another request, please try again" and nothing is overwritten.

### Limits

All counters are in memory (they reset when the API restarts, which is fine for one process). Defaults are in `limits.config.ts`; each can be changed in `.env` (see `.env.example`).

| Limit | Default | Key | What counts | Where |
|---|---|---|---|---|
| Every request | 300 per minute | address | every request to any path, forged tokens and unknown paths included; `OPTIONS` preflights are not counted | `app.ts`, before authentication (`REQUESTS_PER_ADDRESS_PER_MINUTE`) |
| Logins | 10 per 15 minutes | address | every login, successful ones too (each costs a hash); counted before the body is read | login route (`LOGINS_PER_15_MINUTES`) |
| Failed logins | 5 per 15 minutes | email and address | only responses with an error (`FAILED_LOGINS_PER_EMAIL_PER_15_MINUTES`) | login route, after the body is parsed |
| Protected requests | 120 per minute | user and token version | every protected request | `v1.routes.ts`, before the database is asked (`AUTHENTICATED_REQUESTS_PER_MINUTE`) |
| Password changes | 5 per 15 minutes | user and token version | every attempt, the wrong ones too, before the body is read | `PASSWORD_CHANGES_PER_15_MINUTES` |
| Account creations | 20 per hour | admin and token version | every attempt after the permission check, failed ones too, before the body is read | `USER_CREATIONS_PER_HOUR` |

The failed-login key is `email:<email>|<address>`, so guessing one account from one address is stopped without letting someone else lock the owner out from another address; the email is normalized like the validator does (NFC, trimmed, lowercased). An email longer than 254 characters, or a value that is not text, is not part of the key: the address alone counts it, so a flood of huge emails cannot fill the counters. The per-user key is `user:<id>:v<version>`: a revoked token still reaches that limit (the account is only checked afterwards), and with the version in the key whoever holds an old token cannot use up the counter of the account's current session.

### Decisions

> [!NOTE]
> **Decision:** accounts are created only by an admin; there is no self-registration (2026-11-26, the owner's decision). The hosting is undecided and consumption caps arrive in layer 10, so open sign-up would let anyone use the models.

> [!NOTE]
> **Decision:** the first admin comes from a script the owner runs, `npm run create-admin -- <email>`, with a generated password printed once (2026-11-26, the owner's decision). "The first account that registers becomes the admin" was ruled out: whoever reaches an empty database first would own it.

> [!NOTE]
> **Decision:** the admin endpoints are: create an account, and change the role or status of other accounts, never their own (2026-11-26, the owner's decision). An admin who locks themselves out or demotes themselves by mistake could not undo it; another admin can.

> [!NOTE]
> **Decision:** tokens are revoked by `token_version`, and logout ends every session of the account (2026-11-26, the owner's decision). It needs one counter in the `users` row and no new table; a sessions table, with one row per login, can come later if a device's logout must not end the others.

> [!NOTE]
> **Decision:** the order of a protected request is: token (no database) → per-user limit → database check (2026-11-26, the owner's decision). A flood from one valid token is limited before it reaches the database, and a user over the limit costs the database nothing.

> [!NOTE]
> **Decision:** a disabled account gets 403 only after a correct password, and a wrong current password in a password change is a 400 (2026-11-26, the owner's decision). The 403 would otherwise tell anyone which emails exist and are disabled; a 401 for a wrong current password would look like an expired session and send the user to the login screen.

> [!NOTE]
> **Decision:** one limit per address of 300 requests per minute sits in front of every request, in `app.ts` (2026-11-26, the owner's decision: fine as long as there are no hardware problems). Forged tokens, unknown paths and login attempts from one address are answered with a 429 before the token is checked or the database is asked.

> [!NOTE]
> **Decision:** the other limits take RAG Web's defaults (2026-11-26, the owner's decision): 10 logins per address and 5 failed logins per email and address per 15 minutes, 5 password changes per user per 15 minutes, and 20 account creations per admin per hour. There is no global cap on logins for now.

> [!NOTE]
> **Decision:** passwords have 8 to 64 characters (2026-11-26, the owner's decision). The owner chose 8, as in RAG Web, over the 15 that NIST SP 800-63B-4 asks for single-factor passwords; the maximum of 64 keeps a request from making scrypt hash a huge string.

> [!NOTE]
> **Decision:** passwords are hashed with scrypt from `node:crypto`, with no new dependency (2026-11-26, the owner's decision). bcrypt silently cuts passwords at 72 bytes, and argon2 would be a native dependency to build on every machine and in the container.

> [!NOTE]
> **Decision:** the token carries `sub` and `ver`, with `iss` and `aud` as constants, lasts 3600 s, has no refresh token and has no role (2026-11-26, the owner's decision). The role is read from the database on every request, so a promotion or a demotion applies at once, and a leaked token cannot keep an admin's rights after a demotion.

> [!NOTE]
> **Decision:** logout is `POST /v1/auth/logout` (2026-11-26, the owner's decision), a protected route mounted after `currentUserMiddleware`, so a token that was already revoked is a 401 and does not raise the version again.

> [!NOTE]
> **Decision:** a database that cannot be reached is a 503 on every route (2026-11-26, the owner's decision), during a request as well as at startup (SQLSTATE 57P01, 57P02 and 08xxx included, such as a PostgreSQL restart). The client is told to try again later and nothing about the connection leaves the server.

> [!NOTE]
> **Decision:** the audit of layer 2 led to these changes, decided by the orchestrator and the implementer without asking the owner; the owner can reverse any of them (2026-11-26). After the audit: the readiness gate and the background retry when the database is down at startup (see "Migrations"); the per-user limit keyed per token version; account creations counted on every attempt after authorization and not only on successes; `updateUserService` locks and re-checks the actor; `migrate` no longer needs `DATABASE_URL`; 57P01, 57P02, 08000, 08003 and 08006 count as unreachable; the role check also refuses a session that acts as another role, a role that is a member of another role and `CREATE` on the database; and the dummy hash also runs after failures against old or unusable stored hashes. In the first implementation round: a password change or a rehash applies only if the stored hash is still the one that was checked (a concurrent change gets 409); stored hash parameters outside fixed ranges are refused without throwing; and the dummy hash is computed on first use and cached. The worktree's `node_modules` is a junction to the main checkout's (the orchestrator, local only).

## 7. Configuration as data (layer 3)

The settings a user may change, the caps on their values, the default profile, each user's own profiles, and the resolver that turns them into one complete configuration with a hash. The configuration is what layers 4 to 6 read (layer 5's search runs with its six retrieval settings, section 12). The routes follow the layered pattern (`configuration.routes.ts`, `profiles.routes.ts`, their controllers, `configuration.service.ts` and `profiles.service.ts`, `configuration.validator.ts` and `profiles.validator.ts`); the exact bodies, messages and status codes are in the [API contract](api/openapi.yaml). The design is in [design section 4](design.md#4-configuration-as-data).

### Endpoints

All are protected (a token) and counted in the per-user limit.

| Method and path | What it does |
|---|---|
| `GET /v1/configuration` | The configuration version, the definition of each setting (type, allowed values or range, whether it is index time or question time), the defaults the database holds right now, and the limits on profiles (`maxPerUser`, `maxNameLength`); later layers added the limits on documents, index builds and questions (sections 11 and 12) |
| `POST /v1/configuration/resolve` | Body `{ profileId?, overrides?, documentId? }`, all optional: the complete configuration a question would run with, `{ profileId, snapshot, hash }`; with `documentId` (layer 5), also `index`, the `{ id, status }` of the index it would use or `null`. A dry run: it calls no model and writes nothing |
| `GET /v1/profiles` | The caller's profiles, oldest first |
| `POST /v1/profiles` | Body `{ name, settings? }`; `201` |
| `GET /v1/profiles/:id` | One of the caller's profiles |
| `PATCH /v1/profiles/:id` | Body with `name` and/or `settings`, at least one; the settings sent replace the stored object as a whole (`{}` goes back to the default) |
| `DELETE /v1/profiles/:id` | Deletes the profile (also one saved by another configuration version) |

A profile is `{ id, name, settings, problems, createdAt, updatedAt }`. `settings` holds only what the user set. `problems` lists what is wrong with the stored settings today (a value outside a cap, a setting this version does not have); it is empty for a profile made through the API, which checks the settings first. The owner's id and the version are never returned. Another user's profile, an id that is not a UUID and an id that does not exist are the same 404 "Profile not found", also for an admin.

### Version 1 of the settings

`config/configuration.config.ts` defines version 1: `CONFIGURATION_VERSION`, the eleven keys, and their caps. The defaults are data, in the row of `default_profile` (migration 004). `chunkSize` is measured in characters (RAG Web's `CHUNK_MAX_CHARS`). Sources of the defaults: RAG Web's `rag.config.ts`, `ollama.config.ts`, `fragments.util.ts` and `prompts.util.ts`.

| Setting | Kind | Default | Cap |
|---|---|---|---|
| `chunkSize` | index | 1000 | 300, 500, 750, 1000, 2000 or 5000 |
| `embeddingModel` | index | `qwen3-embedding:0.6b` | that model only |
| `retrievalMode` | question | `vector` | `vector`, `vector_query_instruction_document` or `vector_query_instruction_web_search` |
| `topK` | question | 3 | whole number, 1 to 30 |
| `minScore` | question | 0.3 | 0 to 1, at most 2 decimals |
| `neighborWindow` | question | 1 | 1 or 2 |
| `smallModel` | question | `qwen3.5:4b` | that model only |
| `temperature` | question | 0 | 0 to 1, at most 2 decimals |
| `maxTokens` | question | 1024 | whole number, 1 to 1024 |
| `answerLanguage` | question | `en` | `en` or `es` |
| `answerMode` | question | `baseline` | `baseline` or `structured` |

`kind` says whether a change needs the documents indexed again (`index`) or only a new question (`question`). Not settings, so no user can change them: `num_ctx` 8192, `seed` 42, `think: false`, the prompt texts, `format: "json"` and the 1024 embedding dimensions.

### Tables

- `default_profile` (migration 004): one row, `singleton` (always true, the primary key, so a second row is impossible), `version`, `settings jsonb` (an object) and `updated_at`. Seeded with the defaults above. The API role has `SELECT` only.
- `profiles` (migration 005): `id` (UUID), `user_id` (foreign key to `users`, `ON DELETE CASCADE`), `name` (1 to 100 characters), `version`, `settings jsonb` (an object, `{}` by default), `created_at`, `updated_at`. A unique index on `(user_id, lower(name))` makes a name one profile per user, whatever its capitalization. `version` has no default: the app writes it. The API role may `UPDATE` only `name`, `settings`, `version` and `updated_at`.

Migration 005 was never on `main`, so a development database has nothing to re-migrate; after the merge the owner runs `npm run migrate`.

### Resolution

`resolveConfigurationService` builds the configuration key by key, for each of the eleven settings: the override if there is one, else the stored profile's value, else the default's. Keys are read as own properties (`Object.hasOwn`) and copied one by one into a new object, never spread or deep-merged, so a key such as `__proto__` is not a way to reach the result. The merged object is checked against the caps (the same schema as for writing: `completeSettingsSchema`), so a value is never clamped and the snapshot always matches what ran.

| Situation | Answer |
|---|---|
| `profileId` is not a UUID | 400 "Validation error" ("Profile id must be a valid UUID") |
| The profile does not exist or is another user's | 404 "Profile not found" |
| A stored profile or the overrides are outside the caps, or hold a key that is not a setting | 400 "The configuration is not valid", with every problem in `details` |
| The caller's profile was saved by another configuration version | 500 "Internal server error" (this code cannot read it) |
| The default profile in the database is not valid (it changed while the server ran) | 500 "Internal server error"; the problems are logged, never sent |

The default is checked on its own first, so its problems are never mixed with the caller's, and a broken default is never shown to a user as their 400. The `profileId` in the answer is the id in lower case, or `null` when none was asked for.

### The snapshot and its hash

The snapshot is `{ version, settings }` with all eleven settings, frozen. Its canonical text (`toCanonicalJson` in `configurationSnapshot.util.ts`) is JSON with the keys sorted at every level and no spaces; only what JSON can hold is accepted (`undefined`, a function, `NaN`, an infinity and an array with holes are errors, because a snapshot that lost a value would hash like one that never had it). The hash is the SHA-256 of that text as UTF-8, in lowercase hexadecimal. The profile id and the timestamps are not part of it. The resolver's answer to a client leaves out the canonical text: the snapshot and the hash are what it needs.

### Startup check

After the schema check, `getConfigurationProblemsService` (called from `server.ts`) reads the database. The server stops, listing every problem, when the default profile row is missing, is at another configuration version or is outside the caps (all eleven settings present, each inside its cap, nothing else), or when any stored profile is at another configuration version. A profile whose settings are outside today's caps is not a startup problem: it is shown with its `problems` and refused when it is resolved. The check does not verify that `rag_lab_api` still has only `SELECT` on `default_profile`.

### Profile names

The validator (`profiles.validator.ts`) stores the name in Unicode form NFC, with every space of category `Zs` turned into a plain space and the ends trimmed, so two spellings of the same text are one name. A value whose trimmed length is over 4 times the 100 characters is refused before it is normalized, with the length message only (section 11, "The text"). It refuses control, format, surrogate and line or paragraph separator characters, and the characters that draw nothing without being any of those (U+3164, U+115F, U+1160, U+FFA0, U+034F, U+2800). The name must hold a letter, number, symbol or punctuation. Because the zero-width joiner is a format character, joined emoji sequences are refused; a variation selector after an emoji is accepted. Joi counts UTF-16 units, so a name of emoji may be refused a little before 100 characters, never accepted past it.

### Limits

| Limit | Default | Where |
|---|---|---|
| Profiles per user | 20 (1 to 1000) | `MAX_PROFILES_PER_USER` in `limits.config.ts`; counted inside a transaction that locks the user's row, so two creations that arrive together are counted one after the other; the 21st is a 409 "You have reached the maximum number of profiles" |
| Request body | 16 kB | `CONFIGURATION_BODY_LIMIT`, on the POST and PATCH routes of these two routers only; over it is a 413 "request entity too large", before the body is parsed |
| Writes | no extra limit | the per-user limit of 120 requests per minute applies |

The 409 answers of a profile are: "A profile with that name already exists", "You have reached the maximum number of profiles" (creation) and "This profile was saved by another configuration version" (PATCH; reading and deleting still work).

### Decisions

> [!NOTE]
> **Decision:** the owner approved the plan of layer 3 with every recommendation of the planner (2026-11-27). The decisions below are the plan's.

> [!NOTE]
> **Decision:** version 1 holds only the settings whose shape and default are known, the eleven keys above (2026-11-27, the owner's decision). An enumeration the design already names widens in code without a version bump (`retrievalMode` will gain `vector_query_instruction` and `hybrid`). Settings of unknown shape (the big model, the router policy and thresholds, the gpt-oss thinking level, reranking, the hybrid weights, the chunking strategy, contextual headers) arrive with their layer and a version bump. A setting is never accepted and ignored: a client that sends a key this version does not have gets a 400. `num_ctx` 8192, `seed` 42, `think: false`, the prompt texts, `format: "json"` and the 1024 embedding dimensions are not settings.

> [!NOTE]
> **Decision:** `answerMode` (baseline or structured) is a setting, default `baseline` (2026-11-27, the owner's decision). In RAG Web's runs baseline scored 75/100 and structured 72/100. It is added to the table of design section 4.

> [!NOTE]
> **Decision:** keys are flat camelCase, and `kind` (`index` or `question`) is metadata of the definition (2026-11-27, the owner's decision).
> [!NOTE]
> **Decision:** profiles are sparse and carry a `version` (2026-11-27, the owner's decision). A profile stores only the keys the user set; a missing key takes the default. Upgrade rules: adding a key bumps the version, and a migration adds the key to the default row and moves the versions; widening a cap is code only; renaming or removing a key, or changing its type or unit, bumps the version and needs a data migration. The trade-off: an approved change to the default reaches every profile that did not set that key, while snapshots keep the history exact.

> [!NOTE]
> **Decision:** the default profile is a single-row table, `default_profile`, seeded by migration 004 (2026-11-27, the owner's decision). The API role has `SELECT` only, through an explicit `REVOKE` after the default privileges of migration 002; only a new migration changes it, and there is no admin endpoint.
> [!NOTE]
> **Decision:** the default chunk size is 1000 (2026-11-27, the owner's decision). It is RAG Web's value, and RAG1's 100-question run with it scored 75/100. 500 scored better in one RAG1 run, but experiment E1 decides. Changing a default is an approval gate and goes through the experiment loop.

> [!NOTE]
> **Decision:** value caps (what may run) are constants in `configuration.config.ts`; consumption caps (how much) are in `limits.config.ts` and `.env` (2026-11-27, the owner's decision). The caps are the table above. `maxTokens` 1024 is RAG Web's guard against runaway answers, not a value RAG1 evaluated. Spanish prompts have not been evaluated (experiment E2), so `answerLanguage` `es` is allowed but unproven. A cap changes with a new version and a migration, not in `.env`.

> [!NOTE]
> **Decision:** a stored profile outside today's caps is refused when it is used, with a 400 "The configuration is not valid" and its problems, and is shown in `problems` on every read (2026-11-27, the owner's decision). It is never clamped and never silently replaced, so the snapshot of a question is what ran and the user sees why a profile no longer works.

> [!NOTE]
> **Decision:** at most 20 profiles per user (`MAX_PROFILES_PER_USER`, range 1 to 1000; the owner set the maximum of 1000 after the audit), counted under a lock on the user's row, so the 21st is a 409 (2026-11-27, the owner's decision). Names have 1 to 100 characters and are unique per user whatever their capitalization. The body limit on these routes is 16 kB. There is no extra write limit: the general per-user limit applies.

> [!NOTE]
> **Decision:** a PATCH with `settings` replaces the stored object (2026-11-27, the owner's decision). `{}` goes back to the default.
> [!NOTE]
> **Decision:** `POST /v1/configuration/resolve` is a dry run that calls no model (2026-11-27, the owner's decision). A frontend can show what a question would run with, and the hash, before layers 4 to 6 exist.

> [!NOTE]
> **Decision:** layer 3 has no snapshot table (2026-11-27, the owner's decision). Layer 5's runs table stores `configuration jsonb`, `configuration_hash text` (indexed) and `profile_id` (nullable, `ON DELETE SET NULL`), so a deleted profile leaves its runs. A note for layer 5: the API role could be insert-only on the runs table.

> [!NOTE]
> **Decision:** the hash is the SHA-256, in hexadecimal, of the canonical JSON of `{ version, settings }` (2026-11-27, the owner's decision): keys sorted at every level, no spaces, UTF-8. `profileId` and the timestamps are outside it, so identical settings from two profiles or two users are one configuration. The hash is an identifier, not a security control. Layer 6 adds a `fixed` section (`numCtx`, `seed`, `think`, `promptId`) to the snapshot of an answer with no version bump (changed on 2026-12-26, section 14, D1), and layer 13 adds the model digests.

> [!NOTE]
> **Decision:** the playground caps of design section 12 are partly decided (2026-11-27, the owner's decision). The value caps are in code. Interim request caps arrive with the first layer that calls a model (5 for question embeddings, 6 for answers), taking RAG Web's values: 10 questions per minute, 30 per day, 1 at a time per user, 60 s per question and 20 waiting. Layer 10 adds per-user token budgets per day. Still open, needing the owner or measurements: the token budgets (after layer 9), a cap on indexes per document or indexing jobs per user (layer 4; answered in layer 4, section 11), and an exemption or higher caps for the harness account (layer 10).

> [!NOTE]
> **Decision:** admins have no powers over other users' profiles (2026-11-27, the owner's decision). An admin gets the same 404 as anyone else for a profile that is not theirs, and there is no admin route to profiles.

> [!NOTE]
> **Decision:** the audit of layer 3 led to a second round of fixes, and the owner approved the list (2026-11-27). The resolver's `profileId` follows the same UUID rule as `isUuid` (any version, hyphenated only); `MAX_PROFILES_PER_USER` has a maximum of 1000; a profile at another configuration version is a 409 on PATCH and a 500 on resolve, and `version` is written only when the settings are replaced (a rename keeps it); a default profile that breaks while the server runs is logged and answered as a 500 with the generic message, not as the user's 400; profile names also refuse U+3164, U+115F, U+1160, U+FFA0, U+034F and U+2800, turn every `Zs` space into U+0020 and must hold a letter, number, symbol or punctuation; joined emoji sequences are refused (the trade-off of refusing format characters) and a variation selector is accepted; the API role may `UPDATE` only four columns of `profiles` (migration 005), so it can never change the owner; an unknown setting key is echoed cut to 64 characters plus an ellipsis; a `__proto__` key no longer hides the other problems; and `toCanonicalJson` refuses arrays with holes. One audit claim was refuted: that the row lock on profile creation blocked other work.

> [!NOTE]
> **Decision:** these were taken without asking the owner, and the owner can reverse any of them (2026-11-27). The orchestrator fixed `test/db/users.test.ts` (`TRUNCATE users CASCADE`), which the new foreign key broke, and worded two messages: the 409 "This profile was saved by another configuration version" and the validator's "Name must contain a letter, number, symbol or punctuation". The implementer: used a Joi extension with a `prepare` hook to see an own `__proto__` key before Joi's copy drops it (the key is renamed to an internal stand-in so the rest is still validated, and the real name is restored in the error); answers 404 "User not found" when a profile is created for a user row that vanished; uses the singular in the startup message for one profile; limits names in UTF-16 units through Joi (a name of emoji can be refused slightly before the table's 100 characters, never accepted past it); counts the 64-character cut of an echoed key in code points; makes the resolver also report unknown override keys; and logs a broken default twice per request (once by the resolver and once by `errorMiddleware`).

## 8. Contract for the frontend

The contract is OpenAPI 3.1 in [api/openapi.yaml](api/openapi.yaml) (version 0.7.1), explained in [api/README.md](api/README.md). It holds `GET /v1/health`, the six account endpoints of section 6, the seven configuration and profile endpoints of section 7 (`resolve` with `documentId` and `index`, and the `questions` limits of the configuration, since layer 5), the seven document and index endpoints of section 11, the search endpoint of section 12, the ask endpoint of section 14, the schemas they use, and the shared answers every other `/v1` path gets (401, 403, 404, 429, 503). The client polls an index every 2 to 3 seconds until it is `ready` or `failed`; there is no live stream yet (layer 11). The contract notes that matter most to a frontend since layer 5 are in `api/README.md`: a fragment's text is shown as plain text, the resolve hash and a run's hash differ, and a search response can reach about 2.25 MB. Since layer 6 the first of them is that an answer is plain text, never HTML or Markdown, and its links and images are never loaded automatically.

> [!NOTE]
> **Decision:** the API contract is OpenAPI 3.1 YAML in `docs/api/` (2026-11-26). A machine-readable contract lets the frontend be built (and its client generated or checked) without reading the backend code, and it is frozen in layer 11.

## 9. Findings deferred to later layers

The audits of layer 1 found these; none was exploitable with the layer-1 code, because there were no accounts or documents yet. They are listed so they are not lost. The three that belonged to layer 2 are done.

> [!NOTE]
> **Decision:** these findings wait for the layer that makes them matter (2026-11-26):
>
> - ~~A separate low-privilege database role for the API (layer 2, before users exist).~~ Done in layer 2 (section 5, "Database roles").
> - ~~Token revocation, `aud` and `iss` claims, and reading a fresh role from the database instead of trusting the one inside the token (layer 2).~~ Done in layer 2 (section 6, "Tokens and revocation").
> - ~~A per-address limit before authentication, and a length cap on the email used in rate-limit keys (layer 2).~~ Done in layer 2 (section 6, "Limits").
> - Requiring `CORS_ORIGINS` and `TRUSTED_PROXIES` to be set when the API is exposed (layers 11 and 13).
> - ~~A size cap on model responses (layer 6, when answers are read).~~ Done on 2026-12-18 (section 5, "Model calls"); chat answers use the same cap since layer 6.
> - Image and model digests (layers 5 and 13).

The audits of layer 2 found these, which wait too:

> [!NOTE]
> **Decision:** these findings from the audit of layer 2 wait for the layer that makes them matter (2026-11-26):
>
> - A limit per account on failed logins across addresses (a slowdown or an alert, not a lockout, which would let anyone lock the owner out), and a cap on scrypt jobs running at once (layer 10 or 13).
> - A check of new passwords against a list of breached passwords. It needs a list download, so it needs the owner's approval.
> - `ALTER DEFAULT PRIVILEGES` in migration 002 applies only to objects created by the role that ran it, so migrations must always run as the same owner role (an operations note, layer 13). Layer 3 touched it: the explicit `REVOKE` on `default_profile` and the column grants on `profiles` rely on the same default privileges.
> - Rate-limit counters are in memory and reset when the API restarts; fine for one process (revisit if the API ever runs as several).
> - The frontend keeps the token in memory and clears it on a 401 (layer 11, in the contract notes; already written in `docs/api/`).
> - `TRUSTED_PROXIES` must match the tunnel, or every user shares one address and one counter (layers 11 and 13, already deferred above).

The audits of layer 3 found these, which wait too:

> [!NOTE]
> **Decision:** these findings from the audit of layer 3 wait for the layer that makes them matter (2026-11-27):
>
> - ~~The combination topK × neighbors × chunk size has no cap. A prompt-size budget against `num_ctx`, refusing what does not fit (layer 6).~~ Done in layer 6 for answers (section 14, D6).
> - Settings within the caps that would make the small model fail every time and force an escalation, for example `minScore` 1 or `maxTokens` 1 in structured mode. Abstain instead of escalating when the user's own settings caused it, and cap escalations per user per day (layer 8).
> - ~~Logout and login give a fresh per-user rate-limit counter, because its key holds the token version. A second counter by user id only (layer 10).~~ Done for the question limiter in layer 5 (`keyBy: "userId"`, section 12). The upload and index-creation counters, and the general limit, keep the token version in their key (I2 of layer 4 stays deferred to layer 10).
> - ~~Never accept a snapshot or a hash from the client, and cache keys must include the user and the document or index ids (layer 5).~~ Done in layer 5 (section 12): the search schema has no such field, so Joi refuses it, with tests; layer 5 adds no cache, and a future one must key on the user, the index and the hashes.
> - ~~Index-time settings in per-request overrides could trigger index builds. Refuse unless the index exists, and cap builds per user (layer 4).~~ Done in layer 4 (O7, section 11, "Decisions"): builds start only in the document services, and the builds are capped.
> - CORS is open by default (already deferred to layers 11 and 13).
> - Model digests in the snapshot (layers 5 and 13; layer 5 decided to leave them to 13, section 12, D2); ~~interim consumption caps (layers 5 and 6)~~ done for questions in layer 5 (section 12) and reused for answers in layer 6 (section 14); the harness exemption (layer 10); ~~a run kind in layer 5, so retrieval-only runs ignore the answer settings~~ done in layer 5 (D1).
> - The startup check does not verify that `rag_lab_api` still has only `SELECT` on `default_profile` (defence in depth).
> - ~~A top-level unknown field in a body still echoes its key whole (Joi's `"<key>" is not allowed`); only setting keys are cut.~~ Done in layer 6 (section 14, D9).
> - ~~There is no test yet for a default profile moved to another version while the server runs.~~ Done in layer 5: one test on resolve and one on the search, both a generic 500.

The audits of layer 4 found these. Two are done, and the rest wait (see section 11 for what was built):

> [!NOTE]
> **Decision:** closed by layer 4 (2026-11-27):
>
> - ~~O7: index-time overrides could trigger builds.~~ Done: builds start only in `createDocumentService` and `createDocumentIndexService`; `findReadyIndexService` never builds; `POST /v1/configuration/resolve` is a dry run.
> - ~~RAG Web's F10 (how an indexing job reacts to a failed call to Ollama).~~ Done: after a failed batch the worker asks Ollama what it has installed. If it does not answer, the index goes back to the queue and no attempt is counted; if it answers, the failure counts as an attempt, and the third one fails the index (section 11, "Failure and retry").

> [!NOTE]
> **Decision:** these findings from the audit of layer 4 wait for the layer that makes them matter (2026-11-27):
>
> - ~~**O4, required for layer 6 and the owner's top priority.** The owner said to avoid prompt injection at all costs. The stored text of a document keeps invisible characters (zero-width, bidirectional controls, Unicode tag characters) that can hide instructions. Filtering them when the text is stored would break composed emoji and scripts such as Persian, so layer 6 must do three things when it builds the prompt: filter those characters, fence each chunk as quoted data, and instruct the model that document text is data and never instructions. The layer 6 planner must treat this as a must-have, with tests. It is also in [design section 13](design.md#13-build-order).~~ Done in layer 6, with tests (section 14, "The prompt"). The residual risk of visible instructions is listed below, with the layer 6 findings.
> - ~~I1: a malformed JSON or an unknown key can echo part of the sender's own body back to the sender. It goes to the shared middleware with the contract, in layer 6 or 11.~~ Done in layer 6 (section 14, D9).
> - I2 (layer 10): a new login starts the upload counter from zero, because the counters are keyed by user and token version (related to the per-user limit finding of layer 3, above).
> - I6 (layer 10): the caps count indexes, not chunks, so a 300-character index costs about 17 times what a 5000-character one does. Layer 10's accounting should weigh the work.
> - F6 (layer 13): the size of the connection pool.
> - ~~O3 (layer 13): the answers of Ollama are read with no size limit.~~ Done on 2026-12-18 (section 5, "Model calls").
> - O5 (layer 13): the model is identified by its name, not its digest (already deferred with the image and model digests).
> - F9 (pending the owner's live test): a 5000-character chunk of dense text (CJK) may exceed the embedding model's context. With `truncate: false` the batch would fail instead of being cut. If it is confirmed, it is an evaluated value and goes through experiment E1.
> - From the plan: chunk offsets and a `chunker` column (E1); cleanup of old `index_build_usage` rows; the GPU work of deleted builds in layer 10's accounting; queue positions as live events (layer 11); ~~the vector-index measurement, and resolve with a `documentId` (layer 5)~~ resolve with `documentId` is done in layer 5, and the harness that measures the vector index is built (the decision waits for its numbers, section 12); ~~the model warm-up (layer 6)~~ done in layer 6 (section 14, D8); the owner's 1-day document lifetime (layer 13).

> [!NOTE]
> **Decision:** closed by layer 5 (2026-11-27): ~~the leftovers of F12/I9~~ (nine log sites took an error object; all fixed and scanned, section 5 "Logging"), ~~the disabled users' queued builds counting toward `MAX_QUEUED_INDEX_BUILDS`~~ (D9 (b), section 12), ~~interim consumption caps for questions~~ (section 12), ~~a run kind~~ (D1), ~~never accept a snapshot or a hash from the client~~ (D1 and the schema), and ~~the missing test for a default profile at another version~~.

The audits of layer 5 found these. They wait for the layer that makes them matter (2026-11-27, the list the owner approved after the audit; the findings that were fixed are in section 12):

> [!NOTE]
> **Decision:** these findings from the audit of layer 5 wait for the layer that makes them matter (2026-11-27):
>
> The letters and numbers below are the ones of layer 5's audit, so they are not the same findings as the layer 4 items with the same name above.
>
> - O1 (layer 10): per-account caps for the harness account, instead of the owner raising the caps in `.env` for a sweep.
> - O3 (layer 13): a model digest stored with each index, and a 409 when a question's digest differs from its index's (D2; the harness only records the digests).
> - ~~O5 (layer 13): the body size of Ollama's answers is not limited (the same as O3 of layer 4; the cheap part, the range of `prompt_eval_count`, is done).~~ Done on 2026-12-18 (section 5, "Model calls").
> - I2 (documented; the budget is layer 6's): a search response can reach about 2.25 MB at the largest `topK`, `neighborWindow` and `chunkSize`. It is in the contract notes; the prompt budget of layer 6 is the separate limit of an answer and does not apply to a search.
> - F10 (documented): the resolve hash never equals a run's hash, because they cover different settings. It is a contract note, not a change.
> - I7 (a contract note): the frontend must show fragment text as plain text, never as HTML.
> - I10 (documented): the harness reads the models' digests from its own `OLLAMA_BASE_URL`, which is not checked against the API's.
> - ~~A cancel releases the model's turn while Ollama may still be working on the request (layer 6, with the answers).~~ Decided in layer 6: the turn is still released at the abort, and an aborted long generation was measured to free Ollama at once (section 14, D11).
> - I3 (layers 11 and 13): CORS stays open by default and the image and model digests are not pinned (already deferred above).
> - Also still deferred, from the plan: I6 (layer 10), the startup check of the API role's grants (layer 13, defence in depth), caps on escalations (layer 8), F9 (the harness reports failed indexes; the 5000-character dense-text finding stays with the owner's live test), cleanup of old `index_build_usage` and `question_usage` rows (layer 10 or 13; runs are kept as history), the 1-day document lifetime (layer 13), CORS and `TRUSTED_PROXIES` (layers 11 and 13), F6 the pool size (layer 13), and the in-memory admission (one process only; layer 13 revisits it). ~~I1 and the echo of top-level unknown keys, the prompt budget, O4 and the model warm-up.~~ Done in layer 6 (section 14); the harness still leaves its first search out of the latency.

> [!NOTE]
> **Decision:** these items stay open after the byte cap on Ollama's answers (2026-12-18):
>
> - The 200-character snippet of a GET error answer reaches the log without removing control characters, so the model server could inject log lines (already so before; low).
> - The 800-byte bound on the body of a GET error answer is not pinned by a test.
> - The harness's `src/eval/apiClient.ts` reads the API's answers with no byte limit (already so before; the harness belongs to another task).
> - ~~A future `/api/chat` answer needs its own cap (layer 6).~~ Decided in layer 6: a chat answer is read with the same cap (section 14, D7). A streamed (NDJSON) answer still needs its own, derived from its token caps and read line by line (layer 11).

The audits of layer 6 (2026-12-29) found nothing critical or high. One suspicion was refuted by a live test: `[img-0]` does not break an answer. What was fixed is in section 14; the rest waits:

> [!NOTE]
> **Decision:** these findings from layer 6 wait for the layer that makes them matter (2026-12-29). The letters and numbers are the ones of layer 6's audit, not the same findings as items of earlier layers with the same name.
>
> - **Residual risk of injection (O4).** Visible instructions in a document still reach a 4B model. The impact is bounded: the model has no tools, nothing is fetched, and it reads only the caller's own document.
> - An adversarial set that measures visible injection, compared by prompt id (layer 7/E2).
> - Recalibrating `PROMPT_TOKEN_MARGIN` from the stored estimates and counts (E2). An exact fit needs the tokenizer (layer 9).
> - O6 (layer 10): a daily total of questions for all users together.
> - F3 (layer 10): measuring the index before admission (10 to 25 ms of CPU for the largest document at the default cap, plus the read, bounded today by the per-minute limit).
> - O7 (an evaluated change, through the experiment loop): the filename repeated in every fragment of the prompt.
> - O8 (an evaluated change, through the experiment loop): embedding the filtered text.
> - ~~Layer 4's `sanitizeText` deletes form feeds, vertical tabs and U+0085 at upload, which can join words of text taken from PDFs. Not fixed in layer 6.~~ Fixed on 2026-12-29: where nothing else separates the words, they become a line feed (section 11, "The text"). Documents already stored are not repaired.
> - F7 (layer 13): a forced shutdown can leave one question uncounted.
> - The cap of a streamed answer (NDJSON, layer 11).

> [!NOTE]
> **Decision:** the audit of the fix to the text cleaning (2026-12-29) found these, all older than the fix; they are not fixed in it:
>
> - ~~The cost of Unicode normalization (`normalize("NFC")` on an uploaded text and its filename) is not bounded for hostile input. It waits for its own fix, before the project is public.~~ Fixed on 2026-12-29 (section 11, "The text").
> - ~~The cleaning normalizes and converts line endings before it deletes control characters, so in rare texts the stored text is not NFC and the same text can have two hashes. The harness cleans until the text is stable, so it is safe.~~ Fixed on 2026-12-29: the deletions come first (section 11, "The text"). Documents already stored are left alone.
> - ~~A comment in `documents.service.ts` understates how much normalization can lengthen a text; the check itself is right.~~ Fixed on 2026-12-29.
> - An evidence quote that contains U+0085 is never found by the harness, and its case is reported as unmatched.

> [!NOTE]
> **Decision:** the audits of the bound on normalization (2026-12-29) found these, all older than that change; they are not fixed in it:
>
> - A request body with very many unknown fields costs more work than it should, and can be answered 500 instead of 400.
> - A logout and a login restart the per-minute counters of uploads and index builds, which are keyed by the token version (I2 of layer 4, layer 10).
> - An upload is cleaned and cut in chunks before the caps on builds are looked at (only the documents cap is checked first).
> - An email is lowercased after NFC and not normalized again, so for a few letters two spellings of an address are two accounts. Only admins create accounts.
> - The failed-login counter per email measures the length of the trimmed value as sent, the validator that of the composed one.
> - A filename accepts lone surrogates and some invisible characters.
> - An empty `CORS_ORIGINS` allows any origin, with no warning at startup (requiring it is already deferred above, layers 11 and 13).
> - The index is measured before admission: F3 of layer 6, listed above (layer 10).

## 10. Process metrics

How much the agent team uses and costs is measured per loop (a feature or an experiment, from its start to the merge of its pull request), so loops can be compared and the owner can see where the usage goes. It measures the development agents, not the application's token accounting ([design section 14](design.md#14-process-metrics); the application's is [section 5](design.md#5-token-accounting-as-fine-as-possible)).

The tool is `.claude/metrics/usage-report.mjs`, a Node script with no dependencies and its own tests (`node --test .claude/metrics/tests/`), run by the orchestrator. It reads the Claude Code transcripts of this project and keeps only numbers and names: model, token counts, time, session, agent type and description, and the working folder relative to the repository.

| Command | What it does |
|---|---|
| `begin <branch>` | Records that a loop starts now, and which session runs it |
| `collect` | Reads the transcripts, adds the new calls to `calls.jsonl` and copies the transcripts (gzip) |
| `windows` | Shows each loop's time span, how many calls fall in it, overlaps, and the calls that are ambiguous or unattributed |
| `report <branch>` | Prints the usage part of a loop's report; `--write <file>` puts it between the `usage-report` markers of that file |
| `summary` | The table of all loops; `--write <file>` puts it between the `usage-summary` markers |

Everything it stores goes to `RAG_LAB_DATA_DIR\usage\`: `calls.jsonl` (one record per call), the begin markers, `overrides.json` (manual attribution), Claude Code's own cost estimates and `transcripts\` (the gzip copies). The script refuses a data folder inside the repository, and `.gitignore` ignores `*.jsonl` and `*.jsonl.gz`. The reports are in `docs/process/`, one per pull request, described in `docs/process/README.md`; they never show message text, paths, user folders, session titles or full session ids, and an agent description that names a path is hidden whole.

> [!NOTE]
> **Decision:** the source of the numbers is the Claude Code transcripts, not the totals in the agents' completion notifications (2026-11-26). The notifications' totals do not match the transcripts, and the transcripts hold every call with its model and token counts.

> [!NOTE]
> **Decision:** each model call counts once, deduplicated by message id (2026-11-26). Claude Code writes one row per content block of an answer, and side or resumed sessions copy their parent's history, so counting rows would count the same call two or more times.

> [!NOTE]
> **Decision:** records, markers, overrides and transcript copies live in `RAG_LAB_DATA_DIR\usage\`, never in the repository (2026-11-26). They describe the owner's sessions and work, and the repository will become public. Claude Code deletes old transcripts after `cleanupPeriodDays`; the owner's user setting was raised to 365 days, and the copies keep the data anyway.

> [!NOTE]
> **Decision:** a loop runs from `begin <branch>` to the merge of its branch, and a call is attributed to a loop by rule (2026-11-26). The session that ran `begin` belongs to that loop; an agent belongs to the loop its first call fell in; when two loops overlap the worktree decides, and otherwise the call is "ambiguous" and is resolved by hand in `overrides.json`. Nothing is forced into a loop, because a wrong guess would corrupt the comparison without showing. Merges are read from `main` and `origin/main`, because the owner merges on GitHub and the local `main` may not be pulled yet. Each loop gets a fresh orchestrator session, so one session's cost is not split across loops.

> [!NOTE]
> **Decision:** layer 1, pull requests #1 and #2 and the setup committed straight to `main` were attributed by hand (2026-11-26), from the orchestrator's tool calls and the merge commits, because the script did not exist then. The owner confirmed the windows.

> [!NOTE]
> **Decision:** one loop runs at a time (2026-11-26, confirmed by the owner), so that costs do not run away. In layer 1 it did not hold (pull requests #1 and #2 overlapped it), which is why the attribution handles overlaps instead of assuming there are none.

> [!NOTE]
> **Decision:** cost is the "API-equivalent cost": what the tokens would cost on the Claude API, from `.claude/metrics/prices.json` (taken from the pricing page of the Claude API docs, prices of 2026-12-29) (2026-11-26). A subscription plan bills differently, so it is a measure for comparing loops, not a bill. Thinking tokens are inside the output and are not charged twice. A price that cannot be computed (an unknown model, a missing rate, web searches) is never guessed: the report says the cost is incomplete and why. Claude Code's own running estimate is shown for comparison only, and a gap between the two is reported, not corrected.

> [!NOTE]
> **Decision:** each pull request gets a process report, in `docs/process/NN-<name>.md` and in the pull request body (2026-11-26): decisions the AI took without asking, plan against what was done, findings funnel, test quality, rework, and the generated usage part. The orchestrator writes it, because it measures the agents' own work, and the docs-keeper may not write `docs/process/`.

> [!NOTE]
> **Decision:** `.claude/metrics/` is out of the agents' reach, like the hooks, and the invisible-character test scans it (2026-11-26). No role writes the script, and the experiment-runner, lab-reporter and analyst no longer read `RAG_LAB_DATA_DIR\usage\`, so the numbers cannot be changed by the agents they measure.

> [!NOTE]
> **Decision:** no role may Grep or Glob the root of the data folder (2026-11-26). A Grep there also read the data folder's `.env`, a gap found while testing, and a Glob there lists the names of the transcript copies in `usage\`. The Glob part was added by the orchestrator after the independent review, without asking the owner.

> [!NOTE]
> **Decision:** path components lose trailing dots and spaces before the hook compares them, and a component with a colon is denied (2026-11-26). This was decided by the orchestrator after the independent review, without asking the owner; the owner can reverse it. Windows reads `name.`, `name ` and `name::$INDEX_ALLOCATION` as the same folder as `name`, and a component such as `.env::$DATA` is an alternate data stream of `.env`, so the old comparison could be bypassed. It also tightens the older rules (`.env`, the lab notebook).

Planned, not built: a chart of usage across loops, once two or three layers have data; and Stryker mutation testing later, which is a new dependency and needs the owner's approval.

## 11. Documents and indexes (layer 4)

Users upload a document as text. The API stores the cleaned text, cuts it in chunks, embeds the chunks with `qwen3-embedding:0.6b` in a background queue, and stores the vectors. One document has one index per chunk size and embedding model. Layer 5 searches the vectors (section 12). The routes follow the layered pattern (`documents.routes.ts` and its nested `documentIndexes.routes.ts`, their controllers, `documents.service.ts`, `documentIndexes.service.ts`, `indexing.service.ts`, `indexingQueue.service.ts`, `modelTurn.service.ts` and `events.service.ts`, `documents.validator.ts` and `documentIndexes.validator.ts`); the exact bodies, messages and status codes are in the [API contract](api/openapi.yaml). It is numbered 11 so that the numbers of sections 8 to 10, which other documents cite, did not change.

### Endpoints

All are protected (a token), counted in the per-user limit of 120 requests per minute, and only ever show the caller's own documents.

| Method and path | What it does |
|---|---|
| `GET /v1/documents` | The caller's documents, newest first, each with its indexes (by chunk size, then model). Never the text |
| `POST /v1/documents` | Body `{ filename, text, chunkSize?, embeddingModel? }`. Stores the document and queues its first index; `202` |
| `GET /v1/documents/:id` | One document with its indexes |
| `DELETE /v1/documents/:id` | Deletes the document, its indexes and their chunks; aborts a build in progress |
| `POST /v1/documents/:id/indexes` | Body `{ chunkSize?, embeddingModel? }`, optional. A new index: `202`. One already queued, indexing or ready: `200`, nothing built. A failed one: queued again, `202`, counts as a build |
| `GET /v1/documents/:id/indexes/:indexId` | The state of an index. The client polls it every 2 to 3 seconds |
| `DELETE /v1/documents/:id/indexes/:indexId` | Deletes the index (this is how a build is cancelled); aborts it when in progress |

A document is `{ id, filename, characterCount, contentHash, createdAt, indexes }`; its text and its owner are never returned. An index is `{ id, documentId, chunkSize, embeddingModel, status, chunkCount, embeddedCount, embeddingTokens, attempts, error, queuePosition, createdAt, queuedAt, startedAt, finishedAt }`. `queuePosition` is the place among the queued indexes of the active users in the order the worker takes them (1 is next; the builds of a disabled user are not ahead of anyone, since layer 5), and `null` when the index is not queued. A document that is not the caller's, one that does not exist and an id that is not a UUID are the same 404 "Document not found", an admin's request included; an index of another document, or an id that is not a UUID, is a 404 "Index not found".

`GET /v1/configuration` also tells a client the limits it needs for an upload form and a build button: `documents` (`maxPerUser`, `maxCharacters`, `maxFilenameLength`) and `indexes` (`maxActivePerUser`, `maxBuildsPerDay`, `maxBuildsPerDayTotal`); layer 5 adds `questions` (`perMinute`, `maxPerDay`, `maxSeconds`, `maxCharacters`).

### Tables

- `documents` (migration 006): `id` (UUID), `user_id` (`ON DELETE CASCADE`), `filename` (1 to 255 characters), `text` (never empty), `character_count` (UTF-16 units), `content_hash` (SHA-256 of the stored text in lowercase hex) and `created_at`. A unique index on `(user_id, content_hash)` makes the same text one document per user. The API role cannot `UPDATE` it at all.
- `document_indexes` (migration 007): `id` (UUID), `document_id` (`ON DELETE CASCADE`), `chunk_size`, `embedding_model`, `status` (`queued`, `indexing`, `ready` or `failed`), `chunk_count`, `embedded_count`, `embedding_tokens`, `attempts`, `error` (at most 500 characters), `created_at`, `queued_at`, `started_at` and `finished_at`. `UNIQUE (document_id, chunk_size, embedding_model)`, and a check that a ready index has every chunk embedded. The index `(status, queued_at, id)` serves the claim. The API role may `UPDATE` only the state columns.
- `chunks` (migration 007): `index_id` (`ON DELETE CASCADE`), `chunk_index`, `text` and `embedding vector(1024)`, with `(index_id, chunk_index)` as the primary key. The rows are written, without a vector, in the transaction that queues the index; the build fills the vectors in. The API role may `UPDATE` only `embedding` and cannot `DELETE`: the chunks of a deleted index go with it through the cascade. There is no vector index (HNSW or IVFFlat): the search is exact (still so in layer 5; the harness measures it, see section 12).
- `index_build_usage` (migration 008): one row for every build the API accepts (`user_id`, `accepted_at`), with indexes on `(user_id, accepted_at)` and on `accepted_at`. The daily limits count these rows, so deleting a document or an index does not give a build back. The API role can only insert and read.

### The text

The browser extracts the text; the server never receives a file. `sanitizeText` cleans it before anything else uses it, in this order: a half of a surrogate pair without its other half becomes U+FFFD; control characters (except tab, line feed, carriage return and the three below) and the byte order mark are removed; CRLF and CR become LF; vertical tab, form feed and next line are handled as below; the runs of combining marks are checked; the text is normalized to Unicode NFC; the runs are checked again; and the ends are trimmed. Deleting first means a removed character no longer keeps a letter and its mark, or a CR and its LF, apart. A long run of combining marks can make Unicode normalization very slow, so the run is bounded: more than 30 in a row (`MAX_COMBINING_MARKS_IN_A_ROW`, the number of Unicode's Stream-Safe Text Format, UAX #15), counting with the combining marks the few other characters that join the one before them, is a 400 "The text has more than 30 combining marks in a row", with no `details`. It is checked before and after normalizing, so what is stored is always accepted by a second cleaning. Ordinary Korean text is not affected. Three of the control characters can be all that separates two words: vertical tab (U+000B), form feed (U+000C) and next line (U+0085). A run of one or more of them becomes one line feed when no whitespace touches it on either side, and is removed when whitespace does; the other removed characters are deleted first and count as absent when this is decided (U+001C to U+001F are among them). A text with nothing left is a 400 "The document has no readable text". The stored text, its hash and its chunks all come from the cleaned text. The length limit is `MAX_DOCUMENT_CHARACTERS` (1,000,000 by default, at most 5,000,000), in UTF-16 units, checked by the validator on the text as sent and again on the cleaned text (normalization can make a text longer). The body limit of the upload route is derived: 3 bytes per allowed character plus 16 kB (`DOCUMENT_BODY_LIMIT`), so about 3 MB by default, much more than the 16 kB of the configuration routes. The filename is trimmed and normalized to NFC, has 1 to 255 characters, and refuses control characters and the invisible marks that reverse the direction of text (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069).

The short fields a client types that are normalized (email, filename and profile name) go through one rule (`normalizedStringRule`): a value whose trimmed length is over 4 times the field's limit is refused before it is normalized, with the same length message as before (4 is the most one composed character can take when decomposed, so nothing accepted before is refused). Such a value reports only its length problem. The harness cleans each evaluation document the same way and stops with "The document <name> cannot be used: <message>" for one the server would refuse.

The text is stored with its line breaks. The chunker is RAG Web's `chunkText` as it is: whole words, every run of whitespace (line breaks included) collapsed to one space, no overlap, a word longer than a chunk cut by code point so a pair of surrogates is never split, and a size in characters of at least 2. Each index applies it to the stored text at its own size, so any size can be built later without uploading again.

A document stored before 2026-12-29 is left as it is: a new index of it is still built from its stored text, where those three characters were already deleted, so joined words cannot be detected or repaired. Uploading the original file again tells. A 409 "You already have a document with this text" means the stored copy was fine. A 202 means the cleaned text is different, so the old copy most likely had joined words and can be deleted (more rarely, a deleted character had kept a letter and its mark, or a CR and its LF, apart); the new one uses a document place and a build.

Invisible characters other than those removed above (zero-width characters, direction controls, Unicode tag characters) stay in the stored text on purpose. Layer 6 filters them when it builds a prompt (section 14, "The prompt").

### Index states

| From | To | When |
|---|---|---|
| (none) | `queued` | `POST /documents` or `POST /documents/:id/indexes` accepts a new index |
| `queued` | `indexing` | the worker claims it |
| `indexing` | `ready` | every chunk has its vector |
| `indexing` | `failed` | a malformed answer, the model is not installed, the third dropped batch, an error with its own message, or a model that is not allowed any more |
| `indexing` | `queued` | Ollama is away, a dropped batch with attempts left, the worker is stopping, a restart, or a build stuck for a minute |
| `failed` | `queued` | `POST /documents/:id/indexes` for the same size and model (counts as a build) |
| any | (deleted) | `DELETE` of the index or of its document |

- `queued`: in the line. A new or re-queued index joins it with `queued_at` now; the worker takes the oldest first.
- `indexing`: the worker has claimed it and is embedding its chunks in batches of 10. `embedded_count` counts the chunks that hold a vector and `embedding_tokens` the tokens Ollama reported for them. Each batch is stored before the next one starts.
- `ready`: every chunk has its vector. The statement that sets it refuses to run while one is missing, so a ready index never has a hole.
- `failed`: see `error`. A failed index keeps its chunks and the vectors it has; `POST /v1/documents/:id/indexes` queues it again with the same id, attempts back to 0 and a new queue time, and that counts as a build.
- An index goes from `indexing` back to `queued` (with its vectors and tokens kept) when Ollama is away, when a batch failed and attempts are left, when the worker is stopped, when the server restarts, and when it stays `indexing` for a minute without being the one this process runs.
- There is no `cancelled` state: deleting the index, or its document, is cancelling.

### The queue and the worker

The queue is the `document_indexes` table, not a second system. `indexingQueue.service.ts` decides which index runs and when; `indexing.service.ts` does the work of one index.

- **The claim.** One `UPDATE ... WHERE id = (SELECT ... WHERE status = 'queued' AND the owner is active ORDER BY queued_at, id LIMIT 1 FOR UPDATE OF di SKIP LOCKED) RETURNING ...` takes the oldest queued index of an active user and marks it `indexing`; it reads the owner in the same statement, for the events. `SKIP LOCKED` keeps two workers, if there ever were two, from taking the same one.
- **The worker.** One in-process worker, started by `server.ts` after the database check (see "The worker starts after the check" below), builds one index at a time until the queue is empty, an index went back to the queue (so the loop stops until the next round) or it is stopped. Calls made while it runs share the same run, so an index is never built twice in parallel. It polls every 10 s (a timer that does not keep the process alive) to put stuck builds back and to wake itself; a new index wakes it at once.
- **The wake flag.** `notifyIndexQueuedService` sets a flag every time, whether or not a run is going on, and starts a run only when the worker is started and idle. The loop clears the flag before it looks at the queue and reads it after an empty look, with nothing awaited between that read and the end of the run, so an index queued while the loop was finishing its last look is never left for the poll.
- **One request at a time.** Each batch of 10 chunks goes to Ollama through `runWithModelTurnService`: one request at a time for the whole API, first come first served. The turn is per batch, so a later question waits for at most one batch, never for a whole document. A caller that no longer needs the turn leaves the line when its signal aborts; the line also supports a maximum wait and tells each waiter its place.
- **Storing a batch.** `storeBatch` runs in one short transaction after the model call (no transaction is open while the model works): it locks the index row first (`FOR NO KEY UPDATE`, only while the index is `indexing`), fills the vectors of that batch, and sets `embedded_count` from the chunks themselves and adds the tokens. A delete takes the index row and then its chunks through the cascade, so taking the chunks first would deadlock with it; locking in the same order makes the second one wait for the first. If the index is gone, nothing is stored and the build ends quietly. A build continues where it stopped: it reads only the chunks without a vector.
- **Disabled users.** The claim joins the owner and skips an index whose owner is disabled: it stays queued and unchanged, uses none of the model's time, and is built when the account is active again. Since layer 5 it no longer counts in the queue cap while it waits, and it is not ahead of anyone in `queuePosition` (section 12, D9).
- **Recovery.** At startup, before the worker, every index left `indexing` by a stopped server goes back to `queued`, keeping its vectors, its tokens and its attempts (an interrupted build is not a failed attempt). While the server runs, an index still `indexing` a minute after it started that is not the one this process runs goes back too: an error after the claim (the database failing in the middle) would otherwise leave it for ever, and its owner could not start another build.
- **Cancelling.** A delete removes the row first and then calls `abortIndexBuildService`, which aborts the request in flight when it is that index's (or that document's): the worker cannot take the row again in between, and the model server stops working on chunks nobody wants. The aborted build puts the index back quietly, and a deleted one matches nothing. Stopping the worker aborts the same way.
- **Events.** The worker emits `started`, `progress` (`embeddedCount` of `chunkCount`), `ready` and `failed`, each with the index and its owner and no text, through the observer in `events.service.ts`. Today `server.ts` writes them to the log by index id; the live stream to the owner is layer 11.

### Failure and retry

Only the call to Ollama is guarded: what it throws says something about the model server. What that means:

| What happened | What the worker does | Attempt counted |
|---|---|---|
| The caller's signal aborted (a delete, or the worker stopping) | Puts the index back in the queue quietly | no |
| An `AppError` that is not unavailable or timeout | Fails the index with that error's message | no |
| A malformed answer (`MalformedModelAnswerError`: a body that is not JSON, the wrong number or size of vectors, a number beyond the float4 range, all zeros, no token count) | Logs it and fails the index at once with "Indexing failed" | no |
| Ollama unreachable, a timeout, or an error answer | **Probes**: asks Ollama once what it has installed (`GET /api/tags`, 2 s timeout), then see below | see below |
| The model of the index is not among the allowed models any more | Fails with "The embedding model of this index is no longer allowed", without calling Ollama | no |
| A database error (reading the chunks, storing a batch) | Goes up as it is: no probe, no attempt, the index is not failed. It stays `indexing` until the stuck-build requeue puts it back | no |

The probe decides:

- It does not answer (the connection fails, or the 2 s timeout): Ollama is away, which is not the index's fault. The index goes back to the queue with its attempts unchanged and the queue stops until its next round.
- It answers with a list and the model is not in it: the build can never succeed, so it fails at once with "The embedding model is not installed on the model server".
- It answers with a list that has the model, or answers with something that is not a list (an error status, a body that cannot be read): Ollama is up, so the batch was dropped and counts as an attempt. At 3 attempts (`MAX_INDEXING_ATTEMPTS`) the index fails with "Indexing failed"; before that it goes back to the queue. A server that is up and broken must run out of attempts and not be asked for ever.

A timeout takes the probe path like any other failure (changed in round 2): a request that timed out because Ollama is loading a model must not fail the index or spend the user's daily builds. The messages in `error` are written to be shown; the text of a chunk is never logged or returned.

### Limits

| Limit | Variable (default, range) | Over it | Counts |
|---|---|---|---|
| Documents per user | `MAX_DOCUMENTS_PER_USER` (3, 1 to 1000) | 409 | the user's stored documents; nothing is deleted automatically |
| Upload requests | `UPLOAD_REQUESTS_PER_MINUTE` (5, 1 to 1000) | 429 | per user per minute, every request, before the body is read |
| Index-creation requests | the same value, a separate counter | 429 | `POST /documents/:id/indexes` per user per minute, every request (also the ones that find the index already there), before the body is read |
| Builds in progress per user | `MAX_ACTIVE_INDEX_BUILDS_PER_USER` (1, 1 to 100) | 409 | the user's queued and indexing builds, whichever document they belong to |
| Builds waiting in the queue | `MAX_QUEUED_INDEX_BUILDS` (20, 1 to 1000) | 503 | queued builds of all active users together; the build running and the queued builds of disabled users are not counted |
| Builds per user per day | `MAX_INDEX_BUILDS_PER_DAY` (6, 1 to 1000) | 429 | the user's rows of `index_build_usage` in the last 24 hours, uploads included; deleting does not give a build back. The default 6 is the number of allowed chunk sizes |
| Builds per day, all users | `MAX_INDEX_BUILDS_PER_DAY_TOTAL` (100, 1 to 10000) | 429 | every user's rows of the last 24 hours; bounds the GPU time |
| Document length | `MAX_DOCUMENT_CHARACTERS` (1,000,000, 1 to 5,000,000) | 400 | UTF-16 units, on the text as sent and again after cleaning |
| Upload body | derived: 3 bytes per character plus 16 kB | 413 | before the body is parsed |
| Combining marks in a row | `MAX_COMBINING_MARKS_IN_A_ROW` (30, a constant in `indexing.config.ts`, not a variable) | 400 | the document's text, before and after NFC; nothing is stored and no build is counted, but the request counts in the uploads per minute |
| One request to Ollama | `OLLAMA_TIMEOUT_MS` (120000, 1000 to 600000) | the probe path above | one batch |
| One answer of Ollama | derived: `MAX_OLLAMA_ANSWER_BYTES`, 479,296 bytes (not a variable) | `MalformedModelAnswerError`, the generic 500 or "Indexing failed" | the bytes of the body, on the decompressed stream; a `Content-Length` over it is refused before reading |

The caps on starting a build are checked in this order, so the same request always gets the same refusal: documents of the user (409, uploads only), builds in progress (409), builds of the user in 24 hours (429), builds in all in 24 hours (429), the queue (503), and a copy of the same text (409, uploads only). An accepted build inserts its row in `index_build_usage` in the same transaction that inserts the index, and the counts above are read under two locks: the user's row (`SELECT ... FOR UPDATE` on `users`, so two requests of one user are served one after the other) and then a transaction advisory lock (`LOCK_KEYS.indexingQueue`), always in that order so two requests cannot wait for each other. The second lock is what keeps two users from both taking the last place of a global cap. Before the locks, `POST /documents` refuses a user already at the documents cap before it cleans, hashes or cuts the text, and `POST /documents/:id/indexes` runs the whole check without a lock before it reads and cuts the text; both are only a guess, and the check under the locks is what decides. Those request counters are in memory and reset when the API restarts.

### Builds start in one place

Only `createDocumentService` and `createDocumentIndexService` spend the build caps and queue an index. `findReadyIndexService(userId, documentId, { chunkSize, embeddingModel })` is what layer 5's search calls: it never builds and never calls the model, and a document whose index at that size and model is missing, queued, being built or failed is a 409 "This document has no ready index for chunk size N". `POST /v1/configuration/resolve` accepts index-time overrides and stays a dry run.

### The worker starts after the check

`server.ts` starts the worker only once the startup check has passed: at once, or from the background retry when the database was down at startup. First it moves the indexes a stopped server left `indexing` back to the queue; a failure of that recovery does not keep the worker from starting, because the worker also puts stuck builds back. A test or a script that imports the app never starts indexing.

### Reused from RAG Web

`chunkText` as it is (the evaluated chunker), the text cleaning (`sanitizeText`, without the literal byte order mark in the source: it is written from its number; since 2026-12-29 it differs from RAG Web's in what it does with vertical tab, form feed and next line, in the order of its steps and in the bound on combining marks), and the filename rule (plus the length check before normalization). The chunk sizes, the model and the default of 1000 characters are layer 3's settings. No evaluated value changed.

### Tests

The tests use the fake Ollama of `test/doubles/fakeOllama.ts`, which gained the embed endpoint, held requests and a record of what it received, so no model is needed. One integration test, `test/integration/ollamaEmbed.live.test.ts`, talks to a real Ollama and is skipped unless `RAG_LAB_LIVE_OLLAMA_URL` names one; it is how the owner checks F9.

### Decisions

> [!NOTE]
> **Decision:** the owner approved the plan of layer 4 (2026-11-27), taking the planner's recommendation for each of its open decisions except where a decision below says otherwise.

> [!NOTE]
> **Decision (D1):** documents belong to one user (2026-11-27, the owner's decision). Only the owner sees them; an admin gets the same 404 as anyone else, as with profiles, and there is no admin route to documents.

> [!NOTE]
> **Decision (D2):** the transport is JSON `{ filename, text }`, and the client extracts the plain text (2026-11-27, the owner's decision): `file.text()` for a `.txt` file, pdf.js and mammoth in the browser for PDF and DOCX. The server never parses a file and gets no new dependency.

> [!NOTE]
> **Decision (D3):** `MAX_DOCUMENT_CHARACTERS` is 1,000,000 by default with a maximum of 5,000,000, counted in UTF-16 units before cleaning; the body limit is derived (3 bytes per character plus 16 kB); `FILENAME_MAX_LENGTH` is 255 (2026-11-27, the owner's decision). A derived limit moves with the character cap and cannot disagree with it.

> [!NOTE]
> **Decision (D4):** the sanitized text is stored in `documents.text` with its line breaks (2026-11-27, the owner's decision), so any chunk size, and later other chunkers, can be built from it without uploading again. The owner would like a 1-day lifetime for documents later (D15).

> [!NOTE]
> **Decision:** vertical tab, form feed and next line become a line feed only when nothing else separates the words, and documents already stored are left alone (2026-12-29, the owner's decision, with the plan of the fix). Always a line feed was rejected: a page break often comes with a line feed, so it would leave a blank line, a false paragraph for a later paragraph-aware index. Always a space was rejected: it loses a line break, which the stored text keeps on purpose. A text that was not damaged keeps its hash. Stored documents lost the characters, so the damaged ones cannot be detected or repaired; uploading the original file again tells (see "The text"). The 11 evaluation documents contain none of the three characters and their cleaned text is identical before and after, so their hashes and earlier results stand. No evaluated value, migration or dependency changed.

> [!NOTE]
> **Decision:** a document text with more than 30 combining marks in a row is refused with a 400 (2026-12-29, the owner's decision, with the plan). 30 is the number of Unicode's Stream-Safe Text Format (UAX #15), a constant in code. Nothing is stored and no build is counted; the request counts in the uploads per minute. Breaking the run with an invisible character was rejected (the stored text would hold something the user never sent), as was storing the run without normalizing it (the stored text would stop being always NFC). Limits of 64 and 128 were rejected as slower at worst with no known use.

> [!NOTE]
> **Decision:** after the audit, the run also counts the few other characters that join the one before them (conjoining Hangul vowels and finals, two Kirat Rai vowel signs), and is checked before and after normalizing (2026-12-29, the orchestrator's decision, not the owner's; the owner can reverse it). What is stored is then always accepted by a second cleaning, and the harness and the server agree. Ordinary Korean text is not affected. A test compares the set with the Unicode data of the runtime, so a Node upgrade that brings a new character of this kind fails the suite.

> [!NOTE]
> **Decision:** `sanitizeText` deletes before it converts line endings and normalizes (2026-12-29, the owner's decision, with the plan), so a deleted character no longer keeps apart a letter and its mark, or a CR and its LF, and the same text no longer has two hashes that way. A stored document that held such a character would get a new hash if uploaded again; stored documents are left alone. The cleaned text of the 11 evaluation documents is identical before and after, so their hashes and past results stand.

> [!NOTE]
> **Decision:** an email, a filename or a profile name whose trimmed length is over 4 times the field's limit is refused before it is normalized, with the same length message (2026-12-29, the owner's decision, with the plan). The rate limiter and the passwords were already bounded and did not change.

> [!NOTE]
> **Decision:** the API contract goes from 0.7.0 to 0.7.1, because clients can receive a new 400 message (2026-12-29, the owner's decision, with the plan).

> [!NOTE]
> **Decision (D5):** an upload creates the document and its first index and answers 202; a missing `chunkSize` or `embeddingModel` comes from the default profile through the resolver (2026-11-27, the owner's decision). `POST /v1/documents/:id/indexes` answers 202 for a new index, 200 for one that is queued, indexing or ready (nothing is built, no cap is looked at), and 202 for a failed one, which is queued again with the same id and counts as a build.

> [!NOTE]
> **Decision (D6):** the chunker is RAG Web's `chunkText` as it is (2026-11-27, the owner's decision): whole words, whitespace collapsed, no overlap. No evaluated value changed; paragraph-aware chunking is for experiment E1.

> [!NOTE]
> **Decision (D7):** the queue is persisted in the `document_indexes` rows, claimed with `FOR UPDATE SKIP LOCKED`, with one in-process worker that `server.ts` starts after the database check (recovery first), and one Ollama request at a time through the model turn (2026-11-27, the owner's decision). A queue in the table survives a restart without a second system, and one GPU does one thing at a time.

> [!NOTE]
> **Decision (D8):** failure and retry (2026-11-27, the owner's decision; changed in round 2, see O2 below). After a failed batch the worker probes `GET /api/tags` once. Ollama down: the index goes back to the queue and no attempt is counted. Ollama up: attempts + 1, and the index fails after `MAX_INDEXING_ATTEMPTS` = 3. Model missing: it fails with its own message. A malformed answer: it fails at once. This closes RAG Web's F10.

> [!NOTE]
> **Decision (D9):** cancelling is deleting the index or the document (2026-11-27, the owner's decision). The delete aborts the in-flight request, and there is no `cancelled` state.

> [!NOTE]
> **Decision (D10):** the build caps (2026-11-27, the owner's decision; they answer the question left open in design section 12). 3 documents per user (409); 5 uploads per minute; 1 build in progress per user (409); 20 builds waiting in the queue, all users together, running builds not counted (503); 6 builds per user in the last 24 hours, uploads included, deleting not giving a build back, the number of allowed chunk sizes (429); and **100 builds for all users together in the last 24 hours (429), a cap the owner asked for to bound GPU time**. `OLLAMA_TIMEOUT_MS` is 120000. The caps are checked under the user-row lock plus an advisory lock; since round 2 a lock-free pre-check also runs before the text is read and chunked, and `POST /documents/:id/indexes` has its own per-user limit with the value of `UPLOAD_REQUESTS_PER_MINUTE`, a separate counter, counted before the body is read. The exemption for the harness account stays in layer 10.

> [!NOTE]
> **Decision (D11, closes the deferred finding O7):** builds happen only in `createDocumentService` and `createDocumentIndexService` (2026-11-27, the owner's decision). `findReadyIndexService` never builds and answers 409 when the index is not ready. `POST /v1/configuration/resolve` stays a dry run that accepts index-time overrides. A route that reads must not be a way to spend the GPU.

> [!NOTE]
> **Decision (D12):** there is no vector index (HNSW or IVFFlat) until layer 5 measures (2026-11-27, the owner's decision). The search compares the chunks of one index, a few hundred rows, and is exact.

> [!NOTE]
> **Decision (D13):** column grants for the API role (2026-11-27, the owner's decision): `documents` immutable; `document_indexes` `UPDATE` on its state columns only; `chunks` `UPDATE` on `embedding` only and no `DELETE` (the cascade runs as the owner); `index_build_usage` insert-only. A flaw in a route cannot rewrite a document, change what an index is, or give a build back.

> [!NOTE]
> **Decision (D14):** in layer 5 the evaluation harness uploads the evaluation documents through the API as a harness account and reuses them by `contentHash` (2026-11-27, the owner's decision). The same text twice for the same user is a 409, so the harness looks the hash up first.

> [!NOTE]
> **Decision (D15):** there is no automatic deletion of documents for now (2026-11-27, the owner's decision). The owner wants a 1-day lifetime for (non-admin) users later; it is revisited in layer 13, with hosting.

> [!NOTE]
> **Decision (D16):** the embedding tokens are stored as a total per index, the sum of the `prompt_eval_count` of the stored batches (2026-11-27, the owner's decision). Per-chunk counts come with layer 9's tokenizer.

> [!NOTE]
> **Decision:** the audit of layer 4 led to a second round of fixes, and the owner approved the list (2026-11-27). O2: a timeout probes Ollama like any other failure, instead of failing the index at once (this changes D8, with the owner's approval). F2/O1: the lock-free pre-check of the caps and the rate limit of index creation. F1: `storeBatch` locks the index row first, in the order of the delete, so there is no deadlock. F4: a database error is not counted as an Ollama failure (no probe, no attempt, not failed; the index stays `indexing` until the stuck-build requeue), and a non-OK or malformed `/api/tags` answer means "up but broken" (attempts + 1). F3: only a body that arrived whole and is not JSON is a malformed answer; a body cut in the middle counts as unavailable. I3: the indexes of disabled users are skipped and stay queued. F5: vectors must stay inside the float4 range (`FLOAT4_MAX`). F8: the wake flag, so a wake is never lost. F12/I9: logs of unexpected errors carry only name, code and message (`describeError`). I4: a dead export was removed.

> [!NOTE]
> **Decision:** these details were taken by the AI without asking the owner, and the owner can reverse any of them (2026-11-27). An index whose embedding model is no longer allowed fails with its own message and is never sent anywhere. Deleting takes the row out first and aborts the request after, and a request for an index that already exists answers 200 right after the user's lock. A text that is too long only after cleaning is a 400 "Validation error". `ModelTimeoutError` is a class (still a 504 with the same message) so that background code tells a timeout apart by type and not by status. The probe runs outside the model turn. The migrations have one index beyond the plan, `index_build_usage_accepted_at_idx`, for the daily count of all users.

## 12. Retrieval and runs (layer 5)

The first route that calls a model while a request waits: `POST /v1/documents/:id/search` embeds a question, searches one ready index of the user's document exactly, and returns the matching chunks with their neighbors. It also stores one run for each search, and a retrieval-only harness (`npm run eval:retrieval`) measures recall and latency through the API. Answers are layer 6's sibling route (section 14). The routes follow the layered pattern (`documents.routes.ts`, `runs.controller.ts`, `runs.service.ts`, `runs.validator.ts`, plus `retrieval.service.ts`, `questionAdmission.service.ts` and `configurationPreview.service.ts`); the exact bodies, messages and status codes are in the [API contract](api/openapi.yaml). The design is in [design sections 4, 7 and 12](design.md#4-configuration-as-data).

### Endpoints

| Method and path | What it does |
|---|---|
| `POST /v1/documents/:id/search` | Body `{ question, profileId?, overrides? }`; `200` with one run (`fragments`, `configuration`, `configurationHash`, `tokens`, `timings`). Never builds an index |
| `POST /v1/configuration/resolve` | Gains an optional `documentId` and answers `index: { id, status } \| null` for the resolved chunk size and model. Still a dry run |
| `GET /v1/configuration` | Gains `questions: { perMinute, maxPerDay, maxSeconds, maxCharacters }` |

### The search, in order

A refusal at any step stores nothing, and counts toward the day only after the embedding step:

1. The question limiter (`QUESTIONS_PER_MINUTE`, by user id alone) counts the request before the body is read; the body is read with the 16 kB limit; the validator checks it (the question, 1 to 1000 characters after trimming; the six retrieval settings in `overrides`; each of the other five settings is "<Label> does not apply to a search"; anything else, a snapshot or a hash included, is an unknown field).
2. The configuration is resolved with the layer 3 resolver (the profile is checked in full), and `toRetrievalSnapshot` keeps `{ kind: "retrieval", version, settings }` with the six retrieval settings; its hash is the SHA-256 of that canonical text.
3. `findReadyIndexService` finds the ready index of the document at the resolved chunk size and model: another user's document or a malformed id is the usual 404, and a missing, queued, indexing or failed index is a 409 "This document has no ready index for chunk size N". It never builds.
4. Admission (`admitQuestionService`): one question at a time per user (409), a place in the line (503 when `MAX_WAITING_QUESTIONS` are waiting), then the day's count of `question_usage` (429). The first checks run with nothing awaited between them, so requests that arrive together cannot all pass.
5. The question waits for the model's turn, which it shares with the indexing batches (first come first served, one request at a time), for no longer than the time it has left (503 busy). Inside the turn it is embedded with `qwen3-embedding:0.6b`, with `truncate: false`. The embedded text comes from `toQueryText` (`utils/queryText.util.ts`) by retrieval mode: `vector` embeds the trimmed question as it is, and an instructed mode embeds `Instruct: <task>\nQuery:<question>` with the task fixed for that value (see the E1 round 2 decisions in section 13). `embedding_tokens` is Ollama's count of that text, so it includes the instruction. The question's HMAC, its stored length and the 1000-character limit stay over the trimmed question alone. The call runs within `min(time left, OLLAMA_TIMEOUT_MS)`. Under 250 ms left, nothing is sent (504).
6. The question is counted (a row in `question_usage`), the turn is released, and the SQL search runs: cosine similarity, `score >= minScore`, ordered by distance and then `chunk_index`, at most `topK`, then the neighbors within `neighborWindow` (`fragments.util.ts`, ported from RAG Web with the window as a parameter). If nothing matched, the index is looked up again, so a document or index deleted meanwhile is the 404 or 409 it would have been before, and not a `no_match`.
7. The deadline is checked again, and the run is inserted (the profile, document and index ids through subqueries that filter by owner; one retry on a foreign-key violation). The response is the run plus the fragments' text, which is never stored.

### The runs table

`runs` (migration 009; migration 010 adds answers, section 14): `id`, `user_id` (`ON DELETE CASCADE`), `kind` (`retrieval`, or `answer` since layer 6), `status` (for a search `matched` or `no_match`), `profile_id`, `document_id` and `index_id` (each `ON DELETE SET NULL`), `configuration` (jsonb, an object whose `kind` equals the row's), `configuration_hash` (64 hex characters), `question_hash` (64 hex characters) and `question_characters` (1 to 1000), `fragments` (a jsonb array of `{ chunkIndex, retrieval, score? }`, never text), `embedding_tokens` (at least 0), the four timings in milliseconds (`wait_ms`, `embedding_ms`, `retrieval_ms`, `total_ms`: `double precision` with `BETWEEN 0 AND 3600000`, which also refuses NaN) and `created_at`. Indexes on `(user_id, created_at)`, `configuration_hash` and each of the three foreign keys. The API role is insert-only (`UPDATE` and `DELETE` revoked); the foreign-key actions run as the owner, so deleting a profile, a document or an index still works (a test proves it with the API role).

`question_usage` (migration 009): `id` (identity), `user_id` (`ON DELETE CASCADE`), `used_at`, an index on `(user_id, used_at)`, insert-only for the API role like `index_build_usage`.

### Limits

| Limit | Variable (default, range) | Over it | Counts |
|---|---|---|---|
| Questions per minute | `QUESTIONS_PER_MINUTE` (10, 1 to 1000) | 429 | per user id (a logout and a login do not reset it), every search and answer request, one counter for both, before the body is read; in memory; separate from the upload and index counters |
| Questions per day | `MAX_QUESTIONS_PER_DAY` (30, 1 to 100000) | 429 | the user's `question_usage` rows of the last 24 hours |
| One question in all | `MAX_QUESTION_SECONDS` (60, 1 to 90) | 503 waiting, 504 after | the wait for the turn and the model's work share this time |
| Questions waiting | `MAX_WAITING_QUESTIONS` (20, 1 to 1000) | 503 | questions waiting for the turn, all users together; indexing batches are not counted |
| One question at a time per user | constant | 409 | a set of users in memory |
| Least time to call the model | `MIN_MODEL_CALL_MS`, 250 | 504 | the time left when the turn comes |
| Longest question | `QUESTION_MAX_CHARACTERS`, 1000 | 400 | characters after trimming |

The one-at-a-time set, the waiting count and the per-minute counter are in memory and valid for one process, like the other limiters; layer 13 revisits them. A user who disconnects while waiting leaves the line and nothing is stored; one who disconnects after the request reached Ollama is counted for the day (the model did the work).

### The harness

`npm run eval:retrieval -- --set=<name> [--sizes=300,500] [--questions=q1,q2] [--repeat=1] [--retrieval-mode=vector] [--check] [--build-timeout-minutes=60]` (`src/eval/`; the README has the steps). `retrieval.ts` is the only file with side effects; `retrievalHarness.ts` takes every input as an option, so the tests call it directly; `apiClient.ts` is a `fetch` client; `evaluationSet.ts`, `evidence.ts`, `metrics.ts`, `dataPaths.ts` and `results.ts` do the rest. A sweep: preflight (health, the embedding model installed, login, the caps against what the sweep needs, the model digests), documents (uploaded after waiting for room for a build, or reused by `contentHash`; the `contentHash` and the chunk count the server reports must equal the harness's own, or the sweep stops), one index per size built one after the other, then a wide and a reference search per question and size, and the results. Exit code 0 done, 1 refused or stopped, 2 done with failed questions. The flags avoid the names the agents' command hook refuses (`--output`, `--eval`, `--print`, `--import`, `--require`, `--prefix`, `--loader`, `-r`, `-e`, `-p`, `-i`). It writes to `RAG_LAB_DATA_DIR\results\retrieval\<UTC time>-<set>\`: `manifest.json` (the sweep, the set's SHA-256, documents, indexes, the caps it saw, the model digests at the start and the end, the configuration hashes of the grid, and `retrievalMode` right after `repeat`), `runs.jsonl` (one line per run: ids, positions, scores, ranks, tokens, timings) and `summary.json` (also printed): hit@k and full@k for k in 1, 3, 5, 10, 20 and 30, context@k for windows 1 and 2, the rank, the reference default's context recall and its `no_match` count, latency p50 and p95, tokens, top-1 scores, and warnings. The files hold ids, numbers and the documents' file names, never a question, an evidence passage or a document's text, and no password or token.

**Retrieval mode (2026-12-17).** `--retrieval-mode=<value>` (option `retrievalMode`, default `vector`) sets the mode of the whole sweep. It is validated against the caps before any request, `--check` included, and always sent in the overrides of the wide and the reference search. The preflight reads `GET /v1/configuration` and stops before any upload, build or search when the mode is not in the API's allowed list. Each search must report the requested mode; on a mismatch its line (with the server's `runId` and an error saying the API ran another retrieval mode) goes to `runs.jsonl` after any finished wide line, and the sweep stops with exit 1 and `manifest.aborted`. After a mismatch at the wide search the reference search is not sent. The results folder is `<UTC time>-<set>-<mode>` when the mode is not `vector` (a set name could end like a mode; `manifest.json` and `summary.json` tell the cases apart). `summary.json` has `retrievalMode` right after `sweepId`; the printed summary has `Retrieval mode: <mode>` right after the `Sweep` line; `--check` prints the same line right after its `Check:` line. Known limits, accepted: a question can carry its own `Instruct:` and `Query:` lines, so a stored mode does not prove which text was embedded (it affects only the caller's own search, and the harness's questions come from the operator); the harness checks the mode the server reports, not the embedded text, but every line records tokens, so a check that instructed counts are higher is possible from `runs.jsonl`.

The harness uses its own `OLLAMA_BASE_URL` to read the model digests, and that address is not compared with the API's (a mismatch would record another machine's models). Its client retries a 429 that says when its window resets, and a 503 (up to three more times); a 504 is not retried, and a daily 429 stops the sweep.

**Waiting to upload (2026-12-18).** An upload queues the first index of its document, and the API lets an account have `MAX_ACTIVE_INDEX_BUILDS_PER_USER` builds in progress, so before each upload of a document not found by `contentHash` the harness reads `GET /v1/documents`, counts the account's queued and indexing indexes (every document, any size or model, as `assertBuildCapacityService` does) and waits until the count is below `caps.indexes.maxActivePerUser`, the cap the preflight read. It polls at the poll interval and the wait for each upload is bounded by `--build-timeout-minutes`; at the deadline the sweep stops naming the count, the cap and the file name, never the text. It also covers a build left in progress before the sweep started. The first time an upload waits it prints `Waiting to upload <name>.txt: <n> builds of the account are in progress and MAX_ACTIVE_INDEX_BUILDS_PER_USER allows <cap> at a time` (`1 build ... is in progress` for one). The preflight (`readCaps`) refuses a reported `indexes.maxActivePerUser` that is not a whole number of at least 1 before any upload; the real API's minimum is 1, so this only catches another server. Without caps from the preflight the wait stops instead of guessing.

> [!NOTE]
> **Decision:** the harness waits for room before each upload by reading the server's state (`GET /v1/documents`), and does not retry the upload on a 409 (2026-12-18, approved by the owner). The count follows the API's own rule, so builds of other sizes and models count too; a list that does not answer 200 stops the sweep.

> [!NOTE]
> **Decision (D6):** a 503 on an upload (the shared queue is full, or the database is down) is sent again by the API client three times, then the sweep stops; any other answer than 202 (the documents cap, a text the account already has, an unexpected 409) stops the sweep at once with the server's message (2026-12-18, kept by the owner after the audit). No message text is matched, so a reworded server message cannot change what the harness does.

> [!NOTE]
> **Decision:** the preflight does not refuse on `MAX_ACTIVE_INDEX_BUILDS_PER_USER` (2026-12-18), because waiting now works; the value stays recorded in `manifest.caps`. After the merge the owner may remove the raised value from the dev `.env`: with a high cap the uploads simply never wait.

> [!NOTE]
> **Decision:** `ensureIndex` keeps waiting out any 409 or 503 on its route (2026-12-18). That route can only answer the "in progress" and "index changed" 409s and the queue-full or database-down 503s, all of which clear on their own. A 503 on upload is handled as before: the client retries three times, then the sweep stops, and a rerun reuses the uploaded documents by hash.

> [!NOTE]
> **Decision:** the structure skill's `src/eval/` rule gained one sentence (2026-12-18): a step that a capacity cap can refuse waits for room by reading the server's state before sending, and never resends a refused write (only the API client's own retry of a busy 503 sends a body again); a refusal that waiting cannot clear stops at once with the server's message.

> [!NOTE]
> **Decision (open items of the upload wait, 2026-12-18):** these were found by the audit and are not fixed in this change:
> - A 503 on `GET /v1/documents` during the wait stops the sweep after the client's retries, while `ensureIndex` waits the same 503 out. The owner kept it so; it could change later.
> - No test runs the wait with a cap of 2, or checks that the deadline restarts for each upload.
> - The test worker's 10 s timer can still meet a TRUNCATE (flakiness that was already there).
> - Two files of a set with the same cleaned text still stop the sweep with "same text" (already so).
> - `--build-timeout-minutes` and `pollIntervalMs` are not bounded, and the wait shares them with `ensureIndex` (already so).
> - The harness reads the API's answers with no byte limit and echoes the server's message as it is (already so, listed above with the Ollama answer cap; not duplicated).

**Question types (2026-12-11).** A case may carry `questionType`: `direct`, `paraphrase`, `two-passage`, `cross-reference` or `unanswerable` (`QUESTION_TYPES` in `evaluationSet.ts`, in that order). The harness reports the retrieval metrics per type as well as overall:

- `summary.json`: `sizes["<size>"].byType["<type>"]`, the last key of a size, `null` for a set without types. A group has the overall's recall keys (`questions`, `answerable`, `evidenceFound`, `unmatched`, `failed`, `hitAtK`, `fullAtK`, `contextAtK`, `rank`, `reference`, `topScore`) and no latency or tokens (they do not depend on the type, and the groups are small). `reference.noMatch` counts searches of the default configuration that found nothing: for an answerable group that is a miss, for the `unanswerable` group it is the correct "nothing found". With `--repeat` it counts searches, not questions.
- `manifest.json`: `set.questionTypes`, the sweep's cases per type, or `null`. Every `runs.jsonl` line has `questionType` (`null` for an untyped set). The `runs` table does not learn the type; layer 10 joins result lines to runs by `runId`.
- Printed, per size: `  by question type:` and one line per type present, in the fixed order: `    <type>: <n> questions, hit@k 1: ...` for the answerable types, and `    unanswerable: <n> questions, searches that found nothing at the default configuration: <n>, top-1 score (p50/p95): ...`. The size line and each type line end with `, failed: <n>` when searches or index builds failed.
- `--check` prints `Question type <type>: <n> cases, <n> answerable, evidence not found for <n>` for each type present, or `Question types: none in this set`.
- There is no format version field: only keys were added, and an old file is told apart by the missing keys.

### Tests

The search, the caps, the timeouts and the turn have their own route tests with the fake Ollama (`search*.test.ts`); `retrieval.test.ts` and `questionAdmission.test.ts` test the services against the database; `runsTable.test.ts` proves the table's checks and grants; the harness has its own folder, `test/eval/`, with the harness test running the app in the same process against a temporary data folder. Exact scores come from integer vectors (a question `e0` and a chunk `(3, 4, 0, ...)` give a cosine of exactly 0.6), so a score equal to `minScore` can be tested.

### Decisions

> [!NOTE]
> **Decision:** the owner approved the plan of layer 5 on 2026-11-27 with every recommendation of the planner: D1 (b), D2 (a), D3 (a), D4 (a), D5 (a, changed in round 2 below), D6, D7 (a), D8 (a), D9 (b), D10 (b), D11 (a), D12 (a), D13 (a), D14, D15 (a), D16 (a) and D17. The decisions below are the plan's, then the second round's.

> [!NOTE]
> **Decision (D1):** a run stores `{ kind: "retrieval", version, settings }` with the six retrieval settings, and its hash is the hash of exactly that (2026-11-27, the owner's decision). The alternatives were the full eleven-setting snapshot with a `kind` column (it stores answer settings the run ignored, and runs that differ only in `temperature` would get different hashes) and the full snapshot with a hash of a subset (the stored text and its hash would disagree). An override of an answer setting is a 400 "<Label> does not apply to a search", so a setting is never accepted and ignored; the profile is still resolved and checked in full. Resolve keeps its hash over all eleven settings, which is what an answer would run with, so it never equals a run's hash.

> [!NOTE]
> **Decision (D2):** model digests are not stored by the API in layer 5 (2026-11-27, the owner's decision). The harness records the digest of every installed model from `/api/tags` at the start and the end of a sweep and warns when it changed. On this machine models change only when the owner pulls them, so what matters now is that E1's runs are comparable, and the manifest gives that at almost no cost. The real protection (a digest column in `document_indexes`, written at build time, and a 409 when a question's model differs from its index's) needs a migration and a change to layer 4's build, and belongs with hosting (layer 13), where someone else may update a model.

> [!NOTE]
> **Decision (D3):** the endpoint is `POST /v1/documents/:id/search`, answering 200 (2026-11-27, the owner's decision). It is nested under the document, so it inherits the document's 404 rule, it mirrors RAG Web's `/:id/ask`, and layer 6 adds a sibling for answers. It answers 200 and not 201 because no `GET /v1/runs/:id` exists yet. The alternatives were `POST /v1/runs` with a `kind` (validation per kind) and `POST /v1/search` with the document in the body.

> [!NOTE]
> **Decision (D4):** the question is not stored (2026-11-27, the owner's decision): only its hash and its length. A question can quote a document the user later deletes. Pairing works by hash, and layer 10 decides whether history needs the text.

> [!NOTE]
> **Decision (D5):** the daily cap of questions (2026-11-27, the owner's decision, changed in round 2 with the owner's approval). The plan counted the user's stored `runs` of the last 24 hours, so a failure of the model server cost nothing and needed no give-back code, but a client that hung up while the embedding ran was not counted at all, and could repeat the question for free. Now `MAX_QUESTIONS_PER_DAY` counts the rows of `question_usage`, an insert-only table (mirroring `index_build_usage`): one row is written when the embedding returns, or when the client hangs up after the request reached Ollama. A hang-up while waiting for the turn, a 503, a 504 and a malformed answer write none. The usage row stays even when the run is not stored afterwards (the index was deleted meanwhile, or the time ran out): the model did the work. Layer 6 decided that a cancelled answer counts once its embedding was done or its request was sent (section 14, D3).

> [!NOTE]
> **Decision (D6):** the interim caps are the variables, defaults and ranges of the table above, with RAG Web's values (2026-11-27, the owner's decision): one question at a time per user as a constant, a waiting cap that counts questions only (indexing has its own cap; RAG Web counted the whole line, which here would include the indexing waiter), and one deadline for the wait and the embedding. Layer 6 reuses them.

> [!NOTE]
> **Decision (D7):** the neighbors of a match at window 2 come in document order, per match: m-2, m-1, m+1, m+2 (2026-11-27, the owner's decision). Each match's context stays together and reads in order. At window 1 it is RAG1's and RAG Web's order (previous, then next), so the ids F1 to Fn are the ones the model was evaluated with. The order at window 2 was never measured; E1 and E2 measure it, and it is a prompt concern of layer 6, not an evaluated value today.

> [!NOTE]
> **Decision (D8):** resolve's `index` is present only when `documentId` is given (2026-11-27, the owner's decision). `null` keeps one meaning (the document has no index at that size and model), and today's response does not change for a client that sends no `documentId`. It lives in its own service, `configurationPreview.service.ts`, because `documentIndexes.service.ts` already imports `configuration.service.ts`.

> [!NOTE]
> **Decision (D9 (b)):** the queued builds of a disabled user no longer count toward `MAX_QUEUED_INDEX_BUILDS`, and are not ahead of anyone in `queuePosition` (2026-11-27, the owner's decision). The worker skips them and they use none of the GPU, and counting them kept the places of an account nobody can clean up (an admin cannot delete another user's documents). Trade-off: when the account is enabled again its builds count again at once, so the queue can be over its cap by at most that user's active builds (1 by default) until it drains. The count joins `users`, under the advisory lock.

> [!NOTE]
> **Decision (D10):** all nine log sites that took an error object were fixed, with a scan (2026-11-27, the owner's decision). See section 5, "Logging".

> [!NOTE]
> **Decision (D11):** the harness lives in `src/eval/` (2026-11-27, the owner's decision, a new folder under `src/`). The implementer can write it, and typecheck and the tests cover it; it is compiled into `dist/` but nothing in the API imports it, so layer 13 can leave it out of the image. A top-level `eval/` would need a hook change, and `scripts/` is the orchestrator's.

> [!NOTE]
> **Decision (D12):** the harness works through the API as an ordinary `user` account made with the admin endpoint, and the owner raises the caps in the development server's `.env` for a sweep (2026-11-27, the owner's decision). Its credentials live only in `.env`. Its preflight names each variable that does not fit; there is no exemption in code until layer 10. Staying inside the defaults would take weeks for one sweep (100 questions, 6 sizes, 2 runs each, at 30 a day).

> [!NOTE]
> **Decision (D13):** the harness runs a wide search (`topK` 30, `minScore` 0) and a reference search (the default configuration) for each question and size, and derives the grid from the wide run (2026-11-27, the owner's decision). Under exact search the top k of the top 30, the score filter and the neighbors derive exactly, so it costs 2 embeddings per question and size, and the reference run proves the derivation (a mismatch is a warning). One run per grid configuration would cost many times more. An approximate index later would break the derivation, and the cross-check would flag it.

> [!NOTE]
> **Decision (D14):** the evidence matching and the metrics (2026-11-27, the owner's decision). The passage is matched after NFC and whitespace collapse (the chunker's own), exactly and case-sensitively; evidence that is not found is listed by id and left out of recall, never matched loosely. Metrics: `rank` (the first match that overlaps the passage), `hit@k`, `full@k` (the whole passage inside the top k matches) and `context@k,w` (inside the top k plus their neighbors within w, which is what the answer model reads), so layer 7 can label a failure as retrieval or answer. `--check` lets the owner fix annotations before any cap is spent.

> [!NOTE]
> **Decision (D15):** the harness reads RAG1's evaluation file as it is (2026-11-27, the owner's decision), so there is no copy that can drift. The orchestrator read only its key names and types. A case's document is `RAG_LAB_DATA_DIR\eval\documents\<name>.txt`, where `<name>` is the file name in the case's `indexPath` without the extension (checked like any name: no `..`, separators or drive letters); the sets are `RAG_LAB_DATA_DIR\eval\sets\<name>.json`; the results are in `RAG_LAB_DATA_DIR\results\retrieval\`. The owner prepares a UTF-8 text for every document (some were PDFs; the server takes text only and the harness gets no new dependency). A case's passages are the evidence quote plus each additional one: the rank and `hit@k` use the first match that overlaps any, and `full@k` and `context@k,w` need every passage covered; a passage that is not found makes the case unmatched. Unanswerable cases have no passages and feed only the top-1 score figures. A case without an id, a document or a question, or an answerable one without a quote, is refused by id. These details were decided by the orchestrator without asking, and the owner can reverse them.

> [!NOTE]
> **Decision (D16):** the vector index (layer 4's D12) is measured first and decided after (2026-11-27, the owner's decision). The harness records, per index, the chunk count and the server's search time p50 and p95 next to the embedding and total times, on a sweep that includes size 300 of the largest document (about 2,000 chunks; `--repeat` adds samples). The owner decides with the numbers. HNSW now would change results, so it is an evaluated value, and a global HNSW index filtered by `index_id` is approximate and can return fewer than `topK` rows; it would go through the experiment loop and be measured against exact search.

> [!NOTE]
> **Decision (D17):** layer 5 takes these deferred findings: never accept a snapshot or a hash from the client (the schema refuses them, with tests; no cache exists, and a future one keys on the user, the index and the hashes), the run kind, the interim caps, resolve with `documentId`, the vector-index measurement, the log leftovers of layer 4, and the missing test for a default profile at another version (one on resolve, one on the search). The rest stays deferred (section 9).

> [!NOTE]
> **Decision:** the audit of layer 5 led to a second round of fixes, and the owner approved the list (2026-11-27). The decisions of the round follow.

> [!NOTE]
> **Decision (question_usage, changes D5):** see D5. `question_usage` is created in `009_runs.sql` (still unmerged, so no new migration), and the daily cap counts it. A hang-up after the request reached Ollama counts, and so does a question whose run was not stored afterwards; a 503, a 504, a malformed answer and a cancel while waiting do not. A test aborts the client while the fake Ollama holds the embed, releases it, and expects a usage row, no run and the next question a 429.

> [!NOTE]
> **Decision (the question hash is an HMAC):** `question_hash` is `HMAC-SHA-256(key, trimmed question)`, with `key = HMAC-SHA-256(SECRET_KEY, "rag-lab:question-hash:v1")` (2026-11-27, the owner's decision). A plain SHA-256 of a short question can be guessed by anyone who holds the table. Rotating `SECRET_KEY` changes every hash, so runs from before and after a rotation are no longer paired by hash; the harness pairs questions by id, so it is not affected. The `v1` in the label lets the scheme change later without old and new hashes being taken for each other.

> [!NOTE]
> **Decision (the question limiter is keyed by user id alone):** a new `keyBy: "userId"` in `rateLimitMiddleware` (2026-11-27, the owner's decision). Logout raises the token version and login gives a new token, so with the version in the key the per-minute counter started again and a user could spend it over and over. The general per-user limit keeps the version in its key, for the reason in `rateLimit.middleware.ts` (a revoked token still reaches the limit and must not use up the current session's counter). The price: an old token of the account shares the question counter, and the account's owner is the one who can revoke it.

> [!NOTE]
> **Decision (the race re-check):** when no fragment matched, the search looks the index up again with `findReadyIndexService` before it stores anything (2026-11-27, the owner's decision). A document deleted while the question was being embedded is a 404, and an index that is gone or not ready is a 409, the same answers as before admission, with no run stored; the usage row stays. Without it the run would have been stored as a `no_match` for an index that no longer exists.

> [!NOTE]
> **Decision (the 250 ms floor and the deadline before the insert):** `MIN_MODEL_CALL_MS` is 250 (2026-11-27, the owner's decision). When the turn comes and the question has less than that left, nothing is sent to Ollama and the answer is the 504 of a model that was too slow, because a few milliseconds cannot make a real embedding and the model server would be left working for nobody. The deadline is also checked once more before the run is inserted: a question that ran out of time while the index was searched is a 504 with no run stored (the usage row stays).

> [!NOTE]
> **Decision (the NaN guards):** PostgreSQL sorts NaN above every number, so a chunk whose distance is NaN (a norm that overflows float4; only the owner role can store one) would pass `score >= minScore` and be returned with a score that JSON writes as `null` (2026-11-27, the owner's decision). The search SQL now excludes `NaN` distances, `buildFragments` throws on a score that is not finite, and the timing columns of `runs` are `BETWEEN` checks, which also refuse NaN.

> [!NOTE]
> **Decision (`prompt_eval_count` is capped at 2^31 - 1):** the embed wrapper accepts the token count only as a whole number from 0 to 2147483647 (2026-11-27, the owner's decision). A larger one is a `MalformedModelAnswerError`, which reaches the client as the existing generic 500, before anything is stored, instead of a database error after the work was done. The rest of the body size of Ollama's answers was done on 2026-12-18 (section 5, "Model calls").

> [!NOTE]
> **Decision (the harness refuses a data folder inside any git checkout, and links out of it):** `assertDataDirectory` walks up from the real path of the data folder and refuses any ancestor that holds `.git`, as a folder or as a worktree's `.git` file (2026-11-27, the owner's decision). Checking only the current repository was not enough: a worktree sits inside the main checkout, and a data folder inside that checkout is outside the worktree. `createSweepFolder` also takes the real data path and, after each folder it makes, resolves it and refuses it unless it is inside the data folder, so a junction or symlink that leads into a repository writes nothing there.

> [!NOTE]
> **Decision (the harness does not retry a 504):** only a 503 is retried, up to three more times (2026-11-27, the owner's decision). A 504 says the question already used all the time it had, and asking again would spend another question of the day on the same model server. A daily 429 stops the sweep; a 429 that says when its window resets is waited out.

> [!NOTE]
> **Decision (a closed socket at the controller):** the question controllers abort at once when the response is closed or the connection is gone, `res.closed || req.socket.destroyed` (2026-11-27, the owner's decision; the test changed on 2026-12-29, decided by the orchestrator, section 14). A client that hung up while its request waited in a middleware never raises "close" again, so without this the question would be admitted and embedded for nobody.

> [!NOTE]
> **Decision (question types, D1: the shape of the results):** the numbers by type go in `summary.json` under `sizes["<size>"].byType["<type>"]` (last key; `null` for an untyped set), with the overall's recall keys and no latency or tokens (2026-12-11, the owner's decision, approved with the plan). `manifest.json` gets `set.questionTypes` and every `runs.jsonl` line gets `questionType`. The printed summary has one compact line per type (hit@k for the answerable types; the found-nothing count and the top-1 score for `unanswerable`), with the detail only in `summary.json`: the owner chose the compact line over a full block per type. There is no format version field. The shape is made for the playground analytics of layer 10 to read directly; no chart is built now.

> [!NOTE]
> **Decision (question types, D2: no "untyped" group):** a set without types gives `byType: null`, not a group for the untyped cases (2026-12-11, the owner's decision).

> [!NOTE]
> **Decision (question types, D3: a mixed set is refused):** a set where some cases have a `questionType` and some do not is refused, naming the untyped ids (2026-12-11, the owner's decision). It is checked over the whole file, even with `--questions`, so a subset cannot hide a mixed set.

> [!NOTE]
> **Decision (question types, D4: exact values):** the value must be one of the five, exactly as written: no trimming, no case folding, and `null` is refused (2026-12-11, the owner's decision). The refusal names the case id and never repeats the value, which comes from private data.

> [!NOTE]
> **Decision (question types, D5: the type must agree with the case):** `unanswerable` if and only if `unanswerable: true`; `two-passage` and `cross-reference` need at least two evidence passages (2026-12-11, the owner's decision). That is the owner's annotation convention, and the Spanish evaluation sets already follow it.

> [!NOTE]
> **Decision (question types, D6: fixed order, closed list):** the groups come in the order direct, paraphrase, two-passage, cross-reference, unanswerable, built by walking the closed list in the code and never from keys in a file (2026-12-11, the owner's decision). A key from a file could carry private text into the results.

> [!NOTE]
> **Decision (question types, D7: which groups appear):** a type with no case in the sweep is left out; a type whose cases all failed at a size stays, with their ids in `failed` (2026-12-11, the owner's decision). The cases that have no line at a size (their index failed) still belong to their type.

> [!NOTE]
> **Decision (question types, D8: `--check`):** `--check` prints one line per type present (cases, answerable, evidence not found), or "Question types: none in this set" (2026-12-11, the owner's decision).

> [!NOTE]
> **Decision (question types, D9: the sets are not named):** these docs do not name the new Spanish evaluation sets (2026-12-11, the owner's decision), since a set's name is part of the private data.

> [!NOTE]
> **Decision (question types, audit: failures show in the printed lines):** the size line and each type line end with `, failed: <n>` when searches or index builds failed (2026-12-11, from the audit's finding F1, confirmed by the finding-verifier). Without it a group where everything failed read as a real result of zeros.

> [!NOTE]
> **Decision (question types, audit: control characters in ids):** the loader refuses a case id with a control character (C0, DEL or C1: U+0000 to U+001F and U+007F to U+009F), naming the case by its 1-based position and never echoing the id (2026-12-11, from the audit's finding F3, confirmed by the finding-verifier). The orchestrator chose the character class without asking the owner; the owner can reverse it. An id reaches the terminal and the logs, where such a character could move the cursor or start a terminal sequence.

The output comments of the harness (`results.ts`, `retrievalHarness.ts`) say that the results hold the documents' file names as well as ids and numbers, and that they go only to the private data folder and the operator's terminal. `timings.waitMs` is the wait for the model's turn only; the wait for the day's count is not part of it.

## 14. Answers (layer 6)

`POST /v1/documents/:id/ask` answers a question about one of the caller's documents with `qwen3.5:4b`. It is the sibling of `/search` (section 12): the same resolver, ready index, admission, `question_usage`, 60 s deadline, model turn, exact retrieval and run insert, plus one chat, a prompt built from filtered and fenced text, a budget against the context window, the answer statuses and citations, and a run of kind `answer`. The code is in `runs.service.ts` (`askDocumentService`) and in the utils `promptText`, `answerPrompt`, `promptBudget`, `citations`, `answerStatus`, `structuredAnswer` and `answerMarkup`; the fixed values are in `config/answers.config.ts`. The exact bodies, messages and status codes are in the [API contract](api/openapi.yaml). It is numbered 14 so that the number of section 13, which other documents cite, did not change.

### The request, in order

A refusal at any step before the embedding stores and counts nothing.

1. The question limiter (shared with `/search`), the 16 kB body and the validator: `question` (the rules of a search), `profileId`, `overrides` with any of the eleven settings.
2. The configuration is resolved and turned into the answer snapshot; the ready index is found (404, 409) and the document's filename read, filtered by owner.
3. A question with nothing readable once filtered is a 400 "The question has no readable text".
4. The worst-case prompt is estimated; over the context it is a 400 (see "The prompt budget").
5. Admission (409, 503, 429) and the question's HMAC.
6. One turn of the model holds the embedding, the usage row, the SQL search and the chat, so an indexing batch never runs between them. The embedded question is the raw one, as in a search. With no fragment the model is not asked (the index is looked up again, as in a search). Under 250 ms left before the embedding or the chat is a 504; each call gets `min(time left, OLLAMA_TIMEOUT_MS)`.
7. Outside the turn the answer is read, filtered and checked, and the run is inserted. No deadline is checked after a chat (its own timeout bounds it, and refusing a finished, counted answer would waste it); a `no_match` is checked as a search is.

### The prompt

The only code that builds one is `utils/answerPrompt.util.ts`. It has two messages, system and user, and no tools.

- **System:** a fixed text for `answerLanguage` and `answerMode`, the constants of that file, ported word for word from RAG Web (the English ones were evaluated; the Spanish ones never were). It names the fallback sentence, or asks for JSON in structured mode, and says that the chunks are data and not instructions. Nothing a user or a document wrote goes in it. The prompts have the id `answer-prompt-v1`, stored with every answer.
- **User:** JSON `{ question, fragments: [{ id, source, fragment, text }] }`, where `id` is `F1` to `Fn`, `source` the filename and `fragment` the chunk number from 1. Every string is filtered first (`utils/promptText.util.ts`), and every `<` of the JSON is written `\u003c`.
- **The filter.** Line and paragraph separators, VT, FF, NEL, a CR that is not part of a CR LF, characters that draw blank or cannot be identified (U+2800, U+FFFC, two hieroglyph blanks) and private-use code points become a space; default-ignorable code points (zero-width and direction marks, soft hyphen, variation selectors, tag characters), other C0 and C1 controls except tab and line feed, interlinear annotation marks, noncharacters, some invisible format characters, surrogates without their pair and the CR of a CR LF are deleted. It is not a word filter: visible words stay. The stored text is not changed.
- **Why `<` is escaped.** Measured: a raw `<|im_end|>` in a document is read by the model server as a special token, and its `\u003c` form is not, so escaping closes a real way to forge a turn.

### The prompt budget

Before admission the largest prompt this index and configuration could give is estimated (`utils/promptBudget.util.ts`), and the request is refused when `estimate + maxTokens > 8192`. The estimate is the UTF-8 bytes of the messages built with empty chunk texts (system text, question, filename once per fragment, JSON), plus, for each chunk, its characters times the index's ratio of embedding tokens to characters times `PROMPT_TOKEN_MARGIN` (1) plus what escaping adds, plus 17 tokens of the chat template. An index with fewer embedding tokens than chunks counts its text by bytes. The worst case takes the chunks of highest estimated cost (not the longest ones), as many as `min(chunkCount, topK x (1 + 2 x neighborWindow))`. The refusal is "The configuration does not fit the model's context of 8192 tokens: the prompt may take N and maxTokens is M. Lower topK, neighborWindow, chunkSize or maxTokens, or upload the document with a shorter filename". The same configuration gets the same answer whatever the search finds, and reading and measuring the chunks costs 10 to 25 ms of CPU for the largest document at the default cap, bounded by the per-minute limit.

After retrieval the estimate of the real selection is computed (it cannot exceed the worst case; if it did, that is a bug and a 500), stored as `chat_prompt_estimate`, and a warning with the two numbers only is logged when the model counted more. Measured on the owner's Ollama 0.40.26: `truncate: false` and `shift: false` make a too-long prompt a 400 and never a silent cut. Estimate against real: 223 against 216 tokens (English) and 858 against 712 (CJK).

**Known limit:** the estimate uses the average ratio of the index, so a dense passage can pass it and be refused by Ollama (1000 digits are 1000 tokens, against 200 for English). The client then gets the 400 of `ModelContextOverflowError`.

### The answer

- **Statuses:** `no_match` (no chunk reached `minScore`; the model is not asked and the answer is the fallback sentence of the language), `insufficient_evidence` (the model gave a fallback sentence, in any supported language and also in quotes; or a structured reply said it cannot answer or broke its contract) and `answered`.
- **Structured mode:** the reply must be `{ answerable, answer }`; a break gives the fallback, the status `insufficient_evidence` and a stored reason (`invalid_json`, `invalid_shape`, `empty_answer`, `invalid_citations`), never anything of the reply.
- **The answer is filtered** like the prompt before every check, and `answerHiddenCharacters` says how many characters were removed. A baseline answer with nothing visible left is a malformed answer (500, counted, no run).
- **Citations:** `citations` holds the cited ids that were sent, only for `answered`. A baseline answer keeps an invented id in its text with `citationsValid: false` and stays `answered`. `citationsValid` means the cited ids exist and are not turned into links, not that a fragment supports the claim.
- **Links:** `answerHasLinks` says the returned text holds a link, an image or markup (`utils/answerMarkup.util.ts`); the text is never changed. The answer is plain text by contract: never rendered as HTML or Markdown, its links and images never loaded automatically. `false` is a heuristic, not a guarantee.
- **Known gaps of the citation rule**, where `citationsValid` stays true although `answerHasLinks` says true: a definition indented four or more spaces inside a list item, and a citation inside another link's text.
- **The response** is the run plus `answer`, the fragments with their stored text and `hiddenCharacters`, `answerHiddenCharacters`, `answerHasLinks` and `filteredCharacters`. `answerHiddenCharacters` and `answerHasLinks` are not stored: migration 010 has no column for them. Thinking is never returned or stored.

### The run

Migration `010_answer_runs.sql` lets `runs.kind` be `answer` and its status `answered`, `insufficient_evidence` or `no_match`, and adds nullable columns: `chat_prompt_estimate`, `chat_prompt_tokens`, `chat_eval_tokens`, `chat_ms`, `chat_load_ms`, `chat_prompt_ms`, `chat_eval_ms`, `chat_finish`, `answer_characters`, `filtered_characters`, `citations` (an array of ids), `citations_valid` and `structured_failure`. One CHECK says which of them each kind and status holds, written so that no branch can be NULL. A retrieval run has them all NULL and no `fixed` in its configuration. No new grant: the API role stays insert-only. No question, answer, chunk or filename text is stored.

### Tests

`ask*.test.ts` under `test/routes/` run the route with the fake Ollama; the utils, the chat wrapper and the new checks of the table have their own tests. `test/integration/ollamaChat.live.test.ts` talks to a real Ollama and is skipped unless `RAG_LAB_LIVE_OLLAMA_URL` names one. No test can show that a 4B model ignores a plainly visible instruction inside a fragment; that needs the adversarial set of layer 7/E2 (section 9).

### Decisions

> [!NOTE]
> **Decision:** the owner approved the plan of layer 6, with migration 010, on 2026-12-26. D1 to D12 below are the plan's; the two of 2026-12-29 come from the audit.

> [!NOTE]
> **Decision (D1):** no version bump: `CONFIGURATION_VERSION` stays 1 (2026-12-26, the owner's decision). An answer stores and hashes `{ kind: "answer", version, settings, fixed }`; `kind` and `fixed` tell the shapes apart. The fixed values are not settings, and the version is the version of the settings. A bump would have changed every resolve and retrieval hash although no setting changed.

> [!NOTE]
> **Decision (D2):** the path is `POST /v1/documents/:id/ask` (2026-12-26, the owner's decision): the sibling of `/search`, and the path of RAG Web.

> [!NOTE]
> **Decision (D3):** an answer counts toward the day like a search (2026-12-26, the owner's decision): one `question_usage` row when the embedding is back, or when the client hung up after the request was sent. A chat that fails, is cancelled or times out afterwards still counts, because the GPU did the work and a free failure would be a free way to use it. A `no_match` counts.

> [!NOTE]
> **Decision (D4):** every `<` of the user message is escaped as `\u003c` (2026-12-26, the owner's decision). The models' special tokens all start with `<`, so no list of tokens is needed, and `JSON.parse` gives the text back. The cost is that code or math with `<` reads escaped.

> [!NOTE]
> **Decision (D5):** the evaluated system texts are used word for word, with no new sentence (2026-12-26, the owner's decision). They already say that the chunks are data and not instructions; an added sentence would be a text nobody evaluated. E2 may compare one, by prompt id.

> [!NOTE]
> **Decision (D6):** the prompt budget is estimated from the index's ratio, checked before admission on the worst case, and refused with a 400; `PROMPT_TOKEN_MARGIN` is 1 as an interim value (2026-12-26, the owner's decision), to be recalibrated in E2. An underestimate is a loud error of the model server, never a silent cut, because `truncate` and `shift` are false.

> [!NOTE]
> **Decision (D7):** a chat answer is read with the cap of every Ollama answer, `MAX_OLLAMA_ANSWER_BYTES` (2026-12-26, the owner's decision): about 468 bytes per token at the largest `maxTokens`. A longer answer is malformed. A streamed answer's cap is layer 11's.

> [!NOTE]
> **Decision (D8):** the server warms up the models at startup (2026-12-26, the owner's decision, against the planner's recommendation). After the database check, in the background and never delaying `listen`, it embeds a short text and then loads the chat model with an empty list of messages and the same `num_ctx` (another one would load it again). After the audit each load takes its own model turn, the embedding model first, so a question that arrives meanwhile waits for one load and not both; while it loads, a question can get a 503 "busy". Each load has `OLLAMA_TIMEOUT_MS`, a failure is logged by name and code only, and a shutdown aborts it. Measured: the first load of the chat model after a boot took 66 s, longer than the 60 s question limit, and a reload after an unload about 7 s, so the warm-up covers the case where the first question would be a 504.

> [!NOTE]
> **Decision (D9):** the layer 4 finding I1 is fixed (2026-12-26, the owner's decision): a body that is not JSON is a 400 "The request body is not valid JSON", because the parser's own message quotes the body, and an unknown top-level key is echoed cut to 64 characters.

> [!NOTE]
> **Decision (D10):** `/search` and `/ask` share one per-minute counter (2026-12-26, the owner's decision): it is a cap on questions.

> [!NOTE]
> **Decision (D11):** the model turn is released as soon as a call is aborted (2026-12-26, the owner's decision). Measured: aborting a long generation frees Ollama at once.

> [!NOTE]
> **Decision (D12):** invisible characters are removed from the model's answer before the checks and the response, and counted (2026-12-26, the owner's decision). A person reads the answer, and hidden or direction-changing text could mislead.

> [!NOTE]
> **Decision (F1: a prompt the model server refuses):** the body of a chat's 400 is read, at most 800 bytes and about 1 s, only to recognise "context size" (2026-12-29, the owner's decision), a bounded exception to D5 of the Ollama answer cap. The client gets a 400 with a fixed message instead of a generic 500, the question counts, and the body never reaches a log or a response. Every other POST error body is still cancelled unread.

> [!NOTE]
> **Decision (O1: links in an answer):** a citation turned into a link does not count as valid, which changes the citation rule ported from RAG Web, and the response has `answerHasLinks`; the text is never changed (2026-12-29, the owner's decision). A document could make the model write a link or an image whose address carries the question to someone else, so the answer is plain text by contract.

> [!NOTE]
> **Decision (taken without asking: the wider filter):** private-use and blank-drawing characters and lone separators become a space, and noncharacters are deleted (2026-12-29, decided by the orchestrator; the owner can reverse it).

> [!NOTE]
> **Decision (taken without asking: an answer with nothing visible):** a baseline answer that is empty once filtered is a malformed answer, a 500 that is counted (2026-12-29, decided by the orchestrator; the owner can reverse it). It is what an empty answer already is.

> [!NOTE]
> **Decision (taken without asking: what the response adds):** `answerHiddenCharacters` and `answerHasLinks` are returned and not stored, because migration 010 has no column for them, and the response also has `filteredCharacters` (2026-12-29, decided by the orchestrator; the owner can reverse it).

> [!NOTE]
> **Decision (taken without asking: when the client is gone):** the client counts as gone when `res.closed || req.socket.destroyed` (2026-12-29, decided by the orchestrator; the owner can reverse it). `req.destroyed` is also true after a compressed body is read, so since layer 5 a gzip body on `/search` was always a 503.

> [!NOTE]
> **Decision (taken without asking: the budget is measured before admission):** reading and measuring the index happens before the question is admitted (2026-12-29, decided by the orchestrator; the owner can reverse it): 10 to 25 ms of CPU for the largest document at the default cap plus the read, bounded by the per-minute limit.

## 13. Experiments (E1)

The lab notebook is `docs/experiments/`: one entry per experiment (`YYYY-MM-DD-<slug>.md`, append-only, written by the lab-reporter and enforced by its hook) and `leaderboard.md`, one table per dataset. Results stay in `RAG_LAB_DATA_DIR\results\retrieval\`; the notebook carries numbers, ids and types only. Numbers the harness does not print (paired comparisons with bootstrap intervals, search time per index) are derived by the orchestrator into `results\retrieval\e1-derived\` and marked "derived" in the entry.

The first round (2026-12-12) measured chunk sizes 300 to 5000 with vector-only search on four sets, retrieval only. The entry is `docs/experiments/2026-12-12-e1-chunk-sizes-vector.md`.

Limit found in that round, fixed on 2026-12-18: the harness's upload step stopped on a 409 from `MAX_ACTIVE_INDEX_BUILDS_PER_USER`, so the cap had to be raised for a sweep that uploaded more than one new document. Now the upload waits for room (section 12, "Waiting to upload"), and the raised value is no longer needed.

> [!NOTE]
> **Decision:** the notebook names the Spanish evaluation sets only by aliases, `es-multi` and `es-single`, and leaves out their question ids, which name the documents (2026-12-12, the owner's decision). The repository will be public, and one of the sources has no stated license. The English sets keep their file names, as in the design. The mapping is private, in `RAG_LAB_DATA_DIR\eval\set-aliases.json`.

> [!NOTE]
> **Decision (D12):** the search stays exact, with no approximate vector index (2026-12-17, after E1 round 1; the owner left the choice to the orchestrator). The largest index measured (1,940 chunks) searched in p50 23 / p95 32 ms with the default configuration, less than the question's embedding (about 48 ms), and the largest index the caps allow is about 3,350 chunks. An HNSW index would make results approximate, which breaks the harness's exact derivation of every top k, minimum score and window from the wide run, and pgvector filters after the HNSW scan, so a search of one index could return fewer than top k rows. Revisit when the caps allow much larger indexes or when concurrent searches are measured.

> [!NOTE]
> **Decision:** E1 round 2 measures the query instruction with two wordings as two arms against raw `vector` at size 1000 (2026-12-17, the owner's decision): "Given a question about a document, retrieve the passages of the document that answer the question" and Qwen's model-card example "Given a web search query, retrieve relevant passages that answer the query", both in English, fixed before the sweep.

### Round 2: the query instruction (2026-12-17)

Round 2 measures whether putting a fixed instruction before the question helps Qwen3-Embedding, with no re-indexing, at chunk size 1000. The code is `utils/queryText.util.ts` (`toQueryText`), the widened `retrievalMode` cap in `config/configuration.config.ts`, and the harness flag `--retrieval-mode` (section 12). The owner approved the plan on 2026-12-17. The run plan, per set: the same-day `vector` control, then the document arm, then the web_search arm, at `--sizes=1000`, back to back; `es-single` runs first as a smoke test.

> [!NOTE]
> **Decision (D1: two enum values, no version bump):** `retrievalMode` gains `vector_query_instruction_document` and `vector_query_instruction_web_search` as values of the same setting (2026-12-17, the owner's decision). Adding a value to an `allowed` list widens a cap in code and keeps the configuration version, so there is no migration and existing hashes do not change. Narrowing a cap, or removing or renaming a value, needs a new version and a migration. The default stays `vector`.

> [!NOTE]
> **Decision (D2: the names):** the bare `vector_query_instruction` is not a value (2026-12-17, the owner's decision). The instructed mode is a family of values, each naming one fixed text: `vector_query_instruction_document` and `vector_query_instruction_web_search`. `hybrid` is still to come.

> [!NOTE]
> **Decision (D3: the texts, the format, tokens and length):** the texts live in an unexported map in `queryText.util.ts`, pinned by literal tests, and are not settings: a client never sends them, and a new wording is a new value, never an edit (2026-12-17, the owner's decision). The document text is "Given a question about a document, retrieve the passages of the document that answer the question" and the web_search text is "Given a web search query, retrieve relevant passages that answer the query" (the model card's own example), with no final period. The embedded text is `"Instruct: " + task + "\n" + "Query:" + question`, the model card's helper: one space after `Instruct:` and none after `Query:` (the card's TEI curl example writes a space; the helper was chosen). Documents are not re-indexed and get no prefix. `embedding_tokens` is Ollama's count of the embedded text, instruction included. The question's HMAC, `question_characters` and the 1000-character limit stay over the raw trimmed question. Each mode gives a different configuration hash.

> [!NOTE]
> **Decision (D4: the mode is always sent):** the harness sends the mode in the overrides of both searches, even `vector`; the results folder gets the suffix `-<mode>` only when the mode is not `vector`; a search that reports another mode stops the sweep (2026-12-17, the owner's decision). The line of that search is kept in `runs.jsonl` before the stop, because the API stored and counted it.

> [!NOTE]
> **Decision (D5: the comparison):** the orchestrator derives the paired comparison from `runs.jsonl` now, as in round 1, and the statistics become tested code in layer 7 (2026-12-17, the owner's decision). The derivation checks that the marginal hit@3 per set equals `summary.json`, that the index ids at size 1000 are the same across the sweeps and round 1, and that the control's configuration hashes equal round 1's.

> [!NOTE]
> **Decision (D6: the decision rule, fixed before the sweep):** (2026-12-17, the owner's decision)
> - Primary: the pooled paired difference in hit@3 at size 1000, arm minus the same-day control, from the wide run. Each question counts once, with a bootstrap stratified by set: 10,000 resamples, seed 42, percentile intervals. The Bonferroni-adjusted interval for the two arms (1.25th to 98.75th percentile) must lie entirely above 0.
> - No set significantly worse: no per-set 95% interval for hit@3 lies entirely below 0.
> - Guardrails: no pooled 95% interval lies entirely below 0 for hit@1, hit@10, full@3, ctx@3,w1, or context recall at the default configuration (minScore 0.3).
> - Outcomes: candidate, no evidence of a gain, worse, or mixed. If both arms are candidates, the larger pooled mean wins, unless the pooled 95% interval of the document arm against the web_search arm includes 0; then the owner chooses.
> - Descriptive only: the score shift against minScore 0.3 (the paired top-1 score difference for answerable and unanswerable cases, the `noMatch` split, the cases lost to minScore), the numbers per type, tokens and latency. minScore is not retuned here.
> - Making a wording the default is a separate approval.

> [!NOTE]
> **Decision (D7: the design correction and the contract):** `docs/design.md` section 6 wrote `Query: <question>` with a space; it now writes the helper's form, with no space after `Query:`, citing the model card (2026-12-17, the owner's decision). The API contract goes from 0.5.0 to 0.6.0: the `retrievalMode` enum, the question and `tokens.embedding` descriptions, and the `GET /v1/configuration` example.

> [!NOTE]
> **Decision (taken without asking: a refused mode is echoed cut):** when the harness refuses a mode, the message echoes it cut to 64 characters and written as JSON (2026-12-17, the implementer's choice; the owner can reverse it). The value comes from the command line and could be long or hold control characters.

> [!NOTE]
> **Decision (taken without asking: a mismatch line has no numbers):** the line of a search that reported another mode has null tokens and timings, like the other failed lines, with the server's `runId` and `configurationHash` (2026-12-17, the implementer's choice; the owner can reverse it). Its numbers belong to a mode that was not asked for.

> [!NOTE]
> **Decision (taken without asking: no reference search after a wide mismatch):** after a mismatch at the wide search, the reference search of that question is not sent (2026-12-17, the implementer's choice; the owner can reverse it). The sweep stops anyway, and the search would be counted for nothing.

> [!NOTE]
> **Decision (taken without asking: `--check` prints the mode on its second line):** `--check` prints `Retrieval mode: <mode>` right after its `Check:` line (2026-12-17, the implementer's choice; the owner can reverse it).
