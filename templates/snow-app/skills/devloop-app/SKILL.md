---
name: devloop-app
description: Use inside Snow App for DevLoop project context, picking up a pending CLI task, and configuring project-specific roles.
enable: true
---

Use toolSearch-discover for the DevLoop plugin. Use its returned public tool names.
Check project_analyze and task_resume before editing. Confirm the returned root matches the open project.
Read project_context, business_trace, project_impact and design_inspect as needed. Use task_dispatch for role briefs.
Work within assigned files, use the desktop's native sub-agents-activate for independent work and return evidence.
Use verification_run with a registered check. If the server is read-only, run the authorized check via the project terminal.

For requested desktop registration use config-manage list/get for the current project first.
Read .snow/devloop-app/setup.json for roles and devloop-skills snow-app setup --json for hook definitions.
Merge project-specific scope=subAgents and scope=hooks with action=set. Preserve existing settings, use only available tool IDs,
then read back each entry with action=get. Never write SQLite files directly. Desktop activation is separate from Snow CLI.

## Closed-loop skill routing in Snow App
- Multi-step implementation: pair `task_dispatch` with `autonomous-development` / `plan-execute`.
- Bugs or regressions: route to `diagnosing-bugs` and run `verification_run`.
- Pre-completion gate: run `review_changes` (`code-review`) and `testing-engineering`.
- Post-task feedback: persist lessons via `memory_record` (`continuous-learning`), `retro`, or `handoff`.
