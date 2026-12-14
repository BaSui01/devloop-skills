#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { analyzeProject, inspectContext } from "../dist/context/project-context.js";
import { activateHosts } from "../scripts/activate.mjs";
import { selectAdapters } from "../scripts/adapters/index.mjs";
import {
  listAvailableSkills,
  readSkillMeta,
  readPackageVersion,
  repoRoot,
  resolveLockPath,
  planRules,
  syncRules,
  resolveTargetDirs,
  syncSkills,
  uninstallSkills,
} from "../scripts/sync-skills.mjs";

const PRESETS = {
  full: {
    label: "Full framework",
    skills: null,
  },
  minimal: {
    label: "Minimal core (grilling, plan-execute)",
    skills: ["grilling", "plan-execute"],
  },
  frontend: {
    label: "Frontend & Browser (React 19, TS, Modern Web, UI Verification, DevTools)",
    skills: [
      "project-understanding",
      "project-conventions",
      "design-system",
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

function printHelp() {
  console.log(`devloop-skills v${readPackageVersion()}

Autonomous Recursive Self-Evolution framework for Snow CLI, Snow App, Antigravity, and Codex.

Usage:
  npx devloop-skills [command] [options]

Lifecycle & Daemon Commands:
  init        Initialize skills, rules, roles, SQLite store, config & recovery baseline
  install     Interactive guided installer (default)
  doctor      Inspect installed skills, rules, SQLite, RecoveryKernel, daemon & adapters
  status      Inspect runtime, queue, events, budget, metrics, canaries & generations
  health      Run integrity and reliability health checks across SQLite, kernel & daemon
  start|stop|restart|pause|resume   Manage background DevLoop runtime
  daemon      install|uninstall|start|stop|pause|resume|restart|status|health|logs

Autonomy, Learning & Evolution Commands:
  autonomy    once|daemon|status — Run or inspect continuous learning & evolution scheduler
  events      list|replay — Inspect or replay unified event bus records
  queue       list|enqueue|retry|cancel|dlq — Manage persistent priority task queue
  learn       mine|suggest|list|approve|reject — Mine and verify candidate lessons
  knowledge   status|verify|maintain|sync-global|import-global — Manage long-term memory
  evolve      status|analyze|report|history|propose|diff|evaluate|promote|rollback|feedback|diagnose|patterns|prevent|memories|share|import|research
  research    status|run|discover — Discover autonomous improvement hypotheses
  self        inspect|improve|verify — Self-inspection & isolated self-development
  generations list|compare|run — Recursive meta-evolution generation lineage
  versions    list|activate|rollback — Manage version lineage & RecoveryKernel
  budget      status — Inspect multi-dimensional resource & cost budgets
  config      show|explain|migrate — Inspect unified configuration & provenance
  perf|soak   Measure local benchmarks or run accelerated/long-running stability checks

Engineering & Project Commands:
  analyze|design|refresh|verify   Index & verify project architecture, domain & design tokens
  task        Start, dispatch, check, resume or complete work (task --help)
  run         Drive a host with an explicit check and retry budget (run --help)
  graph|impact|watch|audit|context|domain|flow|trace|contracts|components|visual
  test-plan|test|parallel|mcp|snow-app|dashboard|matrix|governance|suite|benchmark
  activate|memory|sync-rules|uninstall|list|validate

Options:
  --target <all|snow-cli|snow-app|antigravity|codex>   Target agent(s) (default: all)
  --scope <project|global>                Install scope (default: project)
  --mode <auto|copy|symlink|junction>     Sync mode
  --preset <full|minimal|frontend|debug>  Skill bundle preset (default: full)
  --skills <a,b,c>                        Explicit comma-separated skill list
  --project <path>                        Project directory when --scope project
  --with-rules / --no-rules               Inject closed-loop workflow rules (default: --with-rules)
  --with-hooks / --no-hooks               Install Snow CLI workflow hook script (default: --with-hooks)
  --with-agents / --no-agents             Install Codex .toml & Snow subagent templates (default: --with-agents)
  --yes, -y                               Non-interactive mode using defaults/flags
  --dry-run                               Preview actions without writing
  --json                                  Machine-readable JSON output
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
    } else if (a === "--json") {
      opts.json = true;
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

async function runDoctor(target, scope, projectDir) {
  const skills = listAvailableSkills();
  console.log(`\nEnvironment Doctor | OS: ${process.platform} (${process.arch}) | Node: ${process.version} | Scope: ${scope}\n`);
  for (const t of resolveTargetDirs(target, scope, projectDir)) {
    const installed = skills.filter((id) => existsSync(join(t.dir, id, "SKILL.md")));
    console.log(`[${t.name}] ${t.dir}`);
    console.log(`  Installed skills: ${installed.length}/${skills.length}`);
  }
  console.log("\n[Rules]");
  const rules = planRules(target, scope, projectDir);
  for (const rule of rules) {
    if (rule.status !== "absent") console.log(`  ${rule.name}: ${rule.file} (${rule.kind}: ${rule.status})`);
  }
  if (scope === "project" && rules.some((rule) => rule.status !== "absent" && rule.status !== "missing")) {
    const outdated = planRules(target, "global", projectDir)
      .filter((rule) => rule.before && rule.status !== "missing" && rule.status !== "current");
    if (outdated.length) {
      console.log("  Global rules also need review. Preview with devloop-skills sync-rules --scope global --dry-run");
    }
  }
  const lockPath = resolveLockPath(scope, projectDir);
  if (existsSync(lockPath)) {
    try {
      const lock = JSON.parse(readFileSync(lockPath, "utf8"));
      console.log(`\n[Lockfile] ${lockPath} (v${lock.version}, updated ${lock.updatedAt})`);
    } catch {
      console.log(`\n[Lockfile] ${lockPath} (unreadable)`);
    }
  } else {
    console.log(`\n[Lockfile] not found at ${lockPath}`);
  }

  console.log("\n[Native Adapters]");
  const activation = activateHosts({ target, scope, projectDir, status: true });
  for (const host of activation.hosts) {
    console.log(`  ${host.id}: ${host.roles.length} roles, ${host.hooks.length} hooks, ${host.configured ? "configured" : "incomplete"} (activate --status --probe for discovery)`);
  }
  for (const adapter of selectAdapters(target)) {
    for (const line of adapter.inspect({ scope, projectDir, repoRoot })) {
      console.log(`  ${line}`);
    }
  }
  if (scope === "project") {
    console.log("\n[Project knowledge]");
    const report = inspectContext(projectDir);
    console.log(report.ok ? "  Source fingerprints and reports verified" : "  Run devloop-skills refresh");
    for (const issue of report.issues.slice(0, 8)) console.log("  " + issue);
    const state = join(projectDir, ".agents", "state", "current-task.json");
    if (existsSync(state)) console.log("  Task state found. Run devloop-skills task resume.");

    try {
      const { collectSystemHealth } = await import("../dist/observability/metrics-and-soak.js");
      const sysHealth = collectSystemHealth(projectDir);
      console.log("\n[v1.0 Runtime & SQLite]");
      console.log(`  SQLite OK: ${sysHealth.sqlite.ok} (${sysHealth.sqlite.sizeBytes} bytes)`);
      console.log(`  RecoveryKernel: ${sysHealth.recoveryKernel.healthy ? "healthy" : sysHealth.recoveryKernel.issues.join("; ")}`);
      console.log(`  Daemon: ${sysHealth.daemon.status} | Daily Calls: ${sysHealth.budget.periods.daily?.spentCalls ?? 0}/${sysHealth.budget.caps.dailyMaxCalls ?? "unbounded"}`);
    } catch (err) {
      if (err?.code !== "ERR_MODULE_NOT_FOUND") {
        console.warn(`\n[v1.0 Runtime & SQLite] diagnostic warning: ${err?.message ?? err}`);
      }
    }
  }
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
    console.log("Native setup for Snow CLI, Snow App, Antigravity, and Codex.\n");

    if (!opts.explicitFlags.has("target")) {
      const ans = (
        await rl.question(
          "1) Select target agent(s) [1=all (default), 2=snow-cli, 3=antigravity, 4=codex, 5=snow-app]: ",
        )
      ).trim();
      const map = { "": "all", "1": "all", all: "all", "2": "snow-cli", "5": "snow-app", "snow-app":"snow-app", "snow-cli":"snow-cli", snow: "snow-cli", "3": "antigravity", antigravity: "antigravity", "4": "codex", codex: "codex" };
      opts.target = map[ans.toLowerCase()] ?? "all";
    }

    if (!opts.explicitFlags.has("scope")) {
      const ans = (await rl.question("2) Install scope [1=project (recommended, default), 2=global]: ")).trim();
      opts.scope = ans === "2" || ans.toLowerCase() === "global" ? "global" : "project";
    }

    if (!opts.explicitFlags.has("preset") && !opts.explicitFlags.has("skills")) {
      const ans = (
        await rl.question(
          "3) Skill preset [1=full (all skills, default), 2=minimal, 3=frontend+browser, 4=debug+fullstack]: ",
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
Done! Quick-start commands & prompts in Snow App / Antigravity / Codex:
  - Status & Health : devloop-skills status  |  devloop-skills health
  - Autonomous Loop : devloop-skills autonomy once  |  devloop-skills daemon start
  - Feature loop    : "Use autonomous-development to follow existing patterns, implement and verify."
  - Debug loop      : "Use diagnosing-bugs + browser-devtools-debugging to find root cause before editing."
  - UI verify       : "Use ui-verification to measure layout geometry and verify console/network."
`);
}

async function main() {
  const args = process.argv.slice(2);
  const v1Commands = new Set([
    "status", "health", "start", "stop", "restart", "pause", "resume",
    "daemon", "events", "queue", "knowledge", "research", "self",
    "generations", "versions", "budget", "perf", "soak", "config", "eval-coding",
  ]);
  if (args[0] && v1Commands.has(args[0].toLowerCase())) {
    const handled = await (await import("../dist/cli/v1-commands.js")).runV1Command(args[0].toLowerCase(), args.slice(1));
    if (handled) return;
  }

  const core = {
    "snow-app": ["host-config", "runSnowApp"], mcp: ["mcp", "runMcp"], dashboard: ["dashboard", "runDashboard"],
    parallel: ["parallel", "runParallel"], audit: ["health", "runHealth"],
    components: ["design", "runDesign", true], test: ["testing", "runTesting", true],
    "test-plan": ["testing", "runTesting", true],
    graph: ["graph/cli", "runGraph", true], impact: ["graph/cli", "runGraph", true],
    explore: ["graph/cli", "runGraph", true], search: ["graph/cli", "runGraph", true],
    node: ["graph/cli", "runGraph", true], callers: ["graph/cli", "runGraph", true],
    callees: ["graph/cli", "runGraph", true], cycles: ["graph/cli", "runGraph", true],
    watch: ["sync/workspace-refresh", "runWatch"],
  };
  for (const command of ["context", "domain", "contracts", "trace", "flow", "learn"]) {
    core[command] = ["knowledge/index", "runKnowledge", true];
  }
  if (args[0] === "visual" && args[1] === "repair") {
    return (await import("../dist/design.js")).runDesign(args.slice(1));
  }
  if (Object.hasOwn(core,args[0])) {
    const [file, fn, keep] = core[args[0]];
    return (await import(`../dist/${file}.js`))[fn](keep ? args : args.slice(1));
  }
  const handlers = {
    visual: ["visual", "runVisual"], activate: ["activate", "runActivate"],
    memory: ["memory", "runMemory"],
    matrix: ["matrix","runMatrix"],
    governance: ["governance","runGovernance"],
    suite: ["suite", "runSuite"], evolve: ["evolution", "runEvolution"],
    autonomy: ["autonomy", "runAutonomy"],
    benchmark: ["benchmark", "runBenchmark"],
  };
  if (Object.hasOwn(handlers, args[0])) {
    const [file, handler] = handlers[args[0]];
    const module = await import(`../scripts/${file}.mjs`);
    return module[handler](args.slice(1));
  }
  if (args[0] === "task") {
    const { runTask, taskHelp } = await import("../scripts/tasks.mjs");
    if (!args[1] || ["-h", "--help", "help"].includes(args[1])) return console.log(taskHelp);
    return runTask(args.slice(1));
  }
  if (args[0] === "run") {
    const { runAgent } = await import("../scripts/run.mjs");
    return runAgent(args.slice(1));
  }
  const opts = parseCliArgs(args);
  const knowledge = ["analyze", "design", "refresh", "verify"].includes(opts.command);
  if (opts.json && !knowledge) throw new Error("Use --json with analyze, design, refresh, verify, task or v1 status commands.");
  if (opts.scope !== "project" && (knowledge || opts.command === "init")) {
    throw new Error("Project commands require --scope project");
  }
  if (knowledge) {
    const verify = opts.command === "verify";
    const result = verify ? inspectContext(opts.projectDir)
      : analyzeProject(opts.projectDir, { dryRun: opts.dryRun, designOnly: opts.command === "design" });
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    else {
      console.log(`${opts.command} | ${result.files} sources | ${result.changed.length} changed | ${result.ok === false ? "needs attention" : "OK"}`);
      if (result.stack?.length) console.log("Stack:", result.stack.join(", "));
      if (opts.command === "design") console.log(JSON.stringify(result.design, null, 2));
      for (const file of result.planned ?? []) console.log(opts.dryRun ? "Would update" : "Updated", file);
      for (const warning of [...(result.warnings ?? []), ...(result.issues ?? [])]) console.warn(warning);
    }
    if (result.ok === false) process.exitCode = 1;
    return;
  }

  if (opts.command === "list") {
    runList();
    return;
  }
  if (opts.command === "sync-rules") {
    if (!opts.withRules) throw new Error("sync-rules cannot be used with --no-rules");
    const plans = syncRules(opts.target, opts.scope, opts.projectDir, opts.dryRun);
    if (plans.some((rule) => rule.conflict)) process.exitCode = 1;
    return;
  }
  if (opts.command === "doctor") {
    await runDoctor(opts.target, opts.scope, opts.projectDir);
    return;
  }
  if (opts.command === "validate") {
    runValidate();
    return;
  }
  if (opts.command === "uninstall") {
    const removal = activateHosts({ ...opts, remove: true });
    for (const info of removal.hosts) for (const issue of info.issues) console.warn(issue);
    uninstallSkills({
      target: opts.target,
      scope: opts.scope,
      projectDir: opts.projectDir,
      dryRun: opts.dryRun,
    });
    return;
  }
  if (opts.command === "init") opts.yes = true;
  else if (opts.command !== "install") {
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
    const result = activateHosts(opts);
    for (const host of result.hosts) {
      if (host.id === "snow-app") {
        console.log("  Snow App: import and enable the desktop tool plugin. Run devloop-skills snow-app plugin to bind this project.");
        continue;
      }
      console.log(`  ${host.id}: ${host.roles.length} roles, ${host.hooks.length} hooks configured`);
      for (const issue of host.issues) console.warn("  " + issue);
    }
    if (opts.scope === "project") {
      try {
        const { initializeProjectRuntime } = await import("../dist/cli/v1-commands.js");
        const runtimeInit = initializeProjectRuntime(opts.projectDir);
        console.log(`  v${readPackageVersion()} runtime: SQLite schema v${runtimeInit.schemaVersion} ready (${runtimeInit.dbPath})`);
      } catch (err) {
        if (err?.code !== "ERR_MODULE_NOT_FOUND") throw err;
      }
    }
    printNextSteps();
  }
}

main().catch((err) => {
  console.error(`Error: ${err?.message ?? err}`);
  process.exit(1);
});
