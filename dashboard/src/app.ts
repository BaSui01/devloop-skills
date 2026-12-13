import type {
  DashboardData,
  EvolutionDimension,
  FileIndexNode,
  NavPageId,
} from "./types.js";
import { NAV_ITEMS, qs } from "./format.js";
import {
  buildFileIndex,
  renderDiagram,
  renderGraphPage,
  renderRelations,
} from "./graph.js";
import {
  DIMENSIONS,
  renderAgents,
  renderChanges,
  renderChecks,
  renderDesign,
  renderEvolution,
  renderHealth,
  renderHome,
  renderMemory,
  renderTasks,
  searchable,
} from "./views.js";

const THEME_STORAGE_KEY = "devloop-theme";

let data: DashboardData | null = null;
let selected: string | undefined;
let current: NavPageId = "home";
let fileIndex: FileIndexNode[] = [];
let dimension: EvolutionDimension = "versions";

const viewEl = qs<HTMLElement>("#view");
const navEl = qs<HTMLElement>("#nav");
const refreshBtn = qs<HTMLButtonElement>("#refresh");
const themeBtn = qs<HTMLButtonElement>("#theme-toggle");

if (navEl) {
  navEl.innerHTML = (Object.entries(NAV_ITEMS) as Array<[NavPageId, string]>)
    .map(([id, title]) => `<a href="#${id}">${title}</a>`)
    .join("");
}

function getPreferredTheme(): "light" | "dark" {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Ignore storage access errors under restricted contexts.
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function applyTheme(theme: "light" | "dark"): void {
  document.documentElement.dataset.theme = theme;
  if (themeBtn) {
    const nextLabel = theme === "dark" ? "切换到浅色主题" : "切换到深色主题";
    themeBtn.setAttribute("aria-label", nextLabel);
    themeBtn.setAttribute("title", nextLabel);
    themeBtn.setAttribute("aria-pressed", String(theme === "dark"));
  }
}

applyTheme(getPreferredTheme());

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

const pageRenderers: Record<NavPageId, (d: DashboardData) => string> = {
  home: (d) => renderHome(d, fileIndex, selected),
  graph: (d) => renderGraphPage(d.graph, fileIndex, selected, searchable),
  tasks: renderTasks,
  agents: renderAgents,
  checks: renderChecks,
  design: renderDesign,
  health: renderHealth,
  evolution: (d) => renderEvolution(d, dimension),
  changes: renderChanges,
  memory: renderMemory,
};

function isNavPageId(value: string): value is NavPageId {
  return Object.hasOwn(pageRenderers, value);
}

function render(): void {
  if (!data || !viewEl) return;
  const hash = location.hash.slice(1);
  current = isNavPageId(hash) ? hash : "home";
  const title = current === "home" ? data.project : NAV_ITEMS[current];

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

function selectNode(button: HTMLElement): void {
  if (!data) return;
  selected = data.graph.files[Number(button.dataset.node)];
  const mapEl = qs("#map");
  if (mapEl) mapEl.innerHTML = renderDiagram(data.graph, fileIndex, selected, current);
  const relationsEl = qs("#relations");
  if (relationsEl) relationsEl.innerHTML = renderRelations(data.graph, fileIndex, selected);
}

viewEl?.addEventListener("change", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLSelectElement)) return;
  if (target.id !== "dimension" || !Object.hasOwn(DIMENSIONS, target.value)) return;
  dimension = target.value as EvolutionDimension;
  if (data) {
    viewEl.innerHTML = renderEvolution(data, dimension);
    qs<HTMLSelectElement>("#dimension")?.focus();
  }
});

viewEl?.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const node = target.closest<HTMLElement>("[data-node]");
  if (node) selectNode(node);
});

async function refresh(): Promise<void> {
  if (refreshBtn) {
    refreshBtn.disabled = true;
    refreshBtn.classList.add("is-loading");
  }

  try {
    const result = await fetch("/api/project", {
      headers: { "X-DevLoop-View": "1" },
    });
    if (!result.ok) throw new Error("Failed to fetch project data");
    const next = (await result.json()) as DashboardData;

    const field = qs<HTMLInputElement>("#view input");
    const query = field?.value;
    const oldFocus = Boolean(field && document.activeElement === field);

    data = next;
    const built = buildFileIndex(data.graph, selected);
    fileIndex = built.fileIndex;
    selected = built.selected;
    render();

    if (query) {
      const input = qs<HTMLInputElement>("#view input");
      if (input) {
        input.value = query;
        queueMicrotask(() => input.dispatchEvent(new Event("input")));
        if (oldFocus) input.focus();
      }
    }

    const syncedEl = qs("#synced");
    if (syncedEl) {
      syncedEl.textContent = `上次刷新 ${new Date().toLocaleTimeString("zh-CN")}`;
      syncedEl.classList.remove("is-error");
    }
  } catch {
    const messageEl = qs("#message");
    if (messageEl) {
      messageEl.textContent = "无法读取项目，请确认服务仍在运行并重试。";
    }
    const syncedEl = qs("#synced");
    if (syncedEl) {
      syncedEl.textContent = "刷新失败";
      syncedEl.classList.add("is-error");
    }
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

void refresh();
