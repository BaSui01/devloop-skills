import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { runParallel } from "../dist/parallel.js";

const ready = '{"devloop":"ready","evidence":["file follows the shared format"]}';
const tasks = [
  { id: "web", goal: "UI", scope: ["web.js"], role: "frontend-developer" },
  { id: "server", goal: "API", scope: ["server.js"], role: "backend-developer" },
  { id: "end", goal: "finalize", scope: ["end.js"], dependsOn: ["web", "server"] },
];

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "parallel-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, text) => writeFileSync(join(root, file), text);
  write("plan.json", JSON.stringify({ workers: tasks }));
  write("check.cjs", 'const fs = require("node:fs"); for(const name of ["web", "server", "end"]) if(!fs.existsSync(name+".js")) process.exit(1);');
  const run = (fn) => runParallel(["--host", "codex", "--project", root, "--plan", "plan.json", "--", "node", "check.cjs"], fn);
  return { root, run, write };
}

test("independent workers overlap and the dependent worker reads both changes", async (t) => {
  const { root, run } = fixture(t);
  let active = 0, maximum = 0;
  const directories = new Set();
  const report = await run(async (worker, prompt, cwd) => {
    assert.ok(cwd !== root);
    directories.add(cwd);
    maximum = Math.max(maximum, ++active);
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (worker.id === "end") {
      for (const file of ["web.js", "server.js"]) {
        assert.equal(readFileSync(join(cwd, file), "utf8"), "done");
        assert.ok(!existsSync(join(root, file)));
      }
    }
    writeFileSync(join(cwd, worker.scope[0]), "done");
    active--;
    return ready;
  });
  assert.equal(maximum, 2);
  assert.equal(directories.size, 3);
  assert.equal(report.calls, 3);
  assert.equal(report.gate.ok, true);
  assert.ok(existsSync(join(root, "end.js")));
  for (const cwd of directories) assert.ok(!existsSync(cwd));
});

test("bad worker paths and failed combined checks cannot reach the original project", async (t) => {
  const { root, write, run } = fixture(t);
  await assert.rejects(run(async (worker, prompt, cwd) => {
    writeFileSync(join(cwd, "other.js"), "wrong");
    return ready;
  }), /Out-of-scope/);
  write("check.cjs", "process.exit(4)");
  await assert.rejects(run(async (worker, prompt, cwd) => {
    writeFileSync(join(cwd, worker.scope[0]), "done");
    return ready;
  }), /gate failed: 4/);
  assert.ok(!existsSync(join(root, "web.js")));
  assert.equal(JSON.parse(readFileSync(join(root, ".agents/state/parallel.json"), "utf8")).phase, "blocked");
});

test("reject cycles, collisions and commands in the plan before dispatch", async (t) => {
  const { write, run } = fixture(t);
  for (const [workers, reason] of [
    [[{ ...tasks[0], dependsOn: ["web"] }], /cycle/],
    [[{ ...tasks[0], scope: ["src"] }, { ...tasks[1], scope: ["src/order.ts"] }], /Overlapping/],
    [[{ ...tasks[0], check: "npm test" }], /Unsupported/],
  ]) {
    write("plan.json", JSON.stringify({ workers }));
    await assert.rejects(run(() => assert.fail()), reason);
  }
});
