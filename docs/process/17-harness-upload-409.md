# feature/harness-upload-409

A fix to the evaluation harness, run as a feature loop. On 2026-12-12 the first evaluation-100 sweep of E1 stopped at its second upload. `POST /v1/documents` answered 409 "maximum number of index builds in progress", because an account may have `MAX_ACTIVE_INDEX_BUILDS_PER_USER` builds in progress (1 by default) and each upload queues its document's first index. The upload step did not wait that out, although the index step already did. The owner worked around it by raising the cap in the development `.env`, and the fix was left as a follow-up (report 12).

Before each upload of a document it has not found by content hash, the harness now reads `GET /v1/documents`. It counts the account's queued and indexing builds by the API's own rule and waits until the count is below the cap the preflight read. The wait is bounded by the build timeout. It also covers a build left in progress before the sweep. Only the harness changed (`src/eval/`), with its tests and docs. There is no API change, migration, dependency or evaluated value.

The owner approved the planner's plan on 2026-12-18, D1 to D7, all on the recommended options. After the audit the owner kept D6, the 503 on upload, as approved (see below). The decisions are in the guide, section 12, "The harness".

The loop ran in the session that had just closed `feature/ollama-body-cap`, at the owner's request, rather than in a fresh orchestrator session. The metrics separate it from its begin marker.

## Decisions the AI took without asking

| Who | Decision | Where | How to revert |
|---|---|---|---|
| test-writer | Added fixture hooks: `refuseUploads`, `refuseLaterDocumentLists` (with `after`), `reportMaxActivePerUser`, `onRequest` and `RecordedRequest.status`; and a guard that deletes the test's documents and waits for the restarted worker's first look, after a TRUNCATE deadlock in its first run | `test/eval/harnessFixtures.ts`, `retrievalHarness.test.ts` | Remove the hooks |
| test-writer | Added tests beyond the plan: a refused list while waiting, the plural count wording, and a refused list after one sleep | `test/eval/retrievalHarness.test.ts` | Remove the tests |
| implementer | Worded the wait line, the deadline message, the `readCaps` refusal and the missing-caps stop | `src/eval/retrievalHarness.ts` | Change the messages |
| orchestrator | Chose the fixes made after the audit: the F1 comment and a test pinning D6, F5, two parts of F4, F3/O1 (a cap below 1 refused in the preflight, no fallback to 0), and the "1 builds" grammar. Left as follow-ups: F2 (the owner kept it), the other parts of F4, F6, F7, O2, O3 and O4 | this report, the guide | Reopen a finding |
| orchestrator | Ran the docs-keeper in parallel with the auditors, which read code only | — | — |
| orchestrator | Did not edit `docs/process/12-e1-retrieval-sweeps.md`, which still calls this fix a follow-up. Process reports record their own loop | — | Add a note there |
| orchestrator | Added the attribution trailer with `--amend` to the four agent commits (local, before any push). The hook refuses `<` and `>` in the agents' commands | git history | — |

## Plan against what was done

- **Done as planned:**
  - `activeBuildsOf`, which matches `assertBuildCapacityService`: every document of the account, any size or model (D1);
  - `waitForBuildRoom`: it polls `GET /v1/documents` at the poll interval, the deadline is the build timeout for each upload, and a non-200 list stops the sweep (D1);
  - `ensureDocuments` waits before each new upload (D1);
  - any non-202 answer stops the sweep with the server's message, and no message text is matched (D2);
  - one waiting line per upload that waits (D3);
  - the preflight does not refuse on the cap (D4);
  - `ensureIndex` is unchanged, with a comment (D5);
  - a 503 on upload is handled as before (D6);
  - the structure skill sentence (D7).
- **Added after the audit:**
  - the `ensureDocuments` comment and the test contract now say that a 503 follows D6, and a test pins D6;
  - the count says "1 build of the account is in progress" for one build;
  - `readCaps` refuses an `indexes.maxActivePerUser` that is not a whole number of at least 1, and the wait stops at once without caps instead of falling back to 0;
  - two tests made stronger (F4) and one deadline test made safe on a slow machine (F5).
- **Docs:**
  - design sections 7 and 11;
  - the guide: section 12, the known limit in section 13 marked fixed, the Decision boxes and a box for the open items;
  - the README;
  - the structure skill.
  - No change to `.env.example` or the OpenAPI contract.
- **Not done here:**
  - the E1 notebook (append-only, the lab-reporter's);
  - removing `MAX_ACTIVE_INDEX_BUILDS_PER_USER=10` from the development `.env` (the owner's file, optional).

## Findings funnel

| Step | Count | Detail |
|---|---|---|
| code-auditor | 8 | F1 medium, F2 to F7 low, F8 info |
| owasp-auditor | 4 | O1 and O2 low, O3 and O4 info. No critical, high or medium findings |
| finding-verifier | 0 refuted | F1 partly confirmed and lowered to low (the comment was false; the behaviour is D6); F2, F4, F5, F7 and O3 confirmed; F3/O1, F6, O2 and O4 partly confirmed; F8 info |
| asked the owner | 2 | F1 and F2 touch approved decisions (D6 and the list contract). The owner kept both |
| fixed in code | 2 | F3/O1 (`readCaps` refuses a cap below 1; no fallback to 0), F8 grammar |
| fixed in a comment | 1 | F1 (the 503 retry), plus a test pinning D6 |
| tests only | 2 | F4 (anchored count, a refused list after a sleep), F5 (deadline test timing) |
| follow-up | 7 | F2 (kept by the owner), F4 (a cap-2 test, the deadline for each upload), F6 (the test worker's timer against a TRUNCATE, pre-existing), F7 (two files with the same cleaned text, pre-existing), O2 (timeout and poll interval not bounded, pre-existing), O3 (the API's answers read with no byte limit, pre-existing), O4 (the deadline checked only between polls) |

## Test quality

- **Before the code:** changes to `test/eval/retrievalHarness.test.ts` and its fixtures. They run the real app against the test database with the cap at 1; only Ollama is faked.
  - Four behaviour tests were red for their stated reason before the code existed: two documents, a build left in progress, a build that never finishes, and a list refused while waiting.
  - The guards passed before and after: a refused upload for the documents cap, the same text, and an unexpected "in progress", plus no wait line when nothing waits.
  - The first build is held by a request event, not a timer, and is released in `finally`.
- **The audit fixes:** five tests red before the fix: the singular wording in three places, and the caps 0 and 1.5. The D6 test and the strengthened list test passed before the fix; they pin behaviour.
- **Final state:** the suite passed 1696 of 1696 at `5391fe1` (the last code commit; only docs came after), in one run by the orchestrator with nothing else on the test database. Typecheck and build are clean, and the changed files were scanned for invisible characters.
- **Weak spots:**
  - every test runs with a cap of 1, so `active === 0` would pass as well as `active < cap`;
  - no test checks that the deadline restarts for each upload.
  - Both are follow-ups.

## Rework

- **A second test and fix round,** for F1, F3/O1, F4, F5 and the grammar.
- **A TRUNCATE deadlock** in the test-writer's first run (the restarted indexing worker against the next test's reset). It added a guard; the 10 s timer can still meet a reset (F6, pre-existing).
- **The implementer could not read the structure skill** (the scope hook refuses `.claude/skills/` for its role). The orchestrator checked its `src/eval/` rule against the change: no conflict.
- **The commit trailer:** four agent commits lacked the angle brackets. The orchestrator amended each before pushing.
- **The suite's counts:** the agents' full runs moved to the background and they could not read the output. The orchestrator ran the suite once at the end, alone.
- **Attribution left open:** calls from the coordinating session in the main checkout fell in the overlap with `feature/e1-round2-sweeps` and are ambiguous (27 across this loop and the previous one). That session's earlier calls belong to other loops, so a whole-session override would move them too. The owner decides in `overrides.json`. The usage tables below count this loop's own session and agents only.

<!-- usage-report:start -->
## Usage and cost

`feature/harness-upload-409` (no pull request merged yet): 245 model calls from 2026-12-18 17:16 to 2026-12-18 21:38 UTC, in 1 session (64d29fd0).

**API-equivalent cost: USD 13.47**: what these tokens would cost on the Claude API at the prices of 2026-11-03; a subscription plan bills differently.

| Role | Step | Launches | Calls | Input | Output (thinking) | Cache write | Cache read | Cost | Share |
|---|---|---|---|---|---|---|---|---|---|
| orchestrator | orchestration | 0 | 36 | 78 | 25,674 (1,077) | 326,090 | 9,838,233 | USD 5.09 | 38 % |
| planner | plan | 1 | 28 | 56 | 47,613 (36,710) | 202,206 | 3,812,626 | USD 2.73 | 20 % |
| test-writer | tests | 2 | 49 | 98 | 64,165 (32,228) | 252,606 | 4,260,662 | USD 1.70 | 13 % |
| code-auditor | audit | 1 | 34 | 68 | 27,604 (17,750) | 109,636 | 2,010,091 | USD 1.50 | 11 % |
| owasp-auditor | audit | 1 | 16 | 32 | 16,016 (8,079) | 69,689 | 692,360 | USD 0.81 | 6 % |
| finding-verifier | verification | 1 | 15 | 30 | 11,655 (4,938) | 58,597 | 596,362 | USD 0.65 | 5 % |
| implementer | code | 2 | 51 | 106 | 14,716 (2,162) | 102,778 | 2,241,569 | USD 0.63 | 5 % |
| docs-keeper | docs | 2 | 16 | 32 | 13,937 (154) | 77,853 | 401,911 | USD 0.37 | 3 % |

### By model

| Model | Calls | Output | Cache read | Cost | Share |
|---|---|---|---|---|---|
| claude-opus-5-5 | 129 | 128,562 | 16,949,672 | USD 10.77 | 80 % |
| claude-sonnet-5-5 | 116 | 92,818 | 6,904,142 | USD 2.70 | 20 % |

### Agents

| Start (UTC) | Role | Model | Description | Calls | Cost |
|---|---|---|---|---|---|
| 2026-12-18 17:17 | planner | claude-opus-5-5 | Plan harness upload 409 fix | 28 | USD 2.73 |
| 2026-12-18 17:48 | test-writer | claude-sonnet-5-5 | Write failing harness 409 tests | 26 | USD 1.19 |
| 2026-12-18 17:56 | implementer | claude-sonnet-5-5 | Implement harness build-room wait | 28 | USD 0.40 |
| 2026-12-18 18:05 | owasp-auditor | claude-opus-5-5 | OWASP audit of harness wait | 16 | USD 0.81 |
| 2026-12-18 18:05 | code-auditor | claude-opus-5-5 | Code audit of harness wait | 34 | USD 1.50 |
| 2026-12-18 18:05 | docs-keeper | claude-sonnet-5-5 | Docs for harness 409 fix | 7 | USD 0.18 |
| 2026-12-18 18:10 | finding-verifier | claude-opus-5-5 | Verify harness audit findings | 15 | USD 0.65 |
| 2026-12-18 21:16 | test-writer | claude-sonnet-5-5 | Tests for harness audit fixes | 23 | USD 0.51 |
| 2026-12-18 21:20 | implementer | claude-sonnet-5-5 | Apply harness audit fixes | 23 | USD 0.23 |
| 2026-12-18 21:30 | docs-keeper | claude-sonnet-5-5 | Docs after harness audit fixes | 9 | USD 0.20 |

### Extra rounds

Launches of a role after its first, such as a second test-writer after the audit.

| Role | Launches | Extra | Cost of the extra rounds |
|---|---|---|---|
| test-writer | 2 | 1 | USD 0.51 |
| implementer | 2 | 1 | USD 0.23 |
| docs-keeper | 2 | 1 | USD 0.20 |

### Check against Claude Code's own estimate

No session of this loop has a cost estimate from Claude Code.

Generated by `.claude/metrics/usage-report.mjs` on 2026-12-18 21:38 UTC from the Claude Code transcripts.
<!-- usage-report:end -->
