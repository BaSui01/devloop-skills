---
name: product-understanding
description: Use when an ambiguous user request needs product outcomes, scope and acceptance scenarios. For established domain invariants use business-understanding. For evidence mapping use requirement-tracing.
---

# Product Understanding

Start from the actor, situation and desired outcome. Distinguish what the user explicitly requested, what the current product demonstrates and what remains an assumption. Follow a comparable flow from entry to persisted result and return visit. Check terminology against the active interface.

## Resolve ambiguity with a concrete example

“Let me export my results” could mean the visible page, the selected rows or every filtered match. Create a differentiating case with 84 matches, 20 visible rows and 3 selected. Inspect labels, sibling exports, limits and access rules. Identify which interpretation would change cost, permissions or the resulting file. Ask for the unresolved product choice only if evidence cannot settle it.

Once the intended scope is clear, turn it into testable scenarios. For a selection-only export, specify what happens if filters change, a selected item is removed or permission changes before download. Check the established policy before defining new behavior.

## Communicate the decision

- Describe the shortest useful journey and the observable sign of success. Include any required persisted effect.
- Identify the first moment where the user can get stuck. Define what they see, what is preserved, how to recover and what must never be exposed.
- State the explicit exclusions and remaining uncertainties. Separate the product promise from an implementation choice such as a background worker.

Use a short scenario for one outcome. For several independent criteria, pass the confirmed decisions to `requirement-tracing`. Continue work that is independent of an unresolved choice.

Read [the product understanding checklist](references/checklist.md) when framing ambiguous requests into actor/outcome/acceptance criteria.

See [Spec-Driven Development](https://github.com/addyosmani/agent-skills/blob/main/skills/spec-driven-development/SKILL.md) for objectives, boundaries and concrete success criteria.
