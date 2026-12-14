import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import {
  atomicWriteJson,
  readJsonSafe,
  resolveDevloopHome,
} from "./utils.js";
import type { BudgetCaps, PolicyRules } from "./types.js";

export const CONFIG_SCHEMA_VERSION = 1;

export const BudgetConfigSchema = z.object({
  perTaskMaxCalls: z.number().int().positive().max(500).default(12),
  perTaskMaxSeconds: z.number().int().positive().max(604800).default(3600),
  perTaskMaxTokens: z.number().int().positive().max(10_000_000).nullable().default(200_000),
  perTaskMaxUsd: z.number().nonnegative().max(10_000).nullable().default(null),
  perAgentMaxCalls: z.number().int().positive().max(200).nullable().default(8),
  perHostMaxCalls: z.number().int().positive().max(1000).nullable().default(50),
  perModelMaxCalls: z.number().int().positive().max(1000).nullable().default(50),
  perExperimentMaxMinutes: z.number().positive().max(1440).default(30),
  hourlyMaxUsd: z.number().nonnegative().max(10_000).nullable().default(null),
  hourlyMaxCalls: z.number().int().positive().max(10_000).nullable().default(20),
  dailyMaxCalls: z.number().int().nonnegative().max(100_000).default(24),
  dailyMaxUsd: z.number().nonnegative().max(100_000).nullable().default(null),
  weeklyMaxUsd: z.number().nonnegative().max(500_000).nullable().default(null),
  monthlyMaxUsd: z.number().nonnegative().max(1_000_000).nullable().default(null),
  globalMaxUsd: z.number().nonnegative().max(5_000_000).nullable().default(null),
  projectMaxUsd: z.number().nonnegative().max(500_000).nullable().default(null),
  maxConcurrentTasks: z.number().int().min(1).max(32).default(2),
  maxConcurrentModelCalls: z.number().int().min(1).max(32).default(2),
  maxConcurrentExperiments: z.number().int().min(1).max(16).default(2),
  maxCpuPercent: z.number().min(5).max(100).nullable().default(85),
  maxMemoryMb: z.number().int().min(64).max(131072).nullable().default(2048),
  maxDiskMb: z.number().int().min(64).max(1048576).nullable().default(4096),
  pauseWhenExhausted: z.boolean().default(true),
  // Explicit safety requirement: never assume real paid model calls are authorized by default.
  allowPaidModelCalls: z.boolean().default(false),
});

export const DevLoopConfigSchema = z.object({
  schemaVersion: z.number().int().positive().default(CONFIG_SCHEMA_VERSION),
  autonomy: z.object({
    enabled: z.boolean().default(true),
    continuous: z.boolean().default(false),
    idleIntervalSeconds: z.number().int().min(5).max(86400).default(60),
    maximumConcurrentTasks: z.number().int().min(1).max(32).default(2),
    sleepWhenIdle: z.boolean().default(true),
  }).default({
    enabled: true,
    continuous: false,
    idleIntervalSeconds: 60,
    maximumConcurrentTasks: 2,
    sleepWhenIdle: true,
  }),
  learning: z.object({
    enabled: z.boolean().default(true),
    automaticFeedback: z.boolean().default(true),
    automaticMining: z.boolean().default(true),
    automaticValidation: z.boolean().default(true),
    memoryMaintenance: z.boolean().default(true),
    crossProjectSharing: z.boolean().default(false),
    contextMaxTokens: z.number().int().min(256).max(100000).default(4000),
  }).default({
    enabled: true,
    automaticFeedback: true,
    automaticMining: true,
    automaticValidation: true,
    memoryMaintenance: true,
    crossProjectSharing: false,
    contextMaxTokens: 4000,
  }),
  evolution: z.object({
    enabled: z.boolean().default(true),
    skills: z.boolean().default(true),
    strategies: z.boolean().default(true),
    knowledge: z.boolean().default(true),
    frameworkSource: z.boolean().default(false),
    metaEvolution: z.boolean().default(true),
  }).default({
    enabled: true,
    skills: true,
    strategies: true,
    knowledge: true,
    frameworkSource: false,
    metaEvolution: true,
  }),
  experiments: z.object({
    enabled: z.boolean().default(true),
    isolation: z.boolean().default(true),
    maximumConcurrent: z.number().int().min(1).max(16).default(2),
    requireIndependentEvaluation: z.boolean().default(true),
    requireHoldout: z.boolean().default(true),
    minSamples: z.number().int().min(1).max(200).default(2),
    minPracticalGain: z.number().min(0).max(50).default(1),
  }).default({
    enabled: true,
    isolation: true,
    maximumConcurrent: 2,
    requireIndependentEvaluation: true,
    requireHoldout: true,
    minSamples: 2,
    minPracticalGain: 1,
  }),
  promotion: z.object({
    automatic: z.boolean().default(true),
    requireImprovement: z.boolean().default(true),
    canary: z.boolean().default(true),
    canaryMinSamples: z.number().int().min(1).max(500).default(3),
    canaryWindowHours: z.number().positive().max(720).default(24),
    rollbackOnRegression: z.boolean().default(true),
    syncInstalledCopies: z.boolean().default(true),
  }).default({
    automatic: true,
    requireImprovement: true,
    canary: true,
    canaryMinSamples: 3,
    canaryWindowHours: 24,
    rollbackOnRegression: true,
    syncInstalledCopies: true,
  }),
  selfDevelopment: z.object({
    enabled: z.boolean().default(false),
    isolatedWorkspace: z.boolean().default(true),
    independentSupervisor: z.boolean().default(true),
    maximumGenerationsPerCycle: z.number().int().min(1).max(10).default(3),
  }).default({
    enabled: false,
    isolatedWorkspace: true,
    independentSupervisor: true,
    maximumGenerationsPerCycle: 3,
  }),
  budget: BudgetConfigSchema.default({
    perTaskMaxCalls: 12,
    perTaskMaxSeconds: 3600,
    perTaskMaxTokens: 200_000,
    perTaskMaxUsd: null,
    perAgentMaxCalls: 8,
    perHostMaxCalls: 50,
    perModelMaxCalls: 50,
    perExperimentMaxMinutes: 30,
    hourlyMaxUsd: null,
    hourlyMaxCalls: 20,
    dailyMaxCalls: 24,
    dailyMaxUsd: null,
    weeklyMaxUsd: null,
    monthlyMaxUsd: null,
    globalMaxUsd: null,
    projectMaxUsd: null,
    maxConcurrentTasks: 2,
    maxConcurrentModelCalls: 2,
    maxConcurrentExperiments: 2,
    maxCpuPercent: 85,
    maxMemoryMb: 2048,
    maxDiskMb: 4096,
    pauseWhenExhausted: true,
    allowPaidModelCalls: false,
  }),
  hosts: z.object({
    defaultHost: z.string().default("codex"),
    enabledHosts: z.array(z.string()).default(["codex", "antigravity", "snow-cli", "snow-app", "devloop-cli", "mcp", "stdio"]),
    fallbackOrder: z.array(z.string()).default(["codex", "snow-cli", "antigravity"]),
    models: z.record(z.string(), z.array(z.string())).default({}),
  }).default({
    defaultHost: "codex",
    enabledHosts: ["codex", "antigravity", "snow-cli", "snow-app", "devloop-cli", "mcp", "stdio"],
    fallbackOrder: ["codex", "snow-cli", "antigravity"],
    models: {},
  }),
  storage: z.object({
    retentionDays: z.number().int().min(1).max(3650).default(90),
    maxEventsPerProject: z.number().int().min(1000).max(5_000_000).default(200_000),
    archiveAfterDays: z.number().int().min(1).max(3650).default(30),
    vacuumThresholdMb: z.number().int().min(10).max(10_240).default(256),
  }).default({
    retentionDays: 90,
    maxEventsPerProject: 200_000,
    archiveAfterDays: 30,
    vacuumThresholdMb: 256,
  }),
  notifications: z.object({
    meaningfulChangesOnly: z.boolean().default(true),
    experimentFailures: z.boolean().default(true),
    automaticRollback: z.boolean().default(true),
  }).default({
    meaningfulChangesOnly: true,
    experimentFailures: true,
    automaticRollback: true,
  }),
  policy: z.object({
    allowedProjects: z.array(z.string()).default([]),
    allowedDirectories: z.array(z.string()).default(["."]),
    allowedFileExtensions: z.array(z.string()).default([".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".md", ".css", ".html", ".yml", ".yaml", ".toml", ".go", ".py"]),
    protectedFiles: z.array(z.string()).default([".env", ".git", ".agents/rules/execution-policy.json", ".agents/rules/devloop-policy.json"]),
    allowedCommands: z.array(z.string()).default(["node", "npm", "npx", "tsc", "git", "go", "python3", "python"]),
    allowedHosts: z.array(z.string()).default(["codex", "antigravity", "snow-cli", "snow-app", "devloop-cli", "mcp", "stdio"]),
    allowedModels: z.array(z.string()).default([]),
    allowedNetworkHosts: z.array(z.string()).default(["127.0.0.1", "localhost"]),
    allowedDeploymentTargets: z.array(z.string()).default(["local", "project", "global-skills"]),
    allowCrossProjectShare: z.boolean().default(false),
    allowFrameworkSelfModify: z.boolean().default(false),
    allowSystemServiceInstall: z.boolean().default(false),
  }).default({
    allowedProjects: [],
    allowedDirectories: ["."],
    allowedFileExtensions: [".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".md", ".css", ".html", ".yml", ".yaml", ".toml", ".go", ".py"],
    protectedFiles: [".env", ".git", ".agents/rules/execution-policy.json", ".agents/rules/devloop-policy.json"],
    allowedCommands: ["node", "npm", "npx", "tsc", "git", "go", "python3", "python"],
    allowedHosts: ["codex", "antigravity", "snow-cli", "snow-app", "devloop-cli", "mcp", "stdio"],
    allowedModels: [],
    allowedNetworkHosts: ["127.0.0.1", "localhost"],
    allowedDeploymentTargets: ["local", "project", "global-skills"],
    allowCrossProjectShare: false,
    allowFrameworkSelfModify: false,
    allowSystemServiceInstall: false,
  }),
  verification: z.object({
    gates: z.array(z.object({
      name: z.string().min(1).max(64),
      tier: z.enum(["fast", "test", "build", "e2e"]).default("test"),
      command: z.array(z.string().min(1)).min(1),
      timeoutSeconds: z.number().int().min(1).max(3600).default(300),
      required: z.boolean().default(true),
    })).default([]),
    failFast: z.boolean().default(true),
  }).default({ gates: [], failFast: true }),
});

export type DevLoopConfig = z.infer<typeof DevLoopConfigSchema>;

export interface ConfigSourceTrace {
  key: string;
  value: unknown;
  source: "default" | "global" | "project" | "host" | "env" | "cli";
  path?: string;
}

export interface LoadedConfig {
  config: DevLoopConfig;
  sources: ConfigSourceTrace[];
  warnings: string[];
  globalPath: string;
  projectPath: string;
  hostPath: string;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function deepMerge(target: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...target };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (isPlainObject(v) && isPlainObject(out[k])) {
      out[k] = deepMerge(out[k] as Record<string, unknown>, v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

// Migrate legacy 0.4/0.6 execution-policy.json or old config shapes into v1.0 schema.
export function migrateConfigObject(raw: Record<string, unknown>): {
  migrated: Record<string, unknown>;
  changed: boolean;
} {
  const copy: Record<string, unknown> = { ...raw };
  let changed = false;
  if (!copy.schemaVersion) {
    copy.schemaVersion = CONFIG_SCHEMA_VERSION;
    changed = true;
  }
  // Support legacy top-level execution-policy fields (maxCalls, maxSeconds, maxUsd, perRole, protectedFiles)
  const budgetPatch: Record<string, unknown> = isPlainObject(copy.budget) ? { ...copy.budget } : {};
  const policyPatch: Record<string, unknown> = isPlainObject(copy.policy) ? { ...copy.policy } : {};
  if (typeof copy.maxCalls === "number") {
    budgetPatch.perTaskMaxCalls = copy.maxCalls;
    delete copy.maxCalls;
    changed = true;
  }
  if (typeof copy.maxSeconds === "number") {
    budgetPatch.perTaskMaxSeconds = copy.maxSeconds;
    delete copy.maxSeconds;
    changed = true;
  }
  if (typeof copy.maxUsd === "number") {
    budgetPatch.perTaskMaxUsd = copy.maxUsd;
    delete copy.maxUsd;
    changed = true;
  }
  if (typeof budgetPatch.maximumDailyCalls === "number") {
    budgetPatch.dailyMaxCalls = budgetPatch.maximumDailyCalls;
    delete budgetPatch.maximumDailyCalls;
    changed = true;
  }
  if (typeof budgetPatch.maximumDailyCostUsd === "number") {
    budgetPatch.dailyMaxUsd = budgetPatch.maximumDailyCostUsd;
    delete budgetPatch.maximumDailyCostUsd;
    changed = true;
  }
  if (typeof budgetPatch.maximumExperimentMinutes === "number") {
    budgetPatch.perExperimentMaxMinutes = budgetPatch.maximumExperimentMinutes;
    delete budgetPatch.maximumExperimentMinutes;
    changed = true;
  }
  if (Array.isArray(copy.protectedFiles)) {
    policyPatch.protectedFiles = copy.protectedFiles;
    delete copy.protectedFiles;
    changed = true;
  }
  if (Object.keys(budgetPatch).length) copy.budget = budgetPatch;
  if (Object.keys(policyPatch).length) copy.policy = policyPatch;
  return { migrated: copy, changed };
}

function readLegacyOrModernFile(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {};
  const raw = readJsonSafe<unknown>(filePath, null);
  if (!isPlainObject(raw)) {
    throw new Error(`Invalid configuration JSON in ${filePath}`);
  }
  return migrateConfigObject(raw).migrated;
}

function recordLeaves(
  obj: Record<string, unknown>,
  source: ConfigSourceTrace["source"],
  path: string | undefined,
  traces: Map<string, ConfigSourceTrace>,
  prefix = ""
): void {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (isPlainObject(v)) {
      recordLeaves(v, source, path, traces, key);
    } else if (v !== undefined) {
      traces.set(key, { key, value: v, source, path });
    }
  }
}

export function loadConfig(
  projectDir: string,
  options: { devloopHome?: string; host?: string; cliOverrides?: Record<string, unknown> } = {}
): LoadedConfig {
  const root = resolve(projectDir);
  const home = resolveDevloopHome(options.devloopHome);
  const globalPath = join(home, "config", "config.json");
  const projectConfigPath = join(root, ".agents", "rules", "devloop.config.json");
  const legacyPolicyPath = join(root, ".agents", "rules", "execution-policy.json");
  const hostRaw = options.host ?? process.env.DEVLOOP_HOST ?? "codex";
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(hostRaw)) {
    throw new Error(`Invalid DEVLOOP_HOST identifier: ${hostRaw}`);
  }
  const hostName = hostRaw;
  const hostPath = join(home, "config", "hosts", `${hostName}.json`);

  const defaults = DevLoopConfigSchema.parse({}) as unknown as Record<string, unknown>;
  const traces = new Map<string, ConfigSourceTrace>();
  recordLeaves(defaults, "default", undefined, traces);

  const warnings: string[] = [];
  let merged = { ...defaults };

  const globalData = readLegacyOrModernFile(globalPath);
  const authorizedBase = DevLoopConfigSchema.parse(deepMerge(defaults, globalData));

  const projectLayers: Array<{ source: ConfigSourceTrace["source"]; path?: string; data: Record<string, unknown> }> = [
    { source: "project", path: legacyPolicyPath, data: readLegacyOrModernFile(legacyPolicyPath) },
    { source: "project", path: projectConfigPath, data: readLegacyOrModernFile(projectConfigPath) },
    { source: "host", path: hostPath, data: readLegacyOrModernFile(hostPath) },
  ];

  // Environment variable overrides
  const envPatch: Record<string, unknown> = {};
  if (process.env.DEVLOOP_DAILY_CALLS !== undefined) {
    const n = Number(process.env.DEVLOOP_DAILY_CALLS);
    if (Number.isInteger(n) && n >= 0) {
      envPatch.budget = { ...(envPatch.budget as Record<string, unknown> | undefined), dailyMaxCalls: n };
    } else {
      warnings.push(`Ignored invalid DEVLOOP_DAILY_CALLS=${process.env.DEVLOOP_DAILY_CALLS}`);
    }
  }
  if (process.env.DEVLOOP_DAILY_USD !== undefined) {
    const n = Number(process.env.DEVLOOP_DAILY_USD);
    if (Number.isFinite(n) && n >= 0) {
      envPatch.budget = { ...(envPatch.budget as Record<string, unknown> | undefined), dailyMaxUsd: n };
    } else {
      warnings.push(`Ignored invalid DEVLOOP_DAILY_USD=${process.env.DEVLOOP_DAILY_USD}`);
    }
  }
  if (process.env.DEVLOOP_IDLE_INTERVAL !== undefined) {
    const n = Number(process.env.DEVLOOP_IDLE_INTERVAL);
    if (Number.isInteger(n) && n >= 5) {
      envPatch.autonomy = { idleIntervalSeconds: n };
    }
  }
  if (process.env.DEVLOOP_ALLOW_PAID_CALLS === "1" || process.env.DEVLOOP_ALLOW_PAID_CALLS === "true") {
    envPatch.budget = { ...(envPatch.budget as Record<string, unknown> | undefined), allowPaidModelCalls: true };
  }

  if (Object.keys(globalData).length) {
    merged = deepMerge(merged, globalData);
    recordLeaves(globalData, "global", globalPath, traces);
  }
  for (const layer of projectLayers) {
    if (!Object.keys(layer.data).length) continue;
    merged = deepMerge(merged, layer.data);
    recordLeaves(layer.data, layer.source, layer.path, traces);
  }

  // Enforce non-overridable safety & acceptance ceilings from global/system config:
  // Project repositories can TIGHTEN permissions/budgets, never LOOSEN them.
  const preEnv = DevLoopConfigSchema.parse(merged);
  const envAndCliLayers: Array<{ source: ConfigSourceTrace["source"]; path?: string; data: Record<string, unknown> }> = [];
  if (Object.keys(envPatch).length) envAndCliLayers.push({ source: "env", path: "process.env", data: envPatch });
  if (options.cliOverrides && Object.keys(options.cliOverrides).length) {
    envAndCliLayers.push({ source: "cli", path: "argv", data: migrateConfigObject(options.cliOverrides).migrated });
  }
  const authAfterEnv = DevLoopConfigSchema.parse(
    envAndCliLayers.reduce<Record<string, unknown>>(
      (acc, l) => deepMerge(acc, l.data),
      JSON.parse(JSON.stringify(authorizedBase)) as Record<string, unknown>
    )
  );

  const clampBoolean = (val: boolean, ceiling: boolean, name: string): boolean => {
    if (val && !ceiling) {
      warnings.push(`Project config attempted to widen "${name}"; clamped to authorized ceiling (false)`);
      return false;
    }
    return val;
  };
  const enforceTrue = (val: boolean, floor: boolean, name: string): boolean => {
    if (!val && floor) {
      warnings.push(`Project config attempted to weaken "${name}"; preserved required gate (true)`);
      return true;
    }
    return val;
  };

  preEnv.policy.allowFrameworkSelfModify = clampBoolean(preEnv.policy.allowFrameworkSelfModify, authAfterEnv.policy.allowFrameworkSelfModify, "policy.allowFrameworkSelfModify");
  preEnv.policy.allowCrossProjectShare = clampBoolean(preEnv.policy.allowCrossProjectShare, authAfterEnv.policy.allowCrossProjectShare, "policy.allowCrossProjectShare");
  preEnv.policy.allowSystemServiceInstall = clampBoolean(preEnv.policy.allowSystemServiceInstall, authAfterEnv.policy.allowSystemServiceInstall, "policy.allowSystemServiceInstall");
  preEnv.budget.allowPaidModelCalls = clampBoolean(preEnv.budget.allowPaidModelCalls, authAfterEnv.budget.allowPaidModelCalls, "budget.allowPaidModelCalls");
  preEnv.experiments.requireIndependentEvaluation = enforceTrue(preEnv.experiments.requireIndependentEvaluation, true, "experiments.requireIndependentEvaluation");
  preEnv.experiments.requireHoldout = enforceTrue(preEnv.experiments.requireHoldout, true, "experiments.requireHoldout");
  preEnv.promotion.requireImprovement = enforceTrue(preEnv.promotion.requireImprovement, true, "promotion.requireImprovement");
  preEnv.promotion.rollbackOnRegression = enforceTrue(preEnv.promotion.rollbackOnRegression, true, "promotion.rollbackOnRegression");
  preEnv.policy.protectedFiles = [...new Set([...authAfterEnv.policy.protectedFiles, ...preEnv.policy.protectedFiles])];
  if (!preEnv.policy.allowedCommands.length) preEnv.policy.allowedCommands = [...authAfterEnv.policy.allowedCommands];
  else preEnv.policy.allowedCommands = preEnv.policy.allowedCommands.filter((c) => authAfterEnv.policy.allowedCommands.includes(c));
  if (!preEnv.policy.allowedNetworkHosts.length) preEnv.policy.allowedNetworkHosts = [...authAfterEnv.policy.allowedNetworkHosts];
  else preEnv.policy.allowedNetworkHosts = preEnv.policy.allowedNetworkHosts.filter((h) => authAfterEnv.policy.allowedNetworkHosts.includes(h));

  // Clamp numeric budget ceilings to authorized bounds
  if (authAfterEnv.budget.dailyMaxCalls !== null) {
    preEnv.budget.dailyMaxCalls = Math.min(preEnv.budget.dailyMaxCalls, authAfterEnv.budget.dailyMaxCalls);
  }
  if (authAfterEnv.budget.dailyMaxUsd !== null) {
    preEnv.budget.dailyMaxUsd = preEnv.budget.dailyMaxUsd === null ? authAfterEnv.budget.dailyMaxUsd : Math.min(preEnv.budget.dailyMaxUsd, authAfterEnv.budget.dailyMaxUsd);
  }
  if (authAfterEnv.budget.perTaskMaxCalls !== null) {
    preEnv.budget.perTaskMaxCalls = Math.min(preEnv.budget.perTaskMaxCalls, authAfterEnv.budget.perTaskMaxCalls);
  }

  let finalMerged = preEnv as unknown as Record<string, unknown>;
  for (const layer of envAndCliLayers) {
    finalMerged = deepMerge(finalMerged, layer.data);
    recordLeaves(layer.data, layer.source, layer.path, traces);
  }
  merged = finalMerged;

  const parsed = DevLoopConfigSchema.safeParse(merged);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Configuration validation failed: ${issues}`);
  }

  return {
    config: parsed.data,
    sources: [...traces.values()].sort((a, b) => a.key.localeCompare(b.key)),
    warnings,
    globalPath,
    projectPath: projectConfigPath,
    hostPath,
  };
}

export function saveProjectConfig(projectDir: string, patch: Partial<DevLoopConfig>): DevLoopConfig {
  const path = join(resolve(projectDir), ".agents", "rules", "devloop.config.json");
  const current = existsSync(path)
    ? JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
    : {};
  const next = deepMerge(migrateConfigObject(current).migrated, patch as Record<string, unknown>);
  const validated = DevLoopConfigSchema.parse(next);
  atomicWriteJson(path, validated, 0o644);
  return validated;
}

export function saveGlobalConfig(patch: Partial<DevLoopConfig>, devloopHome?: string): DevLoopConfig {
  const path = join(resolveDevloopHome(devloopHome), "config", "config.json");
  const current = existsSync(path)
    ? JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>
    : {};
  const next = deepMerge(migrateConfigObject(current).migrated, patch as Record<string, unknown>);
  const validated = DevLoopConfigSchema.parse(next);
  atomicWriteJson(path, validated, 0o600);
  return validated;
}

export function extractBudgetCaps(config: DevLoopConfig): BudgetCaps {
  const b = config.budget;
  return {
    perTaskMaxCalls: b.perTaskMaxCalls,
    perTaskMaxSeconds: b.perTaskMaxSeconds,
    perTaskMaxTokens: b.perTaskMaxTokens,
    perTaskMaxUsd: b.perTaskMaxUsd,
    perAgentMaxCalls: b.perAgentMaxCalls,
    perHostMaxCalls: b.perHostMaxCalls,
    perModelMaxCalls: b.perModelMaxCalls,
    perExperimentMaxMinutes: b.perExperimentMaxMinutes,
    hourlyMaxUsd: b.hourlyMaxUsd,
    hourlyMaxCalls: b.hourlyMaxCalls,
    dailyMaxCalls: b.dailyMaxCalls,
    dailyMaxUsd: b.dailyMaxUsd,
    weeklyMaxUsd: b.weeklyMaxUsd,
    monthlyMaxUsd: b.monthlyMaxUsd,
    globalMaxUsd: b.globalMaxUsd,
    projectMaxUsd: b.projectMaxUsd,
    maxConcurrentTasks: b.maxConcurrentTasks,
    maxConcurrentModelCalls: b.maxConcurrentModelCalls,
    maxConcurrentExperiments: b.maxConcurrentExperiments,
    maxCpuPercent: b.maxCpuPercent,
    maxMemoryMb: b.maxMemoryMb,
    maxDiskMb: b.maxDiskMb,
  };
}

export function extractPolicyRules(config: DevLoopConfig, projectDir: string): PolicyRules {
  const p = config.policy;
  const resolved = resolve(projectDir);
  const allowedProjects = p.allowedProjects.length ? p.allowedProjects : [resolved];
  return {
    version: 1,
    allowedProjects,
    allowedDirectories: p.allowedDirectories,
    allowedFileExtensions: p.allowedFileExtensions,
    protectedFiles: p.protectedFiles,
    allowedCommands: p.allowedCommands,
    blockedCommandPatterns: [
      "rm\\s+-rf\\s+/",
      "git\\s+reset\\s+--hard",
      "git\\s+push\\s+.*--force",
      "curl\\s+.*\\|\\s*sh",
    ],
    allowedHosts: p.allowedHosts,
    allowedModels: p.allowedModels,
    allowedNetworkHosts: p.allowedNetworkHosts,
    allowedDeploymentTargets: p.allowedDeploymentTargets,
    allowedImprovementTypes: [
      "skill",
      "memory",
      "rule",
      "knowledge",
      "context_strategy",
      "routing_strategy",
      "prompt_template",
      "evaluation_policy",
      "config",
      ...(p.allowFrameworkSelfModify ? (["framework_source", "evolution_engine"] as const) : []),
    ],
    allowedRollbackTargets: ["skill", "memory", "config", "framework_source", "evolution_engine"],
    allowPaidModelCalls: config.budget.allowPaidModelCalls,
    allowCrossProjectShare: p.allowCrossProjectShare,
    allowFrameworkSelfModify: p.allowFrameworkSelfModify,
    allowSystemServiceInstall: p.allowSystemServiceInstall,
    maxCostBudgetCaps: extractBudgetCaps(config),
    immutableInvariants: {
      preserveRecoveryKernel: true,
      preserveAuditEvidence: true,
      preserveIndependentAcceptance: true,
      preserveUserEdits: true,
    },
  };
}
