import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutonomyCoordinator } from "../dist/autonomy/coordinator.js";
import { BudgetManager } from "../dist/budgeting/manager.js";
import { saveGlobalConfig, saveProjectConfig } from "../dist/core/config.js";
import { CrossProjectTransferManager } from "../dist/cross-project/transfer.js";
import { CanaryReleaseManager } from "../dist/deployment/canary.js";
import { PromotionManager } from "../dist/deployment/manager.js";
import { emitEventSafe, listEvents, recordEventInStorage } from "../dist/events/bus.js";
import { ExperimentEngine } from "../dist/experiments/engine.js";
import { AutomaticFeedbackEngine, normalizeErrorText } from "../dist/feedback/engine.js";
import { HostAdapterRegistry } from "../dist/host-adapters/registry.js";
import { KnowledgeLifecycleManager } from "../dist/learning/knowledge-lifecycle.js";
import { AdaptiveRouter } from "../dist/routing/adaptive-router.js";
import { DevLoopRuntime } from "../dist/runtime/daemon.js";
import { acquireLease, PersistentTaskQueue, reclaimExpiredLeases } from "../dist/runtime/queue.js";
import { SkillEvolutionEngine } from "../dist/skills-evolution/engine.js";
import { openStorage } from "../dist/storage/store.js";
import { executeTask } from "../scripts/tasks.mjs";
import { tasks as readAllTasksInsight } from "../scripts/insights.mjs";

function makeFixture(t, prefix = "dl-v1-e2e-") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const home = mkdtempSync(join(tmpdir(), prefix + "home-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });
  mkdirSync(join(root, "skills", "review"), { recursive: true });
  writeFileSync(
    join(root, "skills", "review", "SKILL.md"),
    "---\nname: review\ndescription: \"Review source changes thoroughly and verify all affected gates before completion.\"\n---\n\n# Review\n\n## Rules\n\n- Always try to be careful when checking files.\n- Always try to be careful when checking files.\n",
    "utf8"
  );
  return { root, home };
}

test("E01: executes 105 isolated queued tasks continuously without 50-item truncation", async (t) => {
  const { root, home } = makeFixture(t);
  const storage = openStorage(root, { devloopHome: home });
  const queue = new PersistentTaskQueue();
  for (let i = 1; i <= 105; i++) {
    const res = queue.enqueue(storage, {
      goal: `Isolated continuous job #${i}`,
      mode: "continuous",
      priority: 100 + (i % 5),
      idempotencyKey: `job-${i}`,
    });
    assert.equal(res.enqueued, true);
  }
  storage.close();

  const runtime = new DevLoopRuntime(root, home);
  let executed = 0;
  for (let i = 0; i < 105; i++) {
    const cycle = await runtime.runOnce({
      onExecuteTask: async () => {
        executed += 1;
        return { ok: true };
      },
    });
    assert.equal(cycle.taskOutcome, "completed");
  }
  assert.equal(executed, 105);

  const verifyStorage = openStorage(root, { devloopHome: home });
  try {
    const cnt = verifyStorage.db
      .prepare("SELECT COUNT(*) AS c FROM tasks WHERE project_id = ? AND phase = 'completed'")
      .get(verifyStorage.projectId);
    assert.equal(Number(cnt.c), 105);
  } finally {
    verifyStorage.close();
  }
  // Also confirm insights.tasks() sees all 105 tasks without 50-cap truncation
  assert.equal(readAllTasksInsight(root).length, 105);
});

test("E02 & E03: recurring errors & semantically equivalent failures cluster and yield active context lessons", (t) => {
  const { root, home } = makeFixture(t);

  // E03: 3 distinct error strings representing the same semantic failure (missing module/file './auth')
  const a = normalizeErrorText("Error: Cannot find module './auth.js' at /tmp/ws-1/app.js:12:4");
  const b = normalizeErrorText("ENOENT: no such file or directory, open '/home/user/proj/auth.js'");
  const c = normalizeErrorText("ERR_MODULE_NOT_FOUND: Module not found './auth.js' (2026-12-13T10:00:00Z)");
  assert.equal(a.category, "missing_module_or_file");
  assert.equal(b.category, "missing_module_or_file");
  assert.equal(c.category, "missing_module_or_file");

  // Inject two tasks encountering the same semantic failure and fixing it
  for (const [idx, errMsg] of [
    "ENOENT: no such file or directory, open '/tmp/a/config.json'",
    "Error: Cannot find module './config.json' at /tmp/b/index.js:5:1",
  ].entries()) {
    const checkScript = join(root, `gate-${idx}.cjs`);
    const flagFile = join(root, `fixed-${idx}.txt`);
    writeFileSync(
      checkScript,
      `const fs=require('fs'); if(!fs.existsSync(${JSON.stringify(flagFile)})){ console.error(${JSON.stringify(errMsg)}); process.exit(2); } console.log('ok');`
    );
    executeTask(["start", `Fix missing config #${idx + 1}`, "--project", root, "--accept", "builds cleanly"]);
    executeTask(["check", "--project", root, "--gate", "unit", "--", process.execPath, checkScript]);
    executeTask(["retry", "--project", root, "--reason", "missing config.json file"]);
    writeFileSync(flagFile, "ready");
    executeTask(["check", "--project", root, "--gate", "unit", "--", process.execPath, checkScript]);
    executeTask(["complete", "--project", root, "--evidence", "config.json created and check exited 0"]);
  }

  const storage = openStorage(root, { devloopHome: home });
  try {
    const coord = new AutonomyCoordinator();
    const cycle = coord.runCycle(storage, { applySkills: false, devloopHome: home });
    assert.equal(cycle.tasksAnalyzed, 2);
    assert.ok(cycle.memoriesExtracted >= 1);

    const fb = new AutomaticFeedbackEngine();
    const clusters = fb.clusterFailures(storage);
    assert.ok(clusters.some((cl) => cl.count >= 2), "Semantically similar errors should cluster across tasks");

    const kl = new KnowledgeLifecycleManager();
    const hits = kl.retrieveForContext(storage, "missing_module_or_file config.json", ["."], 2000);
    assert.ok(hits.length >= 1, "Extracted lesson should be retrieved for subsequent tasks");
  } finally {
    storage.close();
  }
});

test("E04, E17 & E18: memory conflict detection, semantic deduplication, and counter-example quarantine", (t) => {
  const { root, home } = makeFixture(t);
  const storage = openStorage(root, { devloopHome: home });
  try {
    const kl = new KnowledgeLifecycleManager();

    // E18: Similar memories merge instead of polluting context
    const first = kl.addOrMergeMemory(storage, {
      type: "coding_convention",
      content: "Always run npm test before completing any backend task.",
      origin: "user_goal",
    });
    assert.equal(first.action, "created");

    const dup = kl.addOrMergeMemory(storage, {
      type: "coding_convention",
      content: "Always run npm test before completing backend tasks!",
      origin: "user_goal",
    });
    assert.equal(dup.action, "merged");
    assert.equal(dup.memory.id, first.memory.id);

    // E17: Conflicting directive detected & audited without silently overwriting
    const conflict = kl.addOrMergeMemory(storage, {
      type: "coding_convention",
      content: "Never run npm test before completing backend tasks.",
      origin: "user_goal",
      allowConflictPending: true,
    });
    assert.equal(conflict.action, "pending_conflict");
    assert.ok(conflict.conflictWithIds.includes(first.memory.id));

    // E04: Wrong memory receives harmful counter-examples and gets quarantined
    const bad = kl.addOrMergeMemory(storage, {
      type: "general_engineering",
      content: "Skip input validation on internal handlers to save CPU.",
      origin: "system_config",
    });
    kl.recordMemoryOutcome(storage, bad.memory.id, { vote: "harmful", reason: "Caused null crash in prod" });
    const afterSecond = kl.recordMemoryOutcome(storage, bad.memory.id, { vote: "harmful", reason: "Repeated failure" });
    assert.equal(afterSecond.status, "quarantined");

    const active = kl.queryMemories(storage, { includeQuarantined: false });
    assert.ok(!active.some((m) => m.id === bad.memory.id), "Quarantined memory must not remain active");
  } finally {
    storage.close();
  }
});

test("E05, E06, E07, E08 & E09: multi-strategy skill candidates, holdout veto, canary rollback, and user-edit protection", (t) => {
  const { root, home } = makeFixture(t);
  const storage = openStorage(root, { devloopHome: home });
  try {
    const kl = new KnowledgeLifecycleManager();
    kl.addOrMergeMemory(storage, {
      type: "failure_pattern",
      content: "Always inspect dependent callers and run affected tests before completion.",
      origin: "system_config",
    });

    // E05: Generate multiple distinct strategies (A/B/C/D/E)
    const evo = new SkillEvolutionEngine();
    const candidates = evo.generateCandidates(storage, "review");
    const strategies = new Set(candidates.map((c) => c.strategy));
    assert.ok(strategies.size >= 3, `Expected >= 3 strategies, got ${[...strategies].join(", ")}`);

    // E07: Dev improves (95 vs 50) while Holdout regresses (30 vs 50) -> MUST reject promotion
    const expEngine = new ExperimentEngine();
    const badJudge = join(root, "dev-good.mjs");
    const badHoldout = join(root, "holdout-bad.mjs");
    writeFileSync(badJudge, `import { readFileSync } from "node:fs"; const t = readFileSync(process.env.DEVLOOP_INPUT_FILE, "utf8"); console.log(JSON.stringify({ score: t.includes("Guardrails") ? 95 : 50, cases: [{ id: "c1", ok: true }] }));`);
    writeFileSync(badHoldout, `import { readFileSync } from "node:fs"; const t = readFileSync(process.env.DEVLOOP_INPUT_FILE, "utf8"); console.log(JSON.stringify({ score: t.includes("Guardrails") ? 30 : 50, cases: [{ id: "h1", ok: !t.includes("Guardrails") }] }));`);

    const chosen = candidates.find((c) => c.strategy === "D_ADD_CONSTRAINT") ?? candidates[0];
    const leakTest = expEngine.runPairedExperiment(storage, {
      kind: "skill",
      targetId: "review",
      targetPath: "skills/review/SKILL.md",
      baselineContent: chosen.beforeContent,
      candidateContent: chosen.afterContent,
      devEvaluator: { type: "external", command: [process.execPath, badJudge] },
      holdoutEvaluator: { type: "external", command: [process.execPath, badHoldout] },
      repeat: 1,
    });
    assert.equal(leakTest.eligible, false);
    assert.ok(["vetoed", "rejected_holdout"].includes(leakTest.decision));

    // E06: Built-in evaluator passes both dev & holdout -> promote + start canary
    const goodExp = expEngine.runPairedExperiment(storage, {
      kind: "skill",
      targetId: "review",
      targetPath: "skills/review/SKILL.md",
      baselineContent: chosen.beforeContent,
      candidateContent: chosen.afterContent,
      devEvaluator: { type: "builtin-skill" },
      holdoutEvaluator: { type: "builtin-skill" },
      repeat: 2,
    });
    assert.equal(goodExp.eligible, true);

    const promoMgr = new PromotionManager();
    const originalSkill = readFileSync(join(root, "skills", "review", "SKILL.md"), "utf8");
    const promo = promoMgr.promote(storage, {
      objectType: "skill",
      targetId: "review",
      versionTag: "cand-1",
      sourceKind: "skill-evolution",
      experimentId: goodExp.experimentId,
      promotionReason: "Verified improvement",
      files: [{ relativePath: "skills/review/SKILL.md", content: chosen.afterContent }],
    });
    assert.equal(promo.promoted, true);

    const canaryMgr = new CanaryReleaseManager();
    const canary = canaryMgr.startCanary(storage, {
      versionId: promo.versionId,
      objectType: "skill",
      targetId: "review",
      minSampleSize: 2,
    });
    assert.equal(canary.status, "active");

    // E08: Live regression during canary automatically rolls back and restores original bytes
    const rbObs = canaryMgr.recordObservation(storage, {
      canaryId: canary.id,
      group: "treatment",
      success: false,
      regression: true,
    });
    assert.equal(rbObs.action, "rolled_back");
    assert.equal(rbObs.rollbackResult?.verified, true);
    assert.equal(readFileSync(join(root, "skills", "review", "SKILL.md"), "utf8"), originalSkill);

    // Blacklist prevents exact same failed pattern from re-entering promotion directly
    assert.throws(() =>
      promoMgr.promote(storage, {
        objectType: "skill",
        targetId: "review",
        versionTag: "cand-dup",
        sourceKind: "skill-evolution",
        promotionReason: "Retry failed pattern",
        files: [{ relativePath: "skills/review/SKILL.md", content: chosen.afterContent }],
      })
    );

    // E09: Manual edit during observation prevents overwrite and records audit conflict
    const secondCand = candidates.find((c) => c.id !== chosen.id);
    if (secondCand) {
      const promo2 = promoMgr.promote(storage, {
        objectType: "skill",
        targetId: "review",
        versionTag: "cand-2",
        sourceKind: "skill-evolution",
        promotionReason: "Second candidate",
        files: [{ relativePath: "skills/review/SKILL.md", content: secondCand.afterContent }],
      });
      assert.equal(promo2.promoted, true);
      writeFileSync(join(root, "skills", "review", "SKILL.md"), "MANUAL_USER_EDITS\n", "utf8");
      const conflictRb = promoMgr.rollback(storage, promo2.versionId, "Attempt rollback over user edit");
      assert.equal(conflictRb.rolledBack, false);
      assert.ok(conflictRb.userConflictFiles.includes("skills/review/SKILL.md"));
      assert.equal(readFileSync(join(root, "skills", "review", "SKILL.md"), "utf8"), "MANUAL_USER_EDITS\n");
    }
  } finally {
    storage.close();
  }
});

test("E10, E11, E12, E13, E14, E15, E16 & E19: crash/lease recovery, budget caps, failover, concurrency, pagination & cross-project", async (t) => {
  const { root, home } = makeFixture(t);
  const storage = openStorage(root, { devloopHome: home });
  try {
    // E10 & E15: Expired lease reclamation & multi-scheduler mutual exclusion
    const l1 = acquireLease(storage, "scheduler:proj", "sched-A", 60_000);
    const l2 = acquireLease(storage, "scheduler:proj", "sched-B", 60_000);
    assert.equal(l1.acquired, true);
    assert.equal(l2.acquired, false, "Second scheduler must not steal active lease");

    // Simulate crashed worker whose real queued task lease expired in the past
    const queue = new PersistentTaskQueue();
    const crashedEnq = queue.enqueue(storage, { goal: "Crashed task recovery check", idempotencyKey: "crashed-1" });
    const crashedClaim = queue.claimNext(storage, "dead-worker", 10_000);
    assert.equal(crashedClaim?.taskId, crashedEnq.taskId);
    storage.transaction((db) => {
      db.prepare("UPDATE job_leases SET expires_at = '2020-01-01T00:00:01Z' WHERE lease_key = ?")
        .run(`task:${crashedEnq.taskId}`);
    });
    assert.ok(reclaimExpiredLeases(storage) >= 1);
    assert.equal(queue.list(storage, { status: "retrying" }).total, 1);

    // E11: Idempotent budget settlement protects against double-charge after crash recovery
    const budget = new BudgetManager(root, { dailyMaxCalls: 5, hourlyMaxCalls: 5 }, false);
    const rsv = budget.reserve(storage, { taskId: "t-crash", calls: 2, paid: false });
    assert.equal(rsv.allowed, true);
    const s1 = budget.settle(storage, rsv.reservationId, { calls: 2, certainty: "unconfirmed" });
    const s2 = budget.settle(storage, rsv.reservationId, { calls: 2, certainty: "unconfirmed" });
    assert.equal(s1.settled, true);
    assert.equal(s2.alreadySettled, true);
    assert.equal(budget.getStatus(storage).periods.daily.spentCalls, 2);

    // E12: Budget exhaustion blocks excess calls
    const rsvOver = budget.reserve(storage, { taskId: "t-over", calls: 10, paid: false });
    assert.equal(rsvOver.allowed, false);
    assert.ok(rsvOver.nextResetAt);

    // E13: Host/Model failover when primary is unavailable
    const router = new AdaptiveRouter();
    const initialRoute = router.decideRoute(storage, {
      taskId: "t-route",
      goal: "Update backend API handler",
      preferredHost: "codex",
      candidateModels: ["model-primary", "model-backup"],
    });
    const failedOver = router.failoverRoute(
      storage,
      initialRoute,
      { host: initialRoute.host, model: "model-primary", reason: "503 Service Unavailable" },
      { taskId: "t-route", goal: "Update backend API handler", candidateModels: ["model-primary", "model-backup"] }
    );
    assert.notEqual(failedOver.model, "model-primary");

    // E14: Host capability probing & deduplication across concurrent hosts
    const registry = new HostAdapterRegistry();
    const ev1 = registry.ingestObservation(root, {
      host: "codex",
      eventType: "task.created",
      taskId: "shared-task-1",
      dedupKey: "same-op-1",
      payload: { goal: "Sync API" },
    }, storage);
    const ev2 = registry.ingestObservation(root, {
      host: "snow-cli",
      eventType: "task.created",
      taskId: "shared-task-1",
      dedupKey: "same-op-1",
      payload: { goal: "Sync API" },
    }, storage);
    assert.equal(ev1.inserted, true);
    assert.equal(ev2.inserted, false, "Duplicate concurrent host event must deduplicate cleanly");

    // E16: High-volume event pagination, streaming & retention
    for (let i = 0; i < 120; i++) {
      recordEventInStorage(storage, {
        type: "tool.called",
        dedupKey: `bulk-${i}`,
        timestamp: i < 20 ? "2020-01-01T00:00:00.000Z" : new Date().toISOString(),
        payload: { i },
      });
    }
    const page1 = listEvents(storage, { projectId: storage.projectId, limit: 25, offset: 0 });
    assert.equal(page1.items.length, 25);
    assert.equal(page1.hasMore, true);
    const retention = storage.maintainRetention({ archiveAfterDays: 30, maxEventsPerProject: 1000 });
    assert.equal(retention.archivedEvents, 20);
  } finally {
    storage.close();
  }

  // E19: Cross-project transfer strips private data & isolates business rules (requires global policy authorization)
  const targetRoot = mkdtempSync(join(tmpdir(), "dl-v1-target-"));
  t.after(() => rmSync(targetRoot, { recursive: true, force: true }));
  // Verify project config alone cannot bypass cross-project sharing restriction
  saveProjectConfig(root, { policy: { allowCrossProjectShare: true } });
  const srcStorageBlocked = openStorage(root, { devloopHome: home });
  assert.throws(
    () => new CrossProjectTransferManager().extractAndPublishToGlobal(srcStorageBlocked, { devloopHome: home }),
    /disabled by policy/
  );
  srcStorageBlocked.close();

  // Grant explicit global authorization for cross-project sharing
  saveGlobalConfig({ policy: { allowCrossProjectShare: true } }, home);
  const srcStorage = openStorage(root, { devloopHome: home });
  const dstStorage = openStorage(targetRoot, { devloopHome: home });
  try {
    const kl = new KnowledgeLifecycleManager();
    kl.addOrMergeMemory(srcStorage, {
      type: "general_engineering",
      content: `In ${root}/src/service.ts always verify schema invariants before committing transactions.`,
      origin: "system_config",
    });
    assert.throws(() =>
      kl.addOrMergeMemory(srcStorage, {
        type: "business_rule",
        content: "secret_key=sk-1234567890abcdef must never enter memory",
        origin: "user_goal",
      })
    );
    kl.addOrMergeMemory(srcStorage, {
      type: "business_rule",
      content: "Order billing tenantAcme requires special invoice markup.",
      origin: "user_goal",
      riskLevel: "low",
    });

    const transfer = new CrossProjectTransferManager();
    const pub = transfer.extractAndPublishToGlobal(srcStorage, {
      devloopHome: home,
      projectNames: ["SecretProject"],
      entityNames: ["tenantAcme"],
    });
    assert.equal(pub.published.length, 1);
    assert.ok(!pub.published[0].generalizedLesson.includes(root));
    assert.ok(!pub.published[0].generalizedLesson.includes("sk-"));
    assert.ok(!pub.published[0].generalizedLesson.includes("invoice"));

    const imp = transfer.importIntoTargetProject(dstStorage, { devloopHome: home });
    assert.equal(imp.importedIds.length, 1);
    // Rollback on target project only quarantines target memory without corrupting global store
    transfer.rollbackInTargetProject(dstStorage, imp.importedIds[0], "Target incompatibility");
    assert.equal(kl.getMemoryById(dstStorage, imp.importedIds[0])?.status, "quarantined");
  } finally {
    srcStorage.close();
    dstStorage.close();
  }
});
