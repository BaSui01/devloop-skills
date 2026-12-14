import { statSync } from "node:fs";
import { audit } from "../scripts/audit.mjs";
import { projectPath, readData, revision, saveData } from "../scripts/project-files.mjs";
import { isTestFile } from "./search/query-utils.js";
import { argumentsFor, changedFiles, display } from "./common.js";
import { ensureSyncedCodeGraph, inventory, linkContracts } from "./knowledge/business.js";

interface Finding {
  rule: string;
  path: string;
  severity: "warning" | "error";
  message: string;
  line?: number;
  related?: string;
}

interface Report {
  files: number;
  edges: number;
  ok: boolean;
  warnings: number;
  errors: number;
  rules: unknown;
  findings: Finding[];
}

interface Options { deep?: boolean; strict?: boolean; record?: boolean }
const historyPath = ".agents/state/health.json";

async function inspect(root: string, findings: Finding[]) {
  const { model, files } = inventory(root);
  const graphHandle = await ensureSyncedCodeGraph(root, model.fingerprint);
  try {
    const queries = graphHandle.queries;
    const warn = (rule: string, path: string, message: string, line?: number, related?: string) => {
      findings.push({ severity: "warning", rule, path, line, message, related });
    };

    // File-level reachability is a hint. The code under test could execute
    // dynamically or come from an external package that is absent from the graph.
    const forward = new Map<string, Set<string>>();
    for (const link of queries.getEdgesBetweenFiles()) {
      if (link.sourceFile === link.targetFile) continue;
      if (!forward.has(link.sourceFile)) forward.set(link.sourceFile, new Set());
      forward.get(link.sourceFile)!.add(link.targetFile);
    }
    const references = queries.getReferencedSymbolKeys();
    const allFiles = queries.getAllFiles();
    const reachable = new Set(allFiles.filter((f) => isTestFile(f.path)).map((f) => f.path));
    for (const path of reachable) for (const other of forward.get(path) ?? []) reachable.add(other);

    const included = new Set<string>();
    const firstCopy = new Map<string, string>();
    const colors = new Map<string, { path: string; line: number; token: string }>();
    let linked = 0;
    for (const node of allFiles) {
      const path = node.path;
      if (node.generated || isTestFile(path) || /(?:^|\/)(?:generated|fixtures|mocks)\//.test(path) || /\.d\.ts$/.test(path)) continue;
      const size = statSync(projectPath(root, path)).size;
      const code = /\.(?:[mc]?[jt]sx?|go|py|java|rs|svelte|vue)$/i.test(path);
      const style = /\.(?:css|less|sass|scss)$/i.test(path);
      if (!code && !style) continue;
      if (size > 500 * 1024) warn("oversized-source", path, "Source exceeds 500 KiB (" + size + " bytes). Review its responsibilities.");
      if (size >= 64) {
        const copy = firstCopy.get(node.contentHash);
        if (copy) {
          const component = /\.(?:tsx|jsx|vue|svelte)$/.test(path);
          warn(component ? "duplicate-component" : "duplicate-source", path, "Identical contents to " + copy + ". Check whether sharing is appropriate.", undefined, copy);
        } else firstCopy.set(node.contentHash, path);
      }
      if (code) {
        included.add(path);
        if (reachable.has(path)) linked++;
        else warn("coverage-gap", path, "No static path from an indexed test. Check integration and external coverage.");
      }
      if (!style) continue;
      for (const [declaration, line] of files[path]?.facts?.tokens ?? []) {
        const color = /^(--[\w-]+):\s*#([a-f\d]{3,4}|[a-f\d]{6}|[a-f\d]{8})$/i.exec(declaration);
        if (!color) continue;
        const key = (color[2].length <= 4 ? color[2].replace(/./g, "$&$&") : color[2]).toLowerCase();
        const previous = colors.get(key);
        if (!previous) colors.set(key, { path, line, token: color[1] });
        else if (previous.token !== color[1]) {
          warn("duplicate-color", path, color[1] + " shares a color with " + previous.token + " in " + previous.path + ":" + previous.line + ". Verify semantic intent.", line, previous.path);
        }
      }
    }
    for (const symbol of queries.getExportedSymbolSummaries()) {
      if (included.has(symbol.filePath) && !references.has(symbol.filePath + "\0" + symbol.name)) {
        warn("unused-export", symbol.filePath, symbol.name + " has no indexed references. Check public API and dynamic consumers.", symbol.startLine);
      }
    }

    const { links } = linkContracts(model);
    const server = new Map<string, string[]>();
    for (const link of links) if (link.routes.length) {
      if (!server.has(link.path)) server.set(link.path, []);
      server.get(link.path)!.push(link.method);
    }
    for (const link of links) {
      if (link.routes.length) continue;
      const origin = link.clients[0] ?? link.declarations[0];
      if (!origin) continue;
      const methods = server.get(link.path);
      if (methods?.includes("*")) continue;
      const reason = methods?.length ? "Indexed methods: " + methods.join(", ") : "No matching route found";
      warn("contract-gap", origin.file, link.method + " " + link.path + ". " + reason + ". Verify dynamic routes and external APIs.", origin.line);
    }
    return { sources: included.size, testLinked: linked, contractShapes: links.length };
  } finally {
    graphHandle.close();
  }
}

function recordHealth(root: string, report: Report, deep: boolean) {
  const ledger = readData<{
    version: number;
    samples: Array<{ deep: boolean; errors: number; warnings: number; [key: string]: unknown }>;
  }>(root, historyPath, { version: 1, samples: [] });
  if (ledger?.version !== 1 || !Array.isArray(ledger.samples)) throw new Error("Invalid audit history");
  const previous = ledger.samples.slice().reverse().find((entry: {deep: boolean}) => entry?.deep === deep);
  const byRule: Record<string, number> = Object.create(null);
  for (const item of report.findings) byRule[item.rule] = (byRule[item.rule] ?? 0) + 1;
  const current = { at: new Date().toISOString(), ...revision(root), deep, files: report.files, edges: report.edges,
    errors: report.errors, warnings: report.warnings, byRule };
  ledger.samples = [...ledger.samples.slice(-99), current];
  saveData(root, historyPath, { ...ledger, ok: report.ok, errors: report.errors, warnings: report.warnings,
    findings: report.findings.slice(0, 250).map(({ rule, severity, path, line }) => ({rule, severity, path, line})) });
  const delta = previous ? { errors: current.errors - previous.errors, warnings: current.warnings - previous.warnings } : null;
  return { samples: ledger.samples.length, delta, path: historyPath };
}

export async function health(root: string, options: Options = {}) {
  const report: Report = await audit(root, { strict: !!options.strict });
  const stats = options.deep ? await inspect(root, report.findings) : undefined;
  report.errors = report.findings.filter((f) => f.severity === "error").length;
  report.warnings = report.findings.length - report.errors;
  report.ok = !report.errors && !(options.strict && report.warnings);
  const trend = options.record ? recordHealth(root, report, !!options.deep) : undefined;
  return { ...report, stats, trend };
}

export async function reviewChanges(root: string) {
  const changed = changedFiles(root);
  const files = new Set(changed);
  const { findings } = await health(root, { deep: true });
  const relevant = findings.filter((f) => files.has(f.path) || (f.related && files.has(f.related)) || f.path === ".agents" || f.path === ".");
  return { changed, findings: relevant, errors: relevant.filter((f) => f.severity === "error").length };
}

export async function runHealth(args: string[]) {
  const { root, flags, items } = argumentsFor(args, { deep: { type: "boolean" }, strict: { type: "boolean" }, record: { type: "boolean" } });
  if (flags.help) return console.log("audit [--project DIR] [--deep] [--strict] [--record] [--json]");
  if (items.length) throw new Error("Unexpected arguments to audit");
  const report = await health(root, { deep: !!flags.deep, strict: !!flags.strict, record: !!flags.record });
  if (flags.json) display(report);
  else {
    console.log(report.files, "files,", report.edges, "edges,", report.errors, "errors,", report.warnings, "warnings");
    if (report.stats) console.log("Static test links:", report.stats.testLinked, "of", report.stats.sources, "source files. Verify candidates before acting.");
    for (const f of report.findings) console.log(f.severity, f.rule, f.path + (f.line ? ":" + f.line : ""), f.message);
    if (report.trend) console.log("History:", report.trend.path, "delta:", JSON.stringify(report.trend.delta));
  }
  if (!report.ok) process.exitCode = 1;
  return report;
}
