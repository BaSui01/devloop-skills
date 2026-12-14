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

## Resolve conflicting examples

Suppose the global guide recommends a shared HTTP client while several nearby files call the transport directly. Check which files ship, whether those direct calls implement the client itself, and which helpers inject tenant scope, translate errors and propagate cancellation. Trace an invalid request and a cancelled one through both paths. An apparent shortcut may drop required behavior.

| Signal | Interpretation |
| --- | --- |
| A maintained public export with package checks and active callers | Start here and exercise the consumer contract |
| A test override or an example behind a retired flag | Useful for history, weak precedent for production code |
| Generated code disagrees with the formatter | Check the generator and excluded paths before formatting |
| Two supported packages deliberately differ | Follow the target package and document only necessary cross-package exceptions |

See [ECC Coding Standards](https://github.com/affaan-m/ecc/blob/main/skills/coding-standards/SKILL.md) for explicit scope, naming and reuse considerations.

Return the reference path and symbol, reused abstractions, any necessary deviation and the results of applicable checks. Capture a durable exception in the project's existing decision record when warranted.

Read [the conventions checklist](references/checklist.md) before writing code in an existing module.
