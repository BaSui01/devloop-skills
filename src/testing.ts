import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { dirname, join, posix } from "node:path";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { openCodeGraph } from "./codegraph.js";
import { computeImpactReport } from "./graph/impact.js";
import { isTestFile } from "./search/query-utils.js";
import { GraphQueries } from "./storage/graph-queries.js";
import { openReadOnlyCodeDbIfReady } from "./storage/store.js";
import { git, projectPath, readData, saveData } from "../scripts/project-files.mjs";
import { evidenceFile } from "../scripts/tasks-state.mjs";
import { scopePath } from "./knowledge/rank.js";

type Selection = { file: string; tests: string[] };
type Runner = "node" | "go" | "unittest" | "unsupported";
type Status = "PASSED" | "FAILED" | "NOT_VERIFIED" | "BLOCKED" | "STALE";

function changes(root: string): string[] {
  const paths = (args: string[]) => (git(root, ...args) ?? "").split("\0").filter(Boolean);
  return [...new Set([
    ...paths(["diff", "--no-ext-diff", "--no-renames", "--name-only", "-z"]),
    ...paths(["diff", "--cached", "--no-ext-diff", "--no-renames", "--name-only", "-z"]),
    ...paths(["ls-files", "--others", "--exclude-standard", "-z"]),
  ])].filter((path) => !/^(?:\.agents|\.snow|\.codex|\.git)\//.test(path) && path !== "AGENTS.md");
}

function kind(path: string, root: string): Runner {
  if (path.endsWith("_test.go")) return "go";
  const text = readFileSync(projectPath(root, path), "utf8").slice(0, 256 * 1024);
  if (path.endsWith(".py") && /\bimport unittest\b|\bfrom unittest import\b/.test(text)) return "unittest";
  if (/\.[mc]?js$/.test(path) && /["']node:test["']/.test(text)) return "node";
  return "unsupported";
}

// Resolve test selection using both previous and current SQLite graph snapshots.
// Deleting an import must not erase the old edge before the caller runs tests.
export async function testPlan(root: string, files: string[] = [], regression = false) {
  const changed = [...new Set(files.length ? files.map(scopePath) : changes(root))];
  const preLinked = new Map<string, Set<string>>();

  const prevRo = openReadOnlyCodeDbIfReady(root);
  if (prevRo) {
    try {
      const prevQueries = new GraphQueries(prevRo.db);
      for (const file of changed) {
        const rep = computeImpactReport(prevQueries, root, file);
        const set = new Set<string>();
        for (const t of rep.tests) set.add(t);
        preLinked.set(file, set);
      }
    } finally {
      prevRo.close();
    }
  }

  const syncRes = await openCodeGraph(root).sync();
  const all = new Set<string>();
  const coverage: Selection[] = [];
  const selected = new Set<string>();

  const curRo = openReadOnlyCodeDbIfReady(root);
  try {
    if (curRo) {
      const queries = new GraphQueries(curRo.db);
      for (const f of queries.getAllFiles()) {
        if (isTestFile(f.path)) all.add(f.path);
      }
      if (regression) {
        for (const t of all) selected.add(t);
      }
      for (const file of changed) {
        const linked = new Set<string>(all.has(file) ? [file] : []);
        for (const prevTest of preLinked.get(file) ?? []) {
          if (all.has(prevTest)) linked.add(prevTest);
        }
        for (const t of computeImpactReport(queries, root, file).tests) {
          if (all.has(t)) linked.add(t);
        }
        for (const path of linked) selected.add(path);
        coverage.push({ file, tests: [...linked] });
      }
    }
  } finally {
    curRo?.close();
  }

  const tests = [...selected].sort();
  const runners = tests.map((path) => ({ path, runner: kind(path, root) }));
  return {
    mode: regression ? "regression" : "affected",
    changed,
    tests,
    runners,
    coverage,
    uncovered: coverage.filter((entry) => !entry.tests.length).map((entry) => entry.file),
    warnings: syncRes.warnings,
    fingerprint: syncRes.fingerprint,
  };
}

interface Case { name: string; args: unknown[]; expected?: unknown; throws?: string }
interface Suite { module: string; export: string; cases: Case[] }

// Generate executable tests only from explicitly supplied examples. Strings
// are serialized as data and export names are never interpolated as code.
export function generateTest(root: string, table: string, output = "tests/devloop-regression.test.mjs") {
  const spec: Suite = readData(root, scopePath(table), null);
  if (!spec || typeof spec.module !== "string" || typeof spec.export !== "string" ||
    !/^[A-Za-z_$][\w$]*$/.test(spec.export) || !Array.isArray(spec.cases) ||
    !spec.cases.length || spec.cases.length > 500) throw new Error("Expected module, export and 1–500 explicit cases");
  const target = scopePath(output), source = scopePath(spec.module);
  if (!/\.test\.mjs$/.test(target) || !/\.[mc]?js$/.test(source)) throw new Error("Use a JS module and .test.mjs output");
  evidenceFile(root, source);
  const destination = projectPath(root, target);
  const path = posix.relative(posix.dirname(target), source).split("/").map(encodeURIComponent).join("/");
  const modulePath = path.startsWith("../") ? path : "./" + path;
  for (const row of spec.cases) {
    if (!row || typeof row.name !== "string" || !row.name.trim() || !Array.isArray(row.args) ||
        Object.hasOwn(row, "expected") === Object.hasOwn(row, "throws") ||
        (Object.hasOwn(row, "throws") && (typeof row.throws !== "string" || !row.throws.trim()))) {
      throw new Error("Each case needs name, args and exactly one of expected or throws");
    }
  }
  const sourceText = [
    'import test from "node:test";',
    'import assert from "node:assert/strict";',
    'import * as subject from ' + JSON.stringify(modulePath) + ';',
    '',
    'const run = subject[' + JSON.stringify(spec.export) + '];',
    'assert.equal(typeof run, "function", "Missing exported function");',
    'const cases = JSON.parse(' + JSON.stringify(JSON.stringify(spec.cases)) + ');',
    'for (const example of cases) {',
    '  test(example.name, async () => {',
    '    if (example.throws) await assert.rejects(async () => run(...example.args), { message: example.throws });',
    '    else assert.deepEqual(await run(...example.args), example.expected);',
    '  });',
    '}',
    '',
  ].join("\n");
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, sourceText, { flag: "wx" });
  return { file: target, cases: spec.cases.length, status: "NOT_VERIFIED" };
}

function gate(root: string, runner: Runner, file: string) {
  if (runner === "unsupported") return null;
  if (runner === "node") return { command: process.execPath, cwd: root, args: ["--test", "--test-reporter=tap", "./" + file] };
  if (runner === "go") return { command: "go", cwd: join(root, posix.dirname(file)), args: ["test", "-json", "-count=1", "."] };
  return { command: process.platform === "win32" ? "python" : "python3", cwd: root, args: ["-B", "-m", "unittest", "./" + file] };
}

function passedCount(runner: Runner, output: string) {
  if (runner === "node") return Number(/^# pass (\d+)/m.exec(output)?.[1] ?? 0);
  if (runner === "go") return output.split("\n").filter((line) => line.includes('"Action":"pass"') && line.includes('"Test":')).length;
  const total = Number(/Ran (\d+) tests?\b/.exec(output)?.[1] ?? 0);
  return total - Number(/skipped=(\d+)/.exec(output)?.[1] ?? 0);
}

export async function runSelectedTests(root: string, files: string[], regression: boolean) {
  const plan = await testPlan(root, files, regression);
  const history = ".agents/state/regression.json";
  const prev = readData(root, history, null);
  const suite = createHash("sha256").update(JSON.stringify(plan.tests.map((t) => evidenceFile(root, t)))).digest("hex");
  const checks = [];
  // Inherited node:test workers skip nested tests and exit 0. Start an
  // independent test process and still require an actual non-zero pass count.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const go = new Set<string>();
  for (const { path, runner } of plan.runners) {
    const call = gate(root, runner, path);
    if (runner === "go" && call) {
      if (go.has(call.cwd)) continue;
      go.add(call.cwd);
    }
    if (!call) {
      checks.push({ path, runner, status: "NOT_VERIFIED", reason: "Unsupported test runner. Use task check with the project's reviewed command." });
      continue;
    }
    const result = spawnSync(call.command, call.args, {
      cwd: call.cwd, env, shell: false, encoding: "utf8", timeout: 120000, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
    });
    const count = passedCount(runner, (result.stdout ?? "") + "\n" + (result.stderr ?? ""));
    const status: Status = result.error || result.signal ? "BLOCKED" : result.status !== 0 ? "FAILED" : count > 0 ? "PASSED" : "NOT_VERIFIED";
    checks.push({ path, runner, status, exitCode: result.status, count, problem: result.error?.message ?? result.signal });
  }
  let status: Status = "PASSED";
  if (!checks.length || (!regression && plan.uncovered.length) || checks.some((c) => c.status === "NOT_VERIFIED")) status = "NOT_VERIFIED";
  if (checks.some((c) => c.status === "BLOCKED")) status = "BLOCKED";
  if (checks.some((c) => c.status === "FAILED")) status = "FAILED";
  if ((await openCodeGraph(root).sync()).fingerprint !== plan.fingerprint) status = "STALE";
  const previous = prev?.suite === suite ? { status: prev.status, fingerprint: prev.fingerprint } : null;
  const report = { ...plan, suite, checks, status, previous,
    recovered: previous?.status === "FAILED" && previous.fingerprint !== plan.fingerprint && status === "PASSED" };
  saveData(root, history, report);
  return report;
}

export const testingHelp = [
  "test-plan [project-relative files...] [--project DIR] [--json]",
  "test --affected [files...] | test --regression",
  "test --generate cases.json [--output tests/example.test.mjs]",
  'Example table: {"module":"src/label.js","export":"label","cases":[{"name":"zero","args":[0],"expected":"#0000"}]}',
  "Plan first. Execution runs selected local Node, Go and Python unittest files with normal user permissions.",
].join("\n");

export async function runTesting(argv: string[]) {
  const [action, ...args] = argv;
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    project: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" },
    affected: { type: "boolean" }, regression: { type: "boolean" }, generate: { type: "string" }, output: { type: "string" },
  } });
  if (values.help) return console.log(testingHelp);
  const root = realpathSync(values.project ?? ".");
  let result;
  const mode = [values.affected, values.regression, values.generate].filter(Boolean).length;
  if (action === "test-plan" && !mode) result = await testPlan(root, positionals);
  else if (action === "test" && mode === 1) {
    if (values.generate) result = generateTest(root, values.generate, values.output);
    else {
      result = await runSelectedTests(root, positionals, !!values.regression);
      if (result.status !== "PASSED") process.exitCode = 1;
    }
  } else throw new Error(testingHelp);
  console.log(JSON.stringify(result, null, values.json ? undefined : 2));
  return result;
}
