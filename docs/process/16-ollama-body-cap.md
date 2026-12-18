# feature/ollama-body-cap

A hardening fix in a feature loop. During the PR #13 loop the owasp-auditor reported O2: `requestOllama` read Ollama's whole answer body with `response.json()`, with no byte limit. The finding-verifier confirmed it as pre-existing, so it was left as a follow-up. The guide had also deferred the same problem to layer 13, as O3 of layer 4 and O5 of layer 5.

Every answer is now read as a stream with a byte cap, `MAX_OLLAMA_ANSWER_BYTES` = 479,296 bytes. The cap is derived in code from `EMBEDDING_BATCH_SIZE` and `EMBEDDING_DIMENSIONS`: twice the largest real batch answer, written with the longest number Go writes for a float32. A body over the cap is cut, the connection is cancelled, and the answer is the existing `MalformedModelAnswerError`, which never echoes the body. There is no migration, no new dependency, no new setting and no change to an evaluated value.

The owner approved the planner's plan on 2026-12-18, D1 to D7, all on the recommended options. The decisions are in the guide, under "Model calls".

Number 15 is taken by `feature/e1-round2-sweeps`, whose pull request was still open when this loop began, so this report is 16.

## Decisions the AI took without asking

| Who | Decision | Where | How to revert |
|---|---|---|---|
| planner | The ×2 safety factor on the cap, the 4 KiB room for the fields around the vectors, and the message "Ollama answered with a body larger than N bytes". All were in the approved plan | `ollama.config.ts`, `ollama.service.ts` | Change the constants or the message |
| test-writer | Changed the `cutResponse` double to declare 300,000 bytes instead of 1,000,000. With the new up-front `Content-Length` refusal, the old value would have turned every "connection cut" test into a malformed-answer test | `test/doubles/fakeOllama.ts` | — (needed by the plan) |
| test-writer | Added tests beyond the plan: the pinned value 479,296, the exact boundary for both chunked and `Content-Length` bodies, a character and a BOM split across chunks, a limit that falls mid-character, and two more invalid limits (`-Infinity`, `MAX_SAFE_INTEGER + 1`) | `test/` | Remove the tests |
| implementer | Named the unexported constants of the arithmetic and added `ERROR_DETAIL_MAX_CHARACTERS`, `ERROR_BODY_MAX_BYTES`, `OVER_LIMIT_MESSAGE` and the `cancelBody` helper; the batch-limit message "embedTextsService takes at most 10 texts at a time" | `ollama.config.ts`, `ollama.service.ts` | Rename |
| orchestrator | Chose which audit findings to fix here: F1, F2, F3 (CLAUDE.md forbids callback chains), F6, and comment fixes for F4 and F8. F9/O1, F5, O3 and O4 were left as follow-ups, and F7 was left as designed | this report, the guide | Reopen a finding |
| orchestrator | Ran the docs-keeper in parallel with the test-writer's audit-fix round, to save time after the owner asked how long the loop would take. They edit different files | — | — |
| orchestrator | Deleted eight untracked temporary files the test-writer left in `test/utils/` (each held only `export {};`; its role cannot delete) | — | — |
| orchestrator | Added the attribution trailer with `--amend` to the four agent commits (local, before any push). The hook refuses `<` and `>` in the agents' commands | git history | — |

## Plan against what was done

- **Done as planned:**
  - `MAX_OLLAMA_ANSWER_BYTES` in `ollama.config.ts`, derived and not an `.env` setting (D2, D3);
  - `readLimitedText.util.ts`, which reads with a reader, cancels once the cap is passed and decodes once with a non-fatal decoder (D6, D7);
  - a `Content-Length` over the cap is refused before reading (D4);
  - a non-OK GET reads at most 800 bytes and keeps 200 characters, and a non-OK POST cancels its body unread (D5);
  - `embedTextsService` refuses more than `EMBEDDING_BATCH_SIZE` texts before sending (D1);
  - the over-cap error is re-thrown ahead of the connection mapping, so indexing fails the build at once instead of requeuing it.
- **Added after the audit:**
  - `readLimitedText` refuses a limit that is not a non-negative safe integer (F1);
  - an over-limit answer stays malformed when the timeout or the caller aborts while the body is being cancelled (F2);
  - the body is cancelled through a try/catch helper, not a `.catch()` chain (F3);
  - the end-to-end indexing test covers the chunked body as well (F6);
  - two comments corrected (F4, F8).
- **Docs:**
  - design sections 11 and 12;
  - the guide: "Model calls", the layer 4 limits table, O3 of layer 4 and O5 of layer 5 struck through as done, seven Decision boxes and a box for the follow-ups;
  - the README;
  - the `layered-express-service` skill.
  - No change to `.env.example` (no new setting) or the OpenAPI contract (a malformed answer was already the generic 500, or "Indexing failed").
- **Not done here:** RAG Web's `ollama.service.ts` has the same unlimited read. It is the owner's other project.

## Findings funnel

| Step | Count | Detail |
|---|---|---|
| code-auditor | 9 | F1, F2, F3 and F9 low, F4 to F8 info. No critical, high or medium findings |
| owasp-auditor | 4 | O1 low, pre-existing (= F9), O2 to O4 info |
| finding-verifier | 1 refuted | O2 refuted (a design note); F1, F5 to F9 and O4 confirmed; F2 and F4 partly confirmed; F3 uncertain (it depends on CLAUDE.md, which the verifier cannot read); O3 not a finding about the current code |
| fixed in code | 3 | F1 (the limit is validated), F2 (catch order), F3 (no callback chain) |
| tests only | 1 | F6 (the chunked variant of the indexing test) |
| fixed in a comment | 2 | F4 (the header is the compressed size), F8 (UTF-16 code units, not characters) |
| left as designed | 1 | F7 (the batch guard is a plain Error; no caller can reach it) |
| follow-up | 4 | F9/O1: the GET error snippet reaches the log with control characters (low, pre-existing). F5: the 800-byte bound is not pinned by a test. O4: the eval harness's `apiClient.ts` reads the API's answers with no byte limit (pre-existing; another task owns the harness). O3: a future chat or streamed answer needs its own cap |

## Test quality

- **Before the code:** 1 new unit file (`readLimitedText.test.ts`, 16 tests) and updates to 4 test files and the fake Ollama server.
  - Every behavior test was red for its stated reason before the code existed: "Missing expected rejection", a 504 where a malformed answer was expected, a connection still open after 2 s, or the missing export.
  - The guards passed before and after the change: a cut connection, a stalled body, multi-byte names, the BOM, an abort, a timeout, a 204.
  - The test-writer checked the tests against a temporary reference implementation before handing them over. That is how it found the `cutResponse` conflict.
- **The audit fixes:** 11 tests (9 for F1, 2 for F2), red before the fix. The F1 tests fail with "Missing expected rejection", or "the source was not read, 1 !== 0" for negative limits. The F2 tests fail with ModelTimeoutError and RequestCancelledError where a malformed answer was expected. The two F6 variants are coverage and passed before the fix.
- **Final state:** the suite passed 1683 of 1683 at `c87974e`, in one run by the orchestrator with nothing else on the test database. Typecheck and build are clean, the hook tests pass, and the changed files were scanned for invisible characters.
- **Weak spot:** F5. The 800-byte bound on GET error bodies is not pinned: any bound of 600 bytes or more gives the same message.

## Rework

- **The first test-writer launch was blocked by the orchestrator's mistake.** A `cd` into the shared notes folder, run in the same message as the launch, moved the session's working folder. The agent started outside the worktree, and the scope hook rightly refused every read and write. It wrote nothing, and it was relaunched from the worktree.
- **A second test and fix round,** for F1, F2 and F6.
- **The commit trailer:** four agent commits lacked the angle brackets, because the hook refuses `<` and `>`. The orchestrator amended each before pushing.
- **The suite's runs:**
  - The agents' full `npm test` runs moved to the background after 180 s, and the agents could not read their output.
  - The implementer ran test groups while its own background run was using the shared test database, and both runs failed (a missing relation, a migration deadlock). Rerun one at a time, every group passed.
  - The orchestrator ran the full suite once at the end, alone, for the counts.
- **The app was closed in the middle of the loop.** The orchestrator resumed from the git state; nothing was lost.
- **Attribution left open:** 12 calls from the coordinating session in the main checkout fell in the overlap with `feature/e1-round2-sweeps` and are ambiguous. That session's earlier calls belong to other loops, so a whole-session override would move them too. They are left ambiguous, and the owner decides in `overrides.json`. The usage tables below count this loop's own session and agents only.

<!-- usage-report:start -->
## Usage and cost

`feature/ollama-body-cap` (no pull request merged yet): 294 model calls from 2026-12-18 03:16 to 2026-12-18 16:31 UTC, in 1 session (64d29fd0).

**API-equivalent cost: USD 13.32**: what these tokens would cost on the Claude API at the prices of 2026-11-03; a subscription plan bills differently.

| Role | Step | Launches | Calls | Input | Output (thinking) | Cache write | Cache read | Cost | Share |
|---|---|---|---|---|---|---|---|---|---|
| orchestrator | orchestration | 0 | 49 | 112 | 36,009 (3,843) | 239,251 | 7,447,061 | USD 4.12 | 31 % |
| test-writer | tests | 3 | 91 | 192 | 89,141 (36,914) | 259,346 | 7,978,835 | USD 2.34 | 18 % |
| planner | plan | 1 | 18 | 36 | 58,482 (45,520) | 137,576 | 1,692,457 | USD 2.20 | 16 % |
| owasp-auditor | audit | 1 | 22 | 44 | 31,825 (21,251) | 96,395 | 1,209,783 | USD 1.36 | 10 % |
| implementer | code | 2 | 77 | 160 | 27,269 (6,143) | 246,287 | 4,314,209 | USD 1.32 | 10 % |
| code-auditor | audit | 1 | 12 | 24 | 24,158 (16,684) | 76,856 | 610,351 | USD 0.99 | 7 % |
| finding-verifier | verification | 1 | 15 | 30 | 14,950 (7,718) | 61,448 | 645,380 | USD 0.74 | 6 % |
| docs-keeper | docs | 1 | 10 | 20 | 10,495 (641) | 47,324 | 283,136 | USD 0.25 | 2 % |

### By model

| Model | Calls | Output | Cache read | Cost | Share |
|---|---|---|---|---|---|
| claude-opus-5-5 | 116 | 165,424 | 11,605,032 | USD 9.41 | 71 % |
| claude-sonnet-5-5 | 178 | 126,905 | 12,576,180 | USD 3.91 | 29 % |

### Agents

| Start (UTC) | Role | Model | Description | Calls | Cost |
|---|---|---|---|---|---|
| 2026-12-18 03:16 | planner | claude-opus-5-5 | Plan Ollama body byte cap | 18 | USD 2.20 |
| 2026-12-18 03:49 | test-writer | claude-sonnet-5-5 | Write failing body-cap tests | 8 | USD 0.10 |
| 2026-12-18 03:50 | test-writer | claude-sonnet-5-5 | Write failing body-cap tests | 54 | USD 1.78 |
| 2026-12-18 04:04 | implementer | claude-sonnet-5-5 | Implement Ollama body byte cap | 44 | USD 0.80 |
| 2026-12-18 04:29 | owasp-auditor | claude-opus-5-5 | OWASP audit of body cap | 22 | USD 1.36 |
| 2026-12-18 04:29 | code-auditor | claude-opus-5-5 | Code audit of body cap | 12 | USD 0.99 |
| 2026-12-18 04:35 | finding-verifier | claude-opus-5-5 | Verify audit findings | 15 | USD 0.74 |
| 2026-12-18 04:37 | test-writer | claude-sonnet-5-5 | Tests for confirmed findings F1 F2 F6 | 29 | USD 0.45 |
| 2026-12-18 04:38 | docs-keeper | claude-sonnet-5-5 | Docs for Ollama body cap | 10 | USD 0.25 |
| 2026-12-18 16:06 | implementer | claude-sonnet-5-5 | Apply confirmed audit fixes | 33 | USD 0.52 |

### Extra rounds

Launches of a role after its first, such as a second test-writer after the audit.

| Role | Launches | Extra | Cost of the extra rounds |
|---|---|---|---|
| test-writer | 3 | 2 | USD 2.24 |
| implementer | 2 | 1 | USD 0.52 |

### Check against Claude Code's own estimate

No session of this loop has a cost estimate from Claude Code.

Generated by `.claude/metrics/usage-report.mjs` on 2026-12-18 16:31 UTC from the Claude Code transcripts.
<!-- usage-report:end -->
