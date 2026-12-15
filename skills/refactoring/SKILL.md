---
name: refactoring
description: Use when changing internal structure while preserving observable behavior across callers or deployments. Separate changes to product rules from the mechanical migration. Not for cross-service boundary redesign; use architecture-engineering.
---

# Refactoring

Define the observation point before choosing a technique. Inspect callers with `devloop-skills impact <path>` where available. Check registration, reflection, generated bindings and configuration beyond static imports.

## Protect behavior

Record representative inputs and compare serialized results, ordering, error categories, cancellation and external effects. Use characterization tests at a public boundary. Flag a suspected legacy bug separately so preserving or fixing it is an explicit choice.

- **Local extraction** — move one calculation, keep the caller signature intact and compare edge cases. Run tests before renaming or reformatting surrounding code.
- **Multiple consumers** — introduce a narrow adapter around the current implementation. Switch one consumer to the adapter before implementing the replacement. Keep each intermediate state runnable.
- **Side effects** — compare decisions or recorded intents in isolation. Route real writes through one implementation. Never double-send a notification to compare its contents.

## Compare one slice

For a CSV exporter, replay an empty list, a quoted multiline field, duplicate timestamps and an interrupted download. Compare column order, escaping, line endings and the error seen by the caller. Sorting both outputs before comparison could conceal a real ordering regression. Normalize only values the contract leaves unspecified.

Stop moving callers on unexplained divergence. Restore routing for the affected slice and reduce the mismatch to a failing case. Remove the old path after finding no supported callers and verifying rollback requirements. Keep the adapter only if it still protects a meaningful boundary.

Read [the refactoring checklist](references/checklist.md) before moving callers or splitting modules. Verify behavioral baselines with `testing-engineering` and escalate structural boundary changes to `architecture-engineering`.

See [Martin Fowler on Branch by Abstraction](https://martinfowler.com/bliki/BranchByAbstraction.html) for incremental replacement.
