import { createRequire } from "node:module";

export interface SqliteRunResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

export interface SqliteStatement {
  run(...params: unknown[]): SqliteRunResult;
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Record<string, unknown>[];
  iterate(...params: unknown[]): IterableIterator<Record<string, unknown>>;
}

export interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

export function isFts5Available(db: SqliteDatabase): boolean {
  const row = db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'code_nodes_fts'")
    .get();
  return Boolean(row);
}

interface NodeSqliteModule {
  DatabaseSync: new (path: string, options?: { open?: boolean; readOnly?: boolean; enableForeignKeyConstraints?: boolean }) => SqliteDatabase;
}

const require = createRequire(import.meta.url);
let cachedSqlite: NodeSqliteModule | null = null;

export function loadSqliteModule(): NodeSqliteModule {
  if (cachedSqlite) return cachedSqlite;
  try {
    cachedSqlite = require("node:sqlite") as NodeSqliteModule;
    return cachedSqlite;
  } catch (error) {
    throw new Error(
      `DevLoop requires Node.js >= 22.13 with node:sqlite support (${error instanceof Error ? error.message : String(error)})`
    );
  }
}

export function openSqliteDatabase(
  dbPath: string,
  options: { readOnly?: boolean; busyTimeoutMs?: number } = {}
): SqliteDatabase {
  const { DatabaseSync } = loadSqliteModule();
  const db = new DatabaseSync(dbPath, {
    readOnly: Boolean(options.readOnly),
    enableForeignKeyConstraints: true,
  });
  const timeout = options.busyTimeoutMs ?? 8000;
  try {
    db.exec(`PRAGMA busy_timeout = ${Math.max(1000, Math.floor(timeout))};`);
    db.exec("PRAGMA cache_size = -64000;");
    db.exec("PRAGMA temp_store = MEMORY;");
    db.exec("PRAGMA mmap_size = 268435456;");
    if (!options.readOnly) {
      try {
        db.exec("PRAGMA journal_mode = WAL;");
        db.exec("PRAGMA synchronous = NORMAL;");
        db.exec("PRAGMA journal_size_limit = 67108864;");
      } catch (walErr) {
        if (!isSqliteBusyError(walErr)) {
          db.exec("PRAGMA journal_mode = DELETE;");
        }
      }
    }
    db.exec("PRAGMA foreign_keys = ON;");
    return db;
  } catch (err) {
    db.close();
    throw err;
  }
}

export function isSqliteBusyError(err: unknown): boolean {
  const msg = String(err instanceof Error ? err.message : err).toLowerCase();
  return (
    msg.includes("sqlite_busy") ||
    msg.includes("sqlite_locked") ||
    msg.includes("database is locked") ||
    msg.includes("database table is locked")
  );
}

export function runWithBusyRetry<T>(fn: () => T, maxRetries = 6, baseDelayMs = 20): T {
  let attempt = 0;
  for (;;) {
    try {
      return fn();
    } catch (err) {
      if (!isSqliteBusyError(err) || attempt >= maxRetries) throw err;
      attempt += 1;
      const waitMs = Math.min(400, baseDelayMs * 2 ** attempt);
      const until = Date.now() + waitMs;
      while (Date.now() < until) {
        // Bounded synchronous backoff for SQLite write contention across processes.
      }
    }
  }
}
