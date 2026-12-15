---
name: subagent-orchestration
description: Use when permitted parallel research, independent implementation batches or a separate review would improve a task. Assign unique file owners and verify evidence across Snow App, Antigravity and Codex. Skip for small coupled edits.
---

# Subagent Orchestration

Delegate only when the host permits it and parallel work has independent outputs. Keep a small coupled change, unresolved product decision or shared schema edit with the main agent. If a role is unavailable, apply its responsibilities in the main agent. Never assume tools or prior conversation are inherited.

## Choose the role

| ID | Responsibility | Output |
| --- | --- | --- |
| `researcher` | Read-only source investigation | Call chain, evidence locations and gaps |
| `architect` | Read-only boundary and compatibility review | Options, tradeoffs, ownership and sequencing |
| `designer` | Read-only design analysis | Active reference, reusable components, tokens and states |
| `implementer` | Scoped general changes | Implementation receipt |
| `backend-developer` | Scoped services and data changes | Implementation receipt including rejection cases |
| `frontend-developer` | Scoped client and UI changes | Implementation receipt and outstanding live checks |
| `browser-verifier` | Read-only live UI verification | Reproduction path, geometry, screenshots and runtime findings |
| `reviewer` | Independent read-only review | Severity-ranked findings, evidence gaps and verdict |

The installer configures Codex TOML roles, Snow CLI Markdown roles and hooks, and Antigravity Markdown roles. Run `devloop-skills activate --status --probe` for local discovery signals. Verify role availability with the current host. Snow App uses its own tool plugin and config-manage for roles and hooks. Never infer desktop activation from the Snow CLI. Use native delegation if available and the task allows it. In the CLI, `run --team auto` dispatches role-specific sessions in order and accepts explicit host assignments. Keep one writer active in a shared checkout.

## Check independence before dispatch

Draw the write set including generated clients, manifests, lockfiles, fixtures, caches and external state. Two modules can still contend for a database or a fixed port. Allocate unique fixtures and ports or serialize those checks. Give the parent the shared contract until it is stable. Use the [worker plan example](references/waves.md) for dependency waves and receipt review.

## Assign and verify

1. The main agent owns planning, shared contracts, task state and integration. With an active task, use `devloop-skills task brief <role>` as the starting point. Pass the same revision, project guide, relevant rule and decision paths, design reference, frozen contract, goal, dependencies and budget to every participant.
2. Specify allowed paths, commands and working directory, acceptance IDs and expected observations. Isolate parallel writers in separate worktrees or host workspaces with disjoint paths. If writers overlap or cannot be isolated, serialize them. Coordinate changes to shared types before distributing work.
3. Require a single JSON summary for each implementation role. Replace every example value with actual results.

```json
{"status":"passed","files":["src/a.css"],"gates":[{"command":"npm test","exitCode":0}],"acceptance":[{"id":"a","verified":true,"evidence":"Measured the expected 12px gap at 1280px."}]}
```

Include all modified files, gate commands with real exit codes and all requested acceptance IDs. Use `failed` or `blocked` and explain missing evidence. Set `verified` to false for unsatisfied criteria. Preserve command output in the host transcript or an approved artifact for inspection.

4. Check each returned diff and artifact against the assigned scope and acceptance list. A well-formed receipt cannot establish relevance. Continue the same agent for missing work or take it over explicitly. Integrate isolated changes before the parent runs the final combined checks.

For independent writes, prepare an explicit JSON worker plan and preview `devloop-skills parallel --plan jobs.json --host codex --jobs 2 --dry-run`. Require disjoint paths and an integrated validation command. Each wave uses isolated sources and promotes only after verification. The CLI host snow-cli and the Snow App plugin are separate.

Route parent integration/checks back to `plan-execute` / `autonomous-development` and context isolation to `context-management`.
