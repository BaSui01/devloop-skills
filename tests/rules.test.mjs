import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { repoRoot } from "../scripts/sync-skills.mjs";

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), "devloop scope "));
  const project = join(base, "project");
  const user = join(base, "user");
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(project);
  const env = { ...process.env, CODEX_HOME: join(user, "codex"), SNOW_HOME: join(user, "snow"),
    GEMINI_HOME: join(user, "gemini"), GEMINI_CONFIG_DIR: join(user, "gemini/config") };
  const run = (args, expected = 0) => {
    const result = spawnSync(process.execPath, [join(repoRoot, "bin/cli.mjs"), ...args],
      { cwd: project, env, encoding: "utf8" });
    assert.equal(result.status, expected, result.stderr + result.stdout);
    return result.stdout + result.stderr;
  };
  const write = (name, data) => {
    const path = join(project, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data);
  };
  const read = (path) => readFileSync(join(project, path), "utf8");
  const exists = (path) => existsSync(join(project, path));
  return { run, read, write, exists };
}

for (const first of ["project", "global"]) {
  test("global fallback and project entry work independently, " + first + " first", (t) => {
    const { run, read, exists, write } = fixture(t);
    write("../user/codex/AGENTS.md", "# Personal\r\nUse my language.  \r\n");
    write("AGENTS.md", "# Team\nUse the local test runner.\n");
    const sync = (scope) => run(["install", "--scope", scope, "--yes", "--mode", "copy", "--preset", "minimal"]);
    sync(first);
    if (first === "global") assert.equal(read("AGENTS.md"), "# Team\nUse the local test runner.\n");
    else assert.equal(read("../user/codex/AGENTS.md"), "# Personal\r\nUse my language.  \r\n");
    sync(first === "global" ? "project" : "global");
    const workflow = read(".agents/rules/devloop-workflow.md");
    const entries = [["../user/codex/AGENTS.md", "AGENTS.md"], ["../user/snow/ROLE.md", "ROLE.md"],
      ["../user/gemini/config/GEMINI.md", "AGENTS.md"]];
    for (const [personal, local] of entries) {
      assert.match(read(personal), /DevLoop Global Defaults/);
      assert.match(read(local), /DevLoop Project Entry/);
      assert.match(read(local), /\.agents\/rules\/devloop-workflow\.md/);
      assert.doesNotMatch(read(personal) + read(local), /devloop-skills audit/);
    }
    assert.ok(read("../user/codex/AGENTS.md").startsWith("# Personal\r\nUse my language.  \r\n"));
    assert.match(read("AGENTS.md"), /^# Team\nUse the local test runner\./);
    assert.match(workflow, /devloop-skills audit/);
    assert.ok(!exists(".snow/ROLE.md"));
    assert.doesNotMatch(run(["sync-rules", "--dry-run"]), /would update|would remove/);
    assert.doesNotMatch(run(["sync-rules", "--scope", "global", "--dry-run"]), /would update|would remove/);
  });
}

test("migrate duplicates, keep team text, preserve legacy notes and avoid creating installs", (t) => {
  const { run, read, write, exists } = fixture(t);
  const block = readFileSync(join(repoRoot, "templates/PROJECT_WORKFLOW.md"), "utf8").trim().replace(/\r?\n/g, "\r\n");
  const original = "# Team\r\n" + block + "\r\nKeep this.\r\n" + block + "\r\n";
  write("AGENTS.md", original);
  write(".snow/ROLE.md", block + "\r\n# Existing local role\r\n");
  write("../user/codex/AGENTS.md", block);
  const diagnosis = run(["doctor"]);
  assert.match(diagnosis, /duplicate blocks/);
  assert.match(diagnosis, /sync-rules --scope global --dry-run/);
  run(["sync-rules", "--dry-run"]);
  assert.equal(read("AGENTS.md"), original);
  run(["sync-rules"]);
  assert.equal(read("../user/codex/AGENTS.md"), block);
  assert.equal(read("AGENTS.md").match(/devloop-skills:project:start/g)?.length, 1);
  assert.ok(read("AGENTS.md").includes("\r\nKeep this.\r\n"));
  assert.doesNotMatch(read("AGENTS.md"), /(?<!\r)\n/);
  assert.equal(read(".snow/ROLE.md").trim(), "# Existing local role");
  assert.ok(!exists(".agents/.devloop-lock.json") && !exists(".agents/skills"));
  write(".snow/ROLE.md", block + "\r\n");
  run(["sync-rules", "--target", "snow-cli"]);
  assert.ok(!exists(".snow/ROLE.md"));
});

test("preserve modified or broken rule blocks; single-host migration stays scoped", (t) => {
  const { run, read, write, exists } = fixture(t);
  const start = "<!-- devloop-skills:workflow:start -->";
  const end = "<!-- devloop-skills:workflow:end -->";
  for (const original of [start + "\nMy custom rule\n" + end, start + "\nMy partial rule", end + start]) {
    write("AGENTS.md", original);
    assert.match(run(["sync-rules", "--target", "codex"], 1), /preserved/);
    assert.equal(read("AGENTS.md"), original);
    assert.ok(!exists("ROLE.md"));
  }
  assert.ok(exists(".agents/rules/devloop-workflow.md"));
});

test("sync writes only DevLoop markers and leaves another tool's workflow intact", (t) => {
  const { run, read, write } = fixture(t);
  const other = "<!-- team-tool:workflow:start -->\nKeep the local policy.\n<!-- team-tool:workflow:end -->\n";
  write("AGENTS.md", other);
  run(["sync-rules"]);
  run(["sync-rules", "--scope", "global"]);
  assert.ok(read("AGENTS.md").startsWith(other));
  for (const [path, kind] of [
    ["AGENTS.md", "project"], ["ROLE.md", "project"],
    ["../user/codex/AGENTS.md", "workflow"], [".agents/rules/devloop-workflow.md", "workflow"],
  ]) {
    const text = read(path).replace(other, "");
    assert.deepEqual(text.match(/<!-- .*? -->/g), [
      `<!-- devloop-skills:${kind}:start -->`, `<!-- devloop-skills:${kind}:end -->`,
    ]);
  }
  assert.doesNotMatch(run(["sync-rules", "--dry-run"]), /would update/);
});
