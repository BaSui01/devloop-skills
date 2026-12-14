import type { NavPageId } from "./types.js";
import { NAV_TITLES, PHASE_TITLES, getLocale, t } from "./i18n.js";

export function navTitle(id: NavPageId): string {
  return NAV_TITLES[getLocale()][id];
}

export function qs<T extends Element = HTMLElement>(selector: string): T | null {
  return document.querySelector<T>(selector);
}

export function esc(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function count(n: number | null | undefined): string {
  return n === null || n === undefined ? "—" : n.toLocaleString(getLocale());
}

export function time(at: string | null | undefined): string {
  if (!at || Number.isNaN(Date.parse(at))) return "";
  return new Date(at).toLocaleString(getLocale(), {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatPercent(value: number): string {
  return new Intl.NumberFormat(getLocale(), {
    style: "percent",
    maximumFractionDigits: 1,
  }).format(value);
}

export function formatDecimal(value: number): string {
  return new Intl.NumberFormat(getLocale(), {
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatUsd(value: number): string {
  return new Intl.NumberFormat(getLocale(), {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 8,
  }).format(value);
}

export function fileName(path: string): string {
  return path.split("/").at(-1) ?? path;
}

export type TagColor = "" | "green" | "blue" | "amber" | "red";

export function labelTag(text: string, color: TagColor = ""): string {
  return `<span class="tag ${color}">${esc(text)}</span>`;
}

export function statusTag(key: string): string {
  const color: TagColor =
    key === "completed" || key === "verified" || key === "PASSED"
      ? "green"
      : key === "working"
        ? "blue"
        : key === "FAILED" || key === "BLOCKED"
          ? "red"
          : "amber";
  const label = PHASE_TITLES[getLocale()][key] ?? key;
  return labelTag(label, color);
}

export function emptyState(title: string, command = ""): string {
  const copyLabel = t("复制", "Copy");
  const cmdHtml = command
    ? `<div class="cmd-box"><code>${esc(command)}</code><button type="button" class="copy-cmd" data-copy="${esc(command)}" aria-label="${esc(copyLabel)}">${esc(copyLabel)}</button></div>`
    : "";
  return `<div class="empty"><p>${esc(title)}</p>${cmdHtml}</div>`;
}

export function linkTo(key: NavPageId, text: string): string {
  return `<a href="#${key}">${esc(text)} <span aria-hidden="true">↗</span></a>`;
}

export function boxSection(
  name: string,
  content: string,
  href?: NavPageId,
  cls = "",
): string {
  const more = href ? linkTo(href, t("查看全部", "View all")) : "";
  return `<section class="box ${cls}"><header><h2>${esc(name)}</h2>${more}</header>${content}</section>`;
}

export function lineItem(
  primary: string,
  secondary = "",
  extra = "",
): string {
  const sub = secondary ? `<small>${esc(secondary)}</small>` : "";
  return `<div class="line"><div><strong>${esc(primary)}</strong>${sub}</div>${extra}</div>`;
}

export function chipList(items: string[]): string {
  return `<div class="chips">${items.map((item) => labelTag(item)).join("")}</div>`;
}

export type MetricEntry = [
  title: string,
  value: number | null | undefined,
  target: NavPageId,
];

export function metricsGrid(items: MetricEntry[]): string {
  return `<div class="metrics">${items
    .map(
      ([title, value, target]) =>
        `<a href="#${target}"><span>${esc(title)}</span><b>${esc(count(value))}</b></a>`,
    )
    .join("")}</div>`;
}

export function meterBar(
  title: string,
  used: number | null,
  total: number | null,
): string {
  const progress = total
    ? `<progress aria-label="${esc(title)}" max="${total}" value="${used ?? 0}"></progress>`
    : "";
  return `<div class="meter"><div><span>${esc(title)}</span><b>${count(used)} / ${count(total)}</b></div>${progress}</div>`;
}

export function sparklineSvg(values: number[]): string {
  if (!values.length) return "";
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values
    .map((v, i) => {
      const x = values.length === 1 ? 50 : (i / (values.length - 1)) * 100;
      const y = 22 - ((v - min) / span) * 18;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return `<svg class="sparkline" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true"><polyline fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" points="${pts}"/></svg>`;
}

const NAV_ICON_PATHS: Record<NavPageId, string> = {
  home: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
  tasks: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  checks: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
  agents: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/>',
  graph: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.59 13.51l6.83 3.98M15.41 6.51l-6.82 3.98"/>',
  changes: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M12 18v-6M9 15h6"/>',
  design: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18M3 12h18"/>',
  health: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
  skills: '<polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/>',
  memory: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
  evolution: '<path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/>',
  autonomy: '<path d="M12 2v4m0 12v4M4.93 4.93l2.83 2.83m8.48 8.48 2.83 2.83M2 12h4m12 0h4"/>',
  lineage: '<path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  telemetry: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
};

export function navIconSvg(id: NavPageId): string {
  return `<svg class="nav-icon" viewBox="0 0 24 24" aria-hidden="true">${NAV_ICON_PATHS[id] ?? ""}</svg>`;
}
