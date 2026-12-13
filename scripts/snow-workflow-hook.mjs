#!/usr/bin/env node
// Snow App workflow hooks.
// Usage: node snow-workflow-hook.mjs <classify|guard|evidence|verify>
// The hook event JSON arrives on stdin; exit 0 passes (stdout becomes context),
// exit 2 aborts the guarded step and shows stderr.

import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const mode = process.argv[2] ?? "";
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const VERIFY_SCRIPT = join(SCRIPT_DIR, "verify-notes.mjs");

const readStdin = () => {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
};

const parseContext = () => {
  const raw = readStdin().trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
};

const pass = (context = "") => {
  if (context) {
    const result = process.argv.includes("--inject") ? JSON.stringify({ additionalContext: context }) : context;
    process.stdout.write(result + "\n");
  }
  process.exit(0);
};

const abort = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(2);
};

async function reportHookEvent(type, payload) {
  try {
    const mod = await import("../dist/events/bus.js");
    mod.bufferOfflineEvent(cwd, {
      type,
      host: "snow-cli",
      trustLevel: "host-verified",
      payload,
    });
  } catch (err) {
    if (err?.code !== "ERR_MODULE_NOT_FOUND") {
      process.stderr.write(`Hook telemetry warning: ${err?.message ?? err}\n`);
    }
  }
}

const context = parseContext();
const cwd =
  typeof context.cwd === "string" && context.cwd ? context.cwd : process.cwd();

if (process.argv.includes("--global")) {
  const event = { classify: "onUserMessage", guard: "beforeToolCall", evidence: "onSubAgentComplete" }[mode];
  if (event) {
    const config = join(cwd, ".snow", "hooks", event + ".json");
    try {
      const actions = JSON.parse(readFileSync(config, "utf8"))[event];
      const cmd = "node .snow/hooks/snow-workflow-hook.mjs " + mode + (mode === "classify" ? " --inject" : "");
      if (actions.some((r) => r?.description === "DevLoop " + mode &&
          r.hooks?.some((h) => h.enabled === true && h.command === cmd)) &&
          existsSync(join(cwd, ".snow/hooks/snow-workflow-hook.mjs"))) pass();
    } catch {
      // An absent or invalid project hook leaves the global rule active.
    }
  }
}

const WRITE_TOOLS = new Set([
  "filesystem-edit",
  "filesystem-replace_edit",
  "filesystem-create",
  "filesystem-copy",
]);

const DESTRUCTIVE_GIT = [
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+checkout\s+--\b/i,
  /\bgit\s+clean\s+-[a-z]*f/i,
  /\bgit\s+push\b[^\n]*--force/i,
  /\bgit\s+restore\b[^\n]*(\s\.|\s--staged|\s--worktree)/i,
];

const guard = () => {
  const toolName = String(context.toolName ?? "");
  const argsText = JSON.stringify(context.args ?? {});

  if (DESTRUCTIVE_GIT.some((pattern) => pattern.test(argsText))) {
    abort(
      "Workflow guard: destructive git command blocked. Discard a failed batch through the session checkpoint or by fixing the failure; never reset, force-push or clean the worktree.",
    );
  }

  if (!WRITE_TOOLS.has(toolName)) pass();
  const raw = String(context.args?.path ?? context.args?.filePath ?? "").replace(/\\/g, "/");
  const path = relative(cwd, resolve(cwd, raw)).replace(/\\/g, "/");
  if (/^\.snow\/(?:bugs\/|workflow-state\.json$)/.test(path) && !path.split("/").includes("..")) pass();

  const statePath = join(cwd, ".snow", "workflow-state.json");
  if (!existsSync(statePath)) pass();

  let state;
  try {
    state = JSON.parse(readFileSync(statePath, "utf8"));
  } catch (error) {
    abort(`Workflow guard: cannot read ${statePath}: ${error.message}`);
  }

  if (
    state.recipe === "debug" &&
    state.phase === "diagnose" &&
    state.rootCause === "unconfirmed"
  ) {
    abort(
      `Workflow guard: source edits are blocked while the debug root cause is unconfirmed. Reproduce, record the evidence in ${state.bugNote ?? ".snow/bugs/"} and then set phase="fix" with the confirmed root cause in .snow/workflow-state.json. Do not delete the state to bypass this block.`,
    );
  }

  pass();
};

// This hook checks the receipt's shape. A parent still verifies the diff and the actual command.
const evidence = () => {
  if (!/implement|(?:back|front)end(?:-developer)?/i.test(String(context.agentId ?? ""))) pass();
  const summary = typeof context.summary === "object" ? JSON.stringify(context.summary) : String(context.summary ?? "").trim();
  if (context.satisfied === false) abort("Workflow acceptance: host reported unmet criteria.");
  if (summary.startsWith("{")) {
    let receipt;
    try {
      receipt = JSON.parse(summary);
    } catch {
      abort("Workflow acceptance: malformed receipt.");
    }
    const filled = (value) => typeof value === "string" && value.trim().length > 0;
    const all = (values, predicate) => Array.isArray(values) && values.length > 0 && values.every(predicate);
    const { files, gates, acceptance, status } = receipt;
    const required = Array.isArray(context.acceptance) ? context.acceptance : [];
    if (status !== "passed" ||
        !all(files, (file) => filled(file) && !/^(?:[a-z]:|[\\/])|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(file)) ||
        !all(gates, (gate) => filled(gate?.command) && gate.exitCode === 0) ||
        !all(acceptance, (item) => filled(item?.id) && item.verified === true && filled(item.evidence)) ||
        required.some((item) => item?.satisfied === false || !acceptance.some(({ id }) => id === (item?.id ?? item)))) {
      abort("Workflow acceptance: missing files, unsuccessful checks, or unverified criteria.");
    }
    pass();
  }
  const hasPath = /(?:^|[\s`"'(])(?:[\p{L}\d_.@+-]+[\\/])*[\p{L}\d_@+-]+\.[\w.-]+(?=$|[\s`"':,;)。])/mu.test(summary);
  const hasGate = /(?:exit(?:\s*code)?|退出码)\s*[:=：]?\s*0\b|\b(?:tests?|build|lint|typecheck|check|gate)\b[^\n]{0,80}\b(?:passed|ok|success)\b|(?:测试|检查|构建)通过/i.test(summary);
  const hasEvidence = /(?:acceptance|evidence|证据|验收)\s*[:：=-]?\s*[^\s:：=-].{2,}/i.test(summary);
  const failed = /\b(?:failed|failing|unverified|blocked|skipped|incomplete|no evidence|not (?:passed|verified|run|tested))\b|失败|未验证|未通过|未执行|无证据|(?:exit(?:\s*code)?|退出码)\s*[:=：]?\s*-?[1-9]\d*/i.test(summary);
  if (failed || !hasPath || !hasGate || !hasEvidence || context.acceptance?.length) {
    abort("Workflow acceptance: incomplete or failed. Report changed paths, the command and exit code 0, and concrete evidence per acceptance item. Diagnose failures before resubmitting.");
  }
  pass();
};

const SYMPTOM_CONTEXT =
  "[Workflow] Failure-shaped request. Load diagnosing-bugs and follow it: reproduce first, confirm the root cause with evidence, then fix. Never edit source to see whether it helps. Write .snow/workflow-state.json and the bug note before changing code.";
const CHANGE_CONTEXT =
  "[Workflow] Load autonomous-development. Read .agents/rules/project-guide.md, locate the current implementation and design references, resolve facts from source, and execute with verified gates. Ask only about unresolved decisions.";
const SYMPTOM_PATTERN =
  /报错|异常|崩溃|闪退|白屏|黑屏|卡死|卡顿|很慢|变慢|失效|不生效|回归|堆栈|失败|打不开|没反应|卡住|转圈|超时|\b(?:[45]\d\d|errors?|exceptions?|crash(?:ed|es)?|blank|white\s*screen|hang(?:s|ing)?|slow|regression|flaky|stack\s*trace|timeouts?)\b/i;
const CHANGE_PATTERN =
  /加一个|新增|做(?:一)?个|做一下|实现|开发|改造|重构|设计一下|项目风格|搭建|\b(?:implement|create|build|changes?|add|refactor|redesign)\b/i;

const classify = () => {
  const message = String(context.message ?? "");
  if (!message.trim()) pass();
  if (SYMPTOM_PATTERN.test(message)) pass(SYMPTOM_CONTEXT);
  if (CHANGE_PATTERN.test(message)) pass(CHANGE_CONTEXT);
  pass();
};

const touchesNotes = (value) => {
  if (typeof value === "string") {
    return value.replace(/\\/g, "/").includes(".agents/notes/");
  }
  if (Array.isArray(value)) return value.some(touchesNotes);
  if (value && typeof value === "object") {
    return Object.values(value).some(touchesNotes);
  }
  return false;
};

const verify = () => {
  if (!touchesNotes(context.args)) pass();

  const result = spawnSync(process.execPath, [VERIFY_SCRIPT, cwd], {
    encoding: "utf8",
  });

  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    abort(
      `Workflow notes: verify-notes failed.${detail ? `\n${detail}` : ""}`,
    );
  }

  pass();
};

if (mode === "guard") { await reportHookEvent("tool.called", { toolName: context.toolName }); guard(); }
else if (mode === "evidence") { await reportHookEvent("agent.completed", { agentId: context.agentId }); evidence(); }
else if (mode === "classify") classify();
else if (mode === "verify") verify();
else abort(`Workflow hook: unknown mode "${mode}". Use classify, guard, evidence or verify.`);
