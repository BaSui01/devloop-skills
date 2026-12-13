# Working across agents

DevLoop shares project knowledge and task state across Codex, Snow App and Antigravity. The host provides model access, editing tools, user interaction and browser tools. The CLI manages local files and explicit checks. Install the package or run these examples via `npx devloop-skills@latest` in place of `devloop-skills`.

## Set up a project

```sh
devloop-skills init --dry-run
devloop-skills init
devloop-skills doctor
devloop-skills verify
```

`init` runs the project installer non-interactively. The default is the full set of 19 skills. `install` also supports global installation. Direct `sync-skills.mjs` use requires explicit `--with-rules`, `--with-hooks` and `--with-agents`. Use `--mode copy` for portable checkouts. A minimal or custom skill selection may require the host to perform missing steps directly.

| Host | Project-level integration | Run an agent |
| --- | --- | --- |
| Codex | AGENTS.md, .agents/skills, .codex/agents/*.toml | `--host codex` uses `codex exec` with workspace writes |
| Antigravity | AGENTS.md, .agents/skills, .agents/rules, .agents/devloop-roles | `--host antigravity` uses `agy --print`. Use the role briefs to define available native subagents. |
| Snow App | .snow/ROLE.md, .snow/skills, .snow/hooks, .snow/subagents.recommended.json | `--host snow` uses `snow --ask`. Import the role entries with config-manage scope=subAgents and activate hooks separately. |

Refresh the host session after installation. `doctor` reports files and local setup signals. Confirm role discovery and permissions inside the host. Each writer has a scope. The parent handles shared contracts, assigns disjoint work, integrates changes and repeats the combined checks. If a role is unavailable, its brief can guide the main agent directly.

## Build and refresh project knowledge

- `analyze` and `refresh` scan supported source files and configuration. They hash complete files, reuse unchanged extractions and read the first 256 KiB per file for evidence. Generated documentation identifies paths and lines. Review candidate commands before running them. Scanning never executes them.
- `design` refreshes the same snapshot and displays components, theme values and candidate screens. Compare the live reference with the new UI using the same viewport, data, theme and interactions. Verify loading, empty, error, restricted and success states.
- `verify` exits 1 if the index is missing, sources have changed or a managed document differs. Use `--json` for structured output. Use `--dry-run` on an analysis command to preview writes.
- Keep local rules in .agents/rules/project-guide.md outside the generated markers. DevLoop preserves wholly handwritten guides. The other rules cover architecture, coding conventions and design. The .agents/knowledge directory contains the project map, module index, API, glossary and domain candidates. Verify identifiers against current definitions, callers and tests. Code heuristics cannot infer product intent.
- Generated reports and the .agents/state/context-index.json cache contain identifiers from the repository. Review them before sharing. The scanner excludes hidden directories, dependency and output trees and sensitive filenames. Use .devloopignore for additional exclusions. Common basename, relative path, directory, `*`, `**`, `?` and negated patterns are supported. A skipped directory is never traversed. This is a subset of gitignore syntax.

## Run one goal

```sh
devloop-skills run "Add a filter to the existing orders screen" --host codex --budget 3 --scope src --accept "Reset pagination after a filter change" -- npm test
devloop-skills task status
```

The host receives a scoped brief and the location of project evidence. It returns a final JSON line with an observation per criterion, or a blocker. The parent checks the explicitly supplied program, records its exit status and a bounded output excerpt, and feeds failures back for diagnosis before retrying. The default budget allows three check attempts. `--timeout` controls the time limit per model invocation in seconds. The default is 600. Check processes have a separate timeout of 300 seconds. The host controls its own model budget and filesystem permissions.

If interrupted, inspect `task status` and use `run --resume --host snow -- npm test` for the same working or failed task. Always specify the check again. The command must match the previous gate. If the task is already verified, inspect its evidence and complete it through the task interface. The driver stops when a check input named on the command line changes, the host cannot supply a valid result, or the budget is exhausted. Review the actual diff, indirect test dependencies and outcomes. A passing test only proves what it checks.

## Work through a queue in a host

```sh
devloop-skills task start "Implement search" --mode continuous --budget 5 --scope src --require screen --accept "Clear resets page"
devloop-skills task add "Review error states" --mode assisted
devloop-skills task brief designer
devloop-skills task brief frontend-developer
devloop-skills task check --gate unit -- npm test
devloop-skills task receipt screen --evidence .agents/state/search.png
devloop-skills task complete --evidence "Clear returned to page 1 and preserved the selected tenant"
devloop-skills task status
```

Create and inspect the screenshot with the host browser before attaching it. Record real observations. For a failed command use `task retry --reason "verified cause"` after diagnosis, then repair and repeat the same command. Use `task extend --budget 2` for authorized additional attempts, or `task cancel --reason "reason"` to stop. Changed files invalidate previous checks, including other gates. Check artifacts are bound by content. Store them inside .agents/state to avoid affecting source checks.

| Mode | Initial action | After checks |
| --- | --- | --- |
| manual | Record the user's decision with task approve | Record final approval and complete |
| assisted | Record the user's decision with task approve | Complete with evidence |
| autonomous | Work within the authorized goal | Complete with evidence |
| continuous | Supply a finite budget | Complete and advance to the next queued task respecting its mode |

For queued goals sharing a check, use `devloop-skills run --resume --queue 3 --host codex -- npm test`. The driver processes at most three continuous tasks. It stops before a task in another mode. Each goal keeps its own attempt budget. A host session or runner must remain active to work through the queue.

Use `task resume` when returning to the same checkout. The parent owns .agents/state/current-task.json and verification.json. Check results contain short output excerpts. Keep secrets out of commands, evidence and logs. Make lasting decisions in .agents/notes, then validate them with the decision-notes skill. Keep unfinished items and the next action in a handoff.

## Reproduce the integration test

Run `node scripts/evaluate-host.mjs codex`, `node scripts/evaluate-host.mjs snow` or `node scripts/evaluate-host.mjs antigravity` from a checkout. Each explicit call uses the configured provider in a disposable project. A shared order formatter and independent assertions verify whether the agent reused existing code, matched formatting and left the reference intact. Run `npm test` for offline scenarios including failed checks, expired evidence and recovery.

## Optional Snow hooks

Configure the selected hooks with `config-manage action=set scope=hooks key=<hookType> projectId=""`, then read them back and confirm every action has `"enabled": true`.

`onUserMessage` classifies each incoming message with the workflow script and injects the matching instruction; a message that matches neither pattern produces no output:

```json
{
  "rules": [
    {
      "description": "Route symptom and change messages into the matching workflow",
      "hooks": [
        {
          "type": "command",
          "command": "node \"<project>/.snow/hooks/snow-workflow-hook.mjs\" classify",
          "timeout": 3000,
          "enabled": true
        }
      ]
    }
  ]
}
```

`beforeToolCall` and `onSubAgentComplete` run the workflow script:

```json
{
  "rules": [
    {
      "description": "Block source edits during unconfirmed diagnosis and destructive git",
      "matcher": "toolName:filesystem-replace_edit,toolName:filesystem-create,toolName:filesystem-copy,toolName:bash-*",
      "hooks": [
        {
          "type": "command",
          "command": "node \"<project>/.snow/hooks/snow-workflow-hook.mjs\" guard",
          "timeout": 5000,
          "enabled": true
        }
      ]
    }
  ]
}
```

```json
{
  "rules": [
    {
      "description": "Reject implementation summaries without evidence",
      "hooks": [
        {
          "type": "command",
          "command": "node \"<project>/.snow/hooks/snow-workflow-hook.mjs\" evidence",
          "timeout": 5000,
          "enabled": true
        }
      ]
    }
  ]
}
```

Replace `<project>` with the absolute project path, or point to the global installation for global hooks. A hook that errors is skipped, so the guard raises the bar; it is not a security boundary.


For note validation, configure the project-level afterToolCall hook to run the installed script with `verify`. Enable it only in a project using decision notes. The installer ships its validator even for minimal presets. Check hook activation in Snow itself. Writer receipts use the JSON format in [subagent-orchestration](skills/subagent-orchestration/SKILL.md). The receipt check validates structure. The parent must verify the underlying changes and check results.
