import { createServer } from "node:http";
import { lstatSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";
import { projectPath, git, revision, readData } from "../scripts/project-files.mjs";
import { evolutionReport } from "../scripts/insights.mjs";
import { recall } from "../scripts/memory.mjs";

type Row = Record<string, unknown>;
const row = (item: unknown): Row => item && typeof item === "object" && !Array.isArray(item) ? item as Row : {};
const list = (input: unknown): unknown[] => Array.isArray(input) ? input : [];
const rows = (input: unknown, limit = 500) => list(input).slice(0, limit).map(row);
const number = (item: unknown) => typeof item === "number" && Number.isFinite(item) ? item : null;
// Expose only display fields. In particular, never return raw commands, check output or environment.
const clean = (value: unknown) => typeof value === "string" ? value.slice(0, 600)
  .replace(/[\x00-\x1f]/g, " ")
  .replace(/(?:Bearer\s+|(?:token|password|secret|api[-_]?key|authorization)\s*[:=]\s*)[^\s,"]+/gi, "[已隐藏]")
  .replace(/\b(?:gh[pousr]_|npm_|sk-)[\w-]{12,}/g, "[已隐藏]") : "";
const strings = (input: unknown) => list(input).slice(0, 100).map(clean).filter(Boolean);
const sensitive = /(?:^|[._/-])(?:env|secrets?|credentials?|keys?|tokens?|passwords?|id_rsa|private)(?:$|[._/-])|\.(pem|pfx|key)$/i;
const shown = (name: string) => !!name && !sensitive.test(name) && !name.startsWith("/") && !/^(?:\.agents|\.snow|\.codex)\//.test(name);

function checkpoint(value: unknown) {
  const task = row(value);
  if (!task.goal) return null;
  const usage = row(task.usage ?? task.execution);
  return {
    goal: clean(task.goal), phase: clean(task.phase), mode: clean(task.mode), scope: strings(task.scope),
    attempts: number(task.attempts), budget: number(task.budget),
    evidence: strings(task.evidence), criteria: strings(task.criteria),
    acceptance: rows(task.acceptance).map(a => ({ criterion: clean(a.criterion), status: clean(a.status), evidence: clean(a.observation ?? a.evidence) })),
    checks: rows(task.checks).map(c => ({ gate: clean(c.gate), at: clean(c.at), ok: c.ok === true, exitCode: number(c.exitCode) })),
    artifacts: rows(task.artifacts).map(a => ({ name: clean(a.id), path: clean(a.path) })),
    usage: {
      calls: number(usage.calls), maxCalls: number(usage.maxCalls), startedAt: clean(usage.startedAt), deadline: clean(usage.deadline),
      estimatedCostUsd: number(usage.estimatedCostUsd ?? usage.estimatedUsd), maxCostUsd: number(usage.maxCostUsd ?? usage.maxUsd),
      lastBlock: clean(usage.lastBlock ?? usage.reason), repeatBlocks: number(usage.repeatBlocks),
      events: rows(usage.events).map(e => ({
        role: clean(e.role), host: clean(e.host), at: clean(e.at), durationMs: number(e.durationMs), status: clean(e.status ?? e.result),
      })),
    },
  };
}

function graphView(root: string, source: Row, problems: string[]) {
  let graph: Row = {};
  try {
    const path = projectPath(root, ".agents/state/graph.json");
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat) {
      if (!stat.isFile() || stat.size > 96 * 1024 * 1024) throw new Error();
      graph = row(JSON.parse(readFileSync(path, "utf8")));
    }
  } catch { problems.push("图谱不可用，请运行 devloop-skills graph"); }
  const nodes = list(graph.nodes).map(node => clean(row(node).path)).filter(shown);
  const indexed = Object.keys(row(source.files)).filter(shown);
  const files = nodes.length ? nodes : indexed;
  const ids = new Map(files.map((name, id) => [name, id]));
  const related = new Map<string, [number, number, number, string, number | null]>();
  for (const edge of list(graph.edges)) {
    const item = row(edge);
    const a = ids.get(clean(item.from)), b = ids.get(clean(item.to));
    if (a === undefined || b === undefined || a === b) continue;
    const key = a + "-" + b;
    const pair = related.get(key);
    if (pair) pair[2]++;
    else if (related.size < 30000) related.set(key, [a, b, 1, clean(item.kind), number(item.line)]);
    else { problems.push("图中只显示前 30,000 组依赖"); break; }
  }
  if (graph.fingerprint && source.fingerprint && graph.fingerprint !== source.fingerprint) {
    problems.push("图谱与项目索引版本不同，请执行 devloop-skills watch --once");
  }
  const tokens = new Set<string>(), components = new Set<string>(), stack = new Set<string>();
  for (const entry of Object.values(row(source.files))) {
    const facts = row(row(entry).facts);
    for (const [key, set] of [["tokens", tokens], ["components", components], ["stack", stack]] as const) {
      for (const record of list(facts[key])) {
        const name = clean(list(record)[0]);
        if (name && set.size < 500) set.add(name);
      }
    }
  }
  return {
    files, links: [...related.values()], edges: list(graph.edges).length, symbols: list(graph.symbols).length,
    available: Array.isArray(graph.nodes), tokens: [...tokens], components: [...components], stack: [...stack],
    warnings: strings(graph.warnings),
  };
}

function changes(root: string) {
  const current = git(root, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=normal", "--ignore-submodules");
  if (current === null) return null;
  const diff = git(root, "diff", "--no-ext-diff", "--no-textconv", "--numstat", "--no-renames", "-z", "HEAD", "--") ?? "";
  const counts = new Map<string, { plus: number; minus: number }>();
  for (const item of diff.split("\0")) {
    const parts = /^(\d+)\t(\d+)\t(.+)$/s.exec(item);
    if (parts) counts.set(parts[3], { plus: Number(parts[1]), minus: Number(parts[2]) });
  }
  return current.split("\0").filter((line: string) => shown(line.slice(3))).slice(0, 1000)
    .map((line: string) => ({ path: clean(line.slice(3)), status: line.slice(0, 2), ...counts.get(line.slice(3)) }));
}

function visualBaselines(root: string, problems: string[]) {
  const path = projectPath(root, ".agents/state/visual");
  if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return [];
  const results = [];
  const names = readdirSync(path, { withFileTypes: true })
    .filter((d) => d.isDirectory() && /^[a-zA-Z0-9][\w-]{0,63}$/.test(d.name)).slice(0, 50);
  for (const { name } of names) {
    try {
      const report = row(readData(root, ".agents/state/visual/" + name + "/baseline.json", {}));
      if (report.ok !== true) continue;
      const frames = rows(report.frames).map((frame) => {
        const { width, height } = row(frame.viewport);
        return { width: number(width), height: number(height), theme: clean(frame.theme) };
      });
      results.push({ name, frames, browser: clean(report.browser) });
    } catch { problems.push("无法读取视觉基线 " + name); }
  }
  return results;
}

function evolutionView(root: string, problems: string[]) {
  const fields = ["successRate", "firstPassRate", "coverage", "recoveryRate", "correctionRate",
    "repeatFailureRate", "tokensPerSuccess", "secondsPerSuccess", "regressionRate", "falseCompletionRate",
    "unnecessaryQuestions", "contextPrecision", "contextRecall", "memoryEffectiveness", "estimatedUsdPerSuccess", "callsPerSuccess"];
  function summary(item: Row) {
    const metrics = row(item.metrics);
    return {
      tasks: number(item.tasks),
      metrics: Object.fromEntries(fields.map(key => [key, number(metrics[key])])),
    };
  }
  try {
    const report = row(evolutionReport(root));
    const group = (key: string) => rows(report[key]).map(v => ({
      ...summary(v), name: clean(key === "versions" ? v.version : v.name),
    }));
    return { ...summary(report), versions: group("versions"), hosts: group("hosts"),
      models: group("models"), skills: group("skills"), strategies: group("strategies") };
  } catch {
    problems.push("无法读取任务统计");
    return null;
  }
}

export function dashboardData(root: string) {
  const problems: string[] = [];
  function data(name: string): Row {
    try { return row(readData(root, ".agents/state/" + name + ".json", {})); }
    catch { problems.push("无法读取 " + name + ".json"); return {}; }
  }
  const index = data("context-index"), graph = graphView(root, index, problems);
  const tasks = data("current-task"), team = data("team"), health = data("health");
  const current = checkpoint(tasks.current), parallel = data("parallel");
  const baselines = [];
  try { baselines.push(...visualBaselines(root, problems)); } catch { problems.push("无法读取视觉报告"); }
  let records: Row[] = [];
  try { records = rows(recall(root)); } catch { problems.push("项目记忆暂不可用"); }
  const ref = revision(root);
  return {
    project: basename(root), branch: clean(ref.branch), head: clean(ref.head).slice(0, 8),
    graph, current, baselines, history: list(tasks.history).map(checkpoint).filter(Boolean).reverse(),
    queue: list(tasks.queue).map(checkpoint).filter(Boolean),
    agents: rows(team.session).map(m => ({
      role: clean(m.role), host: clean(m.host), stage: clean(m.stage), readOnly: m.readOnly === true,
      evidence: strings(m.evidence), attempt: number(m.attempt),
    })),
    previousTeam: !!team.id && team.id !== row(tasks.current).id,
    parallel: {
      status: clean(parallel.phase ?? parallel.status), calls: number(parallel.calls), estimatedUsd: number(parallel.estimatedUsd),
      workers: rows(parallel.workers).map(worker => ({
        id: clean(worker.id), goal: clean(worker.goal), scope: strings(worker.scope), host: clean(worker.host),
        dependsOn: strings(worker.dependsOn), status: clean(worker.status), files: strings(worker.changed ?? worker.files),
      })),
    },
    memory: records.map(m => ({ kind: clean(m.kind), text: clean(m.text), stale: m.stale === true,
      id: clean(m.id), sources: rows(m.sources).map(s => clean(s.path)).filter(shown) })),
    health: typeof health.ok === "boolean" ? {
      errors: number(health.errors), warnings: number(health.warnings),
      findings: rows(health.findings).map(f => ({ path: clean(f.path), rule: clean(f.rule), line: number(f.line),
        severity: clean(f.severity), message: clean(f.message) })),
      history: rows(health.samples ?? health.history).map(h => ({ at: clean(h.at), warnings: number(h.warnings), errors: number(h.errors) })),
    } : null,
    evolution: evolutionView(root, problems), changes: changes(root), problems,
  };
}

const assets = new Map([
  ["/", ["index.html", "text/html"]],
  ["/app.css", ["app.css", "text/css"]],
  ["/js/app.js", ["js/app.js", "text/javascript"]],
  ["/js/types.js", ["js/types.js", "text/javascript"]],
  ["/js/format.js", ["js/format.js", "text/javascript"]],
  ["/js/graph.js", ["js/graph.js", "text/javascript"]],
  ["/js/views.js", ["js/views.js", "text/javascript"]],
]);

export async function startDashboard(project: string, port = 0) {
  const root = realpathSync(project);
  if (!statSync(root).isDirectory()) throw new Error("Expected a project directory");
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Invalid port");
  const server = createServer((req, res) => {
    const address = "127.0.0.1:" + req.socket.localPort;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    if (req.headers.host !== address || (req.headers.origin && req.headers.origin !== "http://" + address)) {
      res.writeHead(403).end();
      return;
    }
    if (req.method !== "GET") { res.writeHead(405, { Allow: "GET" }).end(); return; }
    const path = req.url ?? "";
    try {
      if (path === "/api/project") {
        if (req.headers["x-devloop-view"] !== "1") { res.writeHead(403).end(); return; }
        const body = JSON.stringify(dashboardData(root));
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(body);
        return;
      }
      const asset = assets.get(path);
      if (!asset) { res.writeHead(path === "/favicon.ico" ? 204 : 404).end(); return; }
      const body = readFileSync(new URL("../dashboard/" + asset[0], import.meta.url));
      res.writeHead(200, { "Content-Type": asset[1] + "; charset=utf-8" }).end(body);
    } catch { res.writeHead(500).end("Unable to read dashboard data."); }
  });
  await new Promise<void>((ok, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", ok);
  });
  return server;
}

export async function runDashboard(args: string[]) {
  const { values } = parseArgs({ args, options: {
    project: { type: "string" }, port: { type: "string" }, help: { type: "boolean", short: "h" },
  } });
  if (values.help) return console.log("dashboard [--project DIR] [--port 0..65535]  Start the read-only local project dashboard.");
  if (values.port !== undefined && !/^\d+$/.test(values.port)) throw new Error("Invalid port");
  const server = await startDashboard(values.project ?? ".", Number(values.port ?? "0"));
  const addr = server.address();
  if (addr && typeof addr === "object") console.log("DevLoop http://127.0.0.1:" + addr.port + "/  (Ctrl+C to stop)");
  return server;
}
