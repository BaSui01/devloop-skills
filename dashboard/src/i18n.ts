import type {
  EvolutionDimension,
  EvolutionMetricKey,
  NavPageId,
} from "./types.js";

export type Locale = "zh-CN" | "en";

const LANG_STORAGE_KEY = "devloop-lang";

export interface EvolutionFieldMeta {
  key: EvolutionMetricKey;
  label: Record<Locale, string>;
  unit?: Record<Locale, string> | "USD";
  better: "higher" | "lower";
}

export const EVOLUTION_FIELDS: EvolutionFieldMeta[] = [
  { key: "successRate", label: { "zh-CN": "任务成功率", en: "Success Rate" }, better: "higher" },
  { key: "firstPassRate", label: { "zh-CN": "首次通过率", en: "First-Pass Rate" }, better: "higher" },
  { key: "coverage", label: { "zh-CN": "需求覆盖率", en: "Requirement Coverage" }, better: "higher" },
  { key: "recoveryRate", label: { "zh-CN": "失败恢复率", en: "Recovery Rate" }, better: "higher" },
  { key: "correctionRate", label: { "zh-CN": "用户纠正率", en: "Correction Rate" }, better: "lower" },
  { key: "repeatFailureRate", label: { "zh-CN": "重复失败率", en: "Repeat Failure Rate" }, better: "lower" },
  { key: "regressionRate", label: { "zh-CN": "回归率", en: "Regression Rate" }, better: "lower" },
  { key: "falseCompletionRate", label: { "zh-CN": "误报完成率", en: "False Completion Rate" }, better: "lower" },
  { key: "contextPrecision", label: { "zh-CN": "上下文准确率", en: "Context Precision" }, better: "higher" },
  { key: "contextRecall", label: { "zh-CN": "上下文召回率", en: "Context Recall" }, better: "higher" },
  { key: "memoryEffectiveness", label: { "zh-CN": "记忆有效率", en: "Memory Effectiveness" }, better: "higher" },
  { key: "unnecessaryQuestions", label: { "zh-CN": "不必要提问", en: "Unnecessary Questions" }, unit: { "zh-CN": " 次/任务", en: " /task" }, better: "lower" },
  { key: "callsPerSuccess", label: { "zh-CN": "每次成功调用", en: "Calls / Success" }, unit: { "zh-CN": " 次", en: " calls" }, better: "lower" },
  { key: "estimatedUsdPerSuccess", label: { "zh-CN": "每次成功估算费用", en: "Est. Cost / Success" }, unit: "USD", better: "lower" },
  { key: "tokensPerSuccess", label: { "zh-CN": "每次成功消耗", en: "Tokens / Success" }, unit: { "zh-CN": " Token", en: " tok" }, better: "lower" },
  { key: "secondsPerSuccess", label: { "zh-CN": "每次成功耗时", en: "Duration / Success" }, unit: { "zh-CN": " 秒", en: " s" }, better: "lower" },
];

export const NAV_TITLES: Record<Locale, Record<NavPageId, string>> = {
  "zh-CN": {
    home: "项目总览",
    graph: "依赖图谱",
    tasks: "任务与预算",
    agents: "角色协作",
    changes: "文件变更",
    checks: "验收记录",
    skills: "技能与评测",
    memory: "项目记忆",
    design: "设计系统",
    health: "工程质量",
    evolution: "版本对比",
    autonomy: "自主进化",
    lineage: "递归代际",
    telemetry: "宿主与审计",
  },
  en: {
    home: "Overview",
    graph: "Graph",
    tasks: "Tasks & Budget",
    agents: "Agents",
    changes: "Changes",
    checks: "Checks",
    skills: "Skills & Evals",
    memory: "Memory",
    design: "Design System",
    health: "Health",
    evolution: "Evolution",
    autonomy: "Autonomy",
    lineage: "Meta-Lineage",
    telemetry: "Telemetry & Audit",
  },
};

export interface NavGroupMeta {
  id: "loop" | "map" | "skills" | "ops";
  label: Record<Locale, string>;
  items: NavPageId[];
}

export const NAV_GROUPS: NavGroupMeta[] = [
  { id: "loop", label: { "zh-CN": "总览与闭环", en: "Loop & Execution" }, items: ["home", "tasks", "checks", "agents"] },
  { id: "map", label: { "zh-CN": "工程地图", en: "Codebase Map" }, items: ["graph", "changes", "design", "health"] },
  { id: "skills", label: { "zh-CN": "技能与知识", en: "Skills & Knowledge" }, items: ["skills", "memory", "evolution"] },
  { id: "ops", label: { "zh-CN": "进化与运维", en: "Autonomy & Ops" }, items: ["autonomy", "lineage", "telemetry"] },
];

export const PHASE_TITLES: Record<Locale, Record<string, string>> = {
  "zh-CN": {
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
    stable: "已稳定",
    active: "活跃",
    canary: "灰度观察",
    expanding: "扩量中",
    rolled_back: "已回滚",
    "rolled-back": "已回滚",
    rejected: "已拒绝",
    selected: "已选中",
    pending: "待处理",
    running: "运行中",
    paused: "已暂停",
    stopped: "已停止",
    healthy: "健康",
    unavailable: "不可用",
    unconfigured: "未配置",
  },
  en: {
    "awaiting-approval": "Awaiting Approval",
    working: "Working",
    completed: "Completed",
    verified: "Verified",
    diagnose: "Diagnose",
    cancelled: "Cancelled",
    PASSED: "Passed",
    FAILED: "Failed",
    STALE: "Stale",
    NOT_VERIFIED: "Not Verified",
    BLOCKED: "Blocked",
    stable: "Stable",
    active: "Active",
    canary: "Canary",
    expanding: "Expanding",
    rolled_back: "Rolled Back",
    "rolled-back": "Rolled Back",
    rejected: "Rejected",
    selected: "Selected",
    pending: "Pending",
    running: "Running",
    paused: "Paused",
    stopped: "Stopped",
    healthy: "Healthy",
    unavailable: "Unavailable",
    unconfigured: "Unconfigured",
  },
};

export const DIMENSION_TITLES: Record<Locale, Record<EvolutionDimension, string>> = {
  "zh-CN": {
    versions: "版本",
    hosts: "宿主",
    models: "模型",
    skills: "技能",
    strategies: "协作方式",
  },
  en: {
    versions: "Versions",
    hosts: "Hosts",
    models: "Models",
    skills: "Skills",
    strategies: "Strategies",
  },
};

let currentLocale: Locale = (() => {
  try {
    const saved = localStorage.getItem(LANG_STORAGE_KEY);
    if (saved === "en" || saved === "zh-CN") return saved;
  } catch {
    // Ignore storage access errors.
  }
  return "zh-CN";
})();

export function getLocale(): Locale {
  return currentLocale;
}

export function setLocale(locale: Locale): void {
  currentLocale = locale;
  document.documentElement.lang = locale;
  try {
    localStorage.setItem(LANG_STORAGE_KEY, locale);
  } catch {
    // Ignore storage access errors.
  }
}

export function t(zh: string, en: string): string {
  return currentLocale === "en" ? en : zh;
}
