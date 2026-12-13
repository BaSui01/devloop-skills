<div align="center">

![DevLoop Skills](assets/banner.svg)

**Small, composable agent skills with native support for [Snow App](https://github.com/MayDay-wpf/snow-app), Antigravity, and Codex.**

[![validate](https://github.com/BaSui01/devloop-skills/actions/workflows/validate.yml/badge.svg)](https://github.com/BaSui01/devloop-skills/actions/workflows/validate.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-38bdf8.svg)](LICENSE)
![Skills](https://img.shields.io/badge/skills-13-8b5cf6.svg)
![Platform](https://img.shields.io/badge/platform-Snow%20App%20%7C%20Antigravity%20%7C%20Codex-0ea5e9.svg)
![PRs welcome](https://img.shields.io/badge/PRs-welcome-22c55e.svg)

**English** | [简体中文](README.zh-CN.md)

</div>

---

Most agent failures are not model failures. They are alignment failures, verification failures, and context failures. These skills attack those three directly: settle the decisions first, build in small gated batches, diagnose before fixing, and leave a handoff when the session ends.

## Flow

![Workflow](assets/flow.svg)

See [WORKFLOW.md](WORKFLOW.md) for three end-to-end recipes and the exact prompts to use at each step.

| Stage | Skill | You get |
| --- | --- | --- |
| Align | `grilling` | Every design branch decided by you before code exists |
| Align + write down | `grilling` + `decision-notes` | The same interview, plus proposed notes under `.agents/notes/` and `GLOSSARY.md` |
| Record | `decision-notes` | Folder-as-state notes with rejected alternatives and a script check |
| Build | `plan-execute` | Frozen batches, a todo list, per-batch gates, recorded results |
| Fix | `diagnosing-bugs` | Root cause with evidence, minimal fix, verification |
| Verify UI | `ui-verification` | Before/after geometry, screenshots, console and network clean |
| Continue later | `handoff` | State, decisions, open questions and the next first step |
| Improve | `retro` | Prioritized fixes to rules, checks, skills and tooling |

## Skills

| Skill | Trigger | What it does |
| --- | --- | --- |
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
| [`subagent-orchestration`](skills/subagent-orchestration/SKILL.md) | Parallel multi-module research, disjoint batches, or diff review | Disjoint file ownership, self-contained briefs, evidence-gated acceptance across Snow App, Antigravity, and Codex |

## Recommended sets

Do not install all eight by default; the descriptions compete in the skill list.

| Set | Skills | Use when |
| --- | --- | --- |
| Minimal | `grilling`, `plan-execute` | Most feature work |
| Debugging | `grilling`, `plan-execute`, `diagnosing-bugs` | You also chase bugs |
| Docs-heavy | `grilling`, `decision-notes`, `plan-execute`, `retro` | Design decisions must be recorded |
| Frontend | `plan-execute`, `ui-verification`, `diagnosing-bugs` | Pixel, layout or responsive work |
| Full | all eight | You want the whole loop and accept the extra descriptions |

## Install

### Interactive CLI (Recommended — Windows / macOS / Linux)

```bash
# Once published to npm
npx devloop-skills@latest install

# Or run directly from GitHub
npx github:BaSui01/devloop-skills

# Non-interactive full install into current project (recommended default) + rules + pitfalls guide
npx devloop-skills@latest install --yes

# Or install globally across Snow App, Antigravity, and Codex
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

Supports **Snow App**, **Antigravity**, and **Codex** natively on **Windows, macOS, and Linux**:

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

## Compatibility

Snow App parses only these frontmatter fields:

```yaml
---
name: skill-name
description: When to use it and what it produces.
enable: true
allowed-tools:
  - filesystem-read
---
```

`disable-model-invocation` and `agents/openai.yaml` belong to other agents and are ignored by Snow App. A skill that must only run on explicit request says so in its description. The bodies use Snow App tool names (`skills-skill-execute`, `user-interaction-askUserQuestion`, `todo-todo-manage`, `memory-search`, `memory-save`); on other agents, map them to the local equivalents.

## Validation

CI runs `scripts/validate-skills.mjs` on every push and pull request. It checks that:

- every `skills/*/SKILL.md` has closed frontmatter with `name` and `description`;
- `name` matches the folder id;
- the description is long enough to be a trigger and under 600 characters;
- every skill is linked from `README.md` and, when present, `README.zh-CN.md`;
- no absolute machine paths or obvious credentials slipped in.

Run it locally:

```bash
node scripts/validate-skills.mjs
```

## Versioning

Releases follow Semantic Versioning. Tags mark installable states; Snow App's GitHub install pins a commit SHA, so reinstall after a release to update. See [CHANGELOG.md](CHANGELOG.md).

## Repository layout

```text
devloop-skills/
├── .github/
│   ├── ISSUE_TEMPLATE/
│   ├── PULL_REQUEST_TEMPLATE.md
│   └── workflows/
│       ├── release.yml
│       └── validate.yml
├── assets/
│   ├── banner.svg
│   └── flow.svg
├── scripts/
│   └── validate-skills.mjs
├── skills/
│   └── <skill-name>/
│       └── SKILL.md
├── templates/
│   └── skill/
│       └── SKILL.md
├── CHANGELOG.md
├── CONTRIBUTING.md
├── LICENSE
├── README.md
├── README.zh-CN.md
└── WORKFLOW.md
```

## Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: skills must stay small, generic, English, and free of machine-specific paths or secrets.

## License

[MIT](LICENSE)
