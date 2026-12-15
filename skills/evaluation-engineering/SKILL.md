---
name: evaluation-engineering
description: Use to design benchmarks, grade agent outputs or compare model and skill revisions. Distinguish deterministic fixture checks, skill selection and live task outcomes. Not for feature test suites; use testing-engineering.
---

# Evaluation Engineering

State the claim first. Discovery, successful execution, output quality, latency and cost require different observations. Select a baseline that isolates the change. Freeze input, fixture version, host, model, tool permissions, budget, scoring criteria and stopping rule.

## Construct a discriminating case

1. Use a real request with sanitized inputs. Include a nearby negative and a held-out variation. Define success from an observable result plus critical failures that veto promotion.
2. Keep graders and expected outputs outside the editable tree. Run a known good result and a plausible wrong result through the grader. For subjective quality, blind the comparison and write down what differentiates scores.
3. Use fresh workspaces and pair by task and trial. Counterbalance order where caching or load could bias results. For selection tests hide skill names. For execution tests invoke a specified revision and inspect its work.

Read [the paired grading example](references/paired-grading.md) for independent assertions, timeouts, missing runs and decision rules.

## Bound the claim

Use `devloop-skills benchmark --json` for offline framework checks. A host run invokes the configured provider and needs an appropriate scope and budget. Name the cases actually exercised. Record timeouts as failures under the stated budget. Separate unavailable infrastructure and incomplete pairs.

Report sample sizes, per-case changes, trial variation, critical failures and medians for comparable cost and timing observations. Reject a candidate with a critical regression even if the average improves. Archive the failing inputs and reproduction command.

Route failing skill benchmarks to `skill-evolution` and session-level issues to `retro`.
