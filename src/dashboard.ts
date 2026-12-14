import { createServer } from "node:http";
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { projectPath, git, revision, readData } from "../scripts/project-files.mjs";
import { evolutionReport } from "../scripts/insights.mjs";
import { recall } from "../scripts/memory.mjs";
import { executeTask } from "../scripts/tasks.mjs";
import { AutonomyCoordinator } from "./autonomy/coordinator.js";
import { BudgetManager } from "./budgeting/manager.js";
import { loadConfig } from "./core/config.js";
import { PromotionManager } from "./deployment/manager.js";
import { listCodingFixtures } from "./evaluation/coding-eval.js";
import { resolveProjectGates, runTieredGates } from "./execution/tiered-gates.js";
import { HostAdapterRegistry } from "./host-adapters/registry.js";
import { MetaEvolutionEngine } from "./meta-evolution/engine.js";
import { PolicyEngine } from "./governance/policy-engine.js";
import { RecoveryKernel } from "./recovery/kernel.js";
import { selectSkillsForStack } from "./routing/skill-catalog.js";
import { PersistentTaskQueue } from "./runtime/queue.js";
import { DaemonServiceManager } from "./runtime/service-manager.js";
import { SelfDevelopmentController } from "./self-development/controller.js";
import { GraphQueries } from "./storage/graph-queries.js";
import { openReadOnlyCodeDbIfReady, openStorage, resolveProjectDbPath } from "./storage/store.js";
import type {
  ClosedLoopStage,
  CodingEvalCard,
  DashboardData,
  EvolutionGroup,
  EvolutionMetricKey,
  EvolutionReport,
  HandoffMemoItem,
  SkillCatalogCard,
  SkillsCatalogSummary,
  TaskCheckpoint,
} from "./dashboard-contract.js";

type Row = Record<string, unknown>;
const row = (item: unknown): Row => (item && typeof item === "object" && !Array.isArray(item) ? (item as Row) : {});
const list = (input: unknown): unknown[] => (Array.isArray(input) ? input : []);
const rows = (input: unknown, limit = 500) => list(input).slice(0, limit).map(row);
const number = (item: unknown) => (typeof item === "number" && Number.isFinite(item) ? item : null);

// Expose only display fields. Never return raw commands, check output or environment.
const clean = (value: unknown) =>
  typeof value === "string"
    ? value
        .slice(0, 600)
        .replace(/[\x00-\x1f]/g, " ")
        .replace(/(?:Bearer\s+|(?:token|password|secret|api[-_]?key|authorization)\s*[:=]\s*)[^\s,"]+/gi, "[已隐藏]")
        .replace(/\b(?:gh[pousr]_|npm_|sk-)[\w-]{12,}/g, "[已隐藏]")
    : "";
const strings = (input: unknown) => list(input).slice(0, 100).map(clean).filter(Boolean);
const sensitive = /(?:^|[._/-])(?:env|secrets?|credentials?|keys?|tokens?|passwords?|id_rsa|private)(?:$|[._/-])|\.(pem|pfx|key)$/i;
const shown = (name: string) => !!name && !sensitive.test(name) && !name.startsWith("/") && !/^(?:\.agents|\.snow|\.codex)\//.test(name);

function checkpoint(value: unknown): TaskCheckpoint | null {
  const task = row(value);
  if (!task.goal) return null;
  const usage = row(task.usage ?? task.execution);
  return {
    id: typeof task.id === "string" ? clean(task.id) : undefined,
    goal: clean(task.goal),
    phase: clean(task.phase),
    mode: clean(task.mode),
    scope: strings(task.scope),
    attempts: number(task.attempts),
    budget: number(task.budget),
    evidence: strings(task.evidence),
    criteria: strings(task.criteria),
    acceptance: rows(task.acceptance).map((a) => ({
      criterion: clean(a.criterion),
      status: clean(a.status),
      evidence: clean(a.observation ?? a.evidence),
    })),
    checks: rows(task.checks).map((c) => ({
      gate: clean(c.gate),
      at: clean(c.at),
      ok: c.ok === true,
      exitCode: number(c.exitCode),
    })),
    artifacts: rows(task.artifacts).map((a) => ({ name: clean(a.id), path: clean(a.path) })),
    usage: {
      calls: number(usage.calls),
      maxCalls: number(usage.maxCalls),
      startedAt: clean(usage.startedAt),
      deadline: clean(usage.deadline),
      estimatedCostUsd: number(usage.estimatedCostUsd ?? usage.estimatedUsd),
      maxCostUsd: number(usage.maxCostUsd ?? usage.maxUsd),
      lastBlock: clean(usage.lastBlock ?? usage.reason),
      repeatBlocks: number(usage.repeatBlocks),
      events: rows(usage.events).map((e) => ({
        role: clean(e.role),
        host: clean(e.host),
        at: clean(e.at),
        durationMs: number(e.durationMs),
        status: clean(e.status ?? e.result),
      })),
    },
  };
}

function graphView(root: string, source: Row, problems: string[]) {
  const indexed = Object.keys(row(source.files)).filter(shown);
  let files: string[] = indexed;
  const related = new Map<string, [number, number, number, string, number | null]>();
  let edges = 0;
  let symbols = 0;
  let available = false;
  const warnings: string[] = [];
  let graphFingerprint = "";

  const ro = openReadOnlyCodeDbIfReady(root);
  if (!ro) {
    problems.push("图谱不可用，请运行 devloop-skills graph");
  } else {
    try {
      const queries = new GraphQueries(ro.db);
      const fileRows = queries.getAllFiles();
      const stats = queries.getGraphSummaryStats();
      available = fileRows.length > 0;
      edges = stats.edgesCount;
      symbols = stats.nodesCount;
      graphFingerprint = stats.fingerprint ?? "";
      const graphFiles = fileRows.map((f) => clean(f.path)).filter(shown);
      if (graphFiles.length > 0) files = graphFiles;

      const ids = new Map(files.map((name, id) => [name, id]));
      for (const link of queries.getEdgesBetweenFiles()) {
        const a = ids.get(clean(link.sourceFile));
        const b = ids.get(clean(link.targetFile));
        if (a === undefined || b === undefined || a === b) continue;
        const key = `${a}-${b}`;
        const existing = related.get(key);
        if (existing) {
          existing[2] += link.count;
        } else if (related.size < 30000) {
          related.set(key, [a, b, link.count, clean(link.kind), link.sampleLine]);
        } else {
          problems.push("图中只显示前 30,000 组依赖");
          break;
        }
      }
      for (const f of fileRows) {
        for (const err of f.errors) {
          if (warnings.length < 30) warnings.push(`${f.path}: ${err.message}`);
        }
      }
    } catch {
      problems.push("图谱不可用，请运行 devloop-skills graph");
    } finally {
      ro.close();
    }
  }

  if (graphFingerprint && source.fingerprint && graphFingerprint !== source.fingerprint) {
    problems.push("图谱与项目索引版本不同，请执行 devloop-skills watch --once");
  }
  const tokens = new Set<string>();
  const components = new Set<string>();
  const stack = new Set<string>();
  for (const entry of Object.values(row(source.files))) {
    const facts = row(row(entry).facts);
    for (const [key, set] of [
      ["tokens", tokens],
      ["components", components],
      ["stack", stack],
    ] as const) {
      for (const record of list(facts[key])) {
        const name = clean(list(record)[0]);
        if (name && set.size < 500) set.add(name);
      }
    }
  }
  for (const s of list(row(source.summary).stack)) {
    const name = clean(s);
    if (name && stack.size < 500) stack.add(name);
  }
  return {
    files,
    links: [...related.values()],
    edges,
    symbols,
    available,
    tokens: [...tokens],
    components: [...components],
    stack: [...stack],
    warnings,
  };
}

function changes(root: string) {
  const current = git(root, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=normal", "--ignore-submodules");
  if (current === null) return null;
  const diff = git(root, "diff", "--no-ext-diff", "--no-textconv", "--numstat", "--no-renames", "-z", "HEAD", "--") ?? "";
  const counts = new Map<string, { plus: number; minus: number }>();
  for (const item of diff.split("\0")) {
    const parts = /^(\d+)\t(\d+)\t(.+)$/s.exec(item);
    if (parts) counts.set(parts[3], { plus: Number(parts[1]), minus: Number(parts[2]) });
  }
  return current
    .split("\0")
    .filter((line: string) => shown(line.slice(3)))
    .slice(0, 1000)
    .map((line: string) => ({ path: clean(line.slice(3)), status: line.slice(0, 2), ...counts.get(line.slice(3)) }));
}

function visualBaselines(root: string, problems: string[]) {
  const path = projectPath(root, ".agents/state/visual");
  if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return [];
  const results = [];
  const names = readdirSync(path, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^[a-zA-Z0-9][\w-]{0,63}$/.test(d.name))
    .slice(0, 50);
  for (const { name } of names) {
    try {
      const report = row(readData(root, ".agents/state/visual/" + name + "/baseline.json", {}));
      if (report.ok !== true) continue;
      const frames = rows(report.frames).map((frame) => {
        const { width, height } = row(frame.viewport);
        return { width: number(width), height: number(height), theme: clean(frame.theme) };
      });
      results.push({ name, frames, browser: clean(report.browser) });
    } catch {
      problems.push("无法读取视觉基线 " + name);
    }
  }
  return results;
}

function evolutionView(root: string, problems: string[]): EvolutionReport | null {
  const fields: EvolutionMetricKey[] = [
    "successRate",
    "firstPassRate",
    "coverage",
    "recoveryRate",
    "correctionRate",
    "repeatFailureRate",
    "tokensPerSuccess",
    "secondsPerSuccess",
    "regressionRate",
    "falseCompletionRate",
    "unnecessaryQuestions",
    "contextPrecision",
    "contextRecall",
    "memoryEffectiveness",
    "estimatedUsdPerSuccess",
    "callsPerSuccess",
  ];
  function summary(item: Row): EvolutionGroup {
    const metrics = row(item.metrics);
    return {
      tasks: number(item.tasks),
      metrics: Object.fromEntries(fields.map((key) => [key, number(metrics[key])])) as Record<EvolutionMetricKey, number | null>,
    };
  }
  try {
    const report = row(evolutionReport(root));
    const group = (key: string): EvolutionGroup[] =>
      rows(report[key]).map((v) => ({
        ...summary(v),
        name: clean(key === "versions" ? v.version : v.name),
      }));
    return {
      ...summary(report),
      versions: group("versions"),
      hosts: group("hosts"),
      models: group("models"),
      skills: group("skills"),
      strategies: group("strategies"),
    };
  } catch {
    problems.push("无法读取任务统计");
    return null;
  }
}

const PACKAGE_ROOT = realpathSync(fileURLToPath(new URL("..", import.meta.url)));

function buildSkillsCatalog(
  stack: string[],
  usageRows: Array<{ skill_id: unknown; recommended: unknown; actually_used: unknown; outcome: unknown }>
): SkillsCatalogSummary {
  const skillsDir = join(PACKAGE_ROOT, "skills");
  let ids: string[] = [];
  try {
    ids = readdirSync(skillsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(skillsDir, d.name, "SKILL.md")))
      .map((d) => d.name)
      .sort();
  } catch {
    ids = [];
  }

  const statsMap = new Map<string, { recommended: number; used: number; success: number }>();
  for (const r of usageRows) {
    const sid = clean(r.skill_id);
    if (!sid) continue;
    const entry = statsMap.get(sid) ?? { recommended: 0, used: 0, success: 0 };
    if (Number(r.recommended) === 1) entry.recommended += 1;
    if (Number(r.actually_used) === 1) {
      entry.used += 1;
      if (String(r.outcome) === "success") entry.success += 1;
    }
    statsMap.set(sid, entry);
  }

  const tiered = selectSkillsForStack(stack, ids);
  const toCard = (id: string, tier: "core" | "stack" | "governance", matched: boolean): SkillCatalogCard => {
    const st = statsMap.get(id) ?? { recommended: 0, used: 0, success: 0 };
    const scriptsDir = join(skillsDir, id, "scripts");
    let probeScript: string | null = null;
    if (existsSync(scriptsDir)) {
      try {
        const mjs = readdirSync(scriptsDir).find((f) => f.endsWith(".mjs"));
        if (mjs) probeScript = `skills/${id}/scripts/${mjs}`;
      } catch {
        probeScript = null;
      }
    }
    return {
      id,
      tier,
      matched,
      recommendedCount: st.recommended,
      usedCount: st.used,
      successCount: st.success,
      hasProbe: probeScript !== null,
      probeScript,
    };
  };

  return {
    total: ids.length,
    core: tiered.core.map((id) => toCard(id, "core", true)),
    stackMatched: tiered.stackMatched.map((id) => toCard(id, "stack", true)),
    governance: tiered.governance.map((id) => toCard(id, "governance", true)),
    suppressed: tiered.suppressed.map((id) => toCard(id, "stack", false)),
  };
}

function buildHandoffMemos(root: string): HandoffMemoItem[] {
  const stateDir = join(root, ".agents", "state");
  if (!existsSync(stateDir)) return [];
  try {
    const files = readdirSync(stateDir)
      .filter((f) => /^handoff-[\w.-]+\.md$/i.test(f))
      .map((f) => {
        const full = join(stateDir, f);
        const st = statSync(full);
        return { f, full, mtimeMs: st.mtimeMs, mtimeIso: new Date(st.mtimeMs).toISOString() };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, 10);

    return files.map((item) => {
      let preview = "";
      try {
        preview = clean(readFileSync(item.full, "utf8").slice(0, 500));
      } catch {
        preview = "";
      }
      return {
        id: item.f.replace(/^handoff-|\.md$/gi, ""),
        filename: item.f,
        updatedAt: item.mtimeIso,
        preview,
      };
    });
  } catch {
    return [];
  }
}

function buildClosedLoopStatus(data: DashboardData): ClosedLoopStage[] {
  const queued = data.queuedTasks?.filter((q) => ["pending", "running", "retrying"].includes(q.status)).length ?? data.queue.length;
  const dlq = data.runtime?.deadLetterCount ?? 0;
  const activeTask = data.current;
  const gatesCount = data.tieredGates?.length ?? 0;
  const lastCheck = activeTask?.checks?.at(-1);
  const usedSkillTotal =
    (data.skillsCatalog?.core.reduce((s, c) => s + c.usedCount, 0) ?? 0) +
    (data.skillsCatalog?.stackMatched.reduce((s, c) => s + c.usedCount, 0) ?? 0) +
    (data.skillsCatalog?.governance.reduce((s, c) => s + c.usedCount, 0) ?? 0);
  const canaries = data.canaries?.filter((c) => ["active", "expanding"].includes(c.status)).length ?? 0;

  return [
    {
      id: "queue",
      labelZh: "任务入队",
      labelEn: "Task Queue",
      state: dlq > 0 ? "warning" : queued > 0 ? "active" : "idle",
      metric: dlq > 0 ? `${queued} / DLQ ${dlq}` : `${queued}`,
      page: "tasks",
    },
    {
      id: "agent",
      labelZh: "隔离执行",
      labelEn: "Agent Run",
      state: activeTask?.phase === "diagnose" ? "warning" : activeTask ? "active" : "idle",
      metric: activeTask ? activeTask.phase : data.runtime?.daemonStatus ?? "idle",
      page: "agents",
    },
    {
      id: "gates",
      labelZh: "分级门禁",
      labelEn: "Tiered Gates",
      state: lastCheck ? (lastCheck.ok ? "healthy" : "warning") : gatesCount > 0 ? "healthy" : "idle",
      metric: `${gatesCount} gates`,
      page: "checks",
    },
    {
      id: "telemetry",
      labelZh: "Skill 归因",
      labelEn: "Skill Telemetry",
      state: usedSkillTotal > 0 ? "healthy" : "idle",
      metric: `${usedSkillTotal} used`,
      page: "skills",
    },
    {
      id: "evolution",
      labelZh: "进化与灰度",
      labelEn: "Evolution & Canary",
      state: canaries > 0 ? "active" : (data.experiments?.length ?? 0) > 0 ? "healthy" : "idle",
      metric: canaries > 0 ? `${canaries} canary` : `${data.experiments?.length ?? 0} exp`,
      page: "autonomy",
    },
  ];
}

export function dashboardData(
  root: string,
  filters: { since?: string; host?: string; skill?: string; controlEnabled?: boolean } = {}
): DashboardData {
  const problems: string[] = [];
  function data(name: string): Row {
    try {
      return row(readData(root, ".agents/state/" + name + ".json", {}));
    } catch {
      problems.push("无法读取 " + name + ".json");
      return {};
    }
  }
  const index = data("context-index");
  const graph = graphView(root, index, problems);
  const tasks = data("current-task");
  const team = data("team");
  const health = data("health");
  const current = checkpoint(tasks.current);
  const parallel = data("parallel");
  const baselines = [];
  try {
    baselines.push(...visualBaselines(root, problems));
  } catch {
    problems.push("无法读取视觉报告");
  }
  let records: Row[] = [];
  try {
    records = rows(recall(root));
  } catch {
    problems.push("项目记忆暂不可用");
  }
  const ref = revision(root);

  const base: DashboardData = {
    project: basename(root),
    branch: clean(ref.branch),
    head: clean(ref.head).slice(0, 8),
    graph,
    current,
    baselines,
    history: list(tasks.history)
      .map(checkpoint)
      .filter((item): item is TaskCheckpoint => item !== null)
      .reverse(),
    queue: list(tasks.queue)
      .map(checkpoint)
      .filter((item): item is TaskCheckpoint => item !== null),
    agents: rows(team.session).map((m) => ({
      role: clean(m.role),
      host: clean(m.host),
      stage: clean(m.stage),
      readOnly: m.readOnly === true,
      evidence: strings(m.evidence),
      attempt: number(m.attempt),
    })),
    previousTeam: !!team.id && team.id !== row(tasks.current).id,
    parallel: {
      status: clean(parallel.phase ?? parallel.status),
      calls: number(parallel.calls),
      estimatedUsd: number(parallel.estimatedUsd),
      workers: rows(parallel.workers).map((worker) => ({
        id: clean(worker.id),
        goal: clean(worker.goal),
        scope: strings(worker.scope),
        host: clean(worker.host),
        dependsOn: strings(worker.dependsOn),
        status: clean(worker.status),
        files: strings(worker.changed ?? worker.files),
      })),
    },
    memory: records.map((m) => ({
      kind: clean(m.kind),
      text: clean(m.text),
      stale: m.stale === true,
      id: clean(m.id),
      sources: rows(m.sources).map((s) => clean(s.path)).filter(shown),
    })),
    health:
      typeof health.ok === "boolean"
        ? {
            errors: number(health.errors),
            warnings: number(health.warnings),
            findings: rows(health.findings).map((f) => ({
              path: clean(f.path),
              rule: clean(f.rule),
              line: number(f.line),
              severity: clean(f.severity),
              message: clean(f.message),
            })),
            history: rows(health.samples ?? health.history).map((h) => ({
              at: clean(h.at),
              warnings: number(h.warnings),
              errors: number(h.errors),
            })),
          }
        : null,
    evolution: evolutionView(root, problems),
    changes: changes(root),
    problems,
  };

  // Enrich with real v1.0.0 SQLite runtime, autonomy, meta-evolution & telemetry data without silent creation
  try {
    const dbExists = Boolean(lstatSync(resolveProjectDbPath(root), { throwIfNoEntry: false })?.isFile());
    if (dbExists) {
      const storage = openStorage(root, { importLegacy: false });
      try {
        const sqliteCheck = storage.integrityCheck();
        const sqliteSizeBytes = statSync(storage.dbPath).size;
        const kernel = new RecoveryKernel();
        const kernelState = kernel.readState();
        const kernelCheck = kernel.verifyIntegrity();
        const daemonState = new DaemonServiceManager({ projectDir: root, skipSystemRegistration: true }).status();
        const budgetStatus = new BudgetManager(root).getStatus(storage);
        const hosts = new HostAdapterRegistry().compatibilityReport(root, storage).hosts;

        // Merge SQLite queue & full closed task history when JSON mirror lacks them
        const sqlTasks = storage.queryPaged("tasks", {
          whereSql: "project_id = ?",
          params: [storage.projectId],
          orderBy: "started_at DESC",
          limit: 200,
        }).items;
        const knownGoals = new Set([
          ...(base.current ? [base.current.goal] : []),
          ...base.history.map((h) => h.goal),
          ...base.queue.map((q) => q.goal),
        ]);
        for (const st of sqlTasks) {
          const qs = String(st.queue_status);
          const goal = clean(st.goal);
          if (knownGoals.has(goal)) continue;
          const cp = checkpoint({
            id: st.id,
            goal,
            phase: st.phase,
            mode: st.mode,
            scope: JSON.parse(String(st.scope_json ?? '["."]')),
            attempts: Number(st.attempts),
            budget: Number(st.budget),
            evidence: JSON.parse(String(st.evidence_json ?? "[]")),
            criteria: JSON.parse(String(st.criteria_json ?? "[]")),
            checks: JSON.parse(String(st.checks_json ?? "[]")),
            artifacts: JSON.parse(String(st.artifacts_json ?? "[]")),
            usage: st.usage_json ? JSON.parse(String(st.usage_json)) : {},
          });
          if (!cp) continue;
          if (["pending", "scheduled", "retrying", "waiting"].includes(qs)) base.queue.push(cp);
          else if (["completed", "cancelled", "failed", "dead-letter"].includes(qs)) base.history.push(cp);
        }

        // Merge active SQLite memories
        const sqlMems = storage.queryPaged("memories", {
          whereSql: "(project_id = ? OR is_global = 1) AND status IN ('active','stale')",
          params: [storage.projectId],
          orderBy: "confidence DESC",
          limit: 200,
        }).items;
        const memIds = new Set(base.memory.map((m) => m.id));
        for (const sm of sqlMems) {
          const mid = clean(sm.id);
          if (memIds.has(mid)) continue;
          base.memory.push({
            id: mid,
            kind: clean(sm.legacy_kind ?? sm.type),
            type: clean(sm.type),
            text: clean(sm.content),
            stale: String(sm.status) === "stale",
            confidence: Number(sm.confidence),
            status: clean(sm.status),
            sources: [],
          });
        }

        const dlqCnt = Number(
          storage.db.prepare("SELECT COUNT(*) AS cnt FROM dead_letter_jobs WHERE project_id = ?").get(storage.projectId)?.cnt ?? 0
        );
        const evCnt = Number(
          storage.db.prepare("SELECT COUNT(*) AS cnt FROM task_events WHERE project_id = ?").get(storage.projectId)?.cnt ?? 0
        );
        const modelCallCnt = Number(
          storage.db.prepare("SELECT COUNT(*) AS cnt FROM model_calls WHERE project_id = ?").get(storage.projectId)?.cnt ?? 0
        );
        const totalTokensRow = storage.db
          .prepare("SELECT COALESCE(SUM(tokens_in + tokens_out), 0) AS tok FROM model_calls WHERE project_id = ?")
          .get(storage.projectId);

        base.runtime = {
          daemonStatus: daemonState.status,
          daemonPid: daemonState.pid,
          kernelHealthy: kernelCheck.healthy,
          activeVersionId: kernelState.activeVersionId,
          stableVersionId: kernelState.stableVersionId,
          sqliteOk: sqliteCheck.ok,
          sqliteSizeBytes,
          deadLetterCount: dlqCnt,
          eventsTotal: evCnt,
          controlEnabled: Boolean(filters.controlEnabled),
        };

        base.hosts = hosts
          .filter((h) => !filters.host || h.id === filters.host)
          .map((h) => ({
            id: h.id,
            displayName: h.displayName,
            available: h.available,
            configured: h.configured,
            binaryVersion: h.binaryVersion ? clean(h.binaryVersion) : null,
            healthStatus: h.available && h.configured ? "healthy" : h.available ? "unconfigured" : "unavailable",
          }));

        base.budget = {
          allowPaidModelCalls: budgetStatus.allowPaidModelCalls,
          dailyMaxCalls: budgetStatus.caps.dailyMaxCalls,
          dailySpentCalls: budgetStatus.periods.daily?.spentCalls ?? 0,
          dailyReservedCalls: budgetStatus.periods.daily?.reservedCalls ?? 0,
          dailyMaxUsd: budgetStatus.caps.dailyMaxUsd,
          dailySpentUsd: budgetStatus.periods.daily?.spentUsd ?? 0,
          modelCallTotal: modelCallCnt,
          totalTokens: Number(totalTokensRow?.tok ?? 0),
          byCertainty: Object.entries(budgetStatus.byCertainty).map(([certainty, v]) => ({ certainty, ...v })),
        };

        const expClauses = ["project_id = ?"];
        const expParams: unknown[] = [storage.projectId];
        if (filters.since) { expClauses.push("created_at >= ?"); expParams.push(filters.since); }
        if (filters.skill) { expClauses.push("target_id = ?"); expParams.push(filters.skill); }

        base.experiments = storage
          .queryPaged("experiments", {
            whereSql: expClauses.join(" AND "),
            params: expParams,
            orderBy: "created_at DESC",
            limit: 40,
          })
          .items.map((e) => {
            const sum = JSON.parse(String(e.summary_json ?? "{}"));
            return {
              id: clean(e.id),
              kind: clean(e.kind),
              targetId: clean(e.target_id),
              state: clean(e.state),
              devDelta: number(sum.devComparison?.delta),
              holdoutDelta: number(sum.holdoutComparison?.delta),
              decision: clean(sum.decision ?? e.state),
              createdAt: clean(e.created_at),
            };
          });

        const svClauses = ["s.project_id = ?"];
        const svParams: unknown[] = [storage.projectId];
        if (filters.skill) { svClauses.push("sv.skill_id = ?"); svParams.push(filters.skill); }
        base.skillVersions = storage.db
          .prepare(`SELECT sv.* FROM skill_versions sv JOIN skills s ON s.id = sv.skill_id WHERE ${svClauses.join(" AND ")} ORDER BY sv.created_at DESC LIMIT 40`)
          .all(...svParams)
          .map((sv) => ({
            id: clean(sv.id),
            skillId: clean(sv.skill_id),
            strategy: clean(sv.strategy),
            state: clean(sv.state),
            diffSummary: clean(sv.diff_summary),
            reason: clean(sv.reason),
            createdAt: clean(sv.created_at),
          }));

        const canClauses = ["project_id = ?"];
        const canParams: unknown[] = [storage.projectId];
        if (filters.skill) { canClauses.push("target_id = ?"); canParams.push(filters.skill); }
        base.canaries = storage
          .queryPaged("canary_results", {
            whereSql: canClauses.join(" AND "),
            params: canParams,
            orderBy: "started_at DESC",
            limit: 30,
          })
          .items.map((c) => ({
            id: clean(c.id),
            versionId: clean(c.version_id),
            targetId: clean(c.target_id),
            objectType: clean(c.object_type),
            rolloutPercent: Number(c.rollout_percent),
            treatmentSamples: Number(c.treatment_samples),
            treatmentSuccesses: Number(c.treatment_successes),
            controlSamples: Number(c.control_samples),
            controlSuccesses: Number(c.control_successes),
            status: clean(c.status),
            reason: clean(c.reason),
            startedAt: clean(c.started_at),
          }));

        base.rollbacks = storage
          .queryPaged("rollback_records", {
            whereSql: "project_id = ?",
            params: [storage.projectId],
            orderBy: "created_at DESC",
            limit: 30,
          })
          .items.map((rb) => ({
            id: clean(rb.id),
            versionId: clean(rb.version_id),
            restoredVersionId: rb.restored_version_id ? clean(rb.restored_version_id) : null,
            targetId: clean(rb.target_id),
            objectType: clean(rb.object_type),
            reason: clean(rb.reason),
            verified: Number(rb.verified) === 1,
            createdAt: clean(rb.created_at),
          }));

        base.generations = new MetaEvolutionEngine().listGenerations(storage, 40).map((g) => ({
          id: clean(g.id),
          generation: g.generation,
          parentId: g.parentId ? clean(g.parentId) : null,
          targetModule: clean(g.targetModule),
          mutationType: clean(g.mutationType),
          diffSummary: clean(g.diffSummary),
          trainScore: g.trainScore,
          holdoutScore: g.holdoutScore,
          gainDelta: g.gainDelta,
          decision: clean(g.decision),
          selectionReason: clean(g.selectionReason),
          createdAt: clean(g.createdAt),
        }));

        base.goals = storage
          .queryPaged("evolution_goals", {
            whereSql: "project_id = ?",
            params: [storage.projectId],
            orderBy: "priority DESC, created_at DESC",
            limit: 30,
          })
          .items.map((g) => ({
            id: clean(g.id),
            targetType: clean(g.target_type),
            targetId: clean(g.target_id),
            reason: clean(g.reason),
            priority: Number(g.priority),
            status: clean(g.status),
            createdAt: clean(g.created_at),
          }));

        base.lessons = storage
          .queryPaged("lessons", {
            whereSql: "project_id = ?",
            params: [storage.projectId],
            orderBy: "created_at DESC",
            limit: 40,
          })
          .items.map((l) => ({
            id: clean(l.id),
            kind: clean(l.kind),
            text: clean(l.text),
            state: clean(l.state),
            confidence: Number(l.confidence ?? 0.5),
            createdAt: clean(l.created_at),
          }));

        base.regressions = storage
          .queryPaged("benchmark_cases", {
            whereSql: "project_id = ? OR project_id IS NULL",
            params: [storage.projectId],
            orderBy: "created_at DESC",
            limit: 40,
          })
          .items.map((bc) => ({
            id: clean(bc.id),
            title: clean(bc.title),
            split: clean(bc.split),
            category: clean(bc.category),
            verifiedBrokenFails: Number(bc.verified_broken_fails) === 1,
            verifiedFixedPasses: Number(bc.verified_fixed_passes) === 1,
            createdAt: clean(bc.created_at),
          }));

        base.policies = storage
          .queryPaged("evolution_policies", {
            whereSql: "project_id = ?",
            params: [storage.projectId],
            orderBy: "created_at DESC",
            limit: 30,
          })
          .items.map((p) => ({
            id: clean(p.id),
            accepted: Number(p.accepted) === 1,
            trainGain: number(p.train_gain),
            holdoutGain: number(p.holdout_gain),
            seenSamples: Number(p.seen_samples),
            createdAt: clean(p.created_at),
          }));

        base.audits = storage
          .queryPaged("audit_records", {
            whereSql: "project_id = ? OR project_id IS NULL",
            params: [storage.projectId],
            orderBy: "created_at DESC",
            limit: 50,
          })
          .items.map((a) => ({
            id: clean(a.id),
            actor: clean(a.actor),
            action: clean(a.action),
            target: clean(a.target),
            allowed: Number(a.allowed) === 1,
            reason: clean(a.reason),
            createdAt: clean(a.created_at),
          }));

        let skillUsageRows: Array<{ skill_id: unknown; recommended: unknown; actually_used: unknown; outcome: unknown }> = [];
        try {
          skillUsageRows = storage.db
            .prepare("SELECT skill_id, recommended, actually_used, outcome FROM skill_usage WHERE project_id = ?")
            .all(storage.projectId) as typeof skillUsageRows;
        } catch {
          skillUsageRows = [];
        }

        base.queuedTasks = new PersistentTaskQueue()
          .list(storage, { limit: 30 })
          .items.map((qt) => ({
            id: clean(qt.id),
            taskId: clean(qt.taskId),
            goal: clean(qt.goal),
            status: clean(qt.status),
            priority: Number(qt.priority ?? 100),
            retryCount: Number(qt.retryCount ?? 0),
            maxRetries: Number(qt.maxRetries ?? 3),
            mode: clean(qt.mode),
            updatedAt: clean(qt.updatedAt),
          }));

        base.skillsCatalog = buildSkillsCatalog(graph.stack, skillUsageRows);
        base.recoveries = kernelState.recoveryHistory.slice(-20).reverse().map((r) => ({
          at: clean(r.at),
          failedVersionId: r.failedVersionId ? clean(r.failedVersionId) : null,
          restoredVersionId: r.restoredVersionId ? clean(r.restoredVersionId) : null,
          reason: clean(r.reason),
          verified: r.verified,
        }));
      } finally {
        storage.close();
      }
    } else {
      // Uninitialized project: still expose real host & kernel probes without touching SQLite on disk
      const hosts = new HostAdapterRegistry().compatibilityReport(root).hosts;
      const kernel = new RecoveryKernel();
      const kernelState = kernel.readState();
      const kernelCheck = kernel.verifyIntegrity();
      const daemonState = new DaemonServiceManager({ projectDir: root, skipSystemRegistration: true }).status();
      base.runtime = {
        daemonStatus: daemonState.status,
        daemonPid: daemonState.pid,
        kernelHealthy: kernelCheck.healthy,
        activeVersionId: kernelState.activeVersionId,
        stableVersionId: kernelState.stableVersionId,
        sqliteOk: true,
        sqliteSizeBytes: 0,
        deadLetterCount: 0,
        eventsTotal: 0,
        controlEnabled: Boolean(filters.controlEnabled),
      };
      base.hosts = hosts
        .filter((h) => !filters.host || h.id === filters.host)
        .map((h) => ({
          id: h.id,
          displayName: h.displayName,
          available: h.available,
          configured: h.configured,
          binaryVersion: h.binaryVersion ? clean(h.binaryVersion) : null,
          healthStatus: h.available && h.configured ? "healthy" : h.available ? "unconfigured" : "unavailable",
        }));
      base.skillsCatalog = buildSkillsCatalog(graph.stack, []);
      base.queuedTasks = [];
    }
  } catch (err) {
    problems.push(`SQLite 遥测读取失败: ${clean(err instanceof Error ? err.message : String(err))}`);
  }

  try {
    const resolved = resolveProjectGates(root);
    base.tieredGates = resolved.gates.map((g) => ({
      name: clean(g.name),
      tier: clean(g.tier),
      required: g.required,
      timeoutSeconds: g.timeoutSeconds,
      bin: clean(basename(g.command[0] ?? "")),
    }));
  } catch {
    base.tieredGates = [];
  }

  try {
    base.codingEvals = listCodingFixtures(PACKAGE_ROOT).map(
      (f): CodingEvalCard => ({
        id: clean(f.id),
        skill: clean(f.skill),
        goal: clean(f.goal),
        scope: f.scope.map(clean),
      })
    );
  } catch {
    base.codingEvals = [];
  }

  base.handoffs = buildHandoffMemos(root);
  if (!base.skillsCatalog) base.skillsCatalog = buildSkillsCatalog(graph.stack, []);
  base.closedLoopStatus = buildClosedLoopStatus(base);

  return base;
}

const staticAssets = new Map<string, [string, string]>([
  ["/", ["index.html", "text/html"]],
  ["/app.css", ["app.css", "text/css"]],
]);

function resolveAsset(path: string): [string, string] | undefined {
  const direct = staticAssets.get(path);
  if (direct) return direct;
  const jsMatch = /^\/js\/([a-z0-9-]+\.js)$/i.exec(path);
  if (!jsMatch) return undefined;
  const file = jsMatch[1];
  const jsDir = new URL("../dashboard/js/", import.meta.url);
  try {
    if (readdirSync(jsDir).includes(file)) return [`js/${file}`, "text/javascript"];
  } catch {
    return undefined;
  }
  return undefined;
}

export async function startDashboard(project: string, port = 0, options: { allowControl?: boolean } = {}) {
  const root = realpathSync(project);
  if (!statSync(root).isDirectory()) throw new Error("Expected a project directory");
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port");
  const allowControl = Boolean(options.allowControl);

  const server = createServer((req, res) => {
    const address = "127.0.0.1:" + req.socket.localPort;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    if (req.headers.host !== address || (req.headers.origin && req.headers.origin !== "http://" + address)) {
      res.writeHead(403).end();
      return;
    }

    const rawUrl = req.url ?? "";
    const parsedUrl = new URL(rawUrl, `http://${address}`);
    const path = parsedUrl.pathname;

    // Preserve explicit test security rule: arbitrary ?file=... probes on /api/project are 404
    if (parsedUrl.searchParams.has("file")) {
      res.writeHead(404).end();
      return;
    }

    if (path === "/api/control") {
      if (req.method !== "POST") {
        res.writeHead(405, { Allow: "POST" }).end();
        return;
      }
      if (req.headers["x-devloop-view"] !== "1") {
        res.writeHead(403).end();
        return;
      }
      if (!allowControl) {
        res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" }).end(
          JSON.stringify({ ok: false, error: "Read-only dashboard. Start with --allow-control to enable runtime actions." })
        );
        return;
      }
      let bodyStr = "";
      req.on("data", (chunk) => {
        bodyStr += String(chunk);
        if (bodyStr.length > 16384) req.destroy();
      });
      req.on("end", () => {
        try {
          const payload = JSON.parse(bodyStr || "{}") as {
            action?: string;
            versionId?: string;
            reason?: string;
            goal?: string;
            priority?: number;
            mode?: string;
            scope?: string[];
            maxFindings?: number;
          };
          const mgr = new DaemonServiceManager({ projectDir: root, skipSystemRegistration: true });
          if (payload.action === "pause") {
            const st = mgr.pause();
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ ok: true, state: st }));
            return;
          }
          if (payload.action === "resume") {
            const st = mgr.resume();
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ ok: true, state: st }));
            return;
          }
          if (payload.action === "enqueue") {
            const goal = typeof payload.goal === "string" ? payload.goal.trim() : "";
            if (!goal || goal.length > 500) {
              res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ ok: false, error: "Goal must be 1-500 chars" }));
              return;
            }
            const storage = openStorage(root);
            try {
              const mode = payload.mode === "continuous" || payload.mode === "assisted" || payload.mode === "manual" ? payload.mode : "autonomous";
              const priority = Number.isFinite(Number(payload.priority)) ? Math.max(1, Math.min(1000, Math.round(Number(payload.priority)))) : 100;
              const scope = Array.isArray(payload.scope) && payload.scope.length ? payload.scope.map((s) => String(s)) : ["."];
              const task = new PersistentTaskQueue().enqueue(storage, { goal, priority, mode, scope, trigger: "dashboard" });
              res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ ok: true, task }));
              return;
            } finally {
              storage.close();
            }
          }
          if (payload.action === "run_gates") {
            const cfg = loadConfig(root).config;
            const { gates, failFast } = resolveProjectGates(root);
            const report = runTieredGates(root, gates, { failFast, allowedCommands: cfg.policy.allowedCommands });
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(
              JSON.stringify({
                ok: report.ok,
                failedGate: report.failedGate,
                summary: report.summary,
                results: report.results.map((r) => ({
                  name: clean(r.name),
                  tier: clean(r.tier),
                  ok: r.ok,
                  exitCode: r.exitCode,
                  durationMs: r.durationMs,
                })),
              })
            );
            return;
          }
          if (payload.action === "autonomy_once") {
            const storage = openStorage(root);
            try {
              const report = new AutonomyCoordinator().runCycle(storage, { applySkills: false });
              res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ ok: true, report }));
              return;
            } finally {
              storage.close();
            }
          }
          if (payload.action === "self_improve_enqueue") {
            const storage = openStorage(root);
            try {
              const maxFindings = Math.max(1, Math.min(5, Number(payload.maxFindings ?? 3)));
              const plan = new SelfDevelopmentController().planAndExecuteSelfImprovement(storage, root, {
                enqueue: true,
                maxFindings,
              });
              res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(
                JSON.stringify({
                  ok: true,
                  enqueuedTaskIds: plan.enqueuedTaskIds,
                  findingsCount: plan.selectedFindings.length,
                })
              );
              return;
            } finally {
              storage.close();
            }
          }
          if (payload.action === "task_approve") {
            const result = executeTask(["approve", "--project", root]);
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ ok: true, result }));
            return;
          }
          if (payload.action === "rollback" && payload.versionId) {
            const storage = openStorage(root);
            try {
              const policy = new PolicyEngine(root).evaluate(
                { actor: "dashboard", origin: "user_goal", action: "rollback", projectDir: root, target: payload.versionId },
                storage
              );
              if (!policy.allowed) {
                res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ ok: false, error: policy.reason }));
                return;
              }
              const rb = new PromotionManager().rollback(storage, payload.versionId, payload.reason || "Dashboard rollback");
              res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ ok: rb.rolledBack, result: rb }));
              return;
            } finally {
              storage.close();
            }
          }
          res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ ok: false, error: "Unsupported control action" }));
        } catch (err) {
          res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" }).end(
            JSON.stringify({ ok: false, error: err instanceof Error ? err.message : "Control failed" })
          );
        }
      });
      return;
    }

    if (req.method !== "GET") {
      res.writeHead(405, { Allow: "GET" }).end();
      return;
    }

    try {
      if (path === "/api/events/stream") {
        if (req.headers["x-devloop-view"] !== "1") {
          res.writeHead(403).end();
          return;
        }
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
          Connection: "keep-alive",
        });
        const getSnapshot = () => {
          const daemon = new DaemonServiceManager({ projectDir: root, skipSystemRegistration: true }).status();
          let eventsTotal = 0;
          let queueCount = 0;
          if (existsSync(resolveProjectDbPath(root))) {
            const s = openStorage(root, { importLegacy: false });
            try {
              const rowEv = s.db.prepare("SELECT COUNT(*) AS cnt FROM events WHERE project_id = ?").get(s.projectId);
              const rowQ = s.db.prepare("SELECT COUNT(*) AS cnt FROM task_queue WHERE project_id = ? AND status IN ('pending','running','retrying')").get(s.projectId);
              eventsTotal = Number(rowEv?.cnt ?? 0);
              queueCount = Number(rowQ?.cnt ?? 0);
            } catch {
              // Ignore transient read errors
            } finally {
              s.close();
            }
          }
          return { daemonStatus: daemon.status, eventsTotal, queueCount };
        };
        let lastSig = "";
        const pushSnapshot = (force = false) => {
          if (res.writableEnded || res.destroyed) return;
          const snap = getSnapshot();
          const sig = `${snap.daemonStatus}:${snap.eventsTotal}:${snap.queueCount}`;
          if (force || sig !== lastSig) {
            lastSig = sig;
            res.write(`event: snapshot\ndata: ${JSON.stringify({ ts: new Date().toISOString(), ...snap })}\n\n`);
          } else {
            res.write(`: ping\n\n`);
          }
        };
        pushSnapshot(true);
        const timer = setInterval(() => pushSnapshot(false), 3000);
        const cleanup = () => clearInterval(timer);
        req.on("close", cleanup);
        res.on("close", cleanup);
        return;
      }
      if (path === "/api/project") {
        if (req.headers["x-devloop-view"] !== "1") {
          res.writeHead(403).end();
          return;
        }
        const since = parsedUrl.searchParams.get("since") ?? undefined;
        const host = parsedUrl.searchParams.get("host") ?? undefined;
        const skill = parsedUrl.searchParams.get("skill") ?? undefined;
        const body = JSON.stringify(dashboardData(root, { since, host, skill, controlEnabled: allowControl }));
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(body);
        return;
      }
      if (path === "/api/export") {
        if (req.headers["x-devloop-view"] !== "1") {
          res.writeHead(403).end();
          return;
        }
        const body = JSON.stringify(dashboardData(root, { controlEnabled: allowControl }), null, 2);
        const safeAsciiName = basename(root).replace(/[^a-zA-Z0-9._-]/g, "_") || "project";
        const utf8Name = encodeURIComponent(`devloop-${basename(root)}-report.json`);
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="devloop-${safeAsciiName}-report.json"; filename*=UTF-8''${utf8Name}`,
        }).end(body);
        return;
      }
      const asset = resolveAsset(path);
      if (!asset) {
        res.writeHead(path === "/favicon.ico" ? 204 : 404).end();
        return;
      }
      const body = readFileSync(new URL("../dashboard/" + asset[0], import.meta.url));
      res.writeHead(200, { "Content-Type": asset[1] + "; charset=utf-8" }).end(body);
    } catch {
      res.writeHead(500).end("Unable to read dashboard data.");
    }
  });
  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", ok);
  });
  return server;
}

export async function runDashboard(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      project: { type: "string" },
      port: { type: "string" },
      "allow-control": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help)
    return console.log("dashboard [--project DIR] [--port 0..65535] [--allow-control]  Start the local engineering console.");
  if (values.port !== undefined && !/^\d+$/.test(values.port)) throw new Error("Invalid port");
  const server = await startDashboard(values.project ?? ".", Number(values.port ?? "0"), {
    allowControl: Boolean(values["allow-control"]),
  });
  const addr = server.address();
  if (addr && typeof addr === "object") console.log("DevLoop http://127.0.0.1:" + addr.port + "/  (Ctrl+C to stop)");
  return server;
}
