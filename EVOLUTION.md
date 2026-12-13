# DevLoop 0.5.0 进化与验收

源码检出后先运行 `npm ci` 和 `npm run build`。示例使用已安装的可执行文件，在源码目录可改用 `node bin/cli.mjs`。

## 记录与反馈

用 `task start` 或 `run` 启动工作。每条 `--accept` 对应一个独立验收项，`--require` 要求文件证据。完成前检查当前文件指纹和所有已登记的检查。人工验收描述仍需核对真实性。任务状态保存在本机 .agents/state，当前任务以及最近 50 个历史任务参与分析。旧版缺失的数据无法追溯。

```sh
devloop-skills evolve trajectory
devloop-skills evolve feedback TASK_ID --file feedback.json
devloop-skills learn mine
devloop-skills learn list
devloop-skills evolve diagnose
devloop-skills evolve prevent "修改订单接口"
devloop-skills evolve analyze
devloop-skills dashboard
```

feedback.json 只填已经观察到的字段。模型、费用、Token 和实际采用的技能不能从推荐列表推算。示例使用虚构数据。

```json
{
  "model": "example-v1",
  "skills": ["code-review"],
  "corrected": false,
  "regression": false,
  "falseCompletion": false,
  "questions": 0,
  "tokens": 5200,
  "relevant": ["src/orders.ts", "tests/orders.ts"]
}
```

任务关闭后按 ID 提交，重复提交替换所给字段。可用 cause 填写简短的原因代号，用 memory 对象将实际检索到的记忆 ID 映射到 helpful、neutral 或 harmful。不要记录密钥、私有日志或个人数据。trajectory 展示本地验收描述、文件路径、调用和检查摘要。MCP 的 evolution_report 仅提供分组统计。

成功率按已关闭任务计算，取消计入分母。首次通过要求完成且无失败检查。恢复率只看有过失败检查的任务。重复失败率统计在更早任务中出现相同检查摘要和退出码的失败任务占比。验收覆盖按已记录条件和完成证据计算。上下文准确率和召回率只使用有相关文件标注的任务。每次成功成本用所有已关闭任务的总消耗除以成功数，数据不齐显示为空。不同宿主可能参与同一任务，分组不可相加。建议只比较输入和执行条件相近的组。

run 记录每轮文件、记忆、建议技能的源码哈希、上下文指纹和修改路径。上下文排序仅在已匹配的文件中使用同范围反馈，调整幅度不超过 30%。文案、一般任务和架构任务分别使用 1500、4000、8000 的保守字节预算。相似任务有至少两个同类样本时，按成功比例和每次成功调用数推荐历史策略。使用者选择具体宿主和授权范围。单个新任务使用 `run --team adaptive` 时，只在同一宿主有可比较的成功样本时选择多人协作，默认单人。对 Codex 重复传入 `--model ID` 可限制候选模型，优先选择相似任务上的推荐项，缺少历史时使用第一项。用 `--dry-run` 预览。记录的是请求的模型，实际使用情况以反馈为准。

## 从经验到技能

重复失败按检查摘要、退出码和原因摘要聚合。多次首次成功且有已使用技能反馈的记录可以生成策略候选。使用 `learn suggest "观察"` 提交纠正。用 `learn approve ID --lesson "适用条件和做法"` 确认经验，或 `learn reject ID` 拒绝。用 `evolve memories` 复核来源和反馈，用 `memory archive ID` 归档，`memory restore ID` 恢复。过期来源先复查。

跨项目分享需要提供已经抽象的经验。用 `evolve share MEMORY_ID --lesson "通用经验" > lesson.json` 导出，复核内容后放进目标项目，再用 `evolve import --file lesson.json` 生成待审候选。文件只带版本和新写的经验。格式检查无法识别全部业务隐私。

在包含 skills 目录的源码项目中操作。使用 `evolve propose SKILL --auto` 可以从与技能名称相关的已确认项目级经验中生成候选补丁。提案也可以使用已确认记忆、单条 --lesson 或完整候选文件 --file。

```sh
devloop-skills evolve propose code-review --memory MEMORY_ID
devloop-skills evolve diff PROPOSAL_ID
devloop-skills evolve evaluate PROPOSAL_ID --repeat 2 --timeout 60 -- node /absolute/path/to/evaluator.mjs
devloop-skills evolve promote PROPOSAL_ID
devloop-skills evolve rollback PROPOSAL_ID
```

评测器在新的临时目录中运行，继承本机环境和权限。只使用已审查的命令。DEVLOOP_SKILL_FILE 指向当轮输入，DEVLOOP_TRIAL 是轮次。标准输出为 0 到 100 的数字或带 score、cases 和 veto 的 JSON。cases 使用 id 和布尔 ok。评测会交替顺序执行新旧版本，平均分必须提升，每对分数不能下降，单项不能退化，否决项必须通过。评测失败会撤销此前的提升资格。提升和回滚均检查文件是否被其他人改动。同步到已安装副本请按项目的安装方式处理。

真实模型评测可将上述评测器替换为本仓库 scripts/evaluate-skill.mjs 的绝对路径并追加 --host codex --case reuse。每次评测会调用登录账号，新旧版本分别运行，按场景和重复次数预算额度，超时上限 300 秒。两项内置任务用于验证复用和权限，不能代表其他类型任务的质量。

## 回归与对照

```sh
devloop-skills suite --split development --json > baseline.json
devloop-skills suite --split development --baseline baseline.json
devloop-skills suite --split holdout
devloop-skills matrix codex.json snow.json antigravity.json
```

suite 提供 80 个开发场景和 20 个保留场景，源码中可见，检查框架行为。matrix 接受同组 `benchmark --host HOST --json` 的输出。直接指定多个 --host 会发起真实调用。Snow App 需要独立桥接。业务状态机和技术债示例见 [GOVERNANCE.md](GOVERNANCE.md)。

## 依赖和配置对照实验

使用 `devloop-skills evolve research package.json --file candidate.json -- node /absolute/path/to/check.mjs` 对比两份已准备的依赖清单。每次调用只提供当轮文件，路径由 DEVLOOP_INPUT_FILE 指定。评测程序负责准备固定样例、运行兼容性或性能检查并返回与技能评测相同的分数和失败项。结果存入 .agents/state/research。命令不会替换原项目配置。
