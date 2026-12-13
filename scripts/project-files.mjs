import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";
import { checkRelative } from "./tasks-state.mjs";

// Resolve a known project data file without following any intermediate links.
export function projectPath(root, relative) {
  let file = root;
  for (const part of checkRelative(relative).split("/")) {
    file = join(file, part);
    const entry = lstatSync(file, { throwIfNoEntry: false });
    if (entry?.isSymbolicLink()) throw new Error("Refusing symlink in project data: " + relative);
  }
  return file;
}

export function readData(root, relative, fallback) {
  const path = projectPath(root, relative);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return fallback;
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new Error("Invalid project data: " + relative);
  return JSON.parse(readFileSync(path, "utf8"));
}

export function saveData(root, relative, data) {
  const file = projectPath(root, relative);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function git(root, ...args) {
  const r = spawnSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
    cwd: root, encoding: "utf8", timeout: 12000, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
  });
  return r.status === 0 ? r.stdout.trimEnd() : null;
}

export function revision(root) {
  return { branch: git(root, "symbolic-ref", "--short", "-q", "HEAD"), head: git(root, "rev-parse", "--verify", "HEAD") };
}
