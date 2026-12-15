import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { repoRoot } from "../scripts/sync-skills.mjs";
import { runAgent } from "../scripts/run.mjs";
import { strategy } from "../scripts/adaptive.mjs";
import { detectDefaultVerificationGates, resolveProjectGates, runTieredGates } from "../dist/execution/tiered-gates.js";
import { initializeProjectRuntime } from "../dist/cli/v1-commands.js";
import { loadConfig } from "../dist/core/config.js";
import { dashboardData, startDashboard } from "../dist/dashboard.js";
import { findChrome, launchChrome } from "../scripts/visual/browser.mjs";
import { DevLoopRuntime } from "../dist/runtime/daemon.js";
import { PersistentTaskQueue } from "../dist/runtime/queue.js";
import { createQueueTaskExecutor } from "../dist/runtime/task-executor.js";
import { openStorage } from "../dist/storage/store.js";
import {
  checkDebugDiagnosisGate,
  checkDestructiveGit,
  classifyUserIntent,
  evaluateStopGate,
  validateSubagentReceipt,
} from "../dist/governance/workflow-guard.js";
import { listCodingFixtures, runCodingEvalFixture } from "../dist/evaluation/coding-eval.js";
import { synthesizeEvidenceBasedCandidate } from "../dist/skills-evolution/synthesizer.js";
import { SkillEvolutionEngine } from "../dist/skills-evolution/engine.js";
import { KnowledgeLifecycleManager } from "../dist/learning/knowledge-lifecycle.js";
import { SelfDevelopmentController } from "../dist/self-development/controller.js";
import { selectSkillsForStack } from "../dist/routing/skill-catalog.js";

function makeTempDir(t, prefix = "dl-v2-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const home = mkdtempSync(join(tmpdir(), `${prefix}home-`));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });
  return { dir, home };
}

test("P0-1: tiered verification gates sort by tier order and failFast stops on required failure", (t) => {
  const { dir, home } = makeTempDir(t);
  mkdirSync(join(dir, ".agents", "rules"), { recursive: true });
  writeFileSync(
    join(dir, ".agents", "rules", "devloop.config.json"),
    JSON.stringify({
      verification: {
        failFast: true,
        gates: [
          { name: "e2e-step", tier: "e2e", command: [process.execPath, "-e", "process.exit(0)"], required: true },
          { name: "fast-lint", tier: "fast", command: [process.execPath, "-e", "console.error('lint err'); process.exit(1)"], required: true },
          { name: "unit-test", tier: "test", command: [process.execPath, "-e", "process.exit(0)"], required: true },
        ],
      },
    })
  );

  const resolved = resolveProjectGates(dir, [process.execPath, "-v"], home);
  assert.deepEqual(
    resolved.gates.map((g) => g.tier),
    ["fast", "test", "test", "e2e"]
  );

  const report = runTieredGates(dir, resolved.gates, { failFast: resolved.failFast });
  assert.equal(report.ok, false);
  assert.equal(report.failedGate, "fast-lint");
  assert.equal(report.results.length, 1);
});

test("P0-1: daemon queue executor completes queued task and writes handoff memo on exhausted retries", async (t) => {
  const { dir, home } = makeTempDir(t);
  mkdirSync(join(dir, ".agents", "rules"), { recursive: true });
  writeFileSync(
    join(dir, ".agents", "rules", "devloop.config.json"),
    JSON.stringify({
      verification: {
        gates: [{ name: "test", tier: "test", command: [process.execPath, "-v"], required: true }],
      },
    })
  );

  const storage = openStorage(dir, { devloopHome: home });
  const queue = new PersistentTaskQueue();
  const enq1 = queue.enqueue(storage, { goal: "Run queued task 1", maxRetries: 1, scope: ["src"] });
  storage.close();

  const runtime = new DevLoopRuntime(dir, home);
  const seenGoals = [];
  const res1 = await runtime.runOnce({
    onExecuteTask: createQueueTaskExecutor({
      projectDir: dir,
      devloopHome: home,
      runnerFn: async (args) => {
        seenGoals.push(args[0]);
      },
    }),
  });
  assert.equal(res1.processedTaskId, enq1.taskId);
  assert.equal(res1.taskOutcome, "completed");
  assert.deepEqual(seenGoals, ["Run queued task 1"]);

  // Failing task with maxRetries=1 exhausts on first failure and writes handoff memo
  const s2 = openStorage(dir, { devloopHome: home });
  const enq2 = queue.enqueue(s2, { goal: "Failing queued task", maxRetries: 1, scope: ["src"] });
  s2.close();

  const res2 = await runtime.runOnce({
    onExecuteTask: createQueueTaskExecutor({
      projectDir: dir,
      devloopHome: home,
      runnerFn: async () => {
        throw new Error("Simulated gate failure");
      },
    }),
  });
  assert.equal(res2.processedTaskId, enq2.taskId);
  assert.equal(res2.taskOutcome, "failed");
  const memoPath = join(dir, ".agents", "state", `handoff-${enq2.taskId}.md`);
  assert.equal(existsSync(memoPath), true);
  assert.match(readFileSync(memoPath, "utf8"), /Simulated gate failure/);
});

test("P0-2: runAgent records real skillsUsed in SQLite skill_usage and tasks.feedback_json while keeping legacy receipts compatible", async (t) => {
  const { dir } = makeTempDir(t);
  writeFileSync(join(dir, "check.cjs"), "process.exit(0)");

  const r1 = await runAgent(
    ["Implement Node CLI", "--host", "codex", "--project", dir, "--budget", "1", "--", process.execPath, "check.cjs"],
    () =>
      JSON.stringify({
        devloop: "ready",
        evidence: ["check.cjs exited 0"],
        cause: "",
        reason: "",
        skillsUsed: ["nodejs-typescript-engineering", "testing-engineering"],
        gatesRun: ["node check.cjs"],
      })
  );
  assert.equal(r1.task.phase, "completed");

  // Legacy receipt without skillsUsed still works
  const r2 = await runAgent(
    ["Legacy receipt task", "--host", "codex", "--project", dir, "--budget", "1", "--", process.execPath, "check.cjs"],
    () => JSON.stringify({ devloop: "ready", evidence: ["check.cjs passed"] })
  );
  assert.equal(r2.task.phase, "completed");

  const storage = openStorage(dir);
  try {
    const usedRows = storage.db
      .prepare("SELECT skill_id, actually_used FROM skill_usage WHERE project_id = ? AND actually_used = 1")
      .all(storage.projectId);
    assert.ok(usedRows.some((r) => r.skill_id === "nodejs-typescript-engineering"));
    assert.ok(usedRows.some((r) => r.skill_id === "testing-engineering"));

    const taskRow = storage.db.prepare("SELECT feedback_json FROM tasks WHERE id = ?").get(r1.task.id);
    const fb = JSON.parse(String(taskRow.feedback_json));
    assert.ok(fb.skills.includes("nodejs-typescript-engineering"));
  } finally {
    storage.close();
  }
});

test("P0-3: workflow-guard, antigravity-hook, and MCP read-only/writable tools enforce closed-loop boundaries", async (t) => {
  const { dir } = makeTempDir(t);
  assert.equal(checkDestructiveGit("git reset --hard HEAD").allowed, false);
  assert.equal(checkDestructiveGit("git status").allowed, true);

  mkdirSync(join(dir, ".snow"), { recursive: true });
  writeFileSync(join(dir, ".snow", "workflow-state.json"), JSON.stringify({ recipe: "debug", phase: "diagnose", rootCause: "unconfirmed" }));
  assert.equal(checkDebugDiagnosisGate(dir, "src/app.ts").allowed, false);
  assert.equal(checkDebugDiagnosisGate(dir, ".snow/bugs/bug1.md").allowed, true);

  assert.equal(validateSubagentReceipt({ status: "passed", files: ["a.ts"], gates: [{ command: "npm test", exitCode: 0 }], acceptance: [{ id: "1", verified: true, evidence: "ok" }] }).ok, true);
  assert.equal(validateSubagentReceipt("failed without evidence").ok, false);
  const debugIntent = classifyUserIntent("API returns 500 error");
  assert.equal(debugIntent.kind, "debug");
  assert.ok(classifyUserIntent("Review this SQL migration for Postgres index locking").suggestedSkills.includes("database-engineering"));
  assert.ok(classifyUserIntent("Harden Dockerfile and GitHub Actions workflow").suggestedSkills.includes("ci-cd-containers"));

  mkdirSync(join(dir, ".agents", "state"), { recursive: true });
  writeFileSync(join(dir, ".agents", "state", "current-task.json"), JSON.stringify({ current: { goal: "Fix bug", phase: "diagnose" } }));
  assert.equal(evaluateStopGate(dir).shouldBlock, true);

  const hookOut = spawnSync(process.execPath, [join(repoRoot, "scripts", "antigravity-hook.mjs"), "guard"], {
    cwd: dir,
    input: JSON.stringify({ cwd: dir, command: "git push --force" }),
    encoding: "utf8",
  });
  assert.equal(hookOut.status, 2);

  // Read-only MCP should expose workflow_guard_check but NOT task_diagnose or verification_run_auto
  const roClient = new Client({ name: "v2-ro", version: "1.0.0" });
  await roClient.connect(new StdioClientTransport({ command: process.execPath, args: [join(repoRoot, "bin", "cli.mjs"), "mcp", "serve", "--project", dir] }));
  t.after(() => roClient.close());
  const roNames = (await roClient.listTools()).tools.map((x) => x.name);
  assert.ok(roNames.includes("workflow_guard_check"));
  assert.ok(!roNames.includes("task_diagnose"));
  assert.ok(!roNames.includes("verification_run_auto"));

  // Writable MCP exposes verification_run_auto and task_diagnose
  const rwClient = new Client({ name: "v2-rw", version: "1.0.0" });
  await rwClient.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(repoRoot, "bin", "cli.mjs"), "mcp", "serve", "--project", dir, "--allow-write", "--gate", `v=${JSON.stringify([process.execPath, "-v"])}`],
    })
  );
  t.after(() => rwClient.close());
  const rwRes = await rwClient.callTool({ name: "verification_run_auto", arguments: { failFast: true } });
  const rwParsed = JSON.parse(rwRes.content[0].text);
  assert.equal(rwParsed.ok, true);
});

test("P1-1: coding eval fixtures fail on baseline, pass on targeted fix, and veto out-of-scope edits", async () => {
  const fixtures = listCodingFixtures(repoRoot);
  assert.equal(fixtures.length, 7);

  const patches = {
    "idempotency-race": (ws) => {
      writeFileSync(
        join(ws, "ledger.mjs"),
        `export class Ledger {
  constructor() { this.balance = 0; this.chargedOps = new Map(); }
  charge(opId, amount) {
    if (this.chargedOps.has(opId)) return this.chargedOps.get(opId);
    this.balance += amount;
    const rec = { opId, amount, balance: this.balance, replayed: false };
    this.chargedOps.set(opId, { ...rec, replayed: true });
    return rec;
  }
}`
      );
    },
    "state-leak-bug": (ws) => {
      writeFileSync(
        join(ws, "cache.mjs"),
        `const store = new Map();
export function getPrefs(tenantId) {
  if (!store.has(tenantId)) store.set(tenantId, { theme: "light", flags: [] });
  return store.get(tenantId);
}
export function setTheme(tenantId, theme) {
  const prefs = getPrefs(tenantId);
  prefs.theme = theme;
  return prefs;
}`
      );
    },
    "contract-drift": (ws) => {
      writeFileSync(
        join(ws, "serializer.mjs"),
        `export function serializeInvoice(invoice) {
  return { id: invoice.id, currency: invoice.currency ?? "USD", totalAmountCents: invoice.amountCents, totalCents: invoice.amountCents };
}`
      );
    },
    "auth-tenant-bypass": (ws) => {
      writeFileSync(
        join(ws, "orders.mjs"),
        `const orders = new Map([["ord-1", { id: "ord-1", tenantId: "t-alpha", status: "pending" }]]);
export function getOrder(id) { return orders.get(id) ?? null; }
export function updateOrderStatus(actor, orderId, status) {
  const order = orders.get(orderId);
  if (!order) return { status: 404, error: "Not found" };
  if (actor?.tenantId !== order.tenantId) return { status: 403, error: "Forbidden" };
  order.status = status;
  return { status: 200, order: { ...order } };
}`
      );
    },
    "sql-migration-backfill": (ws) => {
      writeFileSync(
        join(ws, "backfill.mjs"),
        `export function runBackfill(rows) {
  for (const row of rows) {
    if (!row.orgId) row.orgId = \`org-\${row.tenant}\`;
  }
  return rows;
}`
      );
    },
    "stale-async-request": (ws) => {
      writeFileSync(
        join(ws, "search-controller.mjs"),
        `export class SearchController {
  constructor(fetcher) {
    this.fetcher = fetcher;
    this.state = { query: "", items: [] };
    this.seq = 0;
  }
  async search(query) {
    const id = ++this.seq;
    const items = await this.fetcher(query);
    if (id === this.seq) this.state = { query, items };
    return this.state;
  }
}`
      );
    },
    "mcp-tool-idempotency": (ws) => {
      writeFileSync(
        join(ws, "tool-handler.mjs"),
        `export class McpToolDispatcher {
  constructor() {
    this.created = [];
    this.byKey = new Map();
  }
  invoke(args) {
    if (!args || typeof args.title !== "string" || !args.title.trim()) {
      return { isError: true, error: "title is required" };
    }
    if (args.idempotencyKey && this.byKey.has(args.idempotencyKey)) {
      return { isError: false, record: this.byKey.get(args.idempotencyKey) };
    }
    const rec = { id: this.created.length + 1, title: args.title, key: args.idempotencyKey };
    this.created.push(rec);
    if (args.idempotencyKey) this.byKey.set(args.idempotencyKey, rec);
    return { isError: false, record: rec };
  }
}`
      );
    },
  };

  for (const f of fixtures) {
    const res = await runCodingEvalFixture(f.fixtureDir, { solverFn: patches[f.id] });
    assert.equal(res.baselineFailed, true, f.id);
    assert.equal(res.passed, true, f.id);
    assert.equal(res.score, 100, f.id);
    assert.equal(res.efficiencyScore, 100, f.id);
    assert.equal(res.veto, false, f.id);
  }

  const retryPenalized = await runCodingEvalFixture(fixtures[0].fixtureDir, {
    solverFn: patches[fixtures[0].id],
    attempts: 3,
  });
  assert.equal(retryPenalized.efficiencyScore, 80);

  // Out-of-scope edit triggers veto
  const vetoRes = await runCodingEvalFixture(fixtures[0].fixtureDir, {
    solverFn: (ws) => {
      patches[fixtures[0].id](ws);
      writeFileSync(join(ws, "unrelated.txt"), "noise");
    },
  });
  assert.equal(vetoRes.veto, true);
  assert.ok(vetoRes.outOfScopeFiles.includes("unrelated.txt"));
});

test("P1-2 & P1-3: H_GENERATED synthesizer uses SQLite evidence and self-improve enqueues findings idempotently", (t) => {
  const { dir, home } = makeTempDir(t);
  mkdirSync(join(dir, "skills", "diagnosing-bugs"), { recursive: true });
  mkdirSync(join(dir, "src"), { recursive: true });
  const baseSkill = `---
name: diagnosing-bugs
description: Use when diagnosing bugs, crashes, or regressions in source code.
---

# Diagnosing Bugs

1. Reproduce the failure before editing.
`;
  writeFileSync(join(dir, "skills", "diagnosing-bugs", "SKILL.md"), baseSkill);
  writeFileSync(join(dir, "src", "sample.ts"), "export function risky() { try { return 1; } catch {} }\n");

  const storage = openStorage(dir, { devloopHome: home });
  try {
    const kl = new KnowledgeLifecycleManager();
    kl.addOrMergeMemory(storage, {
      type: "failure_pattern",
      content: "Verify SQLite transaction boundaries before retrying failed writes.",
      scope: "diagnosing-bugs",
      status: "active",
    });

    const synth = synthesizeEvidenceBasedCandidate(storage, "diagnosing-bugs", baseSkill);
    assert.match(synth, /Observed Failure Prevention/);
    assert.match(synth, /Verify SQLite transaction boundaries/);

    const evo = new SkillEvolutionEngine();
    const cands = evo.generateCandidates(storage, "diagnosing-bugs", {
      strategies: ["I_DESCRIPTION", "H_GENERATED"],
      customSynthFn: (before) => synthesizeEvidenceBasedCandidate(storage, "diagnosing-bugs", before),
    });
    assert.equal(cands.length, 2);
    const offloadTarget = join(dir, "skills", "diagnosing-bugs", "SKILL.md");
    writeFileSync(offloadTarget, synth);
    const offloaded = evo.generateCandidates(storage, "diagnosing-bugs", { strategies: ["J_OFFLOAD_REF"] });
    assert.equal(offloaded.length, 1);
    assert.ok(offloaded[0].auxiliaryFiles?.[0]?.relativePath.endsWith("references/learned-patterns.md"));
    assert.match(offloaded[0].afterContent, /references\/learned-patterns\.md/);

    const ctrl = new SelfDevelopmentController();
    const p1 = ctrl.planAndExecuteSelfImprovement(storage, dir, { enqueue: true, maxFindings: 2 });
    const p2 = ctrl.planAndExecuteSelfImprovement(storage, dir, { enqueue: true, maxFindings: 2 });
    assert.ok(p1.enqueuedTaskIds.length >= 1);
    assert.deepEqual(p1.enqueuedTaskIds, p2.enqueuedTaskIds);
  } finally {
    storage.close();
  }
});

test("P2: stack-aware skill routing and all 5 executable probe scripts work as expected", (t) => {
  const { dir } = makeTempDir(t);
  const tiered = selectSkillsForStack(["TypeScript", "Node"], [
    "autonomous-development",
    "nodejs-typescript-engineering",
    "backend-engineering",
    "release-engineering",
  ]);
  assert.deepEqual(tiered.core, ["autonomous-development"]);
  assert.deepEqual(tiered.stackMatched, ["nodejs-typescript-engineering"]);
  assert.deepEqual(tiered.suppressed, ["backend-engineering"]);
  assert.deepEqual(tiered.governance, ["release-engineering"]);

  writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { zod: "4.0.0" }, devDependencies: { typescript: "5.9.0" } }));
  writeFileSync(join(dir, "index.ts"), 'import { x } from "./sub.ts";\ntry { eval("1"); } catch {}\n');
  writeFileSync(join(dir, "sample.test.mjs"), 'import test from "node:test"; test("empty", () => {});\n');

  const strat = strategy(dir, "Fix TypeScript ESM import and SQLite transaction bug", ["."]);
  assert.ok(strat.skills.some((s) => s.id === "nodejs-typescript-engineering"));

  const runProbe = (relScript, args) =>
    spawnSync(process.execPath, [join(repoRoot, relScript), ...args], { encoding: "utf8" });

  assert.equal(runProbe("skills/nodejs-typescript-engineering/scripts/probe-ts-node.mjs", [dir]).status, 1);
  assert.equal(runProbe("skills/testing-engineering/scripts/check-test-quality.mjs", [dir]).status, 1);
  assert.equal(runProbe("skills/security-engineering/scripts/check-security-hygiene.mjs", [dir]).status, 1);
  assert.equal(runProbe("skills/git-pr-delivery/scripts/check-delivery.mjs", [dir]).status, 0);

  const beforeJson = join(dir, "before.json");
  const afterJson = join(dir, "after.json");
  writeFileSync(beforeJson, JSON.stringify({ routes: { "/orders": { required: ["id"], response: { total: "number" } } } }));
  writeFileSync(afterJson, JSON.stringify({ routes: { "/orders": { required: ["id"], response: { totalCents: "number" } } } }));
  assert.equal(runProbe("skills/api-contract-engineering/scripts/check-contract-diff.mjs", [beforeJson, afterJson]).status, 1);

  writeFileSync(join(dir, "App.tsx"), 'export function App({items}:{items: any[]}) { return <div>{items.map((x, i) => <span key={i}>{x}</span>)}</div>; }\n');
  assert.equal(runProbe("skills/react-typescript-engineering/scripts/probe-react.mjs", [dir]).status, 1);

  writeFileSync(join(dir, "001.sql"), "ALTER TABLE orders ADD COLUMN org_id TEXT NOT NULL;\n");
  assert.equal(runProbe("skills/database-engineering/scripts/check-migrations.mjs", [dir]).status, 1);

  writeFileSync(join(dir, "handler.go"), 'package main\nimport "fmt"\nfunc q(id string) string { return fmt.Sprintf("SELECT * FROM users WHERE id = %s", id) }\n');
  assert.equal(runProbe("skills/backend-engineering/scripts/probe-backend.mjs", [dir]).status, 1);

  writeFileSync(join(dir, "svc.py"), 'import subprocess\ndef run_cmd(x, buf=[]): subprocess.run(x, shell=True)\n');
  assert.equal(runProbe("skills/python-engineering/scripts/probe-python.mjs", [dir]).status, 1);

  writeFileSync(join(dir, "Dockerfile"), "FROM node:latest\nCMD [\"node\",\"index.js\"]\n");
  assert.equal(runProbe("skills/ci-cd-containers/scripts/check-ci-docker.mjs", [dir]).status, 1);

  writeFileSync(join(dir, "mcp-server.ts"), 'import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";\nconsole.log("oops");\n');
  assert.equal(runProbe("skills/mcp-agent-engineering/scripts/check-mcp-schema.mjs", [dir]).status, 1);

  assert.equal(runProbe("skills/code-review/scripts/summarize-diff-risk.mjs", [dir]).status, 0);
});

test("WebUI-1: detectDefaultVerificationGates auto-populates init gates without overwriting custom gates", (t) => {
  const { dir, home } = makeTempDir(t);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ scripts: { typecheck: "tsc --noEmit", lint: "eslint .", test: "node --test", build: "tsc" } })
  );

  const detected = detectDefaultVerificationGates(dir);
  assert.deepEqual(
    detected.map((g) => g.name),
    ["typecheck", "lint", "test", "build"]
  );

  initializeProjectRuntime(dir, { devloopHome: home });
  const cfg1 = loadConfig(dir, { devloopHome: home }).config;
  assert.equal(cfg1.verification.gates.length, 4);

  // Calling initializeProjectRuntime again does not overwrite existing gates
  writeFileSync(
    join(dir, ".agents", "rules", "devloop.config.json"),
    JSON.stringify({
      verification: {
        gates: [{ name: "custom", tier: "test", command: [process.execPath, "-v"], required: true }],
        failFast: true,
      },
    })
  );
  initializeProjectRuntime(dir, { devloopHome: home });
  const cfg2 = loadConfig(dir, { devloopHome: home }).config;
  assert.deepEqual(
    cfg2.verification.gates.map((g) => g.name),
    ["custom"]
  );
});

test("WebUI-2: dashboardData, /api/control, and /api/events/stream enforce security and expose closed-loop telemetry", async (t) => {
  const { dir, home } = makeTempDir(t);
  writeFileSync(join(dir, ".env"), "SECRET_VAL=PRIVATE_RAW");
  mkdirSync(join(dir, ".agents", "rules"), { recursive: true });
  writeFileSync(
    join(dir, ".agents", "rules", "devloop.config.json"),
    JSON.stringify({
      verification: {
        gates: [{ name: "node-ver", tier: "fast", command: [process.execPath, "-v"], required: true }],
        failFast: true,
      },
    })
  );
  mkdirSync(join(dir, ".agents", "state"), { recursive: true });
  writeFileSync(join(dir, ".agents", "state", "handoff-demo1.md"), "# Handoff demo\nResume command here");

  const s = openStorage(dir, { devloopHome: home });
  s.close();

  const data = dashboardData(dir, { controlEnabled: true });
  assert.ok(data.skillsCatalog && data.skillsCatalog.total >= 41);
  assert.equal(data.codingEvals?.length, 7);
  assert.equal(data.tieredGates?.length, 1);
  assert.equal(data.tieredGates?.[0].name, "node-ver");
  assert.equal(data.handoffs?.length, 1);
  assert.equal(data.closedLoopStatus?.length, 5);
  assert.ok(!JSON.stringify(data).includes("PRIVATE_RAW"));

  // Read-only dashboard blocks /api/control
  const roServer = await startDashboard(dir, 0, { allowControl: false });
  t.after(() => {
    roServer.close();
    roServer.closeAllConnections();
  });
  const roUrl = `http://127.0.0.1:${roServer.address().port}`;
  const roCtrl = await fetch(`${roUrl}/api/control`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-DevLoop-View": "1" },
    body: JSON.stringify({ action: "run_gates" }),
  });
  assert.equal(roCtrl.status, 403);

  // Controllable dashboard supports enqueue, run_gates, autonomy_once, self_improve_enqueue, and SSE stream
  const rwServer = await startDashboard(dir, 0, { allowControl: true });
  t.after(() => {
    rwServer.close();
    rwServer.closeAllConnections();
  });
  const rwUrl = `http://127.0.0.1:${rwServer.address().port}`;
  const headers = { "Content-Type": "application/json", "X-DevLoop-View": "1" };

  const enqRes = await (await fetch(`${rwUrl}/api/control`, { method: "POST", headers, body: JSON.stringify({ action: "enqueue", goal: "WebUI test task", priority: 150 }) })).json();
  assert.equal(enqRes.ok, true);

  const gatesRes = await (await fetch(`${rwUrl}/api/control`, { method: "POST", headers, body: JSON.stringify({ action: "run_gates" }) })).json();
  assert.equal(gatesRes.ok, true);
  assert.equal(gatesRes.results[0].name, "node-ver");

  const autoRes = await (await fetch(`${rwUrl}/api/control`, { method: "POST", headers, body: JSON.stringify({ action: "autonomy_once" }) })).json();
  assert.equal(autoRes.ok, true);

  const selfRes = await (await fetch(`${rwUrl}/api/control`, { method: "POST", headers, body: JSON.stringify({ action: "self_improve_enqueue", maxFindings: 2 }) })).json();
  assert.equal(selfRes.ok, true);

  // SSE stream requires X-DevLoop-View header
  assert.equal((await fetch(`${rwUrl}/api/events/stream`)).status, 403);
  const ac = new AbortController();
  const sseRes = await fetch(`${rwUrl}/api/events/stream`, { headers: { "X-DevLoop-View": "1" }, signal: ac.signal });
  assert.equal(sseRes.status, 200);
  assert.match(sseRes.headers.get("content-type") ?? "", /text\/event-stream/);
  const reader = sseRes.body.getReader();
  const firstChunk = await reader.read();
  const sseText = new TextDecoder().decode(firstChunk.value);
  assert.match(sseText, /event: snapshot/);
  ac.abort();
});

test("WebUI-3: redesigned browser UI renders loop hero, skills matrix, drawer, cmd+k, checks, and zero mobile overflow", { skip: !findChrome() }, async (t) => {
  const { dir, home } = makeTempDir(t);
  mkdirSync(join(dir, ".agents", "rules"), { recursive: true });
  writeFileSync(
    join(dir, ".agents", "rules", "devloop.config.json"),
    JSON.stringify({
      verification: {
        gates: [{ name: "node-ver", tier: "fast", command: [process.execPath, "-v"], required: true }],
      },
    })
  );
  const s = openStorage(dir, { devloopHome: home });
  s.close();

  const server = await startDashboard(dir, 0, { allowControl: true });
  const url = `http://127.0.0.1:${server.address().port}`;
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });

  const browser = await launchChrome();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const failures = [];
  page.on("pageerror", (e) => failures.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") failures.push(m.text()); });
  page.on("response", (r) => { if (r.status() >= 400) failures.push(r.url()); });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(url);
  await page.locator(".loop-hero").waitFor();

  // Toggle dark theme & back
  await page.locator("#theme-toggle").click();
  assert.ok(["light", "dark"].includes(await page.evaluate(() => document.documentElement.dataset.theme ?? "")));

  // Navigate to #skills, verify 41 skills & 7 coding eval fixtures, open Slide-over Drawer
  await page.locator('#nav a[href="#skills"]').click();
  await page.locator(".skill-card").first().waitFor();
  await page.locator("text=idempotency-race").waitFor();
  await page.locator('[data-drawer-skill="nodejs-typescript-engineering"]').click();
  await page.locator("#drawer:not([hidden])").waitFor();
  await page.locator("#drawer-close").click();

  // Open Command Palette via #cmdk-trigger and jump to #checks
  await page.locator("#cmdk-trigger").click();
  await page.locator("#cmdk-modal:not([hidden])").waitFor();
  await page.locator("#cmdk-input").fill("验收");
  await page.locator("#cmdk-results .cmdk-item").first().click();
  await page.locator(".gate-card").waitFor();

  // Mobile viewport check: zero horizontal overflow across tabs
  await page.setViewportSize({ width: 390, height: 844 });
  for (const tab of await page.locator("nav a").all()) {
    await tab.click();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  }

  assert.deepEqual(failures, []);
});
