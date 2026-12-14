import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runAgent } from "../scripts/run.mjs";
import { executeTask } from "../scripts/tasks.mjs";
import { workspace } from "../dist/execution-scope.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "exec fixture "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (name, data) => writeFileSync(join(root, name), data);
  const read = (name) => readFileSync(join(root, name), "utf8");
  const task = (...args) => executeTask([...args, "--project", root]).task;
  const run = (args, launch) => runAgent([...args, "--host", "codex", "--project", root, "--", "node", "check.cjs"], launch);
  write("check.cjs", 'console.log("passed")');
  write("app.js", "old");
  write("other.js", "manual");
  return { root, write, read, run, task };
}
const ready = (text) => JSON.stringify({ devloop: "ready", evidence: [text] });

test("scope and project policy block unauthorized writes before running the gate", async (t) => {
  const { root, write, task, run } = fixture(t);
  mkdirSync(join(root, ".agents/rules"), { recursive: true });
  write(".agents/rules/execution-policy.json", '{"protectedFiles":["other.js"]}');
  await assert.rejects(() => run(["edit", "--scope", "app.js"], ({ project }) => {
    writeFileSync(join(project, "other.js"), "wrong");
    return ready("attempted edit");
  }), /Out-of-scope/);
  assert.equal(task("status").attempts, 0);
  task("cancel", "--reason", "new test");
  await assert.rejects(() => run(["edit"], () => {
    write("other.js", "wrong again");
    return ready("attempted edit");
  }), /Protected file/);
  assert.equal(task("status").attempts, 0);
});

test("a real subprocess writes only in the isolated workspace; user changes are preserved", (t) => {
  const { root, write, read } = fixture(t);
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "core.autocrlf=false", "-c", "user.name=Fixture",
      "-c", "user.email=fixture@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "baseline");
  write("other.js", "local-only");
  function launch(scope, name) {
    const stage = workspace(root, { scope, changes: {}, protectedFiles: [] }, true);
    try {
      const proc = spawnSync(process.execPath, ["-e", "require('node:fs').writeFileSync(process.argv[1],'new')", name],
        { cwd: stage.project, encoding: "utf8" });
      assert.equal(proc.status, 0, proc.stderr);
      stage.validate(false);
      stage.integrate();
    } finally { stage.close(); }
  }
  assert.throws(() => launch(["app.js"], "other.js"), /Out-of-scope/);
  assert.throws(() => launch(["."], "other.js"), /Pending Git/);
  launch(["app.js"], "app.js");
  assert.equal(read("other.js"), "local-only");
  assert.equal(read("app.js"), "new");
});

test("host and manual completion reject placeholder and negative observations", async (t) => {
  const { root, run, task } = fixture(t);
  await assert.rejects(() => run(["change label"], () => ready("未验证")), /NOT_VERIFIED/);
  assert.equal(task("status").acceptance[0].status, "BLOCKED");
  executeTask(["check", "--project", root, "--", "node", "check.cjs"]);
  for (const text of ["未验证", "NOT_VERIFIED", "done", "NOT TESTED", "skipped", "测试失败", "tests failed", "The layout did not pass", "build exited with code 1"]) {
    assert.throws(() => task("complete", "--evidence", text), /NOT_VERIFIED/);
  }
  const accepted = task("complete", "--evidence", "Order label shows padded ID");
  assert.equal(accepted.acceptance[0].status, "PASSED");
  assert.equal(accepted.acceptance[0].gates.length, 1);
});

test("a finite invocation budget applies before dispatching any additional team members", async (t) => {
  const { run, task } = fixture(t);
  let calls = 0;
  const launch = () => { calls++; return ready("found shared client"); };
  await assert.rejects(() => run(["build UI and API", "--team", "auto", "--max-calls", "1"], launch), /Model call budget/);
  await assert.rejects(() => run(["--resume"], launch), /Model call budget/);
  assert.equal(calls, 1);
  assert.equal(task("status").usage.calls, 1);
  assert.equal(task("status").usage.estimatedUsd, null);
});

test("cost and elapsed time are capped even when a host fails before checking", async (t) => {
  const { run, task } = fixture(t);
  await assert.rejects(() => run(["search", "--max-cost-usd", "1"], () => assert.fail()), /explicit/);
  await assert.rejects(() => run(["search", "--max-cost-usd", "0.3", "--cost-per-call-usd", "0.2"], () => {
    throw new Error("host unavailable");
  }), /host unavailable/);
  await assert.rejects(() => run(["--resume"], () => assert.fail()), /Estimated cost budget/);
  assert.equal(task("status").usage.estimatedUsd, 0.2);
  task("cancel", "--reason", "new test");
  const before = Date.now;
  try {
    let after = 0;
    await assert.rejects(() => run(["another", "--max-seconds", "5"], () => {
      after = before() + 15000;
      Date.now = () => after;
      return ready("padded order identifier");
    }), /deadline/);
    await assert.rejects(() => run(["--resume"], () => assert.fail()), /deadline/);
  } finally { Date.now = before; }
  assert.equal(task("status").attempts, 0);
});

test("repeated blockers persist across resumptions and stop further calls", async (t) => {
  const { run, task } = fixture(t);
  const block = () => '{"devloop":"blocked","reason":"needs approval"}';
  await assert.rejects(() => run(["change"], block), /needs approval/);
  await assert.rejects(() => run(["--resume"], block), /needs approval/);
  await assert.rejects(() => run(["--resume"], () => assert.fail()), /Repeated blocker/);
  assert.equal(task("status").usage.calls, 2);
  assert.equal(task("status").attempts, 0);
});

test("resuming a task and extending checks respects a newly lowered invocation limit", async (t) => {
  const { run, task, write } = fixture(t);
  await assert.rejects(()=>run(["change"],()=>{throw new Error("provider unavailable");}), /provider unavailable/);
  write(".agents/rules/execution-policy.json", JSON.stringify({maxCalls:1}));
  await assert.rejects(()=>run(["--resume"],()=>assert.fail()), /Model call budget/);
  assert.equal(task("extend","--budget","2").usage.maxCalls,1);
});
