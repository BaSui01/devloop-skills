import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import type { DeploymentObjectType, VersionLineageRecord } from "../core/types.js";
import {
  atomicWriteJson,
  ensureDir,
  newId,
  normalizeRelPath,
  nowIso,
  readJsonSafe,
  safeProjectFilePath,
  sha256,
  stableHash,
} from "../core/utils.js";
import { recordEventInStorage } from "../events/bus.js";
import { PolicyEngine } from "../governance/policy-engine.js";
import type { StorageHandle } from "../storage/store.js";

export interface FilePatchEntry {
  relativePath: string;
  content: string;
  expectedBeforeDigest?: string | null;
}

export interface PromotionInput {
  objectType: DeploymentObjectType;
  targetId: string;
  versionTag: string;
  parentVersionId?: string | null;
  sourceKind: string;
  taskId?: string | null;
  experimentId?: string | null;
  promotionReason: string;
  evaluationSummary?: Record<string, unknown> | null;
  files: FilePatchEntry[];
  syncInstalledSkillCopies?: boolean;
  injectSyncFailure?: boolean;
}

export interface PromotionResult {
  versionId: string;
  promoted: boolean;
  rolledBackOnError: boolean;
  snapshotDir: string;
  modifiedFiles: string[];
  syncedCopyPaths: string[];
  userConflictFiles: string[];
  reason: string;
}

export interface SnapshotManifest {
  versionId: string;
  objectType: DeploymentObjectType;
  targetId: string;
  createdAt: string;
  files: Array<{
    relativePath: string;
    existed: boolean;
    beforeDigest: string | null;
    afterDigest: string;
    backupFile: string | null;
    mode: number | null;
  }>;
  syncedCopies: Array<{
    path: string;
    existed: boolean;
    mode: "copy" | "symlink" | "junction" | null;
    beforeDigest: string | null;
    backupFile: string | null;
  }>;
}

export class PromotionManager {
  promote(storage: StorageHandle, input: PromotionInput): PromotionResult {
    const policy = new PolicyEngine(storage.projectRoot);
    const origin = input.sourceKind === "user" ? "user_goal" : "system_config";
    const promoVerdict = policy.evaluate(
      {
        actor: input.sourceKind || "promotion-manager",
        origin,
        action: "promote",
        projectDir: storage.projectRoot,
        target: input.targetId,
      },
      storage
    );
    if (!promoVerdict.allowed) {
      throw new Error(`Policy rejected promotion: ${promoVerdict.reason}`);
    }
    for (const file of input.files) {
      const fileVerdict = policy.evaluate(
        {
          actor: input.sourceKind || "promotion-manager",
          origin,
          action: "modify_file",
          projectDir: storage.projectRoot,
          target: file.relativePath,
        },
        storage
      );
      if (!fileVerdict.allowed) {
        throw new Error(`Policy rejected promotion file ${file.relativePath}: ${fileVerdict.reason}`);
      }
    }
    const verdict = policy.validateCandidateChanges(
      input.files.map((f) => ({
        path: f.relativePath,
        content: f.content,
      }))
    );
    if (!verdict.allowed) {
      throw new Error(`Policy rejected promotion: ${verdict.reason}`);
    }

    // Check failure pattern blacklist (B11: prevent failed pattern from re-entering promotion directly)
    const candidateDigest = stableHash(input.files.map((f) => [f.relativePath, sha256(f.content)]));
    const blacklisted = storage.db
      .prepare("SELECT id, reason FROM rollback_records WHERE project_id = ? AND failed_pattern_digest = ? LIMIT 1")
      .get(storage.projectId, candidateDigest);
    if (blacklisted) {
      throw new Error(
        `Promotion blocked: identical candidate pattern previously caused rollback (${String(blacklisted.reason)})`
      );
    }

    const versionId = newId();
    const now = nowIso();
    const snapshotDir = ensureDir(join(storage.projectRoot, ".agents", "state", "snapshots", versionId), 0o700);
    const userConflictFiles: string[] = [];

    // 1. Pre-flight check & user edit protection (E09)
    const manifest: SnapshotManifest = {
      versionId,
      objectType: input.objectType,
      targetId: input.targetId,
      createdAt: now,
      files: [],
      syncedCopies: [],
    };

    for (const file of input.files) {
      const rel = normalizeRelPath(file.relativePath);
      const abs = safeProjectFilePath(storage.projectRoot, rel);
      const st = lstatSync(abs, { throwIfNoEntry: false });
      const existed = Boolean(st?.isFile());
      const currentDigest = existed ? sha256(readFileSync(abs)) : null;

      if (file.expectedBeforeDigest !== undefined && file.expectedBeforeDigest !== currentDigest) {
        userConflictFiles.push(rel);
      }

      let backupFile: string | null = null;
      if (existed) {
        backupFile = `${sha256(rel).slice(0, 16)}.bak`;
        copyFileSync(abs, join(snapshotDir, backupFile));
      }
      manifest.files.push({
        relativePath: rel,
        existed,
        beforeDigest: currentDigest,
        afterDigest: sha256(file.content),
        backupFile,
        mode: existed && st ? st.mode & 0o777 : 0o644,
      });
    }

    if (userConflictFiles.length > 0) {
      storage.transaction((db) => {
        db.prepare(
          "INSERT INTO audit_records(id, project_id, actor, action, target, allowed, reason, details_json, created_at) VALUES(?,?,?,?,?,?,?,?,?)"
        ).run(
          newId(),
          storage.projectId,
          "promotion-manager",
          "user_edit_conflict",
          input.targetId,
          0,
          `Preserved manual user edits on: ${userConflictFiles.join(", ")}`,
          JSON.stringify({ userConflictFiles }),
          now
        );
      });
      return {
        versionId,
        promoted: false,
        rolledBackOnError: false,
        snapshotDir,
        modifiedFiles: [],
        syncedCopyPaths: [],
        userConflictFiles,
        reason: `Preserved manual user modifications on ${userConflictFiles.join(", ")}`,
      };
    }

    atomicWriteJson(join(snapshotDir, "manifest.json"), manifest, 0o600);

    // 2. Stage & atomically replace target files, with compensation rollback on failure
    const modifiedFiles: string[] = [];
    const syncedCopyPaths: string[] = [];

    try {
      for (let i = 0; i < input.files.length; i++) {
        const file = input.files[i];
        const snap = manifest.files[i];
        const abs = safeProjectFilePath(storage.projectRoot, snap.relativePath);
        mkdirSync(dirname(abs), { recursive: true });
        const tmp = `${abs}.${randomUUID()}.tmp`;
        try {
          writeFileSync(tmp, file.content, { flag: "wx", mode: snap.mode ?? 0o644 });
          // Re-verify target digest right before rename to defend against concurrent user edits
          const recheckSt = lstatSync(abs, { throwIfNoEntry: false });
          const recheckDigest = recheckSt?.isFile() ? sha256(readFileSync(abs)) : null;
          if (recheckDigest !== snap.beforeDigest) {
            throw new Error(`Concurrent workspace modification detected on ${snap.relativePath}`);
          }
          renameSync(tmp, abs);
          modifiedFiles.push(snap.relativePath);
        } finally {
          rmSync(tmp, { force: true });
        }
      }

      // 3. Synchronize installed skill copies (copy / symlink / junction aware) (E28)
      if (input.objectType === "skill" && input.syncInstalledSkillCopies !== false) {
        const synced = this.syncInstalledSkillCopies(
          storage.projectRoot,
          input.targetId,
          snapshotDir,
          manifest,
          Boolean(input.injectSyncFailure)
        );
        syncedCopyPaths.push(...synced);
        atomicWriteJson(join(snapshotDir, "manifest.json"), manifest, 0o600);
      }

      // 4. Record version lineage & deployment version atomically
      const parentId = input.parentVersionId ?? this.getActiveVersionId(storage, input.objectType, input.targetId);
      storage.transaction((db) => {
        db.prepare(`
          INSERT INTO version_lineage(
            id, project_id, object_type, target_id, version_tag, parent_version_id, source_kind,
            content_digest, modified_files_json, task_id, experiment_id, promotion_reason,
            evaluation_summary_json, compatibility_json, rollback_plan_json, state, snapshot_path, created_at, activated_at
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        `).run(
          versionId,
          storage.projectId,
          input.objectType,
          input.targetId,
          input.versionTag,
          parentId,
          input.sourceKind,
          candidateDigest,
          JSON.stringify(modifiedFiles),
          input.taskId ?? null,
          input.experimentId ?? null,
          input.promotionReason,
          JSON.stringify(input.evaluationSummary ?? null),
          JSON.stringify({ schemaVersion: 1 }),
          JSON.stringify({ snapshotDir }),
          "active",
          snapshotDir,
          now,
          now
        );

        db.prepare(`
          INSERT INTO deployment_versions(
            id, project_id, object_type, target_id, version_tag, parent_version_id, digest, snapshot_path, state, compatibility_json, created_at, activated_at
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
        `).run(
          versionId,
          storage.projectId,
          input.objectType,
          input.targetId,
          input.versionTag,
          parentId,
          candidateDigest,
          snapshotDir,
          "active",
          JSON.stringify({ syncedCopyPaths }),
          now,
          now
        );
      });

      recordEventInStorage(storage, {
        type: "deployment.promoted",
        taskId: input.taskId ?? null,
        payload: { versionId, objectType: input.objectType, targetId: input.targetId, modifiedFiles, syncedCopyPaths },
      });

      return {
        versionId,
        promoted: true,
        rolledBackOnError: false,
        snapshotDir,
        modifiedFiles,
        syncedCopyPaths,
        userConflictFiles: [],
        reason: input.promotionReason,
      };
    } catch (err) {
      // Compensation rollback on any mid-promotion or copy-sync failure (E28)
      this.restoreSnapshot(storage.projectRoot, snapshotDir, manifest);
      return {
        versionId,
        promoted: false,
        rolledBackOnError: true,
        snapshotDir,
        modifiedFiles: [],
        syncedCopyPaths: [],
        userConflictFiles: [],
        reason: `Promotion rolled back cleanly after failure: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  private syncInstalledSkillCopies(
    projectRoot: string,
    skillId: string,
    snapshotDir: string,
    manifest: SnapshotManifest,
    injectSyncFailure: boolean
  ): string[] {
    const sourceFile = join(projectRoot, "skills", skillId, "SKILL.md");
    if (!existsSync(sourceFile)) return [];
    const sourceContent = readFileSync(sourceFile);
    const sourceDigest = sha256(sourceContent);
    const syncedPaths: string[] = [];

    const candidateDirs = [
      join(projectRoot, ".agents", "skills", skillId),
      join(projectRoot, ".snow", "skills", skillId),
    ];

    for (let i = 0; i < candidateDirs.length; i++) {
      const skillDir = candidateDirs[i];
      const st = lstatSync(skillDir, { throwIfNoEntry: false });
      if (!st) continue;

      if (st.isSymbolicLink()) {
        const target = resolve(dirname(skillDir), readlinkSync(skillDir));
        if (target === resolve(join(projectRoot, "skills", skillId))) {
          // Symlink / junction already points directly to source; verify readability
          const destFile = join(skillDir, "SKILL.md");
          if (sha256(readFileSync(destFile)) !== sourceDigest) {
            throw new Error(`Symlinked skill copy verification mismatch at ${destFile}`);
          }
          syncedPaths.push(destFile);
        }
        continue;
      }

      if (st.isDirectory()) {
        const destFile = join(skillDir, "SKILL.md");
        const destSt = lstatSync(destFile, { throwIfNoEntry: false });
        const beforeDigest = destSt?.isFile() ? sha256(readFileSync(destFile)) : null;
        let backupFile: string | null = null;
        if (destSt?.isFile()) {
          backupFile = `copy-${i}-${sha256(destFile).slice(0, 12)}.bak`;
          copyFileSync(destFile, join(snapshotDir, backupFile));
        }
        manifest.syncedCopies.push({
          path: destFile,
          existed: Boolean(destSt?.isFile()),
          mode: "copy",
          beforeDigest,
          backupFile,
        });

        if (injectSyncFailure) {
          throw new Error(`Injected copy sync failure while updating ${destFile}`);
        }

        const tmp = `${destFile}.${randomUUID()}.tmp`;
        try {
          writeFileSync(tmp, sourceContent, { flag: "wx", mode: 0o644 });
          renameSync(tmp, destFile);
          if (sha256(readFileSync(destFile)) !== sourceDigest) {
            throw new Error(`Integrity check failed after syncing ${destFile}`);
          }
          syncedPaths.push(destFile);
        } finally {
          rmSync(tmp, { force: true });
        }
      }
    }

    return syncedPaths;
  }

  private restoreSnapshot(projectRoot: string, snapshotDir: string, manifest: SnapshotManifest): void {
    for (const f of manifest.files) {
      const abs = safeProjectFilePath(projectRoot, f.relativePath);
      if (!f.existed) {
        rmSync(abs, { force: true });
      } else if (f.backupFile && existsSync(join(snapshotDir, f.backupFile))) {
        mkdirSync(dirname(abs), { recursive: true });
        const tmp = `${abs}.${randomUUID()}.tmp`;
        try {
          copyFileSync(join(snapshotDir, f.backupFile), tmp);
          renameSync(tmp, abs);
        } finally {
          rmSync(tmp, { force: true });
        }
      }
    }
    for (const c of manifest.syncedCopies) {
      if (!c.existed) {
        rmSync(c.path, { force: true });
      } else if (c.backupFile && existsSync(join(snapshotDir, c.backupFile))) {
        const tmp = `${c.path}.${randomUUID()}.tmp`;
        try {
          copyFileSync(join(snapshotDir, c.backupFile), tmp);
          renameSync(tmp, c.path);
        } finally {
          rmSync(tmp, { force: true });
        }
      }
    }
  }

  rollback(
    storage: StorageHandle,
    versionId: string,
    reason: string,
    options: { respectUserEdits?: boolean } = {}
  ): {
    rolledBack: boolean;
    verified: boolean;
    userConflictFiles: string[];
    restoredVersionId: string | null;
    reason: string;
  } {
    const row = storage.db.prepare("SELECT * FROM version_lineage WHERE id = ?").get(versionId);
    if (!row) throw new Error(`Version not found for rollback: ${versionId}`);
    const snapshotDir = row.snapshot_path ? String(row.snapshot_path) : null;
    if (!snapshotDir || !existsSync(join(snapshotDir, "manifest.json"))) {
      throw new Error(`Missing snapshot manifest for version ${versionId}`);
    }

    const manifest = readJsonSafe<SnapshotManifest | null>(join(snapshotDir, "manifest.json"), null);
    if (!manifest) throw new Error(`Corrupted snapshot manifest at ${snapshotDir}`);

    const userConflictFiles: string[] = [];
    if (options.respectUserEdits !== false) {
      for (const f of manifest.files) {
        const abs = safeProjectFilePath(storage.projectRoot, f.relativePath);
        if (existsSync(abs) && f.afterDigest && sha256(readFileSync(abs)) !== f.afterDigest) {
          userConflictFiles.push(f.relativePath);
        }
      }
    }

    if (userConflictFiles.length > 0) {
      storage.transaction((db) => {
        db.prepare(
          "INSERT INTO audit_records(id, project_id, actor, action, target, allowed, reason, details_json, created_at) VALUES(?,?,?,?,?,?,?,?,?)"
        ).run(
          newId(),
          storage.projectId,
          "promotion-manager",
          "rollback_user_conflict",
          versionId,
          0,
          `Preserved user modifications during rollback on: ${userConflictFiles.join(", ")}`,
          JSON.stringify({ userConflictFiles }),
          nowIso()
        );
      });
      return {
        rolledBack: false,
        verified: false,
        userConflictFiles,
        restoredVersionId: null,
        reason: `Preserved user edits on ${userConflictFiles.join(", ")}`,
      };
    }

    this.restoreSnapshot(storage.projectRoot, snapshotDir, manifest);

    // Post-rollback verification: verify every file matches pre-promotion digest
    let verified = true;
    for (const f of manifest.files) {
      const abs = safeProjectFilePath(storage.projectRoot, f.relativePath);
      const actualDigest = existsSync(abs) ? sha256(readFileSync(abs)) : null;
      if (actualDigest !== f.beforeDigest) {
        verified = false;
      }
    }

    const parentVersionId = row.parent_version_id ? String(row.parent_version_id) : null;
    storage.transaction((db) => {
      db.prepare("UPDATE version_lineage SET state = 'rolled_back' WHERE id = ?").run(versionId);
      db.prepare("UPDATE deployment_versions SET state = 'rolled_back' WHERE id = ?").run(versionId);
      if (parentVersionId) {
        db.prepare("UPDATE version_lineage SET state = 'active' WHERE id = ?").run(parentVersionId);
        db.prepare("UPDATE deployment_versions SET state = 'active' WHERE id = ?").run(parentVersionId);
      }
      db.prepare(`
        INSERT INTO rollback_records(id, project_id, version_id, restored_version_id, object_type, target_id, reason, verified, failed_pattern_digest, created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)
      `).run(
        newId(),
        storage.projectId,
        versionId,
        parentVersionId,
        String(row.object_type),
        String(row.target_id),
        reason,
        verified ? 1 : 0,
        String(row.content_digest),
        nowIso()
      );
    });

    recordEventInStorage(storage, {
      type: "deployment.rolledback",
      payload: { versionId, restoredVersionId: parentVersionId, reason, verified },
    });

    return {
      rolledBack: true,
      verified,
      userConflictFiles: [],
      restoredVersionId: parentVersionId,
      reason,
    };
  }

  getActiveVersionId(storage: StorageHandle, objectType: DeploymentObjectType, targetId: string): string | null {
    const r = storage.db
      .prepare(
        "SELECT id FROM version_lineage WHERE project_id = ? AND object_type = ? AND target_id = ? AND state IN ('active','stable') ORDER BY created_at DESC LIMIT 1"
      )
      .get(storage.projectId, objectType, targetId);
    return r ? String(r.id) : null;
  }

  listVersions(storage: StorageHandle, limit = 50): VersionLineageRecord[] {
    const rows = storage.queryPaged("version_lineage", {
      whereSql: "project_id = ?",
      params: [storage.projectId],
      orderBy: "created_at DESC",
      limit,
    }).items;
    return rows.map((r) => ({
      id: String(r.id),
      projectId: r.project_id ? String(r.project_id) : null,
      objectType: String(r.object_type) as DeploymentObjectType,
      targetId: String(r.target_id),
      versionTag: String(r.version_tag),
      parentVersionId: r.parent_version_id ? String(r.parent_version_id) : null,
      sourceKind: String(r.source_kind),
      contentDigest: String(r.content_digest),
      modifiedFiles: JSON.parse(String(r.modified_files_json ?? "[]")),
      taskId: r.task_id ? String(r.task_id) : null,
      experimentId: r.experiment_id ? String(r.experiment_id) : null,
      promotionReason: r.promotion_reason ? String(r.promotion_reason) : null,
      evaluationSummary: r.evaluation_summary_json ? JSON.parse(String(r.evaluation_summary_json)) : null,
      compatibilityInfo: r.compatibility_json ? JSON.parse(String(r.compatibility_json)) : null,
      rollbackPlan: r.rollback_plan_json ? JSON.parse(String(r.rollback_plan_json)) : null,
      state: String(r.state) as VersionLineageRecord["state"],
      snapshotPath: r.snapshot_path ? String(r.snapshot_path) : null,
      createdAt: String(r.created_at),
      activatedAt: r.activated_at ? String(r.activated_at) : null,
    }));
  }
}
