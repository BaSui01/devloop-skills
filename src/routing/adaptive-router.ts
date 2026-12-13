import { loadConfig } from "../core/config.js";
import type { HostId } from "../core/types.js";
import { nowIso, stableHash } from "../core/utils.js";
import { HostAdapterRegistry } from "../host-adapters/registry.js";
import { terms } from "../knowledge/rank.js";
import { loadRuntimeCheckpoint, saveRuntimeCheckpoint } from "../runtime/queue.js";
import type { StorageHandle } from "../storage/store.js";

export interface RoutingRequest {
  taskId?: string | null;
  goal: string;
  scope?: string[];
  preferredHost?: HostId;
  candidateModels?: string[];
  teamMode?: "single" | "auto" | "adaptive";
  unavailableModels?: string[];
  unavailableHosts?: string[];
  explorationEpsilon?: number;
}

export interface RouteDecision {
  host: HostId;
  model: string | null;
  team: "single" | "auto";
  roles: Array<{ role: string; host: HostId; readOnly: boolean; scope: string[] }>;
  contextBudgetBytes: number;
  maxModelCalls: number;
  reviewIntensity: "light" | "standard" | "strict";
  testScope: "targeted" | "affected" | "full";
  recoveryStrategy: "retry_once" | "diagnose_and_reroute" | "fail_fast_rollback";
  reasoning: string[];
  explorationApplied: boolean;
  coldStartFallback: boolean;
}

interface HistoricalBucket {
  host: string;
  model: string | null;
  team: boolean;
  attempts: number;
  wins: number;
  reworks: number;
  totalCalls: number;
  totalDurationMs: number;
  avgCostUsd: number | null;
}

export class AdaptiveRouter {
  private readonly hostRegistry = new HostAdapterRegistry();

  decideRoute(storage: StorageHandle, req: RoutingRequest): RouteDecision {
    // 1. Preserve pinned strategy on task resumption unless selected host/model became unavailable
    if (req.taskId) {
      const pinned = loadRuntimeCheckpoint<Record<string, unknown>>(storage, "routing", req.taskId) as RouteDecision | null;
      if (
        pinned &&
        !(req.unavailableHosts ?? []).includes(pinned.host) &&
        (!pinned.model || !(req.unavailableModels ?? []).includes(pinned.model))
      ) {
        return {
          ...pinned,
          reasoning: [...pinned.reasoning, "Preserved pinned strategy on task resume"],
        };
      }
    }

    const cfg = loadConfig(storage.projectRoot).config;
    const scope = req.scope?.length ? req.scope : ["."];
    const goalText = [req.goal, ...scope].join(" ");
    const complexity = this.classifyComplexity(goalText, scope);
    const unavailableHosts = new Set(req.unavailableHosts ?? []);
    const unavailableModels = new Set(req.unavailableModels ?? []);

    // Probe real host availability
    const probeReport = this.hostRegistry.compatibilityReport(storage.projectRoot, storage);
    const availableHostIds = probeReport.hosts
      .filter((h) => h.available && !unavailableHosts.has(h.id))
      .map((h) => h.id);

    const candidateHosts: HostId[] = req.preferredHost && !unavailableHosts.has(req.preferredHost)
      ? [req.preferredHost]
      : availableHostIds.length
        ? availableHostIds
        : ["devloop-cli"];

    // Query full SQLite task history (no 50-item cap!)
    const queryTerms = new Set(terms(req.goal));
    const historyRows = storage.db
      .prepare(
        "SELECT goal, phase, scope_json, usage_json, feedback_json, started_at, ended_at FROM tasks WHERE project_id = ? AND phase IN ('completed','cancelled')"
      )
      .all(storage.projectId);

    const similar = historyRows.filter((r) => {
      const rowScope = JSON.parse(String(r.scope_json ?? '["."]')) as string[];
      const scopeMatch = rowScope.some((s) => scope.includes(s) || scope.includes(".") || s === ".");
      const goalMatch = !queryTerms.size || terms(String(r.goal)).some((t) => queryTerms.has(t));
      return scopeMatch && goalMatch;
    });

    const buckets = new Map<string, HistoricalBucket>();
    for (const r of similar) {
      const usage = r.usage_json ? JSON.parse(String(r.usage_json)) : {};
      const fb = r.feedback_json ? JSON.parse(String(r.feedback_json)) : {};
      const host = String(fb.host ?? usage.events?.[0]?.host ?? candidateHosts[0]);
      const model = fb.model ?? usage.requestedModel ?? null;
      const team = Object.keys(usage.byRole ?? {}).length > 1;
      const key = `${host}|${model ?? ""}|${team ? "team" : "solo"}`;

      const bucket = buckets.get(key) ?? {
        host,
        model,
        team,
        attempts: 0,
        wins: 0,
        reworks: 0,
        totalCalls: 0,
        totalDurationMs: 0,
        avgCostUsd: null,
      };
      bucket.attempts += 1;
      if (String(r.phase) === "completed" && !fb.regression && !fb.falseCompletion) bucket.wins += 1;
      if (fb.corrected) bucket.reworks += 1;
      bucket.totalCalls += Number(usage.calls ?? 1);
      if (r.started_at && r.ended_at) {
        bucket.totalDurationMs += Math.max(0, Date.parse(String(r.ended_at)) - Date.parse(String(r.started_at)));
      }
      buckets.set(key, bucket);
    }

    const totalSamples = [...buckets.values()].reduce((s, b) => s + b.attempts, 0);
    const coldStartFallback = totalSamples < 2;
    const reasoning: string[] = [];

    // Filter eligible arms that are currently available
    const eligibleBuckets = [...buckets.values()].filter(
      (b) =>
        candidateHosts.includes(b.host as HostId) &&
        (!b.model || !unavailableModels.has(b.model))
    );

    let chosenHost: HostId = candidateHosts[0];
    let chosenModel: string | null = (req.candidateModels ?? []).find((m) => !unavailableModels.has(m)) ?? null;
    let useTeam = req.teamMode === "auto";
    let explorationApplied = false;

    if (!coldStartFallback && eligibleBuckets.length > 0) {
      // UCB1 scoring balancing exploitation (success rate - rework - latency/cost) & exploration
      const scored = eligibleBuckets.map((b) => {
        const winRate = b.wins / b.attempts;
        const reworkPenalty = (b.reworks / b.attempts) * 0.35;
        const callPenalty = (b.totalCalls / b.attempts) * 0.02;
        const explorationBonus = Math.sqrt((1.5 * Math.log(totalSamples + 1)) / b.attempts);
        return {
          bucket: b,
          exploitScore: winRate - reworkPenalty - callPenalty,
          ucbScore: winRate - reworkPenalty - callPenalty + explorationBonus * 0.2,
        };
      });

      scored.sort((a, b) => b.ucbScore - a.ucbScore);

      // Epsilon-greedy exploration if multiple candidate models exist and one hasn't been tried
      const untriedModel = (req.candidateModels ?? []).find(
        (m) => !unavailableModels.has(m) && !eligibleBuckets.some((b) => b.model === m)
      );
      const eps = req.explorationEpsilon ?? 0.15;
      const hashFloat = (parseInt(stableHash(req.goal).slice(0, 8), 16) % 100) / 100;

      if (untriedModel && hashFloat < eps) {
        chosenModel = untriedModel;
        explorationApplied = true;
        reasoning.push(`Exploration selected untried allowed model "${untriedModel}"`);
      } else {
        const best = scored[0].bucket;
        chosenHost = best.host as HostId;
        if (req.candidateModels?.length) {
          chosenModel = best.model && req.candidateModels.includes(best.model) ? best.model : chosenModel;
        } else {
          chosenModel = best.model;
        }
        if (req.teamMode === "adaptive") useTeam = best.team;
        reasoning.push(
          `Exploitation selected host=${chosenHost}, model=${chosenModel ?? "default"}, team=${useTeam} (${best.wins}/${best.attempts} wins)`
        );
      }
    } else {
      reasoning.push(`Cold-start fallback active (samples=${totalSamples}); using conservative single-agent route`);
      if (req.teamMode === "auto" || (req.teamMode === "adaptive" && complexity === "high")) {
        useTeam = req.teamMode === "auto";
      }
    }

    const roles = this.buildNonConflictingRoleAssignments(goalText, scope, chosenHost, useTeam);
    const decision: RouteDecision = {
      host: chosenHost,
      model: chosenModel,
      team: useTeam ? "auto" : "single",
      roles,
      contextBudgetBytes:
        complexity === "high" ? 8000 : complexity === "low" ? 1500 : cfg.learning.contextMaxTokens,
      maxModelCalls: useTeam ? Math.min(cfg.budget.perTaskMaxCalls ?? 12, roles.length * 3) : 6,
      reviewIntensity: complexity === "high" ? "strict" : complexity === "low" ? "light" : "standard",
      testScope: complexity === "high" ? "full" : complexity === "medium" ? "affected" : "targeted",
      recoveryStrategy: complexity === "high" ? "fail_fast_rollback" : "diagnose_and_reroute",
      reasoning,
      explorationApplied,
      coldStartFallback,
    };

    if (req.taskId) {
      saveRuntimeCheckpoint(storage, "routing", req.taskId, decision as unknown as Record<string, unknown>);
    }

    return decision;
  }

  // Handle mid-flight model/host outage by failing over to next healthy permitted option (E13)
  failoverRoute(
    storage: StorageHandle,
    current: RouteDecision,
    failed: { host?: string; model?: string; reason: string },
    req: RoutingRequest
  ): RouteDecision {
    const unavailableHosts = [...(req.unavailableHosts ?? []), ...(failed.host ? [failed.host] : [])];
    const unavailableModels = [...(req.unavailableModels ?? []), ...(failed.model ? [failed.model] : [])];
    const next = this.decideRoute(storage, {
      ...req,
      taskId: undefined, // Force fresh route avoiding failed target
      preferredHost: undefined,
      unavailableHosts,
      unavailableModels,
    });
    next.reasoning.unshift(`Failover triggered after ${failed.reason}`);
    if (req.taskId) {
      saveRuntimeCheckpoint(storage, "routing", req.taskId, next as unknown as Record<string, unknown>);
    }
    return next;
  }

  private classifyComplexity(text: string, scope: string[]): "low" | "medium" | "high" {
    if (
      /架构|迁移|跨模块|重构|安全|权限|并发|事务|database|migration|architecture|security|refactor|schema/i.test(text) ||
      scope.length > 3
    ) {
      return "high";
    }
    if (/文案|typo|comment|readme|copywriting|doc/i.test(text)) {
      return "low";
    }
    return "medium";
  }

  // Assign non-overlapping write scopes across parallel roles to prevent file ownership collisions.
  private buildNonConflictingRoleAssignments(
    text: string,
    scope: string[],
    host: HostId,
    useTeam: boolean
  ): RouteDecision["roles"] {
    if (!useTeam) {
      return [{ role: "implementer", host, readOnly: false, scope }];
    }
    const isUi = /前端|页面|组件|样式|ui|react|css|dashboard|frontend/i.test(text);
    const isApi = /后端|接口|数据库|服务|api|backend|storage|sqlite|server/i.test(text);
    const roles: RouteDecision["roles"] = [{ role: "researcher", host, readOnly: true, scope }];
    if (isApi && isUi) {
      roles.push({ role: "architect", host, readOnly: true, scope });
      roles.push({
        role: "backend-developer",
        host,
        readOnly: false,
        scope: scope.filter((s) => !/ui|frontend|dashboard|css/i.test(s)),
      });
      roles.push({
        role: "frontend-developer",
        host,
        readOnly: false,
        scope: scope.filter((s) => /ui|frontend|dashboard|css/i.test(s)),
      });
    } else if (isUi) {
      roles.push({ role: "designer", host, readOnly: true, scope });
      roles.push({ role: "frontend-developer", host, readOnly: false, scope });
      roles.push({ role: "browser-verifier", host, readOnly: true, scope });
    } else if (isApi) {
      roles.push({ role: "backend-developer", host, readOnly: false, scope });
    } else {
      roles.push({ role: "implementer", host, readOnly: false, scope });
    }
    roles.push({ role: "reviewer", host, readOnly: true, scope });
    return roles.map((r) => ({ ...r, scope: r.scope.length ? r.scope : scope }));
  }

  detectScopeConflicts(assignments: Array<{ role: string; readOnly: boolean; scope: string[] }>): string[] {
    const conflicts: string[] = [];
    const writers = assignments.filter((a) => !a.readOnly);
    for (let i = 0; i < writers.length; i++) {
      for (let j = i + 1; j < writers.length; j++) {
        for (const s1 of writers[i].scope) {
          for (const s2 of writers[j].scope) {
            if (s1 === s2 || s1 === "." || s2 === "." || s1.startsWith(s2 + "/") || s2.startsWith(s1 + "/")) {
              conflicts.push(`Write scope overlap between ${writers[i].role} (${s1}) and ${writers[j].role} (${s2})`);
            }
          }
        }
      }
    }
    return conflicts;
  }
}

export function listRoutingSummary(storage: StorageHandle) {
  const rows = storage.db
    .prepare("SELECT id, goal, phase, usage_json, feedback_json FROM tasks WHERE project_id = ? ORDER BY started_at DESC LIMIT 200")
    .all(storage.projectId);
  return {
    totalEvaluatedTasks: rows.length,
    withTeamUsage: rows.filter((r) => {
      const u = r.usage_json ? JSON.parse(String(r.usage_json)) : {};
      return Object.keys(u.byRole ?? {}).length > 1;
    }).length,
  };
}
