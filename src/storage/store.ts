import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { loadConfig } from "../core/config.js";
import {
  ensureDir,
  nowIso,
  projectIdentifier,
  resolveDevloopHome,
} from "../core/utils.js";
import {
  initializeAndMigrateDatabase,
  type MigrationReport,
  verifySqliteIntegrity,
  writeExportBundle,
} from "./migrations.js";
import {
  openSqliteDatabase,
  runWithBusyRetry,
  type SqliteDatabase,
} from "./sqlite-adapter.js";

export interface StorageHandle {
  projectRoot: string;
  projectId: string;
  dbPath: string;
  db: SqliteDatabase;
  migration: MigrationReport;
  transaction<T>(fn: (db: SqliteDatabase) => T): T;
  queryPaged(
    table: string,
    options?: {
      whereSql?: string;
      params?: unknown[];
      orderBy?: string;
      limit?: number;
      offset?: number;
    }
  ): { items: Record<string, unknown>[]; total: number; limit: number; offset: number; hasMore: boolean };
  streamRows(
    sql: string,
    params?: unknown[]
  ): IterableIterator<Record<string, unknown>>;
  integrityCheck(): { ok: boolean; details: string[] };
  maintainRetention(options?: {
    archiveAfterDays?: number;
    maxEventsPerProject?: number;
    vacuumThresholdMb?: number;
  }): { archivedEvents: number; prunedEvents: number; vacuumed: boolean; dbSizeBytes: number };
  exportBundle(outputPath: string): { tables: number; rows: number; path: string };
  importBundle(bundle: { schemaVersion: number; tables: Record<string, Record<string, unknown>[]> }): {
    importedRows: number;
  };
  close(): void;
}

const ALLOWED_TABLES = new Set([
  "projects",
  "workspaces",
  "sessions",
  "hosts",
  "tasks",
  "task_attempts",
  "task_queue",
  "task_events",
  "events_archive",
  "agent_runs",
  "agent_messages_metadata",
  "model_calls",
  "tool_calls",
  "feedback",
  "diagnoses",
  "lessons",
  "memories",
  "memory_sources",
  "memory_feedback",
  "skills",
  "skill_versions",
  "skill_usage",
  "benchmark_cases",
  "regression_cases",
  "experiments",
  "experiment_trials",
  "evaluation_results",
  "evolution_goals",
  "evolution_decisions",
  "evolution_policies",
  "evolution_generations",
  "deployment_versions",
  "canary_results",
  "rollback_records",
  "resource_budgets",
  "cost_records",
  "audit_records",
  "runtime_checkpoints",
  "job_leases",
  "dead_letter_jobs",
  "version_lineage",
  "code_files",
  "code_nodes",
  "code_edges",
  "unresolved_refs",
  "object_members",
  "name_segment_vocab",
  "code_metadata",
]);

export function resolveProjectDbPath(projectRoot: string): string {
  return join(realpathSync(projectRoot), ".agents", "state", "devloop.sqlite");
}

/**
 * Open an existing project's SQLite database in strictly read-only mode
 * without creating `.agents/` or running write migrations.
 * Returns null if the database does not exist yet or is below v2 schema.
 */
export function openReadOnlyCodeDbIfReady(
  projectDir: string,
  options: { dbPath?: string } = {}
): {
  projectRoot: string;
  dbPath: string;
  db: SqliteDatabase;
  close(): void;
} | null {
  const projectRoot = realpathSync(projectDir);
  const dbPath = options.dbPath ? resolve(options.dbPath) : resolveProjectDbPath(projectRoot);
  if (!existsSync(dbPath)) return null;
  const db = openSqliteDatabase(dbPath, { readOnly: true });
  try {
    const row = db
      .prepare("SELECT MAX(version) AS v FROM schema_migrations")
      .get();
    if (Number(row?.v ?? 0) < 2) {
      db.close();
      return null;
    }
    return {
      projectRoot,
      dbPath,
      db,
      close: () => {
        try {
          db.close();
        } catch (err) {
          if (err instanceof Error && err.message.includes("not open")) return;
          throw err;
        }
      },
    };
  } catch (err) {
    try {
      db.close();
    } catch (closeErr) {
      void closeErr;
    }
    if (err instanceof Error && err.message.includes("no such table")) return null;
    throw err;
  }
}

export function resolveGlobalDbPath(devloopHome?: string): string {
  const home = resolveDevloopHome(devloopHome);
  ensureDir(join(home, "databases"), 0o700);
  return join(home, "databases", "global.sqlite");
}

export function openStorage(
  projectDir: string,
  options: {
    importLegacy?: boolean;
    injectMigrationFailureAt?: string;
    isGlobal?: boolean;
    devloopHome?: string;
    busyTimeoutMs?: number;
    dbPath?: string;
  } = {}
): StorageHandle {
  const projectRoot = options.isGlobal
    ? resolveDevloopHome(options.devloopHome)
    : realpathSync(projectDir);

  const dbPath = options.dbPath
    ? resolve(options.dbPath)
    : options.isGlobal
      ? resolveGlobalDbPath(options.devloopHome)
      : resolveProjectDbPath(projectRoot);

  if (options.dbPath) {
    mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
  } else if (options.isGlobal) {
    ensureDir(join(projectRoot, "databases"), 0o700);
    ensureDir(join(projectRoot, ".agents", "state", "backups"), 0o700);
  } else {
    mkdirSync(join(projectRoot, ".agents", "state"), { recursive: true, mode: 0o700 });
  }

  const projectId = options.isGlobal ? "global" : projectIdentifier(projectRoot);
  const migration = initializeAndMigrateDatabase(projectRoot, dbPath, {
    importLegacy: options.importLegacy,
    injectMigrationFailureAt: options.injectMigrationFailureAt,
    isGlobalDb: options.isGlobal,
  });

  const db = openSqliteDatabase(dbPath, { busyTimeoutMs: options.busyTimeoutMs ?? 8000 });

  let txDepth = 0;

  function transaction<T>(fn: (conn: SqliteDatabase) => T): T {
    if (txDepth > 0) {
      const sp = `sp_${txDepth}`;
      txDepth += 1;
      db.exec(`SAVEPOINT ${sp};`);
      try {
        const result = fn(db);
        db.exec(`RELEASE SAVEPOINT ${sp};`);
        return result;
      } catch (err) {
        try {
          db.exec(`ROLLBACK TO SAVEPOINT ${sp};`);
          db.exec(`RELEASE SAVEPOINT ${sp};`);
        } catch {
          // Ignore savepoint rollback failure
        }
        throw err;
      } finally {
        txDepth -= 1;
      }
    }

    return runWithBusyRetry(() => {
      txDepth += 1;
      db.exec("BEGIN IMMEDIATE;");
      try {
        const result = fn(db);
        db.exec("COMMIT;");
        return result;
      } catch (err) {
        try {
          db.exec("ROLLBACK;");
        } catch {
          // Ignore rollback failure
        }
        throw err;
      } finally {
        txDepth -= 1;
      }
    });
  }

  function queryPaged(
    table: string,
    opts: {
      whereSql?: string;
      params?: unknown[];
      orderBy?: string;
      limit?: number;
      offset?: number;
    } = {}
  ) {
    if (!ALLOWED_TABLES.has(table)) {
      throw new Error(`Unsupported query table: ${table}`);
    }
    const limit = Math.max(1, Math.min(1000, opts.limit ?? 50));
    const offset = Math.max(0, opts.offset ?? 0);
    const whereClause = opts.whereSql ? `WHERE ${opts.whereSql}` : "";
    const params = opts.params ?? [];
    const orderClause = opts.orderBy ? `ORDER BY ${opts.orderBy}` : "";
    const totalRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM ${table} ${whereClause}`)
      .get(...params);
    const total = Number(totalRow?.cnt ?? 0);
    const items = db
      .prepare(`SELECT * FROM ${table} ${whereClause} ${orderClause} LIMIT ? OFFSET ?`)
      .all(...params, limit, offset);
    return { items, total, limit, offset, hasMore: offset + items.length < total };
  }

  function streamRows(sql: string, params: unknown[] = []): IterableIterator<Record<string, unknown>> {
    return db.prepare(sql).iterate(...params);
  }

  function maintainRetention(opts?: {
    archiveAfterDays?: number;
    maxEventsPerProject?: number;
    vacuumThresholdMb?: number;
  }) {
    const cfg = options.isGlobal ? null : loadConfig(projectRoot, { devloopHome: options.devloopHome }).config;
    const archiveAfterDays = opts?.archiveAfterDays ?? cfg?.storage.archiveAfterDays ?? 30;
    const maxEvents = opts?.maxEventsPerProject ?? cfg?.storage.maxEventsPerProject ?? 200_000;
    const vacuumThresholdMb = opts?.vacuumThresholdMb ?? cfg?.storage.vacuumThresholdMb ?? 256;

    const cutoffIso = new Date(Date.now() - archiveAfterDays * 86_400_000).toISOString();
    let archivedEvents = 0;
    let prunedEvents = 0;

    transaction((conn) => {
      const oldRows = conn
        .prepare("SELECT seq, id, project_id, task_id, type, timestamp, payload_json FROM task_events WHERE timestamp < ? LIMIT 5000")
        .all(cutoffIso);
      const insertArc = conn.prepare(
        "INSERT OR IGNORE INTO events_archive(seq, id, project_id, task_id, type, timestamp, payload_json, archived_at) VALUES(?,?,?,?,?,?,?,?)"
      );
      const delEv = conn.prepare("DELETE FROM task_events WHERE seq = ?");
      const now = nowIso();
      for (const r of oldRows) {
        insertArc.run(r.seq, r.id, r.project_id, r.task_id, r.type, r.timestamp, r.payload_json, now);
        delEv.run(r.seq);
        archivedEvents += 1;
      }

      const cntRow = conn.prepare("SELECT COUNT(*) AS cnt FROM task_events WHERE project_id = ?").get(projectId);
      const total = Number(cntRow?.cnt ?? 0);
      if (total > maxEvents) {
        const excess = total - maxEvents;
        const overflowRows = conn
          .prepare("SELECT seq, id, project_id, task_id, type, timestamp, payload_json FROM task_events WHERE project_id = ? ORDER BY seq ASC LIMIT ?")
          .all(projectId, excess);
        for (const r of overflowRows) {
          insertArc.run(r.seq, r.id, r.project_id, r.task_id, r.type, r.timestamp, r.payload_json, now);
          delEv.run(r.seq);
          prunedEvents += 1;
        }
      }
    });

    let dbSizeBytes = existsSync(dbPath) ? statSync(dbPath).size : 0;
    let vacuumed = false;
    if (dbSizeBytes > vacuumThresholdMb * 1024 * 1024) {
      db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      db.exec("VACUUM;");
      dbSizeBytes = existsSync(dbPath) ? statSync(dbPath).size : 0;
      vacuumed = true;
    }
    return { archivedEvents, prunedEvents, vacuumed, dbSizeBytes };
  }

  function importBundle(bundle: { schemaVersion: number; tables: Record<string, Record<string, unknown>[]> }) {
    if (!bundle || typeof bundle !== "object" || !bundle.tables) {
      throw new Error("Invalid SQLite export bundle");
    }
    let importedRows = 0;
    transaction((conn) => {
      for (const [table, rows] of Object.entries(bundle.tables)) {
        if (!ALLOWED_TABLES.has(table) || !Array.isArray(rows) || !rows.length) continue;
        for (const r of rows) {
          const cols = Object.keys(r).filter((c) => /^[a-zA-Z0-9_]+$/.test(c));
          if (!cols.length) continue;
          const placeholders = cols.map(() => "?").join(",");
          const sql = `INSERT OR IGNORE INTO ${table} (${cols.join(",")}) VALUES (${placeholders})`;
          const res = conn.prepare(sql).run(...cols.map((c) => r[c] ?? null));
          importedRows += Number(res.changes);
        }
      }
    });
    return { importedRows };
  }

  return {
    projectRoot,
    projectId,
    dbPath,
    db,
    migration,
    transaction,
    queryPaged,
    streamRows,
    integrityCheck: () => verifySqliteIntegrity(db),
    maintainRetention,
    exportBundle: (outputPath) => writeExportBundle(db, outputPath),
    importBundle,
    close: () => {
      try {
        db.close();
      } catch {
        // Ignore double close
      }
    },
  };
}

export function withStorage<T>(
  projectDir: string,
  fn: (handle: StorageHandle) => T,
  options: Parameters<typeof openStorage>[1] = {}
): T {
  const handle = openStorage(projectDir, options);
  try {
    return fn(handle);
  } finally {
    handle.close();
  }
}
