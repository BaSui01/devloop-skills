<div align="center">

![DevLoop Skills](assets/banner.svg)

**A cross-agent autonomous development framework for Snow CLI, Snow App, Antigravity and Codex.**

[![validate](https://github.com/BaSui01/devloop-skills/actions/workflows/validate.yml/badge.svg)](https://github.com/BaSui01/devloop-skills/actions/workflows/validate.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-38bdf8.svg)](LICENSE)
![Skills](https://img.shields.io/badge/skills-19-8b5cf6.svg)
![Platform](https://img.shields.io/badge/platform-Snow%20CLI%20%7C%20Snow%20App%20%7C%20Antigravity%20%7C%20Codex-0ea5e9.svg)
![PRs welcome](https://img.shields.io/badge/PRs-welcome-22c55e.svg)

**English** | [简体中文](README.zh-CN.md)

</div>

---

DevLoop gives agents a shared map of a codebase, design references and durable task state. Work inside a supported host or run a local agent against an explicit verification command.

## Quick start

From the target repository with Node.js 18 or later, run

```sh
npx devloop-skills@latest init
npx devloop-skills@latest design
npx devloop-skills@latest verify
```

`init` installs the skills, rules, roles and project knowledge for all four hosts. Select one with `--target codex`, `--target snow-cli`, `--target snow-app` or `--target antigravity`. Preview with `--dry-run`. See [WORKFLOW.md](WORKFLOW.md) for host activation, evidence and project files.

## Run a task

Adjust this example to your project and provide a real check after `--`.

```sh
npx devloop-skills@latest run "Implement refund filtering using the existing orders pattern" --host codex --scope src --budget 3 --accept "Reset pagination when filters change" -- npm test
npx devloop-skills@latest task status
```

Use an authenticated local CLI (`codex`, `agy` or `snow` for `--host codex|antigravity|snow-cli`). Normal provider billing and host permissions apply. The runner checks assigned paths before promoting edits from an isolated copy. The host enforces actual permissions. DevLoop invokes your check directly, feeds failures back to the agent for diagnosis, and stops on a blocker or when the budget runs out.

| Command | Purpose |
| --- | --- |
| `analyze`, `refresh` | Reconcile source changes with managed project guides. Preserve handwritten notes. |
| `design` | Refresh and show theme declarations, components and reference screens. Validate runtime appearance in a browser. |
| `verify` | Check freshness without writing. Missing or stale context exits 1. |
| `doctor` | Inspect files and identify activation steps that still need host confirmation. |
| `task --help` | Manage modes, queues, handoffs, checks, evidence and resumption. |
| `run --resume --host snow-cli -- npm test` | Continue the current task in the same workspace with an explicit check. |
| `validate` | Check skill metadata and documentation links. |

## Engineering tools in 0.4.2

Run `npm ci` and `npm run build` from source. Published packages contain compiled code. See [workflow and input formats](WORKFLOW.md#engineering-tools-in-042).

- Use `dashboard --port 4317` to review task progress, budget, dependencies, UI baselines, evidence and audits locally.
- Use `context "goal"`, `domain`, `flow`, `trace`, `contracts`, `components` and `audit --deep --record` to investigate changes. Use `learn mine` and `learn list` to review lessons.
- Use `parallel --plan jobs.json --host codex --jobs 2 -- node check.mjs` for independent changes. Limit model calls and elapsed time separately. Prices are estimated from explicit configuration.
- Use `test-plan`, `test --generate cases.json`, `test --affected` and `test --regression`. Preview simple CSS corrections with `visual repair` before applying them.
- Snow CLI uses `--target snow-cli` with `snow` as its alias. Snow App uses `--target snow-app`. Export a project-specific MCP tool plugin via `snow-app plugin`, import the output directory in the desktop app and enable it for that project. Use the app session for desktop handoff.

## Project intelligence

| Goal | Command |
| --- | --- |
| Index module dependencies and symbols | `devloop-skills graph` |
| Trace callers, impact paths and tests | `devloop-skills impact src/orders.ts --json` |
| Capture a Chrome baseline | `devloop-skills visual capture --name orders --url http://localhost:3000/orders` |
| Compare both themes and viewports | Repeat the same command with `compare` in place of `capture` |
| Inspect native roles and hooks | `devloop-skills activate --status --probe` |
| Preview role and host selection | `devloop-skills run "Orders UI and API" --team auto --host codex --assign reviewer=snow-cli --dry-run -- npm test` |
| Find prior decisions | `devloop-skills memory search orders` |
| Reconcile Git and filesystem changes | `devloop-skills watch --once`. Omit `--once` to keep watching. |
| Check boundaries and design rules | `devloop-skills audit --json` |
| Run local scenarios or live coding evaluations | `devloop-skills benchmark` or `devloop-skills benchmark --host codex` |

Initialization configures supported native role files and hooks. Use `activate` to restore missing registrations. Local customizations are preserved. Go, Python and Chrome are needed for their respective checks. Run `npm ci` when working from source. Host benchmarks and multi-role runs invoke your authenticated provider. Opt into role routing with `--team auto`.

## Skills

| Skill | Use for | Output |
| --- | --- | --- |
| [project-understanding](skills/project-understanding/SKILL.md) | Exploring a project | Entry points, modules and call paths |
| [project-conventions](skills/project-conventions/SKILL.md) | Following local patterns | Shared wrappers, analogous changes and real checks |
| [design-system](skills/design-system/SKILL.md) | Matching product design | Peer screens, tokens, states and components |
| [business-understanding](skills/business-understanding/SKILL.md) | Tracing domain behavior | Auth, state transitions and interface evidence |
| [context-management](skills/context-management/SKILL.md) | Resuming after changes | Current references and drift checks |
| [autonomous-development](skills/autonomous-development/SKILL.md) | Executing a goal | Bounded tasks and evidence |
| [`grilling`](skills/grilling/SKILL.md) | "grill me", "pressure-test this plan" | Design-tree interview in rounds, one question set at a time, each with a recommended answer |
| [`decision-notes`](skills/decision-notes/SKILL.md) | A non-trivial decision, a superseded choice, or a defect lesson | `.agents/notes/<lifecycle>/<class>/` notes, rejected alternatives, `verify-notes` |
| [`plan-execute`](skills/plan-execute/SKILL.md) | "start executing this plan", "refactor this module" | Batch freeze, todo tracking, per-batch gates |
| [`diagnosing-bugs`](skills/diagnosing-bugs/SKILL.md) | A bug or performance regression | Reproduce, narrow the layer, instrument, fix the root cause |
| [`ui-verification`](skills/ui-verification/SKILL.md) | A layout, spacing, color or responsive defect | Measured geometry, runtime evidence, smallest fix, re-verified on the same path |
| [`skill-install`](skills/skill-install/SKILL.md) | A Skill link, or install/update/uninstall a Skill | Source verification, scope decision, install, read-back |
| [`handoff`](skills/handoff/SKILL.md) | Session ending, another agent continues | Compact state, decisions and next step |
| [`retro`](skills/retro/SKILL.md) | "retro", "what should we improve" | Environment improvements, most severe first |
| [`modern-web-guidance`](skills/modern-web-guidance/SKILL.md) | Building or reviewing web UI, HTML, CSS, or browser APIs | Baseline Web Platform standards, native semantics, accessibility, zero legacy hacks |
| [`react-typescript-engineering`](skills/react-typescript-engineering/SKILL.md) | React 19, TypeScript, Vite, or pnpm monorepo work | Strict type safety, zero request waterfalls, bundle splitting, clean composition |
| [`browser-devtools-debugging`](skills/browser-devtools-debugging/SKILL.md) | Live browser, React DevTools, LCP, or memory debugging | Console/Network triage, React tree inspection, performance traces via DevTools MCP or Playwright |
| [`backend-engineering`](skills/backend-engineering/SKILL.md) | Go or Java (Spring Boot) backend development | Clean module boundaries, transactions, idempotency, error handling, test gates |
| [`subagent-orchestration`](skills/subagent-orchestration/SKILL.md) | Parallel multi-module research, disjoint batches, or diff review | Disjoint file ownership, self-contained briefs, evidence-gated acceptance across Snow CLI, Snow App, Antigravity, and Codex |

## Install

### Interactive CLI (Recommended — Windows / macOS / Linux)

```bash
# Once published to npm
npx devloop-skills@latest install

# Or run directly from GitHub
npx github:BaSui01/devloop-skills

# Non-interactive full install into current project (recommended default) + rules + pitfalls guide
npx devloop-skills@latest install --yes

# Or install globally across Snow CLI, Snow App, Antigravity, and Codex
npx devloop-skills@latest install --target all --scope global --with-rules --yes

# Inspect local installation & rules
npx devloop-skills@latest doctor --scope global
```

### Snow App

1. Open **Settings → Skills**.
2. Choose to install from GitHub.
3. Repository: `BaSui01/devloop-skills`
4. Subdirectory: `skills` discovers every skill in one install; use `skills/<skill-name>` to install a single one.
5. Enable it, then refresh the tool list.

The install record pins a commit SHA. Reinstall to pick up updates.

### Multi-Agent & Cross-OS Sync (Windows / macOS / Linux)

Supports **Snow CLI**, **Snow App**, **Antigravity**, and **Codex** natively on **Windows, macOS, and Linux**:

```bash
git clone https://github.com/BaSui01/devloop-skills.git
cd devloop-skills

# macOS / Linux (symlink) or Windows (NTFS junction, no admin required; falls back to copy if restricted)
node scripts/sync-skills.mjs --target all --scope global --mode auto
```

```powershell
# Windows PowerShell native launcher
.\scripts\sync-skills.ps1 -Target all -Scope global -Mode auto
```

- **Windows**: `%USERPROFILE%\.snow\skills`, `%USERPROFILE%\.gemini\config\skills`, `%USERPROFILE%\.codex\skills` (uses NTFS `junction` by default so no Administrator or Developer Mode is required).
- **macOS / Linux**: `~/.snow/skills`, `~/.gemini/config/skills`, `~/.codex/skills` (uses `symlink` by default; respects `SNOW_HOME`, `GEMINI_CONFIG_DIR`, `CODEX_HOME`).
- **Project scope**: `--scope project` installs to `<project>/.snow/skills/<name>` and `<project>/.agents/skills/<name>`. Each skill includes `agents/openai.yaml` for native Codex metadata and `plugin.json` at the repo root for Antigravity.

## Contributing and releases

Write skills in English and update both README files, Codex metadata and representative scenarios. Run `npm test` and `npm run release:check`. See [CONTRIBUTING.md](CONTRIBUTING.md), [CHANGELOG.md](CHANGELOG.md) and the [MIT license](LICENSE).
