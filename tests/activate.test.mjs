import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { activateHosts } from "../scripts/activate.mjs";
import { syncSkills } from "../scripts/sync-skills.mjs";

function fixture(t) {
  const projectDir = mkdtempSync(join(tmpdir(), "activation host "));
  t.after(() => rmSync(projectDir, { recursive: true, force: true }));
  const path = (file) => join(projectDir, file);
  const options = { projectDir, target: "all", scope: "project", withAgents: true, withHooks: true, mode: "copy", skills: new Set() };
  syncSkills(options);
  return {
    path, activate: (extra) => activateHosts({ ...options, ...extra }),
    put(file, body) {
      mkdirSync(dirname(path(file)), { recursive: true });
      writeFileSync(path(file), body);
    },
    read: (file) => readFileSync(path(file), "utf8"),
  };
}

test("native role discovery, enabled Snow hooks and read-back are idempotent", (t) => {
  const { path, activate, read, put } = fixture(t);
  const mark = ".snow/hooks/onUserMessage.json";
  const role = ".agents/agents/designer.md";
  assert.equal(activate({ status: true }).ok, false);
  activate({ dryRun: true });
  assert.ok(!existsSync(path(mark)) && !existsSync(path(role)));
  put(".agents/notes/proposed/.gitkeep", "");
  const result = activate();
  assert.ok(result.ok);
  assert.deepEqual(result.hosts.map((entry) => entry.roles.length), [8, 0, 8, 8]);
  assert.equal(result.hosts.find((h) => h.id === "snow-cli").hooks.length, 4);
  assert.match(read(role), /^---\nname: designer\n/);
  assert.match(read(".snow/agents/reviewer.md"), /\nid: reviewer\ntools:\n  - filesystem-read\b/);
  const command = JSON.parse(read(mark)).onUserMessage[0].hooks[0];
  assert.ok(command.enabled);
  assert.match(command.command, /snow-workflow-hook\.mjs classify --inject/);
  assert.ok(activate().hosts.every((h) => h.changes.length === 0 && ["unverified", "app-import-required"].includes(h.runtime)));
  assert.ok(activate({ status: true }).ok);
  const removal = activate({ remove: true });
  assert.ok(removal.ok && !existsSync(path(mark)) && !existsSync(path(role)));
  assert.ok(existsSync(path(".codex/agents/designer.toml")));
});

test("activation preserves local role edits, unrelated hooks and explicit disablement", (t) => {
  const { activate, put, read } = fixture(t);
  const path = ".snow/hooks/onUserMessage.json";
  const other = { description: "Project check", hooks: [{ type: "context", content: "Project rules" }] };
  put(path, JSON.stringify({ onUserMessage: [other], custom: 7 }));
  put(".agents/agents/designer.md", "Team-specific brief\n");
  assert.equal(activate().ok, false);
  const data = JSON.parse(read(path));
  assert.equal(data.onUserMessage.length, 2);
  assert.deepEqual(data.onUserMessage[0], other);
  assert.equal(data.custom, 7);
  data.onUserMessage[1].hooks[0].enabled = false;
  put(path, JSON.stringify(data));
  const reviewer = ".snow/agents/reviewer.md";
  const edited = read(reviewer) + "Team note";
  put(reviewer, edited);
  assert.equal(activate().ok, false);
  activate({ remove: true });
  assert.equal(read(reviewer), edited);
  assert.equal(read(".agents/agents/designer.md"), "Team-specific brief\n");
  assert.deepEqual(JSON.parse(read(path)), data);
});

test("activation never enables a modified Snow hook or redirects files through links", (t) => {
  const { activate, path, put } = fixture(t);
  put(".snow/hooks/snow-workflow-hook.mjs", "throw new Error('untrusted')");
  assert.equal(activate({ target: "snow" }).ok, false);
  assert.ok(!existsSync(path(".snow/hooks/beforeToolCall.json")));
  mkdirSync(path("redirect"));
  symlinkSync(path("redirect"), path(".agents/agents"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => activate({ target: "antigravity" }), /symlink/);
  assert.ok(!existsSync(path("redirect/researcher.md")));
});
