# Skill sources · 技能出处

Every skill in [`skills/`](skills/) is listed here with its origin. `npm run validate` fails when a skill is missing from this file.

本文件列出 [`skills/`](skills/) 中每个技能的出处。新增技能未登记时，`npm run validate` 会报错。

## Vendored verbatim · 原样引入的第三方技能

These folders are byte-for-byte copies of the upstream skill at the pinned commit. Their origin, license and digest are recorded in [`upstream-skills.json`](upstream-skills.json) and checked by `npm run skills:upstream -- check`. Do not edit them by hand; update with `npm run skills:upstream -- sync <id> [--ref main]`.

以下目录与上游指定提交逐字节一致，来源、许可证与摘要记录在 [`upstream-skills.json`](upstream-skills.json)。请勿手工修改，使用 `npm run skills:upstream -- sync <id> [--ref main]` 同步。

| Skill | Upstream | Revision | License | Local additions |
| --- | --- | --- | --- | --- |
| [`modern-web-guidance`](skills/modern-web-guidance/SKILL.md) | [GoogleChrome/modern-web-guidance](https://github.com/GoogleChrome/modern-web-guidance/tree/main/skills/modern-web-guidance) by Google Chrome | [`583b65a`](https://github.com/GoogleChrome/modern-web-guidance/tree/583b65a74d801452949eee62242c1e432b804b1e/skills/modern-web-guidance) | [Apache-2.0](licenses/modern-web-guidance/LICENSE) | `agents/openai.yaml` (Codex display metadata) |

The skill fetches its search and retrieval CLI at runtime with `npx -y modern-web-guidance@latest`, published by the same project. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

该技能运行时通过 `npx -y modern-web-guidance@latest` 获取同一项目发布的检索 CLI。详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## Original DevLoop skills · DevLoop 原创技能

Written for DevLoop by BaSui01 under the repository's [MIT license](LICENSE). The references below informed each skill; no third-party text is copied. Each skill also credits its references next to the decisions they shaped.

以下技能由 BaSui01 为 DevLoop 编写，遵循仓库 [MIT 许可证](LICENSE)。下表列出各技能参考的社区资料（未复制第三方原文），技能正文内也在相应决策处标注了来源。

| Skill | Informed by |
| --- | --- |
| [`api-contract-engineering`](skills/api-contract-engineering/SKILL.md) | [ECC API Design](https://github.com/affaan-m/ecc/blob/main/skills/api-design/SKILL.md) |
| [`architecture-engineering`](skills/architecture-engineering/SKILL.md) | [Matt Pocock — Improve Codebase Architecture](https://github.com/mattpocock/skills/blob/main/skills/engineering/improve-codebase-architecture/SKILL.md) |
| [`autonomous-development`](skills/autonomous-development/SKILL.md) | [Anthropic — Effective harnesses for long-running agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents) |
| [`backend-engineering`](skills/backend-engineering/SKILL.md) | [ECC Go patterns](https://github.com/affaan-m/ecc/blob/main/skills/golang-patterns/SKILL.md), [ECC Spring Boot patterns](https://github.com/affaan-m/ecc/blob/main/skills/springboot-patterns/SKILL.md), [Spring transaction annotations](https://docs.spring.io/spring-framework/reference/data-access/transaction/declarative/annotations.html) |
| [`browser-devtools-debugging`](skills/browser-devtools-debugging/SKILL.md) | [Chrome DevTools MCP skill](https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/skills/chrome-devtools/SKILL.md) |
| [`business-understanding`](skills/business-understanding/SKILL.md) | [Domain-Driven Design](https://skills.sh/wondelai/skills/domain-driven-design) |
| [`ci-cd-containers`](skills/ci-cd-containers/SKILL.md) | Original DevLoop container hardening and least-privilege CI workflow practices |
| [`code-review`](skills/code-review/SKILL.md) | [Addy Osmani — Code Review and Quality](https://github.com/addyosmani/agent-skills/blob/main/skills/code-review-and-quality/SKILL.md) |
| [`context-management`](skills/context-management/SKILL.md) | [Addy Osmani — Context Engineering](https://github.com/addyosmani/agent-skills/blob/main/skills/context-engineering/SKILL.md) |
| [`continuous-learning`](skills/continuous-learning/SKILL.md) | [ECC Continuous Learning v2](https://github.com/affaan-m/ecc/blob/main/skills/continuous-learning-v2/SKILL.md) |
| [`database-engineering`](skills/database-engineering/SKILL.md) | [Supabase Postgres Best Practices](https://skills.sh/supabase/agent-skills/supabase-postgres-best-practices), [PostgreSQL ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html) |
| [`decision-notes`](skills/decision-notes/SKILL.md) | [Addy Osmani — Documentation and ADRs](https://github.com/addyosmani/agent-skills/blob/main/skills/documentation-and-adrs/SKILL.md) |
| [`design-system`](skills/design-system/SKILL.md) | [Extract Design System](https://skills.sh/arvindrk/extract-design-system/extract-design-system), [Anthropic Frontend Design](https://skills.sh/anthropics/skills/frontend-design), [Vercel Web Interface Guidelines](https://github.com/vercel-labs/web-interface-guidelines/blob/434b7f91364665f2f733b310ec54809bf8f37937/command.md) |
| [`diagnosing-bugs`](skills/diagnosing-bugs/SKILL.md) | [Matt Pocock — Diagnosing Bugs](https://github.com/mattpocock/skills/blob/main/skills/engineering/diagnosing-bugs/SKILL.md) |
| [`documentation-engineering`](skills/documentation-engineering/SKILL.md) | [Addy Osmani — Documentation and ADRs](https://github.com/addyosmani/agent-skills/blob/main/skills/documentation-and-adrs/SKILL.md) |
| [`evaluation-engineering`](skills/evaluation-engineering/SKILL.md) | [Agent Skills — Evaluating skills](https://agentskills.io/skill-creation/evaluating-skills) |
| [`git-pr-delivery`](skills/git-pr-delivery/SKILL.md) | Original DevLoop delivery hygiene & CI recovery workflow |
| [`grilling`](skills/grilling/SKILL.md) | [Matt Pocock — Grilling](https://github.com/mattpocock/skills/blob/main/skills/productivity/grilling/SKILL.md) |
| [`handoff`](skills/handoff/SKILL.md) | [Matt Pocock — Handoff](https://github.com/mattpocock/skills/blob/main/skills/productivity/handoff/SKILL.md) |
| [`mcp-agent-engineering`](skills/mcp-agent-engineering/SKILL.md) | Original DevLoop MCP tool schema, hook, and [Agent Skills specification](https://agentskills.io/specification) practices |
| [`nodejs-typescript-engineering`](skills/nodejs-typescript-engineering/SKILL.md) | Original DevLoop Node.js/TypeScript ESM, SQLite, and subprocess patterns |
| [`observability`](skills/observability/SKILL.md) | [Addy Osmani — Observability and Instrumentation](https://github.com/addyosmani/agent-skills/blob/main/skills/observability-and-instrumentation/SKILL.md) |
| [`performance-engineering`](skills/performance-engineering/SKILL.md) | [Addy Osmani — Performance Optimization](https://github.com/addyosmani/agent-skills/blob/main/skills/performance-optimization/SKILL.md) |
| [`plan-execute`](skills/plan-execute/SKILL.md) | [Addy Osmani — Planning and Task Breakdown](https://github.com/addyosmani/agent-skills/blob/main/skills/planning-and-task-breakdown/SKILL.md), [Superpowers — Executing Plans](https://github.com/obra/superpowers/blob/main/skills/executing-plans/SKILL.md) |
| [`product-understanding`](skills/product-understanding/SKILL.md) | [Addy Osmani — Spec-Driven Development](https://github.com/addyosmani/agent-skills/blob/main/skills/spec-driven-development/SKILL.md) |
| [`project-conventions`](skills/project-conventions/SKILL.md) | [ECC Coding Standards](https://github.com/affaan-m/ecc/blob/main/skills/coding-standards/SKILL.md) |
| [`project-understanding`](skills/project-understanding/SKILL.md) | [ECC Codebase Onboarding](https://github.com/affaan-m/ecc/blob/main/skills/codebase-onboarding/SKILL.md) |
| [`python-engineering`](skills/python-engineering/SKILL.md) | Original DevLoop Python async, Pydantic boundary, and pytest isolation workflow |
| [`react-typescript-engineering`](skills/react-typescript-engineering/SKILL.md) | [Vercel React Best Practices](https://skills.sh/vercel-labs/agent-skills/vercel-react-best-practices), [Vercel Composition Patterns](https://skills.sh/vercel-labs/agent-skills/vercel-composition-patterns) |
| [`refactoring`](skills/refactoring/SKILL.md) | [Martin Fowler — Branch by Abstraction](https://martinfowler.com/bliki/BranchByAbstraction.html) |
| [`release-engineering`](skills/release-engineering/SKILL.md) | [Baoyu Release Skills](https://skills.sh/jimliu/baoyu-skills/release-skills) |
| [`requirement-tracing`](skills/requirement-tracing/SKILL.md) | [Addy Osmani — Spec-Driven Development](https://github.com/addyosmani/agent-skills/blob/main/skills/spec-driven-development/SKILL.md) |
| [`retro`](skills/retro/SKILL.md) | [ECC Brownfield Retrospective](https://github.com/affaan-m/ecc/blob/main/skills/brownfield-retrospective/SKILL.md) |
| [`security-engineering`](skills/security-engineering/SKILL.md) | [Addy Osmani — Security and Hardening](https://github.com/addyosmani/agent-skills/blob/main/skills/security-and-hardening/SKILL.md) |
| [`skill-evolution`](skills/skill-evolution/SKILL.md) | [Agent Skills — Best practices](https://agentskills.io/skill-creation/best-practices), [Agent Skills — Evaluating skills](https://agentskills.io/skill-creation/evaluating-skills) |
| [`skill-install`](skills/skill-install/SKILL.md) | [OpenAI Skill Installer](https://github.com/openai/skills/blob/main/skills/.system/skill-installer/SKILL.md) |
| [`subagent-orchestration`](skills/subagent-orchestration/SKILL.md) | [Superpowers — Dispatching Parallel Agents](https://github.com/obra/superpowers/blob/main/skills/dispatching-parallel-agents/SKILL.md) |
| [`technical-debt`](skills/technical-debt/SKILL.md) | [Anthropic — Tech Debt](https://github.com/anthropics/knowledge-work-plugins/blob/main/engineering/skills/tech-debt/SKILL.md) |
| [`testing-engineering`](skills/testing-engineering/SKILL.md) | [Matt Pocock — TDD](https://github.com/mattpocock/skills/blob/main/skills/engineering/tdd/SKILL.md) |
| [`ui-verification`](skills/ui-verification/SKILL.md) | [mblode UI Verification](https://github.com/mblode/agent-skills/blob/main/skills/ui-verification/SKILL.md), [Anthropic Webapp Testing](https://skills.sh/anthropics/skills/webapp-testing), [Playwright best practices](https://playwright.dev/docs/best-practices) |
