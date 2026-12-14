import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDashboard } from "../dist/dashboard.js";
import { MetaEvolutionEngine } from "../dist/meta-evolution/engine.js";
import { createMcp } from "../dist/mcp.js";
import { openStorage } from "../dist/storage/store.js";
import { findChrome, launchChrome } from "../scripts/visual/browser.mjs";

test("MCP v1.0 server registers new telemetry, queue, evolution & self-inspect tools cleanly", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "dl-v1-mcp-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const server = createMcp(root, false, false);
  assert.ok(server);

  // Verify JSON-RPC initialize + tools/list via real stdio subprocess
  const reqs = [
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1.0.0" } } }),
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }),
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  ].join("\n") + "\n";

  const res = spawnSync(process.execPath, ["bin/cli.mjs", "mcp", "serve", "--project", root], {
    input: reqs,
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l));
  const initResp = lines.find((l) => l.id === 1);
  assert.equal(initResp.result.serverInfo.version, JSON.parse(readFileSync("package.json", "utf8")).version);
  const listResp = lines.find((l) => l.id === 2);
  const toolNames = listResp.result.tools.map((tool) => tool.name);
  for (const expected of [
    "system_health",
    "budget_status",
    "events_list",
    "queue_list",
    "knowledge_status",
    "evolve_status",
    "generations_list",
    "versions_list",
    "self_inspect",
    "graph_explore",
    "graph_search",
    "graph_node",
    "graph_callers",
    "graph_callees",
    "graph_impact",
    "graph_cycles",
  ]) {
    assert.ok(toolNames.includes(expected), `Missing MCP tool: ${expected}`);
  }
  for (const forbiddenReadOnly of ["queue_enqueue", "autonomy_once", "evolve_rollback", "task_create", "memory_record", "design_compare", "graph_enrich"]) {
    assert.ok(!toolNames.includes(forbiddenReadOnly), `Write/browser tool leaked in read-only tools/list: ${forbiddenReadOnly}`);
  }

  // With --allow-write, write tools must appear in tools/list
  const rwListRes = spawnSync(process.execPath, ["bin/cli.mjs", "mcp", "serve", "--project", root, "--allow-write"], {
    input: reqs,
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(rwListRes.status, 0, rwListRes.stderr);
  const rwNames = rwListRes.stdout.trim().split(/\r?\n/).map((l) => JSON.parse(l)).find((l) => l.id === 2).result.tools.map((tool) => tool.name);
  for (const writeTool of ["queue_enqueue", "autonomy_once", "evolve_rollback", "graph_enrich"]) {
    assert.ok(rwNames.includes(writeTool), `Missing write MCP tool under --allow-write: ${writeTool}`);
  }
});

test("Dashboard v1.0 renders autonomy, lineage, telemetry pages and honors --allow-control safely", { skip: !findChrome() }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), "dl-v1-dash-"));
  const home = mkdtempSync(join(tmpdir(), "dl-v1-dash-home-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });
  mkdirSync(join(root, ".agents", "state"), { recursive: true });
  const storage = openStorage(root, { devloopHome: home });
  const meta = new MetaEvolutionEngine();
  meta.discoverResearchHypotheses(storage);
  storage.transaction((db) => {
    db.prepare(
      "INSERT INTO evolution_goals(id, project_id, target_type, target_id, reason, priority, evidence_json, status, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)"
    ).run("goal-1", storage.projectId, "skill", "review", "Improve check reliability", 90, '["diag-1"]', "pending", new Date().toISOString(), new Date().toISOString());
    db.prepare(
      "INSERT INTO evolution_generations(id, generation, parent_id, lineage_key, target_module, mutation_type, diff_summary, code_digest, entry_path, build_verified, tests_verified, train_score, holdout_score, gain_delta, actual_cost_usd, decision, selection_reason, failure_reason, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
    ).run("gen-0", 0, null, "lin-1", "src/meta-evolution/evolver-core.ts", "baseline", "+0/-0", "abc", null, 1, 1, 2.0, 1.5, 0, 0, "stable", "Baseline", null, new Date().toISOString());
  });
  storage.close();

  const server = await startDashboard(root, 0, { allowControl: true });
  const url = `http://127.0.0.1:${server.address().port}`;
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });

  // Verify /api/export and /api/control
  const exportRes = await fetch(url + "/api/export", { headers: { "X-DevLoop-View": "1" } });
  assert.equal(exportRes.status, 200);
  const exported = await exportRes.json();
  assert.equal(exported.goals.length, 1);
  assert.equal(exported.generations.length, 1);

  const ctrlNoHeader = await fetch(url + "/api/control", { method: "POST", body: JSON.stringify({ action: "pause" }) });
  assert.equal(ctrlNoHeader.status, 403);

  const browser = await launchChrome();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("response", (r) => { if (r.status() >= 400) errors.push(r.url()); });

  await page.goto(url);
  await page.locator("#nav a[href='#autonomy']").click();
  await page.locator("text=Improve check reliability").waitFor();
  await page.locator("#filter-time").selectOption("24h");

  await page.locator("#nav a[href='#lineage']").click();
  await page.locator("text=Gen 0").waitFor();

  await page.locator("#nav a[href='#telemetry']").click();
  await page.locator("#filter-host").waitFor();

  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  assert.deepEqual(errors, []);
});
