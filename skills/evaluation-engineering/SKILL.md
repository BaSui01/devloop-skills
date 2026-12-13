---
name: evaluation-engineering
description: Use when building benchmarks or comparing agent versions. Separate offline checks from live provider runs.
---

# Evaluation Engineering

1. Freeze the task, fixtures, scoring rules, model revision, environment, tools and per-run limits. Define a decisive failure such as missing tenant isolation separately from cost or speed.

2. Run `devloop-skills benchmark --json` for local coverage. For a live comparison use the same authorized host and budget in fresh workspaces. Keep the grader and holdout fixtures outside the editable tree. Check that a deliberately incorrect solution fails.

3. Pair results by task and repeat stochastic trials. Report per-case changes, failures, sample sizes, medians and unavailable metrics. Keep timeouts in the denominator. Treat a changed model or incomplete pair as inconclusive.

4. Reject critical regressions even if the mean improves. Save the baseline revision, reproduction command and losing cases for review.
