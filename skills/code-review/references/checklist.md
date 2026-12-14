# Code Review Runbook

Use this checklist when reviewing a non-trivial patch, PR, or multi-file change.

## 1. Diff & Scope Triage
- Run `git status` and `git diff --stat` (or `git diff <base>...HEAD`) to isolate the exact changed surface.
- Confirm every modified file belongs to the task's stated scope; flag unrelated edits or leftover debug code.

## 2. Correctness & Edge-Case Matrix
- **Null / Empty / Zero**: What happens on `null`, `undefined`, `""`, `0`, `[]`, or `{}`?
- **Concurrency & Idempotency**: Can a retry, double-click, or parallel worker duplicate a write or corrupt state?
- **Error Handling & Rollback**: Are errors swallowed, or do partial failures leave dirty DB/file state?
- **Resource & Query Bounds**: Are loops, queries, or payloads bounded (pagination, limits, timeouts)?

## 3. Security & Contract Check
- Are auth, tenant isolation, and input validation enforced on the server/owner side (not only UI)?
- Do changed API responses, event payloads, or CLI outputs preserve backward compatibility for existing consumers?

## 4. Verification Evidence Check
- Confirm tests/linters/builds actually ran **after** the final edit (not stale pre-edit logs).
- Check that tests assert observable behavior rather than tautological mocks.

## 5. Finding Output Format
Order findings by **Severity (High → Medium → Low)**:
1. **Location**: `<file>:<line>`
2. **Trigger & Consequence**: Exact input/condition and what breaks.
3. **Fix Direction**: Smallest concrete repair and how to verify it.
