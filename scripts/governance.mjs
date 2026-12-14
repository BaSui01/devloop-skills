import { realpathSync } from "node:fs";
import { parseArgs } from "node:util";
import { domain, ensureSyncedCodeGraph } from "../dist/knowledge/business.js";
import { health } from "../dist/health.js";
import { git, readData } from "./project-files.mjs";

const policyPath = ".agents/rules/governance.json";
const name = value => typeof value === "string" && /^[\p{L}\p{N}_.-]{1,96}$/u.test(value);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const scalar = value => typeof value === "boolean" || typeof value === "string" || Number.isFinite(value);
const fields = (obj, keys) => record(obj) && Object.keys(obj).every(k => keys.includes(k));

function check(ok, message) {
  if (!ok) throw new Error("Governance: " + message);
}

function policies(root) {
  const config = readData(root, policyPath, { machines: [] });
  check(fields(config, ["machines"]) && Array.isArray(config.machines), "invalid " + policyPath);
  const machines = new Map();
  for (const m of config.machines) {
    check(fields(m, ["id", "states", "initial", "transitions", "invariants"]) && name(m.id) && !machines.has(m.id)
      && Array.isArray(m.states) && m.states.every(name) && new Set(m.states).size === m.states.length
      && m.states.includes(m.initial) && Array.isArray(m.transitions) && Array.isArray(m.invariants), "invalid machine");
    machines.set(m.id, m);
    const seen = new Set();
    for (const t of m.transitions) {
      const key = JSON.stringify([t?.from, t?.action, t?.role]);
      check(fields(t, ["from", "to", "action", "role"]) && m.states.includes(t.from) && m.states.includes(t.to)
        && name(t.action) && name(t.role) && !seen.has(key), "invalid or ambiguous transition");
      seen.add(key);
    }
    const ids = new Set();
    for (const rule of m.invariants) {
      check(fields(rule, ["id", "state", "field", "equals", "sameAs", "min", "max"]) && name(rule.id)
        && !ids.has(rule.id) && name(rule.field) && (rule.state === undefined || m.states.includes(rule.state))
        && ["equals", "sameAs", "min", "max"].filter(k => Object.hasOwn(rule, k)).length === 1
        && (scalar(rule.equals) || name(rule.sameAs) || Number.isFinite(rule.min) || Number.isFinite(rule.max)),
      "invalid invariant");
      ids.add(rule.id);
    }
  }
  return machines;
}

function satisfied(rule, facts) {
  const v = facts[rule.field];
  if (!Object.hasOwn(facts, rule.field) || !scalar(v)) return false;
  if (rule.sameAs) return Object.hasOwn(facts, rule.sameAs) && facts[rule.sameAs] === v;
  if (rule.min !== undefined) return Number.isFinite(v) && v >= rule.min;
  if (rule.max !== undefined) return Number.isFinite(v) && v <= rule.max;
  return v === rule.equals;
}

export function verifyEvents(root, path) {
  const rules = policies(root);
  const events = readData(root, path, null);
  check(Array.isArray(events) && events.length, "expected nonempty JSON event array");
  const states = new Map();
  const failures = [];
  for (const [i, event] of events.entries()) {
    check(fields(event, ["machine", "instance", "from", "to", "action", "role", "facts"])
      && [event.machine, event.instance, event.from, event.to, event.action, event.role].every(name)
      && record(event.facts), "invalid event #" + (i + 1));
    const machine = rules.get(event.machine);
    check(machine, "unknown machine at event #" + (i + 1));
    const key = JSON.stringify([event.machine, event.instance]);
    const failed = [];
    if ((states.get(key) ?? machine.initial) !== event.from) failed.push("stale-state");
    if (!machine.transitions.some(t => t.from === event.from && t.to === event.to
      && t.action === event.action && t.role === event.role)) failed.push("transition-denied");
    for (const rule of machine.invariants) {
      if ((!rule.state || rule.state === event.to) && !satisfied(rule, event.facts)) failed.push("invariant:" + rule.id);
    }
    if (failed.length) failures.push({ event: i + 1, machine: machine.id, failed });
    else states.set(key, event.to);
  }
  return { ok: failures.length === 0, checked: events.length, failures };
}

export function businessGraph(root) {
  const rules = policies(root);
  const model = domain(root);
  const nodes = new Map();
  const edges = [];
  function node(kind, label, machine = "") {
    const id = JSON.stringify([kind, label, machine]);
    if (!nodes.has(id)) nodes.set(id, { id, kind, label, machine });
    return id;
  }
  for (const kind of ["schemas", "states", "permissions", "effects", "routes", "clients", "declarations"]) {
    for (const item of model[kind]) {
      const from = node("source", item.file);
      const to = node(kind, item.name ?? item.method + " " + item.path);
      edges.push({ from, to, relation: "mentions", line: item.line, origin: "scan" });
    }
  }
  for (const m of rules.values()) {
    const state = label => node("state", label, m.id);
    const machine = node("machine", m.id);
    for (const label of m.states) {
      edges.push({ from: machine, to: state(label), relation: m.initial === label ? "initial" : "state", origin: policyPath });
    }
    for (const t of m.transitions) {
      edges.push({ from: state(t.from), to: state(t.to), relation: t.action, role: t.role, origin: policyPath });
    }
    for (const rule of m.invariants) {
      edges.push({ from: rule.state ? state(rule.state) : machine, to: node("invariant", rule.id, m.id),
        relation: "requires", origin: policyPath });
    }
  }
  return { ok: true, nodes: [...nodes.values()], edges, fingerprint: model.fingerprint, warnings: model.warnings };
}

export async function debt(root, { days = 30, record = false } = {}) {
  check(Number.isInteger(days) && days >= 1 && days <= 3650, "days must be 1–3650");
  const previous = readData(root, ".agents/state/health.json", { samples: [] }).samples.filter(s => s.deep);
  const result = await health(root, { deep: true, record });
  const model = domain(root);
  const graphHandle = await ensureSyncedCodeGraph(root, model.fingerprint);
  const history = git(root, "log", "--format=", "--no-merges", "--relative", "--name-only", "-z",
    "--since=" + days + " days ago", "--", ".");
  const touches = new Map();
  for (const file of history?.split("\0") ?? []) touches.set(file, (touches.get(file) ?? 0) + 1);
  const callers = new Map();
  const files = new Set();
  try {
    for (const f of graphHandle.queries.getAllFiles()) files.add(f.path);
    for (const link of graphHandle.queries.getEdgesBetweenFiles()) {
      if (link.sourceFile === link.targetFile) continue;
      if (!callers.has(link.targetFile)) callers.set(link.targetFile, new Set());
      callers.get(link.targetFile).add(link.sourceFile);
    }
  } finally {
    graphHandle.close();
  }
  const groups = new Map();
  const counts = new Map();
  for (const { path, severity, rule } of result.findings) {
    counts.set(rule, (counts.get(rule) ?? 0) + 1);
    if (!files.has(path)) continue;
    if (!groups.has(path)) groups.set(path, { path, errors: 0, warnings: 0, rules: new Set() });
    const row = groups.get(path);
    row[severity === "error" ? "errors" : "warnings"]++;
    row.rules.add(rule);
  }
  const priority = [...groups.values()].map(row => {
    const changes = history === null ? null : touches.get(row.path) ?? 0;
    const consumers = callers.get(row.path)?.size ?? 0;
    const score = row.errors * 10 + row.warnings + Math.min(changes ?? 0, 10) + Math.min(consumers, 10);
    return { ...row, rules: [...row.rules], changes, consumers, score };
  }).sort((a, b) => b.errors - a.errors || b.score - a.score || a.path.localeCompare(b.path));
  const baseline = previous.at(-1);
  const rules = new Set([...counts.keys(), ...Object.keys(baseline?.byRule ?? {})]);
  const delta = baseline ? Object.fromEntries([...rules].map(k => [k, (counts.get(k) ?? 0) - (baseline.byRule?.[k] ?? 0)])) : null;
  return { ok: result.ok, days, gitAvailable: history !== null, priority, errors: result.errors,
    warnings: result.warnings, byRule: Object.fromEntries(counts), delta,
    history: previous.map(({ at, head, errors, warnings, byRule }) => ({ at, head, errors, warnings, byRule })),
    incomplete: graphHandle.warnings, recorded: result.trend };
}

export async function runGovernance(args) {
  const { positionals: [action, ...extra], values } = parseArgs({ args, allowPositionals: true, options: {
    project: { type: "string" }, events: { type: "string" }, days: { type: "string" },
    json: { type: "boolean" }, record: { type: "boolean" }, help: { type: "boolean", short: "h" },
  } });
  if (values.help || !action) return console.log("governance graph | check --events FILE | debt [--days N] [--record] [--project DIR] [--json]");
  check(!extra.length && ["graph", "check", "debt"].includes(action), "use graph, check or debt");
  check(action === "check" ? !!values.events : values.events === undefined, "use --events FILE with check");
  check(action === "debt" || (!values.record && values.days === undefined), "use --days and --record with debt");
  const root = realpathSync(values.project ?? ".");
  const result = action === "graph" ? businessGraph(root) : action === "check" ? verifyEvents(root, values.events)
    : await debt(root, { days: Number(values.days ?? 30), record: values.record });
  console.log(JSON.stringify(result, null, values.json ? 0 : 2));
  if (!result.ok) process.exitCode = 1;
}
