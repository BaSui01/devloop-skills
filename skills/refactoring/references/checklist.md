# Refactoring Runbook

Use this checklist to keep structural changes strictly behavior-preserving.

## 1. Safety Baseline
- Identify existing characterization/integration tests covering the target module; add missing baseline tests *before* moving code.
- Separate pure mechanical refactoring commits/batches from product-rule changes.

## 2. Incremental Execution
1. Introduce the new structure/helper while keeping callers working.
2. Migrate callers in small, verifiable batches (`devloop-skills impact <file>` to find all references).
3. Run build, typecheck, and tests after each batch.
4. Remove dead code only after zero callers remain.
