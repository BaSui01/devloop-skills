---
name: mcp-agent-engineering
description: Use when building or auditing MCP servers, tool schemas, agent hooks, or progressive-disclosure SKILL.md modules. Separate read-only vs writable tools and validate inputs strictly. Not for general Node CLI code; use nodejs-typescript-engineering.
allowed-tools:
  - filesystem-read
  - filesystem-replace_edit
  - filesystem-write
  - grep-search
  - grep-find
  - lsp-diagnostics
  - terminal-execute
---

# MCP & Agent Engineering

Design agent tools and skills around tight context budgets, strict schema validation, read/write capability gating, and deterministic failure reporting.

## Tool & Hook Design Rules

- **Strict input boundaries**: Validate every MCP tool argument with Zod or JSON Schema (`additionalProperties: false` where appropriate) and return structured `{ isError: true, content: [...] }` errors instead of crashing the stdio transport.
- **Read-only vs write gating**: Keep read/inspect tools side-effect-free and expose mutating tools only behind explicit write opt-ins (such as `--allow-write` or host confirmation).
- **Idempotent mutations**: Support operation or idempotency keys on state-changing tool calls so model retries do not duplicate records or side effects.
- **Progressive skill context**: Keep `SKILL.md` descriptions crisp with explicit exclusion clauses, keep bodies concise under 500 lines, and push checklists/scripts into `references/` and `scripts/`.

## Deterministic Probe & References

- Run [the MCP & skill schema probe](scripts/check-mcp-schema.mjs) on MCP server directories or `SKILL.md` folders to flag unvalidated handlers, missing error returns, or oversized skill context.
- Read [MCP tool and hook patterns](references/mcp-patterns.md) for stdio framing, hook JSON contracts, and `SKILL.md` L1/L2/L3 layout examples.

Verify protocol behavior end-to-end with `testing-engineering` and `nodejs-typescript-engineering`, keep wire schemas compatible via `api-contract-engineering`, and refine failing skill triggers with `skill-evolution` and `evaluation-engineering`.
