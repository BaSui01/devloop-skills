import type {
  DashboardData,
  DashboardFilters,
  EvolutionDimension,
  FileIndexNode,
  NavPageId,
} from "./types.js";
import { esc, navIconSvg, navTitle, qs } from "./format.js";
import {
  buildFileIndex,
  renderDiagram,
  renderGraphPage,
  renderRelations,
} from "./graph.js";
import {
  DIMENSION_TITLES,
  NAV_GROUPS,
  NAV_TITLES,
  getLocale,
  setLocale,
  t,
} from "./i18n.js";
import {
  renderAgents,
  renderAutonomy,
  renderChanges,
  renderChecks,
  renderDesign,
  renderEvolution,
  renderHealth,
  renderHome,
  renderLineage,
  renderMemory,
  renderSkills,
  renderTasks,
  renderTelemetry,
  searchable,
} from "./views.js";

const THEME_STORAGE_KEY = "devloop-theme";
const AUTO_REFRESH_MS = 5000;

let data: DashboardData | null = null;
let selected: string | undefined;
let nodeHistory: string[] = [];
let current: NavPageId = "home";
let fileIndex: FileIndexNode[] = [];
let dimension: EvolutionDimension = "versions";
let hideEmptyMetrics = false;
let filters: DashboardFilters = { timeRange: "all", host: "", skill: "" };
let autoRefreshTimer: number | null = null;
let sseAbort: AbortController | null = null;
let lastSyncedAt: Date | null = null;

const viewEl = qs<HTMLElement>("#view");
const navEl = qs<HTMLElement>("#nav");
const refreshBtn = qs<HTMLButtonElement>("#refresh");
const autoRefreshBtn = qs<HTMLButtonElement>("#auto-refresh");
const themeBtn = qs<HTMLButtonElement>("#theme-toggle");
const langBtn = qs<HTMLButtonElement>("#lang-toggle");
const drawerEl = qs<HTMLElement>("#drawer");
const drawerBackdropEl = qs<HTMLElement>("#drawer-backdrop");
const drawerTitleEl = qs<HTMLElement>("#drawer-title");
const drawerBodyEl = qs<HTMLElement>("#drawer-body");
const cmdkTriggerBtn = qs<HTMLButtonElement>("#cmdk-trigger");
const cmdkModalEl = qs<HTMLElement>("#cmdk-modal");
const cmdkInputEl = qs<HTMLInputElement>("#cmdk-input");
const cmdkResultsEl = qs<HTMLElement>("#cmdk-results");
const toastStackEl = qs<HTMLElement>("#toast-stack");

function showToast(message: string, tone: "ok" | "err" = "ok"): void {
  if (!toastStackEl) return;
  const el = document.createElement("div");
  el.className = `toast ${tone === "ok" ? "toast-ok" : "toast-err"}`;
  el.textContent = message;
  toastStackEl.appendChild(el);
  window.setTimeout(() => el.remove(), 3500);
}

function openDrawer(title: string, bodyHtml: string): void {
  if (!drawerEl || !drawerBackdropEl || !drawerTitleEl || !drawerBodyEl) return;
  drawerTitleEl.textContent = title;
  drawerBodyEl.innerHTML = bodyHtml;
  drawerBackdropEl.hidden = false;
  drawerEl.hidden = false;
  drawerEl.setAttribute("aria-hidden", "false");
}

function closeDrawer(): void {
  if (!drawerEl || !drawerBackdropEl) return;
  drawerEl.hidden = true;
  drawerBackdropEl.hidden = true;
  drawerEl.setAttribute("aria-hidden", "true");
}

qs("#drawer-close")?.addEventListener("click", closeDrawer);
drawerBackdropEl?.addEventListener("click", closeDrawer);

function renderCmdkResults(queryText: string): void {
  if (!cmdkResultsEl) return;
  const q = queryText.toLowerCase().trim();
  const locale = getLocale();
  const items: Array<{ label: string; kind: string; hash?: string; skill?: string }> = [];

  for (const [id, title] of Object.entries(NAV_TITLES[locale]) as Array<[NavPageId, string]>) {
    items.push({ label: title, kind: t("页面", "Page"), hash: `#${id}` });
  }
  if (data?.skillsCatalog) {
    const allSkills = [
      ...data.skillsCatalog.core,
      ...data.skillsCatalog.stackMatched,
      ...data.skillsCatalog.governance,
      ...data.skillsCatalog.suppressed,
    ];
    for (const sk of allSkills) {
      items.push({ label: sk.id, kind: `Skill (${sk.tier})`, skill: sk.id });
    }
  }
  if (data?.graph?.files) {
    for (const f of data.graph.files.slice(0, 80)) {
      items.push({ label: f, kind: t("文件", "File"), hash: "#graph" });
    }
  }

  const filtered = (q ? items.filter((i) => `${i.label} ${i.kind}`.toLowerCase().includes(q)) : items).slice(0, 15);
  cmdkResultsEl.innerHTML =
    filtered
      .map(
        (it, idx) =>
          `<button type="button" class="cmdk-item ${idx === 0 ? "is-selected" : ""}" data-cmdk-hash="${esc(it.hash ?? "")}" data-cmdk-skill="${esc(it.skill ?? "")}"><span>${esc(it.label)}</span><small>${esc(it.kind)}</small></button>`,
      )
      .join("") || `<div class="empty"><p>${esc(t("没有匹配结果", "No matching results"))}</p></div>`;
}

function openCmdk(): void {
  if (!cmdkModalEl || !cmdkInputEl) return;
  cmdkModalEl.hidden = false;
  cmdkInputEl.value = "";
  renderCmdkResults("");
  cmdkInputEl.focus();
}

function closeCmdk(): void {
  if (!cmdkModalEl) return;
  cmdkModalEl.hidden = true;
}

cmdkTriggerBtn?.addEventListener("click", openCmdk);
qs("#cmdk-close")?.addEventListener("click", closeCmdk);
cmdkModalEl?.addEventListener("click", (ev) => {
  if (ev.target === cmdkModalEl) closeCmdk();
});
cmdkInputEl?.addEventListener("input", () => renderCmdkResults(cmdkInputEl.value));
cmdkResultsEl?.addEventListener("click", (ev) => {
  const btn = (ev.target as Element).closest<HTMLButtonElement>("[data-cmdk-hash]");
  if (!btn) return;
  const hash = btn.dataset.cmdkHash;
  const skill = btn.dataset.cmdkSkill;
  closeCmdk();
  if (skill) {
    location.hash = "#skills";
    openSkillDrawer(skill);
  } else if (hash) {
    location.hash = hash;
  }
});

function openSkillDrawer(skillId: string): void {
  const cat = data?.skillsCatalog;
  if (!cat) return;
  const card = [...cat.core, ...cat.stackMatched, ...cat.governance, ...cat.suppressed].find((s) => s.id === skillId);
  if (!card) return;
  const html = `
    <div class="chips">
      <span class="tag blue">${esc(card.tier)}</span>
      <span class="tag ${card.matched ? "green" : "amber"}">${esc(card.matched ? t("当前技术栈已激活", "Active for stack") : t("非当前栈已抑制", "Suppressed"))}</span>
      ${card.hasProbe ? `<span class="tag green">${esc(t("含确定性探针", "Executable probe"))}</span>` : ""}
    </div>
    <div class="box">
      <div class="line"><div><strong>${esc(t("推荐次数", "Recommended"))}</strong></div><b>${card.recommendedCount}</b></div>
      <div class="line"><div><strong>${esc(t("实际调用次数", "Actually Used"))}</strong></div><b>${card.usedCount}</b></div>
      <div class="line"><div><strong>${esc(t("成功次数", "Successful Outcomes"))}</strong></div><b>${card.successCount}</b></div>
    </div>
    ${card.probeScript ? `<pre class="drawer-pre">node ${esc(card.probeScript)} .</pre>` : ""}
  `;
  openDrawer(skillId, html);
}

function renderNav(): void {
  if (!navEl) return;
  const locale = getLocale();
  const titles = NAV_TITLES[locale];
  const counts: Partial<Record<NavPageId, number>> = {
    tasks: data?.queuedTasks?.length ?? data?.queue?.length ?? 0,
    skills: data?.skillsCatalog?.total ?? 0,
    changes: data?.changes?.length ?? 0,
  };
  navEl.innerHTML = NAV_GROUPS.map(
    (grp) => `<div class="nav-group">
      <div class="nav-group-title">${esc(grp.label[locale])}</div>
      <div class="nav-group-list">
        ${grp.items
          .map((id) => {
            const badge = counts[id];
            const badgeHtml = badge ? `<span class="nav-badge">${badge}</span>` : "";
            return `<a href="#${id}">${navIconSvg(id)}<span>${esc(titles[id])}</span>${badgeHtml}</a>`;
          })
          .join("")}
      </div>
    </div>`,
  ).join("");
}

function getPreferredTheme(): "light" | "dark" {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Ignore storage access errors.
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function applyTheme(theme: "light" | "dark"): void {
  document.documentElement.dataset.theme = theme;
  if (themeBtn) {
    const nextLabel =
      theme === "dark"
        ? t("切换到浅色主题", "Switch to light theme")
        : t("切换到深色主题", "Switch to dark theme");
    themeBtn.setAttribute("aria-label", nextLabel);
    themeBtn.setAttribute("title", nextLabel);
    themeBtn.setAttribute("aria-pressed", String(theme === "dark"));
  }
}

function updateLangButton(): void {
  const locale = getLocale();
  document.documentElement.lang = locale;
  if (langBtn) {
    langBtn.textContent = locale === "zh-CN" ? "EN" : "中";
    const label =
      locale === "zh-CN" ? "Switch to English" : "切换为中文";
    langBtn.setAttribute("aria-label", label);
    langBtn.setAttribute("title", label);
  }
  if (refreshBtn) {
    const refreshLabel = t("刷新数据", "Refresh data");
    refreshBtn.setAttribute("aria-label", refreshLabel);
    refreshBtn.setAttribute("title", `${refreshLabel} (r)`);
  }
  if (autoRefreshBtn) {
    const isAuto = autoRefreshTimer !== null;
    const autoLabel = isAuto
      ? t("关闭自动刷新 (5s)", "Disable auto-refresh (5s)")
      : t("开启自动刷新 (5s)", "Enable auto-refresh (5s)");
    autoRefreshBtn.setAttribute("aria-label", autoLabel);
    autoRefreshBtn.setAttribute("title", autoLabel);
  }
}

function updateSyncedLabel(failed = false): void {
  const syncedEl = qs("#synced");
  if (!syncedEl) return;
  if (failed) {
    syncedEl.textContent = t("刷新失败", "Sync failed");
    syncedEl.classList.add("is-error");
    return;
  }
  syncedEl.classList.remove("is-error");
  if (lastSyncedAt) {
    syncedEl.textContent = `${t("上次刷新", "Synced")} ${lastSyncedAt.toLocaleTimeString(getLocale())}`;
  } else {
    syncedEl.textContent = t("正在读取数据", "Loading...");
  }
}

renderNav();
applyTheme(getPreferredTheme());
updateLangButton();

themeBtn?.addEventListener("click", () => {
  const currentTheme =
    document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  const nextTheme = currentTheme === "dark" ? "light" : "dark";
  applyTheme(nextTheme);
  try {
    localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
  } catch {
    // Ignore storage errors.
  }
});

langBtn?.addEventListener("click", () => {
  const field = qs<HTMLInputElement>("#view input[type='search']");
  const query = field?.value;
  const nextLocale = getLocale() === "zh-CN" ? "en" : "zh-CN";
  setLocale(nextLocale);
  renderNav();
  updateLangButton();
  applyTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light");
  updateSyncedLabel(false);
  render();
  if (query) {
    const input = qs<HTMLInputElement>("#view input[type='search']");
    if (input) {
      input.value = query;
      queueMicrotask(() => input.dispatchEvent(new Event("input")));
    }
  }
});

async function startEventStream(): Promise<void> {
  sseAbort?.abort();
  sseAbort = new AbortController();
  try {
    const res = await fetch("/api/events/stream", {
      headers: { "X-DevLoop-View": "1" },
      signal: sseAbort.signal,
    });
    if (!res.ok || !res.body) return;
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let first = true;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      if (buffer.includes("event: snapshot")) {
        buffer = "";
        if (first) {
          first = false;
        } else if (!document.hidden) {
          void refresh();
        }
      }
    }
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") return;
  }
}

function toggleAutoRefresh(): void {
  if (autoRefreshTimer !== null) {
    window.clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
    sseAbort?.abort();
    sseAbort = null;
    autoRefreshBtn?.classList.remove("is-active");
    autoRefreshBtn?.setAttribute("aria-pressed", "false");
  } else {
    autoRefreshTimer = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, AUTO_REFRESH_MS);
    void startEventStream();
    autoRefreshBtn?.classList.add("is-active");
    autoRefreshBtn?.setAttribute("aria-pressed", "true");
  }
  updateLangButton();
}

autoRefreshBtn?.addEventListener("click", toggleAutoRefresh);

const pageRenderers: Record<NavPageId, (d: DashboardData) => string> = {
  home: (d) => renderHome(d, fileIndex, selected, nodeHistory.length > 0),
  graph: (d) =>
    renderGraphPage(
      d.graph,
      fileIndex,
      selected,
      nodeHistory.length > 0,
      searchable,
    ),
  tasks: renderTasks,
  agents: renderAgents,
  checks: renderChecks,
  skills: renderSkills,
  design: renderDesign,
  health: renderHealth,
  evolution: (d) => renderEvolution(d, dimension, hideEmptyMetrics),
  changes: renderChanges,
  memory: renderMemory,
  autonomy: (d) => renderAutonomy(d, filters),
  lineage: renderLineage,
  telemetry: (d) => renderTelemetry(d, filters),
};

function isNavPageId(value: string): value is NavPageId {
  return Object.hasOwn(pageRenderers, value);
}

function render(): void {
  if (!data || !viewEl) return;
  const hash = location.hash.slice(1);
  current = isNavPageId(hash) ? hash : "home";
  const title = current === "home" ? data.project : navTitle(current);

  const h1 = qs<HTMLHeadingElement>("h1");
  if (h1) h1.textContent = title;
  document.title = `${title} · DevLoop`;

  for (const anchor of document.querySelectorAll<HTMLAnchorElement>("nav a")) {
    if (anchor.hash === `#${current}`) {
      anchor.setAttribute("aria-current", "page");
    } else {
      anchor.removeAttribute("aria-current");
    }
  }

  const branchEl = qs("#branch");
  if (branchEl) {
    branchEl.textContent = [data.project, data.branch, data.head]
      .filter(Boolean)
      .join(" / ");
  }

  const messageEl = qs("#message");
  if (messageEl) {
    messageEl.textContent = data.problems.join("　");
  }

  viewEl.innerHTML = pageRenderers[current](data);
}

function updateGraphPanels(): void {
  if (!data) return;
  const mapEl = qs("#map");
  if (mapEl) {
    mapEl.innerHTML = renderDiagram(
      data.graph,
      fileIndex,
      selected,
      current,
      nodeHistory.length > 0,
    );
  }
  const relationsEl = qs("#relations");
  if (relationsEl) {
    relationsEl.innerHTML = renderRelations(data.graph, fileIndex, selected);
  }
}

function selectNode(button: HTMLElement): void {
  if (!data) return;
  const nextPath = data.graph.files[Number(button.dataset.node)];
  if (!nextPath || nextPath === selected) return;
  if (selected) nodeHistory.push(selected);
  if (nodeHistory.length > 30) nodeHistory.shift();
  selected = nextPath;
  updateGraphPanels();
}

function goBackNode(): void {
  const prev = nodeHistory.pop();
  if (!prev) return;
  selected = prev;
  updateGraphPanels();
}

viewEl?.addEventListener("change", (event) => {
  const target = event.target;
  if (target instanceof HTMLSelectElement && target.id === "dimension") {
    const valid = Object.hasOwn(DIMENSION_TITLES[getLocale()], target.value);
    if (!valid) return;
    dimension = target.value as EvolutionDimension;
    if (data) {
      viewEl.innerHTML = renderEvolution(data, dimension, hideEmptyMetrics);
      qs<HTMLSelectElement>("#dimension")?.focus();
    }
  } else if (
    target instanceof HTMLInputElement &&
    target.id === "hide-empty-metrics"
  ) {
    hideEmptyMetrics = target.checked;
    if (data) {
      viewEl.innerHTML = renderEvolution(data, dimension, hideEmptyMetrics);
      qs<HTMLInputElement>("#hide-empty-metrics")?.focus();
    }
  } else if (target instanceof HTMLSelectElement && target.id === "filter-time") {
    filters.timeRange = target.value as DashboardFilters["timeRange"];
    void refresh();
  } else if (target instanceof HTMLSelectElement && target.id === "filter-host") {
    filters.host = target.value;
    void refresh();
  } else if (target instanceof HTMLSelectElement && target.id === "filter-skill") {
    filters.skill = target.value;
    void refresh();
  }
});

viewEl?.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;

  const backBtn = target.closest<HTMLElement>("[data-graph-back]");
  if (backBtn) {
    goBackNode();
    return;
  }

  const controlBtn = target.closest<HTMLButtonElement>("[data-control]");
  if (controlBtn && !controlBtn.disabled) {
    const action = controlBtn.dataset.control;
    controlBtn.disabled = true;
    void fetch("/api/control", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-DevLoop-View": "1" },
      body: JSON.stringify({ action }),
    })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; summary?: string };
        if (!res.ok || body.ok === false) {
          throw new Error(body.error || body.summary || `Control failed (${res.status})`);
        }
        showToast(body.summary || t(`操作成功: ${action}`, `Action completed: ${action}`), "ok");
        return refresh();
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : t("控制操作失败", "Control failed");
        const msgEl = qs("#message");
        if (msgEl) msgEl.textContent = msg;
        showToast(msg, "err");
        updateSyncedLabel(true);
      })
      .finally(() => {
        controlBtn.disabled = false;
      });
    return;
  }

  const skillCard = target.closest<HTMLElement>("[data-drawer-skill]");
  if (skillCard?.dataset.drawerSkill) {
    openSkillDrawer(skillCard.dataset.drawerSkill);
    return;
  }

  const handoffBtn = target.closest<HTMLElement>("[data-drawer-handoff]");
  if (handoffBtn?.dataset.drawerHandoff) {
    const memo = data?.handoffs?.find((h) => h.id === handoffBtn.dataset.drawerHandoff);
    if (memo) {
      openDrawer(memo.filename, `<pre class="drawer-pre">${esc(memo.preview)}</pre>`);
    }
    return;
  }

  const rbBtn = target.closest<HTMLButtonElement>("[data-rollback-version]");
  if (rbBtn && !rbBtn.disabled) {
    const versionId = rbBtn.dataset.rollbackVersion;
    if (!versionId) return;
    void fetch("/api/control", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-DevLoop-View": "1" },
      body: JSON.stringify({ action: "rollback", versionId, reason: "Triggered from Dashboard" }),
    })
      .then(async (res) => {
        const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
        if (!res.ok || body.ok === false) {
          throw new Error(body.error || `Rollback failed (${res.status})`);
        }
        return refresh();
      })
      .catch((err: unknown) => {
        const msgEl = qs("#message");
        if (msgEl) msgEl.textContent = err instanceof Error ? err.message : t("回滚操作失败", "Rollback failed");
        updateSyncedLabel(true);
      });
    return;
  }

  const exportBtn = target.closest<HTMLButtonElement>("[data-export]");
  if (exportBtn) {
    void fetch("/api/export", { headers: { "X-DevLoop-View": "1" } })
      .then((r) => r.blob())
      .then((blob) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `devloop-${data?.project ?? "report"}.json`;
        a.click();
        URL.revokeObjectURL(url);
      });
    return;
  }

  const copyBtn = target.closest<HTMLButtonElement>("[data-copy]");
  if (copyBtn) {
    const text = copyBtn.dataset.copy ?? "";
    void navigator.clipboard?.writeText(text).then(() => {
      const original = copyBtn.textContent;
      copyBtn.textContent = t("已复制 ✓", "Copied ✓");
      window.setTimeout(() => {
        copyBtn.textContent = original;
      }, 1500);
    });
    return;
  }

  const node = target.closest<HTMLElement>("[data-node]");
  if (node) selectNode(node);
});

viewEl?.addEventListener("submit", (event) => {
  const form = (event.target as Element).closest<HTMLFormElement>("[data-control-enqueue]");
  if (!form) return;
  event.preventDefault();
  const fd = new FormData(form);
  const goal = String(fd.get("goal") ?? "").trim();
  const mode = String(fd.get("mode") ?? "autonomous");
  const priority = Number(fd.get("priority") ?? 100);
  if (!goal) return;
  void fetch("/api/control", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-DevLoop-View": "1" },
    body: JSON.stringify({ action: "enqueue", goal, mode, priority }),
  })
    .then(async (res) => {
      const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || body.ok === false) throw new Error(body.error || "Enqueue failed");
      showToast(t("任务已加入优先队列", "Task enqueued"), "ok");
      form.reset();
      return refresh();
    })
    .catch((err: unknown) => {
      showToast(err instanceof Error ? err.message : "Enqueue failed", "err");
    });
});

viewEl?.addEventListener("mouseover", (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const btn = target.closest<HTMLElement>(".lane [data-node]");
  if (!btn) return;
  const wire = qs(`.wires path[data-wire="${btn.dataset.node}"]`);
  wire?.classList.add("is-highlighted");
});

viewEl?.addEventListener("mouseout", (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const btn = target.closest<HTMLElement>(".lane [data-node]");
  if (!btn) return;
  const wire = qs(`.wires path[data-wire="${btn.dataset.node}"]`);
  wire?.classList.remove("is-highlighted");
});

function buildProjectApiUrl(): string {
  const params = new URLSearchParams();
  if (filters.timeRange !== "all") {
    const hours = filters.timeRange === "24h" ? 24 : filters.timeRange === "7d" ? 168 : 720;
    params.set("since", new Date(Date.now() - hours * 3600_000).toISOString());
  }
  if (filters.host) params.set("host", filters.host);
  if (filters.skill) params.set("skill", filters.skill);
  const qsText = params.toString();
  return qsText ? `/api/project?${qsText}` : "/api/project";
}

async function refresh(): Promise<void> {
  if (refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.classList.add("is-loading");
  }

  try {
    const result = await fetch(buildProjectApiUrl(), {
      headers: { "X-DevLoop-View": "1" },
    });
    if (!result.ok) throw new Error("Failed to fetch project data");
    const next = (await result.json()) as DashboardData;

    const field = qs<HTMLInputElement>("#view input[type='search']");
    const query = field?.value;
    const oldFocus = Boolean(field && document.activeElement === field);

    data = next;
    const built = buildFileIndex(data.graph, selected);
    fileIndex = built.fileIndex;
    selected = built.selected;
    renderNav();
    render();

    if (query) {
      const input = qs<HTMLInputElement>("#view input[type='search']");
      if (input) {
        input.value = query;
        queueMicrotask(() => input.dispatchEvent(new Event("input")));
        if (oldFocus) input.focus();
      }
    }

    lastSyncedAt = new Date();
    updateSyncedLabel(false);
  } catch {
    const messageEl = qs("#message");
    if (messageEl) {
      messageEl.textContent = t(
        "无法读取项目，请确认服务仍在运行并重试。",
        "Unable to read project data. Ensure the server is running and retry.",
      );
    }
    updateSyncedLabel(true);
  } finally {
    if (refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.classList.remove("is-loading");
    }
  }
}

refreshBtn?.addEventListener("click", () => {
  void refresh();
});

window.addEventListener("hashchange", () => {
  render();
  qs<HTMLHeadingElement>("h1")?.focus();
  window.scrollTo(0, 0);
});

window.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (cmdkModalEl?.hidden) openCmdk();
    else closeCmdk();
    return;
  }
  if (event.key === "Escape") {
    if (cmdkModalEl && !cmdkModalEl.hidden) {
      closeCmdk();
      return;
    }
    if (drawerEl && !drawerEl.hidden) {
      closeDrawer();
      return;
    }
  }
  const target = event.target;
  const isTyping =
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement;

  if (event.key === "Escape" && target instanceof HTMLInputElement && target.type === "search") {
    if (target.value) {
      target.value = "";
      target.dispatchEvent(new Event("input"));
    }
    return;
  }

  if (isTyping || event.metaKey || event.ctrlKey || event.altKey) return;

  if (event.key === "/") {
    const search = qs<HTMLInputElement>("#view input[type='search']");
    if (search) {
      event.preventDefault();
      search.focus();
    }
  } else if (event.key === "r" || event.key === "R") {
    event.preventDefault();
    void refresh();
  }
});

void refresh();
