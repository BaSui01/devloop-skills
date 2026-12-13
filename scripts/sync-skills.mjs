#!/usr/bin/env node
import {
  cpSync,
  existsSync,
  lstatSync,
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

Cross-platform native sync via platform adapters (Snow App, Antigravity, Codex).

Options:
  --target <snow|antigravity|codex|all>   Target agent platform (default: all)
  --scope <project|global>                Install into a project or globally (default: project)
  --mode <auto|symlink|junction|copy>     Sync mode (default: auto)
  --project <path>                        Project root when --scope project (default: cwd)
  --skills <a,b,c>                        Comma-separated skill names (default: all)
  --with-rules                            Idempotently inject closed-loop workflow rules
  --with-hooks                            Install Snow App workflow hook script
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

function removeExisting(dest) {
  try {
    const st = lstatSync(dest);
    if (st.isSymbolicLink() || st.isFile() || st.isDirectory()) {
      rmSync(dest, { recursive: true, force: true });
    }
  } catch {
    // does not exist
  }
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
    if (dryRun) {
      console.log(`  would update rules: ${entry.file}`);
      continue;
    }
    mkdirSync(dirname(entry.file), { recursive: true });
    const existing = existsSync(entry.file) ? readFileSync(entry.file, "utf8") : "";
    let next;
    if (markerRe.test(existing)) {
      next = existing.replace(markerRe, block);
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

function readPackageVersion() {
  try {
    return JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")).version || "0.3.0";
  } catch {
    return "0.3.0";
  }
}

function writeLockFile(opts, selectedSkills, effectiveMode) {
  const lockPath = resolveLockPath(opts.scope, opts.projectDir);
  mkdirSync(dirname(lockPath), { recursive: true });
  const payload = {
    package: "devloop-skills",
    version: readPackageVersion(),
    platform: process.platform,
    arch: process.arch,
    scope: opts.scope,
    target: opts.target,
    mode: effectiveMode,
    skills: selectedSkills,
    withRules: Boolean(opts.withRules),
    withHooks: Boolean(opts.withHooks),
    withAgents: Boolean(opts.withAgents),
    updatedAt: new Date().toISOString(),
  };
  writeFileSync(lockPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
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

  const targets = resolveTargetDirs(opts.target, opts.scope, opts.projectDir);
  console.log(`Platform: ${process.platform} (${process.arch}) | Scope: ${opts.scope} | Mode: ${effectiveMode}`);

  for (const t of targets) {
    if (!opts.dryRun) {
      mkdirSync(t.dir, { recursive: true });
    }
    console.log(`\n[${t.name}] -> ${t.dir}`);
    for (const id of selected) {
      const src = join(skillsSourceDir, id);
      const dest = join(t.dir, id);
      if (opts.dryRun) {
        console.log(`  would ${effectiveMode}: ${id}`);
        continue;
      }
      removeExisting(dest);
      const applied = linkOrCopy(src, dest, effectiveMode);
      console.log(`  synced (${applied}): ${id}`);
    }
  }

  if (opts.withRules) {
    syncRules(opts.target, opts.scope, opts.projectDir, opts.dryRun);
  }

  for (const adapter of selectAdapters(opts.target)) {
    adapter.syncExtras({
      scope: opts.scope,
      projectDir: opts.projectDir,
      withRules: opts.withRules,
      withHooks: opts.withHooks,
      withAgents: opts.withAgents,
      dryRun: opts.dryRun,
      repoRoot,
    });
  }

  if (!opts.dryRun) {
    writeLockFile(opts, selected, effectiveMode);
  }
}

export function uninstallSkills({ target = "all", scope = "project", projectDir = process.cwd(), dryRun = false }) {
  const available = new Set(listAvailableSkills());
  for (const t of resolveTargetDirs(target, scope, projectDir)) {
    console.log(`\n[uninstall:${t.name}] ${t.dir}`);
    for (const id of available) {
      const dest = join(t.dir, id);
      if (!existsSync(dest)) continue;
      if (dryRun) {
        console.log(`  would remove: ${id}`);
      } else {
        removeExisting(dest);
        console.log(`  removed: ${id}`);
      }
    }
  }
  const lockPath = resolveLockPath(scope, projectDir);
  if (existsSync(lockPath) && !dryRun) {
    removeExisting(lockPath);
  }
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
