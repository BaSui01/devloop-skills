import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync,
  renameSync, rmSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { directoryRules, ignored } from "../dist/extraction/scanner.js";
import { syncTaskStateToSqlite } from "../dist/storage/sync-bridge.js";

const stat = (path) => lstatSync(path, { throwIfNoEntry: false });
const SKIP = /^(?:\.git|\.svn|\.hg|\.next|\.nuxt|\.venv|__pycache__|node_modules|vendor|dist|coverage|build|target|out|\.cache|\.codex|\.snow|\.agents)$/i;
const PRIVATE = /^\.env(?:\.|$)|\.(?:pem|key|p12|log|tsbuildinfo)$/i;

function hashFile(file) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(65536);
  const fd = openSync(file, "r");
  try {
    for (;;) {
      const length = readSync(fd, buffer, 0, buffer.length, null);
      if (!length) break;
      hash.update(buffer.subarray(0, length));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

// Bind checks to the actual checkout, including untracked source and assets.
// Receipts and local agent state must not invalidate their own checks.
export function fingerprint(project) {
  const hash = createHash("sha256");
  function visit(dir, prefix, inherited = []) {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1);
    const rules = directoryRules(project, prefix, entries, inherited);
    for (const entry of entries) {
      if (SKIP.test(entry.name) || PRIVATE.test(entry.name)) continue;
      const full = join(dir, entry.name);
      const path = prefix + entry.name;
      if (ignored(rules, path, entry)) continue;
      if (entry.isDirectory()) visit(full, path + "/", rules);
      if (entry.isFile()) hash.update(JSON.stringify([path, hashFile(full)]));
    }
  }
  visit(project, "");
  return hash.digest("hex");
}

export function checkRelative(path) {
  if (typeof path !== "string" || !path || /^(?:[\\/]|[A-Za-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)|[\x00-\x1f]/.test(path)) {
    throw new Error("Expected a project-relative path without traversal");
  }
  return path.replaceAll("\\", "/");
}

export function evidenceFile(project, path) {
  const relative = checkRelative(path);
  let current = project;
  for (const part of relative.split("/")) {
    current = join(current, part);
    if (stat(current)?.isSymbolicLink()) throw new Error("Symlinked evidence is not accepted");
  }
  const file = stat(current);
  if (!file?.isFile() || !file.size) throw new Error("Evidence must be a non-empty file in this project");
  return { path: relative, hash: hashFile(current) };
}

function stateDirectory(project, write) {
  let dir = project;
  for (const part of [".agents", "state"]) {
    dir = join(dir, part);
    const entry = stat(dir);
    if (entry && !entry.isDirectory()) throw new Error("Unsafe task state path: " + dir);
    if (!entry && write) mkdirSync(dir, { mode: 0o700 });
  }
  return dir;
}

// A host can be running between task transitions. Keep a separate writer lease
// for the whole dispatch, while still allowing task status and review.
export async function withRunLock(project, fn) {
  const dir = stateDirectory(project, true);
  const lock = join(dir, ".run.lock");
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw new Error("Another run holds " + lock + ". Confirm the writer stopped before removing a stale lock.");
  }
  try {
    return await fn();
  } finally {
    if (stateDirectory(project, false) === dir) rmSync(lock, { force: true });
  }
}

function atomic(file, content) {
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

function read(path) {
  const file = stat(path);
  if (!file) return undefined;
  if (!file.isFile() || file.size > 16 * 1024 * 1024) throw new Error("Unsafe task state file: " + path);
  const data = JSON.parse(readFileSync(path, "utf8"));
  if (!data || typeof data !== "object") throw new Error("Invalid task state: " + path);
  return data;
}

function save(project, dir, state) {
  stateDirectory(project, false);
  const text = JSON.stringify(state, null, 2) + "\n";
  if (Buffer.byteLength(text) > 16 * 1024 * 1024) throw new Error("Task state exceeds 16 MiB");
  const task = state.current;
  const receipt = {
    version: 1, taskId: task?.id ?? null, checks: task?.checks ?? [],
    artifacts: task?.artifacts ?? [], evidence: task?.evidence ?? [],
    acceptance: task?.acceptance ?? [], usage: task?.usage ?? null,
  };
  atomic(join(dir, "verification.json"), JSON.stringify(receipt, null, 2) + "\n");
  atomic(join(dir, "current-task.json"), text);
  syncTaskStateToSqlite(project, state);
}

// The task document is authoritative. verification.json is a report, never input
// to a process invocation. Serialize mutating parent commands per checkout.
export function withTaskState(project, write, fn) {
  const dir = stateDirectory(project, write);
  const lock = join(dir, ".task.lock");
  if (write) {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      throw new Error("Task update in progress. If interrupted, confirm no writer remains before removing " + lock);
    }
  }
  try {
    if (write) {
      const ignore = join(dir, ".gitignore");
      const entry = stat(ignore);
      if (!entry) writeFileSync(ignore, "*\n", { flag: "wx" });
      else {
        if (!entry.isFile() || entry.size > 65536) throw new Error("Unsafe task ignore file");
        const rules = readFileSync(ignore, "utf8").trimEnd();
        const local = ["current-task.json", "verification.json", ".task.lock", ".run.lock", "*.tmp"];
        if (rules.split(/\r?\n/).at(-1) !== "*" && !rules.endsWith(local.join("\n"))) {
          atomic(ignore, rules + "\n" + local.join("\n") + "\n");
        }
      }
    }
    const state = read(join(dir, "current-task.json")) ?? { version: 1, current: null, queue: [], history: [] };
    const report = join(dir, "verification.json");
    if (stat(report) && !stat(report).isFile()) throw new Error("Unsafe task verification path");
    const persist = () => save(project, dir, state);
    const result = fn(state, persist);
    if (write) persist();
    return result;
  } finally {
    if (write && stateDirectory(project, false) === dir) rmSync(lock, { force: true });
  }
}
