# Leaderboard

These are retrieval metrics (vector-only search on the raw question, evidence matched in the chunk text), not answer accuracy; numbers from different datasets are not comparable, so each dataset has its own table.

Ranked best first by hit@3 of the wide run (the default topK is 3); ties are ordered by the default configuration's context recall. "ctx@3,w1" is context@3 with neighbor window 1 from the wide run; "ctx recall (default)" is the reference run's (topK 3, minScore 0.3, window 1). "Default context chars p50" is a derived upper bound of what the default configuration hands to the answer model (distinct top-3 chunks plus their plus-or-minus 1 neighbors, times the chunk size). "p95 latency" is the total time of one reference-run search in ms. All rows: embedding model qwen3-embedding:0.6b, retrieval mode vector, no reranking, chunker RAG Web `chunkText`, single run. Accuracy, abstention accuracy and answer tokens: not measured (retrieval only), so mean tokens per question is only the question's embedding tokens, given in the table heading.

Superseded rows are marked, never removed. Nothing is superseded yet.

## evaluation-100 (100 cases, 80 answerable, 79 with evidence found; English; 2 documents; no judge, exact evidence match; mean 14.32 embedding tokens per question)

| Rank | Chunk size | hit@1 | hit@3 | hit@10 | ctx@3,w1 | ctx recall (default) | Default context chars p50 (upper bound) | p95 latency (ms) | Date | Entry |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 5000 | 0.570 | 0.759 | 0.962 | 0.937 | 0.937 | 35,000 | 53.35 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 2 | 1000 (baseline, current default) | 0.418 | 0.684 | 0.873 | 0.722 | 0.722 | 8,000 | 83.37 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 3 | 2000 | 0.430 | 0.658 | 0.911 | 0.747 | 0.747 | 16,000 | 57.84 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 4 | 750 | 0.430 | 0.608 | 0.759 | 0.709 | 0.709 | 6,750 | 93.06 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 5 | 300 | 0.316 | 0.544 | 0.684 | 0.582 | 0.582 | 2,700 | 99.97 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 6 | 500 | 0.367 | 0.519 | 0.772 | 0.595 | 0.595 | 4,500 | 98.37 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |

## evaluation-hp1-200 (200 cases, 160 answerable; English; 1 document; no judge, exact evidence match; mean 14.495 embedding tokens per question)

| Rank | Chunk size | hit@1 | hit@3 | hit@10 | ctx@3,w1 | ctx recall (default) | Default context chars p50 (upper bound) | p95 latency (ms) | Date | Entry |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 (tie) | 750 | 0.594 | 0.775 | 0.906 | 0.831 | 0.831 | 6,750 | 94.67 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 1 (tie) | 1000 (baseline, current default) | 0.594 | 0.775 | 0.906 | 0.825 | 0.825 | 9,000 | 78.92 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 3 | 500 | 0.606 | 0.750 | 0.906 | 0.813 | 0.813 | 4,500 | 95.23 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 4 | 2000 | 0.531 | 0.744 | 0.881 | 0.813 | 0.813 | 16,000 | 86.16 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 5 | 5000 | 0.413 | 0.675 | 0.806 | 0.744 | 0.738 | 40,000 | 73.83 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 6 | 300 | 0.531 | 0.669 | 0.819 | 0.688 | 0.688 | 2,700 | 105.61 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |

## es-multi (266 cases, 216 answerable; Spanish; 6 documents; typed; no judge, exact evidence match; mean 30.109 embedding tokens per question)

| Rank | Chunk size | hit@1 | hit@3 | hit@10 | ctx@3,w1 | ctx recall (default) | Default context chars p50 (upper bound) | p95 latency (ms) | Date | Entry |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 2000 | 0.630 | 0.833 | 0.940 | 0.866 | 0.861 | 14,000 | 63.86 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 2 | 1000 (baseline, current default) | 0.653 | 0.824 | 0.931 | 0.819 | 0.815 | 8,000 | 74.66 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 3 | 500 | 0.653 | 0.782 | 0.889 | 0.815 | 0.815 | 4,500 | 79.11 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 4 | 5000 | 0.514 | 0.769 | 0.921 | 0.843 | 0.833 | 35,000 | 76.88 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 5 | 750 | 0.630 | 0.759 | 0.894 | 0.801 | 0.796 | 6,000 | 82.43 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 6 | 300 | 0.606 | 0.727 | 0.824 | 0.750 | 0.750 | 2,700 | 84.09 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |

## es-single (45 cases, 36 answerable; Spanish; 1 document; typed; no judge, exact evidence match; mean 29.378 embedding tokens per question)

| Rank | Chunk size | hit@1 | hit@3 | hit@10 | ctx@3,w1 | ctx recall (default) | Default context chars p50 (upper bound) | p95 latency (ms) | Date | Entry |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 1000 (baseline, current default) | 0.556 | 0.806 | 0.917 | 0.806 | 0.806 | 9,000 | 87.96 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 2 | 2000 | 0.472 | 0.778 | 0.917 | 0.778 | 0.778 | 16,000 | 73.41 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 3 | 750 | 0.583 | 0.750 | 0.889 | 0.778 | 0.778 | 6,750 | 91.79 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 4 | 5000 | 0.556 | 0.694 | 0.806 | 0.833 | 0.833 | 35,000 | 72.13 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 5 | 500 | 0.472 | 0.667 | 0.861 | 0.667 | 0.667 | 4,500 | 81.06 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |
| 6 | 300 | 0.528 | 0.611 | 0.861 | 0.583 | 0.583 | 2,700 | 75.90 | 2026-12-12 | [E1 chunk sizes](2026-12-12-e1-chunk-sizes-vector.md) |

Differences between neighboring ranks are mostly within noise (see the entry for paired intervals); es-single has 36 answerable cases, so a rank there moves with one or two questions.

**Note (2026-12-12, appended by the orchestrator):** size 5000 at topK 3 hands the answer model about 8,100 to 10,600 tokens at p50 (upper bound), above `num_ctx` 8192 before any prompt, so its rows are not candidates for the default whatever their rank. See the analyst's reading at the end of the entry.
