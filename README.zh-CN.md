<div align="center">

![DevLoop Skills](assets/banner.svg)

**面向 [Snow App](https://github.com/MayDay-wpf/snow-app)、Antigravity 与 Codex 三端原生支持的可组合 Agent 技能集。**

[![validate](https://github.com/BaSui01/devloop-skills/actions/workflows/validate.yml/badge.svg)](https://github.com/BaSui01/devloop-skills/actions/workflows/validate.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-38bdf8.svg)](LICENSE)
![Skills](https://img.shields.io/badge/skills-13-8b5cf6.svg)
![Platform](https://img.shields.io/badge/platform-Snow%20App%20%7C%20Antigravity%20%7C%20Codex-0ea5e9.svg)
![PRs welcome](https://img.shields.io/badge/PRs-welcome-22c55e.svg)

[English](README.md) | **简体中文**

</div>

---

多数 Agent 失败不是模型能力问题，而是三件事：没对齐、没验证、没上下文。这些技能分别处理：先把决策问清，再按批次小步实现，出错先定位根因，会话结束留下交接。

## 工作流

![工作流](assets/flow.svg)

三条完整配方与每一步可直接照抄的提示词见 [WORKFLOW.md](WORKFLOW.md)。

| 阶段 | 技能 | 产出 |
| --- | --- | --- |
| 对齐 | `grilling` | 写代码之前，由你拍板每一条设计分支 |
| 对齐并留档 | `grilling` + `decision-notes` | 同样的拷问，外加 `.agents/notes/` 方案稿与 `GLOSSARY.md` |
| 记录 | `decision-notes` | 路径即状态的决策笔记，含被否方案与脚本校验 |
| 实现 | `plan-execute` | 冻结批次、待办清单、每批门禁、结果记录 |
| 修复 | `diagnosing-bugs` | 有证据的根因、最小修复、验证结果 |
| 验证 UI | `ui-verification` | 前后几何数值、截图、console 与 network 干净 |
| 下次继续 | `handoff` | 状态、决策、未决问题和下一步第一个动作 |
| 改进 | `retro` | 按严重程度排序的环境改进建议 |

## 技能

| 技能 | 触发场景 | 做什么 |
| --- | --- | --- |
| [`grilling`](skills/grilling/SKILL.md) | 「grill 我」「压测这个方案」 | 按设计树逐轮提问，一次问完已解锁的问题，每题附推荐答案 |
| [`decision-notes`](skills/decision-notes/SKILL.md) | 非平凡决策、被取代的选择、缺陷复盘 | `.agents/notes/<lifecycle>/<class>/` 笔记、被否方案、`verify-notes` 校验 |
| [`plan-execute`](skills/plan-execute/SKILL.md) | 「开始执行这个计划」「重构这个模块」 | 冻结批次、跟踪待办、每批门禁 |
| [`diagnosing-bugs`](skills/diagnosing-bugs/SKILL.md) | 缺陷或性能回退 | 复现、收窄层级、插桩、定位根因 |
| [`ui-verification`](skills/ui-verification/SKILL.md) | 布局、间距、颜色或响应式缺陷 | 量化几何、运行时证据、最小修改、同一路径复验 |
| [`skill-install`](skills/skill-install/SKILL.md) | 技能链接，或安装/更新/卸载技能 | 核实来源、选择作用域、安装、回读结果 |
| [`handoff`](skills/handoff/SKILL.md) | 会话结束，换 Agent 继续 | 压缩状态、决策与下一步 |
| [`retro`](skills/retro/SKILL.md) | 「复盘」「有什么可改进」 | 环境改进建议，最严重的排在前面 |
| [`modern-web-guidance`](skills/modern-web-guidance/SKILL.md) | 开发或审查 Web UI、HTML、CSS 或浏览器 API | Baseline 现代 Web 标准、原生语义化、无障碍与零过时 Hack |
| [`react-typescript-engineering`](skills/react-typescript-engineering/SKILL.md) | React 19、TypeScript、Vite 或 pnpm 单仓开发 | 严格类型边界、消除请求瀑布、Bundle 拆分与组件组合 |
| [`browser-devtools-debugging`](skills/browser-devtools-debugging/SKILL.md) | 调试运行中的网页、React 组件树、LCP 或内存泄漏 | 通过 DevTools MCP / Playwright 采集 Console、Network 与性能追踪 |
| [`backend-engineering`](skills/backend-engineering/SKILL.md) | Go 或 Java（Spring Boot）后端服务开发 | 模块边界、事务与幂等、结构化错误处理与并发安全 |
| [`subagent-orchestration`](skills/subagent-orchestration/SKILL.md) | 多模块并行调研、无冲突分批实现或独立代码审查 | 唯一文件负责人、自包含任务简报与证据门禁验收（适配三端原生子代理） |

## 推荐组合

不要默认全装，八个技能的 description 会在技能列表里互相竞争。

| 组合 | 技能 | 适用 |
| --- | --- | --- |
| 最小 | `grilling`、`plan-execute` | 大多数功能开发 |
| 调试 | `grilling`、`plan-execute`、`diagnosing-bugs` | 需要同时查 bug |
| 重文档 | `grilling`、`decision-notes`、`plan-execute`、`retro` | 设计决策必须留档 |
| 前端 | `plan-execute`、`ui-verification`、`diagnosing-bugs` | 像素、布局或响应式改动 |
| 完整 | 全部八个 | 想要完整闭环，接受额外描述 |

## 安装

### 交互式引导 CLI（推荐 — Windows / macOS / Linux 通用）

```bash
# 发布到 npm 后一键启动引导安装
npx devloop-skills@latest install

# 或直接从 GitHub 运行（无需先发 npm）
npx github:BaSui01/devloop-skills

# 静默一键安装到当前项目（推荐默认，含规则与项目避坑指南模板）
npx devloop-skills@latest install --yes

# 或全局安装到 Snow App / Antigravity / Codex
npx devloop-skills@latest install --target all --scope global --with-rules --yes

# 检查本机三端安装与规则状态
npx devloop-skills@latest doctor --scope global
```

### Snow App

1. 打开 **Settings → Skills**。
2. 选择从 GitHub 安装。
3. 仓库填 `BaSui01/devloop-skills`。
4. 子目录填 `skills` 可一次发现全部技能；只装单个时填 `skills/<技能名>`。
5. 启用后刷新工具列表。

安装记录会固定一个 commit SHA，更新需要重新安装。

### 三端 × 三系统原生同步（Windows / macOS / Linux）

原生支持 **Windows、macOS、Linux** 三大系统下的 **Snow App、Antigravity 与 Codex**：

```bash
git clone https://github.com/BaSui01/devloop-skills.git
cd devloop-skills

# macOS / Linux 默认使用 symlink；Windows 默认使用无需管理员权限的 NTFS junction（受限时自动回退 copy）
node scripts/sync-skills.mjs --target all --scope global --mode auto
```

```powershell
# Windows PowerShell 原生入口
.\scripts\sync-skills.ps1 -Target all -Scope global -Mode auto
```

- **Windows**：`%USERPROFILE%\.snow\skills`、`%USERPROFILE%\.gemini\config\skills`、`%USERPROFILE%\.codex\skills`（默认 `junction`，无需管理员权限或开发者模式）。
- **macOS / Linux**：`~/.snow/skills`、`~/.gemini/config/skills`、`~/.codex/skills`（默认 `symlink`，支持 `SNOW_HOME`、`GEMINI_CONFIG_DIR`、`CODEX_HOME` 环境变量覆盖）。
- **项目级安装**：传入 `--scope project` 同步至 `<project>/.snow/skills/<name>` 与 `<project>/.agents/skills/<name>`。每个技能均内置 Codex 原生 `agents/openai.yaml`，仓库根目录提供 Antigravity `plugin.json`。

## 兼容性

Snow App 只解析以下 frontmatter 字段：

```yaml
---
name: skill-name
description: When to use it and what it produces.
enable: true
allowed-tools:
  - filesystem-read
---
```

`disable-model-invocation` 和 `agents/openai.yaml` 属于其他 Agent，Snow App 会忽略。需要「仅显式触发」的技能，只能在 description 里写清触发条件。技能正文使用 Snow App 的工具名（`skills-skill-execute`、`user-interaction-askUserQuestion`、`todo-todo-manage`、`memory-search`、`memory-save`）；换到其他 Agent 时，映射到对应工具即可。

## 校验

CI 在每次 push 和 PR 时运行 `scripts/validate-skills.mjs`，检查：

- 每个 `skills/*/SKILL.md` 的 frontmatter 闭合，且包含 `name` 与 `description`；
- `name` 与目录名一致；
- description 足够长、能作为触发条件，且不超过 600 字符；
- 每个技能都被 `README.md` 链接，存在 `README.zh-CN.md` 时也必须链接；
- 没有混入绝对路径或明显的凭据。

本地运行：

```bash
node scripts/validate-skills.mjs
```

## 版本

版本遵循 Semantic Versioning。Tag 标记可安装状态；Snow App 的 GitHub 安装会固定 commit SHA，因此升级后需要重新安装。变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 仓库结构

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

## 贡献

欢迎提 Issue 和 PR。先读 [CONTRIBUTING.md](CONTRIBUTING.md)：技能必须保持单一职责、通用、英文，且不包含本机路径或密钥。

## 许可证

[MIT](LICENSE)
