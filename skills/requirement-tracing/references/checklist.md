# Requirement Tracing Runbook

Use this checklist when auditing multi-criterion deliverables before reporting completion.

## 1. Criterion-to-Evidence Table
Map every requested requirement to:
1. **Implementation**: Exact file path and symbol.
2. **Verification**: Exact command or browser check executed after the last edit.
3. **Status**: `verified` | `blocked (reason)` | `excluded (explicitly out of scope)`.

## 2. Anti-False-Completion Checks
- Never mark a requirement `verified` based on code inspection alone when a runnable check exists.
- Call out unverified paths, skipped environments, and remaining limitations explicitly.
