import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scan } from "./context/sources.mjs";
import { analyzeTypeScript } from "./graph/typescript.mjs";

const helpers = fileURLToPath(new URL("./graph/", import.meta.url));
const isTest = (path) => /(?:^|\/)(?:tests?|__tests__|spec|e2e)\/|(?:\.test|\.spec|_test)\.|(?:^|\/)test_.+\.py$/i.test(path) || /Test\./.test(path);
const languages = {
  go: { script: "go.go", command: "go", args: ["run"], source: /\.go$|(?:^|\/)go\.mod$/ },
  python: { script: "python.py", command: process.platform === "win32" ? "python" : "python3",
    args: ["-I", "-B", "-S"], source: /\.py$/ },
};

function native(language, files, graph) {
  const { script, command, args, source } = languages[language];
  const inputs = Object.entries(files).filter(([file]) => source.test(file));
  if (!inputs.some(([file]) => !file.endsWith("go.mod"))) return;
  const result = spawnSync(command, [...args, join(helpers, script)], {
    cwd: helpers, encoding: "utf8", input: JSON.stringify(Object.fromEntries(inputs)),
    env: { ...process.env, GOFLAGS: "", GOENV: "off", GOWORK: "off", GOPROXY: "off", GOTOOLCHAIN: "local", CGO_ENABLED: "0" },
    timeout: 60000, maxBuffer: 64 * 1024 * 1024, windowsHide: true,
  });
  if (result.status !== 0 || result.error) {
    graph.warnings.push(language + " analysis unavailable (" + (result.error?.code ?? "exit " + result.status) +
      "). Install " + (language === "go" ? "Go 1.18+" : "Python 3.9+") + " on PATH.");
    return;
  }
  const parsed = JSON.parse(result.stdout);
  for (const key of ["symbols", "edges", "warnings"]) {
    for (const item of parsed[key] ?? []) graph[key].push(item);
  }
}

export function buildGraph(projectDir) {
  const code = Object.create(null);
  const graph = { schema: 1, nodes: [], symbols: [], edges: [], warnings: [] };
  const { files, fingerprint } = scan(resolve(projectDir), null, (path, text, truncated) => {
    if (/\.(?:[mc]?[jt]sx?|py|go)$|(?:^|\/)(?:go\.mod|[jt]sconfig\.json|package\.json)$/i.test(path)) {
      if (truncated) graph.warnings.push(path + ": only first 256 KiB parsed");
      code[path] = text;
    }
    return {};
  });
  graph.fingerprint = fingerprint;
  graph.nodes = Object.entries(files).map(([path, { hash }]) => ({ path, hash, test: isTest(path) }));
  analyzeTypeScript(code, graph);
  native("go", code, graph);
  native("python", code, graph);
  const distinct = new Set();
  graph.edges = graph.edges.filter((edge) => {
    if (!files[edge.from] || !files[edge.to]) return false;
    const key = JSON.stringify(edge);
    if (distinct.has(key)) return false;
    distinct.add(key);
    return true;
  });
  return graph;
}

function normalize(file) {
  if (typeof file !== "string" || !file.trim() || /^(?:[a-z]:|[\\/])|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(file)) {
    throw new Error("Expected a project-relative file path");
  }
  return posix.normalize(file.replaceAll("\\", "/"));
}

// Reverse traversal returns one shortest witness path per consumer.
export function impact(graph, file) {
  const path = normalize(file);
  const incoming = new Map();
  for (const edge of graph.edges) {
    if (!incoming.has(edge.to)) incoming.set(edge.to, new Set());
    incoming.get(edge.to).add(edge.from);
  }
  const paths = new Map([[path, [path]]]);
  const direct = new Set(incoming.get(path));
  direct.delete(path);
  for (const [source, route] of paths) {
    for (const parent of incoming.get(source) ?? []) {
      if (!paths.has(parent)) paths.set(parent, [...route, parent]);
    }
  }
  paths.delete(path);
  const affected = [...paths.keys()];
  return {
    path, direct: [...direct], affected,
    tests: affected.filter(isTest),
    paths: [...paths.values()],
    callers: graph.edges.filter((edge) => edge.kind === "call" && edge.to === path),
    dependencies: [...new Set(graph.edges.filter((edge) => edge.from === path && edge.to !== path).map((e) => e.to))],
  };
}

function graphFile(root) {
  let cursor = resolve(root);
  for (const name of [".agents", "state", "graph.json"]) {
    cursor = join(cursor, name);
    const stat = lstatSync(cursor, { throwIfNoEntry: false });
    if (stat && (name === "graph.json" ? !stat.isFile() : !stat.isDirectory())) {
      throw new Error("Unsafe graph output " + cursor);
    }
  }
  return cursor;
}

export function saveGraph(projectDir, graph) {
  const file = graphFile(projectDir);
  mkdirSync(dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, JSON.stringify(graph) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

export function readGraph(projectDir) {
  const file = graphFile(projectDir);
  if (!lstatSync(file, { throwIfNoEntry: false })) return null;
  const data = JSON.parse(readFileSync(file, "utf8"));
  if (data?.schema !== 1 || !Array.isArray(data.nodes) || !Array.isArray(data.edges)) {
    throw new Error("Graph snapshot is invalid. Rebuild with devloop-skills graph.");
  }
  return data;
}

export function runGraph(argv) {
  const [action, ...args] = argv;
  let root = process.cwd(), json = false, dryRun = false, path;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") json = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--project" && args[i + 1]) root = resolve(args[++i]);
    else if (["--help", "-h"].includes(arg)) {
      console.log("devloop-skills graph [--dry-run] | impact <relative-path> [--project DIR] [--json]");
      return;
    } else if (action === "impact" && !path && !arg.startsWith("-")) path = normalize(arg);
    else throw new Error("Unexpected graph option: " + arg);
  }
  if (action === "impact" && !path) throw new Error("Supply the project-relative path to inspect.");
  const graph = buildGraph(root);
  if (action === "graph") {
    if (!dryRun) saveGraph(root, graph);
    if (json) console.log(JSON.stringify(graph));
    else {
      console.log(graph.nodes.length + " files, " + graph.symbols.length + " symbols, " + graph.edges.length + " edges");
      if (!dryRun) console.log("Saved .agents/state/graph.json");
      for (const e of graph.edges.slice(0, 25)) console.log(e.from + ":" + e.line, e.kind, "→", e.to, e.symbol ?? "");
      for (const warning of graph.warnings.slice(0, 12)) console.warn(warning);
    }
    return graph;
  }
  const deleted = !graph.nodes.some((node) => node.path === path);
  const basis = deleted ? readGraph(root) : graph;
  if (!basis?.nodes.some((node) => node.path === path)) throw new Error("No indexed source or previous snapshot for " + path);
  const report = { ...impact(basis, path), deleted, fingerprint: basis.fingerprint, warnings: basis.warnings };
  if (json) console.log(JSON.stringify(report));
  else {
    console.log(path, deleted ? "(deleted, previous graph)" : "(current)", report.affected.length, "affected");
    for (const route of report.paths) console.log(route.join(" ← "));
    for (const edge of report.callers) console.log(edge.from + ":" + edge.line, edge.caller ?? "module", "calls", edge.symbol);
    console.log("Affected tests:", report.tests.join(", ") || "none linked");
    for (const warning of report.warnings.slice(0, 12)) console.warn(warning);
  }
  return report;
}
