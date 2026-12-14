# Testing Engineering Runbook

Use this checklist when designing regression tests or auditing whether existing tests prove the fix.

## 1. Test Selection Strategy
- Prefer the **lowest layer that exercises the real contract** (pure unit test for domain logic; integration test with isolated DB/storage for persistence; browser test for layout/focus/DOM).
- Avoid mocking the exact unit or storage invariant you are trying to prove.

## 2. Red-Green Sensitivity Proof
1. **Reproduce first (Red)**: Run the new test against the unpatched behavior (or a targeted counterexample) to confirm it fails for the expected reason.
2. **Patch & Verify (Green)**: Apply the minimal fix and re-run the targeted test plus sibling suites.

## 3. High-Value Edge Cases
- **Boundaries**: `0`, `-1`, `max`, empty collections, off-by-one timestamps/timezones.
- **Idempotency**: Submit request A twice with the same key (expect 1 effect) + submit request B with a new key (expect 2nd effect).
- **Concurrency**: Trigger two competing operations at the boundary rather than using `sleep()`.
- **Error Paths**: Verify `400/401/403/404/409/422` without leaking internal stack traces or SQL constraint names.

## 4. Reporting Standard
State exact command(s), pass/fail counts, isolated vs. mocked boundaries, and any skipped environments.

## 5. Idempotency Counterexample (Buggy vs Fixed)
- **Buggy**: Setting a global `alreadyProcessed = true` flag makes replay A succeed, but silently blocks distinct operation B.
- **Fixed**: Key deduplication by `(principalId, operationId)` in persistent storage, asserting both replay A (1 effect) and fresh B (2nd effect).
