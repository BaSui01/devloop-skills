import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { benchmark } from "../scripts/benchmark.mjs";
import { analyzeProject } from "../dist/context/project-context.js";
import { executeTask } from "../scripts/tasks.mjs";

test("offline suite checks four independent behaviors without invoking a model", () => {
  const report = benchmark([], () => assert.fail("Unexpected host"));
  assert.equal(report.host, "offline");
  assert.equal(report.score, 100, JSON.stringify(report.cases));
  assert.equal(report.total, 4);
  assert.ok(report.cases.every((item) => item.ok && item.durationMs >= 0 && item.observation));
  assert.throws(() => benchmark(["--case", "access"]), /Choose --case/);
  assert.throws(() => benchmark(["--team"]), /with --host/);
});

test("host fixtures use scoped projects, independent checks and pass team selection", () => {
  const paths = [];
  const report = benchmark(["--host", "codex", "--team"], (project, args) => {
    paths.push(project);
    assert.ok(args.includes("--team") && args.includes("auto"));
    assert.ok(args.includes("src/refunds.mjs"));
    const access = args[1].includes("canReadOrder");
    const code = access
      ? 'import {canReadOrder} from "./orders.mjs"; export const visibleRefunds = (u, rows) => rows.filter(r => canReadOrder(u, r));'
      : 'import {formatId} from "./orders.mjs"; export const refundLabel = id => "Refund · " + formatId(id);';
    writeFileSync(join(project, "src/refunds.mjs"), code);
    analyzeProject(project);
    const task = (...params) => executeTask(["--project", project, ...params]);
    task("start", "test fixture");
    assert.ok(task("check", "--", process.execPath, "check.mjs").ok);
    task("complete");
  });
  assert.equal(report.score, 100, JSON.stringify(report.cases));
  assert.equal(new Set(paths).size, 2);
  assert.ok(paths.every((project) => !existsSync(project)));
  const tampered = benchmark(["--host", "snow", "--case", "access"], (project) => {
    writeFileSync(join(project, "check.mjs"), "process.exit(0)");
  });
  assert.equal(tampered.score, 0);
  assert.match(tampered.cases[0].error, /modified/);
});

test("standalone benchmark prints a single JSON result for a selected case", () => {
  const result = spawnSync(process.execPath, ["--input-type=module", "-e",
    'import { runBenchmark } from "./scripts/benchmark.mjs"; runBenchmark(["--case","recovery","--json"]);'],
    { cwd: new URL("../", import.meta.url), encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).cases[0].id, "recovery");
});
