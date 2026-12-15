# MCP Tool & Agent Hook Patterns

## 1. Tool Schema & Idempotency

- **Buggy**: Accepting `args: any`, indexing `args.title` without checking presence, and appending to storage on every retry.
- **Fixed**: Parse with Zod/schema first, return `{ isError: true }` with actionable remediation on invalid input, and deduplicate mutating calls by `idempotencyKey`.

## 2. Stdio Transport Safety

- Never write debug logs to `stdout` in a stdio MCP server—`stdout` carries JSON-RPC frames; log diagnostics to `stderr` only.

## 3. Hook & Progressive Disclosure Hygiene

- Hooks (`PreInvocation`, `PreToolUse`, `Stop`) must emit valid JSON on `stdout` cleanly and fail closed or degrade explicitly without leaking raw secrets.
- Keep `SKILL.md` L1 `description` under ~500 chars with negative exclusions; offload heavy tables/runbooks to `references/`.
