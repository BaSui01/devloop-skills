import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig } from "../core/config.js";
import { ensureDir, newId, nowIso, readJsonSafe, resolveDevloopHome } from "../core/utils.js";
import { recordEventInStorage, replayBufferedEvents } from "../events/bus.js";
import { openStorage, type StorageHandle } from "../storage/store.js";
import {
  acquireLease,
  PersistentTaskQueue,
  type QueuedTaskRecord,
  reclaimExpiredLeases,
  releaseLease,
  renewLease,
} from "./queue.js";
import { DaemonServiceManager } from "./service-manager.js";

export interface CycleHooks {
  onBeforeCycle?: (storage: StorageHandle) => Promise<void> | void;
  onExecuteTask?: (storage: StorageHandle, task: QueuedTaskRecord) => Promise<{
    ok: boolean;
    retryable?: boolean;
    reason?: string;
  }>;
  onIdleEvolution?: (storage: StorageHandle) => Promise<{
    didWork: boolean;
    summary?: string;
    phase?: string;
  }>;
}

export interface RuntimeCycleResult {
  cycleId: string;
  workerId: string;
  acquiredLock: boolean;
  replayedEvents: number;
  reclaimedLeases: number;
  processedTaskId: string | null;
  taskOutcome: string | null;
  evolutionState: string;
  idleSleepRecommended: boolean;
  durationMs: number;
}

export class DevLoopRuntime {
  readonly workerId: string;
  readonly projectDir: string;
  readonly devloopHome: string;
  readonly queue = new PersistentTaskQueue();
  private aborted = false;

  constructor(projectDir: string, devloopHome?: string) {
    this.projectDir = projectDir;
    this.devloopHome = resolveDevloopHome(devloopHome);
    this.workerId = `runtime-${process.pid}-${newId().slice(0, 8)}`;
  }

  private logLine(line: string): void {
    try {
      const logDir = ensureDir(join(this.devloopHome, "logs"), 0o700);
      appendFileSync(join(logDir, "daemon.log"), `[${nowIso()}] ${line}\n`, { mode: 0o600 });
    } catch {
      // Ignore logging IO error
    }
  }

  isPaused(): boolean {
    const ctrl = readJsonSafe<{ paused?: boolean }>(join(this.devloopHome, "runtime", "daemon.control.json"), {});
    return Boolean(ctrl.paused);
  }

  runOnce(hooks: CycleHooks = {}): Promise<RuntimeCycleResult> {
    return this.executeCycle(hooks);
  }

  private async executeCycle(hooks: CycleHooks): Promise<RuntimeCycleResult> {
    const started = Date.now();
    const cycleId = newId();

    if (this.isPaused()) {
      return {
        cycleId,
        workerId: this.workerId,
        acquiredLock: false,
        replayedEvents: 0,
        reclaimedLeases: 0,
        processedTaskId: null,
        taskOutcome: null,
        evolutionState: "paused",
        idleSleepRecommended: true,
        durationMs: Date.now() - started,
      };
    }

    const replay = replayBufferedEvents(this.projectDir);
    const storage = openStorage(this.projectDir, { devloopHome: this.devloopHome });
    const leaseKey = `scheduler:${storage.projectId}`;

    try {
      const lease = acquireLease(storage, leaseKey, this.workerId, 45_000);
      if (!lease.acquired) {
        return {
          cycleId,
          workerId: this.workerId,
          acquiredLock: false,
          replayedEvents: replay.replayed,
          reclaimedLeases: 0,
          processedTaskId: null,
          taskOutcome: null,
          evolutionState: "contended",
          idleSleepRecommended: true,
          durationMs: Date.now() - started,
        };
      }

      try {
        const reclaimedLeases = reclaimExpiredLeases(storage);
        if (hooks.onBeforeCycle) await hooks.onBeforeCycle(storage);

        // Priority 1: serve user/queued tasks before background evolution
        const claimed = this.queue.claimNext(storage, this.workerId, 60_000);
        let processedTaskId: string | null = null;
        let taskOutcome: string | null = null;
        let evolutionState = "idle";
        let idleSleepRecommended = true;

        if (claimed) {
          processedTaskId = claimed.taskId;
          idleSleepRecommended = false;
          this.queue.transitionStatus(storage, claimed.taskId, "running");
          recordEventInStorage(storage, {
            type: "task.started",
            taskId: claimed.taskId,
            payload: { goal: claimed.goal, workerId: this.workerId },
          });

          if (hooks.onExecuteTask) {
            const hbTimer = setInterval(() => {
              try {
                renewLease(storage, `task:${claimed.taskId}`, this.workerId, 60_000);
                renewLease(storage, leaseKey, this.workerId, 45_000);
              } catch {
                // Ignore heartbeat failure on closing
              }
            }, 15_000);
            try {
              const res = await hooks.onExecuteTask(storage, claimed);
              if (res.ok) {
                this.queue.transitionStatus(storage, claimed.taskId, "completed");
                taskOutcome = "completed";
                recordEventInStorage(storage, {
                  type: "task.completed",
                  taskId: claimed.taskId,
                  payload: { workerId: this.workerId },
                });
              } else if (res.retryable) {
                this.queue.transitionStatus(storage, claimed.taskId, "retrying", { reason: res.reason });
                taskOutcome = "retrying";
              } else {
                this.queue.transitionStatus(storage, claimed.taskId, "failed", { reason: res.reason });
                taskOutcome = "failed";
                recordEventInStorage(storage, {
                  type: "task.failed",
                  taskId: claimed.taskId,
                  payload: { reason: res.reason ?? "Task failed" },
                });
              }
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              this.queue.transitionStatus(storage, claimed.taskId, "retrying", { reason: msg });
              taskOutcome = "retrying";
            } finally {
              clearInterval(hbTimer);
            }
          } else {
            // Without an executor callback, leave task back in pending state so explicit runners pick it up.
            this.queue.transitionStatus(storage, claimed.taskId, "pending");
            taskOutcome = "deferred";
          }
        } else if (hooks.onIdleEvolution) {
          // Priority 2: background learning / evolution when no urgent user task awaits
          const evo = await hooks.onIdleEvolution(storage);
          evolutionState = evo.phase ?? (evo.didWork ? "active" : "idle");
          idleSleepRecommended = !evo.didWork;
        }

        // Periodic storage retention & heartbeat update
        storage.maintainRetention();
        new DaemonServiceManager({
          projectDir: this.projectDir,
          devloopHome: this.devloopHome,
          skipSystemRegistration: true,
        }).touchHeartbeat();

        const summary: RuntimeCycleResult = {
          cycleId,
          workerId: this.workerId,
          acquiredLock: true,
          replayedEvents: replay.replayed,
          reclaimedLeases,
          processedTaskId,
          taskOutcome,
          evolutionState,
          idleSleepRecommended,
          durationMs: Date.now() - started,
        };
        this.logLine(`cycle=${cycleId} evo=${evolutionState} task=${processedTaskId ?? "none"} outcome=${taskOutcome ?? "none"}`);
        return summary;
      } finally {
        releaseLease(storage, leaseKey, this.workerId);
      }
    } finally {
      storage.close();
    }
  }

  async startDaemon(options: {
    intervalSeconds?: number;
    maxCycles?: number;
    hooks?: CycleHooks;
    onCycle?: (result: RuntimeCycleResult) => void;
  } = {}): Promise<void> {
    const cfg = loadConfig(this.projectDir, { devloopHome: this.devloopHome }).config;
    const baseIntervalSec = options.intervalSeconds ?? cfg.autonomy.idleIntervalSeconds;
    let cycles = 0;
    let consecutiveFailures = 0;

    const onStop = () => {
      this.aborted = true;
    };
    process.once("SIGINT", onStop);
    process.once("SIGTERM", onStop);

    try {
      while (!this.aborted) {
        if (options.maxCycles !== undefined && cycles >= options.maxCycles) break;
        cycles += 1;
        let result: RuntimeCycleResult | null = null;
        try {
          result = await this.executeCycle(options.hooks ?? {});
          consecutiveFailures = 0;
          options.onCycle?.(result);
        } catch (err) {
          consecutiveFailures = Math.min(6, consecutiveFailures + 1);
          this.logLine(`cycle error: ${err instanceof Error ? err.message : String(err)}`);
        }

        if (this.aborted || (options.maxCycles !== undefined && cycles >= options.maxCycles)) break;

        // Low-overhead sleep when idle; quick next poll when actively draining queue
        const waitMs =
          consecutiveFailures > 0
            ? Math.min(3600_000, baseIntervalSec * 1000 * 2 ** consecutiveFailures)
            : result?.idleSleepRecommended
              ? baseIntervalSec * 1000
              : 1000;
        await sleep(waitMs);
      }
    } finally {
      process.off("SIGINT", onStop);
      process.off("SIGTERM", onStop);
    }
  }

  stop(): void {
    this.aborted = true;
  }
}
