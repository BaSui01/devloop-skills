import { basename } from "node:path";
import type { MemoryType } from "../core/types.js";
import { hasSensitiveData, newId, nowIso, sanitizeCrossProjectText, sha256 } from "../core/utils.js";
import { PolicyEngine } from "../governance/policy-engine.js";
import { KnowledgeLifecycleManager } from "../learning/knowledge-lifecycle.js";
import { openStorage, type StorageHandle } from "../storage/store.js";

export interface GlobalLessonPackage {
  id: string;
  version: number;
  type: MemoryType;
  generalizedLesson: string;
  applicableConditions: string[];
  sourceProjectCount: number;
  sourceProjectHashes: string[];
  confidence: number;
  digest: string;
  createdAt: string;
}

const GENERAL_ELIGIBLE_TYPES = new Set<MemoryType>([
  "general_engineering",
  "failure_pattern",
  "success_strategy",
  "skill_usage",
  "model_routing",
  "evolution_experience",
  "coding_convention",
]);

const PROJECT_SPECIFIC_RE =
  /\b(?:order|invoice|tenant|customer|billing|payroll|sku|shipment|clinic|patient|student|订单|发票|客户|患者|会员|工资)\b/i;

export class CrossProjectTransferManager {
  private readonly knowledge = new KnowledgeLifecycleManager();

  // Extract reusable general engineering lessons, stripping all project paths, names, business entities & secrets.
  extractAndPublishToGlobal(
    sourceStorage: StorageHandle,
    options: {
      devloopHome?: string;
      projectNames?: string[];
      entityNames?: string[];
      forceAllow?: boolean;
    } = {}
  ): { published: GlobalLessonPackage[]; skippedReasons: string[] } {
    const policy = new PolicyEngine(sourceStorage.projectRoot, undefined, options.devloopHome);
    const verdict = policy.evaluate(
      {
        actor: "cross-project-transfer",
        origin: "system_config",
        action: "cross_project_share",
        projectDir: sourceStorage.projectRoot,
        target: "global-knowledge-store",
      },
      sourceStorage
    );
    if (!verdict.allowed) {
      throw new Error(verdict.reason);
    }

    const projectName = basename(sourceStorage.projectRoot);
    const stripProjects = [...new Set([projectName, ...(options.projectNames ?? [])])];
    const memories = this.knowledge.queryMemories(sourceStorage, {
      includePending: false,
      includeStale: false,
      isGlobal: false,
      limit: 300,
    });

    const published: GlobalLessonPackage[] = [];
    const skippedReasons: string[] = [];
    const globalStorage = openStorage(sourceStorage.projectRoot, {
      isGlobal: true,
      devloopHome: options.devloopHome,
    });

    try {
      for (const m of memories) {
        if (!GENERAL_ELIGIBLE_TYPES.has(m.type) && m.confidence < 0.75) {
          skippedReasons.push(`${m.id}: type=${m.type} or low confidence=${m.confidence}`);
          continue;
        }
        if (m.riskLevel === "high" || m.type === "business_rule" || m.type === "user_preference") {
          skippedReasons.push(`${m.id}: business/private/high-risk knowledge excluded from cross-project transfer`);
          continue;
        }
        if (PROJECT_SPECIFIC_RE.test(m.content)) {
          skippedReasons.push(`${m.id}: contains project-specific domain entity terms`);
          continue;
        }

        const sanitized = sanitizeCrossProjectText(m.content, stripProjects, options.entityNames ?? []);
        if (!sanitized || sanitized.length < 12 || hasSensitiveData(sanitized)) {
          skippedReasons.push(`${m.id}: empty or unsafe after sanitization`);
          continue;
        }

        const digest = sha256(sanitized.toLowerCase());
        const existing = globalStorage.db
          .prepare("SELECT id, source, applicable_conditions_json, confidence FROM memories WHERE is_global = 1 AND normalized_content = ?")
          .get(digest);

        const now = nowIso();
        let pkgId: string;
        let projectHashes: string[];
        let nextConf = m.confidence;

        if (existing) {
          pkgId = String(existing.id);
          const meta = JSON.parse(String(existing.source ?? '{"projects":[]}')) as { projects?: string[] };
          projectHashes = [...new Set([...(meta.projects ?? []), sourceStorage.projectId])];
          nextConf = Math.min(0.98, Math.max(Number(existing.confidence), m.confidence) + (projectHashes.length > 1 ? 0.1 : 0));
          globalStorage.transaction((db) => {
            db.prepare(
              "UPDATE memories SET source = ?, confidence = ?, status = ?, last_verified_at = ? WHERE id = ?"
            ).run(
              JSON.stringify({ projects: projectHashes }),
              nextConf,
              projectHashes.length >= 2 ? "active" : "pending",
              now,
              pkgId
            );
          });
        } else {
          pkgId = newId();
          projectHashes = [sourceStorage.projectId];
          globalStorage.transaction((db) => {
            db.prepare(`
              INSERT INTO memories(
                id, project_id, is_global, type, legacy_kind, content, normalized_content, source, scope,
                applicable_conditions_json, inapplicable_conditions_json, confidence, use_count, success_count,
                failure_count, expires_at, version, supersedes_id, superseded_by_id, status, risk_level, origin,
                created_at, last_verified_at
              ) VALUES(?,NULL,1,?,?,?,?,?,?,?,?,?,0,0,0,NULL,1,NULL,NULL,?,?,?,?,?)
            `).run(
              pkgId,
              m.type === "failure_pattern" ? "failure_pattern" : "general_engineering",
              m.legacyKind ?? "rule",
              sanitized,
              digest,
              JSON.stringify({ projects: projectHashes }),
              ".",
              JSON.stringify(m.applicableConditions),
              JSON.stringify(m.inapplicableConditions),
              nextConf,
              "pending", // Requires multi-project validation before becoming globally active
              "low",
              "system_config",
              now,
              now
            );
          });
        }

        published.push({
          id: pkgId,
          version: 1,
          type: m.type === "failure_pattern" ? "failure_pattern" : "general_engineering",
          generalizedLesson: sanitized,
          applicableConditions: m.applicableConditions,
          sourceProjectCount: projectHashes.length,
          sourceProjectHashes: projectHashes,
          confidence: nextConf,
          digest,
          createdAt: now,
        });
      }
      return { published, skippedReasons };
    } finally {
      globalStorage.close();
    }
  }

  // Import eligible global lessons into a target project in isolated canary/pending mode.
  // Failure in the target project quarantines only the local copy without corrupting other projects.
  importIntoTargetProject(
    targetStorage: StorageHandle,
    options: { devloopHome?: string; requireMultiProjectVerified?: boolean; autoActivate?: boolean } = {}
  ): { importedIds: string[]; quarantinedOnTargetIds: string[] } {
    const globalStorage = openStorage(targetStorage.projectRoot, {
      isGlobal: true,
      devloopHome: options.devloopHome,
    });
    const importedIds: string[] = [];
    const quarantinedOnTargetIds: string[] = [];

    try {
      const minConf = options.requireMultiProjectVerified ? 0.8 : 0.65;
      const rows = globalStorage.db
        .prepare("SELECT * FROM memories WHERE is_global = 1 AND confidence >= ? ORDER BY confidence DESC LIMIT 100")
        .all(minConf);

      for (const r of rows) {
        const meta = JSON.parse(String(r.source ?? '{"projects":[]}')) as { projects?: string[] };
        if (options.requireMultiProjectVerified && (meta.projects?.length ?? 0) < 2) continue;
        if ((meta.projects ?? []).includes(targetStorage.projectId)) continue; // Already originated here

        const content = String(r.content);
        if (hasSensitiveData(content)) continue;

        const outcome = this.knowledge.addOrMergeMemory(targetStorage, {
          type: String(r.type) as MemoryType,
          content,
          source: `cross-project:${String(r.id)}`,
          scope: ".",
          applicableConditions: JSON.parse(String(r.applicable_conditions_json ?? "[]")),
          confidence: Math.min(0.75, Number(r.confidence)),
          riskLevel: options.autoActivate ? "low" : "high",
          origin: options.autoActivate ? "system_config" : "external_tool",
          isGlobal: false,
          allowMerge: true,
          allowConflictPending: true,
        });
        importedIds.push(outcome.memory.id);
      }
    } finally {
      globalStorage.close();
    }

    return { importedIds, quarantinedOnTargetIds };
  }

  rollbackInTargetProject(targetStorage: StorageHandle, memoryId: string, reason: string): void {
    this.knowledge.recordMemoryOutcome(targetStorage, memoryId, {
      vote: "harmful",
      reason: `Target project canary rollback: ${reason}`,
    });
    targetStorage.transaction((db) => {
      db.prepare("UPDATE memories SET status = 'quarantined' WHERE id = ? AND project_id = ?").run(
        memoryId,
        targetStorage.projectRoot ? targetStorage.projectId : ""
      );
    });
  }
}
