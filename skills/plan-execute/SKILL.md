---
name: plan-execute
description: Use to split an agreed feature or refactor into independently verifiable batches with explicit dependencies and file ownership. Run the project's checks per batch. For open product choices use grilling first. Skip isolated one-line fixes.
---

# Plan Execution

## Freeze the batches

Identify the requested outcome and acceptance criteria. Use project evidence for routine implementation choices. Pause only the part dependent on unresolved product decisions. Respect the selected execution mode in `autonomous-development`.

Keep the plan in the host task tracker or an existing proposal. When a durable decision is warranted, use `decision-notes` to add `## Execution batches` to the proposed note. Keep mechanical changes lightweight.

| Batch | Goal | Files | Gate | Depends on | Status |
| --- | --- | --- | --- | --- | --- |
| B1 | One observable result | Owned paths | Working directory and checks | Prior outputs | pending |

Prefer one independently testable vertical slice per batch. For each batch identify what would invalidate the result or block the next step. Create a native todo item per batch if available. Only the parent agent advances shared state.

## Check the dependency graph

For example, when adding CSV export, first produce one correctly escaped row through the real route. Freeze column order and the denial response. The worker and client can then use that contract independently if their files and fixtures are disjoint. Verify cancellation and empty data after integration.

A batch is too broad when a failure cannot be attributed to one outcome. A batch is too narrow when its only proof is that a new type exists. If a downstream case changes the frozen schema, reopen the contract row, mark affected client and worker checks stale, and keep unrelated evidence. Recompute the remaining budget before starting another attempt.

Use [Addy Osmani's task breakdown](https://github.com/addyosmani/agent-skills/blob/main/skills/planning-and-task-breakdown/SKILL.md) for vertical slices and [Superpowers execution](https://github.com/obra/superpowers/blob/main/skills/executing-plans/SKILL.md) for checkpoints.

## Execute and verify

1. Mark the batch `in-progress`. Read the real entry point and its callers. Match the current module using `project-conventions`, and route specialist implementation by stack (`architecture-engineering` for boundary/module design, `api-contract-engineering` for HTTP/RPC schemas, `backend-engineering` for services/data, `react-typescript-engineering` and `modern-web-guidance` for web UI). For rendered work, select the design reference before editing. Inspect workspace status to preserve unrelated changes.
2. Keep dependent batches serial. Use `subagent-orchestration` for permitted independent work. Include the batch row, shared context, allowed files, constraints, commands and acceptance IDs. Review scope and evidence before integrating each change. Never assign an evolving contract to multiple writers.
3. After the final edit, check diagnostics, affected lint, type checks, focused tests (`testing-engineering`) and build targets as applicable. Read project scripts, Makefile, CI and contributor instructions before choosing commands. Use `devloop-skills task check --gate <name> -- <program> [args...]` for tracked checks from the parent. Review actual command output.
4. Exercise the affected runtime. Rebuild native modules before testing a restarted process. For renderer changes use `ui-verification` and `browser-devtools-debugging` with screenshots and measured geometry. Verify API effects and rejection paths using isolated data, and apply `security-engineering`, `performance-engineering` or `observability` when touching auth, hot paths or telemetry.
5. On failure set the batch to `failed`, leave dependent rows `pending` and use `diagnosing-bugs` to confirm the cause before retrying within budget. Never hide a failure with a destructive reset. Keep missing prerequisites or unavailable checks explicit.
6. Mark the batch `done` only after its criteria pass. Record concise evidence in the tracker and update the note row if present. Avoid copying command logs into product docs.

## Finish

- Integrate all batches and run the applicable combined build, tests, `code-review`, `documentation-engineering` (when docs/contracts changed) and `release-engineering` (when shipping). Record intentional deferrals with `technical-debt`. If decisions changed, move the settled proposal to `implemented`, preserving the class and date. Fold the batch table into `## Consequences` and run the repository's note validator or `node <skill-path>/scripts/verify-notes.mjs` from the project root.
- For tracked tasks, return to `autonomous-development` for current evidence, final approval when required by mode and completion. Respect the user's actual authorization for Git operations and publication. Never infer permission from a passing test.
- Report completed behavior, checks, outstanding risks and the first blocked item. If interrupted, use `handoff` with the tracked goal, note path, worktree and next batch.
