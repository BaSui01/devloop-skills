import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { selectAdapters } from "./adapters/index.mjs";
import { resolveCodexHome } from "./adapters/codex.mjs";
import { resolveSnowHome } from "./adapters/snow.mjs";
import { resolveGeminiHomes } from "./adapters/antigravity.mjs";
import { assertDestination } from "./managed-files.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = (path) => readFileSync(path, "utf8");
const roles = JSON.parse(read(join(root, "templates/snow-agents/subagents.json"))).agents;
const names = Object.keys(roles);
const sha = (value) => createHash("sha256").update(value).digest("hex");
const events = {
  onUserMessage: "classify",
  beforeToolCall: "guard",
  onSubAgentComplete: "evidence",
  afterToolCall: "verify",
};

function base(id, opts) {
  if (opts.scope === "project") return join(opts.projectDir, { antigravity: ".agents", "snow-cli": ".snow", codex: ".codex" }[id]);
  if (id === "codex") return resolveCodexHome();
  return id === "snow-cli" ? resolveSnowHome() : resolveGeminiHomes().geminiConfigHome;
}

function readSafe(file, opts) {
  assertDestination(opts, file);
  return existsSync(file) ? read(file) : null;
}

function writeSafe(file, contents, opts) {
  assertDestination(opts, file);
  if (contents === null) return rmSync(file);
  mkdirSync(dirname(file), { recursive: true });
  const temp = file + "." + randomUUID();
  try {
    writeFileSync(temp, contents, { flag: "wx", mode: 0o600 });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

function markdown(id, name) {
  const role = roles[name];
  const yaml = ["---", "name: " + name, "description: " + JSON.stringify(role.description)];
  if (id === "snow-cli") {
    yaml.push("id: " + name, "tools:", ...role.toolsJson.map((tool) => "  - " + tool));
  }
  const body = [...yaml, "---", "", "# System Prompt", "", role.systemPrompt, ""].join("\n");
  return body + "<!-- devloop-agent " + sha(body) + " -->\n";
}

function ownsMarkdown(text) {
  const marker = /<!-- devloop-agent ([a-f0-9]{64}) -->\n$/.exec(text);
  return marker && sha(text.slice(0, marker.index)) === marker[1];
}

function configureRoles(id, opts, report, plan) {
  for (const name of names) {
    const codex = id === "codex";
    const file = join(base(id, opts), "agents", name + (codex ? ".toml" : ".md"));
    const current = readSafe(file, opts);
    if (codex) {
      // Codex's native TOMLs belong to the installer and its ownership lock.
      if (!opts.remove) {
        if (current === read(join(root, "templates/codex-agents", name + ".toml"))) report.roles.push(name);
        else report.issues.push(name + ": Codex role missing or customized. Check install --with-agents.");
      }
      continue;
    }
    const next = opts.remove ? null : markdown(id, name);
    if (current !== next) {
      if (current !== null && !ownsMarkdown(current)) {
        report.issues.push(name + ": preserved existing custom role");
        continue;
      }
      plan(file, next, report);
    }
    if (next !== null && (!opts.status || current === next)) report.roles.push(name);
  }
}

// Commands in a shared project stay relocatable. Only the global command
// references a host directory and it is quoted for the operating system.
function hookCommand(opts, mode) {
  const global = opts.scope === "global";
  let file = ".snow/hooks/snow-workflow-hook.mjs";
  if (global) {
    const source = join(base("snow-cli", opts), "hooks", "snow-workflow-hook.mjs");
    if (/[\r\n]/.test(source) || (process.platform === "win32" && /["%!]/.test(source))) {
      throw new Error("Unsupported characters in Snow hook directory");
    }
    file = process.platform === "win32" ? '"' + source + '"' : "'" + source.replaceAll("'", "'\\''") + "'";
  }
  return "node " + file + " " + mode + (mode === "classify" ? " --inject" : "") + (global ? " --global" : "");
}

function hookDocument(text, event) {
  if (text === null) return { [event]: [] };
  const value = JSON.parse(text);
  if (!Array.isArray(value?.[event])) throw new Error("Unrecognized Snow hook format");
  return value;
}

function configureSnow(opts, report, plan) {
  const hooks = join(base("snow-cli", opts), "hooks");
  if (!opts.remove) {
    for (const [file, src] of [
      ["snow-workflow-hook.mjs", "scripts/snow-workflow-hook.mjs"],
      ["verify-notes.mjs", "skills/decision-notes/scripts/verify-notes.mjs"],
    ]) {
      if (readSafe(join(hooks, file), opts) !== read(join(root, src))) {
        report.issues.push(file + " missing or customized. Check install --with-hooks.");
        return;
      }
    }
  }
  for (const [event, mode] of Object.entries(events)) {
    const path = join(hooks, event + ".json");
    const text = readSafe(path, opts);
    const needed = !opts.remove && (mode !== "verify" ||
      (opts.scope === "project" && existsSync(join(opts.projectDir, ".agents/notes"))));
    let doc;
    try {
      doc = hookDocument(text, event);
    } catch {
      report.issues.push(event + ": preserved unsupported hook configuration");
      continue;
    }
    const rules = doc[event];
    const rule = {
      description: "DevLoop " + mode,
      hooks: [{ type: "command", command: hookCommand(opts, mode), enabled: true, timeout: 5000 }],
    };
    const index = rules.findIndex((r) => r?.description === rule.description);
    if (index >= 0) {
      if (JSON.stringify(rules[index]) !== JSON.stringify(rule)) {
        report.issues.push(event + ": preserved modified hook");
        continue;
      }
      if (needed) {
        report.hooks.push(event);
        continue;
      }
      rules.splice(index, 1);
    } else if (needed) {
      if (rules.some((r) => Array.isArray(r?.hooks) && r.hooks.some((h) => h?.command?.includes?.("snow-workflow-hook.mjs")))) {
        report.issues.push(event + ": existing DevLoop hook preserved");
        continue;
      }
      rules.push(rule);
      if (!opts.status) report.hooks.push(event);
    } else continue;
    plan(path, rules.length === 0 && Object.keys(doc).length === 1 ? null : JSON.stringify(doc, null, 2) + "\n", report);
  }
}

// Never include host output in the receipt: diagnostics can contain local
// instructions, a prompt, paths or account information.
function probe(id, opts) {
  const run = (name, args) => spawnSync(name, args, {
    cwd: opts.projectDir, encoding: "utf8", timeout: 15000,
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 4 * 1024 * 1024,
  });
  if (id === "codex") {
    const result = run("codex", ["debug", "prompt-input", "DevLoop local discovery check"]);
    if (result.status === 0 && result.stdout.includes("autonomous-development")) {
      return "skill-visible";
    }
    return result.error?.code === "ENOENT" ? "unavailable" : "unverified";
  }
  if (id === "snow-cli") {
    const result = run("snow", ["--version"]);
    return result.status === 0 ? "cli-present" : result.error?.code === "ENOENT" ? "unavailable" : "unverified";
  }
  const result = run("agy", ["--output-format", "json", "agents"]);
  if (result.error?.code === "ENOENT") return "unavailable";
  try {
    const entries = JSON.parse(result.stdout).command.data.agents;
    if (names.every((name) => entries.some((item) => (item?.name ?? item) === name))) return "roles-visible";
  } catch {
    // Older clients lack JSON output. No registration claim without evidence.
  }
  // Some agy versions only include project-local roles when resolving a
  // launch target. A fresh, nonexistent ID triggers the preflight list.
  const sentinel = "devloop-check-" + randomUUID();
  const check = run("agy", ["--agent", sentinel, "--print", "Discovery check. No tools or edits."]);
  if (check.status === 1 && check.stderr.includes('unknown agent "' + sentinel + '"')) {
    const listed = /\(available: ([^)]+)\)/.exec(check.stderr)?.[1].split(/,\s*/);
    if (names.every((name) => listed?.includes(name))) return "roles-visible";
  }
  return "unverified";
}

export function activateHosts(options = {}) {
  const opts = { target: "all", scope: "project", withAgents: true, withHooks: true, ...options };
  opts.projectDir = resolve(opts.projectDir || process.cwd());
  if (!["global", "project"].includes(opts.scope)) throw new Error("Expected --scope project or global");
  const changes = new Map();
  function plan(path, body, report) {
    report.changes.push(path);
    if (opts.status) report.issues.push("Outdated or missing " + path);
    changes.set(path, body);
  }
  const hosts = selectAdapters(opts.target).map(({ id }) => {
    const report = { id, roles: [], hooks: [], changes: [], issues: [], runtime: "unverified" };
    if (id === "snow-app") {
      const file = join(base("snow-cli", opts), "devloop-app", "setup.json");
      if (!opts.remove && opts.withAgents && !readSafe(file, opts)) report.issues.push("Missing App setup. Run install --target snow-app.");
      report.runtime = "app-import-required";
      return report;
    }
    if (opts.withAgents) configureRoles(id, opts, report, plan);
    if (opts.withHooks && id === "snow-cli") configureSnow(opts, report, plan);
    return report;
  });
  if (!opts.status && !opts.dryRun) {
    for (const [file, contents] of changes) {
      writeSafe(file, contents, opts);
      if (readSafe(file, opts) !== contents) throw new Error("Failed to verify activation " + file);
    }
  }
  for (const host of hosts) {
    if (host.id === "snow-app") { host.configured = false; continue; }
    host.configured = !opts.dryRun && !opts.remove && !host.issues.length;
    if (opts.probe && !opts.dryRun && !opts.remove) host.runtime = probe(host.id, opts);
  }
  return { ok: hosts.every((host) => host.issues.length === 0), scope: opts.scope, hosts };
}

export const activateHelp = 'devloop-skills activate [--target all|snow-cli|snow-app|codex|antigravity] [--project DIR] [--scope project|global] [--status] [--dry-run] [--probe] [--json]';

export function runActivate(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (["--help", "-h", "help"].includes(arg)) return console.log(activateHelp);
    if (["--target", "--scope", "--project"].includes(arg)) {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error("Missing value for " + arg);
      opts[arg === "--project" ? "projectDir" : arg.slice(2)] = value;
    } else if (["--status", "--json", "--probe"].includes(arg)) opts[arg.slice(2)] = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else throw new Error("Unknown activation option " + arg);
  }
  const result = activateHosts(opts);
  if (opts.json) console.log(JSON.stringify(result, null, 2));
  else {
    for (const host of result.hosts) {
      const state = opts.dryRun ? "preview" : host.configured ? "configured" : "needs attention";
      console.log(host.id + " " + state + ": " + host.roles.length + " roles, " + host.hooks.length +
        " hooks, " + host.changes.length + " changes. Runtime: " + host.runtime);
      for (const issue of host.issues) console.warn("  " + issue);
      if (opts.dryRun) for (const path of host.changes) console.log("  would update " + path);
    }
  }
  if (!result.ok) process.exitCode = 1;
  return result;
}
