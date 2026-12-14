import { existsSync } from "node:fs";
import { guidance } from "../../scripts/insights.mjs";
import { realpathSync } from "node:fs";
import { parseArgs } from "node:util";
import { memoryBrief } from "../../scripts/memory.mjs";
import { KnowledgeLifecycleManager } from "../learning/knowledge-lifecycle.js";
import { isTestFile } from "../search/query-utils.js";
import { openStorage, resolveProjectDbPath } from "../storage/store.js";
import { contracts, domain, ensureSyncedCodeGraph, inventory, trace } from "./business.js";
import { learn } from "./learning.js";
import { rank, scopePath, terms, under } from "./rank.js";

export { contracts, domain, trace, learn };

export async function buildContext(root: string, goal: string, options: { maxTokens?: number; scope?: string[] } = {}) {
  const maxTokens = options.maxTokens ?? 4000;
  if (!Number.isInteger(maxTokens) || maxTokens < 256 || maxTokens > 100000) throw new Error("Use 256–100000 tokens");
  if (!goal.trim()) throw new Error("Supply a task goal");
  const scope = (options.scope?.length ? options.scope : ["."]).map(scopePath);
  const documents: { path: string; content: string }[] = [];
  const { model, files } = inventory(root, (path, source) => {
    if (!scope.some((s) => under(path, s)) || /(?:\.lock|lock\.json|lock\.yaml|\.sum)$/.test(path)) return;
    // The bounded excerpt participates only in ranking and never leaves this process.
    documents.push({ path, content: source.slice(0, 18000) });
  });
  const graphHandle = await ensureSyncedCodeGraph(root, model.fingerprint);
  const byPath = new Map<string, Map<string, number>>();
  const testPaths = new Set<string>();
  const fileEdges: { from: string; to: string }[] = [];
  try {
    for (const sym of graphHandle.queries.getAllNonFileSymbolNamesByFile()) {
      let fileMap = byPath.get(sym.filePath);
      if (!fileMap) {
        fileMap = new Map();
        byPath.set(sym.filePath, fileMap);
      }
      fileMap.set(sym.name, sym.startLine);
    }
    for (const f of graphHandle.queries.getAllFiles()) {
      if (isTestFile(f.path)) testPaths.add(f.path);
    }
    for (const link of graphHandle.queries.getEdgesBetweenFiles()) {
      fileEdges.push({ from: link.sourceFile, to: link.targetFile });
    }
  } finally {
    graphHandle.close();
  }
  const active = new Set(documents.map((d) => d.path));
  const ranked = rank(documents, goal, ({ path, content }) =>
    [path, ...byPath.get(path)?.keys() ?? [], content].join(" "));
  const needed = new Set(terms(goal));
  const weights = guidance(root, scope, goal);
  const scores = new Map<string, { total: number; reason: string }>();
  for (const { item: { path }, score } of ranked) {
    const hits = (words: string) => new Set(terms(words).filter((term) => needed.has(term))).size;
    const symbolMatch = hits([...byPath.get(path)?.keys() ?? []].join(" "));
    const pathMatch = hits(path);
    const penalty = files[path].facts.legacy ? 0.1 : files[path].facts.tests ? 0.65 : 1;
    scores.set(path, {
      total: (score + symbolMatch * 3 + pathMatch * 5) * penalty * (1 + Math.max(-3,Math.min(3,weights.get(path) ?? 0))/10),
      reason: pathMatch ? "path" : symbolMatch ? "symbol" : "text",
    });
  }
  const order = () => [...scores].sort((a, b) => b[1].total - a[1].total);
  const seeds = new Set(order().slice(0, 5).map(([name]) => name));
  // One hop per pair. Multiple references in a large generated file should
  // not outweigh a maintained implementation with a single real call.
  const counted = new Set<string>();
  for (const e of fileEdges) {
    const [from, path] = seeds.has(e.from) ? [e.from, e.to] : [e.to, e.from];
    if (!seeds.has(from) || path === from || !active.has(path) || counted.has(from + "\0" + path)) continue;
    counted.add(from + "\0" + path);
    const original = scores.get(path);
    const bump = Math.min(10, (scores.get(from)?.total ?? 0) * 0.25);
    scores.set(path, { total: (original?.total ?? 0) + bump, reason: original?.reason ?? "linked to " + from });
  }
  const result = {
    fingerprint: model.fingerprint, estimatedTokens: 0, truncated: false,
    files: [] as { path: string; reason: string; score: number; symbols: {name: string; line: number}[] }[],
    tests: [] as string[], peers: [] as string[], commands: [] as string[], memory: [] as unknown[],
    warnings: [] as string[],
  };
  // Tokenizers vary between hosts. A UTF-8 byte is a deliberately conservative upper bound.
  const measure = () => Buffer.byteLength(JSON.stringify(result), "utf8");
  function take<T>(list: T[], item: T) {
    list.push(item);
    if (measure() + 6 > maxTokens) {
      list.pop();
      result.truncated = true;
    }
  }
  if (measure() > maxTokens) throw new Error("Budget too small for a report. Increase --max-tokens to at least 256");
  const sorted = order();
  for (const [path, { total, reason }] of sorted.slice(0, 40)) {
    if (testPaths.has(path)) { take(result.tests, path); continue; }
    const symbols = [...byPath.get(path) ?? []].filter(([name]) => terms(name).some((term) => needed.has(term)))
      .slice(0, 4).map(([name, line]) => ({ name, line }));
    take(result.files, { path, reason, score: +total.toFixed(3), symbols });
    if (result.files.length === 3) break;
  }
  const included = new Set(result.files.map((f) => f.path));
  const seenMemoryIds = new Set<string>();
  for (const item of memoryBrief(root, goal, scope)) {
    seenMemoryIds.add(item.id);
    take(result.memory, item);
  }
  if (existsSync(resolveProjectDbPath(root))) {
    const memStorage = openStorage(root, { importLegacy: false });
    try {
      const sqlMems = new KnowledgeLifecycleManager().retrieveForContext(memStorage, goal, scope, maxTokens);
      for (const sm of sqlMems) {
        if (seenMemoryIds.has(sm.id)) continue;
        seenMemoryIds.add(sm.id);
        take(result.memory, { id: sm.id, score: sm.score, text: sm.content, stale: false });
      }
    } finally {
      memStorage.close();
    }
  }
  for (const [path] of sorted) {
    if (testPaths.has(path) && !result.tests.includes(path) && result.tests.length < 8) take(result.tests, path);
    if (result.peers.length < 6 && !testPaths.has(path) && !files[path].facts.legacy && files[path].facts.pages) take(result.peers, path);
  }
  for (const [file, { facts }] of Object.entries(files)) {
    if (!sorted.some(([path]) => file.indexOf("/") < 0 || path.startsWith(file.slice(0, file.lastIndexOf("/") + 1)))) continue;
    for (const [value] of [...facts.commands ?? [], ...facts.scripts ?? []]) {
      if (/(test|check|lint|build|guard|verif|validate)/i.test(value) && result.commands.length < 12) take(result.commands, file + " → " + value);
    }
  }
  for (const warning of [...graphHandle.warnings, ...model.warnings].slice(0, 5)) take(result.warnings, warning);
  for (const [path, { total, reason }] of sorted.slice(0, 40)) {
    if (!included.has(path) && !testPaths.has(path)) take(result.files, { path, reason, score: +total.toFixed(3), symbols: [] });
  }
  if (sorted.length > 40) result.truncated = true;
  result.estimatedTokens = measure() + 6;
  return result;
}

export const knowledgeHelp = [
  "context <goal> [--max-tokens 4000] [--scope path ...]",
  "domain | contracts | flow <term> | trace <route or symbol>",
  "learn suggest <correction> [--module dir] [--source path ...]",
  "learn mine | list | approve ID [--lesson text] [--replaces ID] | reject ID",
  "All commands support --project DIR and --json",
].join("\n");

export async function runKnowledge(argv: string[]) {
  const [command, ...args] = argv;
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    project: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" },
    "max-tokens": { type: "string" }, scope: { type: "string", multiple: true }, source: { type: "string", multiple: true },
    module: { type: "string" }, lesson: { type: "string" }, replaces: { type: "string" },
  } });
  if (values.help) return console.log(knowledgeHelp);
  const root = realpathSync(values.project ?? ".");
  const query = positionals.join(" ");
  let result: unknown;
  switch (command) {
    case "context": result = await buildContext(root, query, {
      maxTokens: values["max-tokens"] === undefined ? undefined : Number(values["max-tokens"]), scope: values.scope,
    }); break;
    case "domain": result = domain(root); break;
    case "contracts": result = contracts(root); break;
    case "trace": case "flow": result = await trace(root, query); break;
    case "learn": result = learn(root, positionals[0] ?? "list", positionals.slice(1).join(" "), values); break;
    default: throw new Error(knowledgeHelp);
  }
  console.log(JSON.stringify(result, null, values.json ? undefined : 2));
  return result;
}
