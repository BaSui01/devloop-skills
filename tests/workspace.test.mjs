import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refreshWorkspace } from "../dist/sync/workspace-refresh.js";
import { runMemory, recall } from "../scripts/memory.mjs";
import { audit } from "../scripts/audit.mjs";
import { executeTask } from "../scripts/tasks.mjs";
import { runAgent } from "../scripts/run.mjs";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "devloop 041 "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (name, body) => writeFileSync(join(root, name), body);
  return { root, write };
}

test("watch identifies staged and deleted dependency consumers, even after refresh", async (t) => {
  const { root, write } = fixture(t);
  const git = (...args) => {
    const result = spawnSync("git", ["-c", "user.name=Fixture", "-c", "user.email=test@example.com",
      "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
  };
  git("init", "-q");
  write("api.js", "export const id = 1;");
  write("app.js", "import { id } from './api.js'; console.log(id);");
  git("add", "api.js", "app.js");
  git("commit", "-qm", "baseline");
  await refreshWorkspace(root);
  assert.equal((await refreshWorkspace(root)).update, false);
  write("api.js", "export const id = 2;");
  git("add", "api.js");
  const change = await refreshWorkspace(root);
  assert.deepEqual(change.impacted, ["app.js"]);
  assert.deepEqual(change.staged, ["api.js"]);
  git("commit", "-qm", "new id");
  assert.equal((await refreshWorkspace(root)).headChanged, true);
  rmSync(join(root, "api.js"));
  assert.deepEqual((await refreshWorkspace(root)).impacted, ["app.js"]);
});

test("memory searches approved project notes, marks drift and preserves superseded records", (t) => {
  const { root, write } = fixture(t);
  mkdirSync(join(root, ".agents/notes/implemented/feature"), { recursive: true });
  write(".agents/notes/implemented/feature/example.md", "# Agent Note: Price\nStatus: implemented\n\n## Decision\n\nUse cents.");
  assert.equal(recall(root, "cents").length, 1);
  write("tax.js", "export const rate = 3;");
  runMemory(["add", "Use rate 3", "--project", root, "--source", "tax.js"]);
  const current = recall(root, "rate 3")[0];
  write("tax.js", "export const rate = 4;");
  assert.equal(recall(root, "rate 3")[0].stale, true);
  runMemory(["add", "Use rate 4", "--project", root, "--source", "tax.js", "--replaces", current.id]);
  assert.equal(recall(root, "rate 3").length, 0);
  assert.equal(recall(root, "rate 3", { history: true })[0].superseded, true);
  assert.throws(() => runMemory(["add", "invalid", "--project", root, "--source", "../outside"]));
});

test("audit uses actual dependency boundaries, formatter rules and theme policy", async (t) => {
  const { root, write } = fixture(t);
  mkdirSync(join(root, "ui"));
  write("store.js", "export const id = 1;");
  write("ui/app.js", "import { id } from '../store.js';\nfunction log() {\n  console.log(id);\n}");
  write("ui/app.css", ".label { color: #123456; }");
  await refreshWorkspace(root);
  write(".agents/rules/audit.json", JSON.stringify({ forbiddenImports: [{ from: "ui", to: "store.js" }], tokenOnly: ["ui"], indent: "tabs" }));
  const result = await audit(root);
  assert.deepEqual(new Set(result.findings.map((item) => item.rule)), new Set(["module-boundary", "indent", "design-token"]));
  assert.equal(result.ok, false);
  write("ui/app.js", "export const id = 3;");
  write("ui/app.css", ".label { color: var(--ink); }");
  await refreshWorkspace(root);
  assert.ok((await audit(root)).ok);
});

test("team hands off evidence across hosts and only finishes after independent checks", async (t) => {
  const { root, write } = fixture(t);
  const calls = [];
  const result = await runAgent(["implement a full-stack UI and API", "--team", "auto", "--assign", "reviewer=snow", "--project", root, "--host", "codex", "--", "node", "-v"], (member, prompt) => {
    if (calls.length) assert.ok(prompt.includes("observed " + calls.at(-1)));
    calls.push(member.role);
    if (member.role === "reviewer") assert.equal(member.host, "snow");
    if (!member.readOnly) write(member.role + ".js", "export const id = 4;");
    return JSON.stringify({ devloop: "ready", evidence: ["observed " + member.role] });
  });
  assert.deepEqual(calls, ["researcher", "architect", "designer", "backend-developer", "frontend-developer", "browser-verifier", "reviewer"]);
  assert.equal(result.task.phase, "completed");
  assert.equal(JSON.parse(readFileSync(join(root, ".agents/state/team.json"))).session.length, 7);
});

test("a read-only agent touching source blocks the task before implementation", async (t) => {
  const { root, write } = fixture(t);
  await assert.rejects(() => runAgent(["implement search", "--project", root, "--host", "codex", "--team", "auto", "--", "node", "-v"], () => {
    write("edited.ts", "wrong");
    return '{"devloop":"ready","evidence":["edited"]}';
  }), /read-only/);
  assert.equal(executeTask(["status", "--project", root]).task.attempts, 0);
});
