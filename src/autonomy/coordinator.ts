import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { BudgetManager } from "../budgeting/manager.js";
import { loadConfig } from "../core/config.js";
import { newId, nowIso } from "../core/utils.js";
import { CanaryReleaseManager } from "../deployment/canary.js";
import { PromotionManager } from "../deployment/manager.js";
import { recordEventInStorage } from "../events/bus.js";
import { ExperimentEngine } from "../experiments/engine.js";
import { AutomaticFeedbackEngine } from "../feedback/engine.js";
import { KnowledgeLifecycleManager } from "../learning/knowledge-lifecycle.js";
import { MetaEvolutionEngine } from "../meta-evolution/engine.js";
import { RecoveryKernel } from "../recovery/kernel.js";
import { SkillEvolutionEngine } from "../skills-evolution/engine.js";
import { synthesizeEvidenceBasedCandidate } from "../skills-evolution/synthesizer.js";
import type { StorageHandle } from "../storage/store.js";

export interface CoordinatorCycleReport {
  cycleId: string;
  at: string;
  orphanBudgetsReconciled: number;
  tasksAnalyzed: number;
  memoriesExtracted: number;
  skillCandidatesGenerated: number;
  experimentsEvaluated: number;
  promotionsApplied: number;
  canariesUpdated: number;
  canariesRolledBack: number;
  hypothesesDiscovered: number;
  idleSleep: boolean;
  phase: string;
}

// Unified coordinator linking Task Execution -> Feedback & Learning -> Skill/Meta Evolution -> Canary & Rollback.
export class AutonomyCoordinator {
  private readonly feedback = new AutomaticFeedbackEngine();
  private readonly knowledge = new KnowledgeLifecycleManager();
  private readonly skillEvo = new SkillEvolutionEngine();
  private readonly experiments = new ExperimentEngine();
  private readonly promotion = new PromotionManager();
  private readonly canary = new CanaryReleaseManager();
  private readonly meta = new MetaEvolutionEngine();

  runCycle(
    storage: StorageHandle,
    options: {
      applySkills?: boolean;
      targetSkills?: string[];
      canaryMinSamples?: number;
      devloopHome?: string;
    } = {}
  ): CoordinatorCycleReport {
    const cfg = loadConfig(storage.projectRoot, { devloopHome: options.devloopHome }).config;
    const cycleId = newId();
    const at = nowIso();

    // 1. Recovery Kernel & Budget consistency check
    const kernelCheck = new RecoveryKernel(options.devloopHome).verifyIntegrity();
    if (!kernelCheck.healthy) {
      storage.transaction((db) => {
        db.prepare(
          "INSERT INTO audit_records(id, project_id, actor, action, target, allowed, reason, details_json, created_at) VALUES(?,?,?,?,?,?,?,?,?)"
        ).run(
          newId(),
          storage.projectId,
          "autonomy-coordinator",
          "recovery_kernel_unhealthy",
          "kernel",
          0,
          kernelCheck.issues.join("; "),
          JSON.stringify(kernelCheck),
          at
        );
      });
    }
    const budgetMgr = new BudgetManager(storage.projectRoot);
    const orphanBudgetsReconciled = budgetMgr.reconcileOrphanReservations(storage);

    // 2. Analyze newly closed tasks lacking automatic feedback
    const closedTasks = storage.db
      .prepare(`
        SELECT t.id FROM tasks t
        LEFT JOIN feedback f ON f.task_id = t.id AND f.source = 'automatic-feedback-engine'
        WHERE t.project_id = ? AND t.phase IN ('completed','cancelled') AND f.id IS NULL
      `)
      .all(storage.projectId);

    let tasksAnalyzed = 0;
    for (const row of closedTasks) {
      this.feedback.analyzeTask(storage, String(row.id));
      tasksAnalyzed += 1;
    }

    // 3. Knowledge mining & lifecycle maintenance
    const extracted = cfg.learning.automaticMining ? this.knowledge.autoExtractFromDiagnoses(storage) : [];
    if (cfg.learning.memoryMaintenance) this.knowledge.maintain(storage);

    // 4. Advance active Canary deployments with observations from newly closed tasks
    let canariesUpdated = 0;
    let canariesRolledBack = 0;
    const activeCanaries = storage.db
      .prepare("SELECT id, target_id, object_type, started_at FROM canary_results WHERE project_id = ? AND status IN ('active','expanding')")
      .all(storage.projectId);

    for (const c of activeCanaries) {
      const targetSkill = String(c.target_id);
      const recentTasks = storage.db
        .prepare("SELECT id, phase, feedback_json, checks_json FROM tasks WHERE project_id = ? AND phase IN ('completed','cancelled') AND ended_at >= ?")
        .all(storage.projectId, String(c.started_at));
      for (const rt of recentTasks) {
        const fb = rt.feedback_json ? JSON.parse(String(rt.feedback_json)) : {};
        const checks = JSON.parse(String(rt.checks_json ?? "[]")) as Array<{ ok: boolean }>;
        if (!Array.isArray(fb.skills) || !fb.skills.includes(targetSkill)) continue;
        // Avoid double-counting the same task in canary
        const alreadyObserved = storage.db
          .prepare("SELECT id FROM audit_records WHERE project_id = ? AND action = 'canary_task_observed' AND target = ?")
          .get(storage.projectId, `${String(c.id)}:${String(rt.id)}`);
        if (alreadyObserved) continue;

        const obsRes = this.canary.recordObservation(storage, {
          canaryId: String(c.id),
          group: "treatment",
          taskId: String(rt.id),
          success: String(rt.phase) === "completed" && checks.every((k) => k.ok),
          regression: Boolean(fb.regression),
          userCorrected: Boolean(fb.corrected),
          falseCompletion: Boolean(fb.falseCompletion),
        });
        storage.transaction((db) => {
          db.prepare(
            "INSERT INTO audit_records(id, project_id, actor, action, target, allowed, reason, details_json, created_at) VALUES(?,?,?,?,?,?,?,?,?)"
          ).run(
            newId(),
            storage.projectId,
            "autonomy-coordinator",
            "canary_task_observed",
            `${String(c.id)}:${String(rt.id)}`,
            1,
            obsRes.action,
            "{}",
            nowIso()
          );
        });
        canariesUpdated += 1;
        if (obsRes.action === "rolled_back") canariesRolledBack += 1;
      }
    }

    // 5. Skill Evolution when enabled & idle
    let skillCandidatesGenerated = 0;
    let experimentsEvaluated = 0;
    let promotionsApplied = 0;

    if (options.applySkills && kernelCheck.healthy && cfg.evolution.enabled && cfg.evolution.skills) {
      const skillIds = options.targetSkills?.length
        ? options.targetSkills
        : this.skillEvo.listBundledSkillIds(storage.projectRoot).slice(0, 3);

      for (const skillId of skillIds) {
        const hasPendingCanary = activeCanaries.some((c) => String(c.target_id) === skillId);
        if (hasPendingCanary) continue;

        const skillFile = join(storage.projectRoot, "skills", skillId, "SKILL.md");
        if (!existsSync(skillFile)) continue;

        const candidates = this.skillEvo.generateCandidates(storage, skillId, {
          strategies: ["A_MINIMAL", "C_CONDENSE", "D_ADD_CONSTRAINT", "E_REMOVE_BAD", "I_DESCRIPTION", "J_OFFLOAD_REF", "H_GENERATED"],
          customSynthFn: (before) => synthesizeEvidenceBasedCandidate(storage, skillId, before),
        });
        skillCandidatesGenerated += candidates.length;
        if (!candidates.length) continue;

        let bestCandidate: { spec: (typeof candidates)[number]; delta: number; experimentId: string } | null = null;
        for (const cand of candidates.slice(0, 2)) {
          const report = this.experiments.runPairedExperiment(storage, {
            kind: "skill",
            targetId: skillId,
            targetPath: `skills/${skillId}/SKILL.md`,
            baselineContent: cand.beforeContent,
            candidateContent: cand.afterContent,
            devEvaluator: { type: "builtin-skill" },
            holdoutEvaluator: { type: "builtin-skill" },
            repeat: 2,
          });
          experimentsEvaluated += 1;
          if (report.eligible && report.holdoutComparison) {
            if (!bestCandidate || report.holdoutComparison.delta > bestCandidate.delta) {
              bestCandidate = { spec: cand, delta: report.holdoutComparison.delta, experimentId: report.experimentId };
            }
          }
        }

        if (bestCandidate && cfg.promotion.automatic) {
          const currentDisk = readFileSync(skillFile, "utf8");
          if (currentDisk === bestCandidate.spec.beforeContent) {
            const promo = this.promotion.promote(storage, {
              objectType: "skill",
              targetId: skillId,
              versionTag: `auto-${bestCandidate.spec.strategy.toLowerCase()}-${bestCandidate.spec.id.slice(0, 6)}`,
              sourceKind: "autonomy-coordinator",
              experimentId: bestCandidate.experimentId,
              promotionReason: bestCandidate.spec.reason,
              files: [
                {
                  relativePath: `skills/${skillId}/SKILL.md`,
                  content: bestCandidate.spec.afterContent,
                },
                ...(bestCandidate.spec.auxiliaryFiles ?? []),
              ],
            });
            if (promo.promoted) {
              promotionsApplied += 1;
              if (cfg.promotion.canary) {
                this.canary.startCanary(storage, {
                  versionId: promo.versionId,
                  objectType: "skill",
                  targetId: skillId,
                  minSampleSize: options.canaryMinSamples ?? cfg.promotion.canaryMinSamples,
                  observationWindowHours: cfg.promotion.canaryWindowHours,
                });
              }
            }
          }
        }
      }
    }

    // 6. Idle hypothesis discovery / sleep decision
    const research = this.meta.discoverResearchHypotheses(storage);
    const didWork =
      tasksAnalyzed > 0 ||
      extracted.length > 0 ||
      experimentsEvaluated > 0 ||
      promotionsApplied > 0 ||
      canariesUpdated > 0 ||
      research.hypotheses.length > 0;

    recordEventInStorage(storage, {
      type: "evolution.started",
      payload: { cycleId, tasksAnalyzed, experimentsEvaluated, promotionsApplied, idleSleep: !didWork },
    });

    return {
      cycleId,
      at,
      orphanBudgetsReconciled,
      tasksAnalyzed,
      memoriesExtracted: extracted.length,
      skillCandidatesGenerated,
      experimentsEvaluated,
      promotionsApplied,
      canariesUpdated,
      canariesRolledBack,
      hypothesesDiscovered: research.hypotheses.length,
      idleSleep: !didWork,
      phase: canariesRolledBack > 0 ? "rolled-back" : promotionsApplied > 0 ? "observing" : didWork ? "active" : "idle",
    };
  }
}
