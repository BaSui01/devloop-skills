# Agent Note: 让技能按场景提供可核查的工程做法
Status: implemented

## Problem

工程技能只列原则时，代理仍需自行推断何时串行请求、怎样判断回填结束或怎样排除误报。五个前端技能与社区项目存在名称或主题重合，历史提交未标明逐项上游。

## Decision

保留现有技能 ID，把决定下一步的规则放在正文，较长的案例、只读测量函数随技能目录一起安装。正文或指南就近注明本轮参考的社区资料。React、Web 和浏览器调试三个入口移除 Codex 校验不接受的可选 `enable: true`，保留工具清单和 `allow_implicit_invocation`。

## 来源核对

截至 `caae013`，在仓库内能追溯到下面的新增提交。独立安装的社区技能和今天找到的同名项目只能说明有相应资料。未发现能逐项证明当年直接导入的记录。

| 技能 | 首次加入 | 这次参考的做法 |
| --- | --- | --- |
| react-typescript-engineering | 6ef9bbc | [Vercel React](https://skills.sh/vercel-labs/agent-skills/vercel-react-best-practices) 的请求依赖、[组合模式](https://skills.sh/vercel-labs/agent-skills/vercel-composition-patterns) 的状态归属 |
| design-system | 855605e | [Anthropic](https://skills.sh/anthropics/skills/frontend-design) 的内容层次、[Vercel](https://skills.sh/vercel-labs/agent-skills/web-design-guidelines) 的交互检查 |
| modern-web-guidance | 6ef9bbc | [Google Chrome](https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/SKILL.md) 按用户意图查询能力并检查回退条件 |
| ui-verification | 9988c19 | [mblode](https://github.com/mblode/agent-skills/blob/main/skills/ui-verification/SKILL.md) 的聚焦测量和 [Anthropic](https://skills.sh/anthropics/skills/webapp-testing) 的页面检查顺序 |
| browser-devtools-debugging | 6ef9bbc | [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/skills/chrome-devtools/SKILL.md) 的页面定位、快照及请求追踪 |

## Alternatives considered

- 直接镜像上游可以复用全部规则，代价是引入不同的工具权限、框架假设和更新流程。
- 只链接社区网站可以节约维护量，但单独安装技能后离线环境无法获得关键步骤。

## Consequences

- 5 个前端技能和 17 个工程技能提供了本地判断依据。社区资料版本仍可能变化，更新时须复核目标宿主、浏览器或数据库版本。
- `node bin/cli.mjs validate` 通过 36 项，Codex 的 quick_validate 通过本轮 22 项。`npm test` 通过 118 项。用 npm 包在临时项目逐个安装，检查了两种项目技能目录中的 44 份副本及其相对引用。
- 在相同 Chrome 样例中，旧片段会选中第一个匹配项，目标缺失时抛错。新的测量函数区分零个和多个目标，并报告按钮中心被遮挡。未用真实模型测试自动触发率。
