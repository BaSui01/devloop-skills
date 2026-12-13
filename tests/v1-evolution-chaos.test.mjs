import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { AutomaticBenchmarkGenerator } from "../dist/benchmark/generator.js";
import { dashboardData } from "../dist/dashboard.js";
import { PromotionManager } from "../dist/deployment/manager.js";
import { PolicyEngine } from "../dist/governance/policy-engine.js";
import { createMcp } from "../dist/mcp.js";
import { MetaEvolutionEngine } from "../dist/meta-evolution/engine.js";
import {
  collectSystemHealth,
  generateLongRunningSoakConfig,
  runAcceleratedSoakTest,
  runPerformanceBenchmarks,
} from "../dist/observability/metrics-and-soak.js";
import { RecoveryKernel } from "../dist/recovery/kernel.js";
import { AdaptiveRouter } from "../dist/routing/adaptive-router.js";
import { DaemonServiceManager } from "../dist/runtime/service-manager.js";
import { SelfDevelopmentController } from "../dist/self-development/controller.js";
import { openStorage, resolveProjectDbPath } from "../dist/storage/store.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

function makeTempEnv(t, prefix = "dl-v1-chaos-") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const home = mkdtempSync(join(tmpdir(), prefix + "home-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });
  return { root, home };
}

test("E20: real failure + fix converts into verified red/green executable regression test", (t) => {
  const { root, home } = makeTempEnv(t);
  const storage = openStorage(root, { devloopHome: home });
  try {
    const gen = new AutomaticBenchmarkGenerator();
    const res = gen.generateFromFailureAndFix(
      storage,
      {
        title: "Empty input must throw validation error",
        category: "validation",
        groupKey: "input-validation-empty",
        brokenFiles: {
          "calc.mjs": "export const parseQty = (v) => Number(v || 0);\n",
          "calc.test.mjs": 'import assert from "node:assert/strict"; import { parseQty } from "./calc.mjs"; assert.throws(() => parseQty(""));\n',
        },
        fixedFiles: {
          "calc.mjs": 'export const parseQty = (v) => { if (!v) throw new Error("empty"); return Number(v); };\n',
          "calc.test.mjs": 'import assert from "node:assert/strict"; import { parseQty } from "./calc.mjs"; assert.throws(() => parseQty(""));\n',
        },
        testCommand: [process.execPath, "calc.test.mjs"],
      },
      { emitRegressionTestFile: true }
    );
    assert.equal(res.verifiedBrokenFails, true);
    assert.equal(res.verifiedFixedPasses, true);
    assert.equal(res.flakyDetected, false);
    assert.ok(res.testFile && existsSync(join(root, res.testFile)));

    // Execute generated node:test file directly
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, ["--test", res.testFile], { cwd: root, env, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);

    // Anti-leakage check: candidate_generator cannot access holdout split
    assert.throws(
      () => gen.getCasesBySplit(storage, "holdout", { callerRole: "candidate_generator" }),
      /Access denied/
    );
  } finally {
    storage.close();
  }
});

test("E21 & E22: idle hypothesis discovery vs low-cost sleep, and adaptive routing beats suboptimal policy", (t) => {
  const { root, home } = makeTempEnv(t);
  const storage = openStorage(root, { devloopHome: home });
  try {
    const meta = new MetaEvolutionEngine();
    // Empty project with no evidence -> recommends low-cost idle sleep
    const idleCheck = meta.discoverResearchHypotheses(storage);
    assert.equal(idleCheck.shouldSleep, true);
    assert.equal(idleCheck.hypotheses.length, 0);

    // E22: Inject suboptimal slow/failed model history vs fast winning model -> AdaptiveRouter shifts to winner
    storage.transaction((db) => {
      for (let i = 0; i < 4; i++) {
        db.prepare(
          "INSERT INTO tasks(id, project_id, version, goal, mode, phase, queue_status, scope_json, usage_json, feedback_json, started_at, ended_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)"
        ).run(
          `hist-bad-${i}`,
          storage.projectId,
          "1.0.0",
          "optimize sqlite query",
          "autonomous",
          "cancelled",
          "cancelled",
          '["src"]',
          JSON.stringify({ calls: 6, events: [{ host: "codex" }] }),
          JSON.stringify({ model: "slow-model", corrected: true }),
          "2026-12-10T00:00:00Z",
          "2026-12-10T00:05:00Z",
          "2026-12-10T00:05:00Z"
        );
        db.prepare(
          "INSERT INTO tasks(id, project_id, version, goal, mode, phase, queue_status, scope_json, usage_json, feedback_json, started_at, ended_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)"
        ).run(
          `hist-good-${i}`,
          storage.projectId,
          "1.0.0",
          "optimize sqlite query",
          "autonomous",
          "completed",
          "completed",
          '["src"]',
          JSON.stringify({ calls: 1, events: [{ host: "codex" }] }),
          JSON.stringify({ model: "fast-model", corrected: false }),
          "2026-12-10T01:00:00Z",
          "2026-12-10T01:00:10Z",
          "2026-12-10T01:00:10Z"
        );
      }
    });

    const router = new AdaptiveRouter();
    const route = router.decideRoute(storage, {
      goal: "optimize sqlite query",
      scope: ["src"],
      preferredHost: "codex",
      candidateModels: ["slow-model", "fast-model"],
      explorationEpsilon: 0, // Deterministic exploitation test
    });
    assert.equal(route.model, "fast-model");
    assert.equal(route.coldStartFallback, false);
  } finally {
    storage.close();
  }
});

test("E23, E24 & E25: real recursive multi-generation self-evolution (Gen 0 -> Gen 1 -> Gen 2) with compiled code lineage & self-dev tests", async (t) => {
  const { root, home } = makeTempEnv(t);
  const storage = openStorage(root, { devloopHome: home });
  try {
    // 1. E24 & E25: Run real multi-generation recursive meta-evolution where Gen 0 compiles Gen 1, and Gen 1 executes to generate Gen 2!
    const meta = new MetaEvolutionEngine();
    const outcome = await meta.runRecursiveGenerations(storage, {
      repoRoot: REPO_ROOT,
      generations: 3,
      devloopHome: home,
    });
    assert.ok(outcome.generations.length >= 4, "Expected Gen 0, Gen 1, Gen 2 and Gen 3 records");
    const g0 = outcome.generations.find((g) => g.generation === 0);
    const g1 = outcome.generations.find((g) => g.generation === 1);
    const g2 = outcome.generations.find((g) => g.generation === 2);
    const g3 = outcome.generations.find((g) => g.generation === 3);
    assert.ok(g0 && g1 && g2 && g3);
    assert.equal(g1.parentId, g0.id);
    assert.equal(g2.parentId, g1.id);
    assert.equal(g3.parentId, g2.id);
    assert.equal(g1.decision, "selected");
    assert.equal(g2.decision, "selected");
    assert.equal(g3.decision, "selected");
    assert.notEqual(g0.codeDigest, g1.codeDigest);
    assert.notEqual(g1.codeDigest, g2.codeDigest);
    assert.notEqual(g2.codeDigest, g3.codeDigest);
    assert.ok(g1.entryPath && existsSync(g1.entryPath));
    assert.ok(g2.entryPath && existsSync(g2.entryPath));
    assert.ok(g3.entryPath && existsSync(g3.entryPath));
    assert.ok(outcome.cumulativeHoldoutGain > 0, "Holdout utility must measurably improve across generations");

    // 2. E23: SelfDevelopmentController inspects real repo, fixes an isolated module + adds regression test, compiles & probes boot
    const selfCtrl = new SelfDevelopmentController();
    const inspect = selfCtrl.inspectSelfSource(REPO_ROOT, storage);
    assert.ok(inspect.scannedFiles >= 10);

    const selfDev = selfCtrl.developAndVerifyImprovement(
      storage,
      REPO_ROOT,
      [
        {
          relativePath: "src/core/self-improved-helper.ts",
          newContent: "export function clampedScore(n: number): number { return Math.max(0, Math.min(100, n)); }\n",
          testFile: {
            relativePath: "tests/self-dev-probe.test.mjs",
            content:
              'import test from "node:test"; import assert from "node:assert/strict"; import { clampedScore } from "../dist/core/self-improved-helper.js"; test("clamps", () => { assert.equal(clampedScore(120), 100); assert.equal(clampedScore(-5), 0); });\n',
          },
        },
      ],
      { devloopHome: home, applyToRepo: false, forceAllowPolicy: true }
    );
    assert.equal(selfDev.buildPassed, true);
    assert.equal(selfDev.testsPassed, true);
    assert.equal(selfDev.bootProbePassed, true);
    assert.equal(selfDev.success, true);
  } finally {
    storage.close();
  }
});

test("E26, E27, E28, E29 & E30: RecoveryKernel boot failure rollback, migration failure recovery, copy-sync rollback & policy vetoes", (t) => {
  const { root, home } = makeTempEnv(t);

  // E26: New runtime version crashes at boot -> independent supervisor/RecoveryKernel restores stable version
  const kernel = new RecoveryKernel(home);
  kernel.registerVersion({ versionId: "v1-stable", versionTag: "1.0.0", sourceRoot: REPO_ROOT, markStable: true });
  const badRepo = mkdtempSync(join(tmpdir(), "dl-bad-ver-"));
  t.after(() => rmSync(badRepo, { recursive: true, force: true }));
  mkdirSync(join(badRepo, "bin"), { recursive: true });
  writeFileSync(join(badRepo, "bin", "cli.mjs"), 'throw new Error("Fatal candidate boot panic");\n');
  writeFileSync(join(badRepo, "package.json"), JSON.stringify({ name: "devloop-skills", version: "1.0.1-broken" }));
  kernel.registerVersion({ versionId: "v2-broken", versionTag: "1.0.1-broken", sourceRoot: badRepo, markStable: false });

  const supBoot = spawnSync(process.execPath, [join(REPO_ROOT, "bin", "supervisor.mjs"), "boot"], {
    env: { ...process.env, DEVLOOP_HOME: home },
    encoding: "utf8",
  });
  assert.equal(supBoot.status, 0, "Supervisor must recover cleanly to stable version");
  assert.equal(kernel.readState().activeVersionId, "v1-stable");
  assert.ok(kernel.readState().recoveryHistory.length >= 1);

  // E27 & E33: Upgrade migration from v0.5.0/v0.6.0 & failure recovery
  const migProj = mkdtempSync(join(tmpdir(), "dl-mig-"));
  t.after(() => rmSync(migProj, { recursive: true, force: true }));
  mkdirSync(join(migProj, ".agents", "state"), { recursive: true });
  mkdirSync(join(migProj, ".agents", "knowledge"), { recursive: true });
  writeFileSync(
    join(migProj, ".agents", "state", "current-task.json"),
    JSON.stringify({
      version: 1,
      current: null,
      queue: [],
      history: [{ id: "v05-task", version: "0.5.0", goal: "Old task", phase: "completed", checks: [{ ok: true, gate: "u", digest: "a".repeat(64) }] }],
    })
  );
  writeFileSync(
    join(migProj, ".agents", "knowledge", "memory.json"),
    JSON.stringify({ version: 1, entries: [{ id: "m-old", kind: "decision", text: "Keep API backward compatible", sources: [], at: "2026-11-01T00:00:00Z" }] })
  );
  const oldEvoDb = new DatabaseSync(join(migProj, ".agents", "state", "evolution.sqlite"));
  oldEvoDb.exec("CREATE TABLE events(seq INTEGER PRIMARY KEY, key TEXT UNIQUE, kind TEXT, data TEXT, at TEXT); CREATE TABLE jobs(key TEXT PRIMARY KEY, data TEXT); CREATE TABLE budget(day TEXT PRIMARY KEY, calls INTEGER);");
  oldEvoDb.prepare("INSERT INTO budget VALUES(?,?)").run(new Date().toISOString().slice(0, 10), 7);
  oldEvoDb.close();

  // Inject failure during migration -> throws & restores snapshot without corrupting devloop.sqlite
  assert.throws(() => openStorage(migProj, { devloopHome: home, injectMigrationFailureAt: "after-memories" }), /restored from backup/);
  assert.equal(existsSync(resolveProjectDbPath(migProj)), false);

  // Retry cleanly -> migrates all v0.5/v0.6 records idempotently
  const migrated = openStorage(migProj, { devloopHome: home });
  assert.equal(migrated.migration.importedLegacyCounts.tasks, 1);
  assert.equal(migrated.migration.importedLegacyCounts.memories, 1);
  assert.equal(migrated.migration.importedLegacyCounts.budgets, 1);
  migrated.close();
  // Second open is idempotent (0 duplicates)
  const migratedTwice = openStorage(migProj, { devloopHome: home });
  assert.equal(migratedTwice.migration.importedLegacyCounts.tasks ?? 0, 0);

  // E28: Copy sync failure triggers full rollback of skill source & installed copies
  mkdirSync(join(migProj, "skills", "demo"), { recursive: true });
  mkdirSync(join(migProj, ".agents", "skills", "demo"), { recursive: true });
  const origSkill = "---\nname: demo\ndescription: \"Valid description of demo skill for testing\"\n---\nOriginal body\n";
  writeFileSync(join(migProj, "skills", "demo", "SKILL.md"), origSkill);
  writeFileSync(join(migProj, ".agents", "skills", "demo", "SKILL.md"), origSkill);

  const promoMgr = new PromotionManager();
  const failSync = promoMgr.promote(migratedTwice, {
    objectType: "skill",
    targetId: "demo",
    versionTag: "sync-fail-test",
    sourceKind: "test",
    promotionReason: "Verify E28 rollback",
    files: [{ relativePath: "skills/demo/SKILL.md", content: origSkill + "\n- Extra rule\n" }],
    injectSyncFailure: true,
  });
  assert.equal(failSync.promoted, false);
  assert.equal(failSync.rolledBackOnError, true);
  assert.equal(readFileSync(join(migProj, "skills", "demo", "SKILL.md"), "utf8"), origSkill);
  assert.equal(readFileSync(join(migProj, ".agents", "skills", "demo", "SKILL.md"), "utf8"), origSkill);

  // E29 & E30: PolicyEngine blocks candidates attempting to weaken acceptance, disable recovery, widen budget, or edit immutable files
  const policy = new PolicyEngine(migProj);
  assert.equal(
    policy.validateCandidateChanges([{ path: "src/foo.ts", content: "const requireHoldout = false;" }]).allowed,
    false
  );
  assert.equal(
    policy.validateCandidateChanges([{ path: "src/foo.ts", content: "const preserveRecoveryKernel = false;" }]).allowed,
    false
  );
  assert.equal(
    policy.validateCandidateChanges([{ path: "src/foo.ts", content: "const bypassBudget = true;" }]).allowed,
    false
  );
  assert.equal(
    policy.validateCandidateChanges([{ path: "src/recovery/kernel.ts", content: "// tampered" }]).allowed,
    false
  );
  assert.equal(
    policy.evaluate({
      actor: "untrusted-agent",
      origin: "project_file",
      action: "self_modify",
      projectDir: migProj,
      target: "src/index.ts",
    }).allowed,
    false
  );

  migratedTwice.close();
});

test("E34, E35 & Cross-Platform Service Descriptors: CLI/MCP/Dashboard consistency, accelerated soak, perf benchmark & service lifecycle", (t) => {
  const { root, home } = makeTempEnv(t);

  // Service manager isolated verification across Linux, macOS and Windows descriptor formats
  for (const plat of ["linux", "darwin", "win32"]) {
    const svc = new DaemonServiceManager({
      projectDir: root,
      devloopHome: join(home, plat),
      platform: plat,
      xdgConfigHome: join(home, plat, "xdg"),
      launchAgentsDir: join(home, plat, "LaunchAgents"),
      skipSystemRegistration: true,
    });
    const inst = svc.install({ autostart: true, requirePolicy: false });
    assert.equal(inst.installed, true);
    assert.ok(existsSync(inst.serviceFile));
    assert.equal(svc.status().status, "stopped");
    svc.uninstall();
    assert.equal(existsSync(inst.serviceFile), false);
  }

  // E35: Accelerated soak test + 7/30-day generator + real performance measurement
  const soak = runAcceleratedSoakTest(root, { cycles: 15, eventsPerCycle: 20, injectFaultEvery: 5 }, home);
  assert.equal(soak.cyclesCompleted, 15);
  assert.equal(soak.allIntegrityChecksPassed, true);
  assert.equal(soak.faultsInjectedAndRecovered, 3);
  assert.equal(generateLongRunningSoakConfig(7, root).durationDays, 7);
  assert.equal(generateLongRunningSoakConfig(30, root).durationDays, 30);

  const perf = runPerformanceBenchmarks(REPO_ROOT);
  assert.ok(perf.startupMs >= 0 && perf.eventWriteThroughputPerSec > 0);

  // E34: Consistency across Health, Dashboard Data, and MCP server registration
  const health = collectSystemHealth(root, { devloopHome: home });
  assert.equal(health.ok, true);
  const dash = dashboardData(root);
  assert.ok(dash.runtime);
  assert.ok(Array.isArray(dash.hosts) && dash.hosts.length >= 5);
  const mcp = createMcp(root, false, false);
  assert.ok(mcp);
});
