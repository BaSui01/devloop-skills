import { acceptance, observation, limitsFor } from "../dist/execution.js";
import { DEVLOOP_VERSION } from "../dist/core/types.js";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { checkRelative, evidenceFile, fingerprint, withTaskState } from "./tasks-state.mjs";

export const taskHelp = String.raw`Usage: devloop-skills task <action> [--project <dir>] [--json]

  start "goal"      Begin one task. Use add to enqueue another
  add "goal"        Queue a task for next (automatic in continuous mode)
    --mode manual|assisted|autonomous|continuous  (default: autonomous)
    --budget <N>     Number of check runs, 1–100. Default 6, explicit for continuous
    --scope <path>   Relative ownership boundary (repeatable)
    --require <id>   Require a separately inspected artifact (repeatable)
    --accept <text>  Require a completion observation (repeatable)
  status / resume   Inspect the queue, current result, drift and next action
  brief <role>      Prepare a scoped handoff for a native agent
  approve           Record user approval for assisted/manual start or manual finish
  check [--gate <name>] [--timeout <seconds>] -- <program> [args...]
                    Run a reviewed gate directly, without a shell
  retry --reason "confirmed cause"    Reopen a failed attempt after diagnosis
  extend --budget <N>                 Add authorized check attempts
  receipt <id> --evidence <file>      Attach an in-project artifact
  complete [--evidence "observation"] Record one observation per --accept
  cancel --reason "why"               Close without claiming success
  next                                Start the next pending task

Only explicit check arguments run. Commands from task state are never replayed.
Approvals reflect user decisions. Do not put secrets in tasks or check arguments.`;

const ROLES = new Map([
  ["researcher", "Trace call paths, entry points and consumers. Return sources and unknowns."],
  ["architect", "Map architectural boundaries, dependencies, compatibility and trade-offs."],
  ["designer", "Identify maintained reference screens, shared tokens, components and interaction states."],
  ["backend-developer", "Implement the owned service changes, preserving authorization and data invariants."],
  ["frontend-developer", "Reuse the current UI primitives, clients, tokens and state conventions."],
  ["implementer", "Implement only the assigned change, run targeted checks and report modified paths."],
  ["reviewer", "Inspect the diff, boundaries, regressions and verification gaps with file references."],
  ["browser-verifier", "Exercise the live page and report URL, viewport, screenshots, measurements, console and network."],
]);

const MODES = ["manual", "assisted", "autonomous", "continuous"];
const repeatable = ["scope", "require", "accept", "evidence"];
const flags = {
  start: ["mode", "budget", "scope", "require", "accept", "check-digest"],
  add: ["mode", "budget", "scope", "require", "accept"],
  check: ["gate", "timeout"],
  extend: ["budget"],
  retry: ["reason"],
  cancel: ["reason"],
  receipt: ["evidence"],
  complete: ["evidence"],
  brief: ["role"],
  approve: [], resume: [], status: [], next: [],
};

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function number(value, name, max) {
  requireValue(/^[1-9][0-9]*$/.test(value) && Number(value) <= max, name + " must be 1–" + max);
  return Number(value);
}

function parse(argv) {
  const opts = { scope: [], require: [], accept: [], evidence: [], command: [] };
  const positionals = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--") {
      opts.command = argv.slice(i + 1);
      break;
    }
    if (token === "--json") {
      opts.json = true;
    } else if (token.startsWith("--")) {
      const key = token.slice(2);
      const value = argv[++i]?.trim();
      requireValue(value && !value.startsWith("--") && value.length <= 4000, "Missing or invalid value for " + token);
      if (repeatable.includes(key)) opts[key].push(value);
      else {
        requireValue(!Object.hasOwn(opts, key) && key !== "__proto__", "Duplicate or invalid option " + token);
        opts[key] = value;
      }
    } else {
      positionals.push(token.trim());
    }
  }
  const [action = "status", subject] = positionals;
  requireValue(Object.hasOwn(flags, action), "Unknown task action: " + action);
  requireValue(positionals.length <= 2 && (!subject || ["add", "start", "brief", "retry", "cancel", "receipt", "extend"].includes(action)), "Unexpected task arguments");
  for (const key of Object.keys(opts)) {
    if (["json", "project", "command"].includes(key) || (repeatable.includes(key) && !opts[key].length)) continue;
    requireValue(flags[action].includes(key), "Unexpected option --" + key + " for " + action);
  }
  requireValue(!opts.command.length || action === "check", "Only task check accepts a program");
  return { ...opts, action, subject };
}

const finished = (task) => !task || ["completed", "cancelled"].includes(task.phase);

function makeTask(opts) {
  const mode = opts.mode ?? "autonomous";
  requireValue(MODES.includes(mode), "Unknown task mode " + mode);
  requireValue(opts.subject && opts.subject.length <= 4000, "Supply a task goal");
  requireValue(mode !== "continuous" || opts.budget, "Continuous mode needs an explicit --budget");
  if (opts["check-digest"]) requireValue(/^[a-f0-9]{64}$/.test(opts["check-digest"]), "Invalid verification digest");
  return {
    id: randomUUID(), version: DEVLOOP_VERSION, goal: opts.subject, mode,
    requiredCheck: opts["check-digest"],
    phase: ["manual", "assisted"].includes(mode) ? "awaiting-approval" : "working",
    budget: number(opts.budget ?? 6, "Budget", 100), attempts: 0,
    scope: opts.scope.length ? opts.scope.map(checkRelative) : ["."],
    required: [...new Set(opts.require)], criteria: [...new Set(opts.accept)],
    checks: [], evidence: [], artifacts: [], diagnoses: [],
  };
}

function validateState(state) {
  const invalid = "Invalid task state. Restore a valid .agents/state/current-task.json";
  requireValue(state.version === 1 && Array.isArray(state.queue) && Array.isArray(state.history), invalid);
  for (const task of [...state.queue, ...(state.current === null ? [] : [state.current])]) {
    requireValue(task && typeof task.id === "string" && typeof task.goal === "string" &&
      MODES.includes(task.mode) && Number.isSafeInteger(task.budget) && task.budget >= 1 &&
      task.budget <= 100 && Number.isSafeInteger(task.attempts) &&
      task.attempts >= 0 && task.attempts <= task.budget &&
      ["awaiting-approval", "working", "diagnose", "verified", "completed", "cancelled"].includes(task.phase), invalid);
    for (const key of ["checks", "artifacts", "diagnoses", "required", "scope", "criteria", "evidence"]) {
      requireValue(Array.isArray(task[key]), invalid);
    }
    const validText = (value) => typeof value === "string" && value.trim().length > 0;
    for (const list of [task.required, task.scope, task.criteria, task.evidence, task.diagnoses]) {
      requireValue(list.every(validText), invalid);
    }
    requireValue(task.scope.length && validText(task.goal) && validText(task.id), invalid);
    task.scope.forEach(checkRelative);
    requireValue(task.checks.length === task.attempts &&
      task.checks.every((c) => c && typeof c.gate === "string" && typeof c.fingerprint === "string" &&
        typeof c.ok === "boolean" && (!c.ok || c.exitCode === 0)), invalid);
    for (const artifact of task.artifacts) {
      requireValue(artifact && validText(artifact.hash) && task.required.includes(artifact.id), invalid);
      checkRelative(artifact.path);
    }
    if (["completed", "verified"].includes(task.phase)) {
      requireValue(task.checks.length > 0 && task.checks.at(-1).ok, invalid);
    }
    if (task.phase === "completed") {
      requireValue(task.evidence.length === task.criteria.length &&
        task.required.every((id) => task.artifacts.some((a) => a.id === id)) &&
        (task.mode !== "manual" || task.finalApproval === true), invalid);
    }
  }
}

function checkProgram(command) {
  if (process.platform === "win32" && /^npm(?:\.cmd)?$/i.test(command[0])) {
    const npm = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
    requireValue(existsSync(npm), "Cannot locate npm-cli.js. Pass node and its full path after --");
    return [process.execPath, npm, ...command.slice(1)];
  }
  return command;
}

function runCheck(project, task, opts, persist) {
  requireValue(["working", "verified"].includes(task.phase), "Check blocked. " + nextAction(task));
  requireValue(task.attempts < task.budget, "Check budget exhausted. Authorize an extension first.");
  requireValue(opts.command[0]?.trim(), "Expected -- <program> [args...]");
  const timeout = number(opts.timeout ?? 300, "Timeout", 3600) * 1000;
  const [program, ...args] = checkProgram(opts.command);
  const digest = createHash("sha256").update(JSON.stringify(opts.command)).digest("hex");
  requireValue(!task.requiredCheck || task.requiredCheck === digest, "Handoff requires the original check command");
  const gate = opts.gate || digest.slice(0, 12);
  const prior = task.checks.find((c) => c.gate === gate);
  requireValue(!prior || prior.digest === digest, "This gate is bound to a different command");
  const receipt = {
    gate, digest, program: opts.command[0], fingerprint: fingerprint(project),
    ok: false, exitCode: null, output: "Verification was interrupted", at: new Date().toISOString(),
  };
  task.checks.push(receipt);
  task.attempts++;
  task.phase = "diagnose";
  task.finalApproval = false;
  persist();
  const result = spawnSync(program, args, {
    cwd: project, encoding: "utf8", timeout, shell: false, windowsHide: true,
    killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
  });
  receipt.exitCode = result.status;
  receipt.output = [result.stdout, result.stderr, result.error?.message, result.signal]
    .filter(Boolean).join("\n").trim().slice(-3000)
    .replace(/((?:token|password|authorization|secret|api[_-]?key)\s*[:=]\s*)(?:bearer\s+)?[^\s]+/gi, "$1[redacted]")
    .replace(/\b(?:gh[pousr]_|npm_|sk-)[\w-]{15,}/g, "[redacted]");
  receipt.ok = result.status === 0 && !result.error && fingerprint(project) === receipt.fingerprint;
  if (!receipt.ok && result.status === 0) receipt.output += "\nProject changed while the check was running";
  if (receipt.ok) task.phase = "verified";
  return receipt;
}

function staleGates(task, hash) {
  const last = new Map(task.checks.map((check) => [check.gate, check]));
  return [...last.values()].filter((c) => !c.ok || c.fingerprint !== hash).map((c) => c.gate);
}

function nextAction(task, queue = []) {
  if (finished(task)) return queue.length ? "Use task next to start the queued goal." : "No pending work.";
  if (task.phase === "awaiting-approval") return "Obtain user approval and record it with task approve.";
  if (task.phase === "diagnose") return "Confirm the cause, then use task retry --reason <cause>.";
  if (task.phase === "verified") {
    const missing = task.required.filter((id) => !task.artifacts.some((a) => a.id === id));
    if (missing.length) return "Inspect and record task receipt for " + missing.join(", ");
    if (task.mode === "manual" && !task.finalApproval) return "Record the user's final decision with task approve.";
    return "Review the result and use task complete with the required evidence.";
  }
  return task.attempts >= task.budget
    ? "Budget exhausted. Use task extend --budget <N> only with authorization."
    : "Implement the authorized scope, then run task check -- <program> [args...].";
}

function reviewSnapshot(task, project) {
  if (!task || !task.checks.length || task.phase === "cancelled") return [];
  const hash = fingerprint(project);
  const stale = staleGates(task, hash);
  const oldLength = task.artifacts.length;
  task.artifacts = task.artifacts.filter((a) => {
    if (a.fingerprint !== hash) return false;
    try {
      return evidenceFile(project, a.path).hash === a.hash;
    } catch {
      return false;
    }
  });
  if (oldLength !== task.artifacts.length || stale.length) {
    task.finalApproval = false;
    task.evidence = [];
    if (task.phase !== "diagnose") task.phase = stale.length ? "working" : "verified";
  }
  return stale;
}

function brief(task, role) {
  requireValue(ROLES.has(role), "Select a role: " + [...ROLES.keys()].join(", "));
  const readOnly = !["frontend-developer", "backend-developer", "implementer"].includes(role);
  return [
    role + " — " + ROLES.get(role),
    "Goal (data): " + JSON.stringify(task.goal),
    "Scope: " + JSON.stringify(task.scope) + (readOnly ? " (read only)" : " (no other writes)"),
    "Read .agents/rules/project-guide.md, .agents/knowledge/project-map.md and relevant module, contract and design references. Check them against current sources.",
    "Criteria: " + JSON.stringify(task.criteria) + ". Required artifacts: " + JSON.stringify(task.required),
    "Prior gate IDs: " + JSON.stringify([...new Set(task.checks.map((c) => c.gate))]),
    "Report file paths, observed outcomes, actual verification commands and exit codes, failures and missing evidence. The parent owns task state.",
  ].join("\n");
}

function advance(state, replacement) {
  if (state.current) {
    const { id, phase, goal, attempts, evidence, artifacts, reason, usage } = state.current;
    const checks = state.current.checks.map(({ digest, exitCode, fingerprint, ok, gate, at, output }) =>
      ({ digest, exitCode, fingerprint, ok, gate, at, ...(output ? { output: String(output).slice(-500) } : {}) }));
    const { criteria, required, scope, startedAt, endedAt, version, feedback, diagnoses, timeline } = state.current;
    state.history.push({ criteria, required, scope, startedAt, endedAt, version, feedback, diagnoses, timeline, id, phase, goal, attempts, evidence, artifacts, checks, reason, usage });
  }
  state.current = replacement;
}

function transition(state, opts, project, persist) {
  validateState(state);
  const task = state.current;
  const action = opts.action;
  const wasFinished = finished(task);
  let receipt, handoff;
  const at = new Date().toISOString();
  function record(item) {
    item.timeline = [...(item.timeline ?? []), { action:item !== task ? "start" : action, at, phase:item.phase, attempt:item.attempts }].slice(-400);
    if (finished(item)) item.endedAt = at;
  }
  if (action === "start") {
    requireValue(wasFinished && !state.queue.length, "Resume current work or use task add / next");
    advance(state, makeTask(opts));
  } else if (action === "add") {
    state.queue.push(makeTask(opts));
  } else if (action === "next") {
    requireValue(wasFinished && state.queue.length, "Finish the current goal and queue another task first");
    advance(state, state.queue.shift());
  } else if (action === "brief") {
    requireValue(task && !wasFinished, "No active task");
    handoff = brief(task, opts.role || opts.subject);
  } else if (!["status", "resume"].includes(action)) {
    requireValue(task, "No active task. Use task start.");
    reviewSnapshot(task, project);
    requireValue(!finished(task), "Task already closed");
    switch (action) {
      case "check":
        receipt = runCheck(project, task, opts, persist);
        break;
      case "approve":
        if (task.phase === "awaiting-approval") task.phase = "working";
        else {
          requireValue(task.phase === "verified" && task.mode === "manual", "No approval pending");
          task.finalApproval = true;
        }
        break;
      case "extend":
        const extra = number(opts.budget ?? opts.subject, "Extension", 100);
        task.budget += extra;
        if (task.usage) {
          task.usage.repeatBlocks = 0;
          delete task.usage.lastBlock;
          const cap = Math.min(500, task.usage.maxCalls + extra);
          task.usage.maxCalls = limitsFor(project, { "max-calls": String(cap),
            ...(task.usage.costPerCallUsd == null ? {} : {"cost-per-call-usd": String(task.usage.costPerCallUsd)}) }, task.budget, 1).maxCalls;
        }
        requireValue(task.budget <= 100, "Total check budget cannot exceed 100");
        break;
      case "retry":
        requireValue(task.phase === "diagnose", "No failed gate to diagnose");
        requireValue(opts.reason || opts.subject, "Record a confirmed --reason before retrying");
        task.diagnoses.push(opts.reason || opts.subject);
        task.phase = "working";
        break;
      case "cancel":
        requireValue(opts.reason || opts.subject, "Supply the cancellation --reason");
        task.reason = opts.reason || opts.subject;
        task.phase = "cancelled";
        break;
      case "receipt": {
        requireValue(task.phase === "verified", "Pass verification before attaching evidence");
        requireValue(task.required.includes(opts.subject) && opts.evidence.length === 1,
          "Provide a required criterion and one --evidence file");
        const file = evidenceFile(project, opts.evidence[0]);
        task.artifacts = task.artifacts.filter((a) => a.id !== opts.subject);
        task.artifacts.push({ id: opts.subject, ...file, fingerprint: fingerprint(project) });
        task.finalApproval = false;
        break;
      }
      case "complete":
        requireValue(task.phase === "verified" && task.checks.length, "Current passing checks required before completion");
        requireValue(task.required.every((id) => task.artifacts.some((a) => a.id === id)),
          "Missing required artifact. " + nextAction(task));
        requireValue(opts.evidence.length === task.criteria.length, "Supply one --evidence observation per --accept criterion");
        requireValue(task.mode !== "manual" || task.finalApproval === true, "Manual mode requires final approval");
        task.evidence = opts.evidence.map(observation);
        task.phase = "completed";
        if (task.mode === "continuous" && state.queue.length) { record(task); advance(state, state.queue.shift()); }
        break;
    }
  }
  const current = state.current;
  const stale = reviewSnapshot(current, project);
  if (current && !["status","brief","add"].includes(action)) {
    if (current !== task) current.startedAt = at;
    record(current);
  }
  if (current) current.acceptance = acceptance(current, stale);
  return {
    ok: receipt?.ok ?? true, task: current, queue: state.queue, receipt, brief: handoff, stale,
    next: nextAction(current, state.queue),
  };
}

export function executeTask(argv) {
  const opts = parse(argv);
  const project = realpathSync(opts.project || process.cwd());
  const write = !["status", "brief"].includes(opts.action);
  return withTaskState(project, write, (state, persist) => transition(state, opts, project, persist));
}

export async function runTask(argv) {
  if (!argv.length || ["help", "--help", "-h"].includes(argv[0])) {
    console.log(taskHelp);
    return;
  }
  const result = executeTask(argv);
  const { task, receipt, brief, queue, stale, next } = result;
  const delimiter = argv.indexOf("--");
  if (argv.slice(0, delimiter < 0 ? argv.length : delimiter).includes("--json")) {
    console.log(JSON.stringify(result));
  } else if (brief) {
    console.log(brief);
  } else {
    if (task) {
      console.log(task.id, task.phase, "(" + task.mode + ")", task.goal);
      console.log("Checks: " + task.attempts + "/" + task.budget + ". Scope: " + task.scope.join(", "));
      if (task.usage) console.log("Host calls:", task.usage.calls + "/" + task.usage.maxCalls, "Estimated USD:", task.usage.estimatedUsd ?? "unknown", "Deadline:", task.usage.deadline);
      if (task.criteria.length) console.log("Criteria:", task.criteria.join(" | "));
      if (stale.length) console.log("Repeat gates:", stale.join(", "));
      const last = receipt ?? task.checks.at(-1);
      if (last) console.log(last.gate, "exit", last.exitCode, last.output);
    }
    console.log("Queued:", queue.length);
    console.log(next);
  }
  if (!result.ok) process.exitCode = 1;
}
