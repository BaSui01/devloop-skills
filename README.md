<div align="center">

![DevLoop Skills](assets/banner.svg)

**A cross-agent autonomous development framework for Snow CLI, Snow App, Antigravity and Codex.**

[![validate](https://github.com/BaSui01/devloop-skills/actions/workflows/validate.yml/badge.svg)](https://github.com/BaSui01/devloop-skills/actions/workflows/validate.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-38bdf8.svg)](LICENSE)
![Skills](https://img.shields.io/badge/skills-41-8b5cf6.svg)
![Platform](https://img.shields.io/badge/platform-Snow%20CLI%20%7C%20Snow%20App%20%7C%20Antigravity%20%7C%20Codex-0ea5e9.svg)
![PRs welcome](https://img.shields.io/badge/PRs-welcome-22c55e.svg)

**English** | [简体中文](README.zh-CN.md)

</div>

---

DevLoop gives agents a shared map of a codebase, design references and durable task state. Work inside a supported host or run a local agent against an explicit verification command.

## Quick start

From the target repository with Node.js 22.13+ (with built-in SQLite), run

```sh
npx devloop-skills@latest init
npx devloop-skills@latest status
npx devloop-skills@latest verify
```

`init` installs the skills, rules, roles, unified configuration (`.agents/rules/devloop.config.json`), SQLite store (`.agents/state/devloop.sqlite`) and `RecoveryKernel` baseline for all four hosts. Select one with `--target codex`, `--target snow-cli`, `--target snow-app` or `--target antigravity`. Preview with `--dry-run`. See [WORKFLOW.md](WORKFLOW.md) and the [v1.0.0 Complete Manual](docs/v1.0.0-manual.en.md).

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

## Rule scopes

Global rules supply defaults when a project has no DevLoop entry. Project AGENTS.md and ROLE.md point to one shared workflow in .agents/rules/devloop-workflow.md. Keep team and module conventions outside managed blocks. Those conventions take precedence over DevLoop recommendations.

Use `devloop-skills doctor` to check the installation. Preview each scope separately. Omit `--dry-run` to refresh managed rules without reinstalling skills or roles. Run the project command in each checkout.

```sh
devloop-skills sync-rules --scope global --dry-run
devloop-skills sync-rules --scope project --dry-run
```

## Autonomous Recursive Self-Evolution in v1.0.0

DevLoop v1.0.0 connects three interlocking closed loops backed by SQLite (`devloop.sqlite`), an independent `PolicyEngine`, and a standalone `RecoveryKernel` (`bin/supervisor.mjs`):

- **Unified Runtime & Daemon**: `devloop-skills start|stop|pause|resume|status|health` and cross-platform `daemon install|start|stop|status|logs|uninstall` (Linux `systemd --user`, macOS `LaunchAgent`, Windows Task XML).
- **Automatic Feedback, Memory & Regressions**: Semantic error clustering (`src/feedback/engine.ts`), 15-type memory lifecycle with conflict audit and counter-example quarantine (`src/learning/knowledge-lifecycle.ts`), and automated red/green regression generation (`src/benchmark/generator.ts`).
- **Multi-Strategy Skill Evolution, Canary & Cross-Project**: 8 candidate strategies (`A`–`H`), built-in paired statistical evaluator (`development` + `holdout` + veto gates), atomic multi-file & copy-sync promotion, live Canary rollout with auto-rollback and blacklisting, and sanitized cross-project knowledge transfer.
- **Recursive Meta-Evolution & Self-Development**: `devloop-skills research run`, `devloop-skills self inspect|verify|improve`, and `devloop-skills generations run` — dynamically compiling and executing successive algorithm generations (`Gen 0 -> Gen 1 -> Gen 2 -> Gen 3`) in isolated workspaces with independent boot verification.

See [EVOLUTION.md](EVOLUTION.md), [GOVERNANCE.md](GOVERNANCE.md), and the [v1.0.0 Manual](docs/v1.0.0-manual.en.md).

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

For Go and Spring Boot, see [request lifetimes](skills/backend-engineering/references/go-services.md) and [transaction boundaries](skills/backend-engineering/references/spring-services.md). For work spanning sessions, see [task recovery](skills/autonomous-development/references/task-recovery.md) and [worker dependencies](skills/subagent-orchestration/references/waves.md).

From a source checkout, run `node evals/skills/compare.mjs` to check scenario coverage and linked resources offline. The [evaluation guide](https://github.com/BaSui01/devloop-skills/tree/main/evals/skills) describes the opt-in live comparison and what its scores measure.

Each skill keeps its decisions and examples in its own directory. Follow the linked guides when needed, for example [React request races](skills/react-typescript-engineering/references/data-and-rendering.md), [reference screens](skills/design-system/references/screen-map.md), [web platform choices](skills/modern-web-guidance/guides/ui-components/navigation-drawer.md), [browser probes](skills/ui-verification/references/browser-probes.md) and [runtime triage](skills/browser-devtools-debugging/references/runtime-triage.md). The guides credit community practices and work without installing the cited skills.

**Sources.** [`modern-web-guidance`](skills/modern-web-guidance/SKILL.md) is a verbatim copy of [GoogleChrome/modern-web-guidance](https://github.com/GoogleChrome/modern-web-guidance/tree/main/skills/modern-web-guidance) (Apache-2.0), pinned and digest-checked in [upstream-skills.json](upstream-skills.json); refresh it with `npm run skills:upstream -- sync modern-web-guidance --ref main`. All other skills are original DevLoop work. [SKILL_SOURCES.md](SKILL_SOURCES.md) lists the origin and references of every skill, and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) covers redistributed material.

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
| [`evaluation-engineering`](skills/evaluation-engineering/SKILL.md) | building benchmarks or comparing agent versions | Compare controlled trials and catch regressions |
| [`continuous-learning`](skills/continuous-learning/SKILL.md) | extracting reusable lessons from task history, successful recoveries or repeated user corrections | Extract scoped lessons from verified task outcomes |
| [`skill-evolution`](skills/skill-evolution/SKILL.md) | revising an existing skill in response to observed regressions, excessive context or misrouting | Test focused skill changes against a baseline |
| [`requirement-tracing`](skills/requirement-tracing/SKILL.md) | a task spans several acceptance criteria or a completion claim needs an evidence audit | Link each acceptance criterion to current evidence |
| [`code-review`](skills/code-review/SKILL.md) | reviewing a patch for correctness, regressions or missing verification | Prioritize actionable defects with source evidence |
| [`architecture-engineering`](skills/architecture-engineering/SKILL.md) | defining service boundaries, changing dependency direction or planning a cross-module migration | Verify module boundaries and migration sequencing |
| [`testing-engineering`](skills/testing-engineering/SKILL.md) | designing test coverage, diagnosing ineffective tests or selecting a regression suite | Select effective regression tests for changed behavior |
| [`database-engineering`](skills/database-engineering/SKILL.md) | changing schemas, backfilling data or adjusting transaction and isolation behavior | Plan safe migrations and verify data invariants |
| [`security-engineering`](skills/security-engineering/SKILL.md) | implementing or reviewing access control, tenant isolation or sensitive data handling | Verify authorization and sensitive data boundaries |
| [`performance-engineering`](skills/performance-engineering/SKILL.md) | investigating a measured slowdown or comparing performance-sensitive changes | Measure latency and resource tradeoffs under load |
| [`refactoring`](skills/refactoring/SKILL.md) | restructuring working code while preserving behavior across callers or deployments | Preserve behavior through incremental refactoring |
| [`api-contract-engineering`](skills/api-contract-engineering/SKILL.md) | changing a public API, event schema, SDK or generated client across components | Keep producers and consumers compatible |
| [`product-understanding`](skills/product-understanding/SKILL.md) | defining a feature from user intent, clarifying a journey or comparing product alternatives | Translate user journeys into acceptance scenarios |
| [`observability`](skills/observability/SKILL.md) | adding telemetry or tracing operational symptoms across services | Correlate service signals with execution paths |
| [`release-engineering`](skills/release-engineering/SKILL.md) | preparing a release, verifying distributable artifacts or rehearsing a rollback | Verify packages and rehearse release recovery |
| [`technical-debt`](skills/technical-debt/SKILL.md) | prioritizing maintenance work or investigating long-term architecture drift | Rank maintenance work by measured risk and effort |
| [`documentation-engineering`](skills/documentation-engineering/SKILL.md) | changing user-facing documentation, reviewing examples or reconciling stale instructions with a release | Check examples and reconcile docs with shipped behavior |
| [`retro`](skills/retro/SKILL.md) | "retro", "what should we improve" | Environment improvements, most severe first |
| [`modern-web-guidance`](skills/modern-web-guidance/SKILL.md) | HTML, CSS and client-side JS work (upstream: Google Chrome) | Searches and retrieves 215 curated guides via `npx modern-web-guidance`, with Baseline fallbacks |
| [`react-typescript-engineering`](skills/react-typescript-engineering/SKILL.md) | React and TypeScript data, components and bundles | Typed boundaries, request dependencies, state ownership and measured render costs |
| [`browser-devtools-debugging`](skills/browser-devtools-debugging/SKILL.md) | Live browser, React DevTools, LCP, or memory debugging | Console/Network triage, React tree inspection, performance traces via DevTools MCP or Playwright |
| [`backend-engineering`](skills/backend-engineering/SKILL.md) | Go or Java (Spring Boot) backend development | Clean module boundaries, transactions, idempotency, error handling, test gates |
| [`subagent-orchestration`](skills/subagent-orchestration/SKILL.md) | Parallel multi-module research, disjoint batches, or diff review | Disjoint file ownership, self-contained briefs, evidence-gated acceptance across Snow CLI, Snow App, Antigravity, and Codex |
| [`nodejs-typescript-engineering`](skills/nodejs-typescript-engineering/SKILL.md) | Node.js and TypeScript ESM, SQLite, subprocess, and Zod modules | Explicit ESM `.js` specifiers, `BEGIN IMMEDIATE` transactions, safe `spawnSync`, and static probe verification |
| [`git-pr-delivery`](skills/git-pr-delivery/SKILL.md) | Branch hygiene, commits, conflicts, PR readiness, and CI triage | Scoped diffs, conflict/secret hygiene probe, post-edit gate verification, and safe forward/revert delivery |
| [`python-engineering`](skills/python-engineering/SKILL.md) | Python services, FastAPI, asyncio, Pydantic, and pytest modules | Explicit venv/uv checks, non-blocking async I/O, safe `subprocess.run`, and static probe verification |
| [`ci-cd-containers`](skills/ci-cd-containers/SKILL.md) | Dockerfiles, Compose, GitHub Actions, and CI build hardening | Non-root pinned multi-stage containers, least-privilege workflow permissions, and hygiene probe |
| [`mcp-agent-engineering`](skills/mcp-agent-engineering/SKILL.md) | MCP servers, tool schemas, hooks, and progressive-disclosure skills | Strict Zod/JSON schemas, read/write separation, idempotent mutations, and context budget probe |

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

Write skills in English and update both README files, Codex metadata and representative scenarios. Run `npm test` and `npm run release:check`. Credit the source of any new skill in [SKILL_SOURCES.md](SKILL_SOURCES.md); vendor third-party skills verbatim through [upstream-skills.json](upstream-skills.json). See [CONTRIBUTING.md](CONTRIBUTING.md), [CHANGELOG.md](CHANGELOG.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and the [MIT license](LICENSE).
