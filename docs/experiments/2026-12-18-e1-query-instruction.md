# E1 round 2: the query instruction with vector search at size 1000 (retrieval only)

- **Date:** 2026-12-18 (sweeps run between 02:29 and 03:01 UTC)
- **Code:** commit `e587a6e` (main). The harness code is from PR #13 (the query instruction). No code was changed for this experiment. Branch `feature/e1-round2-sweeps`.
- **Run ids (one sweep per set and arm, `repeat` 1, `--sizes=1000`).** The Spanish sets are named only by alias and start time.

| Set | Control (`vector`) | Arm A (`vector_query_instruction_document`) | Arm B (`vector_query_instruction_web_search`) | Round 1 (size 1000 of the six-size sweep) |
|---|---|---|---|---|
| evaluation-100 | `20261218T023147Z-evaluation-100` | `20261218T023327Z-evaluation-100-vector_query_instruction_document` | `20261218T023446Z-evaluation-100-vector_query_instruction_web_search` | `20261212T053047Z-evaluation-100` |
| evaluation-hp1-200 | `20261218T023640Z-evaluation-hp1-200` | `20261218T023945Z-evaluation-hp1-200-vector_query_instruction_document` | `20261218T024342Z-evaluation-hp1-200-vector_query_instruction_web_search` | `20261212T054314Z-evaluation-hp1-200` |
| es-multi | `20261218T024652Z` (control) | `20261218T025108Z` (arm A) | `20261218T025606Z` (arm B) | `20261212T060532Z` |
| es-single | `20261218T022919Z` (control; ran first, as a smoke test) | `20261218T022944Z` (arm A) | `20261218T023040Z` (arm B) | `20261212T063805Z` |

- **Command per set and arm:** `npm run eval:retrieval -- --set=<file name> --sizes=1000 --retrieval-mode=<mode>`, with the three modes run back to back in the order control, A, B. The documents and the size-1000 indexes of round 1 were reused: no upload and no build.
- **Derived file (private, outside the repository):** `results\retrieval\e1r2-derived\derived.json`, with `derive-e1r2.mjs` and `plan.json` next to it. The orchestrator computed it from `runs.jsonl`; the harness did not. Every number marked "derived" below comes from it. The harness's metric functions (`src/eval/metrics.ts`) were used.

Numbers are fractions of the answerable cases whose evidence was found in the document, rounded to three decimals from `summary.json` or `derived.json` (the files hold more digits). Latencies are milliseconds.

## 1. Question

Does embedding the question as an instruction plus the question (the format the Qwen3-Embedding model card describes for queries) retrieve the annotated evidence passage better than embedding the raw question, with the documents left as they are and no re-indexing? Two wordings of the instruction are measured as two arms against a same-day `vector` control.

Hypothesis (from the proposal in the round 1 entry): the instruction gains hit@3 at size 1000. The model card reports a gain of 1 to 5% for this format; whether it carries over to Ollama is not known (see Caveats).

This round measures retrieval only. It does not say how good the answers are.

## 2. Configuration

Two searches per question, as in round 1 and design.md section 7:

- **Wide run:** `topK` 30, `minScore` 0. hit@k, full@k and context@k,w are derived from it.
- **Reference run:** the default configuration. It gives "context recall at the default" and "searches that found nothing".

The question is embedded as `Instruct: <task>`, a newline, and `Query:<question>`. The task texts are fixed in design.md section 7 (decision of 2026-12-17) and the guide:

- arm A, "document": "Given a question about a document, retrieve the passages of the document that answer the question".
- arm B, "web_search": "Given a web search query, retrieve relevant passages that answer the query" (the model card's example).

The only difference between arms is `retrievalMode`. The baseline is the same-day `vector` control.

| Setting | Control | Arm A | Arm B |
|---|---|---|---|
| retrievalMode | vector | **vector_query_instruction_document** | **vector_query_instruction_web_search** |
| chunkSize | 1000 | same | same |
| chunking mode | RAG Web `chunkText` (whole words, whitespace collapsed, no overlap) | same | same |
| embeddingModel | qwen3-embedding:0.6b | same | same |
| topK | 3 (reference), 30 (wide) | same | same |
| minScore | 0.3 (reference), 0 (wide) | same | same |
| neighborWindow | 1 (reference); window 1 and 2 derived from the wide run | same | same |
| reranking | none | same | same |
| router policy and thresholds | not applicable (no answer model) | same | same |
| models per tier, temperature, max tokens, thinking level, answer language | not applicable (retrieval only) | same | same |

Chunks per set at size 1000: evaluation-100 621, evaluation-hp1-200 438, es-multi 1,330, es-single 343 (the same as round 1).

Consumption caps raised in the development server's `.env` (caps on how much, not evaluated values): MAX_QUESTIONS_PER_DAY 10000, QUESTIONS_PER_MINUTE 1000, MAX_DOCUMENTS_PER_USER 20, MAX_ACTIVE_INDEX_BUILDS_PER_USER 10. The manifests record the caps. The development API ran on port 3001 (another project's server held port 3000), with `RAG_LAB_EVAL_API_URL` set to `http://127.0.0.1:3001`.

Checks made by the orchestrator on the derived file (all passed; `checks.passed` true, no problems):

- each arm's and the control's marginals per set equal `summary.json` exactly, for hit@1, hit@3, hit@10, full@3, ctx@3,w1 and context recall;
- improved minus worsened equals n times the mean difference;
- no sweep was aborted, and every document was reused;
- the index ids at size 1000 are the same across the three sweeps and round 1;
- the control's configuration hashes at size 1000 equal round 1's;
- the model digests did not change within any sweep and are the same across the sweeps (the digest values were not given to this entry).

## 3. Data

| Set | Cases | Answerable | Unanswerable | Language | Documents | Question types |
|---|---|---|---|---|---|---|
| evaluation-100 | 100 | 80 | 20 | English | 2 | none |
| evaluation-hp1-200 | 200 | 160 | 40 | English | 1 | none |
| es-multi | 266 | 216 | 50 | Spanish | 6 | direct 101, paraphrase 82, two-passage 22, cross-reference 11, unanswerable 50 |
| es-single | 45 | 36 | 9 | Spanish | 1 | direct 16, paraphrase 17, two-passage 3, unanswerable 9 |

- evaluation-100: the evidence of one answerable case (id `sherlock-irene-left-photo`) is not in its document, so recall rests on 79 cases, as in round 1. The paired comparison covers 79 + 160 + 216 + 36 = 491 answerable cases.
- **Judge:** none. There is no answer model and no judge. Evidence is matched exactly in the chunk text (design.md section 7). Judge agreement: not applicable. Accuracy, abstentions right and wrong, answer tokens and escalation: **not measured (retrieval only)**.
- The metric definitions are those of round 1 (hit@k, full@k, context@k,w).

## 4. Results

No search or index build failed in any of the 12 sweeps (`failed` empty, `aborted` null).

### 4.1 Recall by set and arm (size 1000)

hit@k and full@k are the wide run's. "ctx@3,w1" is context@3 with window 1 from the wide run (minScore 0). "ctx recall (default)" is the reference run's context recall (topK 3, minScore 0.3, window 1). "noMatch" is the reference searches that returned no chunk above 0.3, answerable / unanswerable (derived). "Round 1" rows are the size-1000 row of the round 1 entry, shown for reference only.

**evaluation-100** (79 cases with evidence)

| Arm | hit@1 | hit@3 | hit@10 | full@3 | ctx@3,w1 | ctx recall (default) | not in top 30 | mean rank | median rank | noMatch |
|---|---|---|---|---|---|---|---|---|---|---|
| Control (vector) | 0.430 | 0.696 | 0.873 | 0.620 | 0.722 | 0.722 | 5 | 3.338 | 2 | 0 / 0 |
| A (document) | 0.392 | 0.671 | 0.823 | 0.582 | 0.722 | 0.722 | 6 | 3.973 | 2 | 0 / 0 |
| B (web_search) | 0.456 | 0.671 | 0.848 | 0.595 | 0.722 | 0.722 | 5 | 3.770 | 2 | 0 / 0 |
| Round 1, size 1000 | 0.418 | 0.684 | 0.873 | 0.608 | 0.722 | 0.722 | 5 | 3.432 | 2 | not recorded |

**evaluation-hp1-200** (160 cases)

| Arm | hit@1 | hit@3 | hit@10 | full@3 | ctx@3,w1 | ctx recall (default) | not in top 30 | mean rank | median rank | noMatch |
|---|---|---|---|---|---|---|---|---|---|---|
| Control (vector) | 0.588 | 0.769 | 0.906 | 0.656 | 0.819 | 0.819 | 6 | 2.948 | 1 | 0 / 0 |
| A (document) | 0.525 | 0.731 | 0.875 | 0.625 | 0.781 | 0.781 | 9 | 3.199 | 1 | 0 / 0 |
| B (web_search) | 0.588 | 0.763 | 0.906 | 0.656 | 0.813 | 0.813 | 7 | 2.908 | 1 | 0 / 0 |
| Round 1, size 1000 | 0.594 | 0.775 | 0.906 | 0.669 | 0.825 | 0.825 | 6 | 2.942 | 1 | not recorded |

**es-multi** (216 cases)

| Arm | hit@1 | hit@3 | hit@10 | full@3 | ctx@3,w1 | ctx recall (default) | not in top 30 | mean rank | median rank | noMatch |
|---|---|---|---|---|---|---|---|---|---|---|
| Control (vector) | 0.639 | 0.824 | 0.931 | 0.718 | 0.829 | 0.824 | 6 | 2.510 | 1 | 1 / 0 |
| A (document) | 0.537 | 0.741 | 0.917 | 0.611 | 0.778 | 0.778 | 4 | 3.307 | 1 | 0 / 0 |
| B (web_search) | 0.588 | 0.810 | 0.926 | 0.690 | 0.819 | 0.819 | 4 | 2.882 | 1 | 0 / 0 |
| Round 1, size 1000 | 0.653 | 0.824 | 0.931 | 0.722 | 0.819 | 0.815 | 5 | 2.664 | 1 | not recorded |

**es-single** (36 cases)

| Arm | hit@1 | hit@3 | hit@10 | full@3 | ctx@3,w1 | ctx recall (default) | not in top 30 | mean rank | median rank | noMatch |
|---|---|---|---|---|---|---|---|---|---|---|
| Control (vector) | 0.528 | 0.833 | 0.917 | 0.611 | 0.833 | 0.833 | 2 | 2.294 | 1 | 0 / 0 |
| A (document) | 0.528 | 0.806 | 0.917 | 0.583 | 0.778 | 0.778 | 1 | 3.286 | 1 | 0 / 0 |
| B (web_search) | 0.472 | 0.806 | 0.917 | 0.583 | 0.806 | 0.806 | 1 | 3.200 | 2 | 0 / 0 |
| Round 1, size 1000 | 0.556 | 0.806 | 0.917 | 0.583 | 0.806 | 0.806 | 2 | 2.235 | 1 | not recorded |

Notes on the tables:

- "Not in top 30" counts cases whose evidence the wide run did not return within 30 chunks: retrieval failures that no later step can recover. Every miss in this round is a retrieval miss, since there are no answers to label as answer failures.
- Mean rank is the harness's figure; it depends on which cases are found, so it is not comparable between arms in the way hit@k is.
- The control's `lostToMinScore` (answerable cases that ctx@3,w1 finds but the reference run misses) is 1 in es-multi and 0 elsewhere; it is 0 in both arms in every set (derived). In es-multi the control's ctx@3,w1 (0.829) is above its context recall (0.824) for this reason.

### 4.2 By question type (typed sets), hit@3

Groups are small; read them as descriptions, not comparisons. Full detail is in each `summary.json` (`byType`).

**es-multi**

| Type (cases) | Control | A (document) | B (web_search) |
|---|---|---|---|
| direct (101) | 0.861 | 0.822 | 0.861 |
| paraphrase (82) | 0.780 | 0.634 | 0.744 |
| two-passage (22), hit@3 | 0.773 | 0.727 | 0.773 |
| two-passage (22), full@3 | 0.409 | 0.273 | 0.409 |
| cross-reference (11), hit@3 | 0.909 | 0.818 | 0.909 |
| cross-reference (11), full@3 | 0.364 | 0.273 | 0.364 |

**es-single**

| Type (cases) | Control | A (document) | B (web_search) |
|---|---|---|---|
| direct (16) | 0.750 | 0.750 | 0.750 |
| paraphrase (17) | 0.941 | 0.941 | 0.882 |
| two-passage (3), hit@3 | 0.667 | 0.333 | 0.667 |
| two-passage (3), full@3 | 0.333 | 0.000 | 0.333 |

In es-multi, the drop of arm A is largest on paraphrase questions (0.780 to 0.634, 82 cases). The unanswerable type has no recall.

### 4.3 Top-1 score and the minimum score 0.3 (descriptive only)

Top-1 score of the reference run, p50 (from `summary.json`), answerable / unanswerable, and the paired shift of the top-1 score, arm minus control (derived), median [p5 to p95], answerable then unanswerable. minScore is not retuned in this round.

| Set | Control p50 | A p50 | B p50 | A shift, answerable | A shift, unanswerable | B shift, answerable | B shift, unanswerable |
|---|---|---|---|---|---|---|---|
| evaluation-100 | 0.614 / 0.514 | 0.666 / 0.560 | 0.639 / 0.529 | +0.039 [-0.029, 0.121] | +0.030 [-0.001, 0.101] | +0.009 [-0.037, 0.079] | -0.004 [-0.037, 0.055] |
| evaluation-hp1-200 | 0.693 / 0.623 | 0.748 / 0.691 | 0.718 / 0.644 | +0.054 [0.004, 0.103] | +0.067 [0.021, 0.107] | +0.027 [-0.014, 0.075] | +0.027 [-0.008, 0.072] |
| es-multi | 0.588 / 0.531 | 0.654 / 0.639 | 0.637 / 0.597 | +0.062 [-0.003, 0.135] | +0.095 [0.041, 0.172] | +0.046 [-0.006, 0.098] | +0.065 [0.028, 0.117] |
| es-single | 0.630 / 0.602 | 0.689 / 0.723 | 0.686 / 0.687 | +0.054 [0.002, 0.123] | +0.095 [0.059, 0.143] | +0.043 [0.005, 0.107] | +0.064 [0.029, 0.086] |

What the numbers show:

- The instruction raises the scores of both answerable and unanswerable questions. Arm A raises them more than arm B in every set.
- In es-multi and es-single the unanswerable questions rise more than the answerable ones, in both arms. In arm A on es-single, the p50 top-1 score of the unanswerable questions (0.723) is above that of the answerable ones (0.689); in arm B on es-single they are equal to two decimals (0.687 and 0.686).
- The searches that found nothing at 0.3 (noMatch) are 0 in every set and arm, except the control's one answerable case in es-multi. Scores are higher with the instruction, so a fixed 0.3 minimum removes fewer chunks. Whether a different minimum would separate unanswerable from answerable questions was not tested.

### 4.4 Latency (reference run) and tokens

Embedding time and total time of one search in the reference run, p50 / p95 (ms). The first search of a sweep is left out of the wide run's figures, not of the reference run's (as written in `summary.json`). The same Ollama serves other work on this machine (see Caveats).

| Set | Measure | Control | A (document) | B (web_search) |
|---|---|---|---|---|
| evaluation-100 | embedding | 78.94 / 99.47 | 177.2 / 203.76 | 156.09 / 178.18 |
| evaluation-100 | total | 96.88 / 116.62 | 198.66 / 231.36 | 175.88 / 199.4 |
| evaluation-hp1-200 | embedding | 78.19 / 98.92 | 174.84 / 202.06 | 158.1 / 183.7 |
| evaluation-hp1-200 | total | 99.98 / 121.36 | 198.83 / 227.17 | 181.74 / 208.21 |
| es-multi | embedding | 140.88 / 202.69 | 237.12 / 302.47 | 216.49 / 274.98 |
| es-multi | total | 160.84 / 228.92 | 261 / 330.08 | 238.36 / 301.57 |
| es-single | embedding | 147.81 / 202.94 | 238.39 / 306.16 | 214.39 / 274.44 |
| es-single | total | 173.7 / 239 | 267.07 / 348.2 | 247.07 / 308.92 |

The control's embedding p50 today, about 78 ms on the English sets, is far from round 1's, about 48 to 55 ms, on the same code path (round 1 total p50 at size 1000: evaluation-100 49.66, evaluation-hp1-200 55.35, es-multi 49.86, es-single 60.14). That is machine noise between days: another project's server was running on the machine. Latency is therefore comparable only inside this round, between the three sweeps of a set, which ran back to back. Even there the instructed arms carry a longer input: embedding p50 is about 77 to 99 ms above the control in arm A and about 62 to 78 ms above in arm B across the four sets (differences of the p50s in the table).

Tokens per question: only the question's embedding tokens exist in a retrieval-only run. Mean embedding tokens per question, control / A / B (from `summary.json`):

| Set | Control | A (document) | B (web_search) |
|---|---|---|---|
| evaluation-100 | 14.32 | 37.32 | 33.32 |
| evaluation-hp1-200 | 14.495 | 37.495 | 33.495 |
| es-multi | 30.109 | 53.094 | 49.094 |
| es-single | 29.378 | 52.378 | 48.378 |

The instruction adds 23 tokens per question in arm A and 19 in arm B (the difference of the means; the same in every set). System prompt, instructions, fragments, scaffolding, cached input, thinking, answer, per-model split and escalation rate: **not measured (retrieval only)**.

## 5. Comparison with the baseline (the same-day control)

Paired, per question, over the answerable cases whose evidence was found (evaluation-100 79, evaluation-hp1-200 160, es-multi 216, es-single 36; pooled 491), by question id, from the wide run (context recall from the reference run). **All numbers in this section are derived** (`derived.json`, not the harness). "Improved" means the arm hit and the control did not; "worsened" the opposite. Intervals are bootstrap percentile intervals of the mean difference: 10,000 resamples, seed 42 (mulberry32), pooled intervals stratified by set. An interval that includes 0 is within noise. Cells read: improved / worsened / same, mean difference [95% interval]. The question ids of the improved and worsened cases are in `derived.json`; they are not copied here, in line with the rule for the Spanish sets, and the English ids are not needed to read the result.

### 5.1 Pooled, arm minus control

Pooled cells read: mean difference [95% interval]; Bonferroni interval (1.25th to 98.75th percentile) in the last column of each arm.

| Metric | A (document): mean [95%] | A: Bonferroni | B (web_search): mean [95%] | B: Bonferroni |
|---|---|---|---|---|
| hit@3 (primary) | **-0.055 [-0.081, -0.029]** | **[-0.086, -0.024]** | -0.014 [-0.037, 0.008] | [-0.039, 0.010] |
| hit@1 | **-0.071 [-0.104, -0.039]** | [-0.108, -0.035] | -0.022 [-0.047, 0.002] | [-0.051, 0.004] |
| hit@10 | **-0.024 [-0.043, -0.008]** | [-0.045, -0.006] | -0.006 [-0.022, 0.008] | [-0.024, 0.010] |
| full@3 | **-0.065 [-0.092, -0.039]** | [-0.096, -0.035] | -0.018 [-0.041, 0.004] | [-0.043, 0.006] |
| ctx@3,w1 | **-0.039 [-0.063, -0.016]** | [-0.065, -0.012] | -0.008 [-0.029, 0.012] | [-0.031, 0.014] |
| context recall (default) | **-0.037 [-0.061, -0.012]** | [-0.065, -0.010] | -0.006 [-0.026, 0.014] | [-0.031, 0.018] |

Bold: the 95% interval excludes 0 (here always a loss against the control).

### 5.2 Per set, arm A (document) minus control

| Set | hit@3 | hit@1 | hit@10 | full@3 | ctx@3,w1 | context recall |
|---|---|---|---|---|---|---|
| evaluation-100 | 2 / 4 / 73, -0.025 [-0.089, 0.038] | 0 / 3 / 76, -0.038 [-0.089, 0] | 0 / 4 / 75, **-0.051 [-0.101, -0.013]** | 1 / 4 / 74, -0.038 [-0.089, 0.013] | 1 / 1 / 77, 0 [-0.038, 0.038] | 1 / 1 / 77, 0 [-0.038, 0.038] |
| evaluation-hp1-200 | 3 / 9 / 148, -0.038 [-0.081, 0.006] | 5 / 15 / 140, **-0.063 [-0.119, -0.013]** | 1 / 6 / 153, -0.031 [-0.063, 0] | 4 / 9 / 147, -0.031 [-0.075, 0.013] | 3 / 9 / 148, -0.038 [-0.081, 0] | 3 / 9 / 148, -0.038 [-0.081, 0] |
| es-multi | 5 / 23 / 188, **-0.083 [-0.130, -0.037]** | 8 / 30 / 178, **-0.102 [-0.157, -0.051]** | 2 / 5 / 209, -0.014 [-0.037, 0.009] | 2 / 25 / 189, **-0.106 [-0.153, -0.065]** | 4 / 15 / 197, **-0.051 [-0.093, -0.014]** | 5 / 15 / 196, **-0.046 [-0.088, -0.009]** |
| es-single | 1 / 2 / 33, -0.028 [-0.139, 0.056] | 3 / 3 / 30, 0 [-0.139, 0.139] | 0 / 0 / 36, 0 [0, 0] | 1 / 2 / 33, -0.028 [-0.111, 0.056] | 1 / 3 / 32, -0.056 [-0.167, 0.056] | 1 / 3 / 32, -0.056 [-0.167, 0.056] |

### 5.3 Per set, arm B (web_search) minus control

| Set | hit@3 | hit@1 | hit@10 | full@3 | ctx@3,w1 | context recall |
|---|---|---|---|---|---|---|
| evaluation-100 | 1 / 3 / 75, -0.025 [-0.076, 0.025] | 4 / 2 / 73, +0.025 [-0.038, 0.089] | 1 / 3 / 75, -0.025 [-0.076, 0.025] | 1 / 3 / 75, -0.025 [-0.076, 0.025] | 1 / 1 / 77, 0 [-0.038, 0.038] | 1 / 1 / 77, 0 [-0.038, 0.038] |
| evaluation-hp1-200 | 4 / 5 / 151, -0.006 [-0.044, 0.031] | 6 / 6 / 148, 0 [-0.044, 0.044] | 1 / 1 / 158, 0 [-0.019, 0.019] | 6 / 6 / 148, 0 [-0.044, 0.044] | 4 / 5 / 151, -0.006 [-0.044, 0.031] | 4 / 5 / 151, -0.006 [-0.044, 0.031] |
| es-multi | 7 / 10 / 199, -0.014 [-0.051, 0.023] | 4 / 15 / 197, **-0.051 [-0.093, -0.014]** | 4 / 5 / 207, -0.005 [-0.032, 0.023] | 4 / 10 / 202, -0.028 [-0.060, 0.005] | 6 / 8 / 202, -0.009 [-0.042, 0.023] | 7 / 8 / 201, -0.005 [-0.042, 0.028] |
| es-single | 0 / 1 / 35, -0.028 [-0.083, 0] | 0 / 2 / 34, -0.056 [-0.139, 0] | 0 / 0 / 36, 0 [0, 0] | 0 / 1 / 35, -0.028 [-0.083, 0] | 0 / 1 / 35, -0.028 [-0.083, 0] | 0 / 1 / 35, -0.028 [-0.083, 0] |

Bold: the 95% interval excludes 0 (here always a loss against the control). Intervals that stop at 0 (upper bound 0) are not bold. A 95% interval is not adjusted for the number of cells in these tables, so one in twenty can exclude 0 by chance; the per-set hit@1 loss of arm B in es-multi should be read with that in mind.

### 5.4 Decision rule (design.md section 7, decided on 2026-12-17), item by item

| Item | Rule | Arm A (document) | Arm B (web_search) |
|---|---|---|---|
| 1. Primary | The pooled hit@3 Bonferroni interval lies entirely above 0 | No. Mean -0.055, interval [-0.086, -0.024], entirely below 0 | No. Mean -0.014, interval [-0.039, 0.010], includes 0 |
| 2. No set significantly worse | No per-set 95% interval for hit@3 lies entirely below 0 | Fails in es-multi: [-0.130, -0.037]. The other three sets include 0 | Passes. es-single is [-0.083, 0], whose upper bound touches 0 and is not below it; the other three sets include 0 |
| 3. Guardrails | No pooled 95% interval lies entirely below 0 for hit@1, hit@10, full@3, ctx@3,w1 or context recall | Fails on all five (hit@1, hit@10, full@3, ctx@3,w1, context recall) | Passes: all five intervals include 0 |
| 4. Outcome | Candidate, no evidence of a gain, worse, or mixed | **Worse** | **No evidence of a gain** |
| 5. Score shift (descriptive) | Against minScore 0.3 | See section 4.3: top-1 scores rise by a median of 0.039 to 0.062 (answerable) and 0.030 to 0.095 (unanswerable) | See section 4.3: a median of 0.009 to 0.046 (answerable) and -0.004 to 0.065 (unanswerable) |

Neither arm is a candidate, so the rule's choice between two candidates (larger pooled mean, unless the pooled interval of A against B includes 0) does not arise. Making either wording the default would be a separate approval; none is proposed here.

### 5.5 A against B (document minus web_search)

Derived, per question, same cases. Pooled: hit@3 -0.041 [-0.061, -0.020] (Bonferroni [-0.065, -0.018]); hit@1 -0.049 [-0.077, -0.020]; hit@10 -0.018 [-0.035, -0.004]; full@3 -0.047 [-0.067, -0.026]; ctx@3,w1 -0.031 [-0.051, -0.012]; context recall -0.031 [-0.051, -0.012]. The document wording is worse than the web_search wording, with intervals that exclude 0.

Per set, hit@3 (improved / worsened / same, mean [95%]): evaluation-100 2 / 2 / 75, 0 [-0.051, 0.051]; evaluation-hp1-200 0 / 5 / 155, **-0.031 [-0.063, -0.006]**; es-multi 1 / 16 / 199, **-0.069 [-0.106, -0.037]**; es-single 1 / 1 / 34, 0 [-0.083, 0.083].

### 5.6 The control against round 1 (a first run-to-run figure)

Round 1 had `repeat` 1, so it had no run-to-run noise figure. The control uses the same code path, indexes and configuration hashes as round 1's size-1000 arm, run on a different day, so the difference between them measures how much the same configuration moves between two runs (derived). Cells read: improved / worsened / same (control against round 1).

| Set | hit@3 | hit@1 | hit@10 | full@3 | ctx@3,w1 | context recall |
|---|---|---|---|---|---|---|
| evaluation-100 | 1 / 0 / 78 | 1 / 0 / 78 | 0 / 0 / 79 | 1 / 0 / 78 | 0 / 0 / 79 | 0 / 0 / 79 |
| evaluation-hp1-200 | 0 / 1 / 159 | 1 / 2 / 157 | 0 / 0 / 160 | 0 / 2 / 158 | 0 / 1 / 159 | 0 / 1 / 159 |
| es-multi | 0 / 0 / 216 | 1 / 4 / 211 | 0 / 0 / 216 | 0 / 1 / 215 | 2 / 0 / 214 | 2 / 0 / 214 |
| es-single | 1 / 0 / 35 | 0 / 1 / 35 | 0 / 0 / 36 | 1 / 0 / 35 | 1 / 0 / 35 | 1 / 0 / 35 |

Pooled (mean [95%]): hit@3 +0.002 [-0.004, 0.008]; hit@1 -0.008 [-0.020, 0.004]; hit@10 0 [0, 0]; full@3 -0.002 [-0.010, 0.006]; ctx@3,w1 +0.004 [-0.004, 0.012]; context recall +0.004 [-0.004, 0.012]. Between two runs of the same configuration, 0 to 5 of the cases per set and metric changed, and every pooled interval includes 0. That is about the size of the difference of arm B (pooled hit@3 -0.014), so a gap of that size cannot be told from run-to-run movement. Arm A's gap (-0.055) is several times larger than the control's movement.

## 6. Conclusion

Neither wording of the query instruction improves retrieval at size 1000 with Ollama's Qwen3-Embedding-0.6B. Under the decision rule, arm A (document) is **worse**: its pooled hit@3 is 0.055 below the same-day control with an interval entirely below 0 (Bonferroni [-0.086, -0.024]), it is significantly worse in es-multi, and it breaches all five guardrails. Arm B (web_search) shows **no evidence of a gain**: pooled hit@3 -0.014 with an interval that includes 0 (Bonferroni [-0.039, 0.010]), no set significantly worse, no guardrail breached, so it is not a candidate either; its gap is about the size of the control's movement against round 1. The data does not say that the instruction would fail with another model or another chunk size, whether the card's reported gain exists on the model's own ground, how the answers would change, or whether the higher scores would help a minimum-score threshold.

## 7. Caveats

- **Single run** per configuration (`repeat` 1). The only run-to-run figure is the control against round 1 (section 5.6), which came from a different day. The bootstrap intervals describe the questions sampled.
- **Retrieval only.** hit@k is not answer accuracy. Accuracy, abstentions, answer tokens and escalation are not measured.
- **Derived numbers.** The whole paired comparison, the score shifts and the `noMatch` split were computed by the orchestrator from `runs.jsonl` with the harness's metric functions, not by the harness. They have not been reproduced by a second script. The marginals were checked against `summary.json`.
- **Ollama and the end-of-text token.** How Ollama handles the end-of-text token is not documented. Qwen3-Embedding uses last-token pooling, so the format the model card describes may not be reproduced exactly, and the card's reported 1 to 5% gain may not carry over to Ollama. This round measures what Ollama does, not what the model can do.
- **A question can carry its own instruction.** A question could contain its own `Instruct:` and `Query:` lines (an accepted limit of PR #13; see design.md section 7). This is not the case in these four sets. The harness checks only the mode the server reports, not the text embedded; the higher token counts (section 4.4) are consistent with the instruction being added.
- **Small sets.** es-single has 36 answerable cases, 3 two-passage cases; per-type numbers on small groups are within noise. Sets differ in size, language and number of documents.
- **Multiple comparisons.** The per-set intervals are 95% intervals, not adjusted for the 72 cells in sections 5.2 and 5.3. Only the pooled primary has a Bonferroni interval (two arms).
- **Where the sweeps ran.** From the orchestrator's shell, not from the experiment-runner, with the same commands.
- **Port change.** The development API ran on port 3001 instead of 3000, because another project's server held 3000. The evaluated values did not change.
- **Shared machine.** Another project's server was running on the same machine, so latency carries noise between days (section 4.4). The harness does not track model reloads; the digests did not change within any sweep.
- **Caps.** Only caps on how much were raised, none of the evaluated values.
- **Owner's decisions pending.** Whether either wording becomes a default is a separate approval; none is proposed.

## Corrections

### 2026-12-18, two figures in section 4.4 and the caveats

The original text above stays as written. Read it with these corrections, found when the entry was checked against the tables:

1. Section 4.4, last sentence of the paragraph after the latency table: the embedding p50 above the control is 91 to 98 ms in arm A and 67 to 80 ms in arm B across the four sets (differences of the p50s in the table), not "77 to 99" and "62 to 78".
2. Caveat "Multiple comparisons": the per-set tables of sections 5.2 and 5.3 hold 48 cells (2 arms, 4 sets, 6 metrics), not 72.

## The analyst's reading and proposal (2026-12-18, appended by the orchestrator)

The analyst read this entry, the round 1 entry, the leaderboard and the private summaries and derived file. Figures marked "analyst" were computed by the analyst from the published rates times the case counts, or from the improved and worsened counts; they were not re-derived from `runs.jsonl`.

1. **Where arm A loses.** es-multi takes 18 of A's 27 net hit@3 losses (0.667) while holding 0.440 of the cases, and inside es-multi the paraphrase questions take 12 of those 18 (0.667) against a 0.380 share of its cases (analyst). Most of the loss is reordering: of the 27 net losses, 15 fell to ranks 4 to 10 and 12 below the top 10, while the evidence missing from the top 30 is 20 cases under A against 19 for the control.
2. **Arm B is not "within the run-to-run noise" in the sense of section 5.6.** Run to run, hit@3 changed for 3 of 491 questions (0.006). Arm B changed it for 31 (0.063: 12 improved, 19 worsened) and arm A for 49 (0.100) (analyst). B reshuffles cases at about ten times the run-to-run churn, with a net near zero; the question is undecided by sample size, not by noise. Its upper bound (0.008 at 95%, 0.010 Bonferroni) caps any gain below the model card's 1 to 5%, at about 19 more embedding tokens per question and 67 to 80 ms more embedding p50.
3. **Scores and abstention.** The minimum score 0.3 did nothing at size 1000: of 1,833 reference searches over the three arms, one returned nothing, and it was answerable. The gap between the answerable and unanswerable top-1 p50 is at most 0.100 in the control, and the instruction narrows it in the Spanish sets (es-multi 0.057 to 0.015 under A; es-single 0.028 to -0.034 under A) (analyst). A threshold on the retrieval score will not decide abstention; the answer model has to.
4. **The Ollama pooling caveat stays open.** Dilution by mean pooling would hurt English more (the instruction is about 0.62 of the embedded tokens there against 0.43 in Spanish (analyst)), but the loss was largest in Spanish, and A and B differ by only 4 tokens yet A is worse than B by -0.041 [-0.061, -0.020]. That points at the wording rather than dilution, but it does not settle it; settling it needs an outside reference embedding (a download).

**Proposal, pending the owner's approval:** close E1 and move to layer 6. No default changes (`vector`, size 1000, topK 3, window 1, minScore 0.3). The E2 plan pre-registers one retrieval arm, topK 5, because the pooled control has ctx@3,w1 0.809 against ctx@5,w1 0.874 (+32 questions; analyst), at most 15 chunks (about 3,500 tokens in English and 4,200 to 4,500 in Spanish, under `num_ctx` 8192), and only answers can price the longer context. Primary metric for that arm in E2: pooled paired answer accuracy on answerable cases, topK 5 minus topK 3, bootstrap stratified by set, adopted only if the 95% interval lies above 0, with abstention accuracy and no set significantly worse as guardrails, and every wrong answer labeled retrieval or answer. Reopening rule (a threshold for the owner to set): if retrieval failures are at least half of the wrong answerable answers, reopen retrieval with reranking first, whose ceiling at size 1000 is hit@3 0.912 when reranking the top 10 and 0.961 when reranking the top 30, against 0.786 today (analyst). The two instructed values stay allowed (retiring them narrows a cap: a version bump and a migration), marked in the guide as measured; if the owner wants them gone, it can ride on layer 6's planned version bump.

## Decision after the entry (2026-12-18, appended by the orchestrator)

- **The owner approved the analyst's proposal.** E1 is closed and the next loop is layer 6. No default changes. `retrievalMode` stays `vector`, and both instructed values stay allowed. topK 5 against 3 is the one retrieval arm of E2, pre-registered in E2's plan with the primary metric and guardrails above. See `docs/design.md` section 7.
