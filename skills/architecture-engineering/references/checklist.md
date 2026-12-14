# Architecture Engineering Runbook

Use this checklist when deciding module boundaries, reversing dependencies, or planning cross-module refactors.

## 1. Dependency & Impact Mapping
- Run `devloop-skills graph`, `devloop-skills impact <path>`, and `devloop-skills audit` to inspect current edges and policy violations.
- Trace one end-to-end call path from entry point → validation → domain rule → storage commit → side effects.

## 2. Boundary Smells to Eliminate
- **Split Invariants**: Multiple callers validating and mutating the same resource separately → unify into one atomic owner operation.
- **Leaky Abstractions**: Callers knowing internal table schemas, retry rules, or cache keys → encapsulate behind a narrow interface.
- **Circular Dependencies**: Domain importing infrastructure → invert with a port/interface owned by the domain.

## 3. Safe Migration Plan
1. Introduce the new owner operation while keeping the legacy path working.
2. Migrate callers batch-by-batch (verify each batch independently).
3. Check background jobs/webhooks/tests for hidden callers before deleting the legacy path.
4. Document the ownership decision and allowed dependency direction with `decision-notes`.
