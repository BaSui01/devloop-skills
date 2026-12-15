#!/usr/bin/env node
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const strict = args.includes("--strict") || process.env.DEVLOOP_STRICT_HOOK === "1";
const agyNativeFlag = args.includes("--agy");
const modeArg = args.find((a) => !a.startsWith("-")) ?? "stop";

function readStdinJson() {
  try {
    if (process.stdin.isTTY) return {};
    const raw = readFileSync(0, "utf8").trim();
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

const context = readStdinJson();
const isNativeAgy = agyNativeFlag || typeof context.hookEventName === "string";
const cwd =
  typeof context.cwd === "string" && context.cwd
    ? context.cwd
    : Array.isArray(context.workspacePaths) && typeof context.workspacePaths[0] === "string" && context.workspacePaths[0]
      ? context.workspacePaths[0]
      : process.cwd();

const WRITE_TOOLS = new Set([
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
  "write_file",
  "edit_file",
]);

function extractTargetPath(toolArgs) {
  if (!toolArgs || typeof toolArgs !== "object") return "";
  for (const key of ["TargetFile", "AbsolutePath", "Path", "path", "filePath", "file_path", "targetPath"]) {
    if (typeof toolArgs[key] === "string" && toolArgs[key].trim()) return toolArgs[key].trim();
  }
  return "";
}

async function run() {
  let guardMod = null;
  try {
    guardMod = await import("../dist/governance/workflow-guard.js");
  } catch {
    // Fallback if dist is not built yet
  }

  const event = typeof context.hookEventName === "string" ? context.hookEventName : "";
  const effectiveMode =
    event === "PreInvocation" || event === "SessionStart"
      ? "classify"
      : event === "PreToolUse"
        ? "guard"
        : event === "Stop"
          ? "stop"
          : modeArg;

  if (effectiveMode === "classify") {
    if (isNativeAgy && Number(context.invocationNum ?? 0) > 0) {
      process.stdout.write("{}\n");
      process.exit(0);
    }
    const msg = String(context.lastUserInput ?? context.message ?? "");
    if (!guardMod || !msg.trim()) {
      if (isNativeAgy) process.stdout.write("{}\n");
      process.exit(0);
    }
    const res = guardMod.classifyUserIntent(msg);
    if (isNativeAgy) {
      const payload = res.context
        ? { injectSteps: [{ systemMessage: { systemMessage: res.context } }] }
        : {};
      process.stdout.write(`${JSON.stringify(payload)}\n`);
    } else if (res.context) {
      console.log(res.context);
    }
    process.exit(0);
  }

  if (effectiveMode === "guard") {
    if (!guardMod) {
      if (isNativeAgy) process.stdout.write(`${JSON.stringify({ decision: "allow" })}\n`);
      process.exit(0);
    }
    const toolCall = context.toolCall && typeof context.toolCall === "object" ? context.toolCall : null;
    const toolName = String(toolCall?.name ?? context.toolName ?? "").toLowerCase();
    const toolArgs = toolCall?.args ?? context.args ?? context.command ?? {};
    const argsText = typeof toolArgs === "string" ? toolArgs : JSON.stringify(toolArgs);

    const gitCheck = guardMod.checkDestructiveGit(argsText);
    if (!gitCheck.allowed) {
      if (isNativeAgy) {
        process.stdout.write(`${JSON.stringify({ decision: "deny", reason: gitCheck.reason })}\n`);
        process.exit(0);
      }
      process.stderr.write(`${gitCheck.reason}\n`);
      process.exit(2);
    }

    const targetPath =
      (!toolName || WRITE_TOOLS.has(toolName))
        ? (extractTargetPath(toolArgs) || String(context.targetPath ?? ""))
        : "";
    if (targetPath) {
      const diagCheck = guardMod.checkDebugDiagnosisGate(cwd, targetPath);
      if (!diagCheck.allowed) {
        if (isNativeAgy) {
          process.stdout.write(`${JSON.stringify({ decision: "deny", reason: diagCheck.reason })}\n`);
          process.exit(0);
        }
        process.stderr.write(`${diagCheck.reason}\n`);
        process.exit(2);
      }
    }

    if (isNativeAgy) process.stdout.write(`${JSON.stringify({ decision: "allow" })}\n`);
    process.exit(0);
  }

  if (effectiveMode === "evidence") {
    if (!guardMod) process.exit(0);
    const res = guardMod.validateSubagentReceipt(context.summary ?? context, context.acceptance ?? []);
    if (!res.ok) {
      process.stderr.write(`${res.reason}\n`);
      process.exit(2);
    }
    process.exit(0);
  }

  // Default: "stop" mode
  if (isNativeAgy && (context.continuationActive === true || (context.terminationReason && context.terminationReason !== "NO_TOOL_CALL"))) {
    process.stdout.write("{}\n");
    process.exit(0);
  }

  if (guardMod) {
    const gate = guardMod.evaluateStopGate(cwd);
    try {
      const bus = await import("../dist/events/bus.js");
      bus.bufferOfflineEvent(cwd, {
        type: "session.stop_checked",
        host: "antigravity",
        trustLevel: "host-verified",
        payload: { hasActiveTask: gate.hasActiveTask, status: gate.status, failedGates: gate.failedGates },
      });
    } catch {
      // Never fail hook on offline telemetry error
    }
    if (isNativeAgy) {
      if (gate.shouldBlock && gate.message) {
        process.stdout.write(`${JSON.stringify({ decision: "continue", reason: gate.message })}\n`);
      } else {
        process.stdout.write("{}\n");
      }
      process.exit(0);
    }
    if (gate.message) {
      console.log(gate.message);
      if (strict && gate.shouldBlock) {
        process.stderr.write(`${gate.message}\n`);
        process.exit(2);
      }
    }
  } else if (isNativeAgy) {
    process.stdout.write("{}\n");
  }
  process.exit(0);
}

run().catch(() => {
  if (isNativeAgy) {
    process.stdout.write("{}\n");
  }
  process.exit(0);
});
