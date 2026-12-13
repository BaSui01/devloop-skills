---
name: project-conventions
description: Use before implementing or reviewing changes where local coding patterns, project wrappers, module boundaries or competing legacy examples affect the choice. For visual style use design-system.
---

# Project Conventions

Run `devloop-skills audit` to inspect actual dependencies and the optional .agents/rules/audit.json policy. Investigate warnings before making exceptions. Never silently add restrictive rules inferred from a small sample.

Read the nearest contributor rules and `.agents/rules/coding-conventions.md` if available. Verify each relevant convention in the target package before applying it.

- Compare the local formatter, lint or architecture checks with a current sibling implementation and its tests. Confirm the sibling is imported by an active route or exported package. Exclude fixtures, generated code, marked deprecations and superseded paths as defaults.
- Follow imports to the existing client, serializer, error translation, validation, localization and telemetry helpers. Reuse their public entry points. Look for checks that prohibit deep imports or direct access to another module's storage.
- Resolve disagreements using explicit project rules and current contracts, then the nearest maintained example. When examples differ by package, keep both styles local. Escalate only conflicts that affect the requested behavior or a binding boundary.
- Apply the same type, naming, file placement and test conventions as the chosen analogue. Format touched files only. Inspect the diff for unrelated churn, duplicate utilities and undocumented contract changes.

Return the reference path and symbol, reused abstractions, any necessary deviation and the results of applicable checks. Capture a durable exception in the project's existing decision record when warranted.
