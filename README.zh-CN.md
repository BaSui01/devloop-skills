<div align="center">

![DevLoop Skills](assets/banner.svg)

**跨 Agent 的自主开发框架，支持 Snow CLI、Snow App、Antigravity 与 Codex。**

[![validate](https://github.com/BaSui01/devloop-skills/actions/workflows/validate.yml/badge.svg)](https://github.com/BaSui01/devloop-skills/actions/workflows/validate.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-38bdf8.svg)](LICENSE)
![Skills](https://img.shields.io/badge/skills-41-8b5cf6.svg)
![Platform](https://img.shields.io/badge/platform-Snow%20CLI%20%7C%20Snow%20App%20%7C%20Antigravity%20%7C%20Codex-0ea5e9.svg)
![PRs welcome](https://img.shields.io/badge/PRs-welcome-22c55e.svg)

[English](README.md) | **简体中文**

</div>

---

DevLoop 从源码提取项目知识，给不同 Agent 提供相同的业务入口、设计参考和开发约定。你可以在原来使用的宿主里开发，也可以指定本机 Agent 和验收命令，让 CLI 调度一次有预算的开发任务。

## 快速开始

在要开发的仓库根目录运行，要求 Node.js 22.13 或更新版本（内置 SQLite）。

```bash
npx devloop-skills@latest init
npx devloop-skills@latest status
npx devloop-skills@latest verify
```

`init` 默认安装到当前项目，写入适用于四端的技能、工作流、角色、统一配置（`.agents/rules/devloop.config.json`）、统一 SQLite 存储（`.agents/state/devloop.sqlite`）与 `RecoveryKernel` 稳定基线。可传 `--target codex`、`--target snow-cli`、`--target snow-app` 或 `--target antigravity` 只安装一端。用 `--dry-run` 预览。已有手写指南会保留。详见 [WORKFLOW.md](WORKFLOW.md) 与 [v1.0.0 完整工程手册](docs/v1.0.0-manual.md)。

打开新会话，让 Agent 按项目原有风格新增一个列表。它应先定位同模块正在使用的页面、组件、权限边界和失败处理，再实现并验证。完整流程及四端宿主的启用步骤见 [WORKFLOW.md](WORKFLOW.md)。

## 让 Agent 自主执行

以下示例假设目标仓库已有相应模块和测试。将验收命令换成你项目实际使用的命令。

```bash
npx devloop-skills@latest run "按现有订单模块的写法补上退款筛选" --host codex --budget 3 --scope src --accept "复用订单模块客户端，清空筛选后回到第一页" -- npm test
npx devloop-skills@latest task status
```

`run` 使用本机已登录的 `codex`、`agy` 或 `snow`，分别对应 `--host codex|antigravity|snow-cli`。宿主保留本身的权限控制和模型计费。每次迭代由宿主编辑，CLI 执行你明确提供的检查。失败时将结果交还给宿主定位根因和修复。缺少必要决策或预算用尽时停下，保留现场。`--scope` 划分任务范围，文件权限由宿主控制。

| 命令 | 用途 |
| --- | --- |
| `analyze`、`refresh` | 从清单、目录、代码和测试提取事实，根据内容变化更新索引和受管文档 |
| `design` | 同步索引并列出主题变量、组件和参考页面，运行时效果由浏览器验收 |
| `verify` | 只读校验项目知识，缺失或过期时退出码为 1 |
| `doctor` | 查看各端安装情况，区分已复制的模板与尚未验证的启用状态 |
| `task --help` | 查看队列、角色简报、恢复、失败诊断、证据与完成操作 |
| `run --resume --host snow-cli -- npm test` | 使用同一工作区的现有任务恢复开发，重新指定验收命令 |
| `validate` | 校验技能和文档结构 |

## 全局和项目规则

全局只提供缺少项目入口时的默认建议。项目的 `AGENTS.md` 和 `ROLE.md` 指向同一份 `.agents/rules/devloop-workflow.md`，按需查阅。团队与模块的手写约定优先于 DevLoop 建议。个人偏好、项目约束写在受管标记之外。

已有安装可先用 `devloop-skills doctor` 查看规则状态，再分别预览全局和项目变更。去掉 `--dry-run` 只同步规则，不重装技能或角色。每个项目单独执行一次项目命令。

```sh
devloop-skills sync-rules --scope global --dry-run
devloop-skills sync-rules --scope project --dry-run
```

## v1.0.0 自主递归自我进化架构

DevLoop v1.0.0 基于权威 SQLite (`devloop.sqlite`)、独立权限引擎 (`PolicyEngine`) 与独立恢复内核 (`RecoveryKernel` / `bin/supervisor.mjs`) 建立三大完整闭环：

- **常驻运行时与守护服务**：支持 `status`、`health`、`start|stop|pause|resume`、`queue`、`events` 及跨平台 `daemon install|start|stop|status|logs|uninstall`（Linux systemd / macOS LaunchAgent / Windows 计划任务）。
- **自动反馈、长期记忆与回归生成**：错误归一化与语义聚簇、15 类全生命周期记忆（去重合并、冲突检测、反例自动隔离）、错误/修复红绿可执行回归场景自动生成与防泄漏数据集划分。
- **Skill 多策略进化、Canary 与跨项目迁移**：A–H 多策略候选生成、内置统计学 A/B 评测与独立保留集否决、原子多文件提升与安装副本同步校验、灰度退化自动回滚及失败模式黑名单、强脱敏跨项目知识迁移。
- **递归元进化与框架自我开发**：`research run`、`self inspect|verify|improve`、`generations run` 支持真实多代源码编译执行 (`Gen 0 -> Gen 1 -> Gen 2 -> Gen 3`) 与隔离工作区自举验证，以及涵盖 13 个视图的[可视化控制台](docs/v1.0.0-manual.md)。

详细说明见 [进化与验收指南](EVOLUTION.md)、[业务规则与技术债](GOVERNANCE.md) 及 [v1.0.0 中文完整手册](docs/v1.0.0-manual.md)。

## 0.4.2 工程工具

源码开发先执行 `npm ci` 和 `npm run build`。npm 发布包已包含编译结果。

| 功能 | 命令 |
| --- | --- |
| 中文只读控制台 | `devloop-skills dashboard --port 4317` |
| 上下文、同类实现与测试推荐 | `devloop-skills context "订单金额" --max-tokens 4000` |
| 业务与前后端关联 | `devloop-skills domain`、`devloop-skills trace "GET /api/orders"`、`devloop-skills contracts` |
| 组件、布局和无障碍 | `devloop-skills components` |
| 视觉修复预览 | `devloop-skills visual repair --css src/main.css --name orders --selector .row --url http://localhost:3000/orders` |
| 回归计划与生成 | `devloop-skills test-plan`、`devloop-skills test --generate cases.json` |
| 影响测试与全量回归 | `devloop-skills test --affected`、`devloop-skills test --regression` |
| 并行开发 | `devloop-skills parallel --plan jobs.json --host codex --jobs 2 -- node check.mjs` |
| 候选经验 | `devloop-skills learn mine`、`devloop-skills learn list`、`devloop-skills learn approve ID` |
| 审计历史 | `devloop-skills audit --deep --record` |
| MCP 服务 | `devloop-skills mcp serve` |

`run` 在临时源码副本执行本机模型任务，核对编辑范围并保护待提交文件。可单独设置 `--max-calls` 和 `--max-seconds`。同时提供 `--cost-per-call-usd` 与 `--max-cost-usd` 可按每次调用估价限额。视觉修复默认预览，添加 `--apply` 才会尝试修正可唯一定位的 CSS 值，并在复测失败时撤回本次修改。

### 分别使用 Snow CLI 和 Snow App

- 终端版执行 `devloop-skills init --target snow-cli`，再用 `devloop-skills mcp install --target snow-cli` 合并项目 MCP 设置。旧版 `snow` 参数仍指向终端版。
- 桌面版执行 `devloop-skills init --target snow-app` 和 `devloop-skills snow-app plugin`。在 Snow App 的插件管理页从输出目录安装，并为目标项目启用工具插件。每个项目有独立的插件 ID 与 MCP 根目录。
- `--host snow-app` 默认将任务留给桌面端接手。应用会话发现插件工具后用 `task_resume` 和 `task_dispatch` 读取任务。用应用内的 `config-manage` 核对与合并子代理和 Hook 配置，`devloop-skills snow-app setup --json` 可查看建议配置。框架不会直接写入应用数据库。

## 项目分析、协作与验收

| 需求 | 从项目根目录执行 |
| --- | --- |
| 建立文件依赖图和符号索引 | `devloop-skills graph` |
| 查引用、调用者、影响路径和相关测试 | `devloop-skills impact src/orders.ts --json` |
| 采集本机 Chrome 视觉基线 | `devloop-skills visual capture --name orders --url http://localhost:3000/orders` |
| 比对深浅主题、两种视口和实际 DOM 样式 | 将上一条的 `capture` 换成 `compare` |
| 核对角色、Hook 和宿主发现情况 | `devloop-skills activate --status --probe` |
| 预览按任务选择的角色与宿主 | `devloop-skills run "订单查询 API 和前端" --team auto --host codex --assign reviewer=snow-cli --dry-run -- npm test` |
| 检索决策与历史依据 | `devloop-skills memory search 订单` |
| 按文件与 Git 变更更新受影响的知识 | `devloop-skills watch --once`，去掉 `--once` 在前台持续监听 |
| 审查项目约定、依赖边界与样式 | `devloop-skills audit --json` |
| 离线场景评测或实际模型编码 | `devloop-skills benchmark` 或 `devloop-skills benchmark --host codex` |

项目初始化会自动配置所选宿主支持的本地角色和 Hook。用 `activate` 修复缺失项，已定制的配置会保留。按需安装 Go、Python 和 Chrome。开发本仓库时先运行 `npm ci`。真实模型评测和多角色开发会调用已登录的宿主。用 `--team auto` 启动协作，省略时保持单角色模式。

## 技能

后端开发可查阅 [Go 请求与事务生命周期](skills/backend-engineering/references/go-services.md)和 [Spring Boot 事务边界](skills/backend-engineering/references/spring-services.md)。跨会话和并行开发可查阅[任务恢复](skills/autonomous-development/references/task-recovery.md)与[任务依赖示例](skills/subagent-orchestration/references/waves.md)。

在源码仓库运行 `node evals/skills/compare.mjs` 可离线检查场景覆盖和技能引用。[评测指南](https://github.com/BaSui01/devloop-skills/tree/main/evals/skills)说明了如何按需调用真实模型，以及各项结果能证明什么。

每个技能在自己的目录内提供判断依据和案例。需要时再查阅[React 请求竞态](skills/react-typescript-engineering/references/data-and-rendering.md)、[参考页面选择](skills/design-system/references/screen-map.md)、[Web 平台能力选型](skills/modern-web-guidance/guides/ui-components/navigation-drawer.md)、[浏览器测量](skills/ui-verification/references/browser-probes.md)和[运行时排查](skills/browser-devtools-debugging/references/runtime-triage.md)。指南内标明了本次参考的社区资料，单独安装技能后也能离线使用。

**技能出处。** [`modern-web-guidance`](skills/modern-web-guidance/SKILL.md) 原样引入自 [GoogleChrome/modern-web-guidance](https://github.com/GoogleChrome/modern-web-guidance/tree/main/skills/modern-web-guidance)（Apache-2.0），固定提交与内容摘要记录在 [upstream-skills.json](upstream-skills.json)，可用 `npm run skills:upstream -- sync modern-web-guidance --ref main` 同步上游。其余技能均为 DevLoop 原创。每个技能的出处与参考资料见 [SKILL_SOURCES.md](SKILL_SOURCES.md)，再分发的第三方内容见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

| 技能 | 职责 | 输出 |
| --- | --- | --- |
| [project-understanding](skills/project-understanding/SKILL.md) | 项目理解 | 入口、调用链和模块关系 |
| [project-conventions](skills/project-conventions/SKILL.md) | 工程约定 | 同类实现、共享封装和项目检查 |
| [design-system](skills/design-system/SKILL.md) | 设计一致性 | 参考页面、组件、主题与交互状态 |
| [business-understanding](skills/business-understanding/SKILL.md) | 业务理解 | 权限、状态和契约证据 |
| [context-management](skills/context-management/SKILL.md) | 上下文管理 | 增量更新和失效核对 |
| [autonomous-development](skills/autonomous-development/SKILL.md) | 自主执行 | 有预算的任务和验收记录 |
| [`grilling`](skills/grilling/SKILL.md) | 「grill 我」「压测这个方案」 | 按设计树逐轮提问，一次问完已解锁的问题，每题附推荐答案 |
| [`decision-notes`](skills/decision-notes/SKILL.md) | 非平凡决策、被取代的选择、缺陷复盘 | `.agents/notes/<lifecycle>/<class>/` 笔记、被否方案、`verify-notes` 校验 |
| [`plan-execute`](skills/plan-execute/SKILL.md) | 「开始执行这个计划」「重构这个模块」 | 冻结批次、跟踪待办、每批门禁 |
| [`diagnosing-bugs`](skills/diagnosing-bugs/SKILL.md) | 缺陷或性能回退 | 复现、收窄层级、插桩、定位根因 |
| [`ui-verification`](skills/ui-verification/SKILL.md) | 布局、间距、颜色或响应式缺陷 | 量化几何、运行时证据、最小修改、同一路径复验 |
| [`skill-install`](skills/skill-install/SKILL.md) | 技能链接，或安装/更新/卸载技能 | 核实来源、选择作用域、安装、回读结果 |
| [`handoff`](skills/handoff/SKILL.md) | 会话结束，换 Agent 继续 | 压缩状态、决策与下一步 |
| [`evaluation-engineering`](skills/evaluation-engineering/SKILL.md) | 设计基准或对照实验 | 可复现的基线、差异和退化项 |
| [`continuous-learning`](skills/continuous-learning/SKILL.md) | 从成败和纠正中学习 | 限定范围、复核来源的候选经验 |
| [`skill-evolution`](skills/skill-evolution/SKILL.md) | 改进技能或回滚退化 | 候选补丁、对照结果和恢复依据 |
| [`requirement-tracing`](skills/requirement-tracing/SKILL.md) | 多项需求验收 | 需求、实现、验证和缺口逐项对应 |
| [`code-review`](skills/code-review/SKILL.md) | 独立审查代码变更 | 定位触发条件、影响与验证缺口 |
| [`architecture-engineering`](skills/architecture-engineering/SKILL.md) | 架构设计或模块拆分 | 依赖方向、所有权与迁移顺序 |
| [`testing-engineering`](skills/testing-engineering/SKILL.md) | 测试设计或回归选择 | 按风险选择测试并验证缺陷检出能力 |
| [`database-engineering`](skills/database-engineering/SKILL.md) | 数据库迁移和事务变更 | 兼容性、并发一致性与恢复验证 |
| [`security-engineering`](skills/security-engineering/SKILL.md) | 权限、租户或隐私策略变更 | 服务端拒绝路径与数据边界验证 |
| [`performance-engineering`](skills/performance-engineering/SKILL.md) | 性能瓶颈或回归 | 对照负载与资源开销 |
| [`refactoring`](skills/refactoring/SKILL.md) | 渐进式重构 | 兼容路径与行为对照 |
| [`api-contract-engineering`](skills/api-contract-engineering/SKILL.md) | 接口版本或契约演进 | 兼容矩阵与消费者同步 |
| [`product-understanding`](skills/product-understanding/SKILL.md) | 产品目标或用户旅程梳理 | 可观察结果、例外和范围 |
| [`observability`](skills/observability/SKILL.md) | 运行问题定位或埋点设计 | 可验证的链路和低基数指标 |
| [`release-engineering`](skills/release-engineering/SKILL.md) | 版本发布或回滚 | 包内容、兼容性和恢复检查 |
| [`technical-debt`](skills/technical-debt/SKILL.md) | 技术债分析和治理排序 | 按变更频率、缺陷与成本排优先级 |
| [`documentation-engineering`](skills/documentation-engineering/SKILL.md) | 维护文档与示例 | 验证命令、链接与版本差异 |
| [`retro`](skills/retro/SKILL.md) | 「复盘」「有什么可改进」 | 环境改进建议，最严重的排在前面 |
| [`modern-web-guidance`](skills/modern-web-guidance/SKILL.md) | HTML、CSS 与前端 JS 开发（上游：Google Chrome） | 通过 `npx modern-web-guidance` 检索并获取 215 篇精选指南，附 Baseline 兼容回退 |
| [`react-typescript-engineering`](skills/react-typescript-engineering/SKILL.md) | React 与 TypeScript 的数据、组件和构建优化 | 类型边界、请求依赖、状态归属与渲染开销验证 |
| [`browser-devtools-debugging`](skills/browser-devtools-debugging/SKILL.md) | 调试运行中的网页、React 组件树、LCP 或内存泄漏 | 通过 DevTools MCP / Playwright 采集 Console、Network 与性能追踪 |
| [`backend-engineering`](skills/backend-engineering/SKILL.md) | Go 或 Java（Spring Boot）后端服务开发 | 模块边界、事务与幂等、结构化错误处理与并发安全 |
| [`subagent-orchestration`](skills/subagent-orchestration/SKILL.md) | 多模块并行调研、无冲突分批实现或独立代码审查 | 唯一文件负责人、自包含任务简报与证据门禁验收（适配四端原生子代理） |
| [`nodejs-typescript-engineering`](skills/nodejs-typescript-engineering/SKILL.md) | Node.js 与 TypeScript ESM、SQLite、子进程与 Zod 工程 | 显式 `.js` 导入、SQLite 原子事务、跨平台安全子进程与静态探针检查 |
| [`git-pr-delivery`](skills/git-pr-delivery/SKILL.md) | 分支规范、提交审查、冲突处理、PR 就绪与 CI 失败排查 | 范围洁净的 diff、冲突/密钥探针检查、最后修改后全量门禁复验 |
| [`python-engineering`](skills/python-engineering/SKILL.md) | Python 服务、FastAPI、异步 I/O、Pydantic 与 pytest 工程 | 显式环境解析、非阻塞异步、安全子进程与静态探针校验 |
| [`ci-cd-containers`](skills/ci-cd-containers/SKILL.md) | Dockerfile、Compose 与 GitHub Actions 流水线加固 | 固定镜像多阶段非 root 构建、最小权限工作流与流水线探针 |
| [`mcp-agent-engineering`](skills/mcp-agent-engineering/SKILL.md) | MCP 工具服务端、Hook 合约与渐进式 `SKILL.md` 设计 | 严格输入校验、读写隔离、幂等键设计与上下文预算探针 |

## 安装

### 交互式引导 CLI（推荐 — Windows / macOS / Linux 通用）

```bash
# 发布到 npm 后一键启动引导安装
npx devloop-skills@latest install

# 或直接从 GitHub 运行（无需先发 npm）
npx github:BaSui01/devloop-skills

# 静默一键安装到当前项目（推荐默认，含规则与项目避坑指南模板）
npx devloop-skills@latest install --yes

# 或全局安装到 Snow CLI / Snow App / Antigravity / Codex
npx devloop-skills@latest install --target all --scope global --with-rules --yes

# 检查本机四端安装与规则状态
npx devloop-skills@latest doctor --scope global
```

### Snow App

1. 打开 **Settings → Skills**。
2. 选择从 GitHub 安装。
3. 仓库填 `BaSui01/devloop-skills`。
4. 子目录填 `skills` 可一次发现全部技能；只装单个时填 `skills/<技能名>`。
5. 启用后刷新工具列表。

安装记录会固定一个 commit SHA，更新需要重新安装。

### 四端 × 三系统原生同步（Windows / macOS / Linux）

原生支持 **Windows、macOS、Linux** 三大系统下的 **Snow CLI、Snow App、Antigravity 与 Codex**：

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

## 贡献和发布

技能正文采用英语。新增技能时同步维护两份 README、Codex 元数据与正反例。运行 `npm test` 和 `npm run release:check`。新增技能须在 [SKILL_SOURCES.md](SKILL_SOURCES.md) 标明出处，第三方技能通过 [upstream-skills.json](upstream-skills.json) 原样引入。更多信息见 [贡献指南](CONTRIBUTING.md)、[更新记录](CHANGELOG.md)、[第三方声明](THIRD_PARTY_NOTICES.md) 和 [MIT 许可证](LICENSE)。
