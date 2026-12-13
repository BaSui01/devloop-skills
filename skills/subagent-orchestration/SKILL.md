---
name: subagent-orchestration
description: Use when permitted parallel research, independent implementation batches or a separate review would improve a task. Assign unique file owners and verify evidence across Snow App, Antigravity and Codex.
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

Snow App uses registered roles via `sub-agents-activate`, `sub-agents-continue` and `sub-agents-getResult`. Check `config-manage` scope `subAgents` first. A recommended JSON file alone does not register roles. Pass explicit acceptance items. Antigravity can use available roles or define a role from its Markdown brief through `define_subagent`, then `invoke_subagent`. Codex uses available native roles such as those in `.codex/agents/*.toml`. Confirm actual availability on each host.

## Assign and verify

1. The main agent owns planning, shared contracts, task state and integration. With an active task, use `devloop-skills task brief <role>` as the starting point. Pass the same revision, project guide, relevant rule and decision paths, design reference, frozen contract, goal, dependencies and budget to every participant.
2. Specify allowed paths, commands and working directory, acceptance IDs and expected observations. Isolate parallel writers in separate worktrees or host workspaces with disjoint paths. If writers overlap or cannot be isolated, serialize them. Coordinate changes to shared types before distributing work.
3. Require a single JSON summary for each implementation role. Replace every example value with actual results.

```json
{"status":"passed","files":["src/a.css"],"gates":[{"command":"npm test","exitCode":0}],"acceptance":[{"id":"a","verified":true,"evidence":"Measured the expected 12px gap at 1280px."}]}
```

Include all modified files, gate commands with real exit codes and all requested acceptance IDs. Use `failed` or `blocked` and explain missing evidence. Set `verified` to false for unsatisfied criteria. Preserve command output in the host transcript or an approved artifact for inspection.

4. Check each returned diff and artifact against the assigned scope and acceptance list. A well-formed receipt cannot establish relevance. Continue the same agent for missing work or take it over explicitly. Integrate isolated changes before the parent runs the final combined checks.
