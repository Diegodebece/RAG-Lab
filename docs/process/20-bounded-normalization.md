# feature/bounded-normalization

A security fix run as a feature loop. A long run of combining marks can make Unicode normalization very slow, the API runs it in its only process, and nothing bounded that run in a text sent by a client. Now a document with more than 30 combining marks in a row is refused with a 400, and an email, a filename or a profile name far over its limit is refused before it is normalized. The two audits of `feature/sanitize-whitespace` found the problem and left it as its own loop.

The owner approved the plan on 2026-12-29 with its five decisions on the recommended options: refuse the text with a 400, a limit of 30, a cap on the raw length of the short fields, the order of the cleaning steps fixed in the same change, and the contract at 0.7.1.

There is no migration, dependency, evaluated value, download or Docker change.

## Decisions the AI took without asking

| Who | Decision | Where | How to revert |
|---|---|---|---|
| orchestrator | The run counts every character that joins the one before it, not only the combining marks the owner was told about: also the conjoining Hangul vowels and finals and two Kirat Rai vowel signs. Without them the limit could be avoided. The message still says "combining marks" | `sanitizeText.util.ts` | Narrow the class; the test against the Unicode data fails |
| orchestrator | The run is checked again after normalizing. The approved plan accepted that a rare text could pass once and be refused on a second cleaning; now the server and the harness agree | `sanitizeText.util.ts` | Remove the second check |
| orchestrator | Fixed only what belongs to this change (O1, F1 and the comment of F6). The other findings are older and are open items | the guide, section 9 | Reopen a finding |
| orchestrator | Completed the attribution trailers of the agents' commits by rewriting the local branch before any push. The hook refuses `<` and `>` in the agents' commands | git history | - |
| test-writer | A shared file for the slow inputs and the time bound, and a few edge cases beyond the plan (spacing and enclosing marks, marks outside the basic plane, the edge of the raw cap) | `test/hostileMarks.ts`, the tests | Merge or remove them |
| implementer | `.min(1)` and `.lowercase()` come after the shared rule in the schemas; no result changes | the validators | Reorder |
| docs-keeper | Corrected what the guide says a 202 means when an old document is uploaded again: the text can also differ because of the new order of the steps | `project-guide.md`, section 11 | Restore the sentence |

## Plan against what was done

- **Done as planned:** the shared rule of the short fields through Joi's `prepare`, the limit, the message, the new order of the steps, the harness's clear stop, the contract and the docs. The rate limiter and the passwords were already bounded and did not change.
- **Changed:** which characters count in a run, and the second check (see above).
- **Correction of what the owner was told with the plan:** the orchestrator said that 14 other kinds of input had been measured and none showed the problem. That was true of those 14 and not enough: the audit found one more kind, and measuring it showed another. Both are closed.
- **Not done here:** the older findings listed in the guide.

## Findings funnel

| Step | Count | Detail |
|---|---|---|
| code-auditor | 6 | F1 and F2 low, F3 to F6 info |
| owasp-auditor | 5 | O1 high, O2 to O4 low, O5 info. None repeats the other audit, so 11 distinct |
| measured by the orchestrator | 3 | O1, F1 and F2 reproduced. The fix proposed for O1 was tried too and was not enough |
| finding-verifier | 0 refuted | 8 confirmed, 3 partly (F3, F6, O3) |
| fixed | 3 | O1; F1; F6 in part (a comment that gave the wrong reason for the cost of the search) |
| open, older than this change | 8 | F2 to F5 and O2 to O5; O3 was already listed as F3 of layer 6 |

The verifier also expected, from memory, that the Hangul characters were harmless. Measuring them first is what closed the second gap.

## Test quality

- **Before the code:** 24 of the 43 new tests failed for their stated reason, and so did one older test that was extended; the other 19 are guards for what must stay accepted.
- **The fix round:** 7 of 11 new tests failed before it; 4 are guards. One more timed test came after the break-checks.
- **Break-checks by the orchestrator,** in copies outside the repository: 26 wrong versions of the fix. The first pass caught 25; the one that escaped gave the right answer but did the slow work first, and the last test catches it.
- **A guard for the future:** a test collects, from the Unicode data of the runtime, every character that can join the one before it, and fails if one is not counted. A Node upgrade that brings a new one is noticed.
- **A random search:** 6,465 random patterns through the final function found no accepted text that was slow, and none that a second cleaning changed or refused.
- **Evaluation documents:** the cleaned text of the 11 documents and its hash are identical in `main` and in this branch, so past results stand.
- **Final state:** the suite passed 2150 of 2150 at `3db6497` (the last code commit; only docs came after), in one run with nothing else on the test database. After the docs, the repository scans (27 of 27), the typecheck and the build passed again.
- **Weak spots:** the timed tests use a bound of about half the time, or less, that a wrong version takes on this machine, so a much faster machine could let one pass; most wrong versions also fail a test without a clock. The contract's YAML was read, not parsed: there is no parser in the project.

## Rework

- **A second round of tests and code** after the audits, for O1 and F1, and a third, of one test, after the break-checks.
- **The loop stopped at its start** because `feature/sanitize-whitespace` was not merged yet, and went on when the owner merged it. Nothing was lost.
- **What the usage tables below do not show:** the three rounds of the test-writer and the two of the implementer count as one launch each, because they were resumed and not started again. The calls made before `begin`, while waiting for the merge, are not in them. Some calls of other sessions in the overlap with `feature/e1-round2-sweeps` stay ambiguous; the tables count this loop's own session and agents only.

<!-- usage-report:start -->
## Usage and cost

`feature/bounded-normalization` (no pull request merged yet): 124 model calls from 2026-12-30 02:18 to 2026-12-30 03:04 UTC, in 1 session (9ba24ff2).

**API-equivalent cost: USD 16.26**: what these tokens would cost on the Claude API at the prices of 2026-12-29; a subscription plan bills differently.

| Role | Step | Launches | Calls | Input | Output (thinking) | Cache write | Cache read | Cost | Share |
|---|---|---|---|---|---|---|---|---|---|
| orchestrator | orchestration | 0 | 35 | 72 | 43,472 (8,369) | 121,637 | 8,399,868 | USD 3.52 | 22 % |
| planner | plan | 1 | 8 | 16 | 50,610 (35,428) | 347,435 | 1,165,855 | USD 2.98 | 18 % |
| owasp-auditor | audit | 1 | 9 | 18 | 36,656 (18,060) | 320,558 | 1,199,197 | USD 2.58 | 16 % |
| test-writer | tests | 1 | 31 | 66 | 59,141 (30,556) | 444,135 | 4,979,740 | USD 2.20 | 14 % |
| finding-verifier | verification | 1 | 6 | 12 | 21,882 (10,103) | 199,788 | 548,537 | USD 1.55 | 10 % |
| code-auditor | audit | 1 | 5 | 10 | 22,935 (13,702) | 194,478 | 352,342 | USD 1.50 | 9 % |
| implementer | code | 1 | 21 | 44 | 29,448 (14,463) | 327,658 | 2,462,282 | USD 1.36 | 8 % |
| docs-keeper | docs | 1 | 9 | 18 | 20,381 (3,694) | 124,086 | 569,765 | USD 0.57 | 4 % |

### By model

| Model | Calls | Output | Cache read | Cost | Share |
|---|---|---|---|---|---|
| claude-opus-5-6 | 63 | 175,555 | 11,665,799 | USD 12.13 | 75 % |
| claude-sonnet-5-6 | 61 | 108,970 | 8,011,787 | USD 4.13 | 25 % |

### Agents

| Start (UTC) | Role | Model | Description | Calls | Cost |
|---|---|---|---|---|---|
| 2026-12-30 02:18 | planner | claude-opus-5-6 | Plan bounded Unicode normalization | 8 | USD 2.98 |
| 2026-12-30 02:31 | test-writer | claude-sonnet-5-6 | Write failing bounded-normalization tests | 31 | USD 2.20 |
| 2026-12-30 02:37 | implementer | claude-sonnet-5-6 | Implement bounded normalization | 21 | USD 1.36 |
| 2026-12-30 02:41 | code-auditor | claude-opus-5-6 | Audit text normalization change | 5 | USD 1.50 |
| 2026-12-30 02:41 | owasp-auditor | claude-opus-5-6 | OWASP review of normalization change | 9 | USD 2.58 |
| 2026-12-30 02:48 | finding-verifier | claude-opus-5-6 | Verify normalization audit findings | 6 | USD 1.55 |
| 2026-12-30 02:55 | docs-keeper | claude-sonnet-5-6 | Document bounded normalization | 9 | USD 0.57 |

### Extra rounds

None: every role ran once.

### Check against Claude Code's own estimate

Claude Code writes its own running estimate of a session's cost into the transcript; it can be older than the transcript's last call.

- 9ba24ff2: the session spans several loops, so it is not compared.

Generated by `.claude/metrics/usage-report.mjs` on 2026-12-30 03:05 UTC from the Claude Code transcripts.
<!-- usage-report:end -->
