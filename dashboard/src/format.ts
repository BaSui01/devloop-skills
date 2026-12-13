import type { NavPageId } from "./types.js";

export const NAV_ITEMS: Record<NavPageId, string> = {
  home: "项目总览",
  graph: "依赖图谱",
  tasks: "任务与预算",
  agents: "角色协作",
  changes: "文件变更",
  checks: "验收记录",
  memory: "项目记忆",
  design: "设计系统",
  health: "工程质量",
  evolution: "版本对比",
};

const PHASE_LABELS: Record<string, string> = {
  "awaiting-approval": "待确认",
  working: "进行中",
  completed: "已完成",
  verified: "已验收",
  diagnose: "待诊断",
  cancelled: "已取消",
  PASSED: "通过",
  FAILED: "失败",
  STALE: "已过期",
  NOT_VERIFIED: "未验证",
  BLOCKED: "受阻",
};

export const percentFmt = new Intl.NumberFormat("zh-CN", {
  style: "percent",
  maximumFractionDigits: 1,
});

export const decimalFmt = new Intl.NumberFormat("zh-CN", {
  maximumFractionDigits: 2,
});

export const usdFmt = new Intl.NumberFormat("zh-CN", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 8,
});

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
  return n === null || n === undefined ? "—" : n.toLocaleString("zh-CN");
}

export function time(at: string | null | undefined): string {
  if (!at || Number.isNaN(Date.parse(at))) return "";
  return new Date(at).toLocaleString("zh-CN", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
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
  return labelTag(PHASE_LABELS[key] ?? key, color);
}

export function emptyState(title: string, command = ""): string {
  const cmdHtml = command ? `<code>${esc(command)}</code>` : "";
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
  const more = href ? linkTo(href, "查看全部") : "";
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

export type MetricEntry = [title: string, value: number | null | undefined, target: NavPageId];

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
