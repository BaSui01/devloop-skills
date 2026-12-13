# DevLoop v1.0.0 自主递归进化与验收指南

> 完整的 25 项专题安装、迁移、守护、元进化、自我开发、预算、权限、CLI/MCP 与验收指南请查阅 [docs/v1.0.0-manual.md](docs/v1.0.0-manual.md)。

## v1.0.0 统一运行时与三大闭环

在 Node 22.13+ 上使用内置 `node:sqlite` 持久化全量历史任务、事件、反馈、诊断、记忆、技能版本、实验、Canary、代际谱系、预算与审计（不再截断 50 条任务历史，并在首次启动时事务性自动备份并迁移 v0.5.0/v0.6.0 旧数据）。

```sh
devloop-skills init
devloop-skills status
devloop-skills autonomy once
devloop-skills autonomy once --apply --skill code-review
devloop-skills generations run --generations 3
devloop-skills self inspect
devloop-skills dashboard --port 4317
```

## 本地调度（含兼容 v0.6.0 模式）

在 Node 22.13+ 或 24 上使用内置 SQLite。其他命令保留原运行环境。默认每 60 秒轮询一次，用 Ctrl+C 停止，重新运行继续。调度器在前台运行，系统重启后的拉起交给进程管理器。

```sh
devloop-skills autonomy once
devloop-skills autonomy status
devloop-skills autonomy daemon --interval 60
devloop-skills autonomy daemon --apply --skill code-review --judge /path/judge.mjs --holdout /path/holdout.mjs --daily 24 --observe 3
devloop-skills autonomy daemon --source scripts/adaptive.mjs --generator /path/generate.mjs --generations 2 --judge /path/judge.mjs --holdout /path/holdout.mjs
```

默认从现有任务 JSON 增量记录已关闭任务、反馈和失败摘要，运行经验挖掘。SQLite 保存于 .agents/state，status 显示最近 30 条事件和实验。未轮询到且已经移出历史窗口的任务无法补录。追加 `--host codex -- npm test` 可每轮恢复一个 continuous 任务，沿用任务预算。审批与阻塞仍然生效。

技能模式仅修改显式指定的技能源码。已确认经验可直接进入候选。两个不同任务都报告使用该技能且同一失败检查随后恢复时，也能生成固定格式的提醒。首尾两个位置分别进行两轮配对比较，主评测和保留评测每轮均需提升并提供用例。采用两组平均增益中较小值最高的候选。试用期间按后续反馈中的 skills 判断关联，出现纠正、回归或虚假完成就回滚。默认累计三个首次通过的关联任务后转为稳定，自动生成的提醒此时才写入记忆。无反馈会保持观察。复制安装需要另行同步。

累计至少八次有结论的技能实验后，调度器尝试调整失败频率、历史收益和重试次数的排序权重。较早样本和最近四个保留样本上的前半数候选收益都提高才采用。再次调整需要四个新结论。回放仅反映已执行实验。

源码模式从标准输入向生成器发送包含 target、before、generation、evidence、prior 的 JSON。生成器输出完整源码。评测器从 DEVLOOP_INPUT_FILE 读取输入，按下文协议输出分数和用例。胜出版本在下一轮成为基线，研究快照位于 .agents/state/research，保留当前运行源码。

生成器和两个评测器均为用户提供的可信 Node 脚本，使用绝对路径，在临时目录以当前账号权限运行。每日 UTC 预算按启动前保守预留，技能一组占 16 次，源码一代占 9 次。脚本内部模型费用、任务执行预算另计。两个脚本的内容必须不同，样本独立性由评测设计保证。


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
