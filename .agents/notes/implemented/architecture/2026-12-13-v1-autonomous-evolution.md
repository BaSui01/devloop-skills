# Agent Note: DevLoop v1.0.0 自主递归自我进化架构
Status: implemented

## Problem

v0.6.0 依赖零散的 JSON 文件持久化（且任务历史截断为最近 50 条）、前台轮询调度、固定模板经验生成与文本追加式技能优化，缺少内置多维评测器、通用知识脱敏迁移、完整预算/权限治理、独立恢复内核以及能够实际编译测试并切换多代进化器源码的递归自我进化闭环。

## Decision

构建统一的分层 TypeScript 核心架构：以 SQLite (`node:sqlite`, `.agents/state/devloop.sqlite`) 为唯一权威本地存储并支持从 v0.5/v0.6 JSON 与 `evolution.sqlite` 自动备份幂等迁移；建立持久化队列、租约调度 (`DevLoopRuntime`) 与跨平台守护服务管理；构建统一事件总线与宿主适配器；实现自动反馈、语义根因聚簇、15 类全生命周期记忆与红绿自动 Benchmark 生成器；实现 A–H 多策略 Skill 进化、统计配对检验与独立保留集评测；实现原子提升/副本同步、Canary 灰度与自动回滚黑名单、跨项目强脱敏迁移、全局上限不可被项目放宽的独立 `PolicyEngine` 与零复杂依赖 `RecoveryKernel` (`bin/supervisor.mjs`)；打通基于独立不可变外部评测器的多代源码级递归进化闭环 (`Gen 0 -> Gen 1 -> Gen 2 -> Gen 3`) 及自我开发控制器，同步升级 CLI、MCP 与 13 视图 Dashboard。

## Alternatives considered

- 继续扩展原有散落的 JSON 与 MJS 脚本：会导致跨进程锁竞争、状态裂脑、50 条历史丢失以及无法安全支撑多代源码构建与版本切换。
- 完全依赖外部用户脚本作为生成器与评测器：无法在开箱即用状态下完成自动闭环，已改为内置可运行生成器/独立评测器同时保留外部插件扩展协议。
- 让候选进化算法自包含评价函数：会导致自评分膨胀，已抽离为受保护的不可变外部评测器 (`src/meta-evolution/evaluator.ts`)。

## Consequences

- `npm run build`、`npm run validate`（36 项技能）、`node scripts/verify-notes.mjs`、`npm test`（118 项测试，含 Chrome 真实浏览器与 E01–E35 验收场景）、`npm run release:check` 及 100 项 `suite` 均已在本机 Linux (`Node v24.24.0`) 全部通过。
- 验证了 `devloop-skills-1.0.0.tgz` 在全新隔离目录安装、初始化、任务执行、多代编译自进化、守护启停、回滚及卸载全流程。
- 项目配置文件只能收紧而不能放宽全局安全边界（付费模型调用、自修改源码、跨项目共享、系统服务安装默认关闭）；真实 7 天/30 天物理墙钟稳定性、实时付费模型账单、物理 macOS/Windows 设备守护及 Snow App 桌面端点击未在本次窗口实测，均已在文档与报告中明确注明并附可执行配置工具。
