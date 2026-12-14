# Continuous Learning Extraction Guide

Use this guide when converting repeated errors, user corrections, or non-obvious fixes into scoped lessons.

## 1. Qualification Gate (Avoid Noisy Rules)
Only promote a lesson when ALL of these hold:
- **Repeatable**: Observed across >= 2 independent incidents or verified by a regression test.
- **Specific Trigger**: Names the exact symptom, file/module pattern, or error signature.
- **Bounded Action**: Specifies a concrete check or fix, plus at least one counterexample where it does *not* apply.

## 2. Routing by Artifact Type
- **Project code/architecture invariant** → `devloop-skills memory add "<rule>" --kind rule --source <path>` or `decision-notes`.
- **Workflow / skill trigger / prompt defect** → `retro` → `skill-evolution` (update `SKILL.md` / `references/`).
- **One-off user preference** → Keep scoped to the current task unless confirmed as permanent.
