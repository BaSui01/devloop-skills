import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { syncSkills, uninstallSkills } from "../scripts/sync-skills.mjs";

function fixture(t) {
  const projectDir = mkdtempSync(join(tmpdir(), "devloop-ownership-"));
  t.after(() => rmSync(projectDir, { recursive: true, force: true }));
  const path = (name) => join(projectDir, name);
  return {
    opts: {
      projectDir, scope: "project", target: "all", mode: "copy", withAgents: true,
      withHooks: true, withRules: false, skills: new Set(["grilling"]), dryRun: false,
    },
    path,
    read: (name) => readFileSync(path(name), "utf8"),
    put(name, text) {
      mkdirSync(dirname(path(name)), { recursive: true });
      writeFileSync(path(name), text);
    },
  };
}

const skill = ".agents/skills/grilling";
const lock = ".agents/.devloop-lock.json";

test("install, reinstall and uninstall preserve unowned names and locally edited assets", (t) => {
  const { opts, path, read, put } = fixture(t);
  const preexisting = [skill + "/SKILL.md", ".codex/agents/implementer.toml", ".agents/devloop-roles/reviewer.md"];
  const edited = [".snow/skills/grilling/custom.md", ".codex/agents/reviewer.toml", ".snow/subagents.recommended.json"];
  for (const file of preexisting) put(file, "my original file");
  syncSkills(opts);
  for (const file of edited) put(file, "my changes");
  syncSkills(opts);
  assert.ok(existsSync(path(".codex/agents/researcher.toml")));
  uninstallSkills(opts);
  for (const file of preexisting) assert.equal(read(file), "my original file");
  for (const file of edited) assert.equal(read(file), "my changes");
  assert.ok(!existsSync(path(".codex/agents/researcher.toml")));
  assert.ok(!existsSync(path(".snow/hooks/snow-workflow-hook.mjs")));
  assert.ok(!existsSync(path(lock)));
});

test("dry runs never write and Codex uninstall respects shared project ownership", (t) => {
  const { opts, path, read } = fixture(t);
  syncSkills({ ...opts, dryRun: true, withRules: true });
  assert.deepEqual(readdirSync(opts.projectDir), []);
  syncSkills(opts);
  const before = read(lock);
  uninstallSkills({ ...opts, dryRun: true });
  assert.equal(read(lock), before);
  uninstallSkills({ ...opts, target: "codex" });
  assert.ok(existsSync(path(skill)));
  assert.ok(!existsSync(path(".codex/agents/reviewer.toml")));
  uninstallSkills({ ...opts, target: "antigravity" });
  assert.ok(!existsSync(path(skill)));
  assert.ok(existsSync(path(".snow/skills/grilling")));
});

test("legacy installs adopt only verified v0.3.0 bytes and upgrade managed copies", (t) => {
  const { opts, path, put, read } = fixture(t);
  // Existing role in 0.3.0. Altering even one line must prevent adoption.
  const original = [
    'name = "researcher"',
    'description = "Read-only codebase and call-chain investigator. Traces real routes, schemas, and consumers without editing files."',
    'model_reasoning_effort = "medium"',
    'developer_instructions = """',
    'You are a read-only codebase researcher. Never edit files or mutate git state.',
    'Locate targets with rg first, read bounded line ranges, and report:',
    '1. Exact file paths and line ranges observed.',
    '2. Verified call chain or data flow (clearly separating observed facts from inferences).',
    '3. Open risks or missing links.',
    '"""',
    "",
  ].join("\r\n");
  const role = ".codex/agents/researcher.toml";
  put(lock, JSON.stringify({ package: "devloop-skills", scope: "project", target: "codex",
    version: "0.3.0", mode: "copy", withAgents: true, skills: ["grilling"] }));
  put(role, original);
  put(skill + "/SKILL.md", "hand edited 0.3.0");
  syncSkills(opts);
  const expected = readFileSync(new URL("../templates/codex-agents/researcher.toml", import.meta.url), "utf8");
  assert.equal(read(role), expected);
  uninstallSkills(opts);
  assert.ok(!existsSync(path(role)));
  assert.equal(read(skill + "/SKILL.md"), "hand edited 0.3.0");
});

test("project links cannot redirect installs or uninstalls to a different directory", (t) => {
  for (const name of [".agents", ".agents/skills", ".snow", ".snow/hooks", ".codex", ".codex/agents"]) {
    const { opts, path } = fixture(t);
    const outside = fixture(t);
    mkdirSync(dirname(path(name)), { recursive: true });
    symlinkSync(outside.opts.projectDir, path(name), "junction");
    assert.throws(() => syncSkills(opts), /symlink/);
    assert.throws(() => uninstallSkills(opts), /symlink/);
    assert.deepEqual(readdirSync(outside.opts.projectDir), []);
  }
});

test("rule files and locks must be regular files with no external links", (t) => {
  for (const name of ["AGENTS.md", ".snow/ROLE.md", lock]) {
    const { opts, path } = fixture(t);
    const outside = fixture(t);
    outside.put("precious", "do not modify");
    mkdirSync(dirname(path(name)), { recursive: true });
    if (process.platform === "win32") linkSync(outside.path("precious"), path(name));
    else symlinkSync(outside.path("precious"), path(name));
    assert.throws(() => syncSkills({ ...opts, withRules: true }), /symlink|regular file/);
    assert.equal(outside.read("precious"), "do not modify");
  }
});
