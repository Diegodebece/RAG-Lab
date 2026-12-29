# feature/questions

Layer 6, "Questions": `POST /v1/documents/:id/ask` answers a question about one of the caller's documents with `qwen3.5:4b`. It reuses layer 5's pipeline (resolver, ready index, admission, daily count, 60 s deadline, model turn, exact retrieval) and adds one chat, the prompt with the three defences of O4, a prompt budget, the answer statuses and citation rule of RAG Web, and answer runs (migration 010).

The owner approved the plan on 2026-12-26 with migration 010: D1 to D12 on the recommended options, except D8, where the owner chose the model warm-up. After the audit, on 2026-12-29, the owner decided two more: a citation turned into a link is not valid and the response says when the answer holds links (O1), and the body of a chat's 400 may be read, within bounds, to recognise a prompt that does not fit (F1). No evaluated value, prompt text or dependency changed. The decisions are in the guide, section 14.

The loop started on 2026-12-19 and waited for the owner three times: for the plan's approval, while the test database was down, and for the two decisions after the audit.

## Decisions the AI took without asking

| Who | Decision | Where | How to revert |
|---|---|---|---|
| orchestrator | The worst case of the budget takes the chunks of highest estimated cost, not the longest as the plan said (a short chunk full of `<` can cost more) | `utils/promptBudget.util.ts` | Sort by length |
| orchestrator | A baseline answer with nothing visible is a malformed answer: 500, counted, no run | `services/runs.service.ts` | Return the fallback sentence |
| orchestrator | `answerHiddenCharacters` is returned and not stored, since the approved migration has no column for it, and neither is `answerHasLinks`; `filteredCharacters` joins the response | `types/answers.type.ts` | Remove the fields, or add columns |
| orchestrator | The filter also covers private use, characters that draw blank and noncharacters, and turns lone separators into a space | `utils/promptText.util.ts` | Narrow the pattern |
| orchestrator | The warm-up takes one turn per load, embedding model first | `services/modelWarmup.service.ts` | One turn for both |
| orchestrator | Kept the budget's measuring before admission (F3/O5) and deferred F7, O6, O8 and the filename's place in the prompt (O7) | the guide, section 9 | Reopen a finding |
| orchestrator | Definitions inside block quotes and lists also count as links, beyond the rule shown to the owner; two rarer forms are documented as known gaps | `utils/citations.util.ts` | Narrow the pattern |
| orchestrator | Quoted four older descriptions of the contract that were not valid YAML (from layers 2 and 3 and the instructed retrieval modes) | `docs/api/openapi.yaml` | - |
| orchestrator | Rewrote the trailers of the loop's local commits before any push, because the agents' shell refuses angle brackets; the content is identical | git history | - |
| orchestrator | Added the prices of `claude-opus-5-6` and `claude-sonnet-5-6` to the metrics table, from the official pricing page, with a test that failed without them. The agents ran on those models from 2026-12-26 and the cost came out incomplete | `.claude/metrics/prices.json` | Remove the two models |
| test-writer | `stopModelWarmupService`, and `answer_characters` and `filtered_characters` NOT NULL on runs that used the chat | tests, migration 010 | Relax the check |
| implementer | Lone surrogates are filtered; the wording of the two 400 messages; a `no_match` keeps the search's deadline check; the filename is read in `documents.service.ts` | `src/v1/` | Change in place |

## Plan against what was done

- **Done as planned:** the endpoint, the three O4 defences with tests, the ported prompts (30 lines compared with RAG Web's: identical), `fixed` in the answer snapshot with version 1, migration 010 with 13 columns, the budget with margin 1, the statuses and structured contract, the shared limits, the warm-up, and I1 (a malformed body is not echoed).
- **Changed:** the budget's worst case (above); the citation rule, no longer RAG Web's exact copy (O1); the warm-up in two turns (F5).
- **Added after the audit:** `ModelContextOverflowError`, compressed bodies on `/ask` and `/search`, `answerHasLinks`, `filteredCharacters`, the wider filter.
- **Measured before the tests were written,** on the owner's Ollama 0.40.26: `truncate: false` is honoured, 17 template tokens, a raw `<|im_end|>` is read as a special token, and the first load after a boot takes 66 s.
- **Not done here:** `npm run migrate` on the development database (the owner's, after the merge); the note that closes E1, which is on `feature/e1-round2-sweeps`; the `server.ts` template of the structure skill, already behind the code.

## Findings funnel

| Step | Count | Detail |
|---|---|---|
| code-auditor | 8 | F1 and F2 medium, F3 to F7 low, F8 info |
| owasp-auditor | 11 | O1 medium, O2 and O4 to O9 low, O3 a suspicion, O10 and O11 info. Two repeat the other audit (O4 is F1, O5 is F3), so 17 distinct |
| tested live by the orchestrator | 2 | O3 (`[img-0]`) refuted; F4 (missing durations) not reproduced in 25 calls. Neither went to the verifier |
| finding-verifier | 11 | 7 confirmed (F1, F2, F3, F5, F8, O2, O7), 4 partly (F6, F7, O1, O6), 0 refuted |
| asked the owner | 2 | F1 and O1 |
| fixed | 8 | F1, F2, F5, F6, F8 (tests), O1, O2, and O7 in part (message and count; the prompt's shape stays) |
| deferred | 4 | F3, F7, O6, O8 (O8 changes what is embedded, so it goes through an experiment; it was not verified) |
| already deferred or documented | 3 | O9 (CORS), O10 (digests), O11 (hidden characters in fragments, in the contract notes) |

No critical or high finding.

## Test quality

- **Before the code:** the new tests were run and seen to fail for their stated reason (missing module, missing route, the old CHECK). Six util files failed as a whole on the missing module, so their single assertions first ran against the implementation; all passed at once.
- **The fix round:** the tests for each fix failed before it, except the guards and F8, which only strengthen tests.
- **Final state:** 2081 of 2081 pass in one full run at the last code commit; only docs came after. The live chat tests pass 8 of 8 on the final code. Typecheck and build are clean, and the changed files were scanned for invisible characters.
- **Weak spots:**
  - no test shows that the model ignores a visible instruction in a document (an adversarial set is deferred to layer 7/E2);
  - the budget's margin rests on two short texts;
  - `/ask` was tested end to end with the fake Ollama only; the live tests call the wrapper, not the route;
  - the contract's YAML was checked by a script, not by a parser.

## Rework

- **The planner could not read the worktree,** because the session was in the main checkout. It read the same commit there. The orchestrator entered the worktree before the next agent.
- **The second half of the tests waited for the database.** The half that needs none was implemented meanwhile.
- **Four older schema tests** went stale with migration 010 and were updated in the fix round.
- **One fix round** after the audits, with one extra test commit for link definitions in quotes and lists. The usage tables below show no extra round because the test-writer and the implementer were resumed, not launched again: their rows include it.
- **A live test failed once** on a timeout while the embedding model loaded for the first time; it passed when repeated and in the final run.
- **A wrong pull request number:** the orchestrator told the owner that `feature/e1-round2-sweeps` was pull request 15. That number is `feature/ollama-body-cap`, already merged.

<!-- usage-report:start -->
## Usage and cost

`feature/questions` (no pull request merged yet): 317 model calls from 2026-12-19 05:05 to 2026-12-29 21:01 UTC, in 1 session (757f1541).

**API-equivalent cost: USD 39.77**: what these tokens would cost on the Claude API at the prices of 2026-12-29; a subscription plan bills differently.

| Role | Step | Launches | Calls | Input | Output (thinking) | Cache write | Cache read | Cost | Share |
|---|---|---|---|---|---|---|---|---|---|
| orchestrator | orchestration | 0 | 69 | 146 | 76,086 (15,443) | 656,235 | 16,221,361 | USD 9.59 | 24 % |
| planner | plan | 1 | 69 | 138 | 177,262 (146,445) | 517,951 | 9,785,717 | USD 8.09 | 20 % |
| test-writer | tests | 1 | 74 | 152 | 274,644 (107,715) | 1,106,585 | 16,018,217 | USD 7.12 | 18 % |
| implementer | code | 1 | 74 | 150 | 179,136 (99,173) | 1,497,404 | 14,526,191 | USD 6.99 | 18 % |
| finding-verifier | verification | 1 | 6 | 12 | 35,293 (22,186) | 262,814 | 515,634 | USD 2.12 | 5 % |
| code-auditor | audit | 1 | 6 | 12 | 31,984 (20,346) | 276,574 | 490,747 | USD 2.12 | 5 % |
| owasp-auditor | audit | 1 | 6 | 12 | 32,134 (16,374) | 232,162 | 532,328 | USD 1.91 | 5 % |
| docs-keeper | docs | 1 | 13 | 26 | 55,978 (6,567) | 437,682 | 1,815,072 | USD 1.84 | 5 % |

### By model

| Model | Calls | Output | Cache read | Cost | Share |
|---|---|---|---|---|---|
| claude-sonnet-5-6 | 161 | 509,758 | 32,359,480 | USD 15.94 | 40 % |
| claude-opus-5-6 | 78 | 166,768 | 16,492,461 | USD 15.32 | 39 % |
| claude-opus-5-5 | 69 | 177,262 | 9,785,717 | USD 8.09 | 20 % |
| claude-sonnet-5-5 | 9 | 8,729 | 1,267,609 | USD 0.43 | 1 % |

### Agents

| Start (UTC) | Role | Model | Description | Calls | Cost |
|---|---|---|---|---|---|
| 2026-12-19 05:05 | planner | claude-opus-5-5 | Plan layer 6 Questions | 69 | USD 8.09 |
| 2026-12-26 03:46 | test-writer | claude-sonnet-5-6 | Tests pass 1: utils, chat, double | 74 | USD 7.12 |
| 2026-12-26 04:10 | implementer | claude-sonnet-5-6 | Implement pass 1: no database | 74 | USD 6.99 |
| 2026-12-29 19:46 | code-auditor | claude-opus-5-6 | Code audit of layer 6 | 6 | USD 2.12 |
| 2026-12-29 19:46 | owasp-auditor | claude-opus-5-6 | OWASP audit of layer 6 | 6 | USD 1.91 |
| 2026-12-29 19:52 | finding-verifier | claude-opus-5-6 | Verify layer 6 audit findings | 6 | USD 2.12 |
| 2026-12-29 20:50 | docs-keeper | claude-sonnet-5-6 | Sync docs with layer 6 | 13 | USD 1.84 |

### Extra rounds

None: every role ran once.

### Check against Claude Code's own estimate

No session of this loop has a cost estimate from Claude Code.

Generated by `.claude/metrics/usage-report.mjs` on 2026-12-29 21:01 UTC from the Claude Code transcripts.
<!-- usage-report:end -->
