import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeTask } from "../scripts/tasks.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "devloop tasks "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const task = (...args) => executeTask(["--project", dir, ...args]);
  const write = (file, content) => writeFileSync(join(dir, file), content);
  const state = join(dir, ".agents", "state");
  return { dir, task, write, state };
}

const pass = ["check", "--", process.execPath, "-e", "console.log('passed')"];

test("task failure requires diagnosis, budget and real rerun of the same gate", (t) => {
  const { task, write, state } = fixture(t);
  const check = ["check", "--gate", "contract", "--", process.execPath, "test.cjs"];
  assert.equal(task("status").task, null);
  assert.ok(!existsSync(state));
  task("start", "Correct the contract", "--budget", "1", "--accept", "Expected output");
  assert.throws(() => task("complete"), /passing checks/);
  write("test.cjs", "console.error('contract mismatch'); process.exit(7)");
  const failure = task(...check);
  assert.equal(failure.ok, false);
  assert.equal(failure.task.phase, "diagnose");
  assert.equal(failure.receipt.exitCode, 7);
  assert.match(failure.receipt.output, /contract mismatch/);
  assert.throws(() => task(...pass), /blocked/);
  assert.throws(() => task("retry"), /reason/);
  task("retry", "--reason", "Expected field was missing");
  assert.throws(() => task(...check), /budget exhausted/);
  task("extend", "--budget", "1");
  assert.throws(() => task("check", "--gate", "contract", ...pass.slice(1)), /different command/);
  write("test.cjs", "console.log('field present')");
  assert.equal(task(...check).receipt.exitCode, 0);
  assert.throws(() => task("complete"), /observation/);
  assert.equal(task("complete", "--evidence", "field present in response").task.phase, "completed");
  const report = JSON.parse(readFileSync(join(state, "verification.json"), "utf8"));
  assert.deepEqual(report.checks.map((c) => c.exitCode), [7, 0]);
  write("src.ts", "new source");
  assert.equal(task("resume").task.phase, "working");
  assert.throws(() => task("complete", "--evidence", "old response"), /passing checks/);
});

test("manual review requires current artifact, approval and real checks after source drift", (t) => {
  const { task, write } = fixture(t);
  task("start", "Review layout", "--mode", "manual", "--require", "visual", "--scope", "src");
  assert.throws(() => task(...pass), /approval/);
  task("approve");
  write("theme.css", "body { margin: 0 }");
  task(...pass);
  assert.throws(() => task("complete"), /artifact/);
  const receipt = ["receipt", "visual", "--evidence", ".agents/state/screen.png"];
  assert.throws(() => task(...receipt), /non-empty/);
  write(".agents/state/screen.png", "observed");
  task(...receipt);
  assert.throws(() => task("complete"), /approval/);
  task("approve");
  write(".agents/state/screen.png", "replaced");
  assert.throws(() => task("complete"), /artifact/);
  task(...receipt);
  task("approve");
  assert.equal(task("complete").task.phase, "completed");
});

test("continuous queue respects assisted follow-up and emits scoped handoffs", (t) => {
  const { task } = fixture(t);
  assert.throws(() => task("start", "No limit", "--mode", "continuous"), /budget/);
  assert.throws(() => task("start", "Escape", "--scope", "../outside"), /relative/);
  task("start", "Initial", "--scope", "apps/web", "--mode", "continuous", "--budget", "3");
  task("add", "Next", "--mode", "assisted");
  for (const role of ["designer", "implementer", "researcher", "reviewer", "browser-verifier", "frontend-developer", "backend-developer", "architect"]) {
    assert.match(task("brief", role).brief, /apps\/web/);
  }
  assert.throws(() => task("next"), /Finish/);
  task(...pass);
  const next = task("complete");
  assert.equal(next.task.goal, "Next");
  assert.equal(next.task.phase, "awaiting-approval");
  assert.throws(() => task(...pass), /approval/);
  task("approve");
  task(...pass);
  assert.equal(task("complete").task.phase, "completed");
});

test("CLI json reports nonzero gates faithfully and never invokes a shell", (t) => {
  const { task, dir } = fixture(t);
  task("start", "Run checks");
  const file = new URL("../scripts/tasks.mjs", import.meta.url).href;
  const result = spawnSync(process.execPath, [
    "--input-type=module", "-e", "import { runTask } from '" + file + "'; await runTask(process.argv.slice(1));",
    "check", "--project", dir, "--json", "--", process.execPath, "-e", "console.log(process.argv[1]);process.exit(9)", "a & echo injected",
  ], { encoding: "utf8" });
  assert.equal(result.status, 1, result.stderr);
  const json = JSON.parse(result.stdout);
  assert.equal(json.receipt.output, "a & echo injected");
  assert.equal(json.receipt.exitCode, 9);
  assert.equal(task("resume").task.phase, "diagnose");
});

test("rejects unsafe task paths, malformed state and concurrent mutation", (t) => {
  const { dir, task, write, state } = fixture(t);
  mkdirSync(join(dir, "outside"));
  symlinkSync(join(dir, "outside"), join(dir, ".agents"), "junction");
  assert.throws(() => task("start", "Unsafe"), /Unsafe/);
  assert.ok(!existsSync(join(dir, "outside", "state")));
  rmSync(join(dir, ".agents"), { force: true });
  task("start", "Safe");
  write(".agents/state/.task.lock", "123");
  assert.throws(() => task(...pass), /in progress/);
  rmSync(join(state, ".task.lock"));
  write(".agents/state/current-task.json", '{"version":1, "queue":[]}');
  assert.throws(() => task("resume"), /Invalid task state/);
});

test("a new passing gate cannot hide a failed or stale named gate", (t) => {
  const { task, write } = fixture(t);
  task("start", "Validate both gates", "--budget", "5");
  const primary = ["check", "--gate", "contract", ...pass.slice(1)];
  task(...primary);
  write("handler.ts", "updated");
  const result = task("check", "--gate", "build", ...pass.slice(1));
  assert.deepEqual(result.stale, ["contract"]);
  assert.throws(() => task("complete"), /passing checks/);
  task(...primary);
  assert.equal(task("complete").task.phase, "completed");
  task("add", "Do the next thing");
  assert.equal(task("next").task.goal, "Do the next thing");
});
