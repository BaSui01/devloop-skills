import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AutonomyCoordinator } from "../dist/autonomy/coordinator.js";
import { BudgetManager } from "../dist/budgeting/manager.js";
import { loadConfig, saveGlobalConfig, saveProjectConfig } from "../dist/core/config.js";
import { normalizeRelPath, sanitizeCrossProjectText } from "../dist/core/utils.js";
import { startDashboard } from "../dist/dashboard.js";
import { CanaryReleaseManager } from "../dist/deployment/canary.js";
import { PromotionManager } from "../dist/deployment/manager.js";
import { compute25Metrics } from "../dist/evaluation/metrics.js";
import { PolicyEngine } from "../dist/governance/policy-engine.js";
import { KnowledgeLifecycleManager } from "../dist/learning/knowledge-lifecycle.js";
import { RecoveryKernel } from "../dist/recovery/kernel.js";
import { DevLoopRuntime } from "../dist/runtime/daemon.js";
import { DaemonServiceManager } from "../dist/runtime/service-manager.js";
import { SelfDevelopmentController } from "../dist/self-development/controller.js";
import { SkillEvolutionEngine } from "../dist/skills-evolution/engine.js";
import { openStorage } from "../dist/storage/store.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const CLI = join(REPO_ROOT, "bin", "cli.mjs");

function makeTmp(t, prefix = "dl-v1-sec-") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const home = mkdtempSync(join(tmpdir(), prefix + "home-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });
  return { root, home };
}

test("Security ceilings: untrusted project config cannot loosen permissions, empty allowlists, or relative path normalization", (t) => {
  const { root, home } = makeTmp(t);
  mkdirSync(join(root, ".agents", "rules"), { recursive: true });
  writeFileSync(
    join(root, ".agents", "rules", "devloop.config.json"),
    JSON.stringify({
      policy: {
        allowFrameworkSelfModify: true,
        allowCrossProjectShare: true,
        allowSystemServiceInstall: true,
        protectedFiles: [],
        allowedCommands: [],
        allowedNetworkHosts: [],
      },
      budget: { allowPaidModelCalls: true },
      experiments: { requireIndependentEvaluation: false, requireHoldout: false },
    })
  );

  const loaded = loadConfig(root, { devloopHome: home });
  assert.equal(loaded.config.policy.allowFrameworkSelfModify, false);
  assert.equal(loaded.config.policy.allowCrossProjectShare, false);
  assert.equal(loaded.config.policy.allowSystemServiceInstall, false);
  assert.equal(loaded.config.budget.allowPaidModelCalls, false);
  assert.equal(loaded.config.experiments.requireIndependentEvaluation, true);
  assert.equal(loaded.config.experiments.requireHoldout, true);
  assert.ok(loaded.config.policy.protectedFiles.includes(".env"));
  assert.ok(loaded.config.policy.allowedCommands.includes("node"));
  assert.ok(loaded.warnings.length >= 4);

  // Path normalization prevents ./ and /./ bypasses on protectedFiles and immutable files
  assert.equal(normalizeRelPath("./.env"), ".env");
  assert.equal(normalizeRelPath("src/recovery/./kernel.ts"), "src/recovery/kernel.ts");
  const policy = new PolicyEngine(root);
  assert.equal(
    policy.evaluate({ actor: "user", origin: "user_goal", action: "modify_file", projectDir: root, target: "./.env" }).allowed,
    false
  );
  assert.equal(
    policy.validateCandidateChanges([{ path: "src/recovery/./kernel.ts", content: "tamper" }]).allowed,
    false
  );
  // Untrusted origin cannot authorize privileged actions even if actor claims "user"
  assert.equal(
    policy.evaluate({ actor: "user", origin: "project_file", action: "promote", projectDir: root, target: "skill" }).allowed,
    false
  );
  // Non-ASCII cross-project name stripping works without \b bug
  const stripped = sanitizeCrossProjectText("在 测试项目名 里订单逻辑很复杂", ["测试项目名"], []);
  assert.ok(!stripped.includes("测试项目名"));
});

test("Runtime daemon startDaemon, DaemonServiceManager lifecycle, heartbeat & Canary non-fatal recovery", async (t) => {
  const { root, home } = makeTmp(t);
  const runtime = new DevLoopRuntime(root, home);
  let cycles = 0;
  await runtime.startDaemon({
    intervalSeconds: 1,
    maxCycles: 2,
    onCycle: () => {
      cycles += 1;
    },
  });
  assert.equal(cycles, 2);

  const svc = new DaemonServiceManager({ projectDir: root, devloopHome: home, skipSystemRegistration: true });
  const h = svc.health();
  assert.equal(h.heartbeatFresh, true);

  // Canary single non-fatal failure recovers to stable once subsequent samples succeed (>= 80% success)
  mkdirSync(join(root, "skills", "care"), { recursive: true });
  const orig = "---\nname: care\ndescription: \"Careful verification skill with complete checks\"\n---\nCareful.\n";
  const upd = "---\nname: care\ndescription: \"Careful verification skill with complete checks\"\n---\nCareful v2.\n";
  writeFileSync(join(root, "skills", "care", "SKILL.md"), orig);

  const storage = openStorage(root, { devloopHome: home });
  try {
    const promo = new PromotionManager().promote(storage, {
      objectType: "skill",
      targetId: "care",
      versionTag: "v2",
      sourceKind: "user",
      promotionReason: "test canary recovery",
      files: [{ relativePath: "skills/care/SKILL.md", content: upd }],
    });
    const canaryMgr = new CanaryReleaseManager();
    const can = canaryMgr.startCanary(storage, {
      versionId: promo.versionId,
      objectType: "skill",
      targetId: "care",
      minSampleSize: 2,
    });
    // 1 isolated failure (not regression, not consecutive)
    const r1 = canaryMgr.recordObservation(storage, { canaryId: can.id, group: "treatment", success: false });
    assert.equal(r1.action, "observing");
    // 4 consecutive clean successes -> 5 samples total (4/5 = 80%) -> expands then stabilizes
    for (let i = 0; i < 4; i++) {
      canaryMgr.recordObservation(storage, { canaryId: can.id, group: "treatment", success: true });
    }
    const finalState = canaryMgr.getCanary(storage, can.id);
    assert.ok(["expanding", "stable"].includes(finalState.status));
  } finally {
    storage.close();
  }
});

test("SkillEvolutionEngine merge/split/retire/cycles, AutonomyCoordinator applySkills, compute25Metrics & SelfDev boot failure rollback", (t) => {
  const { root, home } = makeTmp(t);
  mkdirSync(join(root, "skills", "alpha"), { recursive: true });
  mkdirSync(join(root, "skills", "beta"), { recursive: true });
  writeFileSync(
    join(root, "skills", "alpha", "SKILL.md"),
    "---\nname: alpha\ndescription: \"Alpha skill for reviewing code paths and gates\"\n---\n# Alpha\n\n## Section One\n\n- Check inputs.\n\n## Split Topic\n\n- Step A.\n- Step B.\n"
  );
  writeFileSync(
    join(root, "skills", "beta", "SKILL.md"),
    "---\nname: beta\ndescription: \"Beta skill with overlapping review steps and checks\"\n---\n# Beta\n\n- Check inputs.\n- Extra beta guidance.\n"
  );

  // Register baseline stable version so RecoveryKernel integrity check passes before auto-applying skill evolution
  const kernel = new RecoveryKernel(home);
  kernel.registerVersion({ versionId: "v1-base", versionTag: "1.0.0", sourceRoot: REPO_ROOT, markStable: true });

  const storage = openStorage(root, { devloopHome: home });
  try {
    const evo = new SkillEvolutionEngine();
    const merged = evo.mergeDuplicateSkills(storage, "alpha", "beta");
    assert.ok(merged.afterContent.includes("Extra beta guidance"));

    const split = evo.splitOversizedSkill(storage, "alpha", "Split Topic", "alpha-sub");
    assert.ok(existsSync(join(root, "skills", "alpha-sub", "SKILL.md")));
    assert.ok(split.parentCandidate.afterContent.includes("alpha-sub"));
    assert.equal(evo.validateDependencyAcyclic(storage).acyclic, true);

    // AutonomyCoordinator full applySkills cycle using independent dev & holdout built-in evaluators
    const kl = new KnowledgeLifecycleManager();
    kl.addOrMergeMemory(storage, {
      type: "failure_pattern",
      content: "Never report completion without verifying exit code 0.",
      origin: "system_config",
    });
    const cycle = new AutonomyCoordinator().runCycle(storage, {
      applySkills: true,
      targetSkills: ["alpha"],
      devloopHome: home,
    });
    assert.ok(cycle.skillCandidatesGenerated >= 1);

    const m25 = compute25Metrics(storage);
    assert.equal(m25.testCoverageDelta.status, "unavailable");
    assert.equal(m25.costUsd.status, "unavailable");

    // SelfDevelopmentController: simulateBootFailure=true triggers RecoveryKernel rollback & preserves stable
    const selfCtrl = new SelfDevelopmentController();
    const failBoot = selfCtrl.developAndVerifyImprovement(
      storage,
      REPO_ROOT,
      [{ relativePath: "src/core/probe-broken.ts", newContent: "export const ok = 1;\n" }],
      { devloopHome: home, simulateBootFailure: true, applyToRepo: true, forceAllowPolicy: true }
    );
    assert.equal(failBoot.success, false, failBoot.reason);
    assert.equal(failBoot.bootProbePassed, false, failBoot.reason);
    assert.equal(failBoot.rolledBack, true, failBoot.reason);
    assert.equal(kernel.verifyIntegrity().healthy, true);

    // BudgetManager orphan reconciliation scoped by project_id
    const bMgr = new BudgetManager(root, { dailyMaxCalls: 100, hourlyMaxCalls: 100 }, false);
    const rsv = bMgr.reserve(storage, { taskId: "t-orphan", calls: 3, paid: false });
    assert.equal(rsv.allowed, true, rsv.reason);
    storage.transaction((db) => {
      db.prepare("UPDATE cost_records SET created_at = '2020-01-01T00:00:00Z' WHERE id = ?").run(rsv.reservationId);
    });
    assert.equal(bMgr.reconcileOrphanReservations(storage), 1);
  } finally {
    storage.close();
  }
});

test("MCP tools/call execution, Dashboard non-ASCII /api/export & /api/control, and full CLI subcommands", async (t) => {
  const { root: baseTmp, home } = makeTmp(t);
  // Use non-ASCII project directory name to prove export header encoding & path handling!
  const root = join(baseTmp, "测试项目-v1");
  mkdirSync(join(root, "skills", "demo"), { recursive: true });
  writeFileSync(join(root, "skills", "demo", "SKILL.md"), "---\nname: demo\ndescription: \"Demo skill for dashboard and MCP integration tests\"\n---\nBody\n");
  const storage = openStorage(root, { devloopHome: home });
  const promo = new PromotionManager().promote(storage, {
    objectType: "skill",
    targetId: "demo",
    versionTag: "v2-ctrl",
    sourceKind: "user",
    promotionReason: "Test dashboard rollback",
    files: [{ relativePath: "skills/demo/SKILL.md", content: "---\nname: demo\ndescription: \"Demo skill for dashboard and MCP integration tests\"\n---\nUpdated\n" }],
  });
  storage.close();

  // 1. Dashboard non-ASCII export + SQL filter + /api/control pause/resume/rollback
  const server = await startDashboard(root, 0, { allowControl: true });
  const url = `http://127.0.0.1:${server.address().port}`;
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });

  const expRes = await fetch(url + "/api/export", { headers: { "X-DevLoop-View": "1" } });
  assert.equal(expRes.status, 200);
  assert.ok(expRes.headers.get("content-disposition")?.includes("filename*=UTF-8''"));

  const pauseRes = await fetch(url + "/api/control", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-DevLoop-View": "1" },
    body: JSON.stringify({ action: "pause" }),
  });
  assert.equal(pauseRes.status, 200);

  const rbRes = await fetch(url + "/api/control", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-DevLoop-View": "1" },
    body: JSON.stringify({ action: "rollback", versionId: promo.versionId, reason: "Dashboard rollback test" }),
  });
  assert.equal(rbRes.status, 200);
  assert.equal((await rbRes.json()).ok, true);

  // 2. MCP tools/call end-to-end (read-only blocks queue_enqueue; --allow-write permits it)
  const makeRpc = (id, name, args = {}) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
  const initMsg = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "t", version: "1.0" } } });
  const initedMsg = JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });

  const roRes = spawnSync(process.execPath, [CLI, "mcp", "serve", "--project", root], {
    input: [initMsg, initedMsg, makeRpc(2, "system_health"), makeRpc(3, "budget_status"), makeRpc(4, "queue_enqueue", { goal: "Blocked" })].join("\n") + "\n",
    encoding: "utf8",
    timeout: 15_000,
    env: { ...process.env, DEVLOOP_HOME: home },
  });
  assert.equal(roRes.status, 0, roRes.stderr);
  const roLines = roRes.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l));
  assert.equal(roLines.find((l) => l.id === 2).result.isError, undefined);
  assert.equal(roLines.find((l) => l.id === 4).result.isError, true);

  const rwRes = spawnSync(process.execPath, [CLI, "mcp", "serve", "--project", root, "--allow-write"], {
    input: [initMsg, initedMsg, makeRpc(2, "queue_enqueue", { goal: "Allowed MCP goal" }), makeRpc(3, "queue_enqueue", { goal: "Failed MCP goal" }), makeRpc(4, "queue_list")].join("\n") + "\n",
    encoding: "utf8",
    timeout: 15_000,
    env: { ...process.env, DEVLOOP_HOME: home },
  });
  assert.equal(rwRes.status, 0, rwRes.stderr);
  const rwLines = rwRes.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l));
  const enqOut = JSON.parse(rwLines.find((l) => l.id === 2).result.content[0].text);
  const enqFailOut = JSON.parse(rwLines.find((l) => l.id === 3).result.content[0].text);
  assert.equal(enqOut.enqueued, true);
  // Transition second queued task to failed so queue retry is legitimately permitted
  const sCheck = openStorage(root, { devloopHome: home });
  sCheck.transaction((db) => {
    db.prepare("UPDATE task_queue SET status = 'failed' WHERE task_id = ?").run(enqFailOut.taskId);
  });
  sCheck.close();

  // 3. CLI commands including config migrate (must NOT bake env vars into project config), queue retry/cancel, events replay, generations compare
  saveGlobalConfig({ policy: { allowCrossProjectShare: false } }, home);
  const cliEnv = { ...process.env, DEVLOOP_HOME: home, DEVLOOP_ALLOW_PAID_CALLS: "1" };
  const mig = spawnSync(process.execPath, [CLI, "config", "migrate", "--project", root, "--json"], {
    encoding: "utf8",
    env: cliEnv,
  });
  assert.equal(mig.status, 0, mig.stderr);
  const savedProjectCfg = JSON.parse(readFileSync(join(root, ".agents", "rules", "devloop.config.json"), "utf8"));
  assert.equal(savedProjectCfg.budget.allowPaidModelCalls, false, "config migrate must never persist env overrides into project file");

  for (const args of [
    ["events", "replay", "--project", root, "--json"],
    ["queue", "cancel", enqOut.taskId, "--project", root, "--json"],
    ["queue", "retry", enqFailOut.taskId, "--project", root, "--json"],
    ["queue", "dlq", "--project", root, "--json"],
    ["knowledge", "maintain", "--project", root, "--json"],
    ["generations", "compare", "--project", root, "--json"],
    ["self", "improve", "--project", root, "--json"],
  ]) {
    const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", env: { ...process.env, DEVLOOP_HOME: home } });
    assert.equal(r.status, 0, `${args.join(" ")} failed: ${r.stderr}`);
  }
});
