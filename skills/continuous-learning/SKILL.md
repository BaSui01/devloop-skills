---
name: continuous-learning
description: Use to extract a reusable lesson from verified task history, repeated corrections or recoveries. Keep project observations scoped and distinguish candidates from approved guidance. Do not use to rewrite skills directly; use skill-evolution.
---

# Continuous Learning

Read the correction in context. With DevLoop history, inspect `devloop-skills learn mine` and `devloop-skills learn list` as appropriate for the task. A repeated digest groups similar symptoms. Inspect independent incidents, the actual fix and the successful rerun before inferring a common cause.

## Extract one candidate

Record a trigger, a bounded action, the evidence linking them and a counterexample. Distinguish repeated retries within one failure from separate occurrences. Check whether an environment change, fixture reset or timing difference explains the recovery. For a successful shortcut, compare a similar task that omitted it.

For example, “always clear caches” is too broad. If two generated client builds failed against stale schema files and both passed after regeneration, check the generator input hash when that mismatch appears again. A network timeout with the same exit code needs a different response.

## Review the scope

Search `devloop-skills memory search <term>` for existing guidance and conflicts. For an authorized project learning task use `devloop-skills learn suggest "<condition and prevention>" --module <dir> --source <file>` with reviewed local paths. For a read-only review, return the candidate in the report. Keep credentials, private prompts and raw logs out of lessons.

Retain project scope unless evidence supports a broader rule. Check the source still applies before promotion. Track future comparable outcomes, including counterexamples. Narrow, supersede or retire guidance when evidence changes. A one-time instruction applies to its original task unless the user makes it a lasting preference. Record durable architecture or policy takeaways with `decision-notes`, and route workflow or skill-routing defects to `retro` and `skill-evolution`.

Read [the extraction guide](references/extraction-guide.md) before promoting a candidate lesson into project memory or skill updates.

See [ECC Continuous Learning v2](https://github.com/affaan-m/ecc/blob/main/skills/continuous-learning-v2/SKILL.md) for small, independently reviewable observations and project scope.
