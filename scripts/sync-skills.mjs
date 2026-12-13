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

const __dirname = dirname(fileURLToPath(import.meta.url));
export const repoRoot = resolve(__dirname, "..");
export const skillsSourceDir = join(repoRoot, "skills");
const isWindows = process.platform === "win32";

export function parseArgs(argv) {
  const opts = {
    target: "all",
    scope: "global",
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

Cross-platform native sync for Windows, macOS, and Linux.

Options:
  --target <snow|antigravity|codex|all>   Target agent platform (default: all)
  --scope <global|project>                Install globally or into a project (default: global)
  --mode <auto|symlink|junction|copy>     Sync mode (default: auto; junction on Windows, symlink on macOS/Linux)
  --project <path>                        Project root when --scope project (default: cwd)
  --skills <a,b,c>                        Comma-separated skill names (default: all)
  --with-rules                            Idempotently inject closed-loop workflow rules into agent rule files
  --with-hooks                            Install Snow App workflow hook script (snow-workflow-hook.mjs)
  --with-agents                           Install Codex native custom subagents (.toml) into ~/.codex/agents or .codex/agents
  --dry-run                               Print planned actions without writing
  -h, --help                              Show help
`);
}

export function resolveGlobalHomes() {
  const home = homedir();
  const snowHome = process.env.SNOW_HOME ? resolve(process.env.SNOW_HOME) : join(home, ".snow");
  const geminiConfigHome = process.env.GEMINI_CONFIG_DIR
    ? resolve(process.env.GEMINI_CONFIG_DIR)
    : join(home, ".gemini", "config");
  const codexHome = process.env.CODEX_HOME ? resolve(process.env.CODEX_HOME) : join(home, ".codex");
  const geminiHome = process.env.GEMINI_HOME ? resolve(process.env.GEMINI_HOME) : join(home, ".gemini");
  return { snowHome, geminiConfigHome, codexHome, geminiHome };
}

export function resolveTargetDirs(target, scope, projectDir) {
  const dirs = [];
  const want = (name) => target === "all" || target === name;

  if (scope === "global") {
    const { snowHome, geminiConfigHome, codexHome } = resolveGlobalHomes();
    if (want("snow")) dirs.push({ name: "snow", dir: join(snowHome, "skills") });
    if (want("antigravity")) dirs.push({ name: "antigravity", dir: join(geminiConfigHome, "skills") });
    if (want("codex")) dirs.push({ name: "codex", dir: join(codexHome, "skills") });
  } else if (scope === "project") {
    if (want("snow")) dirs.push({ name: "snow", dir: join(projectDir, ".snow", "skills") });
    if (want("antigravity") || want("codex")) {
      dirs.push({ name: "antigravity+codex", dir: join(projectDir, ".agents", "skills") });
    }
  } else {
    throw new Error(`Invalid --scope "${scope}". Expected global or project.`);
  }

  if (dirs.length === 0) {
    throw new Error(`Invalid --target "${target}". Expected snow, antigravity, codex, or all.`);
  }
  return dirs;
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

export function resolveRuleFiles(target, scope, projectDir) {
  const files = [];
  const want = (name) => target === "all" || target === name;
  if (scope === "global") {
    const { snowHome, codexHome, geminiHome } = resolveGlobalHomes();
    if (want("snow")) files.push({ name: "snow", file: join(snowHome, "ROLE.md") });
    if (want("antigravity")) files.push({ name: "antigravity", file: join(geminiHome, "GEMINI.md") });
    if (want("codex")) files.push({ name: "codex", file: join(codexHome, "AGENTS.md") });
  } else {
    if (want("snow")) files.push({ name: "snow", file: join(projectDir, ".snow", "ROLE.md") });
    if (want("antigravity") || want("codex")) {
      files.push({ name: "antigravity+codex", file: join(projectDir, "AGENTS.md") });
    }
    if (want("antigravity")) {
      files.push({
        name: "antigravity-rule",
        file: join(projectDir, ".agents", "rules", "devloop-workflow.md"),
      });
    }
  }
  return files;
}

export function syncHooks(target, scope, projectDir, dryRun) {
  if (target !== "all" && target !== "snow") return;
  const srcHook = join(repoRoot, "scripts", "snow-workflow-hook.mjs");
  if (!existsSync(srcHook)) return;
  const { snowHome } = resolveGlobalHomes();
  const destDir = scope === "global" ? join(snowHome, "hooks") : join(projectDir, ".snow", "hooks");
  const destFile = join(destDir, "snow-workflow-hook.mjs");
  console.log("\n[hooks]");
  if (dryRun) {
    console.log(`  would install Snow hook: ${destFile}`);
    return;
  }
  mkdirSync(destDir, { recursive: true });
  cpSync(srcHook, destFile);
  console.log(`  installed (snow): ${destFile}`);
}

export function syncCodexAgents(target, scope, projectDir, dryRun) {
  if (target !== "all" && target !== "codex") return;
  const srcDir = join(repoRoot, "templates", "codex-agents");
  if (!existsSync(srcDir)) return;
  const { codexHome } = resolveGlobalHomes();
  const destDir = scope === "global" ? join(codexHome, "agents") : join(projectDir, ".codex", "agents");
  const files = readdirSync(srcDir).filter((f) => f.endsWith(".toml")).sort();
  console.log(`\n[codex-agents] -> ${destDir}`);
  if (!dryRun) {
    mkdirSync(destDir, { recursive: true });
  }
  for (const file of files) {
    const dest = join(destDir, file);
    if (dryRun) {
      console.log(`  would install: ${file}`);
      continue;
    }
    cpSync(join(srcDir, file), dest);
    console.log(`  installed (codex): ${file}`);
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

  if (scope === "project") {
    const guideTpl = join(repoRoot, "templates", "PROJECT_GUIDE.md");
    const guideDest = join(projectDir, ".agents", "rules", "project-guide.md");
    if (existsSync(guideTpl) && !existsSync(guideDest)) {
      if (dryRun) {
        console.log(`  would scaffold project guide: ${guideDest}`);
      } else {
        mkdirSync(dirname(guideDest), { recursive: true });
        cpSync(guideTpl, guideDest);
        console.log(`  scaffolded (project-guide): ${guideDest}`);
      }
    }
  }
}

export function syncSkills(opts) {
  const effectiveMode = resolveEffectiveMode(opts.mode);
  const available = listAvailableSkills();
  const selected = opts.skills
    ? available.filter((id) => opts.skills.has(id))
    : available;

  if (opts.skills) {
    for (const req of opts.skills) {
      if (!available.includes(req)) {
        throw new Error(`Unknown skill "${req}". Available: ${available.join(", ")}`);
      }
    }
  }

  const targets = resolveTargetDirs(opts.target, opts.scope, opts.projectDir);
  console.log(`Platform: ${process.platform} (${process.arch}) | Mode: ${effectiveMode}`);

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
  if (opts.withHooks) {
    syncHooks(opts.target, opts.scope, opts.projectDir, opts.dryRun);
  }
  if (opts.withAgents) {
    syncCodexAgents(opts.target, opts.scope, opts.projectDir, opts.dryRun);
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
