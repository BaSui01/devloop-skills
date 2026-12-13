const $ = query => document.querySelector(query);
const esc = value => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const count = n => n === null || n === undefined ? "—" : n.toLocaleString("zh-CN");
const time = at => !at || isNaN(Date.parse(at)) ? "" : new Date(at).toLocaleString("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const file = path => path.split("/").at(-1);
const nav = { home: "项目总览", graph: "依赖图谱", tasks: "任务与预算", agents: "角色协作", changes: "文件变更", checks: "验收记录", memory: "项目记忆", design: "设计系统", health: "工程质量", evolution: "版本对比" };
const phase = { "awaiting-approval": "待确认", working: "进行中", completed: "已完成", verified: "已验收", diagnose: "待诊断", cancelled: "已取消", PASSED: "通过", FAILED: "失败", STALE: "已过期", NOT_VERIFIED: "未验证", BLOCKED: "受阻" };
const label = (s, color = "") => `<span class="tag ${color}">${esc(s)}</span>`;
const status = key => label(phase[key] ?? key, ["completed", "verified", "PASSED"].includes(key) ? "green" : key === "working" ? "blue" : "amber");
const empty = (title, command = "") => `<div class="empty">${esc(title)}${command ? `<code>${esc(command)}</code>` : ""}</div>`;
const link = (key, text) => `<a href="#${key}">${esc(text)} <span aria-hidden="true">↗</span></a>`;
const box = (name, content, href, cls = "") => `<section class="box ${cls}"><header><h2>${esc(name)}</h2>${href ? link(href, "查看全部") : ""}</header>${content}</section>`;
const line = (primary, secondary = "", extra = "") => `<div class="line"><div><strong>${esc(primary)}</strong>${secondary ? `<small>${esc(secondary)}</small>` : ""}</div>${extra}</div>`;
const chips = items => `<div class="chips">${items.map(item => label(item)).join("")}</div>`;
const metrics = items => `<div class="metrics">${items.map(([title, value, target]) => `<a href="#${target}"><span>${title}</span><b>${esc(count(value))}</b></a>`).join("")}</div>`;
const meter = (title, used, total) => `<div class="meter"><div>${esc(title)}<b>${count(used)} / ${count(total)}</b></div>${total ? `<progress aria-label="${esc(title)}" max="${total}" value="${used ?? 0}"></progress>` : ""}</div>`;
let data, selected, current, fileIndex;
const view = $("#view");
$("#nav").innerHTML = Object.entries(nav).map(([id, title]) => `<a href="#${id}">${title}</a>`).join("");

function makeIndex() {
  const { files, links } = data.graph;
  fileIndex = files.map((path, id) => ({ path, id, incoming: [], outbound: [] }));
  for (const [a, b, n, kind, line] of links) {
    fileIndex[a].outbound.push({ id: b, n, kind, line });
    fileIndex[b].incoming.push({ id: a, n, kind, line });
  }
  for (const node of fileIndex) {
    node.incoming.sort((a, b) => b.n - a.n);
    node.outbound.sort((a, b) => b.n - a.n);
  }
  const degree = n => Math.min(3, n.incoming.length, n.outbound.length) * 100000 + n.outbound.length + n.incoming.length;
  const prefer = fileIndex.find(n => n.path === selected) ?? fileIndex.reduce((best, n) => !best || degree(n) > degree(best) ? n : best, null);
  selected = prefer?.path;
}

function graphNode(id, main = false) {
  const path = data.graph.files[id];
  const parts = path.split("/");
  const title = `<b>${esc(file(path))}</b><small>${esc(parts.slice(0, -1).join("/") || "./")}</small>`;
  return main ? `<div class="focus" title="${esc(path)}">${title}</div>` :
    `<button type="button" data-node="${id}" title="${esc(path)}">${title}</button>`;
}

function diagram() {
  const node = fileIndex.find(n => n.path === selected);
  if (!node || !data.graph.available) return empty("尚未建立文件图谱，先在项目根目录运行", "devloop-skills graph");
  const lanes = [node.incoming, node.outbound];
  const routes = lanes.flatMap((side, i) => side.slice(0, 3).map((_, index, group) => {
    const y = 50 + (index - (group.length - 1) / 2) * 35;
    return `<path d="M${i ? 74 : 26},${y} C${i ? 69 : 31},${y} ${i ? 69 : 31},50 ${i ? 63 : 37},50" />`;
  }));
  const column = side => `<div class="lane">${side.slice(0, 3).map(e => graphNode(e.id)).join("") || "<span>暂无关联</span>"}</div>`;
  return `<div class="map">
    <div class="legend"><span>引用方 (${node.incoming.length})</span><span>当前文件</span><span>依赖项 (${node.outbound.length})</span></div>
    <div class="wires"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${routes.join("")}</svg>
      ${column(node.incoming)}${graphNode(node.id, true)}${column(node.outbound)}
    </div>
    <div class="mapfoot"><span>${esc(selected)}</span>${current === "home" ? link("graph", "展开图谱") : ""}</div>
  </div>`;
}

function searchable(items, render, placeholder, blank) {
  if (!items.length) return blank;
  const area = `<div class="filter"><input type="search" aria-label="${esc(placeholder)}" placeholder="${esc(placeholder)}"><span id="matches"></span></div><div id="items"></div>`;
  queueMicrotask(() => {
    const field = $("#view input");
    if (!field) return;
    function update() {
      const query = field.value.toLowerCase().trim();
      const subset = items.filter(it => JSON.stringify(it).toLowerCase().includes(query));
      $("#matches").textContent = count(subset.length) + " 条";
      $("#items").innerHTML = subset.slice(0, 200).map(render).join("") ||
        empty("没有符合条件的记录，请更换关键词");
      if (subset.length > 200) $("#items").innerHTML += empty("已显示前 200 条，可继续输入关键词缩小范围");
    }
    field.addEventListener("input", update);
    update();
  });
  return area;
}

function relations() {
  const node = fileIndex.find(n => n.path === selected);
  if (!node) return "";
  return `<div class="split">${[["引用方", node.incoming], ["依赖项", node.outbound]].map(([title, entries]) => box(title + " (" + entries.length + ")", entries.map(e =>
    `<button class="relation" data-node="${e.id}">${esc(data.graph.files[e.id])}<small>${esc(e.kind)} · ${e.n} 处${e.line ? " · L" + e.line : ""}</small></button>`
  ).join("") || empty("未发现相关记录"))).join("")}</div>`;
}

function graphPage() {
  const options = fileIndex.map(({ path, id }) => ({ path, id }));
  return `<div class="workspace"><section class="box">${searchable(options, ({ path, id }) =>
    `<button class="relation" data-node="${id}">${esc(path)}</button>`, "搜索文件路径", empty("暂无文件"))}</section>
    <div><div id="map">${diagram()}</div><div id="relations">${relations()}</div></div>
  </div>${data.graph.warnings.length ? box("分析提示", data.graph.warnings.map(item => line(item)).join("")) : ""}`;
}

function summary() {
  const t = data.current;
  if (!t) return empty("当前没有任务。可在终端创建任务后刷新。", 'devloop-skills task start "目标"');
  return `<div class="summary">${status(t.phase)}<h3>${esc(t.goal)}</h3>
    <small>工作范围　${esc(t.scope.map(p => p === "." ? "项目根目录" : p).join("、") || "未记录")}</small>
    ${meter("检查次数", t.attempts, t.budget)}${meter("角色调用", t.usage.calls, t.usage.maxCalls)}
    ${link("checks", "查看验收记录")}</div>`;
}

function change(item) {
  const mark = item.status === "??" ? "新增" : item.status.trim();
  const diff = item.plus !== undefined ? `<span class="delta">+${item.plus} <em>−${item.minus}</em></span>` : "";
  return line(item.path, "", diff + label(mark, mark === "D" ? "amber" : "blue"));
}

function taskItem(t) {
  return `<details><summary>${status(t.phase)} ${esc(t.goal)}</summary>${line("检查 " + t.checks.length + " 次", t.evidence.join(" · ") || "无已记录证据")}</details>`;
}

function home() {
  const g = data.graph;
  return metrics([["索引文件", g.files.length, "graph"], ["符号定义", g.available ? g.symbols : null, "graph"], ["依赖记录", g.available ? g.edges : null, "graph"], ["工作区变更", data.changes?.length, "changes"], ["项目记忆", data.memory.length, "memory"]]) +
    `<div class="primary"><div id="map">${diagram()}</div>${box("当前任务", summary(), "tasks")}</div>
      <div class="split">${box("文件变更", data.changes?.slice(0, 4).map(change).join("") || empty(data.changes ? "未发现可显示的改动" : "工作区未连接 Git"), "changes")}
      ${box("项目记忆", data.memory.slice(0, 3).map(item => line(item.text.split(" — ")[0], "", label(item.stale ? "需复核" : item.kind, item.stale ? "amber" : ""))).join("") || empty("尚无决策记录"), "memory")}</div>` +
      (g.stack.length ? box("项目技术栈", chips(g.stack)) : "");
}

function tasks() {
  const t = data.current, budget = t?.usage;
  return `<div class="split">${box("当前任务", summary())}${box("执行预算", budget ?
    line("执行模式", t.mode) + line("时间范围", time(budget.startedAt) ? time(budget.startedAt) + " 至 " + (time(budget.deadline) || "未设截止") : "暂无计时记录") +
    line("预计费用", budget.estimatedCostUsd == null ? "未提供费用数据" : "$" + budget.estimatedCostUsd + (budget.maxCostUsd == null ? "" : " / $" + budget.maxCostUsd)) +
    (budget.lastBlock ? line("最近阻塞", budget.lastBlock) : "") : empty("暂无预算"))}</div>` +
    box("待执行", data.queue.map(taskItem).join("") || empty("队列为空")) +
    box("历史任务", data.history.map(taskItem).join("") || empty("尚无历史任务"));
}

function agents() {
  const events = data.current?.usage.events ?? [];
  const team = data.parallel;
  const parallel = team.workers.length ? box("并行任务", line("运行状态", team.status + "　" + count(team.calls) + " 次调用") +
    team.workers.map(w => line(w.goal || w.id, [w.host, w.scope.join("、"), w.dependsOn.length ? "依赖 " + w.dependsOn.join("、") : "", w.files.join("、")].filter(Boolean).join("　"), status(w.status))).join("")) : "";
  return parallel + box("本次调用", events.map(e => line(e.role + " / " + e.host, time(e.at) +
    (e.durationMs === null ? "" : "　" + e.durationMs + " ms"), label(e.status))).join("") || empty("当前任务尚无调用记录")) +
    box(data.previousTeam ? "上一组角色交接" : "角色交接", data.agents.map(item =>
      line(item.role + " / " + item.host, item.evidence.join(" · "), label(item.readOnly ? "只读" : "开发", item.readOnly ? "" : "blue"))).join("") ||
      empty("未记录角色交接，团队任务运行后会出现在这里"));
}

function checks() {
  const t = data.current;
  if (!t) return box("验收记录", empty("没有进行中的任务"));
  const criteria = t.acceptance.length ? t.acceptance : t.criteria.map((criterion, i) => ({ criterion, evidence: t.evidence[i], status: t.phase === "completed" && t.evidence[i] ? "PASSED" : "NOT_VERIFIED" }));
  return box("验收条件", criteria.map(item => line(item.criterion, item.evidence, status(item.status))).join("") || empty("未配置验收条件")) +
    box("检查记录", t.checks.map(c => line(c.gate, time(c.at) + "　退出码 " + (c.exitCode ?? "未知"), status(c.ok ? "PASSED" : "FAILED"))).join("") || empty("尚未执行检查")) +
    box("证据文件", t.artifacts.map(a => line(a.name, a.path)).join("") || empty("未附加证据文件"));
}

function design() {
  const { components, tokens } = data.graph;
  return box("视觉基线", data.baselines.map(b => line(b.name, b.frames.map(frame => [frame.width + " × " + frame.height, frame.theme].join(" ")).join("　"), label(b.browser))).join("") || empty("尚无视觉基线", "devloop-skills visual capture --help")) +
    box("复用组件", components.length ? chips(components) : empty("未发现组件引用")) +
    box("样式与主题变量", searchable(tokens, text => line(text), "搜索样式或颜色值", empty("未发现样式声明")));
}

const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const decimal = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const usd = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "USD", maximumFractionDigits: 8 });
const dimensions = {versions: "版本", hosts: "宿主", models: "模型", skills: "技能", strategies: "协作方式"};
let dimension = "versions";

function evolution() {
  const report = data.evolution;
  if (!report) return box("任务统计", empty("数据暂不可用，请刷新重试。"));
  if (!report.tasks) return box("任务统计", empty("还没有可统计的任务。完成任务后刷新即可查看。", "devloop-skills task status"));
  const fields = [
    ["任务成功率", "successRate"], ["首次通过率", "firstPassRate"], ["需求覆盖率", "coverage"],
    ["失败恢复率", "recoveryRate"], ["用户纠正率", "correctionRate"], ["重复失败率", "repeatFailureRate"],
    ["回归率", "regressionRate"], ["误报完成率", "falseCompletionRate"],
    ["上下文准确率", "contextPrecision"], ["上下文召回率", "contextRecall"],
    ["记忆有效率", "memoryEffectiveness"], ["不必要提问", "unnecessaryQuestions", " 次/任务"],
    ["每次成功调用", "callsPerSuccess", " 次"], ["每次成功估算费用", "estimatedUsdPerSuccess", "USD"],
    ["每次成功消耗", "tokensPerSuccess", " Token"], ["每次成功耗时", "secondsPerSuccess", " 秒"],
  ];
  const choices = Object.entries(dimensions).map(([id, title]) =>
    `<option value="${id}" ${id === dimension ? "selected" : ""}>${title}</option>`).join("");
  const samples = [{ ...report, name: "全部任务" }, ...report[dimension]];
  const headings = samples.map(v => `<th scope="col">${esc(v.name || "未知")}<small>${count(v.tasks)} 个任务</small></th>`).join("");
  const body = fields.map(([title, key, unit]) => {
    const cells = samples.map(v => {
      const value = v.metrics[key];
      const text = value == null ? "—" : unit === "USD" ? usd.format(value) : unit ? decimal.format(value) + unit : percent.format(value);
      return `<td>${text}</td>`;
    }).join("");
    return `<tr><th scope="row">${title}</th>${cells}</tr>`;
  }).join("");
  return box("任务统计", `<div class="summary"><label>对比维度 <select id="dimension">${choices}</select></label>
    <small>${samples.length === 1 ? "此维度暂无分组记录。" : ""}— 表示没有可用数据。同一任务可计入多个分组，比较时请留意样本数量与任务难度。</small></div>
    <div class="comparison" role="region" aria-label="各分组任务指标" tabindex="0">
      <table aria-label="任务指标与分组对比"><thead><tr><th scope="col">指标</th>${headings}</tr></thead>
      <tbody>${body}</tbody></table>
    </div>`, "tasks");
}

view.addEventListener("change", event => {
  if (event.target.id !== "dimension" || !Object.hasOwn(dimensions, event.target.value)) return;
  dimension = event.target.value;
  view.innerHTML = evolution();
  $("#dimension").focus();
});

function health() {
  const h = data.health;
  return !h ? box("工程质量", empty("尚无工程健康报告", "devloop-skills audit --deep --record")) :
    metrics([["错误", h.errors, "health"], ["警告", h.warnings, "health"], ["历史报告", h.history.length, "health"]]) +
    box("检查结果", searchable(h.findings, f => line(f.path + (f.line ? ":" + f.line : ""), f.message, label(f.rule, f.severity === "error" ? "red" : "amber")), "搜索文件、规则或问题", empty("报告没有列出问题"))) +
    box("历史记录", h.history.slice().reverse().map(h => line(time(h.at), h.errors + " 个错误　" + h.warnings + " 个警告")).join("") || empty("暂无历史记录"));
}

const pages = {
  home, graph: graphPage, tasks, agents, checks, design, health, evolution,
  changes: () => box("工作区变更", searchable(data.changes ?? [], change, "搜索文件或 Git 状态", empty(data.changes ? "未发现可显示的改动" : "工作区未连接 Git"))),
  memory: () => box("项目记忆", searchable(data.memory, m => line(m.text, m.sources.join(" · ") || m.id, label(m.stale ? "需复核" : m.kind, m.stale ? "amber" : "")), "搜索决策、约定或文件", empty("尚无决策记录"))),
};

function render() {
  if (!data) return;
  const hash = location.hash.slice(1);
  current = Object.hasOwn(pages, hash) ? hash : "home";
  const title = current === "home" ? data.project : nav[current];
  $("h1").textContent = title;
  document.title = title + " · DevLoop";
  for (const a of document.querySelectorAll("nav a")) {
    if (a.hash === "#" + current) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  $("#branch").textContent = [data.project, data.branch, data.head].filter(Boolean).join(" / ");
  $("#message").textContent = data.problems.join("　");
  view.innerHTML = pages[current]();
}

function selectNode(button) {
  selected = data.graph.files[Number(button.dataset.node)];
  $("#map").innerHTML = diagram();
  if ($("#relations")) $("#relations").innerHTML = relations();
}
view.addEventListener("click", event => {
  const node = event.target.closest("[data-node]");
  if (node) selectNode(node);
});
async function refresh() {
  $("#refresh").disabled = true;
  try {
    const result = await fetch("/api/project", { headers: { "X-DevLoop-View": "1" } });
    if (!result.ok) throw new Error();
    const next = await result.json();
    const field = $("#view input");
    const query = field?.value;
    const oldFocus = field && document.activeElement === field;
    data = next;
    makeIndex();
    render();
    if (query) {
      const input = $("#view input");
      if (input) {
        input.value = query;
        queueMicrotask(() => input.dispatchEvent(new Event("input")));
        if (oldFocus) input.focus();
      }
    }
    $("#synced").textContent = "上次刷新 " + new Date().toLocaleTimeString("zh-CN");
  } catch {
    $("#message").textContent = "无法读取项目，请确认服务仍在运行并重试。";
    $("#synced").textContent = "刷新失败";
  } finally {
    $("#refresh").disabled = false;
  }
}
$("#refresh").addEventListener("click", refresh);
addEventListener("hashchange", () => { render(); $("h1").focus(); window.scrollTo(0, 0); });
refresh();
