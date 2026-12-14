import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import {
  listAvailableSkills,
  repoRoot,
  resolveLockPath,
  syncSkills,
  uninstallSkills,
} from "../scripts/sync-skills.mjs";

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

test("listAvailableSkills includes the autonomous framework", () => {
  const skills = listAvailableSkills();
  for (const id of ["autonomous-development", "project-understanding", "project-conventions",
    "business-understanding", "design-system", "context-management"]) assert.ok(skills.includes(id), id);
  assert.ok(skills.includes("modern-web-guidance"));
  assert.ok(skills.includes("react-typescript-engineering"));
  assert.ok(skills.includes("browser-devtools-debugging"));
  assert.ok(skills.includes("backend-engineering"));
  assert.ok(skills.includes("subagent-orchestration"));
});

test("every skill has Codex agents/openai.yaml", () => {
  for (const id of listAvailableSkills()) {
    const yamlPath = join(repoRoot, "skills", id, "agents", "openai.yaml");
    assert.ok(existsSync(yamlPath), `missing ${yamlPath}`);
  }
});

test("global sync with rules and hooks is idempotent across isolated homes", () => {
  const sandbox = makeTempDir("devloop-global-");
  const prevEnv = {
    SNOW_HOME: process.env.SNOW_HOME,
    GEMINI_CONFIG_DIR: process.env.GEMINI_CONFIG_DIR,
    GEMINI_HOME: process.env.GEMINI_HOME,
    CODEX_HOME: process.env.CODEX_HOME,
  };
  try {
    process.env.SNOW_HOME = join(sandbox, "snow");
    process.env.GEMINI_CONFIG_DIR = join(sandbox, "gemini", "config");
    process.env.GEMINI_HOME = join(sandbox, "gemini");
    process.env.CODEX_HOME = join(sandbox, "codex");

    const opts = {
      target: "all",
      scope: "global",
      mode: "copy",
      projectDir: sandbox,
      skills: null,
      withRules: true,
      withHooks: true,
      withAgents: true,
      dryRun: false,
    };

    syncSkills(opts);
    syncSkills(opts);

    assert.ok(existsSync(join(process.env.SNOW_HOME, "skills", "plan-execute", "SKILL.md")));
    assert.ok(existsSync(join(process.env.SNOW_HOME, "hooks", "snow-workflow-hook.mjs")));
    assert.ok(existsSync(join(process.env.GEMINI_CONFIG_DIR, "skills", "modern-web-guidance", "SKILL.md")));
    assert.ok(existsSync(join(process.env.CODEX_HOME, "skills", "backend-engineering", "agents", "openai.yaml")));
    assert.ok(existsSync(join(process.env.CODEX_HOME, "agents", "researcher.toml")));
    assert.ok(existsSync(join(process.env.CODEX_HOME, "agents", "reviewer.toml")));

    for (const ruleFile of [
      join(process.env.SNOW_HOME, "ROLE.md"),
      join(process.env.GEMINI_CONFIG_DIR, "GEMINI.md"),
      join(process.env.CODEX_HOME, "AGENTS.md"),
    ]) {
      const text = readFileSync(ruleFile, "utf8");
      const matches = text.match(/devloop-skills:workflow:start/g) ?? [];
      assert.equal(matches.length, 1, `expected single workflow block in ${ruleFile}`);
    }
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("project scope installs .snow, .agents/skills, AGENTS.md, and .agents/rules", () => {
  const project = makeTempDir("devloop-project-");
  try {
    syncSkills({
      target: "all",
      scope: "project",
      mode: "copy",
      projectDir: project,
      skills: new Set(["grilling", "plan-execute"]),
      withRules: true,
      withHooks: true,
      withAgents: true,
      dryRun: false,
    });

    assert.ok(existsSync(join(project, ".snow", "skills", "grilling", "SKILL.md")));
    assert.ok(existsSync(join(project, ".snow", "hooks", "snow-workflow-hook.mjs")));
    assert.ok(existsSync(join(project, ".snow", "subagents.recommended.json")));
    assert.ok(existsSync(join(project, ".agents", "skills", "plan-execute", "SKILL.md")));
    assert.ok(existsSync(join(project, ".codex", "agents", "implementer.toml")));
    assert.ok(existsSync(join(project, "AGENTS.md")));
    assert.ok(existsSync(join(project, ".agents", "rules", "devloop-workflow.md")));
    assert.ok(existsSync(resolveLockPath("project", project)));

    const guidePath = join(project, ".agents", "rules", "project-guide.md");
    assert.ok(existsSync(guidePath));
    writeFileSync(guidePath, "# Custom Pitfalls\n- keep me\n", "utf8");
    syncSkills({
      target: "all",
      scope: "project",
      mode: "copy",
      projectDir: project,
      skills: new Set(["grilling", "plan-execute"]),
      withRules: true,
      withHooks: true,
      withAgents: true,
      dryRun: false,
    });
    assert.equal(readFileSync(guidePath, "utf8"), "# Custom Pitfalls\n- keep me\n");

    uninstallSkills({ target: "all", scope: "project", projectDir: project });
    assert.ok(!existsSync(join(project, ".snow", "skills", "grilling", "SKILL.md")));
    assert.ok(!existsSync(join(project, ".agents", "skills", "plan-execute", "SKILL.md")));
    assert.ok(!existsSync(resolveLockPath("project", project)));
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test("CLI validate, list, and doctor commands exit 0", () => {
  for (const args of [["validate"], ["list"], ["doctor"]]) {
    const res = spawnSync(process.execPath, [join(repoRoot, "bin", "cli.mjs"), ...args], {
      encoding: "utf8",
    });
    assert.equal(res.status, 0, `${args.join(" ")} failed: ${res.stderr}`);
  }
});
