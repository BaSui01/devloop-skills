import type {
  ChangeItem,
  DashboardData,
  DashboardFilters,
  EvolutionDimension,
  FileIndexNode,
  TaskCheckpoint,
} from "./types.js";
import {
  boxSection,
  chipList,
  count,
  emptyState,
  esc,
  formatDecimal,
  formatPercent,
  formatUsd,
  labelTag,
  lineItem,
  linkTo,
  meterBar,
  metricsGrid,
  qs,
  statusTag,
  time,
} from "./format.js";
import { renderDiagram } from "./graph.js";
import {
  DIMENSION_TITLES,
  EVOLUTION_FIELDS,
  getLocale,
  t,
} from "./i18n.js";

let nextSearchId = 0;

export function searchable<T>(
  items: T[],
  renderItem: (item: T) => string,
  toSearchText: (item: T) => string,
  placeholder: string,
  blank: string,
): string {
  if (!items.length) return blank;
  const searchId = ++nextSearchId;
  const area = `<div class="search-scope" data-search-id="${searchId}">
    <div class="filter">
      <input type="search" aria-label="${esc(placeholder)}" placeholder="${esc(placeholder)}">
      <span class="matches" data-matches></span>
    </div>
    <div id="items" data-items></div>
  </div>`;

  queueMicrotask(() => {
    const scope = qs<HTMLElement>(`[data-search-id="${searchId}"]`);
    const field = scope?.querySelector<HTMLInputElement>("input[type='search']");
    const matchesEl = scope?.querySelector<HTMLElement>("[data-matches]");
    const itemsEl = scope?.querySelector<HTMLElement>("[data-items]");
    if (!field || !matchesEl || !itemsEl) return;

    const indexed = items.map((item) => ({
      item,
      text: toSearchText(item).toLowerCase(),
    }));

    const update = (): void => {
      const query = field.value.toLowerCase().trim();
      const subset = query
        ? indexed.filter((entry) => entry.text.includes(query)).map((e) => e.item)
        : items;
      matchesEl.textContent = `${count(subset.length)} ${t("条", "items")}`;
      itemsEl.innerHTML =
        subset.slice(0, 200).map(renderItem).join("") ||
        emptyState(t("没有符合条件的记录，请更换关键词", "No matching records found."));
      if (subset.length > 200) {
        itemsEl.innerHTML += emptyState(
          t("已显示前 200 条，可继续输入关键词缩小范围", "Showing first 200 items. Narrow your search to see more."),
        );
      }
    };

    field.addEventListener("input", update);
    update();
  });

  return area;
}

function renderSummary(data: DashboardData): string {
  const task = data.current;
  if (!task) {
    return emptyState(
      t("当前没有任务。可在终端创建任务后刷新。", "No active task. Start one from the terminal and refresh."),
      'devloop-skills task start "目标"',
    );
  }
  const scopeText =
    task.scope
      .map((p) => (p === "." ? t("项目根目录", "Project root") : p))
      .join(t("、", ", ")) || t("未记录", "Unrecorded");
  return `<div class="summary">
    ${statusTag(task.phase)}
    <h3>${esc(task.goal)}</h3>
    <small>${t("工作范围", "Scope")}　${esc(scopeText)}</small>
    ${meterBar(t("检查次数", "Checks"), task.attempts, task.budget)}
    ${meterBar(t("角色调用", "Agent Calls"), task.usage.calls, task.usage.maxCalls)}
    ${linkTo("checks", t("查看验收记录", "View check records"))}
  </div>`;
}

export function renderChangeItem(item: ChangeItem): string {
  const mark = item.status === "??" ? t("新增", "NEW") : item.status.trim();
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

function renderTaskItem(task: TaskCheckpoint): string {
  return `<details>
    <summary>${statusTag(task.phase)} ${esc(task.goal)}</summary>
    ${lineItem(
      t(`检查 ${task.checks.length} 次`, `${task.checks.length} check(s)`),
      task.evidence.join(" · ") || t("无已记录证据", "No recorded evidence"),
    )}
  </details>`;
}

export function renderHome(
  data: DashboardData,
  fileIndex: FileIndexNode[],
  selected: string | undefined,
  canGoBack: boolean,
): string {
  const g = data.graph;
  const rt = data.runtime;
  const topMetrics = metricsGrid([
    [t("索引文件", "Indexed Files"), g.files.length, "graph"],
    [t("依赖记录", "Dependencies"), g.available ? g.edges : null, "graph"],
    [t("待执行队列", "Queued Tasks"), data.queue.length, "tasks"],
    [t("项目记忆", "Memory"), data.memory.length, "memory"],
    [t("实验次数", "Experiments"), data.experiments?.length ?? 0, "autonomy"],
    [t("事件总数", "Events"), rt?.eventsTotal ?? 0, "telemetry"],
  ]);

  const changesHtml =
    data.changes?.slice(0, 4).map(renderChangeItem).join("") ||
    emptyState(
      data.changes
        ? t("未发现可显示的改动", "No displayable changes")
        : t("工作区未连接 Git", "Git repository not detected"),
    );

  const memoryHtml =
    data.memory
      .slice(0, 3)
      .map((item) =>
        lineItem(
          item.text.split(" — ")[0] ?? item.text,
          "",
          labelTag(
            item.stale ? t("需复核", "Stale") : item.kind,
            item.stale ? "amber" : "",
          ),
        ),
      )
      .join("") || emptyState(t("尚无决策记录", "No decision notes yet"));

  const runtimeHtml = rt
    ? boxSection(
        t("自主系统运行态", "Autonomous Runtime Status"),
        `<div class="summary">
          <div class="control-row">
            ${statusTag(rt.daemonStatus)}
            ${labelTag(rt.kernelHealthy ? t("恢复内核正常", "Recovery Kernel OK") : t("恢复内核异常", "Kernel Degraded"), rt.kernelHealthy ? "green" : "red")}
            ${labelTag(rt.sqliteOk ? t("SQLite 完整", "SQLite OK") : t("SQLite 异常", "SQLite Error"), rt.sqliteOk ? "green" : "red")}
            ${rt.deadLetterCount > 0 ? labelTag(`${rt.deadLetterCount} DLQ`, "amber") : ""}
          </div>
          <small>${t("当前版本", "Active Version")}: ${esc(rt.activeVersionId ?? "workspace")} · ${t("稳定基线", "Stable")}: ${esc(rt.stableVersionId ?? "workspace")}</small>
        </div>`,
        "autonomy",
      )
    : "";

function renderClosedLoopHero(data: DashboardData): string {
  const stages = data.closedLoopStatus ?? [];
  if (!stages.length) return "";
  const canControl = Boolean(data.runtime?.controlEnabled);
  const controlBar = canControl
    ? `<div class="control-bar">
        <button type="button" class="btn-primary" data-control="run_gates">${t("运行分级门禁", "Run Tiered Gates")}</button>
        <button type="button" class="btn-secondary" data-control="autonomy_once">${t("执行一轮进化", "Run Autonomy Cycle")}</button>
        <button type="button" class="btn-secondary" data-control="self_improve_enqueue">${t("自我改进扫描入队", "Self-Improve Enqueue")}</button>
        <a href="#tasks" class="btn-secondary">${t("任务入队", "Enqueue Task")}</a>
      </div>`
    : "";
  return `<section class="loop-hero">
    <div class="loop-hero-head">
      <span class="loop-hero-title">${t("DevLoop 自治闭环状态", "DevLoop Autonomous Closed-Loop Pipeline")}</span>
      <span class="badge">${esc(data.runtime?.daemonStatus ?? "idle")}</span>
    </div>
    <div class="loop-track">
      ${stages
        .map(
          (st) => `<a href="#${st.page}" class="loop-stage">
            <div class="loop-stage-top">
              <span class="pulse-dot is-${st.state}" aria-hidden="true"></span>
              <span>${esc(getLocale() === "en" ? st.labelEn : st.labelZh)}</span>
            </div>
            <div class="loop-stage-metric">${esc(st.metric)}</div>
          </a>`,
        )
        .join("")}
    </div>
    ${controlBar}
  </section>`;
}

  const stackHtml = g.stack.length
    ? boxSection(t("项目技术栈", "Tech Stack"), chipList(g.stack))
    : "";

  return `${renderClosedLoopHero(data)}
    ${topMetrics}
    ${runtimeHtml}
    <div class="primary">
      <div id="map">${renderDiagram(g, fileIndex, selected, "home", canGoBack)}</div>
      ${boxSection(t("当前任务", "Current Task"), renderSummary(data), "tasks")}
    </div>
    <div class="split">
      ${boxSection(t("文件变更", "File Changes"), changesHtml, "changes")}
      ${boxSection(t("项目记忆", "Project Memory"), memoryHtml, "memory")}
    </div>
    ${stackHtml}`;
}

export function renderTasks(data: DashboardData): string {
  const task = data.current;
  const budget = task?.usage;
  const b = data.budget;
  const budgetHtml =
    budget && task
      ? lineItem(t("执行模式", "Mode"), task.mode) +
        lineItem(
          t("时间范围", "Time Window"),
          time(budget.startedAt)
            ? `${time(budget.startedAt)} ${t("至", "to")} ${time(budget.deadline) || t("未设截止", "No deadline")}`
            : t("暂无计时记录", "No timing recorded"),
        ) +
        lineItem(
          t("预计费用", "Estimated Cost"),
          budget.estimatedCostUsd == null
            ? t("未提供费用数据", "No cost data")
            : `$${budget.estimatedCostUsd}${budget.maxCostUsd == null ? "" : ` / $${budget.maxCostUsd}`}`,
        ) +
        (budget.lastBlock ? lineItem(t("最近阻塞", "Last Block"), budget.lastBlock) : "")
      : b
        ? lineItem(t("每日调用配额", "Daily Call Quota"), `${b.dailySpentCalls} (+${b.dailyReservedCalls}) / ${b.dailyMaxCalls ?? "∞"}`) +
          lineItem(t("付费模型权限", "Paid Calls"), b.allowPaidModelCalls ? t("已授权", "Authorized") : t("未授权 (安全默认)", "Disabled (Safe Default)")) +
          lineItem(t("总 Token 消耗", "Total Tokens"), count(b.totalTokens))
        : emptyState(t("暂无预算", "No budget data"));

  const canControl = Boolean(data.runtime?.controlEnabled);
  const enqueueForm = canControl
    ? `<form class="enqueue-form" data-control-enqueue>
        <input type="text" name="goal" required maxlength="500" placeholder="${esc(t("输入新任务目标并加入 SQLite 优先队列...", "Enqueue a new autonomous task goal..."))}">
        <select name="mode" aria-label="${esc(t("执行模式", "Mode"))}">
          <option value="autonomous">autonomous</option>
          <option value="continuous">continuous</option>
          <option value="assisted">assisted</option>
        </select>
        <input type="number" name="priority" min="1" max="1000" value="100" aria-label="${esc(t("优先级", "Priority"))}">
        <button type="submit" class="btn-primary">${t("加入队列", "Enqueue")}</button>
      </form>`
    : "";

  const sqliteQueueHtml =
    (data.queuedTasks ?? [])
      .map((qt) =>
        lineItem(
          qt.goal,
          `P${qt.priority} · ${qt.mode} · ${t("重试", "Retries")} ${qt.retryCount}/${qt.maxRetries} · ${time(qt.updatedAt)}`,
          statusTag(qt.status),
        ),
      )
      .join("") || emptyState(t("SQLite 优先队列为空", "SQLite priority queue is empty"));

  const handoffsHtml =
    (data.handoffs ?? [])
      .map(
        (h) =>
          `<button type="button" class="line" data-drawer-handoff="${esc(h.id)}"><div><strong>${esc(h.filename)}</strong><small>${esc(time(h.updatedAt))}</small></div>${labelTag(t("查看恢复备忘", "Inspect"), "amber")}</button>`,
      )
      .join("") || emptyState(t("暂无 Handoff 恢复备忘", "No handoff recovery memos"));

  return `<div class="split">
      ${boxSection(t("当前任务", "Current Task"), renderSummary(data))}
      ${boxSection(t("执行预算", "Execution Budget"), budgetHtml)}
    </div>
    ${boxSection(t("SQLite 优先队列", "SQLite Priority Queue"), enqueueForm + sqliteQueueHtml)}
    ${boxSection(t("Handoff 恢复备忘", "Handoff Recovery Memos"), handoffsHtml)}
    ${boxSection(t("待执行", "Queued"), data.queue.map(renderTaskItem).join("") || emptyState(t("队列为空", "Queue is empty")))}
    ${boxSection(t("历史任务", "History"), data.history.map(renderTaskItem).join("") || emptyState(t("尚无历史任务", "No historical tasks")))}`;
}

export function renderAgents(data: DashboardData): string {
  const events = data.current?.usage.events ?? [];
  const team = data.parallel;
  const parallel = team.workers.length
    ? boxSection(
        t("并行任务", "Parallel Workers"),
        lineItem(t("运行状态", "Status"), `${team.status}　${count(team.calls)} ${t("次调用", "calls")}`) +
          team.workers
            .map((w) =>
              lineItem(
                w.goal || w.id,
                [
                  w.host,
                  w.scope.join(t("、", ", ")),
                  w.dependsOn.length ? `${t("依赖", "Depends on")} ${w.dependsOn.join(t("、", ", "))}` : "",
                  w.files.join(t("、", ", ")),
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
      .join("") || emptyState(t("当前任务尚无调用记录", "No agent calls in current task"));

  const handoffs =
    data.agents
      .map((item) =>
        lineItem(
          `${item.role} / ${item.host}`,
          item.evidence.join(" · "),
          labelTag(
            item.readOnly ? t("只读", "Read-only") : t("开发", "Write"),
            item.readOnly ? "" : "blue",
          ),
        ),
      )
      .join("") || emptyState(t("未记录角色交接，团队任务运行后会出现在这里", "No agent handoffs recorded yet"));

  return `${parallel}
    ${boxSection(t("本次调用", "Current Calls"), currentEvents)}
    ${boxSection(
      data.previousTeam ? t("上一组角色交接", "Previous Team Handoffs") : t("角色交接", "Agent Handoffs"),
      handoffs,
    )}`;
}

export function renderChecks(data: DashboardData): string {
  const task = data.current;
  const canControl = Boolean(data.runtime?.controlEnabled);
  const gates = data.tieredGates ?? [];
  const gatesHeaderAction = canControl
    ? `<div class="control-bar"><button type="button" class="btn-primary" data-control="run_gates">${t("立即执行分级门禁", "Run Tiered Gates")}</button></div>`
    : "";
  const gatesHtml =
    gates.length > 0
      ? `<div class="gates-pipeline">${gates
          .map(
            (g) => `<div class="gate-card" data-tier="${esc(g.tier)}">
              <div class="skill-card-head">
                <strong>${esc(g.name)}</strong>
                ${labelTag(g.tier.toUpperCase(), g.tier === "fast" ? "green" : g.tier === "test" ? "blue" : "amber")}
              </div>
              <small>${esc(g.bin)} · ${g.timeoutSeconds}s · ${g.required ? t("必选门禁", "Required") : t("可选", "Optional")}</small>
            </div>`,
          )
          .join("")}</div>`
      : emptyState(t("尚未配置分级门禁，可在 devloop.config.json 中配置 verification.gates", "No tiered verification gates configured yet"));

  const tieredSection = boxSection(
    t("分级验证门禁流水线 (fast → test → build → e2e)", "Tiered Verification Pipeline (fast → test → build → e2e)"),
    gatesHeaderAction + gatesHtml,
  );

  if (!task) {
    return `${tieredSection}
      ${boxSection(t("验收记录", "Checks"), emptyState(t("没有进行中的任务", "No active task")))}`;
  }

  const criteria = task.acceptance.length
    ? task.acceptance
    : task.criteria.map((criterion, i) => ({
        criterion,
        evidence: task.evidence[i] ?? "",
        status:
          task.phase === "completed" && task.evidence[i]
            ? "PASSED"
            : "NOT_VERIFIED",
      }));

  return `${tieredSection}
    ${boxSection(
    t("验收条件", "Acceptance Criteria"),
    criteria
      .map((item) =>
        lineItem(item.criterion, item.evidence, statusTag(item.status)),
      )
      .join("") || emptyState(t("未配置验收条件", "No acceptance criteria configured")),
  )}
    ${boxSection(
      t("检查记录", "Check Runs"),
      task.checks
        .map((c) =>
          lineItem(
            c.gate,
            `${time(c.at)}　${t("退出码", "Exit")} ${c.exitCode ?? t("未知", "unknown")}`,
            statusTag(c.ok ? "PASSED" : "FAILED"),
          ),
        )
        .join("") || emptyState(t("尚未执行检查", "No checks run yet")),
    )}
    ${boxSection(
      t("证据文件", "Artifacts"),
      task.artifacts.map((a) => lineItem(a.name, a.path)).join("") ||
        emptyState(t("未附加证据文件", "No artifacts attached")),
    )}`;
}

export function renderSkills(data: DashboardData): string {
  const cat = data.skillsCatalog;
  if (!cat) {
    return boxSection(t("技能矩阵", "Skills Matrix"), emptyState(t("未加载技能目录", "Skills catalog unavailable")));
  }

  const allCards = [
    ...cat.core,
    ...cat.stackMatched,
    ...cat.governance,
    ...cat.suppressed,
  ];
  const probesCount = allCards.filter((c) => c.hasProbe).length;
  const usedTotal = allCards.reduce((s, c) => s + c.usedCount, 0);

  const summaryGrid = metricsGrid([
    [t("技能总数", "Total Skills"), cat.total, "skills"],
    [t("核心工作流", "Core Tier"), cat.core.length, "skills"],
    [t("技术栈匹配", "Stack-Matched"), cat.stackMatched.length, "skills"],
    [t("含确定性探针", "With Probes"), probesCount, "skills"],
    [t("累计真实调用", "Actual Uses"), usedTotal, "skills"],
    [t("编码沙盒评测", "Coding Evals"), data.codingEvals?.length ?? 0, "skills"],
  ]);

  const cardsHtml = searchable(
    allCards,
    (card) => {
      const tierColor = card.tier === "core" ? "blue" : !card.matched ? "amber" : card.tier === "stack" ? "green" : "";
      const tierText = !card.matched ? t("已抑制", "suppressed") : card.tier;
      return `<button type="button" class="skill-card" data-drawer-skill="${esc(card.id)}">
        <div class="skill-card-head">
          <span class="skill-card-title">${esc(card.id)}</span>
          ${labelTag(tierText, tierColor)}
        </div>
        <div class="skill-card-meta">
          <span>${t("推荐", "Rec")}: ${card.recommendedCount}</span>
          <span>${t("实调", "Used")}: ${card.usedCount}</span>
          <span>${t("成功", "Win")}: ${card.successCount}</span>
          ${card.hasProbe ? labelTag(t("探针", "Probe"), "green") : ""}
        </div>
      </button>`;
    },
    (card) => `${card.id} ${card.tier} ${card.matched ? "matched" : "suppressed"} ${card.probeScript ?? ""}`,
    t("按技能名称、分层或 probe 过滤...", "Filter by skill ID, tier, or probe..."),
    emptyState(t("暂无技能记录", "No skills found")),
  );

  const evalsHtml =
    (data.codingEvals ?? [])
      .map((ev) =>
        lineItem(
          `${ev.id} (${ev.skill})`,
          `${ev.goal} · scope: ${ev.scope.join(", ")}`,
          labelTag("Fixture", "blue"),
        ),
      )
      .join("") || emptyState(t("暂无 Coding Eval 沙盒用例", "No coding eval fixtures found"));

  return `${summaryGrid}
    ${boxSection(t(`${cat.total} Skills 分层矩阵与使用归因`, `${cat.total} Skills Tier Matrix & Attribution`), `<div class="skills-grid-wrap">${cardsHtml}</div>`)}
    ${boxSection(t("Coding Eval 真实沙盒评测集", "Coding Eval Sandbox Fixtures"), evalsHtml)}`;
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
    emptyState(t("尚无视觉基线", "No visual baselines yet"), "devloop-skills visual capture --help");

  return `${boxSection(t("视觉基线", "Visual Baselines"), baselines)}
    ${boxSection(t("复用组件", "Components"), components.length ? chipList(components) : emptyState(t("未发现组件引用", "No components found")))}
    ${boxSection(
      t("样式与主题变量", "Design Tokens & Styles"),
      searchable(
        tokens,
        (text) => lineItem(text),
        (text) => text,
        t("搜索样式或颜色值", "Search style tokens or colors"),
        emptyState(t("未发现样式声明", "No style tokens found")),
      ),
    )}`;
}

export function renderEvolution(
  data: DashboardData,
  dimension: EvolutionDimension,
  hideEmptyMetrics: boolean,
): string {
  const report = data.evolution;
  if (!report) {
    return boxSection(t("任务统计", "Evolution Metrics"), emptyState(t("数据暂不可用，请刷新重试。", "Data unavailable. Please refresh.")));
  }
  if (!report.tasks) {
    return boxSection(
      t("任务统计", "Evolution Metrics"),
      emptyState(
        t("还没有可统计的任务。完成任务后刷新即可查看。", "No completed tasks recorded yet."),
        "devloop-skills task status",
      ),
    );
  }

  const locale = getLocale();
  const dimensions = DIMENSION_TITLES[locale];
  const choices = (Object.entries(dimensions) as Array<[EvolutionDimension, string]>)
    .map(
      ([id, title]) =>
        `<option value="${id}" ${id === dimension ? "selected" : ""}>${title}</option>`,
    )
    .join("");

  const samples = [
    { ...report, name: t("全部任务", "All Tasks") },
    ...report[dimension],
  ];
  const headings = samples
    .map(
      (v) =>
        `<th scope="col">${esc(v.name || t("未知", "Unknown"))}<small>${count(v.tasks)} ${t("个任务", "tasks")}</small></th>`,
    )
    .join("");

  const rowsHtml = EVOLUTION_FIELDS.map((field) => {
    const rawValues = samples.map((v) => v.metrics[field.key]);
    const numericValues = rawValues.filter((val): val is number => val !== null);
    if (hideEmptyMetrics && numericValues.length === 0) return "";

    const bestVal =
      numericValues.length > 1
        ? field.better === "higher"
          ? Math.max(...numericValues)
          : Math.min(...numericValues)
        : null;

    const cells = rawValues
      .map((value) => {
        if (value == null) return `<td>—</td>`;
        const text =
          field.unit === "USD"
            ? formatUsd(value)
            : field.unit
              ? formatDecimal(value) + field.unit[locale]
              : formatPercent(value);
        const cls = bestVal !== null && value === bestVal ? ' class="is-best"' : "";
        return `<td${cls}>${text}</td>`;
      })
      .join("");
    return `<tr><th scope="row">${esc(field.label[locale])}</th>${cells}</tr>`;
  })
    .filter(Boolean)
    .join("");

  return boxSection(
    t("任务统计", "Evolution Metrics"),
    `<div class="summary">
      <div class="evolution-controls">
        <label>${t("对比维度", "Dimension")} <select id="dimension">${choices}</select></label>
        <label class="toggle-check"><input type="checkbox" id="hide-empty-metrics" ${hideEmptyMetrics ? "checked" : ""}> ${t("隐藏全空指标", "Hide empty metrics")}</label>
      </div>
      <small>${samples.length === 1 ? t("此维度暂无分组记录。", "No groups in this dimension. ") : ""}${t("— 表示没有可用数据。同一任务可计入多个分组，绿色高亮为该行最优值。", "— indicates unavailable data. Green highlights show best value per row.")}</small>
    </div>
    <div class="comparison" role="region" aria-label="${t("各分组任务指标", "Group metrics")}" tabindex="0">
      <table aria-label="${t("任务指标与分组对比", "Task metrics comparison")}">
        <thead><tr><th scope="col">${t("指标", "Metric")}</th>${headings}</tr></thead>
        <tbody>${rowsHtml || `<tr><td colspan="${samples.length + 1}">${t("没有可显示的指标", "No metrics to display")}</td></tr>`}</tbody>
      </table>
    </div>`,
    "tasks",
  );
}

export function renderAutonomy(data: DashboardData, filters: DashboardFilters): string {
  const skillsList = [...new Set((data.skillVersions ?? []).map((s) => s.skillId))];
  const skillOpts = [`<option value="">${t("全部技能", "All Skills")}</option>`]
    .concat(skillsList.map((s) => `<option value="${esc(s)}" ${filters.skill === s ? "selected" : ""}>${esc(s)}</option>`))
    .join("");
  const timeOpts = (
    [
      ["all", t("全部时间", "All Time")],
      ["24h", t("最近 24 小时", "Last 24h")],
      ["7d", t("最近 7 天", "Last 7d")],
      ["30d", t("最近 30 天", "Last 30d")],
    ] as const
  )
    .map(([v, l]) => `<option value="${v}" ${filters.timeRange === v ? "selected" : ""}>${l}</option>`)
    .join("");

  const canControl = Boolean(data.runtime?.controlEnabled);
  const controlBar = `<div class="box summary">
    <div class="evolution-controls">
      <label>${t("时间范围", "Time Window")} <select id="filter-time">${timeOpts}</select></label>
      <label>${t("技能筛选", "Skill Filter")} <select id="filter-skill">${skillOpts}</select></label>
      <button type="button" class="ctrl-btn" data-control="pause" ${canControl ? "" : "disabled"}>${t("暂停运行", "Pause")}</button>
      <button type="button" class="ctrl-btn" data-control="resume" ${canControl ? "" : "disabled"}>${t("恢复运行", "Resume")}</button>
      <button type="button" class="ctrl-btn" data-control="autonomy_once" ${canControl ? "" : "disabled"}>${t("运行一轮进化", "Run Autonomy")}</button>
      <button type="button" class="ctrl-btn" data-control="self_improve_enqueue" ${canControl ? "" : "disabled"}>${t("自我改进扫描入队", "Self-Improve")}</button>
      <button type="button" class="ctrl-btn" data-export="json">${t("导出报告", "Export JSON")}</button>
    </div>
    <small>${canControl ? t("运行控制已授权 (--allow-control)", "Runtime control enabled (--allow-control)") : t("当前为只读视图模式；启动时加 --allow-control 可启用暂停/恢复与回滚操作。", "Read-only mode; launch with --allow-control to enable pause/resume/rollback actions.")}</small>
  </div>`;

  const goalsHtml =
    (data.goals ?? [])
      .map((g) => lineItem(`${g.targetType}: ${g.targetId}`, `${g.reason} · ${t("优先级", "Priority")} ${g.priority}`, statusTag(g.status)))
      .join("") || emptyState(t("尚无自动生成的进化目标", "No evolution goals discovered yet"), "devloop-skills research run");

  const expsHtml =
    (data.experiments ?? [])
      .map((e) =>
        lineItem(
          `${e.kind}: ${e.targetId}`,
          `${time(e.createdAt)} · Dev ${e.devDelta ?? "—"} · Holdout ${e.holdoutDelta ?? "—"}`,
          statusTag(e.decision),
        ),
      )
      .join("") || emptyState(t("尚无隔离对照实验记录", "No isolated experiments recorded yet"));

  const canariesHtml =
    (data.canaries ?? [])
      .map((c) => {
        const rbBtn = canControl && c.versionId && ["active", "expanding"].includes(c.status)
          ? `<button type="button" class="ctrl-btn" data-rollback-version="${esc(c.versionId)}">${t("回滚", "Rollback")}</button>`
          : "";
        return lineItem(
          `${c.objectType}: ${c.targetId} (${c.rolloutPercent}%)`,
          `${t("实验组", "Treatment")}: ${c.treatmentSuccesses}/${c.treatmentSamples} · ${t("对照组", "Control")}: ${c.controlSuccesses}/${c.controlSamples}${c.reason ? ` · ${c.reason}` : ""}`,
          `${rbBtn} ${statusTag(c.status)}`,
        );
      })
      .join("") || emptyState(t("当前无 Canary 观察任务", "No active or recent canaries"));

  const skillVersionsHtml =
    (data.skillVersions ?? [])
      .map((sv) =>
        lineItem(
          `${sv.skillId} [${sv.strategy}]`,
          `${sv.diffSummary} · ${sv.reason}`,
          statusTag(sv.state),
        ),
      )
      .join("") || emptyState(t("暂无 Skill 候选版本差异记录", "No skill version history yet"));

  const rollbacksHtml =
    (data.rollbacks ?? [])
      .map((rb) =>
        lineItem(
          `${rb.objectType}: ${rb.targetId}`,
          `${time(rb.createdAt)} · ${rb.reason}`,
          labelTag(rb.verified ? t("已校验恢复", "Verified") : t("待校验", "Unverified"), rb.verified ? "green" : "amber"),
        ),
      )
      .join("") || emptyState(t("无自动回滚历史", "No rollbacks recorded"));

  const lessonsHtml =
    (data.lessons ?? [])
      .map((l) => lineItem(l.text, `${l.kind} · ${t("置信度", "Conf")} ${formatPercent(l.confidence)}`, statusTag(l.state)))
      .join("") || emptyState(t("尚无自动挖掘的经验候选", "No mined lessons yet"));

  const regressionsHtml =
    (data.regressions ?? [])
      .map((r) => {
        const verified = r.verifiedBrokenFails && r.verifiedFixedPasses;
        return lineItem(
          r.title,
          `${r.split} · ${r.category}`,
          labelTag(verified ? t("红绿已验证", "Red/Green Verified") : t("待验证", "Pending"), verified ? "green" : "amber"),
        );
      })
      .join("") || emptyState(t("尚无自动生成的回归测试场景", "No auto-generated regression benchmarks yet"));

  return `${controlBar}
    <div class="split">
      ${boxSection(t("进化目标", "Evolution Goals"), goalsHtml)}
      ${boxSection(t("Canary 试运行观察", "Canary Observations"), canariesHtml)}
    </div>
    <div class="split">
      ${boxSection(t("对照实验结果", "Experiment Comparisons"), expsHtml)}
      ${boxSection(t("自动回滚历史", "Rollback History"), rollbacksHtml)}
    </div>
    ${boxSection(t("Skill 版本历史与差异", "Skill Versions & Diffs"), skillVersionsHtml)}
    <div class="split">
      ${boxSection(t("自动生成经验", "Mined Lessons"), lessonsHtml)}
      ${boxSection(t("自动生成回归场景", "Regression Benchmarks"), regressionsHtml)}
    </div>`;
}

export function renderLineage(data: DashboardData): string {
  const gensHtml =
    (data.generations ?? [])
      .map((g) =>
        lineItem(
          `Gen ${g.generation} · ${g.targetModule} (${g.mutationType})`,
          `${g.diffSummary} · Train ${g.trainScore ?? "—"} · Holdout ${g.holdoutScore ?? "—"} · ${g.selectionReason}`,
          statusTag(g.decision),
        ),
      )
      .join("") || emptyState(t("尚无递归元进化代际记录", "No meta-evolution generations yet"), "devloop-skills generations run");

  const policiesHtml =
    (data.policies ?? [])
      .map((p) =>
        lineItem(
          `${t("策略演进", "Policy Update")} (${p.seenSamples} ${t("样本", "samples")})`,
          `${time(p.createdAt)} · Train ${p.trainGain ?? "—"} · Holdout ${p.holdoutGain ?? "—"}`,
          labelTag(p.accepted ? t("已采纳", "Accepted") : t("保留旧版", "Retained"), p.accepted ? "green" : ""),
        ),
      )
      .join("") || emptyState(t("尚无元进化策略更新记录", "No meta-policy updates yet"));

  const recoveriesHtml =
    (data.recoveries ?? [])
      .map((r) =>
        lineItem(
          `${t("故障恢复", "Recovery")} -> ${r.restoredVersionId ?? "stable"}`,
          `${time(r.at)} · ${r.reason}`,
          labelTag(r.verified ? t("已验证", "Verified") : t("未验证", "Unverified"), r.verified ? "green" : "amber"),
        ),
      )
      .join("") || emptyState(t("尚无内核级故障恢复记录", "No recovery kernel events recorded"));

  const selfAudits = (data.audits ?? []).filter((a) => a.actor.includes("self") || a.action.includes("self"));
  const selfHtml =
    selfAudits
      .map((a) => lineItem(a.action, `${time(a.createdAt)} · ${a.reason}`, labelTag(a.allowed ? "OK" : "Blocked", a.allowed ? "green" : "red")))
      .join("") || emptyState(t("尚无自我源码修改记录", "No self-modification records yet"), "devloop-skills self inspect");

  return `${boxSection(t("递归进化代际谱系", "Recursive Generation Lineage"), gensHtml)}
    <div class="split">
      ${boxSection(t("元进化策略变化", "Meta-Policy Changes"), policiesHtml)}
      ${boxSection(t("自身源码改进记录", "Self-Development Records"), selfHtml)}
    </div>
    ${boxSection(t("故障与内核恢复记录", "Fault & Recovery History"), recoveriesHtml)}`;
}

export function renderTelemetry(data: DashboardData, filters: DashboardFilters): string {
  const hosts = data.hosts ?? [];
  const hostFilterOpts = [`<option value="">${t("全部宿主", "All Hosts")}</option>`]
    .concat(hosts.map((h) => `<option value="${esc(h.id)}" ${filters.host === h.id ? "selected" : ""}>${esc(h.displayName)}</option>`))
    .join("");

  const hostHtml =
    hosts
      .map((h) =>
        lineItem(
          `${h.displayName} (${h.id})`,
          h.binaryVersion ?? (h.configured ? t("已配置", "Configured") : t("未配置", "Not configured")),
          statusTag(h.healthStatus),
        ),
      )
      .join("") || emptyState(t("未探测到宿主状态", "No host probe data available"));

  const b = data.budget;
  const budgetHtml = b
    ? `<div class="summary">
        ${meterBar(t("每日调用次数", "Daily Calls"), b.dailySpentCalls + b.dailyReservedCalls, b.dailyMaxCalls)}
        <small>${t("模型总调用", "Model Calls")}: ${count(b.modelCallTotal)} · ${t("总 Token", "Total Tokens")}: ${count(b.totalTokens)} · ${t("累计费用", "Spent USD")}: ${formatUsd(b.dailySpentUsd)}</small>
        ${b.byCertainty.map((c) => lineItem(`${t("费用可信度", "Certainty")}: ${c.certainty}`, `${c.records} ${t("条", "records")} · ${c.calls} ${t("次", "calls")}`, c.usd === null ? labelTag("unknown") : labelTag(formatUsd(c.usd), "blue"))).join("")}
      </div>`
    : emptyState(t("预算数据不可用", "Budget telemetry unavailable"));

  const auditsHtml = searchable(
    data.audits ?? [],
    (a) =>
      lineItem(
        `${a.actor} · ${a.action}`,
        `${time(a.createdAt)} · ${a.target} · ${a.reason}`,
        labelTag(a.allowed ? t("允许", "Allowed") : t("拦截", "Denied"), a.allowed ? "green" : "red"),
      ),
    (a) => `${a.actor} ${a.action} ${a.target} ${a.reason}`,
    t("搜索审计角色、动作或原因", "Search audit actor, action or reason"),
    emptyState(t("尚无审计日志", "No audit records yet")),
  );

  return `<div class="box summary">
      <div class="evolution-controls">
        <label>${t("宿主筛选", "Host Filter")} <select id="filter-host">${hostFilterOpts}</select></label>
        <button type="button" class="ctrl-btn" data-export="json">${t("导出完整 JSON", "Export Full JSON")}</button>
      </div>
    </div>
    <div class="split">
      ${boxSection(t("宿主健康状态", "Host Health Status"), hostHtml)}
      ${boxSection(t("模型调用与预算状态", "Model Calls & Budget"), budgetHtml)}
    </div>
    ${boxSection(t("运行审计日志", "Runtime Audit Log"), auditsHtml)}`;
}

export function renderHealth(data: DashboardData): string {
  const h = data.health;
  if (!h) {
    return boxSection(
      t("工程质量", "Engineering Health"),
      emptyState(t("尚无工程健康报告", "No health report recorded yet"), "devloop-skills audit --deep --record"),
    );
  }

  return `${metricsGrid([
    [t("错误", "Errors"), h.errors, "health"],
    [t("警告", "Warnings"), h.warnings, "health"],
    [t("历史报告", "History"), h.history.length, "health"],
  ])}
    ${boxSection(
      t("检查结果", "Findings"),
      searchable(
        h.findings,
        (f) =>
          lineItem(
            f.path + (f.line ? `:${f.line}` : ""),
            f.message,
            labelTag(f.rule, f.severity === "error" ? "red" : "amber"),
          ),
        (f) => `${f.path} ${f.rule} ${f.severity} ${f.message}`,
        t("搜索文件、规则或问题", "Search file, rule, or message"),
        emptyState(t("报告没有列出问题", "No findings reported")),
      ),
    )}
    ${boxSection(
      t("历史记录", "Audit History"),
      h.history
        .slice()
        .reverse()
        .map((item) =>
          lineItem(
            time(item.at),
            `${item.errors ?? 0} ${t("个错误", "errors")}　${item.warnings ?? 0} ${t("个警告", "warnings")}`,
          ),
        )
        .join("") || emptyState(t("暂无历史记录", "No history yet")),
    )}`;
}

export function renderChanges(data: DashboardData): string {
  return boxSection(
    t("工作区变更", "Workspace Changes"),
    searchable(
      data.changes ?? [],
      renderChangeItem,
      (c) => `${c.path} ${c.status}`,
      t("搜索文件或 Git 状态", "Search file path or Git status"),
      emptyState(
        data.changes
          ? t("未发现可显示的改动", "No displayable changes")
          : t("工作区未连接 Git", "Git repository not detected"),
      ),
    ),
  );
}

export function renderMemory(data: DashboardData): string {
  return boxSection(
    t("项目记忆", "Project Memory"),
    searchable(
      data.memory,
      (m) =>
        lineItem(
          m.text,
          m.sources.join(" · ") || m.id,
          labelTag(
            m.stale ? t("需复核", "Stale") : m.kind,
            m.stale ? "amber" : "",
          ),
        ),
      (m) => `${m.text} ${m.kind} ${m.sources.join(" ")} ${m.id}`,
      t("搜索决策、约定或文件", "Search decisions, conventions, or files"),
      emptyState(t("尚无决策记录", "No decision notes yet")),
    ),
  );
}
