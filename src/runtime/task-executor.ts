import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../core/config.js";
import { ensureDir, nowIso } from "../core/utils.js";
import { resolveProjectGates } from "../execution/tiered-gates.js";
import type { CycleHooks } from "./daemon.js";
import type { QueuedTaskRecord } from "./queue.js";

export interface QueueTaskExecutorOptions {
  projectDir: string;
  host?: string;
  check?: string[];
  team?: string;
  devloopHome?: string;
  runnerFn?: (args: string[]) => Promise<unknown>;
}

/**
 * Build a daemon onExecuteTask callback that dispatches queued SQLite tasks through runAgent.
 */
export function createQueueTaskExecutor(
  options: QueueTaskExecutorOptions
): NonNullable<CycleHooks["onExecuteTask"]> {
  return async (_storage, task: QueuedTaskRecord) => {
    const cfg = loadConfig(options.projectDir, { devloopHome: options.devloopHome }).config;
    const host = options.host ?? cfg.hosts.defaultHost;
    const { gates } = resolveProjectGates(options.projectDir, options.check, options.devloopHome);
    const checkCmd = options.check?.length ? options.check : gates[0]?.command;

    if (!checkCmd || !checkCmd.length) {
      return {
        ok: false,
        retryable: false,
        reason: "No verification gate configured in devloop.config.json or CLI -- <check>",
      };
    }

    const args: string[] = [
      task.goal,
      "--project",
      options.projectDir,
      "--host",
      host,
      "--budget",
      String(task.budget),
    ];

    for (const s of task.scope) {
      args.push("--scope", s);
    }
    for (const c of task.criteria) {
      args.push("--accept", c);
    }
    if (options.team) {
      args.push("--team", options.team);
    }
    args.push("--", ...checkCmd);

    try {
      if (options.runnerFn) {
        await options.runnerFn(args);
      } else {
        const mod = await import("../../scripts/run.mjs");
        await mod.runAgent(args);
      }
      return { ok: true };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const exhausted = task.retryCount + 1 >= task.maxRetries;
      if (exhausted) {
        const stateDir = ensureDir(join(options.projectDir, ".agents", "state"));
        const memoPath = join(stateDir, `handoff-${task.taskId}.md`);
        const memo = [
          `# DevLoop Task Handoff (${task.taskId})`,
          "",
          `- **Timestamp**: ${nowIso()}`,
          `- **Goal**: ${task.goal}`,
          `- **Host**: ${host}`,
          `- **Scope**: ${task.scope.join(", ") || "."}`,
          `- **Criteria**: ${task.criteria.join("; ") || "(none)"}`,
          `- **Attempts / Retries**: ${task.retryCount + 1} / ${task.maxRetries}`,
          `- **Failure Reason**: ${reason}`,
          "",
          "## Resume Command",
          "",
          "```sh",
          `devloop-skills run --resume --project "${options.projectDir}" --host ${host} -- ${checkCmd.join(" ")}`,
          "```",
          "",
        ].join("\n");
        writeFileSync(memoPath, memo, "utf8");
        return { ok: false, retryable: false, reason };
      }
      return { ok: false, retryable: true, reason };
    }
  };
}
