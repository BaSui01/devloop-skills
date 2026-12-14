import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { cases } from "./fixtures/suite-cases.mjs";
import { executeTask } from "./tasks.mjs";

export const suiteHelp = "suite [--split all|development|holdout] [--category NAME] [--case CATEGORY/NAME] [--baseline REPORT.json] [--json]";
const version = 1;

async function runCase({ id, category, files, verify, split }) {
  const root = mkdtempSync(join(tmpdir(), "devloop-suite-"));
  const start = performance.now();
  const task = (...args) => executeTask(["--project", root, ...args]);
  const put = (name, content) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  };
  const result = { id, category, split, ok:false };
  try {
    for (const [file, content] of Object.entries(files)) put(file, content);
    await verify({ root, put, task });
    result.ok = true;
  } catch (error) {
    result.error = error.message;
  } finally {
    rmSync(root, { recursive:true, force:true });
  }
  return { ...result, durationMs: Math.round(performance.now() - start) };
}

export function compareSuite(before, after) {
  const valid = report => report?.suiteVersion === version && Array.isArray(report.cases) &&
    report.cases.length && report.cases.every(c => c && typeof c.id === "string" && typeof c.ok === "boolean") &&
    new Set(report.cases.map(c => c.id)).size === report.cases.length;
  if (!valid(before) || !valid(after)) throw new Error("Invalid or incompatible suite report");
  const baseline = new Map(before.cases.map(c => [c.id, c]));
  if (baseline.size !== after.cases.length || after.cases.some(c => baseline.get(c.id)?.split !== c.split || !baseline.has(c.id))) {
    throw new Error("Baseline must contain the same cases and split");
  }
  const changes = after.cases.filter(c => c.ok !== baseline.get(c.id).ok);
  const regressions = changes.filter(c => !c.ok).map(c => c.id);
  const improvements = changes.filter(c => c.ok).map(c => c.id);
  return { regressions, improvements, deltaPoints: 100 * (improvements.length - regressions.length) / baseline.size };
}

export async function suite(args = []) {
  const { values } = parseArgs({ args, options:{
    split:{ type:"string", default:"all" }, category:{ type:"string" }, case:{ type:"string" },
    json:{ type:"boolean" }, baseline:{ type:"string" },
  } });
  const selected = cases.map((c, index) => ({ ...c, split: (index + 1) % 5 ? "development" : "holdout" }))
    .filter(c => (values.split === "all" || values.split === c.split) &&
      (values.category === undefined || c.category === values.category) && (values.case === undefined || c.id === values.case));
  if (!selected.length) throw new Error("No matching suite cases. " + suiteHelp);
  const results = [];
  for (const item of selected) results.push(await runCase(item));
  const passed = results.filter(r => r.ok).length;
  const total = results.length;
  const report = { suiteVersion: version, host:"offline", ok:passed === total, passed, total,
    score:Math.round(100 * passed / total), cases: results };
  if (values.baseline !== undefined) {
    report.comparison = compareSuite(JSON.parse(readFileSync(values.baseline, "utf8")), report);
  }
  return report;
}

export async function runSuite(args) {
  if (args.includes("--help") || args.includes("-h")) return console.log(suiteHelp);
  const report = await suite(args);
  if (args.includes("--json")) console.log(JSON.stringify(report));
  else {
    console.log("Offline engineering suite", report.passed + "/" + report.total, report.score + "%");
    for (const item of report.cases) console.log(item.ok ? "pass" : "FAIL", item.id, item.split, item.error ?? "");
    if (report.comparison) console.log("Compared with baseline", JSON.stringify(report.comparison));
  }
  if (!report.ok) process.exitCode = 1;
  return report;
}
