# Context Engineering & Attention Budgeting Guide

Apply these principles when context grows large, across multi-turn debugging, or when resuming across sessions.

## 1. Attention Budgeting (High-Signal, Smallest Token Set)
- Treat the context window like finite RAM: every irrelevant log line or full-file dump dilutes attention (**context rot**).
- Locate symbols first (`rg -n`), then read only the relevant slice (`StartLine`/`EndLine` under ~150 lines) instead of entire files.

## 2. Three Core Context Levers
1. **Compaction**: At phase boundaries or before context fills, compact decisions, changed files, and next steps into `handoff` or `.agents/notes/`.
2. **Tool-Result Clearing**: Do not paste massive raw JSON/logs into summaries or notes; extract only the failing assertion, exit code, and root cause.
3. **Structured External Memory**: Persist durable project rules via `devloop-skills memory add "..." --source <file>` and recheck stale entries with `devloop-skills verify`.

## 3. Subagent Context Isolation
- Delegate broad exploration or parallel independent batches to subagents so intermediate search noise stays out of the parent context.
- Return concise, file-linked synthesis to the parent agent.
