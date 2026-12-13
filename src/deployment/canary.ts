import type { CanaryRecord, CanaryStatus, DeploymentObjectType } from "../core/types.js";
import { newId, nowIso, sha256 } from "../core/utils.js";
import { recordEventInStorage } from "../events/bus.js";
import { KnowledgeLifecycleManager } from "../learning/knowledge-lifecycle.js";
import { PromotionManager } from "./manager.js";
import type { StorageHandle } from "../storage/store.js";

export interface CanaryStartInput {
  versionId: string;
  parentVersionId?: string | null;
  objectType: DeploymentObjectType;
  targetId: string;
  targetHost?: string | null;
  taskTypeFilter?: string | null;
  initialPercent?: number;
  minSampleSize?: number;
  observationWindowHours?: number;
}

export interface CanaryObservationInput {
  canaryId: string;
  group: "control" | "treatment";
  taskId?: string;
  success: boolean;
  regression?: boolean;
  userCorrected?: boolean;
  falseCompletion?: boolean;
  durationMs?: number;
  calls?: number;
  costUsd?: number;
  contextHitRate?: number;
  bootFailed?: boolean;
  migrationFailed?: boolean;
  hostAdapterFailed?: boolean;
}

export class CanaryReleaseManager {
  private readonly promotion = new PromotionManager();
  private readonly knowledge = new KnowledgeLifecycleManager();

  startCanary(storage: StorageHandle, input: CanaryStartInput): CanaryRecord {
    const id = newId();
    const now = nowIso();
    const record: CanaryRecord = {
      id,
      projectId: storage.projectId,
      versionId: input.versionId,
      parentVersionId: input.parentVersionId ?? null,
      objectType: input.objectType,
      targetId: input.targetId,
      targetHost: input.targetHost ?? null,
      taskTypeFilter: input.taskTypeFilter ?? null,
      rolloutPercent: Math.max(1, Math.min(100, input.initialPercent ?? 20)),
      minSampleSize: Math.max(1, input.minSampleSize ?? 3),
      observationWindowHours: input.observationWindowHours ?? 24,
      controlSamples: 0,
      treatmentSamples: 0,
      controlSuccesses: 0,
      treatmentSuccesses: 0,
      consecutiveFailures: 0,
      status: "active",
      startedAt: now,
      updatedAt: now,
      decidedAt: null,
      reason: null,
    };

    storage.transaction((db) => {
      db.prepare(`
        INSERT INTO canary_results(
          id, project_id, version_id, parent_version_id, object_type, target_id, target_host,
          task_type_filter, rollout_percent, min_sample_size, observation_window_hours,
          control_samples, treatment_samples, control_successes, treatment_successes,
          consecutive_failures, status, reason, started_at, updated_at, decided_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,0,0,0,0,0,'active',NULL,?,?,NULL)
      `).run(
        record.id,
        record.projectId,
        record.versionId,
        record.parentVersionId,
        record.objectType,
        record.targetId,
        record.targetHost,
        record.taskTypeFilter,
        record.rolloutPercent,
        record.minSampleSize,
        record.observationWindowHours,
        record.startedAt,
        record.updatedAt
      );
      db.prepare("UPDATE version_lineage SET state = 'canary' WHERE id = ?").run(record.versionId);
    });
    return record;
  }

  // Deterministic assignment between treatment (canary) and control group
  routeTask(
    storage: StorageHandle,
    canaryId: string,
    context: { taskId: string; host?: string; taskType?: string }
  ): "treatment" | "control" | "excluded" {
    const rec = this.getCanary(storage, canaryId);
    if (!rec || !["active", "expanding"].includes(rec.status)) return "excluded";
    if (rec.targetHost && context.host && rec.targetHost !== context.host) return "excluded";
    if (rec.taskTypeFilter && context.taskType && !context.taskType.includes(rec.taskTypeFilter)) return "excluded";
    const bucket = parseInt(sha256(`${canaryId}:${context.taskId}`).slice(0, 8), 16) % 100;
    return bucket < rec.rolloutPercent ? "treatment" : "control";
  }

  recordObservation(storage: StorageHandle, obs: CanaryObservationInput): {
    canary: CanaryRecord;
    action: "observing" | "expanded" | "stabilized" | "rolled_back";
    rollbackResult?: ReturnType<PromotionManager["rollback"]>;
  } {
    const rec = this.getCanary(storage, obs.canaryId);
    if (!rec) throw new Error(`Canary not found: ${obs.canaryId}`);
    if (["rolled_back", "stable", "stopped"].includes(rec.status)) {
      return { canary: rec, action: rec.status === "stable" ? "stabilized" : "rolled_back" };
    }

    const now = nowIso();
    let controlSamples = rec.controlSamples;
    let controlSuccesses = rec.controlSuccesses;
    let treatmentSamples = rec.treatmentSamples;
    let treatmentSuccesses = rec.treatmentSuccesses;
    let consecutiveFailures = rec.consecutiveFailures;

    if (obs.group === "control") {
      controlSamples += 1;
      if (obs.success && !obs.regression && !obs.falseCompletion) controlSuccesses += 1;
    } else {
      treatmentSamples += 1;
      const cleanSuccess =
        obs.success &&
        !obs.regression &&
        !obs.falseCompletion &&
        !obs.userCorrected &&
        !obs.bootFailed &&
        !obs.migrationFailed &&
        !obs.hostAdapterFailed;
      if (cleanSuccess) {
        treatmentSuccesses += 1;
        consecutiveFailures = 0;
      } else {
        consecutiveFailures += 1;
      }
    }

    // Regression detection criteria
    const severeFault = Boolean(obs.bootFailed || obs.migrationFailed || obs.hostAdapterFailed);
    const qualityRegression = Boolean(obs.regression || obs.falseCompletion || (obs.group === "treatment" && !obs.success));
    const controlRate = controlSamples > 0 ? controlSuccesses / controlSamples : 1;
    const treatmentRate = treatmentSamples > 0 ? treatmentSuccesses / treatmentSamples : 1;
    const rateDegraded =
      treatmentSamples >= 2 && controlSamples >= 2 && treatmentRate + 0.15 < controlRate;
    const contextDegraded = obs.contextHitRate !== undefined && obs.contextHitRate < 0.2;

    if (
      obs.group === "treatment" &&
      (severeFault || consecutiveFailures >= 2 || (qualityRegression && obs.regression) || obs.falseCompletion || rateDegraded || contextDegraded)
    ) {
      const reasonParts: string[] = [];
      if (severeFault) reasonParts.push("critical boot/migration/host failure");
      if (obs.regression) reasonParts.push("regression detected in live task");
      if (obs.falseCompletion) reasonParts.push("false completion detected");
      if (consecutiveFailures >= 2) reasonParts.push(`consecutive failures (${consecutiveFailures})`);
      if (rateDegraded) reasonParts.push(`treatment rate (${treatmentRate.toFixed(2)}) < control (${controlRate.toFixed(2)})`);
      if (contextDegraded) reasonParts.push("context hit rate degraded");
      const reason = `Canary regression: ${reasonParts.join(", ")}`;

      // 1-7: Stop rollout, isolate version, save diagnosis, restore stable version + copies, verify rollback
      let rollbackResult: ReturnType<PromotionManager["rollback"]> | undefined;
      let rollbackErrorMsg: string | null = null;
      try {
        rollbackResult = this.promotion.rollback(storage, rec.versionId, reason);
      } catch (rbErr) {
        rollbackErrorMsg = rbErr instanceof Error ? rbErr.message : String(rbErr);
      }
      const rollbackFinalStatus: CanaryStatus =
        rollbackResult && !rollbackResult.rolledBack ? "stopped" : "rolled_back";

      storage.transaction((db) => {
        db.prepare(`
          UPDATE canary_results SET
            control_samples = ?, treatment_samples = ?, control_successes = ?, treatment_successes = ?,
            consecutive_failures = ?, status = ?, reason = ?, updated_at = ?, decided_at = ?
          WHERE id = ?
        `).run(
          controlSamples,
          treatmentSamples,
          controlSuccesses,
          treatmentSuccesses,
          consecutiveFailures,
          rollbackFinalStatus,
          rollbackErrorMsg ? `${reason} (rollback warning: ${rollbackErrorMsg})` : reason,
          now,
          now,
          rec.id
        );

        db.prepare(`
          INSERT INTO diagnoses(id, project_id, task_id, error_fingerprint, normalized_error, hypothesis, confidence, causal_verified, status, evidence_json, counter_examples_json, actions_json, created_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
        `).run(
          newId(),
          storage.projectId,
          obs.taskId ?? rec.id,
          sha256(`canary:${rec.targetId}:${reason}`).slice(0, 24),
          reason,
          `Canary rollout of ${rec.objectType}:${rec.targetId} (${rec.versionId}) caused live degradation`,
          0.92,
          1,
          "confirmed",
          JSON.stringify([`canary:${rec.id}`, ...(obs.taskId ? [`task:${obs.taskId}`] : [])]),
          JSON.stringify([]),
          JSON.stringify(["prevent_pattern_repromotion", "generate_follow_up_goal"]),
          now
        );

        // 10: Generate follow-up improvement goal
        db.prepare(`
          INSERT INTO evolution_goals(id, project_id, target_type, target_id, reason, priority, evidence_json, status, created_at, updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?)
        `).run(
          newId(),
          storage.projectId,
          rec.objectType,
          rec.targetId,
          `Investigate and fix canary regression from version ${rec.versionId}: ${reason}`,
          95,
          JSON.stringify([rec.id]),
          "pending",
          now,
          now
        );
      });

      // 8: Record failure lesson
      try {
        this.knowledge.addOrMergeMemory(storage, {
          type: "failure_pattern",
          content: `Canary version ${rec.versionId.slice(0, 8)} for ${rec.targetId} rolled back: ${reason}`,
          source: `canary:${rec.id}`,
          scope: ".",
          confidence: 0.85,
          riskLevel: "low",
          origin: "acceptance_gate",
          allowConflictPending: true,
        });
      } catch (memErr) {
        storage.transaction((db) => {
          db.prepare(
            "INSERT INTO audit_records(id, project_id, actor, action, target, allowed, reason, details_json, created_at) VALUES(?,?,?,?,?,?,?,?,?)"
          ).run(
            newId(),
            storage.projectId,
            "canary-release-manager",
            "canary_memory_log_skipped",
            rec.id,
            1,
            memErr instanceof Error ? memErr.message : String(memErr),
            "{}",
            now
          );
        });
      }

      recordEventInStorage(storage, {
        type: "regression.detected",
        taskId: obs.taskId ?? null,
        payload: { canaryId: rec.id, versionId: rec.versionId, reason },
      });

      return { canary: this.getCanary(storage, rec.id)!, action: "rolled_back", rollbackResult };
    }

    // Must never declare stable without real treatment observations meeting minSampleSize!
    // Allow recovery from an isolated transient failure once subsequent observations maintain >= 80% success.
    let nextStatus: CanaryStatus = rec.status;
    let nextPercent = rec.rolloutPercent;
    let action: "observing" | "expanded" | "stabilized" = "observing";
    let decidedAt: string | null = null;

    const currentTreatRate = treatmentSamples > 0 ? treatmentSuccesses / treatmentSamples : 0;
    const minNeededForRecovery = treatmentSuccesses === treatmentSamples ? rec.minSampleSize : Math.max(rec.minSampleSize + 2, 4);
    const meetsStabilityGate =
      treatmentSamples >= minNeededForRecovery &&
      consecutiveFailures === 0 &&
      currentTreatRate >= Math.max(0.8, controlSamples > 0 ? controlRate - 0.05 : 0.8);

    if (meetsStabilityGate) {
      if (rec.rolloutPercent < 100) {
        nextPercent = Math.min(100, rec.rolloutPercent >= 50 ? 100 : 50);
        nextStatus = nextPercent === 100 ? "stable" : "expanding";
        action = nextStatus === "stable" ? "stabilized" : "expanded";
        if (nextStatus === "stable") decidedAt = now;
      } else {
        nextStatus = "stable";
        action = "stabilized";
        decidedAt = now;
      }
    }

    storage.transaction((db) => {
      db.prepare(`
        UPDATE canary_results SET
          control_samples = ?, treatment_samples = ?, control_successes = ?, treatment_successes = ?,
          consecutive_failures = ?, rollout_percent = ?, status = ?, updated_at = ?, decided_at = COALESCE(?, decided_at)
        WHERE id = ?
      `).run(
        controlSamples,
        treatmentSamples,
        controlSuccesses,
        treatmentSuccesses,
        consecutiveFailures,
        nextPercent,
        nextStatus,
        now,
        decidedAt,
        rec.id
      );
      if (nextStatus === "stable") {
        db.prepare("UPDATE version_lineage SET state = 'stable' WHERE id = ?").run(rec.versionId);
        db.prepare("UPDATE deployment_versions SET state = 'stable' WHERE id = ?").run(rec.versionId);
      }
    });

    return { canary: this.getCanary(storage, rec.id)!, action };
  }

  getCanary(storage: StorageHandle, id: string): CanaryRecord | null {
    const r = storage.db.prepare("SELECT * FROM canary_results WHERE id = ?").get(id);
    if (!r) return null;
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      versionId: String(r.version_id),
      parentVersionId: r.parent_version_id ? String(r.parent_version_id) : null,
      objectType: String(r.object_type) as DeploymentObjectType,
      targetId: String(r.target_id),
      targetHost: r.target_host ? String(r.target_host) : null,
      taskTypeFilter: r.task_type_filter ? String(r.task_type_filter) : null,
      rolloutPercent: Number(r.rollout_percent),
      minSampleSize: Number(r.min_sample_size),
      observationWindowHours: Number(r.observation_window_hours),
      controlSamples: Number(r.control_samples),
      treatmentSamples: Number(r.treatment_samples),
      controlSuccesses: Number(r.control_successes),
      treatmentSuccesses: Number(r.treatment_successes),
      consecutiveFailures: Number(r.consecutive_failures),
      status: String(r.status) as CanaryStatus,
      startedAt: String(r.started_at),
      updatedAt: String(r.updated_at),
      decidedAt: r.decided_at ? String(r.decided_at) : null,
      reason: r.reason ? String(r.reason) : null,
    };
  }
}
