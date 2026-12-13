import type { BudgetCaps, CostCertainty, CostRecord } from "../core/types.js";
import { extractBudgetCaps, loadConfig } from "../core/config.js";
import { newId, nowIso } from "../core/utils.js";
import { recordEventInStorage } from "../events/bus.js";
import type { StorageHandle } from "../storage/store.js";

export interface BudgetReservationInput {
  taskId?: string | null;
  experimentId?: string | null;
  agentId?: string | null;
  host?: string | null;
  model?: string | null;
  calls: number;
  estimatedTokens?: number;
  estimatedUsd?: number | null;
  paid?: boolean;
  certainty?: CostCertainty;
}

export interface BudgetReservationResult {
  allowed: boolean;
  reservationId?: string;
  reason?: string;
  blockedScope?: string;
  nextResetAt?: string;
}

function periodKeys(date = new Date()): Record<string, string> {
  const iso = date.toISOString();
  const hour = iso.slice(0, 13);
  const day = iso.slice(0, 10);
  // ISO week approximation: year + week index
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  const week = `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
  const month = iso.slice(0, 7);
  return { hour, day, week, month, global: "all" };
}

function nextUtcHourIso(date = new Date()): string {
  const next = new Date(date);
  next.setUTCMinutes(0, 0, 0);
  next.setUTCHours(next.getUTCHours() + 1);
  return next.toISOString();
}

function nextUtcDayIso(date = new Date()): string {
  const next = new Date(date);
  next.setUTCHours(24, 0, 0, 0);
  return next.toISOString();
}

export class BudgetManager {
  private readonly caps: BudgetCaps;
  private readonly allowPaidCalls: boolean;
  private readonly pauseWhenExhausted: boolean;

  constructor(projectDir: string, capsOverride?: Partial<BudgetCaps>, allowPaidOverride?: boolean) {
    const cfg = loadConfig(projectDir).config;
    this.caps = { ...extractBudgetCaps(cfg), ...(capsOverride ?? {}) };
    this.allowPaidCalls = allowPaidOverride ?? cfg.budget.allowPaidModelCalls;
    this.pauseWhenExhausted = cfg.budget.pauseWhenExhausted;
  }

  getCaps(): BudgetCaps {
    return { ...this.caps };
  }

  private getScopeUsage(storage: StorageHandle, scopeKey: string, periodKey: string) {
    const row = storage.db
      .prepare(
        "SELECT reserved_calls, spent_calls, reserved_tokens, spent_tokens, reserved_usd, spent_usd FROM resource_budgets WHERE scope_key = ? AND period_key = ?"
      )
      .get(scopeKey, periodKey);
    return {
      reservedCalls: Number(row?.reserved_calls ?? 0),
      spentCalls: Number(row?.spent_calls ?? 0),
      reservedTokens: Number(row?.reserved_tokens ?? 0),
      spentTokens: Number(row?.spent_tokens ?? 0),
      reservedUsd: Number(row?.reserved_usd ?? 0),
      spentUsd: Number(row?.spent_usd ?? 0),
    };
  }

  reserve(storage: StorageHandle, req: BudgetReservationInput): BudgetReservationResult {
    if (req.paid && !this.allowPaidCalls) {
      return {
        allowed: false,
        blockedScope: "policy:allowPaidModelCalls",
        reason: "Paid model invocations are disabled unless explicitly authorized in budget/policy configuration",
      };
    }

    const keys = periodKeys();
    const calls = Math.max(0, Math.trunc(req.calls));
    const tokens = Math.max(0, Math.trunc(req.estimatedTokens ?? 0));
    const usd = req.estimatedUsd ?? 0;

    let result: BudgetReservationResult = { allowed: true };

    storage.transaction((db) => {
      const checks: Array<{
        scopeKey: string;
        periodKey: string;
        maxCalls: number | null;
        maxTokens: number | null;
        maxUsd: number | null;
        nextReset?: string;
      }> = [
        {
          scopeKey: `project:${storage.projectId}:hourly`,
          periodKey: keys.hour,
          maxCalls: this.caps.hourlyMaxCalls,
          maxTokens: null,
          maxUsd: this.caps.hourlyMaxUsd,
          nextReset: nextUtcHourIso(),
        },
        {
          scopeKey: `project:${storage.projectId}:daily`,
          periodKey: keys.day,
          maxCalls: this.caps.dailyMaxCalls,
          maxTokens: null,
          maxUsd: this.caps.dailyMaxUsd,
          nextReset: nextUtcDayIso(),
        },
        {
          scopeKey: `project:${storage.projectId}:weekly`,
          periodKey: keys.week,
          maxCalls: null,
          maxTokens: null,
          maxUsd: this.caps.weeklyMaxUsd,
        },
        {
          scopeKey: `project:${storage.projectId}:monthly`,
          periodKey: keys.month,
          maxCalls: null,
          maxTokens: null,
          maxUsd: this.caps.monthlyMaxUsd,
        },
        {
          scopeKey: `project:${storage.projectId}:total`,
          periodKey: keys.global,
          maxCalls: null,
          maxTokens: null,
          maxUsd: this.caps.projectMaxUsd,
        },
        {
          scopeKey: "global:total",
          periodKey: keys.global,
          maxCalls: null,
          maxTokens: null,
          maxUsd: this.caps.globalMaxUsd,
        },
      ];

      if (req.taskId) {
        checks.push({
          scopeKey: `task:${req.taskId}`,
          periodKey: "all",
          maxCalls: this.caps.perTaskMaxCalls,
          maxTokens: this.caps.perTaskMaxTokens,
          maxUsd: this.caps.perTaskMaxUsd,
        });
      }
      if (req.agentId) {
        checks.push({
          scopeKey: `agent:${req.agentId}:daily`,
          periodKey: keys.day,
          maxCalls: this.caps.perAgentMaxCalls,
          maxTokens: null,
          maxUsd: null,
        });
      }
      if (req.host) {
        checks.push({
          scopeKey: `host:${req.host}:daily`,
          periodKey: keys.day,
          maxCalls: this.caps.perHostMaxCalls,
          maxTokens: null,
          maxUsd: null,
        });
      }
      if (req.model) {
        checks.push({
          scopeKey: `model:${req.model}:daily`,
          periodKey: keys.day,
          maxCalls: this.caps.perModelMaxCalls,
          maxTokens: null,
          maxUsd: null,
        });
      }

      for (const c of checks) {
        const usage = this.getScopeUsage(storage, c.scopeKey, c.periodKey);
        if (c.maxCalls !== null && usage.reservedCalls + usage.spentCalls + calls > c.maxCalls) {
          result = {
            allowed: false,
            blockedScope: c.scopeKey,
            nextResetAt: c.nextReset,
            reason: `Call budget exhausted for ${c.scopeKey} (${usage.reservedCalls + usage.spentCalls}+${calls} > ${c.maxCalls})`,
          };
          return;
        }
        if (c.maxTokens !== null && usage.reservedTokens + usage.spentTokens + tokens > c.maxTokens) {
          result = {
            allowed: false,
            blockedScope: c.scopeKey,
            nextResetAt: c.nextReset,
            reason: `Token budget exhausted for ${c.scopeKey}`,
          };
          return;
        }
        if (c.maxUsd !== null && usage.reservedUsd + usage.spentUsd + usd > c.maxUsd) {
          result = {
            allowed: false,
            blockedScope: c.scopeKey,
            nextResetAt: c.nextReset,
            reason: `Cost USD budget exhausted for ${c.scopeKey}`,
          };
          return;
        }
      }

      const now = nowIso();
      const reservationId = newId();
      const upsert = db.prepare(`
        INSERT INTO resource_budgets(scope_key, period_key, reserved_calls, spent_calls, reserved_tokens, spent_tokens, reserved_usd, spent_usd, updated_at)
        VALUES(?,?,?,0,?,0,?,0,?)
        ON CONFLICT(scope_key) DO UPDATE SET
          period_key = CASE WHEN resource_budgets.period_key = excluded.period_key THEN resource_budgets.period_key ELSE excluded.period_key END,
          reserved_calls = CASE WHEN resource_budgets.period_key = excluded.period_key THEN resource_budgets.reserved_calls + excluded.reserved_calls ELSE excluded.reserved_calls END,
          spent_calls = CASE WHEN resource_budgets.period_key = excluded.period_key THEN resource_budgets.spent_calls ELSE 0 END,
          reserved_tokens = CASE WHEN resource_budgets.period_key = excluded.period_key THEN resource_budgets.reserved_tokens + excluded.reserved_tokens ELSE excluded.reserved_tokens END,
          spent_tokens = CASE WHEN resource_budgets.period_key = excluded.period_key THEN resource_budgets.spent_tokens ELSE 0 END,
          reserved_usd = CASE WHEN resource_budgets.period_key = excluded.period_key THEN resource_budgets.reserved_usd + excluded.reserved_usd ELSE excluded.reserved_usd END,
          spent_usd = CASE WHEN resource_budgets.period_key = excluded.period_key THEN resource_budgets.spent_usd ELSE 0 END,
          updated_at = excluded.updated_at
      `);

      for (const c of checks) {
        upsert.run(c.scopeKey, c.periodKey, calls, tokens, usd, now);
      }

      db.prepare(`
        INSERT INTO cost_records(
          id, project_id, task_id, experiment_id, agent_id, host, model,
          calls, tokens_in, tokens_out, amount_usd, certainty, reserved_calls, reserved_usd, created_at, settled_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)
      `).run(
        reservationId,
        storage.projectId,
        req.taskId ?? null,
        req.experimentId ?? null,
        req.agentId ?? null,
        req.host ?? null,
        req.model ?? null,
        0,
        0,
        0,
        null,
        req.certainty ?? "reserved",
        calls,
        req.estimatedUsd ?? null,
        now
      );

      result = { allowed: true, reservationId };
    });

    if (!result.allowed && this.pauseWhenExhausted) {
      recordEventInStorage(storage, {
        type: "budget.exhausted",
        taskId: req.taskId ?? null,
        payload: {
          blockedScope: result.blockedScope,
          reason: result.reason,
          nextResetAt: result.nextResetAt ?? null,
        },
      });
    }

    return result;
  }

  // Idempotent settlement: protects against double settlement after crash recovery (E11)
  settle(
    storage: StorageHandle,
    reservationId: string,
    actual: {
      calls: number;
      tokensIn?: number;
      tokensOut?: number;
      amountUsd?: number | null;
      certainty: CostCertainty;
    }
  ): { settled: boolean; alreadySettled: boolean } {
    let settled = false;
    let alreadySettled = false;

    storage.transaction((db) => {
      const rec = db
        .prepare("SELECT * FROM cost_records WHERE id = ?")
        .get(reservationId) as Record<string, unknown> | undefined;
      if (!rec) throw new Error(`Unknown budget reservation: ${reservationId}`);
      if (rec.settled_at !== null) {
        alreadySettled = true;
        return;
      }

      const reservedCalls = Number(rec.reserved_calls ?? 0);
      const reservedUsd = Number(rec.reserved_usd ?? 0);
      const actualCalls = Math.max(0, Math.trunc(actual.calls));
      const actualTokens = Math.max(0, Math.trunc((actual.tokensIn ?? 0) + (actual.tokensOut ?? 0)));
      const actualUsd = actual.amountUsd ?? 0;

      // Settle against the reservation's originating period so UTC rollovers never leak reserved counts
      const keys = periodKeys(new Date(String(rec.created_at)));
      const scopes: Array<[string, string]> = [
        [`project:${storage.projectId}:hourly`, keys.hour],
        [`project:${storage.projectId}:daily`, keys.day],
        [`project:${storage.projectId}:weekly`, keys.week],
        [`project:${storage.projectId}:monthly`, keys.month],
        [`project:${storage.projectId}:total`, keys.global],
        ["global:total", keys.global],
      ];
      if (rec.task_id) scopes.push([`task:${String(rec.task_id)}`, "all"]);
      if (rec.agent_id) scopes.push([`agent:${String(rec.agent_id)}:daily`, keys.day]);
      if (rec.host) scopes.push([`host:${String(rec.host)}:daily`, keys.day]);
      if (rec.model) scopes.push([`model:${String(rec.model)}:daily`, keys.day]);

      const now = nowIso();
      const updateBudget = db.prepare(`
        UPDATE resource_budgets SET
          reserved_calls = MAX(0, reserved_calls - ?),
          spent_calls = spent_calls + ?,
          spent_tokens = spent_tokens + ?,
          reserved_usd = MAX(0, reserved_usd - ?),
          spent_usd = spent_usd + ?,
          updated_at = ?
        WHERE scope_key = ? AND period_key = ?
      `);

      for (const [scopeKey, periodKey] of scopes) {
        updateBudget.run(reservedCalls, actualCalls, actualTokens, reservedUsd, actualUsd, now, scopeKey, periodKey);
      }

      db.prepare(`
        UPDATE cost_records SET
          calls = ?, tokens_in = ?, tokens_out = ?, amount_usd = ?, certainty = ?, settled_at = ?
        WHERE id = ? AND settled_at IS NULL
      `).run(
        actualCalls,
        actual.tokensIn ?? 0,
        actual.tokensOut ?? 0,
        actual.amountUsd ?? null,
        actual.certainty,
        now,
        reservationId
      );
      settled = true;
    });

    return { settled, alreadySettled };
  }

  // Compensate and release dangling reservations for this project if a process crashed mid-flight.
  reconcileOrphanReservations(storage: StorageHandle, olderThanMs = 3600_000): number {
    const cutoff = new Date(Date.now() - olderThanMs).toISOString();
    const orphans = storage.db
      .prepare("SELECT id FROM cost_records WHERE project_id = ? AND settled_at IS NULL AND created_at < ?")
      .all(storage.projectId, cutoff) as Array<{ id: string }>;
    let count = 0;
    for (const o of orphans) {
      const res = this.settle(storage, o.id, {
        calls: 0,
        amountUsd: null,
        certainty: "potentially_billable",
      });
      if (res.settled) count += 1;
    }
    return count;
  }

  getStatus(storage: StorageHandle): {
    caps: BudgetCaps;
    allowPaidModelCalls: boolean;
    periods: Record<string, { reservedCalls: number; spentCalls: number; spentTokens: number; reservedUsd: number; spentUsd: number }>;
    byCertainty: Record<string, { records: number; calls: number; usd: number | null }>;
  } {
    const keys = periodKeys();
    const periods: Record<string, { reservedCalls: number; spentCalls: number; spentTokens: number; reservedUsd: number; spentUsd: number }> = {};
    for (const [label, [scopeKey, pKey]] of [
      ["hourly", [`project:${storage.projectId}:hourly`, keys.hour]],
      ["daily", [`project:${storage.projectId}:daily`, keys.day]],
      ["weekly", [`project:${storage.projectId}:weekly`, keys.week]],
      ["monthly", [`project:${storage.projectId}:monthly`, keys.month]],
      ["projectTotal", [`project:${storage.projectId}:total`, keys.global]],
      ["globalTotal", ["global:total", keys.global]],
    ] as const) {
      const u = this.getScopeUsage(storage, scopeKey, pKey);
      periods[label] = {
        reservedCalls: u.reservedCalls,
        spentCalls: u.spentCalls,
        spentTokens: u.spentTokens,
        reservedUsd: u.reservedUsd,
        spentUsd: u.spentUsd,
      };
    }

    const rows = storage.db
      .prepare("SELECT certainty, COUNT(*) AS cnt, SUM(calls) AS calls, SUM(amount_usd) AS usd FROM cost_records WHERE project_id = ? GROUP BY certainty")
      .all(storage.projectId);
    const byCertainty: Record<string, { records: number; calls: number; usd: number | null }> = {};
    for (const r of rows) {
      byCertainty[String(r.certainty)] = {
        records: Number(r.cnt ?? 0),
        calls: Number(r.calls ?? 0),
        usd: r.usd === null || r.usd === undefined ? null : Number(r.usd),
      };
    }

    return {
      caps: this.getCaps(),
      allowPaidModelCalls: this.allowPaidCalls,
      periods,
      byCertainty,
    };
  }
}

export function listCostRecords(storage: StorageHandle, limit = 100): CostRecord[] {
  const rows = storage.queryPaged("cost_records", {
    whereSql: "project_id = ?",
    params: [storage.projectId],
    orderBy: "created_at DESC",
    limit,
  });
  return rows.items.map((r) => ({
    id: String(r.id),
    projectId: String(r.project_id),
    taskId: r.task_id ? String(r.task_id) : null,
    experimentId: r.experiment_id ? String(r.experiment_id) : null,
    agentId: r.agent_id ? String(r.agent_id) : null,
    host: r.host ? String(r.host) : null,
    model: r.model ? String(r.model) : null,
    calls: Number(r.calls ?? 0),
    tokensInput: Number(r.tokens_in ?? 0),
    tokensOutput: Number(r.tokens_out ?? 0),
    amountUsd: r.amount_usd === null || r.amount_usd === undefined ? null : Number(r.amount_usd),
    certainty: String(r.certainty) as CostCertainty,
    reservedCalls: Number(r.reserved_calls ?? 0),
    reservedUsd: r.reserved_usd === null || r.reserved_usd === undefined ? null : Number(r.reserved_usd),
    createdAt: String(r.created_at),
    settledAt: r.settled_at ? String(r.settled_at) : null,
  }));
}
