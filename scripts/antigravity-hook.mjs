#!/usr/bin/env node
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const strict = args.includes("--strict") || process.env.DEVLOOP_STRICT_HOOK === "1";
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
const cwd = typeof context.cwd === "string" && context.cwd ? context.cwd : process.cwd();

async function run() {
  let guardMod = null;
  try {
    guardMod = await import("../dist/governance/workflow-guard.js");
  } catch {
    // Fallback if dist is not built yet
  }

  if (modeArg === "classify") {
    const msg = String(context.message ?? "");
    if (!guardMod || !msg.trim()) process.exit(0);
    const res = guardMod.classifyUserIntent(msg);
    if (res.context) console.log(res.context);
    process.exit(0);
  }

  if (modeArg === "guard") {
    if (!guardMod) process.exit(0);
    const argsText = JSON.stringify(context.args ?? context.command ?? {});
    const gitCheck = guardMod.checkDestructiveGit(argsText);
    if (!gitCheck.allowed) {
      process.stderr.write(`${gitCheck.reason}\n`);
      process.exit(2);
    }
    const targetPath = String(context.args?.path ?? context.args?.filePath ?? context.targetPath ?? "");
    if (targetPath) {
      const diagCheck = guardMod.checkDebugDiagnosisGate(cwd, targetPath);
      if (!diagCheck.allowed) {
        process.stderr.write(`${diagCheck.reason}\n`);
        process.exit(2);
      }
    }
    process.exit(0);
  }

  if (modeArg === "evidence") {
    if (!guardMod) process.exit(0);
    const res = guardMod.validateSubagentReceipt(context.summary ?? context, context.acceptance ?? []);
    if (!res.ok) {
      process.stderr.write(`${res.reason}\n`);
      process.exit(2);
    }
    process.exit(0);
  }

  // Default: "stop" mode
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
    if (gate.message) {
      console.log(gate.message);
      if (strict && gate.shouldBlock) {
        process.stderr.write(`${gate.message}\n`);
        process.exit(2);
      }
    }
  }
  process.exit(0);
}

run().catch(() => process.exit(0));
