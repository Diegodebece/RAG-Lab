# feature/sanitize-whitespace

A fix to the text cleaning of layer 4, run as a feature loop. At upload, `sanitizeText` deleted vertical tab (U+000B), form feed (U+000C) and next line (U+0085). When one of them was all that separated two words, common in text taken from PDFs, the words were joined in the stored text, its hash and its chunks. Now a run of them becomes one line feed when no whitespace touches it on either side; next to whitespace it is removed, as before. The audit of layer 6 found the problem and left it as an open item.

The owner approved the plan on 2026-12-29 with its two decisions on the recommended options: a line feed only when nothing else separates the words, and stored documents left alone and documented. The answers came through the session that started this one, which asked the owner and quoted the choices.

There is no migration, dependency, evaluated value, download or Docker change. The API's shapes and statuses are the same.

## Decisions the AI took without asking

| Who | Decision | Where | How to revert |
|---|---|---|---|
| orchestrator | Measured the private evaluation files before planning, with a read-only script that prints numbers only: none of the 11 documents, 4 raw texts and 5 sets holds any of the three characters | this report, the guide | — |
| orchestrator | The characters that are simply deleted go first and count as absent, so a null byte between a line feed and a form feed no longer leaves a blank line. The plan listed that as an accepted exception; the approved rule is now exact | `sanitizeText.util.ts` | Move the deletion of the controls after the replacement |
| orchestrator | Kept the contract at 0.7.0. The plan suggested 0.7.1 for a changed description, and the owner was not asked about it | `docs/api/openapi.yaml` | Raise the version |
| orchestrator | Fixed only F2, the one finding of the change that needed work. F1, F4, F5 and F6 are older than the change and are follow-ups | the guide's open items | Reopen a finding |
| orchestrator | Completed the attribution trailer of the four agent commits by rewriting the local branch before any push. The hook refuses `<` and `>` in the agents' commands | git history | — |
| test-writer | One test per case instead of one loop for the joined words, so that a first failure does not hide the others; a test for mixed runs with whitespace on one side | `sanitizeText.test.ts` | Merge or remove them |
| test-writer | The cost test: 40,000 characters, at most 1,000 ms | `sanitizeText.test.ts` | Change the numbers |
| docs-keeper | Also corrected "a few characters longer" in the guide's text about the length limit, the same understatement as F5 | `project-guide.md` | Restore the sentence |

## Plan against what was done

- **Done as planned:** the line feed between words; removal next to whitespace; the byte order mark deleted before the check; U+001C to U+001F still deleted; no test through the upload or the harness, which call the same function; the docs.
- **Changed:** the order of the deletions and the contract version (see above).
- **Added after the audit:** the tests of F2.
- **Not done here:** the owner's development database was not measured. The stored text cannot show which documents were damaged, so a measurement would find nothing.

## Findings funnel

| Step | Count | Detail |
|---|---|---|
| code-auditor | 6 | F1 high and F4 low, F5 and F6 info (all older than the change); F2 low and F3 info (introduced) |
| owasp-auditor | 2 | O1 high (the same as F1), O2 info (the same as F3); it also noted the missing cost test, part of F2 |
| finding-verifier | 0 refuted | 6 distinct findings, all confirmed |
| fixed, tests only | 1 | F2: whitespace neighbours beyond the common ones, every deleted control, and the cost of a long run |
| documented | 1 | F3/O2: a file whose words were joined gets a new hash, so uploading it again makes a second document |
| follow-up | 4 | F1/O1: the cost of Unicode normalization is not bounded for hostile input (confirmed by measurement, proposed as its own loop); F4: normalization and line endings run before the deletions; F5: a comment; F6: an evidence quote with U+0085 |

## Test quality

- **Before the code:** 9 of 19 tests failed for the stated reason: eight gave `onetwo` instead of two words, and the second-pass test found an accent that joined its letter only on the second pass. The rest are guards for what must not change.
- **Break-checks by the orchestrator,** in a copy outside the repository: 15 wrong versions of the function, and every one fails at least one test. Among them: no replacement (9 failures), a space instead, always a line feed, looking at one side only, `\s` without U+0085, a short whitespace list, a hole in the deleted controls, and a version that retries inside a run (caught by the cost test only).
- **The gap the audit found:** the first tests passed with a short whitespace list, with holes in the deleted controls and with a slow version. The tests of F2 close the three.
- **Cost, measured on the real function:** at most about 0.6 s on 5,000,000 characters of the worst mixes tried.
- **Evaluation documents:** the cleaned text of the 11 documents is identical in `main` and in this branch, so their hashes and past results stand.
- **Final state:** the suite passed 2095 of 2095 at `527de7e` (the last code commit; only this report came after), in one run with nothing else on the test database. Typecheck and build are clean, and the changed files were scanned for literal control characters and invisible ones.

## Rework

- **A second round of tests before the code,** for the deleted characters next to a run, which the brief had left open.
- **A third round after the audit,** for F2.
- **A full suite run thrown away.** The orchestrator started it during the audit and then let the test-writer change the test file while it ran. The run picked up a temporary timing probe and kept going for minutes. It was stopped, nothing was left running, and the suite ran again from the start, alone.
- **The planner's report was not where the orchestrator first looked for it,** so saving the plan took three tries.
- **What the usage tables below do not show:** the three rounds of the test-writer count as one launch, because it was resumed and not started again. Some calls of other sessions in the overlap with `feature/e1-round2-sweeps` stay ambiguous; the tables count this loop's own session and agents only.

<!-- usage-report:start -->
## Usage and cost

`feature/sanitize-whitespace` (no pull request merged yet): 97 model calls from 2026-12-29 21:13 to 2026-12-29 21:44 UTC, in 1 session (c136c109).

**API-equivalent cost: USD 8.20**: what these tokens would cost on the Claude API at the prices of 2026-12-29; a subscription plan bills differently.

| Role | Step | Launches | Calls | Input | Output (thinking) | Cache write | Cache read | Cost | Share |
|---|---|---|---|---|---|---|---|---|---|
| orchestrator | orchestration | 0 | 38 | 84 | 35,976 (5,777) | 108,881 | 6,349,893 | USD 2.86 | 35 % |
| planner | plan | 1 | 7 | 14 | 27,260 (18,117) | 177,178 | 600,473 | USD 1.55 | 19 % |
| test-writer | tests | 1 | 19 | 42 | 27,255 (13,534) | 207,835 | 1,324,429 | USD 0.92 | 11 % |
| finding-verifier | verification | 1 | 5 | 10 | 16,941 (8,561) | 106,951 | 196,043 | USD 0.91 | 11 % |
| code-auditor | audit | 1 | 4 | 8 | 14,755 (8,790) | 96,836 | 117,854 | USD 0.80 | 10 % |
| owasp-auditor | audit | 1 | 4 | 8 | 12,479 (6,223) | 81,411 | 103,797 | USD 0.68 | 8 % |
| implementer | code | 1 | 12 | 24 | 9,445 (3,988) | 45,999 | 428,549 | USD 0.25 | 3 % |
| docs-keeper | docs | 1 | 8 | 16 | 8,918 (1,784) | 42,971 | 198,137 | USD 0.22 | 3 % |

### By model

| Model | Calls | Output | Cache read | Cost | Share |
|---|---|---|---|---|---|
| claude-opus-5-6 | 58 | 107,411 | 7,368,060 | USD 6.81 | 83 % |
| claude-sonnet-5-6 | 39 | 45,618 | 1,951,115 | USD 1.39 | 17 % |

### Agents

| Start (UTC) | Role | Model | Description | Calls | Cost |
|---|---|---|---|---|---|
| 2026-12-29 21:14 | planner | claude-opus-5-6 | Plan sanitizeText whitespace fix | 7 | USD 1.55 |
| 2026-12-29 21:21 | test-writer | claude-sonnet-5-6 | Write failing sanitizeText tests | 19 | USD 0.92 |
| 2026-12-29 21:23 | implementer | claude-sonnet-5-6 | Implement sanitizeText whitespace fix | 12 | USD 0.25 |
| 2026-12-29 21:25 | owasp-auditor | claude-opus-5-6 | OWASP review of sanitizeText change | 4 | USD 0.68 |
| 2026-12-29 21:25 | code-auditor | claude-opus-5-6 | Audit sanitizeText change | 4 | USD 0.80 |
| 2026-12-29 21:28 | finding-verifier | claude-opus-5-6 | Verify sanitizeText audit findings | 5 | USD 0.91 |
| 2026-12-29 21:31 | docs-keeper | claude-sonnet-5-6 | Document the sanitizeText fix | 8 | USD 0.22 |

### Extra rounds

None: every role ran once.

### Check against Claude Code's own estimate

No session of this loop has a cost estimate from Claude Code.

Generated by `.claude/metrics/usage-report.mjs` on 2026-12-29 21:44 UTC from the Claude Code transcripts.
<!-- usage-report:end -->
