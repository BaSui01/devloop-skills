#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import {
  listAvailableSkills,
  readSkillMeta,
  repoRoot,
  resolveGlobalHomes,
  resolveRuleFiles,
  resolveTargetDirs,
  syncSkills,
} from "../scripts/sync-skills.mjs";

const PRESETS = {
  full: {
    label: "Full suite (all 12 skills)",
    skills: null,
  },
  minimal: {
    label: "Minimal core (grilling, plan-execute)",
    skills: ["grilling", "plan-execute"],
  },
  frontend: {
    label: "Frontend & Browser (React 19, TS, Modern Web, UI Verification, DevTools)",
    skills: [
      "plan-execute",
      "modern-web-guidance",
      "react-typescript-engineering",
      "ui-verification",
      "browser-devtools-debugging",
      "diagnosing-bugs",
    ],
  },
  debug: {
    label: "Debug & Fullstack (Diagnosing, DevTools, UI Verification, Backend, Handoff)",
    skills: [
      "diagnosing-bugs",
      "browser-devtools-debugging",
      "ui-verification",
      "backend-engineering",
      "handoff",
    ],
  },
};

function isRunningFromNpxCache() {
  const normalized = repoRoot.replace(/\\/g, "/");
  return normalized.includes("/_npx/") || normalized.includes("/npm-cache/");
}

function readPackageVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
    return pkg.version || "0.2.0";
  } catch {
    return "0.2.0";
  }
}

function printHelp() {
  console.log(`devloop-skills v${readPackageVersion()}

Cross-agent & cross-OS onboarding CLI for Snow App, Antigravity, and Codex.

Usage:
  npx devloop-skills [command] [options]

Commands:
  install     Interactive guided installer (default)
  list        List all bundled skills
  doctor      Inspect installed skills & closed-loop rules on this machine
  validate    Validate skill frontmatter and documentation links

Options:
  --target <all|snow|antigravity|codex>   Target agent(s) (default: all)
  --scope <project|global>                Install scope (default: project)
  --mode <auto|copy|symlink|junction>     Sync mode (auto uses copy inside npx cache, junction on Win, symlink on Mac/Linux)
  --preset <full|minimal|frontend|debug>  Skill bundle preset (default: full)
  --skills <a,b,c>                        Explicit comma-separated skill list
  --project <path>                        Project directory when --scope project
  --with-rules / --no-rules               Inject closed-loop workflow rules (default: --with-rules)
  --with-hooks / --no-hooks               Install Snow App workflow hook script (default: --with-hooks)
  --with-agents / --no-agents             Install Codex native .toml subagents (default: --with-agents)
  --yes, -y                               Non-interactive mode using defaults/flags
  --dry-run                               Preview actions without writing
  -v, --version                           Show version
  -h, --help                              Show help
`);
}

function parseCliArgs(argv) {
  const args = [...argv];
  let command = "install";
  if (args[0] && !args[0].startsWith("-")) {
    command = args.shift().toLowerCase();
  }

  const opts = {
    command,
    target: "all",
    scope: "project",
    mode: isRunningFromNpxCache() ? "copy" : "auto",
    preset: "full",
    skills: null,
    projectDir: process.cwd(),
    withRules: true,
    withHooks: true,
    withAgents: true,
    yes: false,
    dryRun: false,
    explicitFlags: new Set(),
  };

  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === "--target" && args[i + 1]) {
      opts.target = args[++i].toLowerCase();
      opts.explicitFlags.add("target");
    } else if (a === "--scope" && args[i + 1]) {
      opts.scope = args[++i].toLowerCase();
      opts.explicitFlags.add("scope");
    } else if (a === "--mode" && args[i + 1]) {
      opts.mode = args[++i].toLowerCase();
      opts.explicitFlags.add("mode");
    } else if (a === "--preset" && args[i + 1]) {
      opts.preset = args[++i].toLowerCase();
      opts.explicitFlags.add("preset");
    } else if (a === "--skills" && args[i + 1]) {
      opts.skills = new Set(
        args[++i]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      );
      opts.explicitFlags.add("skills");
    } else if (a === "--project" && args[i + 1]) {
      opts.projectDir = resolve(args[++i]);
      opts.explicitFlags.add("project");
    } else if (a === "--with-rules") {
      opts.withRules = true;
      opts.explicitFlags.add("withRules");
    } else if (a === "--no-rules") {
      opts.withRules = false;
      opts.explicitFlags.add("withRules");
    } else if (a === "--with-hooks") {
      opts.withHooks = true;
      opts.explicitFlags.add("withHooks");
    } else if (a === "--no-hooks") {
      opts.withHooks = false;
      opts.explicitFlags.add("withHooks");
    } else if (a === "--with-agents") {
      opts.withAgents = true;
      opts.explicitFlags.add("withAgents");
    } else if (a === "--no-agents") {
      opts.withAgents = false;
      opts.explicitFlags.add("withAgents");
    } else if (a === "--yes" || a === "-y") {
      opts.yes = true;
    } else if (a === "--dry-run") {
      opts.dryRun = true;
    } else if (a === "-v" || a === "--version") {
      console.log(readPackageVersion());
      process.exit(0);
    } else if (a === "-h" || a === "--help") {
      printHelp();
      process.exit(0);
    } else {
      console.error(`Unknown option: ${a}`);
      printHelp();
      process.exit(1);
    }
  }

  return opts;
}

function runList() {
  const skills = listAvailableSkills();
  console.log(`\nBundled Skills (${skills.length}):\n`);
  for (const id of skills) {
    const { description } = readSkillMeta(id);
    console.log(`- ${id}\n  ${description}\n`);
  }
}

function findChromeDevToolsActivePort() {
  const home = homedir();
  const candidates =
    process.platform === "win32"
      ? [join(process.env.LOCALAPPDATA || join(home, "AppData", "Local"), "Google", "Chrome", "User Data", "DevToolsActivePort")]
      : process.platform === "darwin"
        ? [join(home, "Library", "Application Support", "Google", "Chrome", "DevToolsActivePort")]
        : [join(home, ".config", "google-chrome", "DevToolsActivePort"), join(home, ".config", "chromium", "DevToolsActivePort")];
  return candidates.find((p) => existsSync(p)) ?? null;
}

function runDoctor(scope, projectDir) {
  const skills = listAvailableSkills();
  console.log(`\nEnvironment Doctor | OS: ${process.platform} (${process.arch}) | Node: ${process.version} | Scope: ${scope}\n`);
  for (const t of resolveTargetDirs("all", scope, projectDir)) {
    const installed = skills.filter((id) => existsSync(join(t.dir, id, "SKILL.md")));
    console.log(`[${t.name}] ${t.dir}`);
    console.log(`  Installed skills: ${installed.length}/${skills.length}`);
  }
  console.log("\n[Rules]");
  for (const r of resolveRuleFiles("all", scope, projectDir)) {
    const hasFile = existsSync(r.file);
    const hasWorkflow =
      hasFile && readFileSync(r.file, "utf8").includes("basui-agent-skills:workflow:start");
    console.log(`  ${r.name}: ${r.file} (${hasWorkflow ? "workflow rules active" : hasFile ? "file exists, no workflow block" : "not created"})`);
  }
  const { snowHome, geminiConfigHome, codexHome } = resolveGlobalHomes();
  const hookPath =
    scope === "global"
      ? join(snowHome, "hooks", "snow-workflow-hook.mjs")
      : join(projectDir, ".snow", "hooks", "snow-workflow-hook.mjs");
  const codexAgentsDir =
    scope === "global" ? join(codexHome, "agents") : join(projectDir, ".codex", "agents");
  const codexAgentNames = ["researcher.toml", "implementer.toml", "browser-verifier.toml", "reviewer.toml"];
  const installedCodexAgents = codexAgentNames.filter((f) => existsSync(join(codexAgentsDir, f)));
  const mcpConfigPath = join(geminiConfigHome, "mcp_config.json");
  const hasChromeMcp =
    existsSync(mcpConfigPath) && readFileSync(mcpConfigPath, "utf8").includes("chrome-devtools");
  const activePort = findChromeDevToolsActivePort();

  console.log("\n[Native Integrations]");
  console.log(`  Snow workflow hook : ${existsSync(hookPath) ? `installed (${hookPath})` : "not installed (run install --with-hooks)"}`);
  console.log(`  Codex .toml agents : ${installedCodexAgents.length}/${codexAgentNames.length} (${codexAgentsDir})`);
  console.log(`  Antigravity MCP    : ${hasChromeMcp ? "chrome-devtools configured" : "chrome-devtools not found in mcp_config.json (see templates/mcp_config.recommended.json)"}`);
  console.log(`  Chrome DevTools    : ${activePort ? `DevToolsActivePort active (${activePort})` : "not detected (enable chrome://inspect/#remote-debugging for --autoConnect)"}`);
  console.log("");
}

function runValidate() {
  const res = spawnSync(process.execPath, [join(repoRoot, "scripts", "validate-skills.mjs"), repoRoot], {
    stdio: "inherit",
  });
  process.exit(res.status ?? 1);
}

async function promptInteractive(opts) {
  const rl = createInterface({ input, output });
  try {
    console.log(`\ndevloop-skills v${readPackageVersion()} (${process.platform}/${process.arch})`);
    console.log("Native setup for Snow App, Antigravity, and Codex.\n");

    if (!opts.explicitFlags.has("target")) {
      const ans = (
        await rl.question(
          "1) Select target agent(s) [1=all (default), 2=snow, 3=antigravity, 4=codex]: ",
        )
      ).trim();
      const map = { "": "all", "1": "all", all: "all", "2": "snow", snow: "snow", "3": "antigravity", antigravity: "antigravity", "4": "codex", codex: "codex" };
      opts.target = map[ans.toLowerCase()] ?? "all";
    }

    if (!opts.explicitFlags.has("scope")) {
      const ans = (await rl.question("2) Install scope [1=project (recommended, default), 2=global]: ")).trim();
      opts.scope = ans === "2" || ans.toLowerCase() === "global" ? "global" : "project";
    }

    if (!opts.explicitFlags.has("preset") && !opts.explicitFlags.has("skills")) {
      const ans = (
        await rl.question(
          "3) Skill preset [1=full (12 skills, default), 2=minimal, 3=frontend+browser, 4=debug+fullstack]: ",
        )
      ).trim();
      const pMap = { "": "full", "1": "full", "2": "minimal", "3": "frontend", "4": "debug" };
      opts.preset = pMap[ans] ?? "full";
    }

    if (!opts.explicitFlags.has("mode")) {
      const defaultMode = isRunningFromNpxCache() ? "copy" : "auto";
      const ans = (
        await rl.question(`4) Sync mode [auto/copy, default=${defaultMode}]: `)
      ).trim().toLowerCase();
      if (ans === "auto" || ans === "copy" || ans === "symlink" || ans === "junction") {
        opts.mode = ans;
      } else {
        opts.mode = defaultMode;
      }
    }

    if (!opts.explicitFlags.has("withRules")) {
      const ans = (
        await rl.question("5) Inject closed-loop dev & debug workflow rules? [Y/n]: ")
      ).trim().toLowerCase();
      opts.withRules = ans !== "n" && ans !== "no";
    }
  } finally {
    rl.close();
  }
}

function printNextSteps() {
  console.log(`
Done! Quick-start prompts in Snow App / Antigravity / Codex:
  - Feature loop : "Use grilling to settle requirements, then plan-execute in gated batches."
  - Debug loop   : "Use diagnosing-bugs + browser-devtools-debugging to find root cause before editing."
  - UI verify    : "Use ui-verification to measure layout geometry and verify console/network."
`);
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));

  if (opts.command === "list") {
    runList();
    return;
  }
  if (opts.command === "doctor") {
    runDoctor(opts.scope, opts.projectDir);
    return;
  }
  if (opts.command === "validate") {
    runValidate();
    return;
  }
  if (opts.command !== "install") {
    console.error(`Unknown command: ${opts.command}`);
    printHelp();
    process.exit(1);
  }

  if (!opts.yes && input.isTTY && output.isTTY) {
    await promptInteractive(opts);
  }

  if (!opts.skills) {
    const preset = PRESETS[opts.preset];
    if (!preset) {
      throw new Error(`Unknown preset "${opts.preset}". Expected: ${Object.keys(PRESETS).join(", ")}`);
    }
    if (preset.skills) {
      opts.skills = new Set(preset.skills);
    }
  }

  syncSkills({
    target: opts.target,
    scope: opts.scope,
    mode: opts.mode,
    projectDir: opts.projectDir,
    skills: opts.skills,
    withRules: opts.withRules,
    withHooks: opts.withHooks,
    withAgents: opts.withAgents,
    dryRun: opts.dryRun,
  });

  if (!opts.dryRun) {
    printNextSteps();
  }
}

main().catch((err) => {
  console.error(`Error: ${err?.message ?? err}`);
  process.exit(1);
});
