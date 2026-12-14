import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { projectPath, readData, saveData } from "./project-files.mjs";
import { sensitive } from "../dist/knowledge/rank.js";
import { upstreamSkillIds } from "./upstream-skills.mjs";

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
function skillPath(skill) {
  if (typeof skill !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(skill)) throw new Error("Invalid skill ID");
  return "skills/" + skill + "/SKILL.md";
}
function read(root, path) {
  const file = projectPath(root, path);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 256 * 1024) throw new Error("Expected a small regular file");
  const text = readFileSync(file, "utf8");
  if (!text.trim() || text.includes("\0") || text.includes("\uFFFD")) throw new Error("Expected UTF-8 skill text");
  return text;
}
function validate(skill, text) {
  const header = /^---\r?\n([\s\S]+?)\r?\n---\r?\n/.exec(text)?.[1];
  if (header?.match(/^name:\s*["']?([a-z0-9-]+)["']?\s*$/m)?.[1] !== skill ||
    !/^description:[ \t]*\S/m.test(header) || !text.slice(header.length + 10).trim() ||
    Buffer.byteLength(text) > 256 * 1024 || sensitive(text)) {
    throw new Error("Supply valid SKILL.md with matching name, description, body and no credentials");
  }
}

function measure(command, path, input, trial, timeout) {
  const cwd = mkdtempSync(join(tmpdir(), "devloop-experiment-"));
  try {
    const file = join(cwd, path);
    mkdirSync(dirname(file), { recursive:true });
    writeFileSync(file, input, { mode:0o400 });
    const result = spawnSync(command[0], command.slice(1), {
      cwd, env:{ ...process.env, DEVLOOP_INPUT_FILE:file, DEVLOOP_SKILL_FILE:file, DEVLOOP_TRIAL:String(trial) },
      encoding:"utf8", timeout:timeout * 1000, killSignal:"SIGKILL", maxBuffer:1024 * 1024, stdio:["ignore","pipe","pipe"],
    });
    if (result.status !== 0) throw new Error("Evaluator failed or timed out");
    if (read(cwd, path) !== input) throw new Error("Evaluator modified its skill input");
    let value;
    try { value = JSON.parse(result.stdout); } catch { throw new Error("Expected evaluator JSON"); }
    const score = typeof value === "number" ? value : value?.score;
    if (!Number.isFinite(score) || score < 0 || score > 100) throw new Error("Expected a score between 0 and 100");
    const cases = value?.cases ?? [];
    if (!Array.isArray(cases) || cases.length > 500 || cases.some(c =>
      !c || typeof c.id !== "string" || !c.id || typeof c.ok !== "boolean") ||
      new Set(cases.map(c => c.id)).size !== cases.length) throw new Error("Invalid evaluator cases");
    return { score, veto:value?.veto === true || value?.ok === false,
      cases:cases.map(c => ({ id:digest(c.id), ok:c.ok })) };
  } finally {
    rmSync(cwd, { recursive:true, force:true });
  }
}

function paired(before, after) {
  const previous = new Map(before.cases.map(c => [c.id, c.ok]));
  if (previous.size !== after.cases.length || after.cases.some(c => !previous.has(c.id))) {
    throw new Error("Both versions must run the same cases");
  }
  return { tested:after.cases.length, baseline:before.score, candidate:after.score, veto:after.veto,
    regressions:after.cases.filter(c => !c.ok && previous.get(c.id)).map(c => c.id) };
}

export function evaluate(record, options, path = skillPath(record.skill)) {
  const { command } = options;
  const repeat = Number(options.repeat ?? 2);
  const timeout = Number(options.timeout ?? 30);
  if (!Array.isArray(command) || !command[0] || command.some(c => typeof c !== "string")) throw new Error("Supply an explicit evaluator command");
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > 10) throw new Error("Use 1–10 repeats");
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 300) throw new Error("Use timeout 1–300 seconds");
  const pairs = [];
  for (let i = 1; i <= repeat; i++) {
    const run = input => measure(command, path, input, i, timeout);
    const [first, second] = i % 2 ? [run(record.before), run(record.after)] : [run(record.after), run(record.before)];
    pairs.push(i % 2 ? paired(first, second) : paired(second, first));
  }
  const mean = key => pairs.reduce((sum,p) => sum + p[key], 0) / repeat;
  const baseline = mean("baseline");
  const candidate = mean("candidate");
  const eligible = candidate > baseline && pairs.every(p => !p.veto && !p.regressions.length && p.candidate >= p.baseline);
  return { baseline, candidate, pairs, eligible, evaluator:digest(command), at:new Date().toISOString() };
}

function changes(before, after) {
  const a = before.split("\n");
  const b = after.split("\n");
  let line = 0;
  while (line < a.length && a[line] === b[line]) line++;
  while (a.length > line && b.length > line && a.at(-1) === b.at(-1)) { a.pop(); b.pop(); }
  return { line:line + 1, removed:a.slice(line), added:b.slice(line) };
}

export function experiment(root, action, id, options = {}) {
  const proposing = action === "propose";
  const key = proposing ? randomUUID() : id;
  if (!/^[0-9a-f-]{36}$/.test(key)) throw new Error("Supply a proposal ID");
  const ledger = ".agents/state/experiments/" + key + ".json";
  let record;
  function load() {
    const { checksum, ...entry } = readData(root, ledger, {});
    if (entry.id !== key || checksum !== digest(entry)) throw new Error("Unknown or modified proposal");
    return entry;
  }
  function save() { saveData(root, ledger, { ...record, checksum:digest(record) }); }
  if (proposing) {
    if (upstreamSkillIds(root).includes(id)) {
      throw new Error("Skill " + id + " is vendored verbatim from upstream; update it with npm run skills:upstream");
    }
    const before = read(root, skillPath(id));
    const lesson = options.lesson?.trim();
    if (!!lesson === !!options.file) throw new Error("Provide one lesson or candidate file");
    const after = options.file ? read(root, options.file) : options.leading ?
      before.replace(/^(---\r?\n[\s\S]+?\r?\n---\r?\n)/, header => header + lesson + "\n\n") : before.trimEnd() + "\n\n" + lesson + "\n";
    if (before === after) throw new Error("No change");
    record = { id:key, skill:id, before, after, state:"proposed" };
  } else record = load();
  const { skill, before, after } = record;
  const path = skillPath(skill);
  validate(skill, before);
  validate(skill, after);
  const summary = () => ({ id:key, skill, state:record.state, evaluation:record.evaluation });
  if (action === "diff") return { ...summary(), diff:changes(before, after) };
  const rollback = action === "rollback";
  const expected = rollback ? after : before;
  function current() {
    if (read(root, path) !== expected) throw new Error("Skill changed since the proposal. Preserving local edits.");
  }
  // A process may have died between replacing the file and saving the receipt.
  if (options.recover && ((action === "promote" && record.state === "evaluated" && record.evaluation?.eligible) ||
      (rollback && record.state === "promoted")) && read(root,path) === (rollback ? before : after)) {
    record.state = rollback ? "rolled-back" : "promoted";
    save();
    return summary();
  }
  current();
  if (action === "evaluate") {
    if (!["proposed", "evaluated"].includes(record.state)) throw new Error("Proposal closed");
    record.state = "proposed";
    delete record.evaluation;
    save();
    const result = evaluate(record, options);
    current();
    if (digest(load()) !== digest(record)) throw new Error("Proposal changed during evaluation");
    record.evaluation = result;
    record.state = "evaluated";
  } else if (action === "promote" || rollback) {
    if (rollback ? record.state !== "promoted" : record.state !== "evaluated" || !record.evaluation?.eligible) {
      throw new Error("Expected a promoted version for rollback or a verified improvement for promotion");
    }
    const file = projectPath(root, path);
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      writeFileSync(temp, rollback ? before : after, { flag:"wx", mode:lstatSync(file).mode & 0o777 });
      current();
      if (digest(load()) !== digest(record)) throw new Error("Proposal changed");
      renameSync(temp, file);
    } finally { rmSync(temp, { force:true }); }
    record.state = rollback ? "rolled-back" : "promoted";
  } else if (!proposing) throw new Error("Unknown experiment action");
  save();
  return summary();
}

// Compare two supplied files in separate workspaces. Only the explicitly
// supplied evaluator can run a build, install dependencies or access a service.
export function research(root, baseline, options) {
  const allowed = /^(?:package\.json|go\.mod|pom\.xml|requirements\.txt|pyproject\.toml|Cargo\.toml|[a-zA-Z0-9_-]+\.(?:json|yaml|toml))$/;
  const name=baseline?.split("/").at(-1);
  if (!allowed.test(name) || !options.file) throw new Error("Supply a manifest and --file candidate");
  const before=read(root,baseline);
  const after=read(root,options.file);
  if (before===after || sensitive(before) || sensitive(after)) throw new Error("Expected distinct inputs without credentials");
  const evaluation=evaluate({before,after},options,name);
  if (read(root,baseline)!==before || read(root,options.file)!==after) throw new Error("Research input changed");
  const report={id:randomUUID(),input:name,baseline:digest(before),candidate:digest(after),evaluation};
  saveData(root,".agents/state/research/"+report.id+".json",report);
  return report;
}
