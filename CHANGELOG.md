# Changelog

All notable changes to this repository are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.3.0] - 2026-12-15

### Added

- **Expanded Skills Catalog (41 Skills) & 14 Deterministic Probes**: Added `python-engineering`, `ci-cd-containers`, and `mcp-agent-engineering` (with `probe-python.mjs`, `check-ci-docker.mjs`, and `check-mcp-schema.mjs`), plus 4 new static probes for `react-typescript-engineering`, `database-engineering`, `backend-engineering`, and `code-review`.
- **Near-Miss & Ablation Skill Evals**: Added 8 near-miss boundary confusion pairs to `evals/skills/cases.json`, `--ablation` (With-Skill vs No-Skill baseline) to `evals/skills/compare.mjs`, and 3 additional coding eval fixtures (`sql-migration-backfill`, `stale-async-request`, `mcp-tool-idempotency`) with trajectory efficiency scoring.
- **L1/L2/L3 Skill Evolution & Multi-Skill Intent Routing**: Added `I_DESCRIPTION` (L1 trigger boundary tuning) and `J_OFFLOAD_REF` (L2→L3 `references/learned-patterns.md` offloading) strategies, `agentskills.io` optional frontmatter support (`license`, `compatibility`, `metadata`, 500-line L2 bounds, dual-format `allowed-tools` parsing), and domain-aware `suggestedSkills` in `classifyUserIntent`.

### Fixed

- Preserved sub-millisecond `st.mtimeMs` precision in `src/extraction/scanner.ts` so same-millisecond, same-size source edits are not skipped by the stat fast-path.
- Replaced hardcoded `38 Skills` heading in Dashboard (`dashboard/src/views.ts`) with dynamic `cat.total`.

## [1.2.0] - 2026-12-14

### Added

- **CodeGraph v2 Engine**: Replaced legacy graph/context/watch scripts with a TypeScript CodeGraph v2 engine integrated across CLI, MCP (`graph_*` tools), dashboard, and project knowledge.
- **Closed-Loop v2 Execution Stack**: Tiered verification gates (`detectDefaultVerificationGates`, `failFast`), queue task executor with retry-exhausted handoff memos, workflow guard (`checkDestructiveGit`, `checkDebugDiagnosisGate`, `validateSubagentReceipt`, `evaluateStopGate`) with Antigravity hook (`scripts/antigravity-hook.mjs`, `hooks.json`), read-only/writable MCP guard & verification tools, stack-aware skill routing, evidence-based `H_GENERATED` skill synthesizer, idempotent `self improve --enqueue`, and 4 coding evaluation fixtures (`devloop-skills eval-coding`).
- **Expanded Skills Catalog (38 Skills)**: Added `nodejs-typescript-engineering` and `git-pr-delivery`, 5 executable static probe scripts, per-skill icons and checklists, and `validate-skills` loop/link integrity checks.
- **Skill Provenance & Plugin Manifests**: Added [SKILL_SOURCES.md](SKILL_SOURCES.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), `.codex-plugin/plugin.json`, `.mcp.json`, `hooks.json`, and `assets/logo.svg`.

### Changed

- `modern-web-guidance` is now a verbatim copy of [GoogleChrome/modern-web-guidance](https://github.com/GoogleChrome/modern-web-guidance/tree/583b65a74d801452949eee62242c1e432b804b1e/skills/modern-web-guidance) (Apache-2.0): the upstream `SKILL.md` with its `npx modern-web-guidance` search/retrieve workflow and all 215 guides. `upstream-skills.json` pins the commit and a content digest; `npm run skills:upstream -- check|sync` verifies or refreshes it, and self-evolution never rewrites vendored skills.
- Redesigned Dashboard WebUI with closed-loop hero status, Skills catalog matrix (`#skills`), tiered gates, coding evals, handoffs, queued tasks, SSE `/api/events/stream`, `Cmd+K` command palette, and mobile-safe layout.
- Recorded real `skillsUsed` and `gatesRun` attribution in SQLite `skill_usage` and `tasks.feedback_json`.
- Standardized global/project rule templates in English and aligned Antigravity global config (`GEMINI_CONFIG_DIR/GEMINI.md`, symlink-resolved skills directory).

### Fixed

- Hardened parallel test timeouts and deadline clock simulation across `execution`, `dashboard`, and `v1-dashboard-mcp` suites; added best-effort Windows temp cleanup in benchmarks.

## [1.1.0] - 2026-12-13

### Added

- A source checkout can now check coverage for all 36 skills offline and compare two revisions with Codex on 36 engineering scenarios and four unrelated requests. See [the evaluation guide](https://github.com/BaSui01/devloop-skills/tree/v1.1.0/evals/skills).
- Seven guides cover Go and Spring Boot transactions, task recovery, concurrent approvals, intermittent failures, skill installation and parallel work.

### Changed

- Updated the remaining 14 skills with community references and concrete decision examples. Retry tests now cover a second independent write as well as duplicate suppression.

### Fixed

- The CLI, MCP server and newly created task records use the installed package version.
- Shortened the Codex metadata for backend engineering, decision notes and retrospectives, and removed incompatible frontmatter.

## [1.0.0] - 2026-12-13

### Added

- **Unified SQLite State & Migrations (`src/storage/`)**: 40+ normalized tables in `devloop.sqlite`, automatic pre-migration snapshot backup, idempotent import from v0.5.0/v0.6.0 JSON and `evolution.sqlite`, rollback-on-fault recovery, WAL concurrency retry, pagination/streaming, retention archiving, and full export/import. Lifted the legacy 50-task history window cap.
- **Persistent Daemon, Priority Queue & Cross-Platform Services (`src/runtime/`)**: Lease manager, heartbeat renewal, exponential backoff retries, dead-letter queue, low-overhead idle sleep, and user-level service descriptors for Linux (`systemd --user`), macOS (`LaunchAgent`), and Windows Task Scheduler.
- **Unified Host Adapters & Event Bus (`src/host-adapters/`, `src/events/`)**: 36+ typed event schema with deduplication, out-of-order replay, offline buffering, capability probing, and trust-level separation (`host-verified`, `devloop-observed`, `inferred`, `unavailable`).
- **Automatic Feedback, Lifecycle Memory & Benchmarks (`src/feedback/`, `src/learning/`, `src/benchmark/`)**: Normalized semantic error fingerprinting and clustering, 15-type memory lifecycle with conflict detection and counter-example quarantine, and automated red/green regression test generation with group-isolated splits preventing holdout leakage.
- **Multi-Strategy Skill Evolution, Statistical Evaluation & Canary (`src/skills-evolution/`, `src/evaluation/`, `src/experiments/`, `src/deployment/`)**: A–H candidate optimization strategies, built-in paired evaluator with 25 metrics (honest `unknown`/`unavailable` reporting), t-test/CI/IQR outlier & veto gating, atomic multi-file & installed-copy sync, live Canary rollout, and automatic rollback with blacklisting.
- **Cross-Project Transfer, Adaptive Routing, Budgets & Governance (`src/cross-project/`, `src/routing/`, `src/budgeting/`, `src/governance/`, `src/recovery/`)**: Aggressive sanitization for cross-project knowledge sharing, UCB1/failover routing, multi-period idempotent budget reservations (`allowPaidModelCalls: false` by default), immutable `PolicyEngine`, and standalone `RecoveryKernel` (`bin/supervisor.mjs`).
- **Recursive Meta-Evolution & Self-Development (`src/meta-evolution/`, `src/self-development/`)**: Self-inspection of framework source, isolated workspace multi-file builds/tests/boot probes, and true multi-generation recursive algorithm evolution (`Gen 0 -> Gen 1 -> Gen 2 -> Gen 3`).
- **CLI, MCP, Unified Config & Dashboard (`bin/cli.mjs`, `src/cli/`, `src/mcp.ts`, `src/dashboard.ts`, `dashboard/`)**: Expanded CLI commands, unified layered config with provenance, expanded MCP toolset, and upgraded 13-view bilingual Dashboard with filtering, control actions, and export.

## [0.6.0] - 2026-12-13

### Added

- Local SQLite evolution scheduler, task mining, daily experiment reservations, paired skill trials, observation and rollback.
- Multi-generation source experiments with separate candidate snapshots. Adaptive team and model routing for continuous queues.

## [0.5.0] - 2026-12-13

### Added

- Task histories, retrieval feedback, versioned quality metrics, skill experiments and rollback.
- 100 offline scenarios with regression comparisons, 17 specialist skills, business state checks and debt reports.

### Fixed

- Split global defaults from project entries. All project hosts share one workflow document. `sync-rules` migrates stock blocks without reinstalling skills, reports edited markers and keeps handwritten rules intact.

## [0.4.2] - 2026-12-13

### Added

- Strict TypeScript core for scoped execution, budgets, isolated parallel work, ranked context, business traces, evidence, test planning, UI repair, health reports, dashboard and MCP.
- Node, Go and Python regression selection, generative Node test fixtures driven by expected inputs, and source-linked learning candidates with explicit review.
- Local read-only dashboard, browser-verified CSS repair with rollback, component inventory and deep audit history.
- Snow App tool plugin export and an MCP stdio server. Distinct Snow CLI and Snow App targets share skill discovery while keeping their registration methods separate.

### Changed

- Model calls, elapsed time, role limits, repeated blockers and configured price estimates are accounted for across resumptions. An unsupported claim cannot complete a gate.
- `snow` remains a Snow CLI alias. The desktop app uses an explicit handoff through the project plugin. A CLI benchmark does not verify a desktop session.
- Type-only edges are excluded from runtime import cycles. Deprecation detection targets annotations rather than occurrences in source strings.

## [0.4.1] - 2026-12-13

### Added

- Language-aware project graphs, caller and test impact paths for JavaScript, TypeScript, Go and Python.
- Local browser design inventories, light and dark baselines, interaction replay, pixel and geometry comparisons.
- Automatic local role and hook registration with separate discovery probes, plus optional role routing across hosts.
- Searchable project decisions and source-linked memory, Git-aware refresh, project policy audits and repeatable offline or live coding benchmarks.
- The CLI now bundles TypeScript, Playwright Core and PNG support as pinned dependencies. Go, Python and Chrome remain local tools.

## [0.4.0] - 2026-12-13

### Added

- Project knowledge commands `init`, `analyze`, `design`, `refresh` and `verify`. Local source fingerprints drive incremental extraction of architecture, design references, conventions, business terms and interface evidence.
- A persistent task queue with four execution modes, eight role briefs, per-task budgets, interrupted work recovery, command checks and content-bound evidence.
- A bounded `run` driver for Codex, Antigravity and Snow CLI sessions with explicit checks, diagnosis, retries and resumable continuous queues.
- Six new skills for project understanding, conventions, business rules, design systems, context management and autonomous development. The full framework ships 19 skills.

### Changed

- Every project adapter shares the same knowledge and respects handwritten guides. Installation protects unowned skills and local customizations.
- Snow includes a standalone notes validator, checks structured receipts and handles additional English and Chinese change requests. Host diagnostics distinguish installed files from confirmed activation.
- Release checks cover the full offline test suite. GitHub Releases include an npm tarball even when publishing from a maintainer account.

## [0.3.0] - 2026-12-13

### Added

- Cross-platform CLI (`bin/cli.mjs`) with `install`, `uninstall`, `list`, `doctor`, and `validate` commands for Windows, macOS, and Linux.
- DSH-inspired native platform adapters (`scripts/adapters/snow.mjs`, `antigravity.mjs`, `codex.mjs`) and `.devloop-lock.json` state tracking.
- 5 new skills: `modern-web-guidance`, `react-typescript-engineering`, `browser-devtools-debugging`, `backend-engineering`, and `subagent-orchestration` (13 skills total).
- Native Codex `agents/openai.yaml` metadata on all 13 skills and 4 `.toml` custom subagents (`templates/codex-agents/`).
- Native Snow App `config-manage` subagent payload (`templates/snow-agents/subagents.json`) and `--with-hooks` installation.
- Project-first defaults (`--scope project`), `.agents/rules/project-guide.md` scaffolding (`templates/PROJECT_GUIDE.md`), and closed-loop OpenAI/Gemini/Anthropic prompt engineering rules (`templates/GLOBAL_RULES.md`).
- Release preflight gate (`scripts/release-check.mjs`) and `node:test` suite (`tests/cli.test.mjs`).

### Changed

- Renamed package and repository from `snow-app-skills` to `devloop-skills`.
- Updated `assets/banner.svg` and `assets/flow.svg` for multi-agent closed-loop workflows.
- Aligned `grilling` and `subagent-orchestration` to invoke each host agent's native interactive and subagent tools.

- `decision-notes`: folder-as-state decision notes under `.agents/notes/<lifecycle>/<class>/`, with templates, rejected-alternative rules and a zero-dependency `verify-notes` check.
- Repository-wide `.agents/notes/` tree, one bootstrap note, and a `scripts/verify-notes.mjs` wrapper wired into the `validate` workflow.
- `ui-verification`: measured layout verification with browser geometry, console/network evidence and before/after re-checks.
- `skill-install`: source verification, scope choice, install and read-back for Skills (not packages).
- Trigger-word descriptions for every skill, matched against the words users actually type.
- Global workflow hooks: symptom/change context injection, a diagnosis write guard and a sub-agent evidence gate.

### Changed

- `decision-notes` records decisions instead of `docs/adr`; `plan-execute`, `diagnosing-bugs`, `retro` and `handoff` now reference notes and run the note check.
- `grilling` writes the proposed note by default; `plan-execute` records `## Execution batches` in that note, owns the status column and compresses it into `## Consequences` on landing.
- `WORKFLOW.md` documents the automation layers, the debug state machine, the decision-note gate and the hook setup.
- Installing subdirectory `skills` now discovers every skill at once; the READMEs and PR template mention the note check.

### Removed

- `grill-with-docs`: the interview is `grilling` and the note rules are `decision-notes`; the wrapper only duplicated the trigger.
- `grill-me`: `grilling` already matches "grill me" in its description; the alias added a second trigger without adding a rule.

## [0.1.1] - 2026-11-10

### Added

- `WORKFLOW.md` with three end-to-end recipes: feature, bug fix, refactor.
- `templates/skill/SKILL.md` as the starting point for new skills.
- Every skill now documents a `When not to use` section.
- Chinese README (`README.zh-CN.md`) with a language switch and a shared SVG workflow diagram.
- Issue forms for bug reports and skill requests, plus a pull request template.
- Recommended installation sets in both READMEs.
- Tag-triggered release workflow (`.github/workflows/release.yml`).

### Changed

- README (both languages) and CONTRIBUTING link the workflow guide and template.
- The README workflow is now a static SVG that renders everywhere instead of a Mermaid block.
- `scripts/validate-skills.mjs` normalizes CRLF so validation passes on Windows checkouts.
- `scripts/validate-skills.mjs` also requires each skill to be linked from `README.zh-CN.md` when that file exists.
- `scripts/validate-skills.mjs` rejects unsupported frontmatter fields, non-boolean `enable`, and multi-line descriptions.
- CONTRIBUTING documents the release flow.

## [0.1.0] - 2026-11-10

### Added

- `grilling`: design-tree interview that settles decisions before code exists.
- `grill-me`: explicit alias entry for `grilling`.
- `grill-with-docs`: grilling plus `GLOSSARY.md` and ADR upkeep.
- `plan-execute`: frozen batches, todo tracking and per-batch gates.
- `diagnosing-bugs`: reproduce, narrow the layer, instrument, fix the root cause.
- `handoff`: compact state, decisions and next step for the next session.
- `retro`: prioritized environment improvements after a session.
- README with a banner, flow diagram, install instructions and compatibility notes.
- `CONTRIBUTING.md`, MIT `LICENSE`, and `scripts/validate-skills.mjs` with a CI workflow.
