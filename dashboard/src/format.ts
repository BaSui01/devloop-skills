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
