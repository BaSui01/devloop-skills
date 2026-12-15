---
name: nodejs-typescript-engineering
description: Use when implementing or debugging Node.js and TypeScript services, CLIs, ESM modules, SQLite transactions, child-process orchestration, or Zod schema boundaries. For Go or Spring Boot use backend-engineering.
allowed-tools:
  - filesystem-read
  - filesystem-replace_edit
  - filesystem-write
  - grep-search
  - grep-find
  - lsp-diagnostics
  - terminal-execute
---

# Node.js & TypeScript Engineering

Keep ESM module boundaries explicit, validate untrusted inputs with Zod at the edge, and enforce transaction and subprocess safety across Windows, macOS, and Linux.

## Runtime & Module Boundaries

- **Explicit ESM specifiers**: Under `"type": "module"` and `NodeNext`, relative imports in TypeScript source must use `.js` extensions (for example `import { foo } from "./bar.js"`), never `.ts` or extensionless paths.
- **SQLite concurrency**: Wrap multi-step read-modify-write state transitions in `BEGIN IMMEDIATE` transactions (or `storage.transaction(...)`), enable `WAL` + `busy_timeout`, and never share unguarded connection handles across concurrent writers.
- **Subprocess safety**: Use `spawnSync` / `execFile` with explicit `argv` arrays and `windowsHide: true` instead of shell-interpolated `exec(\`...\${x}\`)`. Always bound `timeout` and `maxBuffer`.
- **Error hygiene**: Never swallow errors with empty `catch {}` blocks. Propagate typed errors, or record structured diagnostics/fallback state.

## Deterministic Probe & References

- Run [the Node/TS static probe](scripts/probe-ts-node.mjs) on changed directories to catch empty `catch {}` blocks, shell interpolation in `execSync`/`exec`, and `.ts` ESM import specifiers.
- Read [runtime patterns and counterexamples](references/runtime-and-patterns.md) for concrete Buggy vs Fixed examples of SQLite transactions, child processes, and Zod boundary parsing.

Verify TypeScript compilation (`tsc --noEmit` / `npm run build`) and targeted `node --test` suites via `testing-engineering` before completion. When failures occur, isolate with `diagnosing-bugs`, keep wire formats compatible via `api-contract-engineering`, design MCP tool servers via `mcp-agent-engineering`, and prepare clean commits with `git-pr-delivery`.
