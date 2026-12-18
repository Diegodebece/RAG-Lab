# feature/e1-query-instruction

The code for E1 round 2, a feature loop. The owner approved this round on 2026-12-17. The change adds two question-time retrieval modes, `vector_query_instruction_document` and `vector_query_instruction_web_search`. In these modes the question is embedded as `Instruct: <task>\nQuery:<question>`, the form of the official helper on the Qwen3-Embedding model card: no space after `Query:`. Documents are not re-indexed. The evaluation harness gains a `--retrieval-mode` flag, with a preflight check and a stop when the API runs another mode. There is no migration and no configuration version bump, and every existing hash stays the same.

The sweeps are not part of this pull request. The owner merges this code first and restarts the development API on `main`. Then the experiment loop runs on its own branch, `feature/e1-round2-sweeps`, under the decision rule recorded in `docs/design.md` section 7.

The owner approved the planner's plan as it stood: D1 to D7, all on the recommended options. The decisions are listed in the guide, section 13, "Round 2: the query instruction".

## Decisions the AI took without asking

| Who | Decision | Where | How to revert |
|---|---|---|---|
| orchestrator | Checked the model card before planning. Chose the official helper's form, with no space after `Query:`. The card's TEI example and design section 6 both had a space. The choice went into the plan, which the owner approved | `queryText.util.ts`, design section 6 | A new value with the other form |
| orchestrator | Proposed the decision rule (D6). The analyst's proposal named the primary metric but gave no rule. The owner approved it with the plan | design section 7 | Change the rule before the sweep |
| implementer | A refused harness mode is echoed as JSON, cut to 64 characters | `src/eval/retrievalHarness.ts` | Change the message |
| implementer | A mode-mismatch line has null tokens and timings, like other failed lines, though the API returned them | `src/eval/retrievalHarness.ts` | Copy the numbers into the line |
| implementer | After a mismatch at the wide search, the reference search is not sent | `src/eval/retrievalHarness.ts` | Send it and keep both lines |
| test-writer | `--check` prints the mode on its second line, right after `Check:` | `src/eval/retrievalHarness.ts`, the H2c test | Move the line |
| orchestrator | Stopped a full test run the test-writer had left in the background. It shared the test database with the next agent's runs | — | — |
| orchestrator | Added the attribution trailer to the implementer's first commit with `--amend` (local, before any push). The hook refuses `<` and `>` in the implementer's commands | git history | — |
| orchestrator | Committed the implementer's second fix itself, for the same reason | git history | — |

## Plan against what was done

- **Done as planned:**
  - the cap widened to three values;
  - `queryText.util.ts`, with the texts in an unexported map, pinned by literal tests;
  - `runs.service.ts` using it;
  - the harness option and flag, sent on both searches;
  - the preflight check against `GET /v1/configuration`;
  - the stop on a mismatch;
  - the folder suffix, `retrievalMode` in the manifest and summary, and the printed line.
  - `CONFIGURATION_VERSION` is still 1, `migrations/` is unchanged, and the pinned default hash still passes.
- **Added after the audit:**
  - a mismatch now keeps the run that showed it as a failed line in `runs.jsonl` (F2);
  - `--check` prints the mode (F6);
  - two comments corrected (F1, F4).
- **Docs:**
  - design sections 4, 5, 6, 7 and 11;
  - the guide, with D1 to D7 and four boxes for choices taken without asking;
  - the README;
  - the OpenAPI contract 0.5.0 → 0.6.0;
  - the API README;
  - the service and structure skills, and the skill's config template.
- **Not tested:** the CLI's flag mapping in `src/eval/retrieval.ts`. No test loads that entry point, as for the other flags. The es-single smoke run of the sweeps checks it: the printed mode line and the manifest.
- **Not done here:** the sweeps, the notebook entry and the analyst's reading. They belong to the experiment loop.

## Findings funnel

| Step | Count | Detail |
|---|---|---|
| code-auditor | 6 | F1 low, F2 low, F3 to F6 info |
| owasp-auditor | 3 | O1 info (= F1), O2 low (pre-existing), O3 info (= F3) |
| finding-verifier | 0 refuted | F1 and F2 partly confirmed, F3 to F6 confirmed, O2 pre-existing |
| fixed in code | 2 | F2 (a mismatch keeps its run in `runs.jsonl`), F6 (`--check` prints the mode) |
| fixed in a comment | 2 | F1 (the cap rule: adding a value keeps the version), F4 (the length limit is over the raw question) |
| documented, no code | 2 | F3 (a question can carry its own `Instruct:` line; only the caller's own search), F5 (the harness checks the reported mode, not the embedded text) |
| follow-up | 2 | O2: Ollama's answer body is read with no byte limit (pre-existing). Seen by the verifier: a throw during the reference search for another reason, such as the daily limit, still loses a finished wide line |

## Test quality

- **Before the code:** 1 new unit file and updates to 8 test files. Every new test was red for the stated reason before the code existed. The guards passed: the raw question in `vector`, unknown keys refused, no rebuild, the secret scan, and the pinned default hash.
- **The audit fixes:** 3 tests (H4 strengthened, a new reference-mismatch test, H2c updated), red before the fix.
- **Final state:** the suite passed 1613 of 1613 at `348afba`. After the audit fixes, the implementer's full run exited 0 and the harness file passed 58 of 58. Typecheck and build are clean. The edited files were scanned for invisible characters.
- **Weak spot the auditor found:** the first H4 test claimed "what was measured is kept" but did not read `runs.jsonl`. It does now.

## Rework

- **A second test and fix round,** for F2 and F6.
- **A type error from the test-writer's fixture change:** `runId` can now be null. The typecheck failed after the fix, and the test-writer was resumed once.
- **The commit trailer:** the implementer's two commits lacked it, because the hook refuses `<` and `>`. The orchestrator amended the first and wrote the second.
- **The suite's runs:**
  - The test-writer's first full run broke because another run used the shared database at the same time, and its second full run was stopped.
  - The implementer's runs moved to the background after 180 s, so it could not read the counts. The orchestrator ran the suite once more to get them.

<!-- usage-report:start -->
## Usage and cost

`feature/e1-query-instruction` (no pull request merged yet): 364 model calls from 2026-12-18 01:00 to 2026-12-18 02:04 UTC, in 1 session (8becfe59).

**API-equivalent cost: USD 14.67**: what these tokens would cost on the Claude API at the prices of 2026-11-03; a subscription plan bills differently.

| Role | Step | Launches | Calls | Input | Output (thinking) | Cache write | Cache read | Cost | Share |
|---|---|---|---|---|---|---|---|---|---|
| planner | plan | 1 | 33 | 66 | 68,900 (50,372) | 264,060 | 5,352,486 | USD 3.77 | 26 % |
| test-writer | tests | 2 | 102 | 208 | 70,240 (20,808) | 351,370 | 14,300,284 | USD 3.01 | 21 % |
| orchestrator | orchestration | 0 | 42 | 94 | 32,002 (3,536) | 84,369 | 7,491,735 | USD 2.81 | 19 % |
| code-auditor | audit | 1 | 43 | 86 | 22,584 (12,126) | 128,111 | 3,135,773 | USD 1.72 | 12 % |
| implementer | code | 2 | 76 | 156 | 29,865 (4,562) | 157,585 | 4,491,251 | USD 1.14 | 8 % |
| owasp-auditor | audit | 1 | 23 | 46 | 16,151 (6,445) | 99,807 | 1,246,169 | USD 1.07 | 7 % |
| docs-keeper | docs | 1 | 31 | 62 | 23,303 (962) | 91,447 | 1,722,584 | USD 0.63 | 4 % |
| finding-verifier | verification | 1 | 14 | 28 | 8,654 (2,967) | 47,772 | 470,090 | USD 0.51 | 3 % |

### By model

| Model | Calls | Output | Cache read | Cost | Share |
|---|---|---|---|---|---|
| claude-opus-5-5 | 155 | 148,291 | 17,696,253 | USD 9.88 | 67 % |
| claude-sonnet-5-5 | 209 | 123,408 | 20,514,119 | USD 4.79 | 33 % |

### Agents

| Start (UTC) | Role | Model | Description | Calls | Cost |
|---|---|---|---|---|---|
| 2026-12-18 01:00 | planner | claude-opus-5-5 | Plan vector_query_instruction mode | 33 | USD 3.77 |
| 2026-12-18 01:19 | test-writer | claude-sonnet-5-5 | Write failing tests for query instruction | 82 | USD 2.55 |
| 2026-12-18 01:33 | implementer | claude-sonnet-5-5 | Implement query-instruction mode | 36 | USD 0.65 |
| 2026-12-18 01:42 | code-auditor | claude-opus-5-5 | Audit query-instruction change | 43 | USD 1.72 |
| 2026-12-18 01:42 | owasp-auditor | claude-opus-5-5 | OWASP review query-instruction | 23 | USD 1.07 |
| 2026-12-18 01:46 | finding-verifier | claude-opus-5-5 | Verify audit findings | 14 | USD 0.51 |
| 2026-12-18 01:49 | test-writer | claude-sonnet-5-5 | Tests for confirmed audit findings | 20 | USD 0.46 |
| 2026-12-18 01:51 | implementer | claude-sonnet-5-5 | Fix confirmed audit findings | 40 | USD 0.49 |
| 2026-12-18 02:01 | docs-keeper | claude-sonnet-5-5 | Sync docs for query instruction | 31 | USD 0.63 |

### Extra rounds

Launches of a role after its first, such as a second test-writer after the audit.

| Role | Launches | Extra | Cost of the extra rounds |
|---|---|---|---|
| test-writer | 2 | 1 | USD 0.46 |
| implementer | 2 | 1 | USD 0.49 |

### Check against Claude Code's own estimate

No session of this loop has a cost estimate from Claude Code.

Generated by `.claude/metrics/usage-report.mjs` on 2026-12-18 02:04 UTC from the Claude Code transcripts.
<!-- usage-report:end -->
