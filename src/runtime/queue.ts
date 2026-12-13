import { newId, nowIso, stableHash } from "../core/utils.js";
import { recordEventInStorage } from "../events/bus.js";
import { DEVLOOP_VERSION, type ExecutionMode, type QueueTaskStatus } from "../core/types.js";
import type { StorageHandle } from "../storage/store.js";

export interface EnqueueTaskInput {
  goal: string;
  mode?: ExecutionMode;
  priority?: number;
  budget?: number;
  maxRetries?: number;
  scope?: string[];
  criteria?: string[];
  required?: string[];
  idempotencyKey?: string;
  trigger?: string;
  payload?: Record<string, unknown>;
}

export interface QueuedTaskRecord {
  id: string;
  taskId: string;
  projectId: string;
  status: QueueTaskStatus;
  priority: number;
  retryCount: number;
  maxRetries: number;
  nextRunAt: string;
  goal: string;
  mode: ExecutionMode;
  budget: number;
  attempts: number;
  scope: string[];
  criteria: string[];
  payload: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface LeaseResult {
  acquired: boolean;
  leaseKey: string;
  holderId: string;
  expiresAt: string;
}

export function saveRuntimeCheckpoint(
  storage: StorageHandle,
  component: string,
  entityId: string,
  state: Record<string, unknown>
): void {
  const checksum = stableHash(state);
  const now = nowIso();
  storage.transaction((db) => {
    db.prepare(`
      INSERT INTO runtime_checkpoints(id, project_id, component, entity_id, state_json, checksum, updated_at)
      VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(project_id, component, entity_id) DO UPDATE SET
        state_json = excluded.state_json,
        checksum = excluded.checksum,
        updated_at = excluded.updated_at
    `).run(newId(), storage.projectId, component, entityId, JSON.stringify(state), checksum, now);
  });
}

export function loadRuntimeCheckpoint<T extends Record<string, unknown>>(
  storage: StorageHandle,
  component: string,
  entityId: string
): T | null {
  const row = storage.db
    .prepare("SELECT state_json, checksum FROM runtime_checkpoints WHERE project_id = ? AND component = ? AND entity_id = ?")
    .get(storage.projectId, component, entityId);
  if (!row) return null;
  const parsed = JSON.parse(String(row.state_json ?? "{}")) as T;
  if (stableHash(parsed) !== String(row.checksum)) {
    throw new Error(`Checkpoint corruption detected for ${component}/${entityId}`);
  }
  return parsed;
}

// Distributed-safe local lease using SQLite IMMEDIATE transaction + expiration reclamation.
export function acquireLease(
  storage: StorageHandle,
  leaseKey: string,
  holderId: string,
  ttlMs = 30_000
): LeaseResult {
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlMs).toISOString();
  let acquired = false;

  storage.transaction((db) => {
    const existing = db
      .prepare("SELECT holder_id, holder_pid, expires_at FROM job_leases WHERE lease_key = ?")
      .get(leaseKey);
    if (existing) {
      const expired = Date.parse(String(existing.expires_at)) <= nowMs;
      const sameHolder = String(existing.holder_id) === holderId;
      if (!expired && !sameHolder) {
        acquired = false;
        return;
      }
      db.prepare(
        "UPDATE job_leases SET holder_pid = ?, holder_id = ?, heartbeat_at = ?, expires_at = ? WHERE lease_key = ?"
      ).run(process.pid, holderId, now, expiresAt, leaseKey);
      acquired = true;
      return;
    }
    db.prepare(
      "INSERT INTO job_leases(lease_key, holder_pid, holder_id, acquired_at, heartbeat_at, expires_at) VALUES(?,?,?,?,?,?)"
    ).run(leaseKey, process.pid, holderId, now, now, expiresAt);
    acquired = true;
  });

  return { acquired, leaseKey, holderId, expiresAt };
}

export function renewLease(storage: StorageHandle, leaseKey: string, holderId: string, ttlMs = 30_000): boolean {
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlMs).toISOString();
  let ok = false;
  storage.transaction((db) => {
    const res = db
      .prepare("UPDATE job_leases SET heartbeat_at = ?, expires_at = ? WHERE lease_key = ? AND holder_id = ?")
      .run(now, expiresAt, leaseKey, holderId);
    ok = Number(res.changes) > 0;
  });
  return ok;
}

export function releaseLease(storage: StorageHandle, leaseKey: string, holderId?: string): boolean {
  let ok = false;
  storage.transaction((db) => {
    const res = holderId
      ? db.prepare("DELETE FROM job_leases WHERE lease_key = ? AND holder_id = ?").run(leaseKey, holderId)
      : db.prepare("DELETE FROM job_leases WHERE lease_key = ?").run(leaseKey);
    ok = Number(res.changes) > 0;
  });
  return ok;
}

export function reclaimExpiredLeases(storage: StorageHandle): number {
  const now = nowIso();
  let reclaimed = 0;
  storage.transaction((db) => {
    // Only reclaim leases belonging to this project's scheduler or tasks
    const projectLeases = db
      .prepare(`
        SELECT jl.lease_key
        FROM job_leases jl
        LEFT JOIN task_queue tq ON ('task:' || tq.task_id) = jl.lease_key
        WHERE jl.expires_at <= ?
          AND (jl.lease_key = ? OR tq.project_id = ?)
      `)
      .all(now, `scheduler:${storage.projectId}`, storage.projectId);
    for (const l of projectLeases) {
      reclaimed += Number(db.prepare("DELETE FROM job_leases WHERE lease_key = ?").run(String(l.lease_key)).changes);
    }

    // Reclaim any leased/running task in THIS project whose lease is absent or expired
    const staleQueue = db
      .prepare(`
        SELECT q.task_id, q.retry_count, q.max_retries
        FROM task_queue q
        LEFT JOIN job_leases jl ON jl.lease_key = ('task:' || q.task_id)
        WHERE q.project_id = ?
          AND q.status IN ('leased','running')
          AND (jl.lease_key IS NULL OR jl.expires_at <= ?)
      `)
      .all(storage.projectId, now);

    for (const q of staleQueue) {
      const taskId = String(q.task_id);
      const retryCount = Number(q.retry_count ?? 0);
      const maxRetries = Number(q.max_retries ?? 3);
      if (retryCount >= maxRetries) {
        moveToDeadLetterInTx(db, storage.projectId, taskId, "Lease expired after max retries", retryCount);
      } else {
        db.prepare("UPDATE task_queue SET status = 'retrying', retry_count = retry_count + 1, updated_at = ? WHERE task_id = ?")
          .run(now, taskId);
        db.prepare("UPDATE tasks SET queue_status = 'retrying', updated_at = ? WHERE id = ?").run(now, taskId);
      }
    }
  });
  return reclaimed;
}

function moveToDeadLetterInTx(
  db: StorageHandle["db"],
  projectId: string,
  taskId: string,
  reason: string,
  attempts: number
): void {
  const now = nowIso();
  const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(taskId) ?? {};
  db.prepare("UPDATE task_queue SET status = 'dead-letter', updated_at = ? WHERE task_id = ?").run(now, taskId);
  db.prepare("UPDATE tasks SET queue_status = 'dead-letter', reason = ?, updated_at = ? WHERE id = ?").run(reason, now, taskId);
  db.prepare(
    "INSERT OR REPLACE INTO dead_letter_jobs(id, project_id, task_id, reason, attempts, payload_json, created_at) VALUES(?,?,?,?,?,?,?)"
  ).run(newId(), projectId, taskId, reason, attempts, JSON.stringify(task), now);
}

export class PersistentTaskQueue {
  enqueue(storage: StorageHandle, input: EnqueueTaskInput): {
    enqueued: boolean;
    deduplicated: boolean;
    taskId: string;
    queueId: string;
  } {
    const idempotencyKey =
      input.idempotencyKey ?? stableHash({ goal: input.goal, scope: input.scope ?? ["."], trigger: input.trigger ?? "manual" });
    const now = nowIso();
    const mode = input.mode ?? "autonomous";
    const phase = mode === "manual" || mode === "assisted" ? "awaiting-approval" : "working";
    const status: QueueTaskStatus = phase === "awaiting-approval" ? "waiting" : "pending";
    const priority = input.priority ?? 100;
    const budget = input.budget ?? 6;
    const maxRetries = input.maxRetries ?? 3;
    const scope = input.scope?.length ? input.scope : ["."];
    const criteria = input.criteria?.length ? input.criteria : [input.goal];
    const required = input.required ?? [];

    let outcome: { enqueued: boolean; deduplicated: boolean; taskId: string; queueId: string } | null = null;

    storage.transaction((db) => {
      const existing = db
        .prepare("SELECT id, task_id FROM task_queue WHERE project_id = ? AND idempotency_key = ? AND status NOT IN ('completed','cancelled','failed','dead-letter')")
        .get(storage.projectId, idempotencyKey);
      if (existing) {
        outcome = {
          enqueued: false,
          deduplicated: true,
          taskId: String(existing.task_id),
          queueId: String(existing.id),
        };
        return;
      }

      const taskId = newId();
      const queueId = newId();

      db.prepare(`
        INSERT INTO tasks(
          id, project_id, version, goal, mode, phase, queue_status, priority, budget, attempts,
          scope_json, criteria_json, required_json, evidence_json, artifacts_json, checks_json,
          diagnoses_json, timeline_json, usage_json, feedback_json, required_check, final_approval,
          reason, dedup_key, started_at, ended_at, updated_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        taskId,
        storage.projectId,
        DEVLOOP_VERSION,
        input.goal,
        mode,
        phase,
        status,
        priority,
        budget,
        0,
        JSON.stringify(scope),
        JSON.stringify(criteria),
        JSON.stringify(required),
        "[]",
        "[]",
        "[]",
        "[]",
        JSON.stringify([{ action: "enqueue", at: now, phase, attempt: 0 }]),
        null,
        null,
        null,
        0,
        null,
        idempotencyKey,
        now,
        null,
        now
      );

      db.prepare(`
        INSERT INTO task_queue(
          id, project_id, task_id, status, priority, retry_count, max_retries, next_run_at,
          payload_json, idempotency_key, created_at, updated_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        queueId,
        storage.projectId,
        taskId,
        status,
        priority,
        0,
        maxRetries,
        now,
        JSON.stringify({ trigger: input.trigger ?? "user", ...(input.payload ?? {}) }),
        idempotencyKey,
        now,
        now
      );

      outcome = { enqueued: true, deduplicated: false, taskId, queueId };
    });

    const finalOutcome = outcome!;
    if (finalOutcome.enqueued) {
      recordEventInStorage(storage, {
        type: "task.created",
        taskId: finalOutcome.taskId,
        payload: { goal: input.goal, mode, priority, trigger: input.trigger ?? "user" },
      });
    }

    return finalOutcome;
  }

  claimNext(
    storage: StorageHandle,
    workerId: string,
    ttlMs = 30_000
  ): QueuedTaskRecord | null {
    reclaimExpiredLeases(storage);
    const now = nowIso();
    let claimed: QueuedTaskRecord | null = null;

    storage.transaction((db) => {
      const candidate = db
        .prepare(`
          SELECT q.*, t.goal, t.mode, t.budget, t.attempts, t.scope_json, t.criteria_json
          FROM task_queue q
          JOIN tasks t ON t.id = q.task_id
          WHERE q.project_id = ?
            AND q.status IN ('pending', 'scheduled', 'retrying')
            AND q.next_run_at <= ?
          ORDER BY q.priority DESC, q.created_at ASC
          LIMIT 1
        `)
        .get(storage.projectId, now);
      if (!candidate) return;

      const taskId = String(candidate.task_id);
      const leaseKey = `task:${taskId}`;
      const existingLease = db.prepare("SELECT holder_id, expires_at FROM job_leases WHERE lease_key = ?").get(leaseKey);
      if (existingLease && Date.parse(String(existingLease.expires_at)) > Date.now()) {
        return;
      }

      const expiresAt = new Date(Date.now() + ttlMs).toISOString();
      db.prepare(
        "INSERT OR REPLACE INTO job_leases(lease_key, holder_pid, holder_id, acquired_at, heartbeat_at, expires_at) VALUES(?,?,?,?,?,?)"
      ).run(leaseKey, process.pid, workerId, now, now, expiresAt);

      db.prepare("UPDATE task_queue SET status = 'leased', updated_at = ? WHERE task_id = ?").run(now, taskId);
      db.prepare("UPDATE tasks SET queue_status = 'leased', updated_at = ? WHERE id = ?").run(now, taskId);

      claimed = {
        id: String(candidate.id),
        taskId,
        projectId: String(candidate.project_id),
        status: "leased",
        priority: Number(candidate.priority),
        retryCount: Number(candidate.retry_count),
        maxRetries: Number(candidate.max_retries),
        nextRunAt: String(candidate.next_run_at),
        goal: String(candidate.goal),
        mode: String(candidate.mode) as ExecutionMode,
        budget: Number(candidate.budget),
        attempts: Number(candidate.attempts),
        scope: JSON.parse(String(candidate.scope_json ?? '["."]')),
        criteria: JSON.parse(String(candidate.criteria_json ?? "[]")),
        payload: JSON.parse(String(candidate.payload_json ?? "{}")),
        createdAt: String(candidate.created_at),
        updatedAt: now,
      };
    });

    return claimed;
  }

  transitionStatus(
    storage: StorageHandle,
    taskId: string,
    status: QueueTaskStatus,
    details: { reason?: string; retryDelayMs?: number; workerId?: string } = {}
  ): void {
    const now = nowIso();
    storage.transaction((db) => {
      const q = db.prepare("SELECT retry_count, max_retries FROM task_queue WHERE task_id = ?").get(taskId);
      if (!q) return;

      if (status === "retrying") {
        const nextRetry = Number(q.retry_count ?? 0) + 1;
        const maxRetries = Number(q.max_retries ?? 3);
        if (nextRetry > maxRetries) {
          moveToDeadLetterInTx(db, storage.projectId, taskId, details.reason ?? "Max retries exceeded", nextRetry);
          db.prepare("DELETE FROM job_leases WHERE lease_key = ?").run(`task:${taskId}`);
          return;
        }
        const backoffMs = details.retryDelayMs ?? Math.min(300_000, 1000 * 2 ** nextRetry);
        const nextRunAt = new Date(Date.now() + backoffMs).toISOString();
        db.prepare(
          "UPDATE task_queue SET status = 'retrying', retry_count = ?, next_run_at = ?, updated_at = ? WHERE task_id = ?"
        ).run(nextRetry, nextRunAt, now, taskId);
      } else if (status === "dead-letter") {
        moveToDeadLetterInTx(db, storage.projectId, taskId, details.reason ?? "Moved to dead-letter", Number(q.retry_count ?? 0));
      } else {
        db.prepare("UPDATE task_queue SET status = ?, updated_at = ? WHERE task_id = ?").run(status, now, taskId);
      }

      const ended = ["completed", "failed", "cancelled", "dead-letter"].includes(status) ? now : null;
      const taskPhase =
        status === "completed"
          ? "completed"
          : status === "cancelled"
            ? "cancelled"
            : status === "retrying" || status === "failed"
              ? "diagnose"
              : undefined;

      if (taskPhase) {
        db.prepare(
          "UPDATE tasks SET queue_status = ?, phase = ?, reason = COALESCE(?, reason), ended_at = COALESCE(?, ended_at), updated_at = ? WHERE id = ?"
        ).run(status, taskPhase, details.reason ?? null, ended, now, taskId);
      } else {
        db.prepare(
          "UPDATE tasks SET queue_status = ?, reason = COALESCE(?, reason), ended_at = COALESCE(?, ended_at), updated_at = ? WHERE id = ?"
        ).run(status, details.reason ?? null, ended, now, taskId);
      }

      if (["completed", "failed", "cancelled", "dead-letter", "waiting", "blocked", "retrying"].includes(status)) {
        db.prepare("DELETE FROM job_leases WHERE lease_key = ?").run(`task:${taskId}`);
      }
    });
  }

  retryTask(storage: StorageHandle, taskId: string): boolean {
    const now = nowIso();
    let updated = false;
    storage.transaction((db) => {
      const res = db
        .prepare("UPDATE task_queue SET status = 'pending', next_run_at = ?, updated_at = ? WHERE task_id = ? AND status IN ('failed','blocked','retrying','dead-letter')")
        .run(now, now, taskId);
      if (Number(res.changes) > 0) {
        db.prepare("UPDATE tasks SET queue_status = 'pending', phase = 'working', updated_at = ? WHERE id = ?").run(now, taskId);
        updated = true;
      }
    });
    return updated;
  }

  cancelTask(storage: StorageHandle, taskId: string, reason = "Cancelled by user"): boolean {
    const now = nowIso();
    let updated = false;
    storage.transaction((db) => {
      const res = db
        .prepare("UPDATE task_queue SET status = 'cancelled', updated_at = ? WHERE task_id = ? AND status NOT IN ('completed','cancelled')")
        .run(now, taskId);
      if (Number(res.changes) > 0) {
        db.prepare("UPDATE tasks SET queue_status = 'cancelled', phase = 'cancelled', reason = ?, ended_at = ?, updated_at = ? WHERE id = ?")
          .run(reason, now, now, taskId);
        db.prepare("DELETE FROM job_leases WHERE lease_key = ?").run(`task:${taskId}`);
        updated = true;
      }
    });
    return updated;
  }

  list(storage: StorageHandle, options: { status?: string; limit?: number; offset?: number } = {}) {
    const clauses = ["project_id = ?"];
    const params: unknown[] = [storage.projectId];
    if (options.status) {
      clauses.push("status = ?");
      params.push(options.status);
    }
    return storage.queryPaged("task_queue", {
      whereSql: clauses.join(" AND "),
      params,
      orderBy: "priority DESC, created_at ASC",
      limit: options.limit ?? 50,
      offset: options.offset ?? 0,
    });
  }

  listDeadLetters(storage: StorageHandle, limit = 50) {
    return storage.queryPaged("dead_letter_jobs", {
      whereSql: "project_id = ?",
      params: [storage.projectId],
      orderBy: "created_at DESC",
      limit,
    });
  }
}
