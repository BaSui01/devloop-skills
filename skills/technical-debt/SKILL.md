---
name: technical-debt
description: Use to prioritize maintenance work from recurring defects, change friction or architecture drift. Produce evidence, a small intervention and a follow-up measure. Not for urgent production fixes; use diagnosing-bugs.
---

# Technical Debt

Compare similar modules over a stated history window. Follow moves, exclude generated and vendored files, separate mass formatting and sample the actual changes. Mark an incomplete history. Confirm a recurring cost before classifying a defect as debt.

## Attribute the cost

Classify the source as code, boundary, test, dependency, documentation or operational friction. Link a concrete consequence to a change or incident. Several files changing together can reflect normal feature work. Check whether the same rule had to be rediscovered or fixed in multiple places.

| Sample evidence | Interpretation | Smallest useful next action |
| --- | --- | --- |
| 40 edits, all generated snapshots | Churn alone is a weak signal | Inspect the generator and failed upgrades |
| 3 of 8 pricing changes repeated the same rounding fix | Two implementations carry one rule | Characterize the shared behavior and migrate one caller |
| One failed restore with no tested recovery path | Rare event with high impact | Rehearse restore on isolated data and measure time to recovery |

## Compare options

Estimate avoidable cost per occurrence, frequency, implementation effort and confidence separately. For example, two verified hours lost per week against eight hours of work suggests four weeks to break even only if the change removes all that cost. Include a partial-saving estimate. Escalate severe reliability or data risks separately.

For each priority item name the owner, evidence, uncertainty, reversible first change and reassessment point. Compare repeat fixes per relevant change over a similar subsequent window. Defer low-confidence cleanup until another occurrence supplies evidence.

Read [the technical debt checklist](references/checklist.md) when scoring cleanup candidates. Route approved cleanup batches to `refactoring` / `plan-execute` and record durable trade-offs with `decision-notes`.

See [Anthropic Tech Debt](https://github.com/anthropics/knowledge-work-plugins/blob/main/engineering/skills/tech-debt/SKILL.md) for categories and prioritization criteria.
