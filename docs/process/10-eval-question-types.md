# feature/eval-question-types

The retrieval harness reports its metrics by question type. It adds:

- **The field:** a case of an evaluation set may carry `questionType`, one of `direct`, `paraphrase`, `two-passage`, `cross-reference` or `unanswerable`. The loader keeps it, refuses any other value naming the case by id and never repeating the value, refuses a set where only some cases are typed, and checks that the type agrees with the case (`unanswerable` with `unanswerable: true`; at least two evidence passages for `two-passage` and `cross-reference`). A set without the field loads as before.
- **The results:** every `runs.jsonl` line records the type; `summary.json` adds `byType` per chunk size, with the same recall metrics as the overall (no latency or tokens); `manifest.json` adds the number of cases per type; the printed summary adds one line per type.
- **`--check`** prints the number of cases of each type.
- **From the audit:** the printed size and type lines say how many searches or builds failed, and the loader refuses a case id with a control character.

No API, migration, runs-table, `.env` or evaluated-value change. The owner approved the plan on 2026-12-11, going through the decisions one by one: every recommendation for D1–D9, with two changes. For D1.5 the owner chose one compact line per type in the printed summary over the planner's full block per type. For D5 the owner added the two-passage rule (two passages for `two-passage` and `cross-reference`), after the orchestrator checked with counts only that the private sets already follow it.

The full feature loop ran in this order:

1. planner;
2. test-writer;
3. implementer;
4. code-auditor and owasp-auditor, in parallel;
5. finding-verifier;
6. a second round of test-writer and implementer, for the confirmed findings;
7. docs-keeper.

## Decisions the AI took without asking

| Who | Decision | Where | How to revert |
|---|---|---|---|
| orchestrator | The worktree uses the main checkout's `node_modules` through a junction (local only, not committed) | `.claude/worktrees/eval-question-types/node_modules` | Delete the junction |
| orchestrator | Checked the private sets with scripts that print counts only (types per set, passages per type, id shapes, repeated quotes), never text, to inform D3, D4, D5 and the audit | scratchpad only | — |
| orchestrator | Applied F3 (control characters in ids), which the verifier confirmed as info only, because it is cheap and refuses none of the real sets; chose the character class C0, DEL and C1 (U+0000–U+001F, U+007F–U+009F), wider than `assertSafeName`'s | `src/eval/evaluationSet.ts` | Revert the commit, or narrow the class |
| orchestrator | Applied F1's `, failed: <n>` to the overall size line too, not only to the type lines, after the verifier noted the same gap there | `src/eval/results.ts` | Revert the commit |
| orchestrator | Did not apply F4 (`questionType: null` refused): it is the owner's D4 | — | — |
| orchestrator | Deleted a scratch test file the test-writer left (`test/eval/tmpcheck.test.ts`) | — | — |
| test-writer | Added tests beyond the plan: the `QUESTION_TYPES` export, the key order, a mixed set selected down to typed cases with `--questions`, ids with U+0000 and U+007F, a repeated unsafe id | `test/eval/` | — |
| implementer | In the mixed-set message, M counts the cases with a usable id; a type with no lines at a size gets `questions: 0`; the two-passage rule is skipped when the evidence is already reported as broken; a case refused for its id is not counted in the mixed-set check | `src/eval/evaluationSet.ts`, `src/eval/results.ts` | — |
| docs-keeper | One `> [!NOTE]` box per decision (D1–D9) and per audit change, eleven in all | `docs/project-guide.md` | — |

## Plan against what was done

- **Built as planned:** everything in the approved plan, D1–D9, with the owner's two changes (D1.5 compact lines, D5 two-passage rule).
- **Changed by the audit:** F1 (failed counts in the printed lines), F2 (a test that checked nothing), F3 (control characters in ids).
- **Checked on the private sets:** `--check` passes on the four sets. The two Spanish sets print their counts per type (266 and 45 cases); the two older sets print "Question types: none in this set" and load as before. Nothing but counts and ids was printed.
- **Not done, as planned:** no chart (layer 10), no sweep against the API (an experiment loop), no change to the sets.
- **Open for later:** whether the lab notebook names the Spanish sets when E1 runs (D9 covers only these docs).
- **Commit trailers:** the agents' trailers lost their angle brackets, because the hook refuses `<` and `>`. The orchestrator fixed them before the push.
- **`npm test` in the agents:** the implementer could not read the full suite's totals (the run moved to the background); the orchestrator ran it.

## Findings funnel

| Stage | Findings |
|---|---|
| code-auditor | 4: F1 low (a failed search reads as a real result in the printed type lines); F2 info (two test assertions that check nothing); F3 info (ids printed with control characters); F4 info (`null` refused) |
| owasp-auditor | 0 findings. Two checks outside the code (ids carry no text; no repeated quotes), both run by the orchestrator on counts: both clean |
| finding-verifier | F1, F2 and F3 confirmed; F4 refuted as a defect (it is D4). Noted in passing: the overall size line has F1's gap; `reference.noMatch` counts searches, not questions, with repeats |
| fixed | 3: F1 (with the size line), F2, F3. Each code fix has a test that failed first |
| documented, no code | `reference.noMatch` with repeats, in the guide |

## Test quality

- **Round 1:** the test-writer wrote the tests first, in `test/eval/` (a new `results.test.ts` of pure unit tests, plus `evaluationSet`, `retrievalHarness` and the fixtures). 29 of the 50 unit tests and 13 of the harness tests were red, each for the missing feature; the orchestrator confirmed the unit counts. The overall numbers in the new unit tests were worked out by hand and matched today's code before the change.
- **Round 2:** 15 new tests red first (F1 and F3); the F2 change passes today, being a test fix. Guards kept: nothing appended when nothing failed, ordinary ids still load.
- **Final:** 1567 tests, all passing (1549 after round 1; layer 5's report ended at 1503), plus a clean typecheck, `node --test .claude/hooks/tests/` (220) and `node --test .claude/metrics/tests/` (74), all run by the orchestrator.
- **Limits:** the typed sweep runs at one chunk size only, to keep the suite time down.

## Rework

- A second round of the test-writer and the implementer, caused by the audit (three confirmed findings).
- No role ran twice for any other reason.

<!-- usage-report:start -->
## Usage and cost

`feature/eval-question-types` (no pull request merged yet): 219 model calls from 2026-12-11 22:01 to 2026-12-12 01:32 UTC, in 1 session (bf739798).

**API-equivalent cost: USD 11.18**: what these tokens would cost on the Claude API at the prices of 2026-11-03; a subscription plan bills differently.

| Role | Step | Launches | Calls | Input | Output (thinking) | Cache write | Cache read | Cost | Share |
|---|---|---|---|---|---|---|---|---|---|
| orchestrator | orchestration | 0 | 58 | 156 | 38,651 (7,359) | 168,372 | 8,962,078 | USD 3.91 | 35 % |
| planner | plan | 1 | 16 | 32 | 47,788 (36,317) | 147,815 | 1,382,711 | USD 1.97 | 18 % |
| test-writer | tests | 2 | 54 | 108 | 81,638 (36,110) | 242,750 | 4,890,272 | USD 1.91 | 17 % |
| code-auditor | audit | 1 | 10 | 20 | 15,485 (11,048) | 106,295 | 683,061 | USD 0.98 | 9 % |
| implementer | code | 2 | 48 | 102 | 23,898 (3,884) | 151,733 | 3,059,377 | USD 0.92 | 8 % |
| owasp-auditor | audit | 1 | 14 | 28 | 10,470 (4,777) | 98,538 | 908,311 | USD 0.88 | 8 % |
| finding-verifier | verification | 1 | 9 | 18 | 5,259 (1,853) | 39,701 | 242,321 | USD 0.35 | 3 % |
| docs-keeper | docs | 1 | 10 | 20 | 8,877 (325) | 50,088 | 339,321 | USD 0.25 | 2 % |

### By model

| Model | Calls | Output | Cache read | Cost | Share |
|---|---|---|---|---|---|
| claude-opus-5-5 | 107 | 117,653 | 12,178,482 | USD 8.10 | 72 % |
| claude-sonnet-5-5 | 112 | 114,413 | 8,288,970 | USD 3.08 | 28 % |

### Agents

| Start (UTC) | Role | Model | Description | Calls | Cost |
|---|---|---|---|---|---|
| 2026-12-11 22:01 | planner | claude-opus-5-5 | Plan eval per-question-type metrics | 16 | USD 1.97 |
| 2026-12-12 00:45 | test-writer | claude-sonnet-5-5 | Write failing tests for question types | 35 | USD 1.46 |
| 2026-12-12 00:55 | implementer | claude-sonnet-5-5 | Implement question types in harness | 27 | USD 0.68 |
| 2026-12-12 01:06 | code-auditor | claude-opus-5-5 | Audit question-type change | 10 | USD 0.98 |
| 2026-12-12 01:06 | owasp-auditor | claude-opus-5-5 | OWASP review of question types | 14 | USD 0.88 |
| 2026-12-12 01:08 | finding-verifier | claude-opus-5-5 | Verify code-audit findings | 9 | USD 0.35 |
| 2026-12-12 01:09 | test-writer | claude-sonnet-5-5 | Tests for confirmed audit findings | 19 | USD 0.45 |
| 2026-12-12 01:12 | implementer | claude-sonnet-5-5 | Apply confirmed audit fixes | 21 | USD 0.24 |
| 2026-12-12 01:22 | docs-keeper | claude-sonnet-5-5 | Document question types in harness | 10 | USD 0.25 |

### Extra rounds

Launches of a role after its first, such as a second test-writer after the audit.

| Role | Launches | Extra | Cost of the extra rounds |
|---|---|---|---|
| test-writer | 2 | 1 | USD 0.45 |
| implementer | 2 | 1 | USD 0.24 |

### Check against Claude Code's own estimate

No session of this loop has a cost estimate from Claude Code.

Generated by `.claude/metrics/usage-report.mjs` on 2026-12-12 01:33 UTC from the Claude Code transcripts.
<!-- usage-report:end -->
