---
name: performance-engineering
description: Use when investigating a measured slowdown or comparing performance-sensitive changes.
---

# Performance Engineering

1. Define a workload and target metric. Fix data volume, request mix, concurrency, hardware, build mode and cache state. Separate cold-start and steady-state runs.

2. Capture baseline latency distribution, throughput, errors and relevant resources. Trace a representative slow request to distinguish queueing, computation, storage and network time.

3. Change one plausible bottleneck at a time. Alternate baseline and candidate runs with the same warm-up and bounded load on an authorized test target. Verify output equivalence and error rates.

4. Report sample counts, variation, tail latency, resource costs and the first saturation point if observed. Flag inconclusive differences within measurement noise.
