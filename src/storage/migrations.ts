import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { join } from "node:path";
import {
  atomicWriteJson,
  newId,
  normalizeRelPath,
  nowIso,
  projectIdentifier,
  readJsonSafe,
  sha256,
  stableHash,
} from "../core/utils.js";
import { CODE_GRAPH_FTS_MARKER, CURRENT_SCHEMA_VERSION, loadCodeGraphSchemaSql, SCHEMA_V1_SQL } from "./schema.js";
import {
  isSqliteBusyError,
  openSqliteDatabase,
  runWithBusyRetry,
  type SqliteDatabase,
} from "./sqlite-adapter.js";

export interface MigrationReport {
  schemaVersion: number;
  migrated: boolean;
  backupDir: string | null;
  importedLegacyCounts: Record<string, number>;
  restoredFromBackup: boolean;
  warnings: string[];
}

function createBackupSnapshot(projectRoot: string, dbPath: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-") + "-" + randomUUID().slice(0, 6);
  const backupDir = join(projectRoot, ".agents", "state", "backups", `migration-${stamp}`);
  mkdirSync(backupDir, { recursive: true, mode: 0o700 });

  // Flush WAL into main DB before copying snapshot when possible
  if (existsSync(dbPath)) {
    try {
      const flushDb = openSqliteDatabase(dbPath);
      try {
        flushDb.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      } finally {
        flushDb.close();
      }
    } catch {
      // If DB is corrupt, still preserve raw bytes below
    }
  }

  const candidates: Array<[string, string]> = [
    [dbPath, "devloop.sqlite"],
    [dbPath + "-wal", "devloop.sqlite-wal"],
    [dbPath + "-shm", "devloop.sqlite-shm"],
    [join(projectRoot, ".agents", "state", "evolution.sqlite"), "evolution.sqlite"],
    [join(projectRoot, ".agents", "state", "current-task.json"), "current-task.json"],
    [join(projectRoot, ".agents", "knowledge", "memory.json"), "memory.json"],
    [join(projectRoot, ".agents", "state", "learning.json"), "learning.json"],
  ];

  for (const [src, name] of candidates) {
    if (existsSync(src)) {
      const st = lstatSync(src, { throwIfNoEntry: false });
      if (st?.isFile() && !st.isSymbolicLink()) {
        copyFileSync(src, join(backupDir, name));
      }
    }
  }
  return backupDir;
}

function restoreBackupSnapshot(backupDir: string, projectRoot: string, dbPath: string): void {
  if (!backupDir || !existsSync(backupDir)) return;
  const targetDb = join(backupDir, "devloop.sqlite");
  if (existsSync(targetDb)) {
    copyFileSync(targetDb, dbPath);
    for (const suffix of ["-wal", "-shm"]) {
      const srcWal = join(backupDir, "devloop.sqlite" + suffix);
      if (existsSync(srcWal)) copyFileSync(srcWal, dbPath + suffix);
      else rmSync(dbPath + suffix, { force: true });
    }
  } else if (existsSync(dbPath)) {
    rmSync(dbPath, { force: true });
    for (const suffix of ["-wal", "-shm"]) rmSync(dbPath + suffix, { force: true });
  }
  const jsonTargets: Array<[string, string]> = [
    ["current-task.json", join(projectRoot, ".agents", "state", "current-task.json")],
    ["memory.json", join(projectRoot, ".agents", "knowledge", "memory.json")],
    ["learning.json", join(projectRoot, ".agents", "state", "learning.json")],
  ];
  for (const [name, dest] of jsonTargets) {
    const src = join(backupDir, name);
    if (existsSync(src)) copyFileSync(src, dest);
  }
}

export function verifySqliteIntegrity(db: SqliteDatabase): { ok: boolean; details: string[] } {
  const details: string[] = [];
  const integrity = db.prepare("PRAGMA integrity_check;").all();
  for (const row of integrity) {
    const val = String(Object.values(row)[0] ?? "");
    if (val.toLowerCase() !== "ok") details.push(`integrity_check: ${val}`);
  }
  const fk = db.prepare("PRAGMA foreign_key_check;").all();
  if (fk.length > 0) details.push(`foreign_key_check: ${fk.length} violation(s)`);
  return { ok: details.length === 0, details };
}

function importLegacyJsonAndV06Sqlite(
  db: SqliteDatabase,
  projectRoot: string,
  projectId: string,
  warnings: string[],
  injectFailure?: (stage: string) => void
): Record<string, number> {
  const counts: Record<string, number> = {
    tasks: 0,
    memories: 0,
    lessons: 0,
    experiments: 0,
    evolutionEvents: 0,
    evolutionJobs: 0,
    budgets: 0,
  };
  const now = nowIso();
  const alreadyImported = (key: string, hash: string): boolean => {
    const row = db
      .prepare("SELECT source_hash FROM legacy_imports WHERE source_key = ?")
      .get(key);
    return row?.source_hash === hash;
  };
  const markImported = (key: string, hash: string, count: number): void => {
    db.prepare(
      "INSERT INTO legacy_imports(source_key, source_hash, records_imported, imported_at) VALUES(?,?,?,?) ON CONFLICT(source_key) DO UPDATE SET source_hash=excluded.source_hash, records_imported=excluded.records_imported, imported_at=excluded.imported_at"
    ).run(key, hash, count, now);
  };

  // 1. Migrate .agents/state/current-task.json (v0.4 / v0.5 / v0.6 tasks + history + queue)
  const taskFile = join(projectRoot, ".agents", "state", "current-task.json");
  if (existsSync(taskFile)) {
    const rawText = readFileSync(taskFile, "utf8");
    const fileHash = sha256(rawText);
    if (!alreadyImported("current-task.json", fileHash)) {
      const data = readJsonSafe<{
        current?: Record<string, unknown> | null;
        queue?: Record<string, unknown>[];
        history?: Record<string, unknown>[];
      }>(taskFile, {});
      const allTasks: Array<{ row: Record<string, unknown>; queueStatus: string }> = [];
      for (const t of data.history ?? []) {
        if (t && typeof t === "object") {
          allTasks.push({
            row: t,
            queueStatus: t.phase === "completed" ? "completed" : t.phase === "cancelled" ? "cancelled" : "failed",
          });
        }
      }
      if (data.current && typeof data.current === "object") {
        const phase = String(data.current.phase ?? "working");
        const qs =
          phase === "completed"
            ? "completed"
            : phase === "cancelled"
              ? "cancelled"
              : phase === "diagnose"
                ? "retrying"
                : phase === "awaiting-approval"
                  ? "waiting"
                  : "running";
        allTasks.push({ row: data.current, queueStatus: qs });
      }
      for (const t of data.queue ?? []) {
        if (t && typeof t === "object") {
          allTasks.push({ row: t, queueStatus: "pending" });
        }
      }
      const insertTask = db.prepare(`
        INSERT OR IGNORE INTO tasks(
          id, project_id, version, goal, mode, phase, queue_status, priority, budget, attempts,
          scope_json, criteria_json, required_json, evidence_json, artifacts_json, checks_json,
          diagnoses_json, timeline_json, usage_json, feedback_json, required_check, final_approval,
          reason, dedup_key, started_at, ended_at, updated_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `);
      const insertFeedback = db.prepare(`
        INSERT OR IGNORE INTO feedback(
          id, project_id, task_id, source, trust_level, corrected, regression, false_completion,
          model, skills_json, relevant_json, memory_votes_json, tokens, questions, cause, details_json, created_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `);
      for (const { row, queueStatus } of allTasks) {
        const id = typeof row.id === "string" && row.id ? row.id : newId();
        const startedAt = typeof row.startedAt === "string" ? row.startedAt : now;
        const endedAt = typeof row.endedAt === "string" ? row.endedAt : null;
        const res = insertTask.run(
          id,
          projectId,
          String(row.version ?? "0.6.0"),
          String(row.goal ?? "legacy-task"),
          String(row.mode ?? "autonomous"),
          String(row.phase ?? "working"),
          queueStatus,
          100,
          Number(row.budget ?? 6),
          Number(row.attempts ?? 0),
          JSON.stringify(Array.isArray(row.scope) ? row.scope : ["."]),
          JSON.stringify(Array.isArray(row.criteria) ? row.criteria : []),
          JSON.stringify(Array.isArray(row.required) ? row.required : []),
          JSON.stringify(Array.isArray(row.evidence) ? row.evidence : []),
          JSON.stringify(Array.isArray(row.artifacts) ? row.artifacts : []),
          JSON.stringify(Array.isArray(row.checks) ? row.checks : []),
          JSON.stringify(Array.isArray(row.diagnoses) ? row.diagnoses : []),
          JSON.stringify(Array.isArray(row.timeline) ? row.timeline : []),
          row.usage ? JSON.stringify(row.usage) : null,
          row.feedback ? JSON.stringify(row.feedback) : null,
          typeof row.requiredCheck === "string" ? row.requiredCheck : null,
          row.finalApproval ? 1 : 0,
          typeof row.reason === "string" ? row.reason : null,
          null,
          startedAt,
          endedAt,
          now
        );
        counts.tasks += Number(res.changes);
        if (queueStatus === "pending") {
          db.prepare(
            "INSERT OR IGNORE INTO task_queue(id, project_id, task_id, status, priority, retry_count, max_retries, next_run_at, payload_json, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)"
          ).run(newId(), projectId, id, "pending", 100, 0, 3, now, JSON.stringify({ goal: row.goal }), startedAt, now);
        }
        const fb = row.feedback as Record<string, unknown> | undefined;
        if (fb && typeof fb === "object") {
          insertFeedback.run(
            sha256(`legacy-fb:${id}`),
            projectId,
            id,
            "legacy-json",
            "devloop-observed",
            fb.corrected === undefined ? null : fb.corrected ? 1 : 0,
            fb.regression === undefined ? null : fb.regression ? 1 : 0,
            fb.falseCompletion === undefined ? null : fb.falseCompletion ? 1 : 0,
            typeof fb.model === "string" ? fb.model : null,
            JSON.stringify(Array.isArray(fb.skills) ? fb.skills : []),
            JSON.stringify(Array.isArray(fb.relevant) ? fb.relevant : []),
            JSON.stringify(fb.memory && typeof fb.memory === "object" ? fb.memory : {}),
            typeof fb.tokens === "number" ? fb.tokens : null,
            typeof fb.questions === "number" ? fb.questions : null,
            typeof fb.cause === "string" ? fb.cause : null,
            JSON.stringify(fb),
            endedAt ?? startedAt
          );
        }
      }
      markImported("current-task.json", fileHash, counts.tasks);
    }
  }

  injectFailure?.("after-tasks");

  // 2. Migrate .agents/knowledge/memory.json (v0.4 - v0.6)
  const memoryFile = join(projectRoot, ".agents", "knowledge", "memory.json");
  if (existsSync(memoryFile)) {
    const rawText = readFileSync(memoryFile, "utf8");
    const fileHash = sha256(rawText);
    if (!alreadyImported("memory.json", fileHash)) {
      const ledger = readJsonSafe<{ entries?: Array<Record<string, unknown>> }>(memoryFile, {});
      const entries = ledger.entries ?? [];
      const retired = new Set(entries.map((e) => e.replaces).filter((v): v is string => typeof v === "string"));
      const insertMemory = db.prepare(`
        INSERT OR IGNORE INTO memories(
          id, project_id, is_global, type, legacy_kind, content, normalized_content, source, scope,
          applicable_conditions_json, inapplicable_conditions_json, confidence, use_count, success_count,
          failure_count, expires_at, version, supersedes_id, superseded_by_id, status, risk_level, origin,
          created_at, last_verified_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `);
      const insertMemSrc = db.prepare(
        "INSERT OR IGNORE INTO memory_sources(id, memory_id, path, hash, excerpt_hash, verified_at, stale) VALUES(?,?,?,?,?,?,?)"
      );
      for (const m of entries) {
        const id = typeof m.id === "string" ? m.id : newId();
        const text = String(m.text ?? "");
        const kind = String(m.kind ?? "decision");
        const type =
          kind === "pitfall"
            ? "failure_pattern"
            : kind === "rule"
              ? "coding_convention"
              : "tech_decision";
        const status = m.archivedAt ? "archived" : retired.has(id) ? "retired" : "active";
        const createdAt = typeof m.at === "string" ? m.at : now;
        const res = insertMemory.run(
          id,
          projectId,
          0,
          type,
          kind,
          text,
          text.normalize("NFKC").toLowerCase().replace(/[\s。！.!,，]+/g, ""),
          "legacy-memory.json",
          typeof m.module === "string" ? normalizeRelPath(m.module) : ".",
          "[]",
          "[]",
          0.75,
          0,
          0,
          0,
          null,
          1,
          typeof m.replaces === "string" ? m.replaces : null,
          null,
          status,
          "low",
          "devloop-observed",
          createdAt,
          createdAt
        );
        counts.memories += Number(res.changes);
        for (const s of (Array.isArray(m.sources) ? m.sources : []) as Array<Record<string, unknown>>) {
          if (typeof s.path === "string" && typeof s.hash === "string") {
            insertMemSrc.run(sha256(`${id}:${s.path}:${s.hash}`), id, s.path, s.hash, null, createdAt, 0);
          }
        }
      }
      markImported("memory.json", fileHash, counts.memories);
    }
  }

  injectFailure?.("after-memories");

  // 3. Migrate .agents/state/learning.json
  const learningFile = join(projectRoot, ".agents", "state", "learning.json");
  if (existsSync(learningFile)) {
    const rawText = readFileSync(learningFile, "utf8");
    const fileHash = sha256(rawText);
    if (!alreadyImported("learning.json", fileHash)) {
      const ledger = readJsonSafe<{ entries?: Array<Record<string, unknown>> }>(learningFile, {});
      const insertLesson = db.prepare(`
        INSERT OR IGNORE INTO lessons(
          id, project_id, kind, text, module, sources_json, support_json, state, confidence, decision_memory_id, created_at, updated_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
      `);
      for (const l of ledger.entries ?? []) {
        const res = insertLesson.run(
          String(l.id ?? newId()),
          projectId,
          String(l.kind ?? "correction"),
          String(l.text ?? ""),
          String(l.module ?? "."),
          JSON.stringify(Array.isArray(l.sources) ? l.sources : []),
          JSON.stringify(Array.isArray(l.support) ? l.support : []),
          String(l.state ?? "pending"),
          l.state === "approved" ? 0.9 : 0.5,
          typeof l.decision === "string" ? l.decision : null,
          now,
          now
        );
        counts.lessons += Number(res.changes);
      }
      markImported("learning.json", fileHash, counts.lessons);
    }
  }

  // 4. Migrate .agents/state/experiments/*.json
  const expDir = join(projectRoot, ".agents", "state", "experiments");
  if (existsSync(expDir)) {
    for (const file of readdirSync(expDir).filter((f) => f.endsWith(".json"))) {
      const full = join(expDir, file);
      const rawText = readFileSync(full, "utf8");
      const fileHash = sha256(rawText);
      const importKey = `experiments/${file}`;
      if (alreadyImported(importKey, fileHash)) continue;
      const exp = readJsonSafe<Record<string, unknown> | null>(full, null);
      if (exp && typeof exp.id === "string") {
        const res = db
          .prepare(
            "INSERT OR IGNORE INTO experiments(id, project_id, kind, target_id, key, state, baseline_digest, candidate_digest, workspace_path, summary_json, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"
          )
          .run(
            exp.id,
            projectId,
            "skill",
            String(exp.skill ?? "unknown"),
            exp.id,
            String(exp.state ?? "proposed"),
            typeof exp.before === "string" ? sha256(exp.before) : null,
            typeof exp.after === "string" ? sha256(exp.after) : null,
            null,
            JSON.stringify({ evaluation: exp.evaluation ?? null, legacy: true }),
            now,
            now
          );
        counts.experiments += Number(res.changes);
      }
      markImported(importKey, fileHash, 1);
    }
  }

  // 5. Migrate v0.6.0 .agents/state/evolution.sqlite (events, jobs, budget)
  const oldEvoDb = join(projectRoot, ".agents", "state", "evolution.sqlite");
  if (existsSync(oldEvoDb)) {
    let legacyDb: SqliteDatabase | null = null;
    try {
      legacyDb = openSqliteDatabase(oldEvoDb, { readOnly: true });
      const tables = legacyDb
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()
        .map((r) => String(r.name));

      if (tables.includes("events")) {
        const rows = legacyDb.prepare("SELECT key, kind, data, at FROM events ORDER BY seq ASC").all();
        const insertEv = db.prepare(`
          INSERT OR IGNORE INTO task_events(
            id, project_id, task_id, session_id, agent_id, host, type, timestamp,
            causation_id, correlation_id, trust_level, schema_version, dedup_key, payload_json, archived
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)
        `);
        for (const r of rows) {
          const payload = typeof r.data === "string" ? r.data : "{}";
          const dedup = typeof r.key === "string" && r.key ? `v06:${r.key}` : `v06:${sha256(`${r.kind}:${payload}:${r.at}`)}`;
          const res = insertEv.run(
            newId(),
            projectId,
            null,
            null,
            null,
            "devloop-cli",
            mapLegacyEventKind(String(r.kind ?? "task")),
            String(r.at ?? now),
            null,
            null,
            "devloop-observed",
            1,
            dedup,
            payload
          );
          counts.evolutionEvents += Number(res.changes);
        }
      }

      if (tables.includes("jobs")) {
        const rows = legacyDb.prepare("SELECT key, data FROM jobs").all();
        for (const r of rows) {
          const job = JSON.parse(String(r.data ?? "{}")) as Record<string, unknown>;
          const key = String(r.key ?? job.key ?? newId());
          if (job.kind === "policy") {
            const res = db
              .prepare(
                "INSERT OR IGNORE INTO evolution_policies(id, project_id, parent_id, policy_json, train_gain, holdout_gain, accepted, seen_samples, created_at) VALUES(?,?,?,?,?,?,?,?,?)"
              )
              .run(
                key,
                projectId,
                typeof job.parent === "string" ? job.parent : null,
                JSON.stringify(job.policy ?? {}),
                typeof job.trainGain === "number" ? job.trainGain : null,
                typeof job.holdoutGain === "number" ? job.holdoutGain : null,
                job.phase === "policy-updated" ? 1 : 0,
                Number(job.seen ?? 0),
                now
              );
            counts.evolutionJobs += Number(res.changes);
          } else {
            const res = db
              .prepare(
                "INSERT OR IGNORE INTO experiments(id, project_id, kind, target_id, key, state, baseline_digest, candidate_digest, workspace_path, summary_json, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"
              )
              .run(
                typeof job.id === "string" ? job.id : key,
                projectId,
                job.target ? "source" : "skill",
                String(job.skill ?? job.target ?? "unknown"),
                key,
                String(job.phase ?? "proposed"),
                null,
                typeof job.digest === "string" ? job.digest : null,
                null,
                JSON.stringify(job),
                now,
                now
              );
            counts.evolutionJobs += Number(res.changes);
          }
        }
      }

      if (tables.includes("budget")) {
        const rows = legacyDb.prepare("SELECT day, calls FROM budget").all();
        for (const r of rows) {
          const day = String(r.day);
          const calls = Number(r.calls ?? 0);
          const res = db
            .prepare(
              "INSERT OR IGNORE INTO resource_budgets(scope_key, period_key, reserved_calls, spent_calls, reserved_tokens, spent_tokens, reserved_usd, spent_usd, updated_at) VALUES(?,?,?,?,0,0,0,0,?)"
            )
            .run(`project:${projectId}:daily`, day, 0, calls, now);
          counts.budgets += Number(res.changes);
        }
      }
    } catch (err) {
      warnings.push(`Legacy evolution.sqlite import warning: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      legacyDb?.close();
    }
  }

  injectFailure?.("final-commit");
  return counts;
}

function mapLegacyEventKind(kind: string): string {
  switch (kind) {
    case "task":
      return "task.completed";
    case "regression-case":
      return "regression.detected";
    case "lesson":
      return "evolution.completed";
    case "promoted":
    case "stable":
      return "deployment.promoted";
    case "rolled-back":
      return "deployment.rolledback";
    default:
      return "evolution.started";
  }
}

function hasPendingLegacyImports(db: SqliteDatabase, projectRoot: string): boolean {
  const hasTable = Boolean(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='legacy_imports'").get()
  );
  if (!hasTable) return true;
  const checkFile = (key: string, absPath: string): boolean => {
    if (!existsSync(absPath)) return false;
    const h = sha256(readFileSync(absPath, "utf8"));
    const row = db.prepare("SELECT source_hash FROM legacy_imports WHERE source_key = ?").get(key);
    return row?.source_hash !== h;
  };
  if (checkFile("current-task.json", join(projectRoot, ".agents", "state", "current-task.json"))) return true;
  if (checkFile("memory.json", join(projectRoot, ".agents", "knowledge", "memory.json"))) return true;
  if (checkFile("learning.json", join(projectRoot, ".agents", "state", "learning.json"))) return true;
  const expDir = join(projectRoot, ".agents", "state", "experiments");
  if (existsSync(expDir)) {
    for (const f of readdirSync(expDir).filter((n) => n.endsWith(".json"))) {
      if (checkFile(`experiments/${f}`, join(expDir, f))) return true;
    }
  }
  const oldEvo = join(projectRoot, ".agents", "state", "evolution.sqlite");
  if (existsSync(oldEvo)) {
    const importedEvo = db.prepare("SELECT source_hash FROM legacy_imports WHERE source_key = 'evolution.sqlite'").get();
    if (!importedEvo) return true;
  }
  return false;
}

function isCorruptionError(err: unknown): boolean {
  const msg = String(err instanceof Error ? err.message : err).toLowerCase();
  return (
    msg.includes("not a database") ||
    msg.includes("database disk image is malformed") ||
    msg.includes("file is encrypted") ||
    msg.includes("corrupt")
  );
}

export function initializeAndMigrateDatabase(
  projectRoot: string,
  dbPath: string,
  options: {
    importLegacy?: boolean;
    injectMigrationFailureAt?: string;
    isGlobalDb?: boolean;
  } = {}
): MigrationReport {
  const projectId = options.isGlobalDb ? "global" : projectIdentifier(projectRoot);
  const warnings: string[] = [];
  let backupDir: string | null = null;
  const restoredFromBackup = false;

  // Fast read-only probe when DB already exists: avoid creating backup snapshots or write locks unless actually needed
  let needsMigration = true;
  if (existsSync(dbPath)) {
    try {
      const probe = runWithBusyRetry(() => openSqliteDatabase(dbPath, { readOnly: true }));
      try {
        const check = verifySqliteIntegrity(probe);
        if (!check.ok) {
          warnings.push(`Detected corrupted SQLite database (${check.details.join("; ")}); backing up and rebuilding.`);
          probe.close();
          backupDir = createBackupSnapshot(projectRoot, dbPath);
          copyFileSync(dbPath, join(backupDir, "corrupted-devloop.sqlite"));
          rmSync(dbPath, { force: true });
          for (const s of ["-wal", "-shm"]) rmSync(dbPath + s, { force: true });
        } else {
          const hasSchema = Boolean(
            probe.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get()
          );
          const curVer = hasSchema
            ? Number(probe.prepare("SELECT MAX(version) AS v FROM schema_migrations").get()?.v ?? 0)
            : 0;
          const legacyNeeded =
            !options.isGlobalDb && options.importLegacy !== false && hasPendingLegacyImports(probe, projectRoot);
          if (curVer >= CURRENT_SCHEMA_VERSION && !legacyNeeded) {
            needsMigration = false;
          }
        }
      } finally {
        try {
          probe.close();
        } catch {
          // Already closed
        }
      }
    } catch (err) {
      // CRITICAL: Only treat genuine corruption errors as corrupt; never delete live DB on SQLITE_BUSY or permissions!
      if (!isCorruptionError(err)) {
        throw err;
      }
      warnings.push(`Database probe failed (${err instanceof Error ? err.message : String(err)}); backing up and rebuilding.`);
      backupDir = createBackupSnapshot(projectRoot, dbPath);
      try {
        copyFileSync(dbPath, join(backupDir, "corrupted-devloop.sqlite"));
      } catch {
        // Unreadable corrupt header
      }
      rmSync(dbPath, { force: true });
      for (const s of ["-wal", "-shm"]) rmSync(dbPath + s, { force: true });
    }
  }

  if (!needsMigration) {
    return {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      migrated: false,
      backupDir: null,
      importedLegacyCounts: {},
      restoredFromBackup: false,
      warnings,
    };
  }

  const db = (() => {
    if (!existsSync(dbPath) && options.importLegacy !== false) {
      backupDir = backupDir ?? createBackupSnapshot(projectRoot, dbPath);
    }
    return openSqliteDatabase(dbPath);
  })();
  let migrated = false;
  let importedLegacyCounts: Record<string, number> = {};

  try {
    const hasSchemaTable = Boolean(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get()
    );
    const currentVersion = hasSchemaTable
      ? Number(db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get()?.v ?? 0)
      : 0;

    if (currentVersion < CURRENT_SCHEMA_VERSION || options.importLegacy !== false) {
      backupDir = backupDir ?? createBackupSnapshot(projectRoot, dbPath);
      runWithBusyRetry(() => {
        db.exec("BEGIN IMMEDIATE;");
        try {
          if (currentVersion < 1) {
            db.exec(SCHEMA_V1_SQL);
            db.prepare(
              "INSERT OR IGNORE INTO schema_migrations(version, name, checksum, applied_at) VALUES(?,?,?,?)"
            ).run(1, "initial_v1_0_0_schema", sha256(SCHEMA_V1_SQL), nowIso());
            migrated = true;
          }

          if (currentVersion < 2) {
            const codeGraphSql = loadCodeGraphSchemaSql();
            const ftsIdx = codeGraphSql.indexOf(CODE_GRAPH_FTS_MARKER);
            if (ftsIdx >= 0) {
              db.exec(codeGraphSql.slice(0, ftsIdx));
              try {
                db.exec(codeGraphSql.slice(ftsIdx));
              } catch (ftsErr) {
                warnings.push(
                  `FTS5 unavailable in this SQLite build (${ftsErr instanceof Error ? ftsErr.message : String(ftsErr)}); falling back to index/LIKE search.`
                );
              }
            } else {
              db.exec(codeGraphSql);
            }
            db.prepare(
              "INSERT OR IGNORE INTO schema_migrations(version, name, checksum, applied_at) VALUES(?,?,?,?)"
            ).run(2, "code_graph_v2_schema", sha256(codeGraphSql), nowIso());
            migrated = true;
          }

          if (!options.isGlobalDb) {
            db.prepare(
              "INSERT OR IGNORE INTO projects(id, root_path, name, created_at, updated_at) VALUES(?,?,?,?,?)"
            ).run(projectId, projectRoot, projectRoot.split(/[/\\]/).at(-1) || "project", nowIso(), nowIso());

            if (options.importLegacy !== false) {
              importedLegacyCounts = importLegacyJsonAndV06Sqlite(
                db,
                projectRoot,
                projectId,
                warnings,
                options.injectMigrationFailureAt
                  ? (stage) => {
                      if (stage === options.injectMigrationFailureAt) {
                        throw new Error(`Injected migration failure at stage: ${stage}`);
                      }
                    }
                  : undefined
              );
              const oldEvo = join(projectRoot, ".agents", "state", "evolution.sqlite");
              if (existsSync(oldEvo)) {
                db.prepare(
                  "INSERT OR IGNORE INTO legacy_imports(source_key, source_hash, records_imported, imported_at) VALUES('evolution.sqlite','done',1,?)"
                ).run(nowIso());
              }
            }
          }
          db.exec("COMMIT;");
        } catch (err) {
          try {
            db.exec("ROLLBACK;");
          } catch {
            // Ignore rollback error
          }
          throw err;
        }
      });
    }
    return {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      migrated,
      backupDir,
      importedLegacyCounts,
      restoredFromBackup,
      warnings,
    };
  } catch (err) {
    db.close();
    if (backupDir) {
      restoreBackupSnapshot(backupDir, projectRoot, dbPath);
    }
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Migration failed and state was restored from backup (${backupDir ?? "none"}): ${reason}`);
  } finally {
    try {
      db.close();
    } catch {
      // Already closed on error path
    }
  }
}

export function exportDatabaseState(db: SqliteDatabase): Record<string, unknown[]> {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%_fts%' ORDER BY name"
    )
    .all()
    .map((r) => String(r.name));
  const out: Record<string, unknown[]> = {};
  for (const table of tables) {
    out[table] = db.prepare(`SELECT * FROM "${table.replace(/"/g, '""')}"`).all();
  }
  return out;
}

export function writeExportBundle(db: SqliteDatabase, outputPath: string): { tables: number; rows: number; path: string } {
  const bundle = {
    format: "devloop-sqlite-export",
    schemaVersion: CURRENT_SCHEMA_VERSION,
    exportedAt: nowIso(),
    tables: exportDatabaseState(db),
  };
  atomicWriteJson(outputPath, bundle, 0o600);
  const rows = Object.values(bundle.tables).reduce((s, arr) => s + arr.length, 0);
  return { tables: Object.keys(bundle.tables).length, rows, path: outputPath };
}
