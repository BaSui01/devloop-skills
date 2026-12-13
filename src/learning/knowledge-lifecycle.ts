import { existsSync, lstatSync, readFileSync } from "node:fs";
import type {
  MemoryEvidenceSource,
  MemoryLifecycleStatus,
  MemoryRecord,
  MemoryType,
  TrustOrigin,
} from "../core/types.js";
import { hasSensitiveData, newId, normalizeRelPath, nowIso, safeProjectFilePath, sha256 } from "../core/utils.js";
import { recordEventInStorage } from "../events/bus.js";
import { contradicts, normalize, rank, terms } from "../knowledge/rank.js";
import type { StorageHandle } from "../storage/store.js";

const HIGH_RISK_PATTERN =
  /\b(?:chmod|chown|sudo|rm\s+-rf|bypass|disable\s+auth|skip\s+verify|allowPaid|admin|credential|secret|token|password|drop\s+table|force\s+push)\b|跳过验证|绕过权限|密钥|密码|管理员权限/i;

export function memorySimilarity(a: string, b: string): number {
  const na = normalize(a);
  const nb = normalize(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = new Set(terms(a));
  const tb = new Set(terms(b));
  if (ta.size && tb.size) {
    let inter = 0;
    for (const w of ta) if (tb.has(w)) inter += 1;
    const j = inter / (ta.size + tb.size - inter);
    if (j >= 0.72) return j;
  }
  // Character bigram Jaccard fallback for Chinese / mixed short rules
  const bigrams = (s: string) => {
    const out = new Set<string>();
    const chars = [...s];
    for (let i = 0; i + 1 < chars.length; i++) out.add(chars[i] + chars[i + 1]);
    return out;
  };
  const ba = bigrams(na);
  const bb = bigrams(nb);
  if (!ba.size || !bb.size) return 0;
  let bInter = 0;
  for (const g of ba) if (bb.has(g)) bInter += 1;
  return bInter / (ba.size + bb.size - bInter);
}

export function detectMemoryConflict(a: string, b: string): boolean {
  if (contradicts(a, b)) return true;
  // Detect opposing directives sharing high topic overlap (>= 0.45) with opposite polarity
  const neg = /\b(?:never|avoid|forbid|disallow|must not|do not|should not|don't|stop)\b|禁止|不允许|不要|不得|切勿|避免/i;
  const pos = /\b(?:always|require|allow|must|should|prefer|use|enable)\b|允许|必须|始终|务必|优先|启用/i;
  const aNeg = neg.test(a) && !pos.test(a);
  const bNeg = neg.test(b) && !pos.test(b);
  const aPos = pos.test(a) && !neg.test(a);
  const bPos = pos.test(b) && !neg.test(b);
  if (!((aNeg && bPos) || (aPos && bNeg))) return false;
  const stripDirectives = (s: string) =>
    s.replace(neg, " ").replace(pos, " ");
  return memorySimilarity(stripDirectives(a), stripDirectives(b)) >= 0.45;
}

export interface AddMemoryInput {
  type: MemoryType;
  legacyKind?: "decision" | "pitfall" | "rule";
  content: string;
  source?: string;
  sourcePaths?: string[];
  scope?: string;
  applicableConditions?: string[];
  inapplicableConditions?: string[];
  confidence?: number;
  expiresAt?: string | null;
  supersedesId?: string | null;
  riskLevel?: "low" | "medium" | "high";
  origin?: TrustOrigin;
  isGlobal?: boolean;
  allowMerge?: boolean;
  allowConflictPending?: boolean;
}

export interface AddMemoryOutcome {
  memory: MemoryRecord;
  action: "created" | "merged" | "pending_conflict" | "pending_review";
  conflictWithIds: string[];
}

export class KnowledgeLifecycleManager {
  private verifySourceFile(projectRoot: string, relPath: string): MemoryEvidenceSource {
    const cleanRel = normalizeRelPath(relPath);
    const full = safeProjectFilePath(projectRoot, cleanRel);
    if (!existsSync(full) || !lstatSync(full).isFile()) {
      throw new Error(`Memory evidence file missing: ${cleanRel}`);
    }
    const content = readFileSync(full);
    return {
      path: cleanRel,
      hash: sha256(content),
      verifiedAt: nowIso(),
    };
  }

  addOrMergeMemory(storage: StorageHandle, input: AddMemoryInput): AddMemoryOutcome {
    const content = input.content.trim();
    if (!content || content.length > 2000 || hasSensitiveData(content)) {
      throw new Error("Memory content must be non-empty, <= 2000 chars, and free of sensitive data");
    }
    const scope = normalizeRelPath(input.scope ?? ".");
    const isGlobal = Boolean(input.isGlobal);
    const now = nowIso();
    const riskLevel =
      input.riskLevel ?? (HIGH_RISK_PATTERN.test(content) ? "high" : "low");
    const origin: TrustOrigin = input.origin ?? "system_config";
    const evidence: MemoryEvidenceSource[] = (input.sourcePaths ?? []).map((p) =>
      this.verifySourceFile(storage.projectRoot, p)
    );

    const activeMemories = this.queryMemories(storage, {
      scope,
      includePending: false,
      includeStale: true,
      isGlobal,
      limit: 1000,
    });

    // 1. Check semantic similarity for deduplication / merging (E18)
    if (input.allowMerge !== false) {
      const similar = activeMemories.find(
        (m) => m.id !== input.supersedesId && memorySimilarity(m.content, content) >= 0.72
      );
      if (similar) {
        const nextConf = Math.min(0.99, Math.max(similar.confidence, input.confidence ?? 0.7) + 0.05);
        const mergedConditions = [...new Set([...similar.applicableConditions, ...(input.applicableConditions ?? [])])];
        storage.transaction((db) => {
          db.prepare(
            "UPDATE memories SET confidence = ?, applicable_conditions_json = ?, last_verified_at = ?, version = version + 1 WHERE id = ?"
          ).run(nextConf, JSON.stringify(mergedConditions), now, similar.id);
          for (const ev of evidence) {
            db.prepare(
              "INSERT OR IGNORE INTO memory_sources(id, memory_id, path, hash, excerpt_hash, verified_at, stale) VALUES(?,?,?,?,?,?,0)"
            ).run(sha256(`${similar.id}:${ev.path}:${ev.hash}`), similar.id, ev.path, ev.hash, null, now);
          }
        });
        const updated = this.getMemoryById(storage, similar.id)!;
        return { memory: updated, action: "merged", conflictWithIds: [] };
      }
    }

    // 2. Check conflicts against existing active memories (E17)
    const conflicts = activeMemories.filter(
      (m) => m.id !== input.supersedesId && m.status === "active" && detectMemoryConflict(m.content, content)
    );

    let status: MemoryLifecycleStatus = "active";
    let outcomeAction: AddMemoryOutcome["action"] = "created";

    if (conflicts.length > 0) {
      if (!input.allowConflictPending) {
        throw new Error(
          `Conflicting memory detected (${conflicts.map((c) => c.id).join(", ")}); reconcile or supersede explicitly`
        );
      }
      status = "pending";
      outcomeAction = "pending_conflict";
    } else if (riskLevel === "high" || origin === "agent_output" || origin === "project_file") {
      status = "pending";
      outcomeAction = "pending_review";
    }

    const id = newId();
    const confidence = input.confidence ?? (status === "active" ? 0.75 : 0.5);
    const legacyKind =
      input.legacyKind ??
      (input.type === "failure_pattern" || input.type === "risk_pattern" || input.type === "counter_example"
        ? "pitfall"
        : input.type === "tech_decision"
          ? "decision"
          : "rule");

    storage.transaction((db) => {
      db.prepare(`
        INSERT INTO memories(
          id, project_id, is_global, type, legacy_kind, content, normalized_content, source, scope,
          applicable_conditions_json, inapplicable_conditions_json, confidence, use_count, success_count,
          failure_count, expires_at, version, supersedes_id, superseded_by_id, status, risk_level, origin,
          created_at, last_verified_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,0,0,?,?,?,?,?,?,?,?,?)
      `).run(
        id,
        isGlobal ? null : storage.projectId,
        isGlobal ? 1 : 0,
        input.type,
        legacyKind,
        content,
        normalize(content),
        input.source ?? "automatic-learning",
        scope,
        JSON.stringify(input.applicableConditions ?? []),
        JSON.stringify(input.inapplicableConditions ?? []),
        confidence,
        input.expiresAt ?? null,
        1,
        input.supersedesId ?? null,
        null,
        status,
        riskLevel,
        origin,
        now,
        now
      );

      for (const ev of evidence) {
        db.prepare(
          "INSERT OR IGNORE INTO memory_sources(id, memory_id, path, hash, excerpt_hash, verified_at, stale) VALUES(?,?,?,?,?,?,0)"
        ).run(sha256(`${id}:${ev.path}:${ev.hash}`), id, ev.path, ev.hash, null, now);
      }

      if (input.supersedesId) {
        db.prepare("UPDATE memories SET status = 'retired', superseded_by_id = ? WHERE id = ?").run(id, input.supersedesId);
      }

      if (conflicts.length > 0) {
        db.prepare(
          "INSERT INTO audit_records(id, project_id, actor, action, target, allowed, reason, details_json, created_at) VALUES(?,?,?,?,?,?,?,?,?)"
        ).run(
          newId(),
          storage.projectId,
          "knowledge-lifecycle",
          "memory_conflict_detected",
          id,
          1,
          `New candidate conflicts with existing memories: ${conflicts.map((c) => c.id).join(", ")}`,
          JSON.stringify({ conflictWithIds: conflicts.map((c) => c.id), content }),
          now
        );
      }
    });

    return {
      memory: this.getMemoryById(storage, id)!,
      action: outcomeAction,
      conflictWithIds: conflicts.map((c) => c.id),
    };
  }

  // Record real retrieval / usage outcomes and auto-quarantine faulty memories (E04)
  recordMemoryOutcome(
    storage: StorageHandle,
    memoryId: string,
    outcome: {
      taskId?: string | null;
      vote: "helpful" | "harmful" | "neutral";
      contextHit?: boolean;
      reason?: string;
    }
  ): MemoryRecord {
    const now = nowIso();
    let becameQuarantined = false;

    storage.transaction((db) => {
      const row = db.prepare("SELECT * FROM memories WHERE id = ?").get(memoryId);
      if (!row) throw new Error(`Memory not found: ${memoryId}`);

      const useCount = Number(row.use_count ?? 0) + 1;
      const successCount = Number(row.success_count ?? 0) + (outcome.vote === "helpful" ? 1 : 0);
      const failureCount = Number(row.failure_count ?? 0) + (outcome.vote === "harmful" ? 1 : 0);
      let confidence = Number(row.confidence ?? 0.7);
      if (outcome.vote === "helpful") {
        confidence = Math.min(0.99, confidence + 0.08 * (1 - confidence));
      } else if (outcome.vote === "harmful") {
        confidence = Math.max(0.05, confidence - 0.25);
      }

      let status = String(row.status) as MemoryLifecycleStatus;
      // Quarantine memory when harmful feedback accumulates or confidence falls below threshold
      if (outcome.vote === "harmful" && (failureCount >= 2 || failureCount > successCount || confidence < 0.4)) {
        status = "quarantined";
        becameQuarantined = true;
      }

      db.prepare(`
        UPDATE memories SET
          use_count = ?, success_count = ?, failure_count = ?, confidence = ?, status = ?, last_verified_at = ?
        WHERE id = ?
      `).run(useCount, successCount, failureCount, Number(confidence.toFixed(4)), status, now, memoryId);

      db.prepare(
        "INSERT INTO memory_feedback(id, memory_id, task_id, vote, context_hit, reason, created_at) VALUES(?,?,?,?,?,?,?)"
      ).run(newId(), memoryId, outcome.taskId ?? null, outcome.vote, outcome.contextHit ? 1 : 0, outcome.reason ?? null, now);
    });

    if (becameQuarantined) {
      recordEventInStorage(storage, {
        type: "memory.rejected",
        taskId: outcome.taskId ?? null,
        payload: { memoryId, reason: outcome.reason ?? "Quarantined due to harmful counter-example" },
      });
    }

    return this.getMemoryById(storage, memoryId)!;
  }

  // Re-verify sources, expire old entries, demote stale memories
  maintain(storage: StorageHandle): {
    checked: number;
    markedStale: number;
    expired: number;
    quarantined: number;
  } {
    const now = nowIso();
    const rows = storage.db
      .prepare("SELECT id, expires_at, status, confidence, failure_count, success_count FROM memories WHERE status IN ('active','pending')")
      .all();

    let markedStale = 0;
    let expired = 0;
    let quarantined = 0;

    storage.transaction((db) => {
      for (const r of rows) {
        const id = String(r.id);
        if (r.expires_at && Date.parse(String(r.expires_at)) <= Date.now()) {
          db.prepare("UPDATE memories SET status = 'archived' WHERE id = ?").run(id);
          expired += 1;
          continue;
        }
        const sources = db.prepare("SELECT id, path, hash FROM memory_sources WHERE memory_id = ?").all(id);
        let anyChanged = false;
        for (const s of sources) {
          try {
            const cur = this.verifySourceFile(storage.projectRoot, String(s.path));
            if (cur.hash !== String(s.hash)) {
              db.prepare("UPDATE memory_sources SET stale = 1 WHERE id = ?").run(s.id);
              anyChanged = true;
            }
          } catch {
            db.prepare("UPDATE memory_sources SET stale = 1 WHERE id = ?").run(s.id);
            anyChanged = true;
          }
        }
        if (anyChanged && r.status === "active") {
          db.prepare("UPDATE memories SET status = 'stale', confidence = MAX(0.1, confidence - 0.2) WHERE id = ?").run(id);
          markedStale += 1;
        } else if (Number(r.failure_count ?? 0) > Number(r.success_count ?? 0) + 1 || Number(r.confidence) < 0.3) {
          db.prepare("UPDATE memories SET status = 'quarantined' WHERE id = ?").run(id);
          quarantined += 1;
        }
      }
    });

    void now;
    return { checked: rows.length, markedStale, expired, quarantined };
  }

  // Mine new memories from confirmed automatic feedback analyses
  autoExtractFromDiagnoses(storage: StorageHandle): AddMemoryOutcome[] {
    const clusters = storage.db
      .prepare(`
        SELECT error_fingerprint, normalized_error, COUNT(DISTINCT task_id) AS task_cnt
        FROM diagnoses
        WHERE project_id = ? AND status = 'confirmed' AND causal_verified = 1
        GROUP BY error_fingerprint
        HAVING task_cnt >= 2
      `)
      .all(storage.projectId);

    const outcomes: AddMemoryOutcome[] = [];
    for (const c of clusters) {
      const fp = String(c.error_fingerprint);
      const text = `Recurring verified pattern (${fp.slice(0, 8)}): ${String(c.normalized_error).slice(0, 180)}. Verify preconditions and run targeted check before completion.`;
      const res = this.addOrMergeMemory(storage, {
        type: "failure_pattern",
        content: text,
        source: `diagnosis-cluster:${fp}`,
        scope: ".",
        applicableConditions: ["when similar failure fingerprint occurs"],
        confidence: 0.78,
        riskLevel: "low",
        origin: "system_config",
        allowMerge: true,
        allowConflictPending: true,
      });
      outcomes.push(res);
    }
    return outcomes;
  }

  getMemoryById(storage: StorageHandle, id: string): MemoryRecord | null {
    const r = storage.db.prepare("SELECT * FROM memories WHERE id = ?").get(id);
    if (!r) return null;
    const sources = storage.db.prepare("SELECT path, hash, excerpt_hash, verified_at FROM memory_sources WHERE memory_id = ?").all(id);
    return this.hydrate(r, sources);
  }

  queryMemories(
    storage: StorageHandle,
    options: {
      scope?: string;
      type?: MemoryType;
      includePending?: boolean;
      includeStale?: boolean;
      includeQuarantined?: boolean;
      isGlobal?: boolean;
      limit?: number;
    } = {}
  ): MemoryRecord[] {
    const statuses: string[] = ["'active'"];
    if (options.includePending) statuses.push("'pending'");
    if (options.includeStale) statuses.push("'stale'");
    if (options.includeQuarantined) statuses.push("'quarantined'");

    const clauses = [`status IN (${statuses.join(",")})`];
    const params: unknown[] = [];

    if (options.isGlobal === true) {
      clauses.push("is_global = 1");
    } else if (options.isGlobal === false) {
      clauses.push("(project_id = ? OR is_global = 1)");
      params.push(storage.projectId);
    }
    if (options.type) {
      clauses.push("type = ?");
      params.push(options.type);
    }

    const rows = storage.queryPaged("memories", {
      whereSql: clauses.join(" AND "),
      params,
      orderBy: "confidence DESC, last_verified_at DESC",
      limit: options.limit ?? 200,
    }).items;

    return rows.map((r) => {
      const sources = storage.db
        .prepare("SELECT path, hash, excerpt_hash, verified_at FROM memory_sources WHERE memory_id = ?")
        .all(String(r.id));
      return this.hydrate(r, sources);
    });
  }

  retrieveForContext(
    storage: StorageHandle,
    goal: string,
    scope: string[] = ["."],
    maxTokenBudget = 1200
  ): Array<{ id: string; type: MemoryType; content: string; confidence: number; score: number }> {
    const candidates = this.queryMemories(storage, { isGlobal: false, limit: 1000 }).filter((m) =>
      scope.some((s) => s === "." || m.scope === "." || s === m.scope || s.startsWith(m.scope + "/") || m.scope.startsWith(s + "/"))
    );
    const ranked = rank(candidates, [goal, ...scope].join(" "), (m) =>
      [m.content, m.scope, ...m.applicableConditions].join(" ")
    );
    const selected: Array<{ id: string; type: MemoryType; content: string; confidence: number; score: number }> = [];
    let bytesUsed = 2;
    const byteLimit = maxTokenBudget;

    for (const { item, score } of ranked) {
      const entry = {
        id: item.id,
        type: item.type,
        content: item.content,
        confidence: item.confidence,
        score: Number((score * item.confidence).toFixed(4)),
      };
      const size = Buffer.byteLength(JSON.stringify(entry), "utf8") + 1;
      if (bytesUsed + size > byteLimit) break;
      bytesUsed += size;
      selected.push(entry);
      if (selected.length >= 10) break;
    }
    return selected;
  }

  private hydrate(r: Record<string, unknown>, sources: Record<string, unknown>[]): MemoryRecord {
    return {
      id: String(r.id),
      projectId: r.project_id ? String(r.project_id) : null,
      isGlobal: Number(r.is_global) === 1,
      type: String(r.type) as MemoryType,
      legacyKind: r.legacy_kind ? (String(r.legacy_kind) as MemoryRecord["legacyKind"]) : undefined,
      content: String(r.content),
      source: String(r.source),
      evidence: sources.map((s) => ({
        path: String(s.path),
        hash: String(s.hash),
        excerptHash: s.excerpt_hash ? String(s.excerpt_hash) : undefined,
        verifiedAt: String(s.verified_at),
      })),
      scope: String(r.scope),
      applicableConditions: JSON.parse(String(r.applicable_conditions_json ?? "[]")),
      inapplicableConditions: JSON.parse(String(r.inapplicable_conditions_json ?? "[]")),
      confidence: Number(r.confidence),
      createdAt: String(r.created_at),
      lastVerifiedAt: String(r.last_verified_at),
      useCount: Number(r.use_count),
      successCount: Number(r.success_count),
      failureCount: Number(r.failure_count),
      expiresAt: r.expires_at ? String(r.expires_at) : null,
      version: Number(r.version),
      supersedesId: r.supersedes_id ? String(r.supersedes_id) : null,
      supersededById: r.superseded_by_id ? String(r.superseded_by_id) : null,
      status: String(r.status) as MemoryLifecycleStatus,
      riskLevel: String(r.risk_level) as MemoryRecord["riskLevel"],
      origin: String(r.origin) as TrustOrigin,
    };
  }
}
