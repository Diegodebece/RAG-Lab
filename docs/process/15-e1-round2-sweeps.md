# feature/e1-round2-sweeps

The experiment loop of E1 round 2, retrieval only, with no code change. The code came in PR #13. The harness swept three arms at chunk size 1000 on four sets, one set after another:

- the same-day `vector` control;
- arm A, `vector_query_instruction_document`;
- arm B, `vector_query_instruction_web_search`.

es-single ran first, as a smoke test. The decision rule was fixed in `docs/design.md` section 7 before the sweep. Under it, arm A is **worse**: pooled hit@3 -0.055, Bonferroni interval [-0.086, -0.024]. Arm B shows **no evidence of a gain**: -0.014 [-0.039, 0.010]. The default stays `vector`. The lab notebook has the entry and the leaderboard rows. The analyst proposes closing E1 and moving to layer 6, with topK 5 as the one retrieval arm of E2. The owner approved it on 2026-12-18.

Before the sweeps, the owner merged PR #14 (`feature/e1-decisions`). The orchestrator first merged `main` into that branch and resolved its two conflicts.

## Decisions the AI took without asking

| Who | Decision | Where | How to revert |
|---|---|---|---|
| orchestrator | Fast-forwarded the main checkout to `origin/main` twice, after PRs #13 and #14 merged, so that the dev API ran the new code. The checkout was clean both times | `D:\Claude\RAG Lab` | — |
| orchestrator | Resolved the conflicts of `feature/e1-decisions` with `main` by keeping both sides in the guide: its D12 and round 2 boxes, then PR #13's round 2 part. It regenerated the process summary. The owner asked for the conflicts to be fixed, not for this way of fixing them | `docs/project-guide.md`, `docs/process/README.md` on that branch | Drop the earlier "E1 round 2 measures" box, which the round 2 part repeats |
| orchestrator | Proposed running the dev API on port 3001, with `RAG_LAB_EVAL_API_URL` set in its own shell, because another project's dev server held port 3000. The owner did so | the orchestrator's shell | — |
| orchestrator | Ran the sweeps from its own shell, as in round 1, without launching the experiment-runner. The runner cannot read its own background output | — | Run them through the runner once its hook allows that |
| orchestrator | Wrote the paired derivation script. It imports the harness's own metric functions. It uses mulberry32 with seed 42 for the bootstrap and linear-interpolation percentiles, and stores the script and its plan next to the output. The plan fixed the resamples and the levels, not the generator or the percentile method | `results\retrieval\e1r2-derived\` (private) | Rerun with another method |
| orchestrator | Kept the control-against-round-1 comparison and the A-against-B comparison in the derivation. The plan named both | `derived.json` | — |
| orchestrator | Told the lab-reporter not to copy improved or worsened question ids into the notebook, not even the English ones. Round 1 named one English id | `docs/experiments/` | Add the English ids |
| orchestrator | Wrote the owner decision into the design, the guide and the entry itself, instead of launching the docs-keeper | `docs/design.md`, `docs/project-guide.md`, `docs/experiments/` | — |
| orchestrator | Appended the analyst's reading and proposal to the entry itself, as in round 1 | `docs/experiments/2026-12-18-e1-query-instruction.md` | — |

## Plan against what was done

- **Done as planned:**
  - **Sweeps:** the twelve sweeps (four sets × control, A and B) at size 1000, back to back per set, with es-single first. They ran from 02:29 to 03:01 UTC.
  - **Smoke test:** before the other sets, the orchestrator checked the printed mode, the folder suffix, the reused documents, that no index was built, and the control's hashes against round 1.
  - **Mean embedding tokens** rose under the instruction: es-single 29.4 → 52.4 (A) and 48.4 (B). This is the check the auditor's F5 suggested: the server embeds the instructed text.
  - **Derivation checks, all passed:**
    - every derived marginal equals `summary.json` exactly;
    - the identity holds (improved minus worsened equals n times the mean);
    - no sweep aborted;
    - every document was reused;
    - the index ids at size 1000 are the same as round 1's;
    - the control's configuration hashes equal round 1's;
    - the model digests are unchanged.
  - **The decision rule,** applied item by item, by the lab-reporter and checked by the orchestrator.
- **Not done:** no default changed. The `.env` caps were still raised when this report was written; the owner restores them from the backup.
- **Owner decision (2026-12-18):** the owner approved the analyst proposal. E1 is closed, the next loop is layer 6, and topK 5 is the one retrieval arm of E2. The orchestrator recorded it in `docs/design.md` section 7 and the build order, in a guide decision box, and in a note appended to the entry. It wrote those itself, without the docs-keeper.
- **Found:** the control against round 1 is the first run-to-run figure. hit@3 changed for 3 of 491 questions, with identical configuration hashes, so the system does not give exactly the same answer twice.

## Findings funnel

No code audit: no code changed in this loop. Reviews of the notebook:

- **Privacy (orchestrator):** the entry and the leaderboard were scanned for the private set names, the folder names and paths before the commit. Nothing was found.
- **Errors the lab-reporter caught in its own entry:** 2, recorded in a dated Corrections section, because the hook refuses edits.
- **What the analyst added:**
  - Arm B reshuffles 31 questions against 3 run to run, so section 5.6's "within the run-to-run movement" understates it.
  - A's loss sits in es-multi's paraphrase questions.
  - The minimum score does nothing at size 1000.
  - The pooling caveat stays open.

  These are appended to the entry.

## Test quality

No tests: no code changed. The edited files were scanned for invisible characters. The derivation script is private and untested; its checks against `summary.json` are what tie it to the harness.

## Rework

- **The dev API failed to start once:** the owner ran it from the worktree, which has no `.env`. The orchestrator gave the command for the main checkout.
- **The owner asked the orchestrator to edit `.env`.** The project's deny rule stops that, so the orchestrator gave a command instead.
- **A push to `feature/e1-decisions` was refused by `guard-github.mjs`.** It read `2>&1` in the same command as the push destination. The command was run again without it.

<!-- usage-report:start -->
## Usage and cost

`feature/e1-round2-sweeps` (no pull request merged yet): 125 model calls from 2026-12-18 02:18 to 2026-12-18 17:17 UTC, in 3 sessions (64d29fd0, 823c52a2, 8becfe59).

**API-equivalent cost: USD 11.81**: what these tokens would cost on the Claude API at the prices of 2026-11-03; a subscription plan bills differently.

| Role | Step | Launches | Calls | Input | Output (thinking) | Cache write | Cache read | Cost | Share |
|---|---|---|---|---|---|---|---|---|---|
| orchestrator | orchestration | 0 | 101 | 244 | 58,879 (10,754) | 458,706 | 26,171,916 | USD 10.08 | 85 % |
| analyst | experiment | 1 | 11 | 22 | 18,978 (13,594) | 88,684 | 627,799 | USD 0.95 | 8 % |
| lab-reporter | experiment | 1 | 13 | 26 | 31,281 (8,656) | 142,602 | 1,055,147 | USD 0.77 | 7 % |

### By model

| Model | Calls | Output | Cache read | Cost | Share |
|---|---|---|---|---|---|
| claude-opus-5-5 | 112 | 77,857 | 26,799,715 | USD 11.03 | 93 % |
| claude-sonnet-5-5 | 13 | 31,281 | 1,055,147 | USD 0.77 | 7 % |

### Agents

| Start (UTC) | Role | Model | Description | Calls | Cost |
|---|---|---|---|---|---|
| 2026-12-18 03:01 | lab-reporter | claude-sonnet-5-5 | Notebook entry for E1 round 2 | 13 | USD 0.77 |
| 2026-12-18 03:04 | analyst | claude-opus-5-5 | Analyse E1 round 2 results | 11 | USD 0.95 |

### Extra rounds

None: every role ran once.

### Check against Claude Code's own estimate

Claude Code writes its own running estimate of a session's cost into the transcript; it can be older than the transcript's last call.

- 823c52a2: the session spans several loops, so it is not compared.
- 8becfe59: the session spans several loops, so it is not compared.

Generated by `.claude/metrics/usage-report.mjs` on 2026-12-18 17:17 UTC from the Claude Code transcripts.
<!-- usage-report:end -->
