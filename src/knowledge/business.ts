import { scan } from "../extraction/scanner.js";
import { extract } from "../context/evidence.js";
import { openCodeGraph } from "../codegraph.js";
import { lookupSymbols } from "../graph/symbol-lookup.js";
import { isTestFile } from "../search/query-utils.js";
import { GraphQueries } from "../storage/graph-queries.js";
import { openReadOnlyCodeDbIfReady } from "../storage/store.js";
import { rank, sensitive } from "./rank.js";

type Span = { file: string; line: number };
export type Endpoint = Span & { method: string; path: string; handler?: string };
export type Edge = { from: string; to: string; kind: string; caller?: string; symbol?: string; line: number };
interface Clue extends Span { name: string }
type Facts = Record<string, [string, number][]>;
type FileFacts = Record<string, { facts: Facts }>;
export type Inventory = {
  routes: Endpoint[]; clients: Endpoint[]; declarations: Endpoint[];
  schemas: Clue[]; permissions: Clue[]; states: Clue[]; effects: Clue[];
  warnings: string[]; fingerprint: string;
};

// Compare route *shapes*. Parameter values and URL query strings never appear
// in the report. Runtime prefixes and constructed URLs may need confirmation.
export function shape(value: string) {
  return value.replace(/\$\{[^}]+\}/g, "{}").replace(/\{[^}]*\}|<[^>]+>/g, "{}")
    .replace(/\/:[\w-]+/g, "/{}").split(/[?#]/)[0].replace(/\/+$/, "") || "/";
}

function inspect(file: string, source: string, output: Inventory) {
  if (/(?:^|\/)(?:tests?|__tests__|e2e|fixtures)\/|(?:\.test|\.spec|_test)\./i.test(file)) return;
  const go = file.endsWith(".go");
  const py = file.endsWith(".py");
  const js = /\.[cm]?[jt]sx?$/.test(file);
  const api = /(?:openapi|swagger).*\.(?:json|yaml|yml)$|\.gen\.ts$/i.test(file);
  const sql = file.endsWith(".sql");
  if (!go && !py && !js && !api && !sql) return;
  const lines = source.split(/\r?\n/).map((l) => l.slice(0, 1500));
  const groups = new Map<string, string>();
  let declaration: string | undefined;
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line || /^(?:\/\/|#|\/\*|\* |-- )/.test(line)) continue;
    const span = { file, line: i + 1 };
    const near = () => lines.slice(i, i + 5).join(" ");
    const add = (list: Endpoint[], method: string, url: string, handler?: string) => {
      const path = shape(url);
      if (path.length > 220 || !/^\/[\w./{}~-]*$/.test(path) || sensitive(path)) return;
      list.push({ ...span, method: method.toUpperCase(), path, ...(handler && { handler }) });
    };
    if (api) {
      const key = /^["']?(\/[^"'\s]+?)["']?\s*:/.exec(line)?.[1];
      if (key) declaration = key;
      if (/^["']?(components|schemas|responses|parameters)["']?\s*:\s*$/i.test(line) && !/^\s{4,}/.test(raw)) declaration = undefined;
      const verb = /^["']?(get|post|put|delete|patch|options|head)["']?\s*:\s*(?!never\b)/i.exec(line);
      if (declaration && verb && !/:\s*never\b/.test(line)) add(output.declarations, verb[1], declaration);
      continue;
    }

    const scrubbed = line.replace(/(["'\x60])(?:\\.|(?!\1)[^\\])*\1/g, "").replace(/\/\/.*$/, "");
    function clues(list: Clue[], regex: RegExp) {
      for (const match of scrubbed.matchAll(regex)) {
        const name = match[1] ?? match[0];
        if (name.length < 92 && !sensitive(name)) list.push({ ...span, name });
      }
    }
    clues(output.permissions, /\b[A-Za-z_]\w*(?:[Tt]enant|[Pp]ermission|[Aa]uth|[Rr]ole|[Ss]cope|[Pp]olicy|[Gg]uard)\w*|\b(?:tenant|permission|auth|role|scope|policy|guard)\w*/gi);
    clues(output.schemas, /\b(?:type|class|enum|interface|struct|CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?)\s+([A-Za-z_]\w*)/gi);
    clues(output.effects, /\b\w*(?:Transaction|Commit|Rollback|Idempoten|Publish|Enqueue|Save|Persist|Insert|Upsert|Update|Delete|Cache|Repository|Emit|Dispatch)\w*\b/gi);
    for (const [, state] of line.matchAll(/\b(?:status|state|phase)\s*(?:===?|!==?|:|=(?!=))\s*["']([\w-]{1,48})["']/gi)) {
      output.states.push({ ...span, name: state });
    }
    clues(output.states, /\b(?:[A-Z]\w*(?:State|Status|Phase)\w*|(?:STATUS|STATE|PHASE)_[A-Z_]+)\b/g);
    if (sql) continue;

    const prefix = /(\w+)\s*:?=\s*(\w+)\.Group\(\s*["'](\/[^"']*)/.exec(line);
    if (prefix) groups.set(prefix[1], (groups.get(prefix[2]) ?? "") + prefix[3]);
    const route = /(?:^|[^\w.])([\w.]+)\.(?:add_)?(get|post|put|patch|delete|head|options|route|HandleFunc)\s*\(\s*r?["'\x60](\/[^"'\x60]+)["'\x60]\s*,?\s*([\w.]+)?/i.exec(line);
    if (route) {
      const [, receiver, verb, url, name] = route;
      const isServer = go || (py && (line.startsWith("@") || line.includes(".add_") || receiver === "web")) ||
        (js && /(?:^|\.)(?:router|app|server|fastify|apiRouter)$/i.test(receiver));
      const path = (groups.get(receiver) ?? "") + url;
      if (isServer) {
        const handler = py && line.startsWith("@")
          ? /\bdef\s+(\w+)/.exec(near())?.[1] : name && !["async", "func", "function"].includes(name) ? name : undefined;
        const method = verb.toLowerCase() === "route" ? /methods\s*=\s*\[\s*["'](\w+)/i.exec(line)?.[1] ?? "GET"
          : verb === "HandleFunc" ? "*" : verb;
        add(output.routes, method, path, handler);
      } else if (js || (py && /^(requests|client|httpx|session)$/.test(receiver))) add(output.clients, verb, path);
    }
    if (js) {
      const call = /\b(?:fetch|request|apiFetch|apiRequest)\s*(?:<[^\n]*?>)?\s*\(\s*["'\x60](\/[^"'\x60]*)["'\x60](\s*,)?/.exec(line);
      if (call) {
        const method = call[2] && /\bmethod\s*:\s*["'](\w+)["']/i.exec(near())?.[1];
        add(output.clients, method || "GET", call[1]);
      }
      const field = /\b(?:url|path)\s*:\s*["'\x60](\/[^"'\x60]*)["'\x60]/.exec(line);
      if (field) {
        const method = /\bmethod\s*:\s*["'](get|post|put|delete|patch|options|head)["']/i.exec(lines.slice(Math.max(i - 2, 0), i + 3).join(" "))?.[1];
        if (method) add(output.clients, method, field[1]);
      }
    }
  }
}

export function inventory(root: string, onText?: (file: string, source: string) => void) {
  const model: Inventory = {
    routes: [], clients: [], declarations: [], schemas: [], states: [], permissions: [],
    effects: [], warnings: [], fingerprint: "",
  };
  const result = scan(root, null, (file: string, source: string, truncated: boolean) => {
    if (truncated) model.warnings.push(file + ": exceeded 4 MiB limit");
    inspect(file, source, model);
    onText?.(file, source);
    return extract(file, source, truncated);
  });
  model.fingerprint = result.fingerprint;
  return { model, files: result.files as FileFacts };
}

export async function ensureSyncedCodeGraph(
  root: string,
  expectedFingerprint?: string,
): Promise<{
  queries: GraphQueries;
  fingerprint: string;
  warnings: string[];
  close(): void;
}> {
  let ro = openReadOnlyCodeDbIfReady(root);
  let warnings: string[] = [];
  if (ro) {
    const q = new GraphQueries(ro.db);
    const currentFp = q.getMetadata("fingerprint");
    if (!expectedFingerprint || currentFp === expectedFingerprint) {
      return {
        queries: q,
        fingerprint: currentFp ?? "",
        warnings,
        close: ro.close,
      };
    }
    ro.close();
  }

  const syncRes = await openCodeGraph(root).sync();
  warnings = syncRes.warnings;
  if (expectedFingerprint && syncRes.fingerprint !== expectedFingerprint) {
    throw new Error("Sources changed while assembling knowledge. Retry on stable input.");
  }
  ro = openReadOnlyCodeDbIfReady(root);
  if (!ro) {
    throw new Error("Code graph database unavailable after sync.");
  }
  return {
    queries: new GraphQueries(ro.db),
    fingerprint: syncRes.fingerprint,
    warnings,
    close: ro.close,
  };
}

export function domain(root: string) {
  return inventory(root).model;
}

export function linkContracts(model: Inventory) {
  const { routes, clients, declarations } = model;
  const rows = new Map<string, { method: string; path: string; routes: Endpoint[]; clients: Endpoint[]; declarations: Endpoint[] }>();
  for (const kind of ["routes", "clients", "declarations"] as const) {
    for (const item of model[kind]) {
      const key = item.method + " " + item.path;
      if (!rows.has(key)) rows.set(key, { path: item.path, method: item.method, routes: [], clients: [], declarations: [] });
      rows.get(key)![kind].push(item);
    }
  }
  const links = [...rows.values()];
  const gaps = links.flatMap((e) => {
    const missing = [];
    if (!e.routes.length) missing.push("server");
    if (!e.clients.length) missing.push("client");
    if (declarations.length && !e.declarations.length) missing.push("declaration");
    return missing.length ? [{ method: e.method, path: e.path, missing }] : [];
  });
  return { routes: routes.length, clients: clients.length, declarations: declarations.length, links, gaps,
    warnings: [...model.warnings, "Static candidates only. Confirm route prefixes, runtime dispatch, middleware and indirect clients."] };
}

export function contracts(root: string) {
  return linkContracts(domain(root));
}

export async function trace(root: string, query: string) {
  if (!query.trim()) throw new Error("Supply a route, symbol or business term");
  const model = domain(root);
  const { queries, warnings, close } = await ensureSyncedCodeGraph(root, model.fingerprint);
  try {
    const linked = linkContracts(model);
    const exact = /^(?:(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\s+)?(\/\S+)$/i.exec(query.trim());
    const selected = exact
      ? linked.links.filter((r) => r.path === shape(exact[2]) && (!exact[1] || r.method === exact[1].toUpperCase()))
      : rank(linked.links, query, (r) => [r.path, ...r.routes.map((e) => e.handler ?? "")].join(" ")).slice(0, 8).map((m) => m.item);
    const files = new Set(selected.flatMap((r) => [...r.routes, ...r.clients].map((e) => e.file)));
    if (!exact) {
      for (const hit of lookupSymbols(queries, query, { limit: 12 })) {
        files.add(hit.node.filePath);
      }
    }
    const targets = selected.flatMap((r) => [...r.routes, ...r.clients]);
    const named = new Set(targets.flatMap((t) => (t.handler ? [t.handler.split(".").at(-1)] : [])));
    const relevance = (edge: Edge) => {
      if ((edge.caller && named.has(edge.caller)) || (edge.symbol && named.has(edge.symbol))) return 0;
      if (edge.caller === query || edge.symbol === query) return 0;
      const source = targets.filter((t) => t.file === edge.from).map((t) => Math.abs(t.line - edge.line));
      return source.length ? 1 + Math.min(...source) : 100;
    };
    const crossEdges = queries.getCrossFileEdgeRecords(["calls", "references", "instantiates", "imports", "exports"]);
    const calls: Edge[] = crossEdges
      .filter((e) => (e.kind === "calls" || e.kind === "instantiates") && (files.has(e.from) || files.has(e.to)))
      .map((edge) => ({ edge, score: relevance(edge) }))
      .sort((a, b) => a.score - b.score)
      .slice(0, 60)
      .map(({ edge }) => edge);
    const evidenceFiles = new Set([...files, ...calls.flatMap((e) => [e.from, e.to])]);
    const related = (values: Clue[]) => values.filter((v) => evidenceFiles.has(v.file)).slice(0, 80);
    const testReferrers = new Set<string>();
    for (const e of crossEdges) {
      if (evidenceFiles.has(e.to) && isTestFile(e.from)) {
        testReferrers.add(e.from);
      }
    }
    return {
      query,
      matches: selected,
      calls,
      permissions: related(model.permissions),
      effects: related(model.effects),
      states: related(model.states),
      schemas: related(model.schemas),
      tests: [...testReferrers],
      gaps: linked.gaps.filter((g) => selected.some((m) => m.path === g.path && m.method === g.method)),
      warnings: [...linked.warnings, ...warnings, "Related files and calls are evidence leads, not proof of a runtime path."],
    };
  } finally {
    close();
  }
}
