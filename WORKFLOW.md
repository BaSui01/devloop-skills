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
| Antigravity | AGENTS.md, .agents/skills, .agents/rules, .agents/devloop-roles | `--host antigravity` uses `agy --print`. Project roles are registered in .agents/agents. |
| Snow App | .snow/ROLE.md, .snow/skills, .snow/hooks, .snow/subagents.recommended.json | `--host snow` uses `snow --ask`. Markdown roles and hook event files are installed under .snow/agents and .snow/hooks. |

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

## Native activation

The CLI installer configures roles and Snow hooks automatically unless disabled with `--no-agents` or `--no-hooks`. Run `activate --status --probe` inside the project and optionally add `--scope global`. Use `activate` to repair a missing registration. Checks for host discovery do not run on installation. Reload your session if necessary. A CLI version check only proves Snow is installed. Codex prompt discovery verifies a skill. Antigravity can report visibility of all eight roles. These checks cannot attest to tool permissions for future tasks.

A customized file is preserved and reported. Inspect the diff before resolving conflicts. Uninstall removes recognized registrations. Raw synchronization with scripts/sync-skills.mjs only stages the underlying files. Run the CLI activation step separately when using that entry point.

## Trace a change

```sh
devloop-skills graph
devloop-skills impact src/orders.ts --json
devloop-skills watch --once
devloop-skills audit
```

The graph stores paths, definitions, imports, types, calls and references in .agents/state/graph.json. JS and TS use the TypeScript compiler. The Go and Python helpers use the locally installed Go 1.18+ and Python 3.9+ standard libraries. Review warnings for missing interpreters, excluded modules or bounded inputs. Dynamic dispatch, external packages and runtime conditions can change actual behavior. Check callers and tests before relying on a link. Impact can use the saved graph if a file was deleted before the next refresh.

Use `watch --interval 3000 --json` for a foreground polling process. Stop with Ctrl+C. It reconciles source hashes with the previous index, Git branch, HEAD, staged and tracked changes. It also works outside Git. Changed and deleted dependencies use both snapshots. The watcher does not run build commands. `watch --once` provides the same reconciliation in CI.

## Memory and policy

```sh
devloop-skills memory add "Use the order formatter for refunds" --kind rule --source src/orders.ts
devloop-skills memory search formatter --history
```

Use repeated --source paths to track evidence. Update an existing entry with `memory add "new decision" --replaces ID --source path`. The project ledger lives at .agents/knowledge/memory.json. Search includes implemented decision notes. The runtime passes bounded memory to host sessions and replaces stale claims with a reminder to recheck their sources. Keep sensitive information out of both.

Audit checks source freshness, decision drift and module cycles. An optional .agents/rules/audit.json adds explicit team policies. Example

```json
{
  "forbiddenImports": [{ "from": "src/domain", "to": "src/infrastructure" }],
  "tokenOnly": ["src/views"],
  "indent": "spaces",
  "maxDependencies": 30
}
```

Paths are exact files or directory prefixes. Token and indentation rules use the bounded static inventory. Audit flags literal colors in captured declarations, forbidden dependency edges, and indentation mismatches. Warnings fail only with --strict. Use the project's linters and visual checks for full coverage.

## Baseline and compare

```sh
devloop-skills visual capture --name orders --url http://localhost:3000/orders --selector main
devloop-skills visual compare --name orders --url http://localhost:3000/orders --selector main
```

Use installed Chrome or set DEVLOOP_CHROME. Both invocations must specify the same recipe. Add --click and --wait to replay a state. Add --reference-url on compare for a different reference path on the same origin. The default captures desktop and mobile views in both themes. It uses fresh isolated browser contexts, restricts the main URL to loopback and blocks cross-origin resources. Keep local pages free of private data. CSS measurements, visible control inventories, runtime failures, PNGs and pixel diffs are saved under .agents/state/visual. Tolerance applies to pixel ratios. Styles and geometry are checked separately. A failed capture leaves the existing baseline intact.

## Role selection and evaluation

Use `run --team auto --host codex --assign reviewer=snow "Implement an order API" -- npm test`. Preview with --dry-run. Based on the goal and scope, the CLI chooses a researcher, optional architect and designer, one or more specialist writers and independent verification roles. Sessions run sequentially, passing prior observations to subsequent roles. A blocked specialist stops the run. Read-only assignments are checked for source changes. The host enforces filesystem permissions. The check budget counts attempts, each of which can invoke multiple paid host sessions. Results are in .agents/state/team.json.

Use `benchmark --json` for four offline checks. Use `benchmark --host codex --case reuse --team` to measure a real team run with an isolated Git baseline. The second live case is access control (`--case access`). Omit --case for both. Each successful scenario earns one point. The percentage and durations describe these cases only.
