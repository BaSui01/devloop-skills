import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { extract } from "./context/evidence.mjs";
import { render } from "./context/render.mjs";
import { digest, scan } from "./context/sources.mjs";

const INDEX = "state/context-index.json";
const GUIDE = "rules/project-guide.md";
const START = "<!-- devloop:context:start -->";
const END = "<!-- devloop:context:end -->";
const OLD_GUIDE = "cfbc1cf9a17366fdbfb00efcf28a23203eafe26fd8c0a83e9e6ae9cffcfb8ba1";
const SCHEMA = 1;

// Paths are hard-coded by the renderer. Never use a cached path to open a file.
function readOutput(root, name) {
  let path = root;
  for (const part of [".agents", ...name.split("/")]) {
    path = join(path, part);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return null;
    if (stat.isSymbolicLink()) throw new Error("Refusing symlink in project context: " + path);
    if (path === join(root, ".agents", name) && !stat.isFile()) throw new Error("Expected regular file: " + path);
  }
  return readFileSync(path, "utf8");
}

function writeOutput(root, name, contents) {
  const path = join(root, ".agents", name);
  mkdirSync(dirname(path), { recursive: true });
  const temp = path + "." + randomUUID() + ".tmp";
  const mode = lstatSync(path, { throwIfNoEntry: false })?.mode ?? (name === INDEX ? 0o600 : 0o644);
  try {
    writeFileSync(temp, contents, { flag: "wx", mode: mode & 0o777 });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function merge(name, existing, body) {
  const block = [START, body, END].join("\n");
  if (existing === null || (name === GUIDE && digest(existing.replace(/\r\n/g, "\n")) === OLD_GUIDE)) {
    return block + "\n";
  }
  const start = existing.indexOf(START);
  const end = existing.indexOf(END);
  if (start === -1 && end === -1) {
    return name === GUIDE ? existing : existing + "\n\n" + block + "\n";
  }
  if (start < 0 || end < start || existing.lastIndexOf(START) !== start || existing.lastIndexOf(END) !== end) {
    throw new Error("Malformed project context markers in .agents/" + name);
  }
  return existing.slice(0, start) + block + existing.slice(end + END.length);
}

function loadIndex(text) {
  if (text === null) return null;
  try {
    const value = JSON.parse(text);
    if (value?.schema !== SCHEMA || !value.files || typeof value.files !== "object" || Array.isArray(value.files)) return null;
    if (value.checksum !== digest(JSON.stringify(value.files))) return null;
    for (const entry of Object.values(value.files)) {
      if (!entry?.facts || !/^[a-f0-9]{64}$/.test(entry.hash)) return null;
      for (const group of Object.values(entry.facts)) {
        if (!Array.isArray(group) || !group.every((pair) => Array.isArray(pair) &&
          typeof pair[0] === "string" && Number.isInteger(pair[1]))) return null;
      }
    }
    return value;
  } catch {
    return null;
  }
}

function snapshot(projectDir, check) {
  const root = resolve(projectDir);
  const issues = [];
  let oldIndex;
  try {
    oldIndex = readOutput(root, INDEX);
  } catch (error) {
    if (!check) throw error;
    issues.push(error.message);
  }
  const previous = loadIndex(oldIndex);
  const { files, fingerprint, changed } = scan(root, previous, extract);
  const { docs, stack, commands, design } = render(files);
  const updates = new Map();
  if (!previous) issues.push(oldIndex === null ? "Missing context index" : "Invalid context index");
  else if (previous.fingerprint !== fingerprint || changed.length) {
    issues.push("Stale project context: " + changed.slice(0, 10).join(", "));
  }
  // Preflight the full set before writing anything. Leave handwritten content
  // untouched even when another document has a broken managed block.
  for (const [name, body] of Object.entries(docs)) {
    try {
      const current = readOutput(root, name);
      const next = merge(name, current, body);
      if (next !== current) {
        updates.set(name, next);
        issues.push((current === null ? "Missing " : "Outdated ") + ".agents/" + name);
      }
    } catch (error) {
      if (!check) throw error;
      issues.push(error.message);
    }
  }
  const index = { schema: SCHEMA, fingerprint, checksum: digest(JSON.stringify(files)), files };
  const nextIndex = JSON.stringify(index) + "\n";
  if (oldIndex !== nextIndex) updates.set(INDEX, nextIndex);
  const result = { fingerprint, files: Object.keys(files).length, changed, stack, commands, design };
  return { root, result, issues, updates };
}

// Design previews and full refreshes share the same snapshot. Updating only
// design-system.md would falsely certify stale API and domain knowledge.
export function analyzeProject(projectDir, { dryRun = false, designOnly = false } = {}) {
  const { root, result, updates } = snapshot(projectDir, false);
  if (!dryRun) {
    for (const [name, contents] of updates) writeOutput(root, name, contents);
  }
  const paths = [...updates.keys()].map((name) => ".agents/" + name);
  return { ...result, dryRun, designOnly, written: dryRun ? [] : paths, planned: paths };
}

export function inspectContext(projectDir) {
  const { result, issues } = snapshot(projectDir, true);
  return { ...result, issues, ok: issues.length === 0 };
}
