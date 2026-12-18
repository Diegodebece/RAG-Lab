# Leaderboard

These are retrieval metrics (search on the question, evidence matched in the chunk text), not answer accuracy; numbers from different datasets are not comparable, so each dataset has its own table.

Ranked best first by hit@3 of the wide run (the default topK is 3); ties are ordered by the default configuration's context recall. "ctx@3,w1" is context@3 with neighbor window 1 from the wide run; "ctx recall (default)" is the reference run's (topK 3, minScore 0.3, window 1). "Default context chars p50" is a derived upper bound of what the default configuration hands to the answer model (distinct top-3 chunks plus their plus-or-minus 1 neighbors, times the chunk size); it was computed in round 1 only, so round 2 rows say "not measured". "p95 latency" is the total time of one reference-run search in ms; it carries machine noise between days (round 2's control ran about twice as slow as round 1's, on the same code path), so latency is comparable only between rows of the same entry. All rows: embedding model qwen3-embedding:0.6b, no reranking, chunker RAG Web `chunkText`, single run. Accuracy, abstention accuracy and answer tokens: not measured (retrieval only), so mean tokens per question is only the question's embedding tokens (given in the table heading for the raw question; the instructed modes add 23 tokens per question for `vector_query_instruction_document` and 19 for `vector_query_instruction_web_search`).

The "Retrieval mode" column says how the question was embedded. Round 1 rows (2026-12-12) are all `vector` (the raw question). Round 2 rows (2026-12-18) are at size 1000 only: the same-day `vector` control and the two instructed modes (abbreviated here to `document` and `web_search`, in full `vector_query_instruction_document` and `vector_query_instruction_web_search`). The round 2 control is a re-measurement of the round 1 size-1000 row, not a replacement; both stay. Round 2 outcome under its decision rule: `document` worse than the control, `web_search` no evidence of a gain; neither is a default candidate (see [E1 round 2](2026-12-18-e1-query-instruction.md)).

Superseded rows are marked, never removed. Nothing is superseded yet.

## evaluation-100 (100 cases, 80 answerable, 79 with evidence found; English; 2 documents; no judge, exact evidence match; mean 14.32 embedding tokens per question for `vector`)

| Rank | Retrieval mode | Chunk size | hit@1 | hit@3 | hit@10 | ctx@3,w1 | ctx recall (default) | Default context chars p50 (upper bound) | p95 latency (ms) | Date | Entry |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | vector | 5000 | 0.570 | 0.759 | 0.962 | 0.937 | 0.937 | 35,000 | 53.35 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 2 | vector (same-day control) | 1000 | 0.430 | 0.696 | 0.873 | 0.722 | 0.722 | not measured | 116.62 | 2026-12-18 | [E1 round 2](2026-12-18-e1-query-instruction.md) |
| 3 | vector | 1000 (baseline, current default) | 0.418 | 0.684 | 0.873 | 0.722 | 0.722 | 8,000 | 83.37 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 4 (tie) | web_search | 1000 | 0.456 | 0.671 | 0.848 | 0.722 | 0.722 | not measured | 199.4 | 2026-12-18 | [E1 round 2](2026-12-18-e1-query-instruction.md) |
| 4 (tie) | document | 1000 | 0.392 | 0.671 | 0.823 | 0.722 | 0.722 | not measured | 231.36 | 2026-12-18 | [E1 round 2](2026-12-18-e1-query-instruction.md) |
| 6 | vector | 2000 | 0.430 | 0.658 | 0.911 | 0.747 | 0.747 | 16,000 | 57.84 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 7 | vector | 750 | 0.430 | 0.608 | 0.759 | 0.709 | 0.709 | 6,750 | 93.06 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 8 | vector | 300 | 0.316 | 0.544 | 0.684 | 0.582 | 0.582 | 2,700 | 99.97 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 9 | vector | 500 | 0.367 | 0.519 | 0.772 | 0.595 | 0.595 | 4,500 | 98.37 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |

## evaluation-hp1-200 (200 cases, 160 answerable; English; 1 document; no judge, exact evidence match; mean 14.495 embedding tokens per question for `vector`)

| Rank | Retrieval mode | Chunk size | hit@1 | hit@3 | hit@10 | ctx@3,w1 | ctx recall (default) | Default context chars p50 (upper bound) | p95 latency (ms) | Date | Entry |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 (tie) | vector | 750 | 0.594 | 0.775 | 0.906 | 0.831 | 0.831 | 6,750 | 94.67 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 1 (tie) | vector | 1000 (baseline, current default) | 0.594 | 0.775 | 0.906 | 0.825 | 0.825 | 9,000 | 78.92 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 3 | vector (same-day control) | 1000 | 0.588 | 0.769 | 0.906 | 0.819 | 0.819 | not measured | 121.36 | 2026-12-18 | [E1 round 2](2026-12-18-e1-query-instruction.md) |
| 4 | web_search | 1000 | 0.588 | 0.763 | 0.906 | 0.813 | 0.813 | not measured | 208.21 | 2026-12-18 | [E1 round 2](2026-12-18-e1-query-instruction.md) |
| 5 | vector | 500 | 0.606 | 0.750 | 0.906 | 0.813 | 0.813 | 4,500 | 95.23 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 6 | vector | 2000 | 0.531 | 0.744 | 0.881 | 0.813 | 0.813 | 16,000 | 86.16 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 7 | document | 1000 | 0.525 | 0.731 | 0.875 | 0.781 | 0.781 | not measured | 227.17 | 2026-12-18 | [E1 round 2](2026-12-18-e1-query-instruction.md) |
| 8 | vector | 5000 | 0.413 | 0.675 | 0.806 | 0.744 | 0.738 | 40,000 | 73.83 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 9 | vector | 300 | 0.531 | 0.669 | 0.819 | 0.688 | 0.688 | 2,700 | 105.61 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |

## es-multi (266 cases, 216 answerable; Spanish; 6 documents; typed; no judge, exact evidence match; mean 30.109 embedding tokens per question for `vector`)

| Rank | Retrieval mode | Chunk size | hit@1 | hit@3 | hit@10 | ctx@3,w1 | ctx recall (default) | Default context chars p50 (upper bound) | p95 latency (ms) | Date | Entry |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | vector | 2000 | 0.630 | 0.833 | 0.940 | 0.866 | 0.861 | 14,000 | 63.86 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 2 | vector (same-day control) | 1000 | 0.639 | 0.824 | 0.931 | 0.829 | 0.824 | not measured | 228.92 | 2026-12-18 | [E1 round 2](2026-12-18-e1-query-instruction.md) |
| 3 | vector | 1000 (baseline, current default) | 0.653 | 0.824 | 0.931 | 0.819 | 0.815 | 8,000 | 74.66 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 4 | web_search | 1000 | 0.588 | 0.810 | 0.926 | 0.819 | 0.819 | not measured | 301.57 | 2026-12-18 | [E1 round 2](2026-12-18-e1-query-instruction.md) |
| 5 | vector | 500 | 0.653 | 0.782 | 0.889 | 0.815 | 0.815 | 4,500 | 79.11 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 6 | vector | 5000 | 0.514 | 0.769 | 0.921 | 0.843 | 0.833 | 35,000 | 76.88 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 7 | vector | 750 | 0.630 | 0.759 | 0.894 | 0.801 | 0.796 | 6,000 | 82.43 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 8 | document | 1000 | 0.537 | 0.741 | 0.917 | 0.778 | 0.778 | not measured | 330.08 | 2026-12-18 | [E1 round 2](2026-12-18-e1-query-instruction.md) |
| 9 | vector | 300 | 0.606 | 0.727 | 0.824 | 0.750 | 0.750 | 2,700 | 84.09 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |

## es-single (45 cases, 36 answerable; Spanish; 1 document; typed; no judge, exact evidence match; mean 29.378 embedding tokens per question for `vector`)

| Rank | Retrieval mode | Chunk size | hit@1 | hit@3 | hit@10 | ctx@3,w1 | ctx recall (default) | Default context chars p50 (upper bound) | p95 latency (ms) | Date | Entry |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | vector (same-day control) | 1000 | 0.528 | 0.833 | 0.917 | 0.833 | 0.833 | not measured | 239 | 2026-12-18 | [E1 round 2](2026-12-18-e1-query-instruction.md) |
| 2 (tie) | vector | 1000 (baseline, current default) | 0.556 | 0.806 | 0.917 | 0.806 | 0.806 | 9,000 | 87.96 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 2 (tie) | web_search | 1000 | 0.472 | 0.806 | 0.917 | 0.806 | 0.806 | not measured | 308.92 | 2026-12-18 | [E1 round 2](2026-12-18-e1-query-instruction.md) |
| 4 | document | 1000 | 0.528 | 0.806 | 0.917 | 0.778 | 0.778 | not measured | 348.2 | 2026-12-18 | [E1 round 2](2026-12-18-e1-query-instruction.md) |
| 5 | vector | 2000 | 0.472 | 0.778 | 0.917 | 0.778 | 0.778 | 16,000 | 73.41 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 6 | vector | 750 | 0.583 | 0.750 | 0.889 | 0.778 | 0.778 | 6,750 | 91.79 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 7 | vector | 5000 | 0.556 | 0.694 | 0.806 | 0.833 | 0.833 | 35,000 | 72.13 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 8 | vector | 500 | 0.472 | 0.667 | 0.861 | 0.667 | 0.667 | 4,500 | 81.06 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 9 | vector | 300 | 0.528 | 0.611 | 0.861 | 0.583 | 0.583 | 2,700 | 75.90 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |

Differences between neighboring ranks are mostly within noise (see the entries for paired intervals); es-single has 36 answerable cases, so a rank there moves with one or two questions. The control against round 1 (same configuration, two days apart) differs by 0 to 5 cases per set and metric, so rows 2 and 3 of evaluation-100 and es-multi, and the control and round 1 rows of the other sets, are the same configuration measured twice.

**Note (2026-12-12, appended by the orchestrator):** size 5000 at topK 3 hands the answer model about 8,100 to 10,600 tokens at p50 (upper bound), above `num_ctx` 8192 before any prompt, so its rows are not candidates for the default whatever their rank. See the analyst's reading at the end of the entry.
