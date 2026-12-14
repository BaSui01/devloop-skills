import { createHash } from "node:crypto";
import { readData } from "../scripts/project-files.mjs";
import { withTaskState, checkRelative } from "../scripts/tasks-state.mjs";

export type Member = { host: string; role: string; readOnly: boolean };
type Event = { host: string; role: string; at: string; result: "started" | "ready" | "blocked"; durationMs?: number };
export type Limits = {
  maxCalls: number;
  maxSeconds: number;
  maxUsd: number | null;
  costPerCallUsd: number | null;
  perRole: Record<string, number>;
  protectedFiles: string[];
};
type Usage = Limits & {
  calls: number;
  estimatedUsd: number | null;
  startedAt: string;
  deadline: string;
  byRole: Record<string, number>;
  events: Event[];
  lastBlock?: string;
  repeatBlocks?: number;
  changes: Record<string, string | null>;
  checkDigest: string;
};
type Task = {
  id: string;
  budget: number;
  criteria: string[];
  evidence: string[];
  phase: string;
  usage?: Usage;
  checks: { ok: boolean; gate: string; fingerprint: string }[];
};

function positive(value: unknown, key: string, max: number, whole = true): number {
  const n = Number(value);
  if (!["string", "number"].includes(typeof value) || !(n > 0 && n <= max) || (whole && !Number.isInteger(n))) {
    throw new Error(key + " must be positive and at most " + max);
  }
  return n;
}

// Project policy may lower the caller's caps but cannot raise them.
export function limitsFor(project: string, flags: Record<string, string>, attempts: number, roles: number): Limits {
  const policy = readData<Record<string, unknown>>(project, ".agents/rules/execution-policy.json", {});
  if (policy === null || typeof policy !== "object" || Array.isArray(policy)) throw new Error("Invalid execution policy");
  const maxCalls = Math.min(positive(flags["max-calls"] ?? Math.min(attempts * roles, 500), "max-calls", 500),
    positive(policy.maxCalls ?? 500, "maxCalls", 500));
  const maxSeconds = Math.min(positive(flags["max-seconds"] ?? 3600, "max-seconds", 604800),
    positive(policy.maxSeconds ?? 604800, "maxSeconds", 604800));
  const costs = [flags["max-cost-usd"], policy.maxUsd].filter((v) => v !== undefined);
  const maxUsd = costs.length ? Math.min(...costs.map((v) => positive(v, "max-cost-usd", 1e6, false))) : null;
  const price = flags["cost-per-call-usd"] ?? policy.costPerCallUsd;
  const costPerCallUsd = price === undefined ? null : positive(price, "cost-per-call-usd", 1e6, false);
  if (maxUsd !== null && costPerCallUsd === null) throw new Error("Cost cap requires an explicit --cost-per-call-usd estimate");
  const perRole: Record<string, number> = {};
  if (policy.perRole !== undefined && (!policy.perRole || Array.isArray(policy.perRole) || typeof policy.perRole !== "object")) throw new Error("Invalid perRole limits");
  for (const [key, value] of Object.entries(policy.perRole ?? {})) {
    if (!/^[a-z][a-z-]+$/.test(key)) throw new Error("Invalid role in policy");
    perRole[key] = positive(value, "perRole", 500);
  }
  if (policy.protectedFiles !== undefined && !Array.isArray(policy.protectedFiles)) throw new Error("Expected protectedFiles array");
  const protectedFiles = (Array.isArray(policy.protectedFiles) ? policy.protectedFiles : []).map((s) => checkRelative(s));
  return { maxCalls, maxSeconds, maxUsd, costPerCallUsd, perRole, protectedFiles };
}

function clock(usage: Usage): number {
  const remaining = Date.parse(usage.deadline) - Date.now();
  if (!(remaining >= 1000)) throw new Error("Task deadline reached. Review progress before extending.");
  return Math.floor(remaining / 1000);
}

const hash = (s: string) => createHash("sha256").update(s).digest("hex");

export function execution(project: string, task: Task, limits: Limits, check: string[]) {
  const opened = Date.now();
  const checkDigest = hash(JSON.stringify(check));
  const usage: Usage = task.usage ?? {
    ...limits, calls: 0, estimatedUsd: limits.costPerCallUsd === null ? null : 0, byRole: {}, events: [],
    startedAt: new Date(opened).toISOString(), deadline: new Date(opened + 1000 * limits.maxSeconds).toISOString(),
    changes: {}, checkDigest,
  };
  if (usage.checkDigest !== checkDigest) throw new Error("A resumed run requires the original check command");
  if (!Number.isInteger(usage.calls) || usage.calls < 0 || usage.events?.length !== usage.calls) throw new Error("Invalid model usage state");
  if (task.usage) {
    // A resumed task retains its original ceiling even if a project rule was
    // removed. Newly tightened rules apply before the next dispatch.
    const policy = limitsFor(project, {
      "max-calls": String(usage.maxCalls), "max-seconds": String(usage.maxSeconds),
      ...(usage.maxUsd === null ? {} : { "max-cost-usd": String(usage.maxUsd) }),
      ...(usage.costPerCallUsd === null ? {} : { "cost-per-call-usd": String(usage.costPerCallUsd) }),
    }, task.budget, 1);
    usage.maxCalls = policy.maxCalls;
    usage.maxSeconds = policy.maxSeconds;
    usage.deadline = new Date(Math.min(Date.parse(usage.deadline),
      Date.parse(usage.startedAt) + policy.maxSeconds * 1000)).toISOString();
    usage.maxUsd = policy.maxUsd;
    usage.costPerCallUsd = policy.costPerCallUsd;
    usage.protectedFiles = [...new Set([...usage.protectedFiles,...policy.protectedFiles])];
    for (const [key,count] of Object.entries(policy.perRole)) usage.perRole[key] = Math.min(usage.perRole[key] ?? count,count);
  }
  const save = () => withTaskState(project, true, (state: {current: Task}) => {
    if (state.current?.id !== task.id) throw new Error("Task changed during dispatch");
    state.current.usage = usage;
  });
  function reserve(member: Member): number {
    const seconds = clock(usage);
    const role = member.role;
    const count = usage.byRole[role] ?? 0;
    if ((usage.repeatBlocks ?? 0) >= 2) throw new Error("Repeated blocker. Resolve it, then acknowledge with task extend --budget N.");
    if (!(usage.calls < usage.maxCalls && count < (usage.perRole[role] ?? usage.maxCalls))) {
      throw new Error("Model call budget exhausted before " + role);
    }
    const cost = usage.costPerCallUsd === null ? null : Number(((usage.calls + 1) * usage.costPerCallUsd).toFixed(8));
    if (usage.maxUsd !== null && (cost === null || cost > usage.maxUsd)) throw new Error("Estimated cost budget exhausted before " + role);
    usage.calls++;
    usage.estimatedUsd = cost;
    usage.byRole[role] = count + 1;
    usage.events.push({ role, host: member.host, at: new Date().toISOString(), result: "started" });
    save();
    return seconds;
  }
  return {
    usage,
    remaining: () => clock(usage),
    persistChanges: save,
    async dispatch<T>(member: Member, launch: (seconds: number) => Promise<T> | T): Promise<T> {
      const seconds = reserve(member);
      const event = usage.events[usage.events.length - 1];
      try {
        const result = await launch(seconds);
        clock(usage);
        event.result = "ready";
        if (!member.readOnly) {
          delete usage.lastBlock;
          usage.repeatBlocks = 0;
        }
        return result;
      } catch (error) {
        event.result = "blocked";
        const code = hash(member.role + String(error));
        usage.repeatBlocks = usage.lastBlock === code ? (usage.repeatBlocks ?? 0) + 1 : 1;
        usage.lastBlock = code;
        throw error;
      } finally {
        event.durationMs = Date.now() - Date.parse(event.at);
        save();
      }
    },
  };
}

const unsupported = /(?:未验证|未核实|未测试|未执行|未通过|无法验证|没有验证|尚未确认|待验证|缺少证据|无法确认|验收失败|跳过验证)|\b(?:NOT[_ ]VERIFIED|UNVERIFIED|UNKNOWN|BLOCKED|STALE|SKIPPED|UNTESTED|NOT[_ ](?:TESTED|RUN|CHECKED|VALIDATED)|NO EVIDENCE|CANNOT VERIFY|UNABLE TO VERIFY)\b/i;
const placeholder = /^(?:ok|done|success|pass(?:ed)?|true|yes|complete[d]?|n\/a|todo|failed|pending|test[s]? passed|verified|[.?! -]+|已完成|完成|已验证|通过|成功|测试通过|无)$/i;

export function observation(value: unknown): string {
  const negative = /(?:测试|校验|编译|构建|检查|运行|断言)失败|\b(?:tests?|checks?|build|assertion|gate|verification)\s+(?:has |is )?fail(?:ed|ing|s)|\b(?:did not|didn't|does not|doesn't) pass\b|(?:退出码|\bexit(?:ed)?(?: with)?(?: code)?)\s*[:=：]?\s*-?[1-9]\d*\b|\b[1-9]\d*\s+(?:failed|failures?)\b/i;
  if (typeof value !== "string" || value.trim().length < 3 || value.length > 4000 ||
      negative.test(value) || unsupported.test(value) || placeholder.test(value.trim().replace(/[.!。]+$/, ""))) {
    throw new Error("NOT_VERIFIED: supply a specific observation for each criterion");
  }
  return value.trim();
}

export function acceptance(task: Task, stale: string[]) {
  return task.criteria.map((criterion, i) => ({
    criterion, observation: task.evidence[i] ?? null,
    status: task.phase === "cancelled" ? "BLOCKED" : task.phase === "diagnose" ? "FAILED" :
      stale.length ? "STALE" : task.phase === "completed" && task.evidence[i] ? "PASSED" :
      task.usage?.events.at(-1)?.result === "blocked" ? "BLOCKED" : "NOT_VERIFIED",
    gates: [...new Set(task.checks.filter((check) => check.ok).map((check) => check.gate))],
  }));
}
