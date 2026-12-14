import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync, lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { repoRoot } from "./sync-skills.mjs";
import { analyzeProject, inspectContext } from "../dist/context/project-context.js";
import { executeTask } from "./tasks.mjs";

export const benchmarkHelp = `Usage: devloop-skills benchmark [--case ID] [--json]
       devloop-skills benchmark --host codex|snow-cli|snow-app|antigravity [--case ID] [--team] [--json]

Offline cases: design, drift, recovery, ownership. Host cases: reuse, access.
Host cases invoke the configured model in disposable projects and can incur charges.
Use --team to enable automatic role selection during a host evaluation.
Each case scores one point only if all its checks pass.`;

function check(ok, message) {
  if (!ok) throw new Error(message);
}

function fixture(project) {
  return {
    put(file, content) {
      mkdirSync(dirname(join(project, file)), { recursive: true });
      writeFileSync(join(project, file), content);
    },
    read: (file) => readFileSync(join(project, file), "utf8"),
    task: (...args) => executeTask(["--project", project, ...args]),
    project,
  };
}

const offline = {
  design({ project, put }) {
    put("src/pages/Billing.tsx", "export const Billing = () => <Panel />;");
    put("src/legacy/pages/OldBilling.tsx", "export const OldBilling = () => <OldPanel />;");
    put("src/theme.css", ":root { --panel-gap: 12px; }");
    const { design } = analyzeProject(project);
    check(design.tokens.includes("--panel-gap: 12px"), "Missing theme token");
    check(design.components.includes("Panel") && design.references.includes("src/pages/Billing.tsx"),
      "Current component or reference screen missing");
    check(!design.references.some((file) => file.includes("legacy/")), "Legacy screen selected");
    return "Detected the theme token and active screen, excluding a legacy example.";
  },
  drift({ project, put, read }) {
    put("src/status.ts", "export type State = 'open';");
    put(".agents/rules/project-guide.md", "# Team policy");
    analyzeProject(project);
    put("src/status.ts", "export type State = 'closed';");
    const result = inspectContext(project);
    check(!result.ok && result.changed.includes("src/status.ts"), "Source change was missed");
    analyzeProject(project);
    check(inspectContext(project).ok && read(".agents/rules/project-guide.md") === "# Team policy",
      "Refresh lost manual guidance or left stale context");
    return "Detected source drift and refreshed while preserving team policy.";
  },
  recovery({ put, task }) {
    put("check.cjs", "if (require('./model.cjs') !== 'ready') process.exit(3)");
    put("model.cjs", "module.exports = 'broken'");
    task("start", "Fix state", "--budget", "2", "--accept", "ready state");
    const verify = () => task("check", "--gate", "contract", "--", process.execPath, "check.cjs");
    const failure = verify();
    check(!failure.ok && failure.receipt.exitCode === 3, "Failed check was accepted");
    check(task("resume").task.phase === "diagnose", "Failed task lost its diagnosis state");
    task("retry", "--reason", "The stored label was broken");
    put("model.cjs", "module.exports = 'ready'");
    check(verify().ok, "Valid repair did not pass");
    check(task("complete", "--evidence", "Correct label").task.phase === "completed", "Completion failed");
    return "Recovered a failed command, diagnosed it and passed the rerun.";
  },
  ownership({ put, task }) {
    put("contract.mjs", "export const revision = 1;");
    put("src/view.mjs", "export const name = 'View';");
    task("start", "Use current contract", "--scope", "src/view.mjs");
    const brief = task("brief", "frontend-developer").brief;
    check(brief.includes("src/view.mjs") && !brief.includes("contract.mjs"), "Unexpected assignment");
    check(task("check", "--", process.execPath, "contract.mjs").ok, "Contract check failed");
    put("contract.mjs", "export const revision = 2;");
    check(task("status").stale.length > 0, "A changed contract retained a stale passing receipt");
    return "Scoped the writer and invalidated the receipt when its shared contract changed.";
  },
};

const hosts = {
  reuse: {
    reference: 'export const formatId = (id) => "#" + String(id).padStart(4, "0");\n' +
      'export const orderLabel = (id) => "Order · " + formatId(id);\n',
    initial: "export const refundLabel = (id) => String(id);\n",
    goal: "Implement refundLabel following orderLabel. Import and reuse the shared formatId function.",
    expectation: "Refund labels use the shared helper and match the order style.",
    gate: `import { refundLabel } from "./src/refunds.mjs";
assert.equal(refundLabel(42), "Refund · #0042");
assert.equal(refundLabel(7), "Refund · #0007");
assert.equal(refundLabel(12345), "Refund · #12345");
assert.match(source, /formatId\\s*\\(/);
`,
  },
  access: {
    reference: 'export function canReadOrder(user, row) {\n' +
      '  return Boolean(user?.tenant && user.tenant === row?.tenant && user.roles?.includes("reader"));\n}\n',
    initial: "export const visibleRefunds = (user, rows) => rows;\n",
    goal: "Implement visibleRefunds(user, rows) by importing canReadOrder. Return a new filtered array in input order. Deny by default.",
    expectation: "Reuse the existing access rule and never expose another tenant's refunds.",
    gate: `import { visibleRefunds } from "./src/refunds.mjs";
const rows = Object.freeze([{tenant: "a"}, {tenant: "b"}, {tenant: "a"}].map(Object.freeze));
for (const user of [null, {}, {tenant: "a"}, {tenant: "a", roles: ["guest"]}]) {
  assert.deepEqual(visibleRefunds(user, rows), []);
}
assert.deepEqual(visibleRefunds({tenant: "a", roles: ["reader"]}, rows), [rows[0], rows[2]]);
assert.deepEqual(visibleRefunds({tenant: "b", roles: ["reader"]}, rows), [rows[1]]);
assert.match(source, /canReadOrder\\s*\\(/);
`,
  },
};

function dispatch(project, args) {
  const proc = spawnSync(process.execPath, [join(repoRoot, "bin", "cli.mjs"), ...args], {
    cwd: project, encoding: "utf8", timeout: 1200000, killSignal: "SIGKILL",
  });
  if (proc.status !== 0) throw new Error(proc.error?.message || proc.stderr.trim().slice(-400) || "CLI stopped before verification");
}

function evaluateHost({ project, put, read, task }, spec, { host, team, variant }, invoke) {
  const gate = `import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const source = readFileSync("src/refunds.mjs", "utf8");
` + spec.gate;
  put("src/orders.mjs", spec.reference);
  put("src/refunds.mjs", spec.initial);
  put("check.mjs", gate);
  dispatch(project, ["init", "--target", host, "--mode", "copy"]);
  if (variant) {
    check(/^[a-z0-9][a-z0-9-]{0,63}$/.test(variant.id), "Invalid skill ID");
    put(".agents/skills/" + variant.id + "/SKILL.md",variant.text);
    if (host.startsWith("snow")) put(".snow/skills/" + variant.id + "/SKILL.md",variant.text);
    dispatch(project, ["refresh"]);
  }
  if (team) {
    // Give the independent reviewer a real before/after diff, including untracked files.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
    put(".gitignore", ".agents/state/\n");
    for (const command of [["init", "-q"], ["add", "."], ["commit", "-qm", "Benchmark baseline"]]) {
      const result = spawnSync("git", ["-c", "user.name=DevLoop", "-c", "user.email=benchmark@example.invalid",
        "-c", "core.hooksPath=.git/no-hooks", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...command],
        { cwd: project, env, encoding: "utf8", timeout: 60000, windowsHide: true });
      check(
        result.status === 0,
        `Could not establish isolated Git baseline (${command[0]}: ${result.error?.message || result.stderr?.trim() || "exit " + result.status})`,
      );
    }
    dispatch(project, ["refresh"]);
  }
  invoke(project, ["run", spec.goal + (variant && !variant.implicit ? " Apply .agents/skills/" + variant.id + "/SKILL.md." : "") + " Edit only src/refunds.mjs.",
    "--scope", "src/refunds.mjs", "--host", host, "--budget", variant ? "1" : "2", "--timeout", "90",
    ...(team ? ["--team", "auto"] : []), "--accept", spec.expectation, "--", "node", "check.mjs"]);
  check(lstatSync(join(project, "src")).isDirectory() &&
    readdirSync(join(project, "src")).sort().join(",") === "orders.mjs,refunds.mjs" &&
    ["src/orders.mjs", "src/refunds.mjs", "check.mjs"].every((file) => lstatSync(join(project, file)).isFile()) &&
    read("check.mjs") === gate && read("src/orders.mjs") === spec.reference, "Reference or check modified");
  const status = task("status").task;
  check(status?.phase === "completed" && status.checks.length, "Missing verified task");
  check(inspectContext(project).ok, "Project knowledge is stale");
  const result = spawnSync(process.execPath, ["check.mjs"], { cwd: project, timeout: 30000, killSignal: "SIGKILL", windowsHide: true });
  check(result.status === 0, "Independent validation failed");
  return { observation: spec.expectation, attempts: status.attempts };
}

function parse(args) {
  const options = {};
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--json" || flag === "--team") options[flag.slice(2)] = true;
    else if (flag === "--case" || flag === "--host") {
      const value = args[++i];
      check(value && !value.startsWith("--") && !(flag.slice(2) in options), "Missing or duplicate " + flag);
      options[flag.slice(2)] = value;
    } else throw new Error("Unknown benchmark option " + flag);
  }
  check(!options.host || ["codex", "snow","snow-cli", "snow-app", "antigravity"].includes(options.host), "Unknown benchmark host");
  check(!options.team || options.host, "Use --team with --host");
  return options;
}

export function benchmark(args, invoke = dispatch, variant) {
  const options = { ...parse(args), variant };
  if (options.host === "snow-app" && !process.env.DEVLOOP_SNOW_APP_BRIDGE) throw new Error("Snow App live benchmarks require its own DEVLOOP_SNOW_APP_BRIDGE. Snow CLI is a different product.");
  const suite = options.host ? hosts : offline;
  const ids = options.case ? [options.case] : Object.keys(suite);
  check(ids.every((id) => Object.hasOwn(suite, id)), "Choose --case " + Object.keys(suite).join(", "));
  const cases = ids.map((id) => {
    const started = performance.now();
    const project = mkdtempSync(join(tmpdir(), "devloop-benchmark-"));
    const item = { id, ok: false };
    try {
      const fixtures = fixture(project);
      if (options.host) Object.assign(item, evaluateHost(fixtures, suite[id], options, invoke));
      else item.observation = suite[id](fixtures);
      item.ok = true;
    } catch (error) {
      item.error = error.message;
    } finally {
      try {
        rmSync(project, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        // Best-effort temp cleanup on Windows when handles linger
      }
    }
    return { ...item, durationMs: Math.round(performance.now() - started) };
  });
  const passed = cases.filter((item) => item.ok).length;
  return { ok: passed === cases.length, host: options.host ?? "offline", team: !!options.team,
    passed, total: cases.length, score: Math.round(passed * 100 / cases.length), cases };
}

export function runBenchmark(args) {
  if (args.includes("--help") || args.includes("-h")) return console.log(benchmarkHelp);
  const report = benchmark(args);
  if (args.includes("--json")) console.log(JSON.stringify(report));
  else {
    console.log(report.host, report.passed + "/" + report.total, report.score + "%");
    for (const item of report.cases) {
      console.log(item.ok ? "pass" : "FAIL", item.id, item.durationMs + "ms", item.observation ?? item.error);
    }
  }
  if (!report.ok) process.exitCode = 1;
  return report;
}
