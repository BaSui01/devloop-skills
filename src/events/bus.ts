import { appendFileSync, existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import type { DevLoopEvent, EventType, HostId, TrustLevel } from "../core/types.js";
import { ensureDir, newId, nowIso, redactSensitive, stableHash } from "../core/utils.js";
import { openStorage, type StorageHandle } from "../storage/store.js";

export interface EmitEventInput {
  type: EventType;
  projectId?: string;
  taskId?: string | null;
  sessionId?: string | null;
  agentId?: string | null;
  host?: HostId | string;
  timestamp?: string;
  causationId?: string | null;
  correlationId?: string | null;
  trustLevel?: TrustLevel;
  dedupKey?: string;
  payload?: Record<string, unknown>;
}

type EventListener = (event: DevLoopEvent) => void;
const listeners = new Set<EventListener>();

export function subscribeEvents(listener: EventListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function sanitizePayload(payload: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (typeof v === "string") {
      clean[k] = redactSensitive(v).slice(0, 4000);
    } else if (Array.isArray(v)) {
      clean[k] = v.slice(0, 200).map((item) => (typeof item === "string" ? redactSensitive(item).slice(0, 1000) : item));
    } else if (v && typeof v === "object") {
      clean[k] = sanitizePayload(v as Record<string, unknown>);
    } else {
      clean[k] = v;
    }
  }
  return clean;
}

export function buildEvent(projectId: string, input: EmitEventInput): DevLoopEvent {
  const timestamp = input.timestamp ?? nowIso();
  const payload = sanitizePayload(input.payload ?? {});
  const dedupKey =
    input.dedupKey ??
    stableHash({
      type: input.type,
      projectId,
      taskId: input.taskId ?? null,
      sessionId: input.sessionId ?? null,
      agentId: input.agentId ?? null,
      timestamp,
      payload,
    });
  return {
    id: newId(),
    type: input.type,
    timestamp,
    projectId,
    taskId: input.taskId ?? null,
    sessionId: input.sessionId ?? null,
    agentId: input.agentId ?? null,
    host: input.host ?? "devloop-cli",
    causationId: input.causationId ?? null,
    correlationId: input.correlationId ?? null,
    trustLevel: input.trustLevel ?? "devloop-observed",
    schemaVersion: 1,
    dedupKey,
    payload,
  };
}

export function recordEventInStorage(storage: StorageHandle, input: EmitEventInput): {
  event: DevLoopEvent;
  inserted: boolean;
} {
  const event = buildEvent(input.projectId ?? storage.projectId, input);
  let inserted = false;
  storage.transaction((db) => {
    const res = db
      .prepare(
        `INSERT OR IGNORE INTO task_events(
          id, project_id, task_id, session_id, agent_id, host, type, timestamp,
          causation_id, correlation_id, trust_level, schema_version, dedup_key, payload_json, archived
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)`
      )
      .run(
        event.id,
        event.projectId,
        event.taskId,
        event.sessionId,
        event.agentId,
        event.host,
        event.type,
        event.timestamp,
        event.causationId,
        event.correlationId,
        event.trustLevel,
        event.schemaVersion,
        event.dedupKey,
        JSON.stringify(event.payload)
      );
    inserted = Number(res.changes) > 0;
    if (inserted) {
      const seqRow = db.prepare("SELECT seq FROM task_events WHERE id = ?").get(event.id);
      if (seqRow) event.seq = Number(seqRow.seq);
    }
  });
  if (inserted) {
    for (const fn of listeners) {
      try {
        fn(event);
      } catch {
        // Listener error never aborts event persistence
      }
    }
  }
  return { event, inserted };
}

export function bufferOfflineEvent(projectRoot: string, input: EmitEventInput): string {
  const dir = ensureDir(join(projectRoot, ".agents", "state"), 0o700);
  const bufferPath = join(dir, "event-buffer.jsonl");
  appendFileSync(bufferPath, JSON.stringify({ ...input, bufferedAt: nowIso() }) + "\n", { mode: 0o600 });
  return bufferPath;
}

export function emitEventSafe(projectRoot: string, input: EmitEventInput): {
  persisted: boolean;
  buffered: boolean;
  inserted: boolean;
  event?: DevLoopEvent;
} {
  let handle: StorageHandle | null = null;
  try {
    handle = openStorage(projectRoot);
    const res = recordEventInStorage(handle, input);
    return { persisted: true, buffered: false, inserted: res.inserted, event: res.event };
  } catch {
    bufferOfflineEvent(projectRoot, input);
    return { persisted: false, buffered: true, inserted: false };
  } finally {
    handle?.close();
  }
}

export function replayBufferedEvents(projectRoot: string): {
  replayed: number;
  deduplicated: number;
  failed: number;
} {
  const bufferPath = join(projectRoot, ".agents", "state", "event-buffer.jsonl");
  if (!existsSync(bufferPath)) return { replayed: 0, deduplicated: 0, failed: 0 };
  const lines = readFileSync(bufferPath, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!lines.length) {
    unlinkSync(bufferPath);
    return { replayed: 0, deduplicated: 0, failed: 0 };
  }

  // Sort out-of-order buffered events chronologically before replay.
  const parsed: EmitEventInput[] = [];
  const corruptLines: string[] = [];
  for (const line of lines) {
    try {
      parsed.push(JSON.parse(line) as EmitEventInput);
    } catch {
      corruptLines.push(line);
    }
  }
  parsed.sort((a, b) => Date.parse(a.timestamp ?? "") - Date.parse(b.timestamp ?? ""));

  let replayed = 0;
  let deduplicated = 0;
  const handle = openStorage(projectRoot);
  try {
    for (const ev of parsed) {
      const { inserted } = recordEventInStorage(handle, ev);
      if (inserted) replayed += 1;
      else deduplicated += 1;
    }
  } finally {
    handle.close();
  }
  if (corruptLines.length > 0) {
    appendFileSync(
      join(projectRoot, ".agents", "state", "event-buffer.corrupt.jsonl"),
      corruptLines.join("\n") + "\n",
      { mode: 0o600 }
    );
  }
  unlinkSync(bufferPath);
  return { replayed, deduplicated, failed: corruptLines.length };
}

export function listEvents(
  storage: StorageHandle,
  options: {
    projectId?: string;
    taskId?: string;
    type?: string;
    since?: string;
    until?: string;
    limit?: number;
    offset?: number;
    order?: "asc" | "desc";
  } = {}
): { items: DevLoopEvent[]; total: number; hasMore: boolean } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (options.projectId) {
    clauses.push("project_id = ?");
    params.push(options.projectId);
  }
  if (options.taskId) {
    clauses.push("task_id = ?");
    params.push(options.taskId);
  }
  if (options.type) {
    clauses.push("type = ?");
    params.push(options.type);
  }
  if (options.since) {
    clauses.push("timestamp >= ?");
    params.push(options.since);
  }
  if (options.until) {
    clauses.push("timestamp <= ?");
    params.push(options.until);
  }
  const orderBy = `timestamp ${options.order === "asc" ? "ASC" : "DESC"}, seq ${options.order === "asc" ? "ASC" : "DESC"}`;
  const paged = storage.queryPaged("task_events", {
    whereSql: clauses.join(" AND ") || undefined,
    params,
    orderBy,
    limit: options.limit ?? 50,
    offset: options.offset ?? 0,
  });
  const items: DevLoopEvent[] = paged.items.map((r) => ({
    seq: Number(r.seq),
    id: String(r.id),
    type: String(r.type) as EventType,
    timestamp: String(r.timestamp),
    projectId: String(r.project_id),
    taskId: r.task_id ? String(r.task_id) : null,
    sessionId: r.session_id ? String(r.session_id) : null,
    agentId: r.agent_id ? String(r.agent_id) : null,
    host: String(r.host),
    causationId: r.causation_id ? String(r.causation_id) : null,
    correlationId: r.correlation_id ? String(r.correlation_id) : null,
    trustLevel: String(r.trust_level) as TrustLevel,
    schemaVersion: Number(r.schema_version),
    dedupKey: String(r.dedup_key),
    payload: JSON.parse(String(r.payload_json ?? "{}")),
  }));
  return { items, total: paged.total, hasMore: paged.hasMore };
}
