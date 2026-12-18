# E1 round 1: chunk sizes with vector-only search (retrieval only)

- **Date:** 2026-12-12
- **Code:** commit `7dc060a` (main). The harness code has not changed since `bac840d`. No code was changed for this experiment. Branch `feature/e1-retrieval-sweeps`.
- **Run ids (one sweep per set, `repeat` 1):**
  - `20261212T053047Z-evaluation-100` (set evaluation-100)
  - `20261212T054314Z-evaluation-hp1-200` (set evaluation-hp1-200)
  - `20261212T060532Z` (set es-multi)
  - `20261212T063805Z` (set es-single)
  - Aborted first attempt, nothing measured: `20261212T052534Z-evaluation-100` (see Caveats).
- **Command per set:** `npm run eval:retrieval -- --set=<file name>`, all six sizes (300, 500, 750, 1000, 2000, 5000), repeat 1.
- **Derived files (private, outside the repository, in the results folder):** `e1-derived/e1-paired.json` and `e1-derived/per-index-times-evaluation-100.json`. The orchestrator computed them from `runs.jsonl`; the harness did not. They are marked "derived" below.

Numbers are fractions of the answerable cases whose evidence was found in the document, rounded to three decimals from `summary.json` (the files hold more digits). Latencies are milliseconds.

## 1. Question

How does the chunk size change the retrieval of the annotated evidence passage, with vector-only search on the raw question? And does exact search need an HNSW index (layer 4's open decision D12)?

Hypothesis (design.md section 6): RAG1 found 500-character chunks slightly better than 1,000 on one book (157/199 against 152/199 answers right, a different measure from the retrieval metrics here).

This round measures retrieval only. It does not say how good the answers are.

## 2. Configuration

Two searches per question and chunk size, as in design.md section 7:

- **Wide run:** `topK` 30, `minScore` 0. hit@k, full@k and context@k,w (window 1 and 2) are derived from it.
- **Reference run:** the default configuration. It gives "context recall" and "searches that found nothing".

The only difference between arms is `chunkSize`. The baseline is 1000, the current default.

| Setting | Baseline (1000) | 300 | 500 | 750 | 2000 | 5000 |
|---|---|---|---|---|---|---|
| chunkSize | 1000 | **300** | **500** | **750** | **2000** | **5000** |
| chunking mode | RAG Web `chunkText` (whole words, whitespace collapsed, no overlap) | same | same | same | same | same |
| embeddingModel | qwen3-embedding:0.6b | same | same | same | same | same |
| retrievalMode | vector | same | same | same | same | same |
| topK | 3 (reference), 30 (wide) | same | same | same | same | same |
| minScore | 0.3 (reference), 0 (wide) | same | same | same | same | same |
| neighborWindow | 1 (reference); window 1 and 2 derived from the wide run | same | same | same | same | same |
| reranking | none | same | same | same | same | same |
| router policy and thresholds | not applicable (no answer model) | same | same | same | same | same |
| models per tier, temperature, max tokens, thinking level, answer language | not applicable (retrieval only) | same | same | same | same | same |

Consumption caps raised in the development server's `.env` for the sweeps (caps on how much, not evaluated values): MAX_DOCUMENTS_PER_USER 20, UPLOAD_REQUESTS_PER_MINUTE 20, MAX_INDEX_BUILDS_PER_DAY 100, MAX_INDEX_BUILDS_PER_DAY_TOTAL 200, QUESTIONS_PER_MINUTE 1000, MAX_QUESTIONS_PER_DAY 10000, MAX_ACTIVE_INDEX_BUILDS_PER_USER 10. The manifests record the questions, document and index caps in the same way.

Model digests: the same at the start and at the end of each of the four sweeps (checked in each `manifest.json`; no change warning). gpt-oss:20b `f38aa0c53da5...`, qwen3.5:4b `96f38c742e0a...`, qwen3-embedding:0.6b `ac6da0dfba84...` (first 12 characters). Only the embedding model was used.

## 3. Data

| Set | Cases | Answerable | Unanswerable | Language | Documents | Question types |
|---|---|---|---|---|---|---|
| evaluation-100 | 100 | 80 | 20 | English | 2 | none |
| evaluation-hp1-200 | 200 | 160 | 40 | English | 1 | none |
| es-multi | 266 | 216 | 50 | Spanish | 6 | direct 101, paraphrase 82, two-passage 22, cross-reference 11, unanswerable 50 |
| es-single | 45 | 36 | 9 | Spanish | 1 | direct 16, paraphrase 17, two-passage 3, unanswerable 9 |

- evaluation-100: the evidence of one answerable case (id `sherlock-irene-left-photo`) is not in its document. The harness lists it as unmatched and leaves it out of recall, so recall rests on 79 cases. The other sets had no unmatched evidence.
- **Judge:** none. There is no answer model and no judge. Evidence is matched exactly in the chunk text (design.md section 7), after Unicode NFC and whitespace collapse, case-sensitive. Judge agreement: not applicable. Accuracy, abstentions right and wrong, answer tokens and escalation: **not measured (retrieval only)**.
- hit@k counts a search as a hit when one of the top k chunks overlaps the passage. full@k needs the whole passage inside the top k chunks. context@k,w counts the passage inside the top k plus their neighbors within w, which is what the answer model would read.

## 4. Results

No search or index build failed in any set (`failed` empty at every size).

Chunks per size (all documents of the set): evaluation-100: 2077, 1243, 828, 621, 311, 125; evaluation-hp1-200: 1465, 877, 584, 438, 219, 88; es-multi: 4448, 2662, 1773, 1330, 665, 267; es-single: 1153, 689, 458, 343, 172, 69 (sizes 300, 500, 750, 1000, 2000, 5000 in this order).

### 4.1 Recall of the wide run, by size

hit@k / full@k are the wide run's. "ctx@3,w1" is context@3 with window 1 from the wide run (minScore 0). "ctx recall (default)" is the reference run's context recall (topK 3, minScore 0.3, window 1).

**evaluation-100** (79 cases with evidence)

| Size | hit@1 | hit@3 | hit@10 | full@3 | ctx@3,w1 | ctx recall (default) | not in top 30 | mean rank | median rank |
|---|---|---|---|---|---|---|---|---|---|
| 300 | 0.316 | 0.544 | 0.684 | 0.418 | 0.582 | 0.582 | 16 | 4.381 | 2 |
| 500 | 0.367 | 0.519 | 0.772 | 0.481 | 0.595 | 0.595 | 13 | 3.909 | 2 |
| 750 | 0.430 | 0.608 | 0.759 | 0.570 | 0.709 | 0.709 | 6 | 5.411 | 2 |
| 1000 (baseline) | 0.418 | 0.684 | 0.873 | 0.608 | 0.722 | 0.722 | 5 | 3.432 | 2 |
| 2000 | 0.430 | 0.658 | 0.911 | 0.633 | 0.747 | 0.747 | 2 | 3.675 | 2 |
| 5000 | 0.570 | 0.759 | 0.962 | 0.709 | 0.937 | 0.937 | 0 | 2.734 | 1 |

**evaluation-hp1-200** (160 cases)

| Size | hit@1 | hit@3 | hit@10 | full@3 | ctx@3,w1 | ctx recall (default) | not in top 30 | mean rank | median rank |
|---|---|---|---|---|---|---|---|---|---|
| 300 | 0.531 | 0.669 | 0.819 | 0.288 | 0.688 | 0.688 | 16 | 3.507 | 1 |
| 500 | 0.606 | 0.750 | 0.906 | 0.538 | 0.813 | 0.813 | 2 | 3.316 | 1 |
| 750 | 0.594 | 0.775 | 0.906 | 0.650 | 0.831 | 0.831 | 8 | 2.342 | 1 |
| 1000 (baseline) | 0.594 | 0.775 | 0.906 | 0.669 | 0.825 | 0.825 | 6 | 2.942 | 1 |
| 2000 | 0.531 | 0.744 | 0.881 | 0.650 | 0.813 | 0.813 | 10 | 3.107 | 1 |
| 5000 | 0.413 | 0.675 | 0.806 | 0.644 | 0.744 | 0.738 | 13 | 4.238 | 2 |

**es-multi** (216 cases)

| Size | hit@1 | hit@3 | hit@10 | full@3 | ctx@3,w1 | ctx recall (default) | not in top 30 | mean rank | median rank |
|---|---|---|---|---|---|---|---|---|---|
| 300 | 0.606 | 0.727 | 0.824 | 0.481 | 0.750 | 0.750 | 18 | 3.480 | 1 |
| 500 | 0.653 | 0.782 | 0.889 | 0.579 | 0.815 | 0.815 | 8 | 2.928 | 1 |
| 750 | 0.630 | 0.759 | 0.894 | 0.620 | 0.801 | 0.796 | 6 | 3.133 | 1 |
| 1000 (baseline) | 0.653 | 0.824 | 0.931 | 0.722 | 0.819 | 0.815 | 5 | 2.664 | 1 |
| 2000 | 0.630 | 0.833 | 0.940 | 0.741 | 0.866 | 0.861 | 0 | 3.009 | 1 |
| 5000 | 0.514 | 0.769 | 0.921 | 0.708 | 0.843 | 0.833 | 3 | 3.085 | 1 |

**es-single** (36 cases)

| Size | hit@1 | hit@3 | hit@10 | full@3 | ctx@3,w1 | ctx recall (default) | not in top 30 | mean rank | median rank |
|---|---|---|---|---|---|---|---|---|---|
| 300 | 0.528 | 0.611 | 0.861 | 0.417 | 0.583 | 0.583 | 4 | 3.125 | 1 |
| 500 | 0.472 | 0.667 | 0.861 | 0.528 | 0.667 | 0.667 | 2 | 3.088 | 1 |
| 750 | 0.583 | 0.750 | 0.889 | 0.583 | 0.778 | 0.778 | 2 | 3.471 | 1 |
| 1000 (baseline) | 0.556 | 0.806 | 0.917 | 0.583 | 0.806 | 0.806 | 2 | 2.235 | 1 |
| 2000 | 0.472 | 0.778 | 0.917 | 0.750 | 0.778 | 0.778 | 2 | 2.912 | 1 |
| 5000 | 0.556 | 0.694 | 0.806 | 0.611 | 0.833 | 0.833 | 0 | 5.500 | 1 |

Notes on the tables:

- "Not in top 30" counts cases whose evidence the wide run did not return within 30 chunks. These are the retrieval failures: no later step can recover them. Every miss in this round is a retrieval miss, since there are no answers to label as answer failures.
- The reference run's context recall equals ctx@3,w1 in all but a few cells. Where they differ (evaluation-hp1-200 at 5000; es-multi at 750, 1000, 2000 and 5000; one case each except es-multi 5000, which is two), the reference value is lower, as expected if the 0.3 minimum score removed a chunk. The cause was not investigated.
- Mean rank is the harness's figure, as written in `summary.json`. It depends on which cases are found, so it is not comparable between sizes in the way hit@k is.

### 4.2 Searches that found nothing (default configuration)

Number of reference searches that returned no chunk above the minimum score 0.3 (of all cases of the set, answerable or not), by size 300 / 500 / 750 / 1000 / 2000 / 5000:

| Set | 300 | 500 | 750 | 1000 | 2000 | 5000 |
|---|---|---|---|---|---|---|
| evaluation-100 | 0 | 0 | 0 | 0 | 0 | 3 |
| evaluation-hp1-200 | 0 | 0 | 0 | 0 | 0 | 0 |
| es-multi | 1 | 1 | 0 | 1 | 1 | 5 |
| es-single | 0 | 0 | 1 | 0 | 1 | 2 |

In es-multi at size 5000, the 5 are 3 unanswerable, 1 direct and 1 cross-reference cases. For an unanswerable question, finding nothing is the outcome an abstention needs, but whether the system would abstain is **not measured**. Abstentions right and wrong: **not measured (retrieval only)**.

### 4.3 By question type (typed sets), hit@3 at each size

Groups are small; read them as descriptions, not comparisons. Full detail is in `summary.json` (`byType`). The unanswerable type has no recall.

**es-multi**

| Type (cases) | 300 | 500 | 750 | 1000 | 2000 | 5000 |
|---|---|---|---|---|---|---|
| direct (101) | 0.782 | 0.782 | 0.802 | 0.861 | 0.832 | 0.802 |
| paraphrase (82) | 0.610 | 0.732 | 0.683 | 0.780 | 0.817 | 0.659 |
| two-passage (22), hit@3 | 0.864 | 0.909 | 0.864 | 0.773 | 0.864 | 0.955 |
| two-passage (22), full@3 | 0.318 | 0.273 | 0.409 | 0.409 | 0.409 | 0.727 |
| cross-reference (11), hit@3 | 0.818 | 0.909 | 0.727 | 0.909 | 0.909 | 0.909 |
| cross-reference (11), full@3 | 0.091 | 0.364 | 0.273 | 0.364 | 0.364 | 0.364 |

**es-single**

| Type (cases) | 300 | 500 | 750 | 1000 | 2000 | 5000 |
|---|---|---|---|---|---|---|
| direct (16) | 0.625 | 0.688 | 0.688 | 0.750 | 0.563 | 0.625 |
| paraphrase (17) | 0.588 | 0.706 | 0.824 | 0.882 | 0.941 | 0.765 |
| two-passage (3), hit@3 | 0.667 | 0.333 | 0.667 | 0.667 | 1.000 | 0.667 |
| two-passage (3), full@3 | 0.000 | 0.000 | 0.000 | 0.333 | 0.667 | 0.000 |

### 4.4 Latency (reference run, default configuration) and tokens

Total time of one search in the reference run, p50 / p95 (ms), and its search part (`retrievalMs`), p50 / p95. The first search of each sweep is left out. Same Ollama serves RAG Web's container, so these carry noise (see Caveats).

| Set | Measure | 300 | 500 | 750 | 1000 | 2000 | 5000 |
|---|---|---|---|---|---|---|---|
| evaluation-100 | total | 71 / 99.97 | 60.66 / 98.37 | 58.48 / 93.06 | 49.66 / 83.37 | 49.21 / 57.84 | 48.85 / 53.35 |
| evaluation-100 | search | 7.63 / 28.13 | 9.9 / 23.5 | 10.78 / 19.08 | 6.93 / 15.2 | 7.04 / 10.31 | 5.62 / 8.3 |
| evaluation-hp1-200 | total | 75.31 / 105.61 | 67.26 / 95.23 | 60.61 / 94.67 | 55.35 / 78.92 | 54.81 / 86.16 | 49.77 / 73.83 |
| evaluation-hp1-200 | search | 27.33 / 34.59 | 17.42 / 22.82 | 13.01 / 18.47 | 10.28 / 12.42 | 7.42 / 9.83 | 5.56 / 6.97 |
| es-multi | total | 57.09 / 84.09 | 53.37 / 79.11 | 52.22 / 82.43 | 49.86 / 74.66 | 48.93 / 63.86 | 50.9 / 76.88 |
| es-multi | search | 10.76 / 17.34 | 8.51 / 12.44 | 7.11 / 9.86 | 6.39 / 8.85 | 5.39 / 7.6 | 5.06 / 7.08 |
| es-single | total | 68.04 / 75.9 | 54.16 / 81.06 | 58.06 / 91.79 | 60.14 / 87.96 | 54.09 / 73.41 | 47.3 / 72.13 |
| es-single | search | 16.78 / 20.55 | 12.04 / 17.96 | 11.61 / 16.09 | 10.27 / 13.9 | 7.51 / 10.27 | 5.68 / 7.62 |

The search part of es-multi is the time to search one document's index, taken across the six documents' questions. The summary does not report the wide run's figures here; they are in `summary.json`.

Tokens per question: only the question's embedding tokens exist in a retrieval-only run. Mean embedding tokens per question: evaluation-100 14.32, evaluation-hp1-200 14.495, es-multi 30.109, es-single 29.378 (the same at every size). System prompt, instructions, fragments, scaffolding, cached input, thinking, answer, per-model split and escalation rate: **not measured (retrieval only)**.

### 4.5 Characters the default configuration would hand to the answer model (derived, upper bound)

Derived by the orchestrator from `runs.jsonl`, not by the harness. It is an **upper bound**: the number of distinct chunks among the top 3 and their plus-or-minus 1 neighbors, times the chunk size. The real text can be shorter (the last chunk of a document, whitespace collapsed). The p50 of the cases, with the maximum in brackets:

| Set | 300 | 500 | 750 | 1000 | 2000 | 5000 |
|---|---|---|---|---|---|---|
| evaluation-100 | 2,700 (2,700) | 4,500 (4,500) | 6,750 (6,750) | 8,000 (9,000) | 16,000 (18,000) | 35,000 (45,000) |
| evaluation-hp1-200 | 2,700 (2,700) | 4,500 (4,500) | 6,750 (6,750) | 9,000 (9,000) | 16,000 (18,000) | 40,000 (45,000) |
| es-multi | 2,700 (2,700) | 4,500 (4,500) | 6,000 (6,750) | 8,000 (9,000) | 14,000 (18,000) | 35,000 (45,000) |
| es-single | 2,700 (2,700) | 4,500 (4,500) | 6,750 (6,750) | 9,000 (9,000) | 16,000 (18,000) | 35,000 (45,000) |

What this costs in answer-model tokens, answer time or answer quality: **not measured**.

### 4.6 D12: does exact search need an HNSW index?

From `e1-derived/per-index-times-evaluation-100.json` (derived by the orchestrator from `runs.jsonl`; search time `retrievalMs` per index, first search left out). The search is exact, with no vector index. "The larger document of evaluation-100" is the one with the largest index of the whole sweep. "The smaller one" is the second document of the set.

| Index | Chunks | Build (s) | Wide run: n, p50 / p95 / max (ms) | Reference run: n, p50 / p95 / max (ms) |
|---|---|---|---|---|
| Larger document, size 300 (largest index) | 1,940 | 66.86 | 49, 32.07 / 37.68 / 44.31 | 50, 23.22 / 32.22 / 58.29 |
| Larger document, size 500 | 1,161 | 34.46 | 50, 22.83 / 29.19 / 32.37 | 50, 17.91 / 24.05 / 29.02 |
| Larger document, size 1000 (default) | 580 | 19.45 | 50, 15.5 / 23 / 37.31 | 50, 12.44 / 16.92 / 23.65 |
| Larger document, size 5000 | 116 | 7.62 | 50, 9.37 / 13.46 / 19.94 | 50, 6.27 / 9.72 / 10.85 |
| Smaller document, size 300 | 137 | 4.3 | 50, 6.48 / 8.59 / 9.36 | 50, 5.69 / 6.95 / 7.63 |
| Smaller document, size 1000 (default) | 41 | 1.27 | 50, 5.87 / 7.14 / 8.04 | 50, 5.09 / 6.59 / 6.93 |

Next to it, the embedding time of the question at size 300 in the same sweep (`summary.json`, all questions of the set, first search left out): wide run p50 49.52, p95 63.97 (n 99); reference run p50 48.05, p95 60.92 (n 100). The reference run's total time at size 300 was p50 71, p95 99.97.

What the numbers show:

- At the largest index of the sweep (1,940 chunks), the search took p50 23.22 / p95 32.22 ms (reference) and p50 32.07 / p95 37.68 ms (wide), against a question embedding of p50 48.05 / p95 60.92 ms (reference) and p50 49.52 / p95 63.97 ms (wide). The two figures come from different scopes (the embedding figure covers every question of the set, the search figure covers the questions of one document), so they are indicative only.
- Search time rose with the chunk count in this sweep: wide run p50 4.88 ms at 9 chunks and 32.07 ms at 1,940 (the 9-chunk value is the smaller document at size 5000, in the per-index file; its p95 is 6.22 ms).
- A second, single-document data point: evaluation-hp1-200 at size 300 (1,465 chunks), reference run search p50 27.33 / p95 34.59 ms, wide run p50 29.46 / p95 37.24 ms, against an embedding of p50 34.91 / p95 61.8 ms (reference) and p50 43.43 / p95 65.79 ms (wide).
- The largest single document of the other sets, es-single (1 document, 1,153 chunks at size 300): reference search p50 16.78 / p95 20.55 ms.
- Recall under an approximate index was not measured, and an approximate index would itself go through the experiment loop. The decision on D12 is the owner's; this entry gives the numbers only.

## 5. Comparison with the baseline (size 1000)

Paired, per question, over the answerable cases whose evidence was found (evaluation-100: 79, evaluation-hp1-200: 160, es-multi: 216, es-single: 36). Derived by the orchestrator from `runs.jsonl` (`e1-paired.json`): "improved" means the size hit and 1000 did not; "worsened" the opposite. The interval is a bootstrap 95% interval of the mean difference (2,000 resamples, seed 42). An interval that includes 0 is within noise. Cells read: improved / worsened / same, mean difference [interval]. A 95% interval is not adjusted for the 60 comparisons in these tables, so one in twenty can exclude 0 by chance.

### 5.1 hit@3 (the default topK is 3)

| Set | 300 | 500 | 750 | 2000 | 5000 |
|---|---|---|---|---|---|
| evaluation-100 | 7 / 18 / 54, **-0.139 [-0.241, -0.025]** | 3 / 16 / 60, **-0.165 [-0.266, -0.063]** | 4 / 10 / 65, -0.076 [-0.165, 0.013] | 8 / 10 / 61, -0.025 [-0.127, 0.076] | 14 / 8 / 57, +0.076 [-0.038, 0.203] |
| evaluation-hp1-200 | 16 / 33 / 111, **-0.106 [-0.194, -0.025]** | 19 / 23 / 118, -0.025 [-0.106, 0.05] | 15 / 15 / 130, 0 [-0.069, 0.05] | 14 / 19 / 127, -0.031 [-0.094, 0.031] | 16 / 32 / 112, **-0.1 [-0.169, -0.025]** |
| es-multi | 13 / 34 / 169, **-0.097 [-0.157, -0.037]** | 16 / 25 / 175, -0.042 [-0.097, 0.019] | 14 / 28 / 174, **-0.065 [-0.111, -0.005]** | 18 / 16 / 182, +0.009 [-0.042, 0.069] | 17 / 29 / 170, **-0.056 [-0.102, -0.005]** |
| es-single | 2 / 9 / 25, **-0.194 [-0.361, -0.028]** | 2 / 7 / 27, -0.139 [-0.306, 0.028] | 3 / 5 / 28, -0.056 [-0.222, 0.111] | 3 / 4 / 29, -0.028 [-0.167, 0.111] | 4 / 8 / 24, -0.111 [-0.278, 0.083] |

Bold: the interval excludes 0 (here always a loss against 1000).

### 5.2 hit@1

| Set | 300 | 500 | 750 | 2000 | 5000 |
|---|---|---|---|---|---|
| evaluation-100 | 10 / 18 / 51, -0.101 [-0.228, 0.051] | 5 / 9 / 65, -0.051 [-0.139, 0.051] | 7 / 6 / 66, +0.013 [-0.076, 0.114] | 12 / 11 / 56, +0.013 [-0.114, 0.127] | 19 / 7 / 53, **+0.152 [0.038, 0.278]** |
| evaluation-hp1-200 | 20 / 30 / 110, -0.062 [-0.162, 0.019] | 24 / 22 / 114, +0.013 [-0.075, 0.1] | 18 / 18 / 124, 0 [-0.087, 0.088] | 21 / 31 / 108, -0.062 [-0.144, 0.019] | 16 / 45 / 99, **-0.181 [-0.269, -0.094]** |
| es-multi | 30 / 40 / 146, -0.046 [-0.12, 0.028] | 28 / 28 / 160, 0 [-0.079, 0.074] | 25 / 30 / 161, -0.023 [-0.079, 0.037] | 21 / 26 / 169, -0.023 [-0.083, 0.037] | 27 / 57 / 132, **-0.139 [-0.213, -0.051]** |
| es-single | 6 / 7 / 23, -0.028 [-0.222, 0.167] | 5 / 8 / 23, -0.083 [-0.278, 0.083] | 8 / 7 / 21, +0.028 [-0.194, 0.25] | 3 / 6 / 27, -0.083 [-0.278, 0.056] | 8 / 8 / 20, 0 [-0.194, 0.222] |

### 5.3 hit@10

| Set | 300 | 500 | 750 | 2000 | 5000 |
|---|---|---|---|---|---|
| evaluation-100 | 3 / 18 / 58, **-0.19 [-0.304, -0.076]** | 1 / 9 / 69, **-0.101 [-0.177, -0.025]** | 2 / 11 / 66, **-0.114 [-0.19, -0.038]** | 5 / 2 / 72, +0.038 [-0.025, 0.114] | 7 / 0 / 72, **+0.089 [0.038, 0.152]** |
| evaluation-hp1-200 | 10 / 24 / 126, **-0.087 [-0.169, -0.006]** | 9 / 9 / 142, 0 [-0.044, 0.056] | 7 / 7 / 146, 0 [-0.031, 0.05] | 3 / 7 / 150, -0.025 [-0.062, 0.013] | 7 / 23 / 130, **-0.1 [-0.169, -0.031]** |
| es-multi | 6 / 29 / 181, **-0.106 [-0.167, -0.06]** | 9 / 18 / 189, -0.042 [-0.088, 0.005] | 7 / 15 / 194, -0.037 [-0.083, 0.005] | 7 / 5 / 204, +0.009 [-0.023, 0.042] | 10 / 12 / 194, -0.009 [-0.056, 0.032] |
| es-single | 1 / 3 / 32, -0.056 [-0.167, 0.056] | 0 / 2 / 34, -0.056 [-0.139, 0] | 1 / 2 / 33, -0.028 [-0.111, 0.056] | 1 / 1 / 34, 0 [-0.083, 0.083] | 1 / 5 / 30, -0.111 [-0.222, 0] |

### 5.4 Question ids for the largest positive hit@3 differences

- **evaluation-100, 5000 against 1000** (14 improved, 8 worsened; the interval includes 0).
- **es-multi, 2000 against 1000** (18 improved, 16 worsened; the interval includes 0).
- The ids of both lists are in the private `e1-paired.json`. They are left out here because the ids of the Spanish sets name their documents, which the es-multi and es-single aliases keep private (removed by the orchestrator before the first commit).
- **evaluation-hp1-200:** 750 and 1000 tie on hit@3 (15 improved, 15 worsened, mean difference 0). The lists for all sizes are in `e1-paired.json`.
- **es-single:** 1000 has the highest hit@3, so no size improves on it on average.

### 5.5 The hypothesis (500 against 1000)

On hit@3, 500 against 1000: evaluation-100 -0.165 (interval excludes 0, 500 worse); evaluation-hp1-200 -0.025, es-multi -0.042 and es-single -0.139 (within noise). On hit@1 it is +0.013 on evaluation-hp1-200 (single document, English) and 0 on es-multi (within noise). In this round 500 did not beat 1000 on any set with an interval that excludes 0. The hypothesis is neither confirmed nor refuted at the level of retrieval. RAG1's result was about answers judged by a human on one book, which this round does not measure.

## 6. Conclusion

On hit@3 against 1000, size 300 is worse in all four sets with an interval that excludes 0 (-0.097 to -0.194), 500 is worse on evaluation-100, 750 on es-multi, and 5000 on evaluation-hp1-200 and es-multi; no size beats 1000 on hit@3 with an interval above 0 in any set, and 2000 (+0.009 on es-multi, -0.025 to -0.031 elsewhere) and 750 on evaluation-hp1-200 (0) are within noise of 1000. 5000 gives the best hit@1 and hit@10 on evaluation-100 (intervals above 0) but the opposite on evaluation-hp1-200 and es-multi, and the top-3 context it would hand over is bounded by 35,000 to 40,000 characters (p50) against 8,000 to 9,000 for 1000. The data does not say anything about the quality of answers, the cost or latency of a longer context in the answer model, or whether a size-specific gain survives a second run.

## 7. Caveats

- **Single run** per configuration (repeat 1). No run-to-run variance was measured, so the bootstrap intervals describe the questions sampled, not the repeat noise of the system.
- **Retrieval only.** hit@k is not answer accuracy. A larger chunk makes a hit easier by construction (for example, the smaller document of evaluation-100 has 9 chunks at size 5000, so the top 3 cover a third of it), which is why the context-length bound is reported next to it. full@k and context recall are the closer proxies for what an answer model can use, and they were not tested against answers.
- **Small sets.** es-single has 36 answerable cases and only 3 two-passage cases; per-type numbers on small groups (also cross-reference, 11 cases) are within noise. Sets differ in size, language and number of documents, so their numbers are not comparable with each other.
- **Multiple comparisons.** 60 paired intervals are reported without adjustment.
- **Derived numbers.** The paired comparison, the context-characters upper bound and the per-index search times were computed by the orchestrator from `runs.jsonl`, not by the harness. They have not been reproduced by a second script.
- **Where the searches ran.** The searches ran from the orchestrator's shell, not from the experiment-runner, because the runner could not read its own background output (hook scope). The command was the same.
- **Shared Ollama.** The same Ollama also serves RAG Web's container, so latency can carry noise from it. Latency differences between sizes in the small es-single sweep (for example size 1000 slower than 750 at p50) are within that noise. No model reload was recorded; the digests did not change.
- **Aborted first attempt.** `20261212T052534Z-evaluation-100` exited with code 1 and measured nothing. The second upload of the sweep got HTTP 409 "maximum number of index builds in progress": the harness's upload step does not wait out a 409 the way its index step does, and its preflight does not check MAX_ACTIVE_INDEX_BUILDS_PER_USER (default 1). It was worked around by raising that cap to 10 in the development server's `.env`. The harness fix is a follow-up. The aborted run is not used in any number above.
- **Unmatched evidence.** One answerable case of evaluation-100 (`sherlock-irene-left-photo`) has evidence that is not in its document and was left out of recall, so evaluation-100 rests on 79 cases.
- **Context recall at the default** is read from the reference run; ctx@3,w1 from the wide run. They differ by at most one or two cases in the cells listed in section 4.1.
- **Owner's decisions pending.** D12 (HNSW) and any change to the default chunk size are the owner's; neither is made here.

## Corrections

### 2026-12-12, corrections to section 4.4, 4.6 and the shared-Ollama caveat

The original text above stays as written. Read it with these three corrections:

1. Section 4.6, bullet "The largest single document of the other sets, es-single": that is wrong, because evaluation-hp1-200 at size 300 (1,465 chunks) is larger than es-single (1,153 chunks). The figures themselves are right: es-single at size 300 (1 document, 1,153 chunks) had reference search p50 16.78 / p95 20.55 ms and wide-run search p50 21.17 / p95 23.81 ms. It is a third data point, not the largest.
2. Section 4.4, the sentence after the latency table ("The search part of es-multi is the time to search one document's index ... The summary does not report the wide run's figures here"): disregard it. The wide run's figures are in each `summary.json`; the table shows the reference run only.
3. Caveats, "Shared Ollama": "No model reload was recorded" should read "the harness does not track model reloads". The model digests did not change between the start and the end of each sweep.

### Note (orchestrator, 2026-12-12): the gap between context recall and ctx@3,w1

Checked in `runs.jsonl` for es-multi at 750, 1000, 2000 and 5000: the case missing from the reference run is the same one at every size, and the chunk holding its evidence scored 0.244, 0.232, 0.218 and 0.162 (wide run, ranks 3, 3, 1 and 3), below the default minimum score of 0.3, so the reference run dropped it. ctx@k,w is derived without the minimum score, so the gap is expected and the derivation is exact for what it measures. The other cells were not checked one by one.

## The analyst's reading and proposal (2026-12-12, appended by the orchestrator)

The analyst read this entry and the private summaries. What it adds to the entry above:

1. **Misses are ranking misses.** At size 1000, 88 of the 106 top-3 misses across the four sets (83%) have their evidence inside the top 30 (evaluation-100 20 of 25, evaluation-hp1-200 30 of 36, es-multi 33 of 38, es-single 5 of 7). Chunk size is not the lever: no size beats 1000 on paired hit@3 with an interval above 0.
2. **Context against `num_ctx` 8192.** The index builds give about 4.3 characters per embedding token in English and 3.3 to 3.6 in Spanish. The p50 upper bound at 1000 (8,000 to 9,000 characters) is about 2,100 to 2,800 tokens; at 5000 (35,000 to 40,000 characters) it is about 8,100 to 10,600 tokens, above the window before any prompt, so 5000 is not viable as a default at topK 3 whatever its recall.
3. **Top-1 scores and unanswerable questions.** At 1000 no unanswerable search of the four sets (119 questions) returned nothing at the default minimum score of 0.3; the only empty default search at 1000 (es-multi) was an answerable direct question. Top-1 score p50 of unanswerable questions is 0.518 / 0.623 / 0.531 / 0.598 against 0.611 / 0.693 / 0.588 / 0.627 for answerable ones (evaluation-100, evaluation-hp1-200, es-multi, es-single), and the unanswerable p95 is at or above the answerable p50 in three sets: a score threshold does not separate them.
4. **Paraphrase is not the weakest type everywhere.** In es-single at 1000, paraphrase hit@3 is 0.882 against 0.750 for direct (17 and 16 cases).
5. **D12, more context.** Extrapolated, not measured: the largest index the document cap allows (1,000,000 characters) is about 3,350 chunks at size 300, about 37 ms reference p50. An approximate index (HNSW) would break the harness's exact derivation of every topK, minimum score and window from the wide run, and pgvector filters after the HNSW scan, so a search restricted to one index can return fewer than topK rows unless iterative scans are used. Not measured: concurrent searches.

**Proposal, pending the owner's approval:** add the question-time retrieval mode `vector_query_instruction` (the question embedded as `Instruct: <one fixed task text>` plus `Query:` and the question, documents not re-indexed), and sweep it against raw `vector` at size 1000 on the four sets, with a same-day control run of `vector`. Primary metric: paired hit@3 at 1000, per set and pooled, with a bootstrap stratified by set. The instruction text is a prompt, so its exact wording is an evaluated value the owner approves before the sweep. Runners-up: topK 5 (hit@5 at 1000 is 4.2 to 8.8 points above hit@3, but the context grows to about 15,000 characters, which only answers can price: E2), reranking (the largest headroom, but a model download or an LLM pass), hybrid search and paragraph-aware chunking (migrations, and the evidence missing from the top 30 is only 2.3 to 6.3%).

## Decisions after the entry (2026-12-17, appended by the orchestrator)

- **D12:** the search stays exact, with no HNSW or IVFFlat index. The owner left the choice to the orchestrator, on the numbers of section 4.6 and the analyst's reading. See `docs/design.md` section 4.
- **The proposal:** approved by the owner as E1 round 2, with two wordings of the instruction measured as two arms against raw `vector` at size 1000: "Given a question about a document, retrieve the passages of the document that answer the question" and "Given a web search query, retrieve relevant passages that answer the query" (the model card's example). Both are fixed before the sweep.
