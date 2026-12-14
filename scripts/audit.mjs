import { realpathSync } from "node:fs";
import { parseArgs } from "node:util";
import { inspectContext } from "../dist/context/project-context.js";
import { openCodeGraph } from "../dist/codegraph.js";
import { findFileCycles } from "../dist/graph/file-cycles.js";
import { GraphQueries } from "../dist/storage/graph-queries.js";
import { openReadOnlyCodeDbIfReady } from "../dist/storage/store.js";
import { recall } from "./memory.mjs";
import { readData } from "./project-files.mjs";
import { checkRelative } from "./tasks-state.mjs";

function policy(root) {
  const config = readData(root, ".agents/rules/audit.json", {});
  const known = ["forbiddenImports", "tokenOnly", "indent", "maxDependencies"];
  if (!config || typeof config !== "object" || Array.isArray(config) || Object.keys(config).some((k) => !known.includes(k))) {
    throw new Error("Unsupported .agents/rules/audit.json configuration");
  }
  const { forbiddenImports = [], tokenOnly = [], indent, maxDependencies } = config;
  if (!Array.isArray(forbiddenImports) || !Array.isArray(tokenOnly) ||
      (indent !== undefined && !["spaces", "tabs"].includes(indent)) ||
      (maxDependencies !== undefined && (!Number.isInteger(maxDependencies) || maxDependencies < 1))) {
    throw new Error("Invalid audit rules");
  }
  const folder = (path) => checkRelative(path).replace(/\/$/, "");
  return {
    forbiddenImports: forbiddenImports.map(({ from, to }) => ({ from: folder(from), to: folder(to) })),
    tokenOnly: tokenOnly.map(folder), indent, maxDependencies,
  };
}

const inside = (path, scope) => scope === "." || path === scope || path.startsWith(scope + "/");

function cycles(imports, report) {
  const visited = new Set();
  const trail = new Set();
  function visit(node) {
    if (visited.has(node)) return;
    visited.add(node);
    trail.add(node);
    for (const dep of imports.get(node) ?? []) {
      if (trail.has(dep)) report("import-cycle", node, [...trail].slice([...trail].indexOf(dep)).concat(dep).join(" → "));
      else visit(dep);
    }
    trail.delete(node);
  }
  for (const file of imports.keys()) visit(file);
}

export async function audit(root, { strict = false } = {}) {
  const rules = policy(root);
  const ctx = inspectContext(root);
  const syncRes = await openCodeGraph(root).sync();
  const index = readData(root, ".agents/state/context-index.json", {});
  const findings = [];
  function report(rule, path, message, severity = "warning", line) {
    findings.push({ severity, rule, path, line, message });
  }
  for (const issue of ctx.issues) report("project-context", ".agents", issue, "error");
  for (const warning of syncRes.warnings) report("analysis-incomplete", ".", warning);
  for (const item of recall(root)) {
    if (item.stale) report("memory-drift", item.id, item.changed.join(", "), "error");
  }
  if (syncRes.fingerprint !== ctx.fingerprint) report("changed-during-audit", ".", "Repeat on stable sources.", "error");
  const imports = new Map();
  const matched = new Set();
  let totalEdges = 0;
  const ro = openReadOnlyCodeDbIfReady(root);
  try {
    if (ro) {
      const queries = new GraphQueries(ro.db);
      totalEdges = queries.getGraphSummaryStats().edgesCount;
      for (const edge of queries.getCrossFileEdgeRecords(["imports", "calls", "references", "instantiates", "exports"])) {
        if (edge.from === edge.to) continue;
        if (edge.kind === "imports") {
          if (!imports.has(edge.from)) imports.set(edge.from, new Set());
          imports.get(edge.from).add(edge.to);
        }
        if (matched.has(edge.from + "\0" + edge.to)) continue;
        matched.add(edge.from + "\0" + edge.to);
        for (const { from, to } of rules.forbiddenImports) {
          if (inside(edge.from, from) && inside(edge.to, to)) {
            report("module-boundary", edge.from, "Forbidden dependency on " + edge.to, "error", edge.line);
          }
        }
      }
      const { cycles: sccs } = findFileCycles(queries, { includeGenerated: true });
      for (const scc of sccs) {
        report("import-cycle", scc.cyclePath[0] ?? scc.files[0], scc.cyclePath.join(" → "));
      }
    }
  } finally {
    ro?.close();
  }
  for (const [file, dependencies] of imports) {
    if (dependencies.size > rules.maxDependencies) report("dependency-count", file, String(dependencies.size), "error");
  }
  if (ctx.ok && index.fingerprint === ctx.fingerprint) {
    for (const [file, { facts }] of Object.entries(index.files)) {
      if (rules.indent && facts.style?.some(([kind]) => ["spaces", "tabs"].includes(kind) && kind !== rules.indent)) {
        report("indent", file, "Expected " + rules.indent, "error");
      }
      if (rules.tokenOnly.some((dir) => inside(file, dir))) {
        for (const [value, line] of facts.tokens ?? []) {
          if (!value.startsWith("--") && /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?)\(/i.test(value)) {
            report("design-token", file, "Use a shared theme token for " + value.split(":")[0], "error", line);
          }
        }
      }
      for (const [value, line] of facts.warnings ?? []) report("extraction", file, value, "warning", line);
      for (const target of imports.get(file) ?? []) {
        if (!facts.legacy && index.files[target]?.facts?.legacy) report("legacy-import", file, target);
      }
    }
  }
  const errors = findings.filter((item) => item.severity === "error").length;
  return { ok: strict ? !findings.length : !errors, errors, warnings: findings.length - errors,
    files: ctx.files, edges: totalEdges, rules, findings };
}

export async function runAudit(args) {
  const { values } = parseArgs({ args, options: {
    project: { type: "string" }, strict: { type: "boolean" }, json: { type: "boolean" }, help: { type: "boolean" },
  } });
  if (values.help) return console.log("audit [--project DIR] [--strict] [--json]");
  const result = await audit(realpathSync(values.project ?? "."), values);
  if (values.json) console.log(JSON.stringify(result, null, 2));
  else {
    console.log(result.files, "files,", result.edges, "edges,", result.errors, "errors,", result.warnings, "warnings");
    for (const f of result.findings) console.log(f.severity, f.rule, f.path + (f.line ? ":" + f.line : ""), f.message);
  }
  if (!result.ok) process.exitCode = 1;
}
