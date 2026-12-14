# Performance Engineering Runbook

Use this checklist before and after optimizing latency, throughput, memory, or bundle size.

## 1. Measure First (Baseline)
- Capture a reproducible baseline (p50/p95 latency, query count, heap snapshot, or bundle size) under representative data.
- Identify the actual bottleneck (CPU, I/O, N+1 DB queries, lock contention, or main-thread rendering) before editing code.

## 2. Verify After (Same Workload)
- Re-measure on the exact same dataset/environment and compare before vs. after numbers.
- Confirm correctness, cache invalidation, and memory bounds did not regress.
