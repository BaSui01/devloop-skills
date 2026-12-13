import type {
  ChangeItem,
  DashboardData,
  EvolutionDimension,
  EvolutionMetricKey,
  FileIndexNode,
  TaskCheckpoint,
} from "./types.js";
import {
  boxSection,
  chipList,
  count,
  decimalFmt,
  emptyState,
  esc,
  labelTag,
  lineItem,
  linkTo,
  meterBar,
  metricsGrid,
  percentFmt,
  qs,
  statusTag,
  time,
  usdFmt,
} from "./format.js";
import { renderDiagram } from "./graph.js";

export const DIMENSIONS: Record<EvolutionDimension, string> = {
  versions: "版本",
  hosts: "宿主",
  models: "模型",
  skills: "技能",
  strategies: "协作方式",
};

export function searchable<T>(
  items: T[],
  renderItem: (item: T) => string,
  placeholder: string,
  blank: string,
): string {
  if (!items.length) return blank;
  const area = `<div class="filter"><input type="search" aria-label="${esc(placeholder)}" placeholder="${esc(placeholder)}"><span id="matches"></span></div><div id="items"></div>`;

  queueMicrotask(() => {
    const field = qs<HTMLInputElement>("#view input");
    if (!field) return;
    const update = (): void => {
      const query = field.value.toLowerCase().trim();
      const subset = items.filter((it) =>
        JSON.stringify(it).toLowerCase().includes(query),
      );
      const matchesEl = qs("#matches");
      const itemsEl = qs("#items");
      if (matchesEl) matchesEl.textContent = `${count(subset.length)} 条`;
      if (itemsEl) {
        itemsEl.innerHTML =
          subset.slice(0, 200).map(renderItem).join("") ||
          emptyState("没有符合条件的记录，请更换关键词");
        if (subset.length > 200) {
          itemsEl.innerHTML += emptyState(
            "已显示前 200 条，可继续输入关键词缩小范围",
          );
        }
      }
    };
    field.addEventListener("input", update);
    update();
  });

  return area;
}

function renderSummary(data: DashboardData): string {
  const t = data.current;
  if (!t) {
    return emptyState(
      "当前没有任务。可在终端创建任务后刷新。",
      'devloop-skills task start "目标"',
    );
  }
  const scopeText =
    t.scope.map((p) => (p === "." ? "项目根目录" : p)).join("、") || "未记录";
  return `<div class="summary">
    ${statusTag(t.phase)}
    <h3>${esc(t.goal)}</h3>
    <small>工作范围　${esc(scopeText)}</small>
    ${meterBar("检查次数", t.attempts, t.budget)}
    ${meterBar("角色调用", t.usage.calls, t.usage.maxCalls)}
    ${linkTo("checks", "查看验收记录")}
  </div>`;
}

export function renderChangeItem(item: ChangeItem): string {
  const mark = item.status === "??" ? "新增" : item.status.trim();
  const diff =
    item.plus !== undefined
      ? `<span class="delta">+${item.plus} <em>−${item.minus ?? 0}</em></span>`
      : "";
  return lineItem(
    item.path,
    "",
    diff + labelTag(mark, mark === "D" ? "amber" : "blue"),
  );
}

function renderTaskItem(t: TaskCheckpoint): string {
  return `<details>
    <summary>${statusTag(t.phase)} ${esc(t.goal)}</summary>
    ${lineItem(`检查 ${t.checks.length} 次`, t.evidence.join(" · ") || "无已记录证据")}
  </details>`;
}

export function renderHome(
  data: DashboardData,
  fileIndex: FileIndexNode[],
  selected: string | undefined,
): string {
  const g = data.graph;
  const topMetrics = metricsGrid([
    ["索引文件", g.files.length, "graph"],
    ["符号定义", g.available ? g.symbols : null, "graph"],
    ["依赖记录", g.available ? g.edges : null, "graph"],
    ["工作区变更", data.changes?.length, "changes"],
    ["项目记忆", data.memory.length, "memory"],
  ]);

  const changesHtml =
    data.changes?.slice(0, 4).map(renderChangeItem).join("") ||
    emptyState(data.changes ? "未发现可显示的改动" : "工作区未连接 Git");

  const memoryHtml =
    data.memory
      .slice(0, 3)
      .map((item) =>
        lineItem(
          item.text.split(" — ")[0] ?? item.text,
          "",
          labelTag(item.stale ? "需复核" : item.kind, item.stale ? "amber" : ""),
        ),
      )
      .join("") || emptyState("尚无决策记录");

  const stackHtml = g.stack.length ? boxSection("项目技术栈", chipList(g.stack)) : "";

  return `${topMetrics}
    <div class="primary">
      <div id="map">${renderDiagram(g, fileIndex, selected, "home")}</div>
      ${boxSection("当前任务", renderSummary(data), "tasks")}
    </div>
    <div class="split">
      ${boxSection("文件变更", changesHtml, "changes")}
      ${boxSection("项目记忆", memoryHtml, "memory")}
    </div>
    ${stackHtml}`;
}

export function renderTasks(data: DashboardData): string {
  const t = data.current;
  const budget = t?.usage;
  const budgetHtml =
    budget && t
      ? lineItem("执行模式", t.mode) +
        lineItem(
          "时间范围",
          time(budget.startedAt)
            ? `${time(budget.startedAt)} 至 ${time(budget.deadline) || "未设截止"}`
            : "暂无计时记录",
        ) +
        lineItem(
          "预计费用",
          budget.estimatedCostUsd == null
            ? "未提供费用数据"
            : `$${budget.estimatedCostUsd}${budget.maxCostUsd == null ? "" : ` / $${budget.maxCostUsd}`}`,
        ) +
        (budget.lastBlock ? lineItem("最近阻塞", budget.lastBlock) : "")
      : emptyState("暂无预算");

  return `<div class="split">
      ${boxSection("当前任务", renderSummary(data))}
      ${boxSection("执行预算", budgetHtml)}
    </div>
    ${boxSection("待执行", data.queue.map(renderTaskItem).join("") || emptyState("队列为空"))}
    ${boxSection("历史任务", data.history.map(renderTaskItem).join("") || emptyState("尚无历史任务"))}`;
}

export function renderAgents(data: DashboardData): string {
  const events = data.current?.usage.events ?? [];
  const team = data.parallel;
  const parallel = team.workers.length
    ? boxSection(
        "并行任务",
        lineItem("运行状态", `${team.status}　${count(team.calls)} 次调用`) +
          team.workers
            .map((w) =>
              lineItem(
                w.goal || w.id,
                [
                  w.host,
                  w.scope.join("、"),
                  w.dependsOn.length ? `依赖 ${w.dependsOn.join("、")}` : "",
                  w.files.join("、"),
                ]
                  .filter(Boolean)
                  .join("　"),
                statusTag(w.status),
              ),
            )
            .join(""),
      )
    : "";

  const currentEvents =
    events
      .map((e) =>
        lineItem(
          `${e.role} / ${e.host}`,
          time(e.at) + (e.durationMs === null ? "" : `　${e.durationMs} ms`),
          labelTag(e.status),
        ),
      )
      .join("") || emptyState("当前任务尚无调用记录");

  const handoffs =
    data.agents
      .map((item) =>
        lineItem(
          `${item.role} / ${item.host}`,
          item.evidence.join(" · "),
          labelTag(item.readOnly ? "只读" : "开发", item.readOnly ? "" : "blue"),
        ),
      )
      .join("") || emptyState("未记录角色交接，团队任务运行后会出现在这里");

  return `${parallel}
    ${boxSection("本次调用", currentEvents)}
    ${boxSection(data.previousTeam ? "上一组角色交接" : "角色交接", handoffs)}`;
}

export function renderChecks(data: DashboardData): string {
  const t = data.current;
  if (!t) return boxSection("验收记录", emptyState("没有进行中的任务"));

  const criteria = t.acceptance.length
    ? t.acceptance
    : t.criteria.map((criterion, i) => ({
        criterion,
        evidence: t.evidence[i] ?? "",
        status:
          t.phase === "completed" && t.evidence[i] ? "PASSED" : "NOT_VERIFIED",
      }));

  return `${boxSection(
    "验收条件",
    criteria
      .map((item) =>
        lineItem(item.criterion, item.evidence, statusTag(item.status)),
      )
      .join("") || emptyState("未配置验收条件"),
  )}
    ${boxSection(
      "检查记录",
      t.checks
        .map((c) =>
          lineItem(
            c.gate,
            `${time(c.at)}　退出码 ${c.exitCode ?? "未知"}`,
            statusTag(c.ok ? "PASSED" : "FAILED"),
          ),
        )
        .join("") || emptyState("尚未执行检查"),
    )}
    ${boxSection(
      "证据文件",
      t.artifacts.map((a) => lineItem(a.name, a.path)).join("") ||
        emptyState("未附加证据文件"),
    )}`;
}

export function renderDesign(data: DashboardData): string {
  const { components, tokens } = data.graph;
  const baselines =
    data.baselines
      .map((b) =>
        lineItem(
          b.name,
          b.frames
            .map((frame) => [`${frame.width} × ${frame.height}`, frame.theme].join(" "))
            .join("　"),
          labelTag(b.browser),
        ),
      )
      .join("") ||
    emptyState("尚无视觉基线", "devloop-skills visual capture --help");

  return `${boxSection("视觉基线", baselines)}
    ${boxSection("复用组件", components.length ? chipList(components) : emptyState("未发现组件引用"))}
    ${boxSection("样式与主题变量", searchable(tokens, (text) => lineItem(text), "搜索样式或颜色值", emptyState("未发现样式声明")))}`;
}

export function renderEvolution(
  data: DashboardData,
  dimension: EvolutionDimension,
): string {
  const report = data.evolution;
  if (!report) {
    return boxSection("任务统计", emptyState("数据暂不可用，请刷新重试。"));
  }
  if (!report.tasks) {
    return boxSection(
      "任务统计",
      emptyState(
        "还没有可统计的任务。完成任务后刷新即可查看。",
        "devloop-skills task status",
      ),
    );
  }

  const fields: Array<[string, EvolutionMetricKey, string?]> = [
    ["任务成功率", "successRate"],
    ["首次通过率", "firstPassRate"],
    ["需求覆盖率", "coverage"],
    ["失败恢复率", "recoveryRate"],
    ["用户纠正率", "correctionRate"],
    ["重复失败率", "repeatFailureRate"],
    ["回归率", "regressionRate"],
    ["误报完成率", "falseCompletionRate"],
    ["上下文准确率", "contextPrecision"],
    ["上下文召回率", "contextRecall"],
    ["记忆有效率", "memoryEffectiveness"],
    ["不必要提问", "unnecessaryQuestions", " 次/任务"],
    ["每次成功调用", "callsPerSuccess", " 次"],
    ["每次成功估算费用", "estimatedUsdPerSuccess", "USD"],
    ["每次成功消耗", "tokensPerSuccess", " Token"],
    ["每次成功耗时", "secondsPerSuccess", " 秒"],
  ];

  const choices = (Object.entries(DIMENSIONS) as Array<[EvolutionDimension, string]>)
    .map(
      ([id, title]) =>
        `<option value="${id}" ${id === dimension ? "selected" : ""}>${title}</option>`,
    )
    .join("");

  const samples = [{ ...report, name: "全部任务" }, ...report[dimension]];
  const headings = samples
    .map(
      (v) =>
        `<th scope="col">${esc(v.name || "未知")}<small>${count(v.tasks)} 个任务</small></th>`,
    )
    .join("");

  const body = fields
    .map(([title, key, unit]) => {
      const cells = samples
        .map((v) => {
          const value = v.metrics[key];
          const text =
            value == null
              ? "—"
              : unit === "USD"
                ? usdFmt.format(value)
                : unit
                  ? decimalFmt.format(value) + unit
                  : percentFmt.format(value);
          return `<td>${text}</td>`;
        })
        .join("");
      return `<tr><th scope="row">${title}</th>${cells}</tr>`;
    })
    .join("");

  return boxSection(
    "任务统计",
    `<div class="summary">
      <label>对比维度 <select id="dimension">${choices}</select></label>
      <small>${samples.length === 1 ? "此维度暂无分组记录。" : ""}— 表示没有可用数据。同一任务可计入多个分组，比较时请留意样本数量与任务难度。</small>
    </div>
    <div class="comparison" role="region" aria-label="各分组任务指标" tabindex="0">
      <table aria-label="任务指标与分组对比">
        <thead><tr><th scope="col">指标</th>${headings}</tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>`,
    "tasks",
  );
}

export function renderHealth(data: DashboardData): string {
  const h = data.health;
  if (!h) {
    return boxSection(
      "工程质量",
      emptyState("尚无工程健康报告", "devloop-skills audit --deep --record"),
    );
  }

  return `${metricsGrid([
    ["错误", h.errors, "health"],
    ["警告", h.warnings, "health"],
    ["历史报告", h.history.length, "health"],
  ])}
    ${boxSection(
      "检查结果",
      searchable(
        h.findings,
        (f) =>
          lineItem(
            f.path + (f.line ? `:${f.line}` : ""),
            f.message,
            labelTag(f.rule, f.severity === "error" ? "red" : "amber"),
          ),
        "搜索文件、规则或问题",
        emptyState("报告没有列出问题"),
      ),
    )}
    ${boxSection(
      "历史记录",
      h.history
        .slice()
        .reverse()
        .map((item) =>
          lineItem(
            time(item.at),
            `${item.errors ?? 0} 个错误　${item.warnings ?? 0} 个警告`,
          ),
        )
        .join("") || emptyState("暂无历史记录"),
    )}`;
}

export function renderChanges(data: DashboardData): string {
  return boxSection(
    "工作区变更",
    searchable(
      data.changes ?? [],
      renderChangeItem,
      "搜索文件或 Git 状态",
      emptyState(data.changes ? "未发现可显示的改动" : "工作区未连接 Git"),
    ),
  );
}

export function renderMemory(data: DashboardData): string {
  return boxSection(
    "项目记忆",
    searchable(
      data.memory,
      (m) =>
        lineItem(
          m.text,
          m.sources.join(" · ") || m.id,
          labelTag(m.stale ? "需复核" : m.kind, m.stale ? "amber" : ""),
        ),
      "搜索决策、约定或文件",
      emptyState("尚无决策记录"),
    ),
  );
}
