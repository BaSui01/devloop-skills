---
name: skill-evolution
description: Use when improving an existing skill after misrouting, missing guidance, excessive context or regressions. Compare the maintained revision with a focused candidate and verify installed resources. Not for installing external skills; use skill-install.
---

# Skill Evolution

Locate the maintained directory, installed copies or symlinks and the failing task. Record the revision, host, available tools, observed result and intended behavior. Preserve local edits and the previous version.

## Diagnose the failure before editing

| Observation | Check first | Smallest useful change |
| --- | --- | --- |
| Matching request never selects the skill | Discovery scope, duplicate names and rendered description | Clarify the trigger and its closest exclusion |
| Right skill, wrong decision | Identify the first missing fact or ambiguous instruction | Add a counterexample and a decision rule |
| Works in checkout only | Inspect the distributed tree and resolve relative links from the installed skill | Package the missing resource or fix the reference |
| Too much context for simple tasks | Identify conditional procedures loaded on every run | Move the specialized procedure to a linked guide |

When using community material, compare the original procedure, its assumptions and the failure being solved. Attribute the source near the adapted decision. Check licensing before redistributing third-party material. Preserve host tools, current permissions and local conventions. A matching name alone cannot establish provenance.

## Compare and promote

Use [the trial examples](references/trials.md) for an activation test, a historical failure and a withheld variation. Run both versions against identical fixtures in separate workspaces, using `evaluation-engineering` for repeatable grading. Inspect tool use, side effects and results. Keep selection accuracy separate from quality after activation. If a live host is unavailable, identify precisely which offline properties were verified.

Report differences, regressions, cost and open cases. Promote only within scope, retain a rollback route and check the delivered metadata and resources, then re-sync updated skills to hosts with `skill-install`. If results deteriorate, restore only managed changes and preserve user edits.

See [Agent Skills authoring practice](https://agentskills.io/skill-creation/best-practices) for progressive disclosure and focused instructions.
