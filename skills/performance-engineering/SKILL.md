---
name: performance-engineering
description: Use for a measured slowdown, load-test design or a comparison of performance-sensitive changes. Isolate the limiting resource and verify user-visible improvement. Not for SQL-only plan tuning; use database-engineering.
---

# Performance Engineering

Translate the symptom into one workload and a user-visible metric, such as p95 time until search results become usable at a specified arrival rate. Record data size and skew, build, hardware, concurrency, connection reuse, cache state and acceptable error rate. Use a bounded authorized target and the same success criteria for both revisions.

## Select the next measurement

| Observation | Distinguish | Check |
| --- | --- | --- |
| Tail grows with concurrency while CPU stays low | Pool queue versus slow dependency | Time waiting for a connection separately from query time |
| CPU rises with input size | Repeated work versus serialization | Profile a representative request and double the data size |
| Fast response but slow interaction | Network transfer versus main-thread or layout cost | Compare response end to the next usable frame |
| Throughput plateaus as latency rises | Service saturation versus generator saturation | Track offered, started and completed work, queues and generator utilization |

Capture a trace before changing one suspected bottleneck. If a fixed set of clients waits for each response, a slower server can receive less traffic. Compare actual offered load when modeling steady arrivals.

## Compare equivalent outcomes

Alternate baseline and candidate after equal warm-up. Separate cold and warm runs. Keep errors, timeouts, retries and sample counts beside latency. Check result equivalence, including empty and restricted data. Use per-run distributions or merged histograms, never an average of p95 values as a global percentile.

Example — if p50/p95 drops from 400 to 250 ms while timeouts rise from 0 to 8%, check whether the slowest requests disappeared from the latency sample. Withhold the speedup claim until the missing work is accounted for. Report variation and the first saturated resource, or explain why the comparison is inconclusive. Add a repeatable regression check for a confirmed cause.

Read [the performance checklist](references/checklist.md) before tuning hot paths. Route unexplained regressions to `diagnosing-bugs` and missing telemetry to `observability`.

Related practice — [Performance Optimization](https://github.com/addyosmani/agent-skills/blob/main/skills/performance-optimization/SKILL.md) on measuring and isolating bottlenecks.
