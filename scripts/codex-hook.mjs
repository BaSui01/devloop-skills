#!/usr/bin/env node
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const modeArg = args.find((a) => !a.startsWith("-")) ?? "";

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
const cwd = typeof context.cwd === "string" && context.cwd ? context.cwd : process.cwd();
const eventName = typeof context.hook_event_name === "string" ? context.hook_event_name : "";

function extractPatchPaths(patchText) {
  const paths = [];
  const pattern = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+)$/gm;
  let match;
  while ((match = pattern.exec(patchText)) !== null) {
    const file = match[1]?.trim();
    if (file) paths.push(file);
  }
  return paths;
}

function extractTargetPaths(toolName, toolInput) {
  if (typeof toolInput === "string") {
    return toolName === "apply_patch" ? extractPatchPaths(toolInput) : [];
  }
  if (!toolInput || typeof toolInput !== "object") return [];
  const out = [];
  for (const key of ["file_path", "path", "file", "target_file", "TargetFile"]) {
    if (typeof toolInput[key] === "string" && toolInput[key].trim()) {
      out.push(toolInput[key].trim());
    }
  }
  if (toolName === "apply_patch") {
    const patchBody = String(toolInput.input ?? toolInput.patch ?? "");
    if (patchBody) out.push(...extractPatchPaths(patchBody));
  }
  return out;
}

async function run() {
  let guardMod = null;
  try {
    guardMod = await import("../dist/governance/workflow-guard.js");
  } catch {
    process.stdout.write(`${JSON.stringify({ continue: true })}\n`);
    process.exit(0);
  }

  const effectiveEvent =
    eventName ||
    (modeArg === "prompt"
      ? "UserPromptSubmit"
      : modeArg === "guard"
        ? "PreToolUse"
        : modeArg === "stop"
          ? "Stop"
          : "");

  if (effectiveEvent === "UserPromptSubmit") {
    const prompt = String(context.prompt ?? "");
    const res = prompt.trim() ? guardMod.classifyUserIntent(prompt) : { context: "" };
    if (res.context) {
      process.stdout.write(
        `${JSON.stringify({
          continue: true,
          hookSpecificOutput: {
            hookEventName: "UserPromptSubmit",
            additionalContext: res.context,
          },
        })}\n`
      );
    } else {
      process.stdout.write(`${JSON.stringify({ continue: true })}\n`);
    }
    process.exit(0);
  }

  if (effectiveEvent === "PreToolUse") {
    const toolName = String(context.tool_name ?? "");
    const toolInput = context.tool_input ?? {};
    const text = typeof toolInput === "string" ? toolInput : JSON.stringify(toolInput);

    const gitCheck = guardMod.checkDestructiveGit(text);
    if (!gitCheck.allowed) {
      process.stdout.write(
        `${JSON.stringify({
          continue: true,
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: gitCheck.reason,
          },
        })}\n`
      );
      process.exit(0);
    }

    for (const targetPath of extractTargetPaths(toolName, toolInput)) {
      const diagCheck = guardMod.checkDebugDiagnosisGate(cwd, targetPath);
      if (!diagCheck.allowed) {
        process.stdout.write(
          `${JSON.stringify({
            continue: true,
            hookSpecificOutput: {
              hookEventName: "PreToolUse",
              permissionDecision: "deny",
              permissionDecisionReason: diagCheck.reason,
            },
          })}\n`
        );
        process.exit(0);
      }
    }

    process.stdout.write(`${JSON.stringify({ continue: true })}\n`);
    process.exit(0);
  }

  if (effectiveEvent === "Stop") {
    if (context.stop_hook_active === true) {
      process.stdout.write(`${JSON.stringify({ continue: true })}\n`);
      process.exit(0);
    }
    const gate = guardMod.evaluateStopGate(cwd);
    try {
      const bus = await import("../dist/events/bus.js");
      bus.bufferOfflineEvent(cwd, {
        type: "session.stop_checked",
        host: "codex",
        trustLevel: "host-verified",
        payload: { hasActiveTask: gate.hasActiveTask, status: gate.status, failedGates: gate.failedGates },
      });
    } catch {
      // Never fail hook on offline telemetry error
    }
    if (gate.shouldBlock && gate.message) {
      process.stdout.write(`${JSON.stringify({ decision: "block", reason: gate.message })}\n`);
    } else if (gate.message) {
      process.stdout.write(`${JSON.stringify({ continue: true, systemMessage: gate.message })}\n`);
    } else {
      process.stdout.write(`${JSON.stringify({ continue: true })}\n`);
    }
    process.exit(0);
  }

  process.stdout.write(`${JSON.stringify({ continue: true })}\n`);
  process.exit(0);
}

run().catch(() => {
  process.stdout.write(`${JSON.stringify({ continue: true })}\n`);
  process.exit(0);
});
