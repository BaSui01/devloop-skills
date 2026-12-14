import { existsSync } from "node:fs";
import { join } from "node:path";
import { newId, nowIso, sha256, stableHash } from "../core/utils.js";
import { emitEventSafe, listEvents, recordEventInStorage } from "../events/bus.js";
import { openStorage, resolveProjectDbPath } from "./store.js";

export interface LegacyTaskJsonState {
  version: number;
  current: Record<string, unknown> | null;
  queue: Record<string, unknown>[];
  history: Record<string, unknown>[];
}

export function syncTaskStateToSqlite(projectRoot: string, state: LegacyTaskJsonState): void {
  const storage = openStorage(projectRoot, { importLegacy: false });
  const now = nowIso();
  try {
    const upsertTask = (t: Record<string, unknown>, queueStatus: string) => {
      const id = typeof t.id === "string" && t.id ? t.id : newId();
      storage.db
        .prepare(`
          INSERT INTO tasks(
            id, project_id, version, goal, mode, phase, queue_status, priority, budget, attempts,
            scope_json, criteria_json, required_json, evidence_json, artifacts_json, checks_json,
            diagnoses_json, timeline_json, usage_json, feedback_json, required_check, final_approval,
            reason, dedup_key, started_at, ended_at, updated_at
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET
            phase = excluded.phase,
            queue_status = excluded.queue_status,
            budget = excluded.budget,
            attempts = excluded.attempts,
            evidence_json = excluded.evidence_json,
            artifacts_json = excluded.artifacts_json,
            checks_json = excluded.checks_json,
            diagnoses_json = excluded.diagnoses_json,
            timeline_json = excluded.timeline_json,
            usage_json = excluded.usage_json,
            feedback_json = COALESCE(excluded.feedback_json, tasks.feedback_json),
            final_approval = excluded.final_approval,
            reason = excluded.reason,
            ended_at = excluded.ended_at,
            updated_at = excluded.updated_at
        `)
        .run(
          id,
          storage.projectId,
          String(t.version ?? "1.0.0"),
          String(t.goal ?? "task"),
          String(t.mode ?? "autonomous"),
          String(t.phase ?? "working"),
          queueStatus,
          100,
          Number(t.budget ?? 6),
          Number(t.attempts ?? 0),
          JSON.stringify(Array.isArray(t.scope) ? t.scope : ["."]),
          JSON.stringify(Array.isArray(t.criteria) ? t.criteria : []),
          JSON.stringify(Array.isArray(t.required) ? t.required : []),
          JSON.stringify(Array.isArray(t.evidence) ? t.evidence : []),
          JSON.stringify(Array.isArray(t.artifacts) ? t.artifacts : []),
          JSON.stringify(Array.isArray(t.checks) ? t.checks : []),
          JSON.stringify(Array.isArray(t.diagnoses) ? t.diagnoses : []),
          JSON.stringify(Array.isArray(t.timeline) ? t.timeline : []),
          t.usage ? JSON.stringify(t.usage) : null,
          t.feedback ? JSON.stringify(t.feedback) : null,
          typeof t.requiredCheck === "string" ? t.requiredCheck : null,
          t.finalApproval ? 1 : 0,
          typeof t.reason === "string" ? t.reason : null,
          null,
          typeof t.startedAt === "string" ? t.startedAt : now,
          typeof t.endedAt === "string" ? t.endedAt : null,
          now
        );
    };

    storage.transaction(() => {
      for (const h of state.history ?? []) {
        if (h && typeof h === "object") {
          const qs = h.phase === "completed" ? "completed" : h.phase === "cancelled" ? "cancelled" : "failed";
          upsertTask(h, qs);
        }
      }
      if (state.current && typeof state.current === "object") {
        const p = String(state.current.phase ?? "working");
        const qs =
          p === "completed"
            ? "completed"
            : p === "cancelled"
              ? "cancelled"
              : p === "diagnose"
                ? "retrying"
                : p === "awaiting-approval"
                  ? "waiting"
                  : "running";
        upsertTask(state.current, qs);
      }
      for (const q of state.queue ?? []) {
        if (q && typeof q === "object") {
          upsertTask(q, "pending");
          const tid = String(q.id);
          storage.db
            .prepare(
              "INSERT OR IGNORE INTO task_queue(id, project_id, task_id, status, priority, retry_count, max_retries, next_run_at, payload_json, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)"
            )
            .run(newId(), storage.projectId, tid, "pending", 100, 0, 3, now, JSON.stringify({ goal: q.goal }), now, now);
        }
      }
    });
  } finally {
    storage.close();
  }
}

export function readAllTasksFromSqlite(projectRoot: string): Record<string, unknown>[] {
  const dbPath = resolveProjectDbPath(projectRoot);
  if (!existsSync(dbPath) && !existsSync(join(projectRoot, ".agents", "state", "current-task.json"))) {
    return [];
  }
  const storage = openStorage(projectRoot);
  try {
    const rows = storage.db
      .prepare("SELECT * FROM tasks WHERE project_id = ? ORDER BY started_at ASC, rowid ASC")
      .all(storage.projectId);
    return rows.map((r) => ({
      id: String(r.id),
      version: String(r.version),
      goal: String(r.goal),
      mode: String(r.mode),
      phase: String(r.phase),
      budget: Number(r.budget),
      attempts: Number(r.attempts),
      scope: JSON.parse(String(r.scope_json ?? '["."]')),
      criteria: JSON.parse(String(r.criteria_json ?? "[]")),
      required: JSON.parse(String(r.required_json ?? "[]")),
      evidence: JSON.parse(String(r.evidence_json ?? "[]")),
      artifacts: JSON.parse(String(r.artifacts_json ?? "[]")),
      checks: JSON.parse(String(r.checks_json ?? "[]")),
      diagnoses: JSON.parse(String(r.diagnoses_json ?? "[]")),
      timeline: JSON.parse(String(r.timeline_json ?? "[]")),
      usage: r.usage_json ? JSON.parse(String(r.usage_json)) : undefined,
      feedback: r.feedback_json ? JSON.parse(String(r.feedback_json)) : undefined,
      requiredCheck: r.required_check ? String(r.required_check) : undefined,
      finalApproval: Number(r.final_approval) === 1,
      reason: r.reason ? String(r.reason) : undefined,
      startedAt: String(r.started_at),
      endedAt: r.ended_at ? String(r.ended_at) : undefined,
    }));
  } finally {
    storage.close();
  }
}

export function syncMemoryLedgerToSqlite(
  projectRoot: string,
  entries: Array<Record<string, unknown>>
): void {
  const storage = openStorage(projectRoot, { importLegacy: false });
  const now = nowIso();
  const retired = new Set(entries.map((e) => e.replaces).filter((v): v is string => typeof v === "string"));
  try {
    storage.transaction((db) => {
      for (const m of entries) {
        const id = String(m.id);
        const text = String(m.text ?? "");
        const kind = String(m.kind ?? "decision");
        const type =
          kind === "pitfall" ? "failure_pattern" : kind === "rule" ? "coding_convention" : "tech_decision";
        const status = m.archivedAt ? "archived" : retired.has(id) ? "retired" : "active";
        const createdAt = typeof m.at === "string" ? m.at : now;
        db.prepare(`
          INSERT INTO memories(
            id, project_id, is_global, type, legacy_kind, content, normalized_content, source, scope,
            applicable_conditions_json, inapplicable_conditions_json, confidence, use_count, success_count,
            failure_count, expires_at, version, supersedes_id, superseded_by_id, status, risk_level, origin,
            created_at, last_verified_at
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,0,0,NULL,1,?,NULL,?,?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET
            status = CASE
              WHEN memories.status IN ('quarantined','stale','retired') THEN memories.status
              ELSE excluded.status
            END,
            content = excluded.content,
            last_verified_at = excluded.last_verified_at
        `).run(
          id,
          storage.projectId,
          0,
          type,
          kind,
          text,
          text.normalize("NFKC").toLowerCase().replace(/[\s。！.!,，]+/g, ""),
          "memory.json",
          typeof m.module === "string" ? m.module : ".",
          "[]",
          "[]",
          0.8,
          typeof m.replaces === "string" ? m.replaces : null,
          status,
          "low",
          "user_goal",
          createdAt,
          now
        );
        for (const s of (Array.isArray(m.sources) ? m.sources : []) as Array<Record<string, unknown>>) {
          if (typeof s.path === "string" && typeof s.hash === "string") {
            db.prepare(
              "INSERT OR IGNORE INTO memory_sources(id, memory_id, path, hash, excerpt_hash, verified_at, stale) VALUES(?,?,?,?,?,?,0)"
            ).run(sha256(`${id}:${s.path}:${s.hash}`), id, s.path, s.hash, null, createdAt);
          }
        }
      }
    });
  } finally {
    storage.close();
  }
}

export function emitLifecycleEvent(
  projectRoot: string,
  input: Parameters<typeof emitEventSafe>[1]
) {
  return emitEventSafe(projectRoot, input);
}

export function recordExecutionTelemetry(
  projectRoot: string,
  telemetry: {
    taskId?: string | null;
    host: string;
    role?: string;
    model?: string | null;
    readOnly?: boolean;
    durationMs?: number;
    status: string;
    tokensIn?: number;
    tokensOut?: number;
    costUsd?: number | null;
    recommendedSkills?: string[];
    usedSkills?: string[];
    toolName?: string;
    toolOk?: boolean;
    exitCode?: number | null;
  }
): void {
  const storage = openStorage(projectRoot, { importLegacy: false });
  const now = nowIso();
  try {
    storage.transaction((db) => {
      const runId = newId();
      if (telemetry.role) {
        db.prepare(`
          INSERT INTO agent_runs(id, project_id, task_id, session_id, host, role, model, read_only, status, duration_ms, evidence_json, started_at, ended_at)
          VALUES(?,?,?,NULL,?,?,?,?,?,?,?,?,?)
        `).run(
          runId,
          storage.projectId,
          telemetry.taskId ?? null,
          telemetry.host,
          telemetry.role,
          telemetry.model ?? null,
          telemetry.readOnly ? 1 : 0,
          telemetry.status,
          telemetry.durationMs ?? null,
          "[]",
          now,
          now
        );
      }
      if (telemetry.model || telemetry.tokensIn || telemetry.tokensOut) {
        db.prepare(`
          INSERT INTO model_calls(id, project_id, task_id, agent_run_id, host, model, tokens_in, tokens_out, cost_usd, certainty, latency_ms, status, error_code, created_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,NULL,?)
        `).run(
          newId(),
          storage.projectId,
          telemetry.taskId ?? null,
          telemetry.role ? runId : null,
          telemetry.host,
          telemetry.model ?? "host-default",
          telemetry.tokensIn ?? 0,
          telemetry.tokensOut ?? 0,
          telemetry.costUsd ?? null,
          telemetry.costUsd != null ? "estimated" : "unconfirmed",
          telemetry.durationMs ?? null,
          telemetry.status,
          now
        );
      }
      if (telemetry.toolName) {
        db.prepare(`
          INSERT INTO tool_calls(id, project_id, task_id, agent_run_id, tool_name, target_scope, ok, exit_code, duration_ms, created_at)
          VALUES(?,?,?,?,?,?,?,?,?,?)
        `).run(
          newId(),
          storage.projectId,
          telemetry.taskId ?? null,
          telemetry.role ? runId : null,
          telemetry.toolName,
          null,
          telemetry.toolOk ? 1 : 0,
          telemetry.exitCode ?? null,
          telemetry.durationMs ?? null,
          now
        );
      }
      const outcome = telemetry.status === "completed" || telemetry.status === "ready" ? "success" : "failure";
      for (const sid of telemetry.recommendedSkills ?? []) {
        const actuallyUsed = (telemetry.usedSkills ?? []).includes(sid) ? 1 : 0;
        db.prepare(`
          INSERT INTO skill_usage(id, project_id, skill_id, task_id, recommended, loaded, actually_used, outcome, created_at)
          VALUES(?,?,?,?,1,?, ?,?,?)
        `).run(newId(), storage.projectId, sid, telemetry.taskId ?? null, actuallyUsed, actuallyUsed, outcome, now);
      }
      for (const sid of telemetry.usedSkills ?? []) {
        if ((telemetry.recommendedSkills ?? []).includes(sid)) continue;
        db.prepare(`
          INSERT INTO skill_usage(id, project_id, skill_id, task_id, recommended, loaded, actually_used, outcome, created_at)
          VALUES(?,?,?,?,0,1,1,?,?)
        `).run(newId(), storage.projectId, sid, telemetry.taskId ?? null, outcome, now);
      }
    });
  } finally {
    storage.close();
  }
}

export function withUnifiedEvolutionStore<T>(
  root: string,
  work: (store: {
    event: (kind: string, data: Record<string, unknown>, key?: string | null) => number;
    jobs: () => Record<string, unknown>[];
    reserve: (n: number, limit: number) => boolean;
    save: (job: Record<string, unknown>) => void;
    report: () => {
      day: string;
      calls: number;
      jobs: Record<string, unknown>[];
      events: Array<{ seq: number; key: string | null; kind: string; data: unknown; at: string }>;
    };
  }) => T
): T {
  const storage = openStorage(root);
  const day = () => new Date().toISOString().slice(0, 10);
  const scopeKey = `project:${storage.projectId}:daily`;

  // Ensure a legacy-compatible jobs table exists inside devloop.sqlite for seamless continuity
  storage.transaction((db) => {
    db.exec("CREATE TABLE IF NOT EXISTS legacy_jobs (key TEXT PRIMARY KEY, data TEXT);");
  });

  try {
    const spent = () => {
      const r = storage.db
        .prepare("SELECT spent_calls, reserved_calls FROM resource_budgets WHERE scope_key = ? AND period_key = ?")
        .get(scopeKey, day());
      return Number(r?.spent_calls ?? 0) + Number(r?.reserved_calls ?? 0);
    };
    const jobs = () =>
      storage.db
        .prepare("SELECT data FROM legacy_jobs ORDER BY rowid")
        .all()
        .map((r) => JSON.parse(String(r.data)));

    const event = (kind: string, data: Record<string, unknown>, key: string | null = null): number => {
      const mappedType =
        kind === "task"
          ? "task.completed"
          : kind === "regression-case"
            ? "regression.detected"
            : kind === "lesson"
              ? "evolution.completed"
              : kind === "promoted" || kind === "stable"
                ? "deployment.promoted"
                : kind === "rolled-back"
                  ? "deployment.rolledback"
                  : "evolution.started";
      const dedupKey = key ? `store:${key}` : `store:${stableHash({ kind, data, at: nowIso() })}`;
      const res = recordEventInStorage(storage, {
        type: mappedType,
        dedupKey,
        payload: { legacyKind: kind, ...data },
      });
      return res.inserted ? 1 : 0;
    };

    return work({
      event,
      jobs,
      reserve(n: number, limit: number): boolean {
        let ok = false;
        const now = nowIso();
        const today = day();
        storage.transaction((db) => {
          const r = db
            .prepare("SELECT spent_calls, reserved_calls FROM resource_budgets WHERE scope_key = ? AND period_key = ?")
            .get(scopeKey, today);
          const curSpent = Number(r?.spent_calls ?? 0) + Number(r?.reserved_calls ?? 0);
          if (curSpent + n > limit) {
            ok = false;
            return;
          }
          db.prepare(`
            INSERT INTO resource_budgets(scope_key, period_key, reserved_calls, spent_calls, reserved_tokens, spent_tokens, reserved_usd, spent_usd, updated_at)
            VALUES(?,?,0,?,0,0,0,0,?)
            ON CONFLICT(scope_key) DO UPDATE SET
              period_key = excluded.period_key,
              spent_calls = CASE WHEN resource_budgets.period_key = excluded.period_key THEN resource_budgets.spent_calls + excluded.spent_calls ELSE excluded.spent_calls END,
              updated_at = excluded.updated_at
          `).run(scopeKey, today, n, now);
          ok = true;
        });
        return ok;
      },
      save(job: Record<string, unknown>): void {
        storage.transaction((db) => {
          db.prepare("INSERT OR REPLACE INTO legacy_jobs(key, data) VALUES(?,?)").run(
            String(job.key),
            JSON.stringify(job)
          );
          if (job.kind === "policy") {
            db.prepare(
              "INSERT OR REPLACE INTO evolution_policies(id, project_id, parent_id, policy_json, train_gain, holdout_gain, accepted, seen_samples, created_at) VALUES(?,?,?,?,?,?,?,?,?)"
            ).run(
              String(job.key),
              storage.projectId,
              typeof job.parent === "string" ? job.parent : null,
              JSON.stringify(job.policy ?? {}),
              typeof job.trainGain === "number" ? job.trainGain : null,
              typeof job.holdoutGain === "number" ? job.holdoutGain : null,
              job.phase === "policy-updated" ? 1 : 0,
              Number(job.seen ?? 0),
              nowIso()
            );
          } else {
            db.prepare(
              "INSERT OR REPLACE INTO experiments(id, project_id, kind, target_id, key, state, baseline_digest, candidate_digest, workspace_path, summary_json, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"
            ).run(
              typeof job.id === "string" ? job.id : String(job.key),
              storage.projectId,
              job.target ? "source" : "skill",
              String(job.skill ?? job.target ?? "unknown"),
              String(job.key),
              String(job.phase ?? "proposed"),
              null,
              typeof job.digest === "string" ? job.digest : null,
              null,
              JSON.stringify(job),
              nowIso(),
              nowIso()
            );
          }
        });
        event(String(job.phase), {
          key: job.key,
          skill: job.skill,
          id: job.id,
          gain: job.gain,
        });
      },
      report() {
        const evList = listEvents(storage, { projectId: storage.projectId, limit: 30, order: "desc" }).items;
        const events = evList.map((e) => ({
          seq: e.seq ?? 0,
          key: e.dedupKey,
          kind: String(e.payload.legacyKind ?? e.type),
          data: e.payload,
          at: e.timestamp,
        }));
        return {
          day: day(),
          calls: spent(),
          jobs: jobs().slice(-30),
          events,
        };
      },
    });
  } finally {
    storage.close();
  }
}

export function recordTaskSkillAttribution(
  projectRoot: string,
  taskId: string,
  observedSkills: string[],
  recommendedSkills: string[] = []
): void {
  const storage = openStorage(projectRoot, { importLegacy: false });
  const now = nowIso();
  try {
    storage.transaction((db) => {
      const row = db
        .prepare("SELECT feedback_json FROM tasks WHERE id = ?")
        .get(taskId);
      if (!row) return;
      const existing = row.feedback_json
        ? (JSON.parse(String(row.feedback_json)) as Record<string, unknown>)
        : {};
      const priorSkills = Array.isArray(existing.skills)
        ? existing.skills.filter((s): s is string => typeof s === "string")
        : [];
      const mergedSkills = [...new Set([...priorSkills, ...observedSkills])];
      const nextFeedback = {
        ...existing,
        skills: mergedSkills,
        skillsObserved: [...new Set(observedSkills)],
        skillsRecommended: [...new Set(recommendedSkills)],
      };
      db.prepare("UPDATE tasks SET feedback_json = ?, updated_at = ? WHERE id = ?").run(
        JSON.stringify(nextFeedback),
        now,
        taskId
      );
    });
  } finally {
    storage.close();
  }
}
