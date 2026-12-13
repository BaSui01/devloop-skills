import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { projectPath, readData, revision, saveData } from "./project-files.mjs";
import { evidenceFile } from "./tasks-state.mjs";
import { contradicts, normalize, relevantMemory, scopePath, sensitive } from "../dist/knowledge/rank.js";
import { syncMemoryLedgerToSqlite } from "../dist/storage/sync-bridge.js";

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
      const summary = doc.split(/^## Decision[ \t]*$/m)[1]?.split(/^## /m)[0]?.trim().slice(0, 500);
      const title = doc.split("\n")[0].replace(/^# (Agent Note: )?/, "");
      entries.push({ id: path, kind: "decision", text: [title, summary].filter(Boolean).join(" — "), stale: false });
    }
  }
  return entries;
}

export function recall(root, query = "", { history = false } = {}) {
  const entries = records(root).entries;
  const retired = new Set(entries.map((e) => e.replaces).filter(Boolean));
  const facts = entries.filter((e) => history || (!e.archivedAt && !retired.has(e.id))).map((e) => {
    const changed = e.sources.filter((item) => {
      try { return evidenceFile(root, item.path).hash !== item.hash; } catch { return true; }
    }).map((item) => item.path);
    return { ...e, stale: !!changed.length, changed, superseded: retired.has(e.id) };
  }).reverse();
  return [...facts, ...implemented(root)].filter((e) =>
    [e.text, e.kind, e.id, ...(e.sources ?? []).map((s) => s.path)].join(" ").toLowerCase().includes(query.toLowerCase()));
}

export function memoryBrief(root, goal, scope) {
  return relevantMemory(recall(root), goal, scope);
}

// All writes, including approved learning candidates, go through this check.
export function addMemory(root, text, values = {}) {
  const ledger = records(root);
  const kind = values.kind ?? "decision";
  if (!text?.trim() || !normalize(text) || text.length > 2000 || sensitive(text) || !["decision", "pitfall", "rule"].includes(kind)) {
    throw new Error("Supply a short decision, pitfall or rule without credentials");
  }
  const module = scopePath(values.module ?? ".");
  const active = recall(root).filter((e) => e.sources && (e.module ?? ".") === module);
  if (values.replaces && !active.some((e) => e.id === values.replaces)) throw new Error("Unknown or superseded memory ID in this module");
  const sources = (values.source ?? []).map((s) => {
    const file = scopePath(s);
    if (file === location) throw new Error("A memory cannot cite its own ledger");
    return evidenceFile(root, file);
  });
  for (const existing of active) {
    if (existing.id === values.replaces) continue;
    if (normalize(existing.text) === normalize(text)) {
      if (!existing.stale && !values.replaces && JSON.stringify(existing.sources) === JSON.stringify(sources)) return existing;
      throw new Error("Review existing evidence and supply --replaces " + existing.id + " to update it");
    }
    if (contradicts(existing.text, text)) throw new Error("Conflicting decision. Review before using --replaces " + existing.id);
  }
  const entry = { id: randomUUID(), kind, text: text.trim(), sources, replaces: values.replaces,
    module: module === "." ? undefined : module, ...revision(root), at: new Date().toISOString() };
  ledger.entries.push(entry);
  saveData(root, location, ledger);
  syncMemoryLedgerToSqlite(root, ledger.entries);
  return entry;
}

export function runMemory(args) {
  const { values, positionals: [action = "list", text, extra] } = parseArgs({ args, allowPositionals: true, options: {
    project: { type: "string" }, module: { type: "string" }, kind: { type: "string" }, source: { type: "string", multiple: true },
    replaces: { type: "string" }, history: { type: "boolean" }, json: { type: "boolean" }, help: { type: "boolean" },
  } });
  if (values.help) return console.log('memory add "decision" [--kind decision|pitfall|rule] [--source path ...] [--module DIR] [--replaces ID]\nmemory archive|restore ID\nmemory list|search [query] [--history] [--json] [--project DIR]');
  const root = realpathSync(values.project ?? ".");
  if (extra || !["add", "list", "search", "archive", "restore"].includes(action)) throw new Error("Use memory --help");
  let entries;
  if (action === "add") {
    entries = [addMemory(root, text, values)];
  } else if (["archive","restore"].includes(action)) {
    const ledger = records(root);
    const item = ledger.entries.find(e=>e.id===text);
    if (!item || ledger.entries.some(e=>e.replaces===text)) throw new Error("Expected a non-superseded memory ID");
    if (action === "archive") item.archivedAt=new Date().toISOString();
    else {
      if (!item.archivedAt || recall(root,"",{history:true}).find(e=>e.id===text)?.stale)
        throw new Error("Restore requires an archived memory with current sources");
      if (recall(root).some(e=>e.module===item.module && (normalize(e.text)===normalize(item.text)||contradicts(e.text,item.text))))
        throw new Error("Conflicting current memory");
      delete item.archivedAt;
    }
    saveData(root,location,ledger);
    syncMemoryLedgerToSqlite(root, ledger.entries);
    entries=[item];
  } else entries = recall(root, text ?? "", values);
  if (values.json) return console.log(JSON.stringify(entries, null, 2));
  for (const entry of entries) console.log(entry.id, entry.kind, entry.superseded ? "[superseded]" : entry.stale ? "[recheck]" : "", entry.text);
  if (!entries.length) console.log("No matching project memory.");
}
