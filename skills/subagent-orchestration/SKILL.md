---
name: subagent-orchestration
description: Use when a task benefits from parallel or specialized subagents (multi-module research, disjoint implementation batches, simultaneous backend/frontend/browser verification, or independent diff review). Enforces unique file ownership, self-contained briefs, and evidence-gated acceptance across Snow App, Antigravity, and Codex.
enable: true
allowed-tools:
  - filesystem-read
  - sub-agents-activate
  - sub-agents-continue
  - sub-agents-getResult
  - todo-todo-manage
---

# Subagent Orchestration

Goal: multiply throughput on genuinely independent work without merge conflicts, context drift, or unverified "done" claims.

## When to Parallelize vs Stay Serial

- **Delegate / Parallelize** when:
  - Read-only research spans 2+ independent modules, logs, or external docs.
  - Implementation batches have **disjoint file ownership** and independent verification gates.
  - Verification splits cleanly (e.g., backend tests + frontend build + live browser check).
- **Stay Serial** in the main agent when:
  - Decisions are still open (`grilling` first), the change touches 1–2 tightly coupled files, or batches share a contract/schema being actively edited.

## Native Subagent Mapping

| Platform | Native Mechanism | Isolation & Roles |
| --- | --- | --- |
| **Snow App** | `sub-agents-activate` / `sub-agents-continue` / `sub-agents-getResult` | Built-in fallback is `agent_general` (`["*"]`). Specialized subagents (`researcher`, `implementer`, `browser-verifier`, `reviewer` in `templates/snow-agents/subagents.json`) are stored in Snow App's SQLite DB via `config-manage` (`scope=subAgents`, explicit `toolsJson` with `filesystem-read` or `grep-search`). Always pass `acceptance` items for `onSubAgentComplete`. |
| **Antigravity** | `define_subagent` / `invoke_subagent` / `send_message` / `swarm` | Built-in `research` (read-only), `browser` (UI/MCP), `self`, plus custom roles via `define_subagent`. Use `Workspace: "share"` or `"branch"` for parallel writers; `"inherit"` for readers/verifiers. |
| **Codex** | Native `.toml` subagents (`~/.codex/agents/<name>.toml` or `.codex/agents/<name>.toml`) & parallel `codex exec` in `git worktree` | Synced from `templates/codex-agents/*.toml` (`researcher`, `implementer`, `browser-verifier`, `reviewer`). Each worker runs with explicit `AGENTS.md` + verification gate. |

## Mandatory Dispatch Contract

Every subagent prompt starts fresh and cannot see the parent conversation. Include all 5 fields:
1. **Role & Goal**: exact outcome expected.
2. **Owned Scope**: exact files/directories allowed to read or edit (disjoint across parallel writers).
3. **Context**: relevant contracts, note/bug paths, and constraints.
4. **Gate Commands**: exact build/lint/test/browser checks the subagent must run.
5. **Acceptance Receipt**: require changed file paths, exact command exit status/output, and verified acceptance items.

## Parent Verification Rules

- Never edit a shared contract file (`package.json`, `openapi.json`, shared types) in parallel across two subagents.
- Never accept a summary that lacks file paths and gate output; continue the same subagent to finish missing verification instead of spawning a duplicate.
- Land/merge isolated worktree/branch changes before running the final integrated build & test gate in the parent workspace.
