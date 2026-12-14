import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRoot } from "../scripts/sync-skills.mjs";
import { runAgent } from "../scripts/run.mjs";
import { executeTask } from "../scripts/tasks.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "devloop 场景 "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (script, args, event, expected = 0) => {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd: dir, input: JSON.stringify(event), encoding: "utf8",
    });
    assert.equal(result.status, expected, [script, ...args, result.stderr, result.stdout].join(" "));
    return result.stdout;
  };
  const cli = (args, expected) => run(join(repoRoot, "bin/cli.mjs"), args, undefined, expected);
  const hook = (mode, event, expected) => run(join(dir, ".snow/hooks/snow-workflow-hook.mjs"), [mode], event, expected);
  const put = (name, text) => writeFileSync(join(dir, name), text);
  return { dir, cli, hook, put };
}

for (const target of ["codex", "snow", "antigravity"]) {
  test("standalone " + target + " knowledge survives reinstallation and detects drift", (t) => {
    const { dir, cli, put } = fixture(t);
    put("package.json", '{"scripts":{"check-ui":"tsc"},"dependencies":{"react":"19"}}');
    put("theme.css", ":root { --gap: 12px; }");
    const args = ["init", "--target", target, "--mode", "copy"];
    cli([...args, "--dry-run"]);
    assert.ok(!existsSync(join(dir, ".agents")));
    cli([...args, "--no-rules"]);
    assert.ok(!existsSync(join(dir, ".agents/rules/project-guide.md")));
    cli(args);
    const guide = ".agents/rules/project-guide.md";
    assert.match(readFileSync(join(dir, guide), "utf8"), /npm run check-ui/);
    assert.ok(JSON.parse(cli(["verify", "--json"])).ok);
    put(guide, "# My team owns this guide");
    put("theme.css", ":root { --gap: 16px; }");
    assert.equal(JSON.parse(cli(["verify", "--json"], 1)).ok, false);
    assert.ok(JSON.parse(cli(["design", "--json"])).design.tokens.includes("--gap: 16px"));
    cli(args);
    assert.equal(readFileSync(join(dir, guide), "utf8"), "# My team owns this guide");
    cli(["verify"]);
  });
}

test("Snow installed hook validates actual notes and checks implementation receipts", (t) => {
  const { cli, hook, dir } = fixture(t);
  cli(["init", "--target", "snow", "--preset", "minimal"]);
  for (const state of ["proposed", "implemented", "archived", "rejected"]) {
    mkdirSync(join(dir, ".agents/notes", state), { recursive: true });
  }
  const note = { args: { path: ".agents/notes/implemented/process/changed.md" } };
  hook("verify", note);
  rmSync(join(dir, ".agents/notes/proposed"), { recursive: true });
  hook("verify", note, 2);
  assert.match(hook("classify", { message: "帮我按现有项目风格做个退款管理页面" }), /autonomous-development/);
  assert.match(hook("classify", { message: "Change the label on Orders" }), /autonomous-development/);
  assert.match(hook("classify", { message: "接口报错 500" }), /diagnosing-bugs/);
  const evidence = (summary, code, acceptance) => hook("evidence", { agentId: "implementer", summary, acceptance }, code);
  for (const bad of ["", "src/Orders.tsx tests failed. No evidence.", "src/file.js exit code 0 evidence: unverified"]) evidence(bad, 2);
  evidence("src/theme.css — npm run check-ui exit code 0; evidence: Orders panel gap 12px at 1280px.", 0);
  const receipt = { status: "passed", files: ["src/file.vue"], gates: [{ command: "npm test", exitCode: 0 }],
    acceptance: [{ id: "reset", verified: true, evidence: "Clearing filters resets page to one." }] };
  evidence(JSON.stringify(receipt), 0, [{ id: "reset" }]);
  evidence(receipt, 2, [{ id: "missing" }]);
  receipt.gates[0].exitCode = 1;
  evidence(receipt, 2);
});

test("host repair gets the actual failure and a passing rerun closes the task", async (t) => {
  const { dir, put } = fixture(t);
  put("check.cjs", "if (require('./label.cjs') !== 'Refund · #0007') throw new Error('label drift')");
  let calls = 0;
  const result = await runAgent(["match label", "--host", "codex", "--project", dir, "--budget", "2", "--", process.execPath, "check.cjs"],
    (_, prompt) => {
      calls++;
      if (calls === 2) assert.match(prompt, /label drift/);
      put("label.cjs", calls === 1 ? "module.exports = 'wrong'" : "module.exports = 'Refund · #0007'");
      return JSON.stringify({ devloop: "ready", cause: "ignored padding", evidence: ["label.cjs uses padded id"] });
    });
  assert.equal(calls, 2);
  assert.equal(result.task.phase, "completed");
  assert.deepEqual(result.task.checks.map((c) => c.exitCode), [1, 0]);
});

test("blocked agents leave resumable state and no invented evidence", async (t) => {
  const { dir } = fixture(t);
  const args = ["--host", "antigravity", "--project", dir, "--", process.execPath, "-v"];
  await assert.rejects(() => runAgent(["resolve ambiguity", ...args], () => '{"devloop":"blocked","reason":"Which domain?"}'), /Which domain/);
  await assert.rejects(() => runAgent(["--resume", ...args], () => "all done"), /Incomplete host/);
  await assert.rejects(() => runAgent(["--resume", ...args], () => '{"devloop":"ready","evidence":["file"]}\nBlocked'), /Incomplete host/);
  const { task } = executeTask(["status", "--project", dir]);
  assert.equal(task.attempts, 0);
  assert.equal(task.phase, "working");
});

test("concurrent writers and modified verification scripts cannot complete a run", async (t) => {
  const { dir, put } = fixture(t);
  put("check.cjs", "process.exit(1)");
  const args = ["--host", "snow", "--project", dir, "--", "node", "check.cjs"];
  await assert.rejects(() => runAgent(["make it pass", ...args], async () => {
    await assert.rejects(() => runAgent(["--resume", ...args], () => assert.fail()), /Another run/);
    put("check.cjs", "process.exit(0)");
    return '{"devloop":"ready","evidence":["changed test"]}';
  }), /Check inputs changed/);
  assert.equal(executeTask(["status", "--project", dir]).task.attempts, 0);
});

test("a bounded continuous run respects queue limits and the next approval", async (t) => {
  const { dir } = fixture(t);
  const task = (...args) => executeTask(["--project", dir, ...args]);
  task("start", "first", "--mode", "continuous", "--budget", "1");
  task("add", "second", "--mode", "continuous", "--budget", "1");
  task("add", "third", "--mode", "assisted");
  const run = (limit) => runAgent(["--resume", "--queue", limit, "--host", "codex", "--team", "adaptive", "--model", "fast",
    "--project", dir, "--", "node", "--version"], () => '{"devloop":"ready","evidence":[]}');
  assert.equal((await run("1")).task.goal, "second");
  assert.equal((await run("3")).task.phase, "awaiting-approval");
  assert.equal(task("status").task.attempts, 0);
});
