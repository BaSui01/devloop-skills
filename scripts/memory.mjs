import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { projectPath, readData, revision, saveData } from "./project-files.mjs";
import { checkRelative, evidenceFile } from "./tasks-state.mjs";

const location = ".agents/knowledge/memory.json";
const noteRoot = ".agents/notes/implemented";

function records(root) {
  const ledger = readData(root, location, { version: 1, entries: [] });
  if (ledger?.version !== 1 || !Array.isArray(ledger.entries)) throw new Error("Invalid memory ledger");
  for (const entry of ledger.entries) {
    if (!entry?.id || typeof entry.text !== "string" || !Array.isArray(entry.sources)) throw new Error("Invalid memory entry");
  }
  return ledger;
}

function implemented(root) {
  const entries = [];
  const dir = projectPath(root, noteRoot);
  if (!existsSync(dir)) return entries;
  for (const type of readdirSync(dir, { withFileTypes: true })) {
    if (!type.isDirectory()) continue;
    const subdir = noteRoot + "/" + type.name;
    for (const file of readdirSync(projectPath(root, subdir), { withFileTypes: true })) {
      if (!file.isFile() || !file.name.endsWith(".md")) continue;
      const path = subdir + "/" + file.name;
      const full = projectPath(root, path);
      if (lstatSync(full).size > 512 * 1024) continue;
      const doc = readFileSync(full, "utf8").replaceAll("\r\n", "\n");
      if (!/^Status: implemented\s*$/m.test(doc)) continue;
      const summary = /^## Decision\s+([\s\S]*?)(?:\n## |$)/m.exec(doc)?.[1]?.trim().slice(0, 500);
      const title = doc.split("\n")[0].replace(/^# (Agent Note: )?/, "");
      entries.push({ id: path, kind: "decision", text: [title, summary].filter(Boolean).join(" — "), stale: false });
    }
  }
  return entries;
}

export function recall(root, query = "", { history = false } = {}) {
  const entries = records(root).entries;
  const retired = new Set(entries.map((e) => e.replaces).filter(Boolean));
  const facts = entries.filter((e) => history || !retired.has(e.id)).map((e) => {
    const changed = e.sources.filter((item) => {
      try { return evidenceFile(root, item.path).hash !== item.hash; } catch { return true; }
    }).map((item) => item.path);
    return { ...e, stale: !!changed.length, changed, superseded: retired.has(e.id) };
  }).reverse();
  return [...facts, ...implemented(root)].filter((e) =>
    [e.text, e.kind, e.id, ...(e.sources ?? []).map((s) => s.path)].join(" ").toLowerCase().includes(query.toLowerCase()));
}

export function memoryBrief(root, goal, scope) {
  const terms = [goal, ...scope].join(" ").toLowerCase().match(/[a-z0-9_-]{3,}|[\u3400-\u9fff]{2,}/g) ?? [];
  return recall(root).map((e) => {
    const words = [e.text, e.id, ...(e.sources ?? []).map((s) => s.path)].join(" ").toLowerCase();
    const score = terms.filter((term) => words.includes(term)).length;
    return { score, id: e.id, text: e.stale ? "Recheck " + e.changed.join(", ") : e.text.slice(0, 550) };
  }).sort((a, b) => b.score - a.score).slice(0, 5);
}

export function runMemory(args) {
  const { values, positionals: [action = "list", text, extra] } = parseArgs({ args, allowPositionals: true, options: {
    project: { type: "string" }, kind: { type: "string" }, source: { type: "string", multiple: true },
    replaces: { type: "string" }, history: { type: "boolean" }, json: { type: "boolean" }, help: { type: "boolean" },
  } });
  if (values.help) return console.log('memory add "decision" [--kind decision|pitfall|rule] [--source path ...] [--replaces ID]\nmemory list|search [query] [--history] [--json] [--project DIR]');
  const root = realpathSync(values.project ?? ".");
  if (extra || !["add", "list", "search"].includes(action)) throw new Error("Use memory --help");
  let entries;
  if (action === "add") {
    const ledger = records(root);
    const kind = values.kind ?? "decision";
    if (!text?.trim() || text.length > 2000 || !["decision", "pitfall", "rule"].includes(kind)) throw new Error("Supply a short decision, pitfall or rule");
    if (values.replaces && !recall(root).some((e) => e.id === values.replaces && e.sources)) throw new Error("Unknown or superseded memory ID");
    const sources = (values.source ?? []).map((s) => {
      const file = checkRelative(s);
      if (file === location) throw new Error("A memory cannot cite its own ledger");
      return evidenceFile(root, file);
    });
    const entry = { id: randomUUID(), kind, text: text.trim(), sources, replaces: values.replaces, ...revision(root), at: new Date().toISOString() };
    ledger.entries.push(entry);
    saveData(root, location, ledger);
    entries = [entry];
  } else entries = recall(root, text ?? "", values);
  if (values.json) return console.log(JSON.stringify(entries, null, 2));
  for (const entry of entries) console.log(entry.id, entry.kind, entry.superseded ? "[superseded]" : entry.stale ? "[recheck]" : "", entry.text);
  if (!entries.length) console.log("No matching project memory.");
}
