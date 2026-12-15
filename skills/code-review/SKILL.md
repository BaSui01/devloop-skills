---
name: code-review
description: Use to review a patch for introduced defects, compatibility breaks and missing verification. Trace reachable behavior, report actionable findings first and keep review-only requests read-only. Not for editing code or triaging build failures; use diagnosing-bugs.
---

# Code Review

## Establish the comparison

Identify the intended base and target. For a branch compare the merge base to its tip. For local work inspect staged, unstaged and relevant untracked files. Distinguish prior failures from changes introduced by this patch. Read the task and the changed tests first. Identify a promised outcome their assertions could miss.

## Follow a changed path

Trace the reachable caller, changed decision, durable effect and visible result. Choose the questions the change exposes.

| Change | Counterexample to try | Evidence that could dismiss it |
| --- | --- | --- |
| Retry after an error | The write committed but the reply timed out | A durable operation key deduplicates both the write and its effect |
| New cache | One caller warms a result reused by another scope | Identity covers every varying input and access is rechecked |
| New default | An older caller omits the field or sends zero | A boundary adapter preserves the previous meaning |
| New nested read | A list grows from one item to hundreds | Query counts remain bounded under representative data |

Also check whether unnecessary complexity obscures ownership or prevents independent verification. Connect performance claims to a workload and maintainability claims to a concrete consequence.

## Decide what to report

For each candidate, describe the smallest input, old result and new result. Inspect upstream guards, tests and any compensating action. Reproduce in isolation where possible. Drop disproved cases. Label unresolved hypotheses separately.

Lead with findings ordered by impact and likelihood. Cite the smallest useful changed location, trigger, consequence and repair direction. For example, “On a timeout after commit the retry creates a second shipment because the operation key is generated inside the loop. Allocate it once per shipment and test a lost response.” Distinguish optional improvements. If no findings survive, say so and identify the tests or paths still missing.

Read [the review checklist](references/checklist.md) when performing a multi-file, security-sensitive, or PR-level review, and run [the diff risk summarizer](scripts/summarize-diff-risk.mjs) to flag sensitive paths or leftover debug lines. Route confirmed defects back to `plan-execute` / `diagnosing-bugs` and recurring patterns to `continuous-learning`.

See [Addy Osmani’s review workflow](https://github.com/addyosmani/agent-skills/blob/main/skills/code-review-and-quality/SKILL.md) for review dimensions and severity.
