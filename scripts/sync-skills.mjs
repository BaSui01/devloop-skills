#!/usr/bin/env node
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { selectAdapters } from "./adapters/index.mjs";
import { analyzeProject } from "./context.mjs";
import { assertDestination, readOwnership, reconcile, writeLock } from "./managed-files.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(__dirname, "..");
export const skillsSourceDir = join(repoRoot, "skills");
const isWindows = process.platform === "win32";

export function parseArgs(argv) {
  const opts = {
    target: "all",
    scope: "project",
    mode: "auto",
    projectDir: process.cwd(),
    skills: null,
    dryRun: false,
    withRules: false,
    withHooks: false,
    withAgents: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--target" && argv[i + 1]) {
      opts.target = argv[++i].toLowerCase();
    } else if (arg === "--scope" && argv[i + 1]) {
      opts.scope = argv[++i].toLowerCase();
    } else if (arg === "--mode" && argv[i + 1]) {
      opts.mode = argv[++i].toLowerCase();
    } else if (arg === "--project" && argv[i + 1]) {
      opts.projectDir = resolve(argv[++i]);
    } else if (arg === "--skills" && argv[i + 1]) {
      opts.skills = new Set(
        argv[++i]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      );
    } else if (arg === "--with-rules") {
      opts.withRules = true;
    } else if (arg === "--with-hooks") {
      opts.withHooks = true;
    } else if (arg === "--with-agents") {
      opts.withAgents = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "-h" || arg === "--help") {
      printHelp();
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      printHelp();
      process.exit(1);
    }
  }
  return opts;
}

function printHelp() {
  console.log(`Usage: node scripts/sync-skills.mjs [options]

Cross-platform native sync via platform adapters (Snow CLI, Snow App, Antigravity, Codex).

Options:
  --target <snow-cli|snow-app|antigravity|codex|all>   Target agent platform (default: all)
  --scope <project|global>                Install into a project or globally (default: project)
  --mode <auto|symlink|junction|copy>     Sync mode (default: auto)
  --project <path>                        Project root when --scope project (default: cwd)
  --skills <a,b,c>                        Comma-separated skill names (default: all)
  --with-rules                            Idempotently inject closed-loop workflow rules
  --with-hooks                            Install Snow CLI workflow hook script
  --with-agents                           Install Codex .toml & Snow App subagent configs
  --dry-run                               Print planned actions without writing
  -h, --help                              Show help
`);
}

export function resolveTargetDirs(target, scope, projectDir) {
  if (scope !== "global" && scope !== "project") {
    throw new Error(`Invalid --scope "${scope}". Expected global or project.`);
  }
  const adapters = selectAdapters(target);
  const byDir = new Map();
  for (const adapter of adapters) {
    const dir = adapter.skillsDir(scope, projectDir);
    const existing = byDir.get(dir);
    if (existing) {
      existing.name = `${existing.name}+${adapter.id}`;
    } else {
      byDir.set(dir, { name: adapter.id, dir });
    }
  }
  return [...byDir.values()];
}

export function resolveRuleFiles(target, scope, projectDir) {
  const adapters = selectAdapters(target);
  const byFile = new Map();
  for (const adapter of adapters) {
    for (const entry of adapter.ruleFiles(scope, projectDir)) {
      if (!byFile.has(entry.file)) {
        byFile.set(entry.file, entry);
      }
    }
  }
  return [...byFile.values()];
}

export function listAvailableSkills() {
  return readdirSync(skillsSourceDir)
    .filter((entry) => statSync(join(skillsSourceDir, entry)).isDirectory())
    .filter((entry) => existsSync(join(skillsSourceDir, entry, "SKILL.md")))
    .sort();
}

export function readSkillMeta(id) {
  const text = readFileSync(join(skillsSourceDir, id, "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
  const desc = /^description:\s*(.+)$/m.exec(text)?.[1]?.trim().replace(/^["']|["']$/g, "") ?? "";
  return { id, description: desc };
}

export function resolveEffectiveMode(mode) {
  if (mode === "auto") {
    return isWindows ? "junction" : "symlink";
  }
  if (mode === "symlink" || mode === "junction" || mode === "copy") {
    return mode;
  }
  throw new Error(`Invalid --mode "${mode}". Expected auto, symlink, junction, or copy.`);
}

function linkOrCopy(src, dest, mode) {
  if (mode === "copy") {
    cpSync(src, dest, { recursive: true });
    return "copy";
  }
  const linkType = mode === "junction" || isWindows ? "junction" : "dir";
  try {
    symlinkSync(src, dest, linkType);
    return linkType === "junction" ? "junction" : "symlink";
  } catch (err) {
    if (isWindows && (err?.code === "EPERM" || err?.code === "EACCES")) {
      cpSync(src, dest, { recursive: true });
      return "copy (fallback)";
    }
    throw err;
  }
}

export function syncRules(target, scope, projectDir, dryRun) {
  const tplPath = join(repoRoot, "templates", "GLOBAL_RULES.md");
  if (!existsSync(tplPath)) return;
  const block = readFileSync(tplPath, "utf8").trim();
  const startMarker = "<!-- basui-agent-skills:workflow:start -->";
  const endMarker = "<!-- basui-agent-skills:workflow:end -->";
  const markerRe = new RegExp(`${startMarker}[\\s\\S]*?${endMarker}`);

  console.log("\n[rules]");
  for (const entry of resolveRuleFiles(target, scope, projectDir)) {
    assertDestination({ scope, projectDir }, entry.file);
    if (dryRun) {
      console.log(`  would update rules: ${entry.file}`);
      continue;
    }
    mkdirSync(dirname(entry.file), { recursive: true });
    const existing = existsSync(entry.file) ? readFileSync(entry.file, "utf8") : "";
    let next;
    if (markerRe.test(existing)) {
      next = existing.replace(markerRe, () => block);
    } else if (existing.trim().length > 0) {
      next = `${existing.trimEnd()}\n\n${block}\n`;
    } else {
      next = `${block}\n`;
    }
    writeFileSync(entry.file, next, "utf8");
    console.log(`  updated (${entry.name}): ${entry.file}`);
  }
}

export function resolveLockPath(scope, projectDir) {
  if (scope === "project") {
    return join(projectDir, ".agents", ".devloop-lock.json");
  }
  const base = process.env.GEMINI_CONFIG_DIR ? resolve(process.env.GEMINI_CONFIG_DIR) : join(homedir(), ".gemini", "config");
  return join(base, ".devloop-lock.json");
}

export function readPackageVersion() {
  return JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).version;
}

function inventory(opts, selected, mode) {
  const items = [];
  for (const { name, dir } of resolveTargetDirs(opts.target, opts.scope, opts.projectDir)) {
    for (const id of selected) {
      items.push({ src: join(skillsSourceDir, id), dest: join(dir, id), owners: name.split("+"), mode });
    }
  }
  for (const adapter of selectAdapters(opts.target)) {
    for (const file of adapter.extraFiles({ ...opts, repoRoot })) {
      items.push({ ...file, owners: [adapter.id], mode: "copy" });
    }
  }
  return items;
}

function readLock(opts) {
  return readOwnership({ ...opts, repoRoot }, resolveLockPath(opts.scope, opts.projectDir), (old) => {
    const selected = listAvailableSkills().filter((id) => old.skills.includes(id));
    return inventory({
      ...opts, target: old.target, withHooks: old.withHooks, withAgents: old.withAgents,
    }, selected, old.mode);
  });
}

function writeLockFile(opts, selectedSkills, effectiveMode, managed) {
  const lockPath = resolveLockPath(opts.scope, opts.projectDir);
  const payload = {
    package: "devloop-skills",
    version: readPackageVersion(),
    platform: process.platform,
    arch: process.arch,
    scope: opts.scope,
    target: opts.target,
    mode: effectiveMode,
    skills: selectedSkills,
    managed,
    withRules: Boolean(opts.withRules),
    withHooks: Boolean(opts.withHooks),
    withAgents: Boolean(opts.withAgents),
    updatedAt: new Date().toISOString(),
  };
  writeLock(lockPath, payload);
}

export function syncSkills(opts) {
  const effectiveMode = resolveEffectiveMode(opts.mode);
  const available = listAvailableSkills();
  const selected = opts.skills ? available.filter((id) => opts.skills.has(id)) : available;

  if (opts.skills) {
    for (const req of opts.skills) {
      if (!available.includes(req)) {
        throw new Error(`Unknown skill "${req}". Available: ${available.join(", ")}`);
      }
    }
  }

  const items = inventory(opts, selected, effectiveMode);
  const { managed } = readLock(opts);
  if (opts.withRules) {
    for (const { file } of resolveRuleFiles(opts.target, opts.scope, opts.projectDir)) assertDestination(opts, file);
  }
  console.log(`Platform: ${process.platform} (${process.arch}) | Scope: ${opts.scope} | Mode: ${effectiveMode}`);
  reconcile(opts, items, managed, linkOrCopy);
  if (!opts.dryRun) writeLockFile(opts, selected, effectiveMode, managed);
  if (opts.withRules) syncRules(opts.target, opts.scope, opts.projectDir, opts.dryRun);
  if (opts.scope === "project" && opts.withRules) {
    if (opts.dryRun) {
      console.log("  would analyze project and update .agents/rules and .agents/knowledge");
    } else {
      const report = analyzeProject(opts.projectDir);
      console.log(`  project context: ${report.files} source files, ${report.written.length} updates`);
      for (const warning of report.warnings ?? []) console.warn(`  context: ${warning}`);
    }
  }
}

export function uninstallSkills({ target = "all", scope = "project", projectDir = process.cwd(), dryRun = false }) {
  const opts = { target, scope, projectDir, dryRun, withAgents: true, withHooks: true };
  const items = inventory(opts, listAvailableSkills(), "copy");
  const lock = readLock(opts);
  const path = resolveLockPath(scope, projectDir);
  reconcile(opts, items, lock.managed);
  if (dryRun || !existsSync(path)) return;
  if (Object.keys(lock.managed).length) writeLock(path, lock);
  else rmSync(path);
}

const isDirectRun = (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return import.meta.url === pathToFileURL(process.argv[1]).href;
  }
})();

if (isDirectRun) {
  syncSkills(parseArgs(process.argv.slice(2)));
}
