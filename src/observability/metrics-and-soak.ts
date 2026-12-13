import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BudgetManager } from "../budgeting/manager.js";
import { newId, nowIso } from "../core/utils.js";
import { listEvents, recordEventInStorage } from "../events/bus.js";
import { HostAdapterRegistry } from "../host-adapters/registry.js";
import { KnowledgeLifecycleManager } from "../learning/knowledge-lifecycle.js";
import { RecoveryKernel } from "../recovery/kernel.js";
import { PersistentTaskQueue } from "../runtime/queue.js";
import { DaemonServiceManager } from "../runtime/service-manager.js";
import { openStorage, type StorageHandle } from "../storage/store.js";

export interface SystemHealthReport {
  ok: boolean;
  checkedAt: string;
  sqlite: { ok: boolean; details: string[]; sizeBytes: number };
  recoveryKernel: ReturnType<RecoveryKernel["verifyIntegrity"]>;
  daemon: ReturnType<DaemonServiceManager["health"]>;
  deadLetterCount: number;
  budget: ReturnType<BudgetManager["getStatus"]>;
  hostsAvailable: string[];
  issues: string[];
}

export interface PerformanceBenchmarkReport {
  measuredAt: string;
  platform: string;
  nodeVersion: string;
  startupMs: number;
  idleMemoryMb: number;
  idleCpuPercent: number;
  eventWriteThroughputPerSec: number;
  eventReadLatencyMs: number;
  queueScheduleLatencyMs: number;
  memoryRetrieveLatencyMs: number;
  sqliteSizeBytes: number;
  migrationMs: number;
  recoveryMs: number;
  versionSwitchMs: number;
}

export interface SoakRunOptions {
  cycles: number;
  eventsPerCycle?: number;
  injectFaultEvery?: number;
  intervalMs?: number;
}

export interface SoakSample {
  cycle: number;
  at: string;
  memoryMb: number;
  sqliteBytes: number;
  totalEvents: number;
  deadLetters: number;
  integrityOk: boolean;
  cycleMs: number;
}

export interface SoakReport {
  mode: "accelerated-verification";
  note: string;
  cyclesCompleted: number;
  durationMs: number;
  faultsInjectedAndRecovered: number;
  allIntegrityChecksPassed: boolean;
  peakMemoryMb: number;
  finalSqliteBytes: number;
  samples: SoakSample[];
}

export function collectSystemHealth(
  projectDir: string,
  options: { devloopHome?: string } = {}
): SystemHealthReport {
  const storage = openStorage(projectDir, { devloopHome: options.devloopHome });
  try {
    const sqliteCheck = storage.integrityCheck();
    const sizeBytes = statSync(storage.dbPath).size;
    const kernel = new RecoveryKernel(options.devloopHome);
    const kernelHealth = kernel.verifyIntegrity();
    const daemonMgr = new DaemonServiceManager({
      projectDir,
      devloopHome: options.devloopHome,
      skipSystemRegistration: true,
    });
    const daemonHealth = daemonMgr.health();
    const dlqRow = storage.db
      .prepare("SELECT COUNT(*) AS cnt FROM dead_letter_jobs WHERE project_id = ?")
      .get(storage.projectId);
    const deadLetterCount = Number(dlqRow?.cnt ?? 0);
    const budget = new BudgetManager(projectDir).getStatus(storage);
    const hosts = new HostAdapterRegistry().compatibilityReport(projectDir, storage).hosts;
    const hostsAvailable = hosts.filter((h) => h.available).map((h) => h.id);

    const issues: string[] = [
      ...sqliteCheck.details,
      ...daemonHealth.issues,
    ];
    if (deadLetterCount > 0) issues.push(`${deadLetterCount} job(s) in dead-letter queue`);

    return {
      ok: sqliteCheck.ok && daemonHealth.ok,
      checkedAt: nowIso(),
      sqlite: { ...sqliteCheck, sizeBytes },
      recoveryKernel: kernelHealth,
      daemon: daemonHealth,
      deadLetterCount,
      budget,
      hostsAvailable,
      issues,
    };
  } finally {
    storage.close();
  }
}

export function runPerformanceBenchmarks(repoRoot: string): PerformanceBenchmarkReport {
  const sandbox = mkdtempSync(join(tmpdir(), "devloop-perf-"));
  const home = mkdtempSync(join(tmpdir(), "devloop-perf-home-"));
  try {
    const cpuStart = process.cpuUsage();
    const wallStart = performance.now();

    const tMigStart = performance.now();
    const storage = openStorage(sandbox, { devloopHome: home, importLegacy: false });
    const migrationMs = performance.now() - tMigStart;
    const startupMs = performance.now() - wallStart;

    // 1. Event write throughput (200 events)
    const nEvents = 200;
    const tEvStart = performance.now();
    for (let i = 0; i < nEvents; i++) {
      recordEventInStorage(storage, {
        type: "tool.called",
        dedupKey: `perf-${i}`,
        payload: { tool: "bench", i },
      });
    }
    const evWriteMs = Math.max(1, performance.now() - tEvStart);
    const eventWriteThroughputPerSec = Math.round((nEvents * 1000) / evWriteMs);

    // 2. Event read latency
    const tReadStart = performance.now();
    listEvents(storage, { limit: 50 });
    const eventReadLatencyMs = Number((performance.now() - tReadStart).toFixed(3));

    // 3. Queue enqueue + claim latency
    const queue = new PersistentTaskQueue();
    const tQueueStart = performance.now();
    const qRes = queue.enqueue(storage, { goal: "perf benchmark task", idempotencyKey: "perf-q-1" });
    const claimed = queue.claimNext(storage, "perf-worker");
    if (claimed) queue.transitionStatus(storage, qRes.taskId, "completed");
    const queueScheduleLatencyMs = Number((performance.now() - tQueueStart).toFixed(3));

    // 4. Memory retrieve latency
    const kl = new KnowledgeLifecycleManager();
    for (let i = 0; i < 40; i++) {
      kl.addOrMergeMemory(storage, {
        type: "general_engineering",
        content: `Engineering rule ${i}: always validate input payloads and check transaction boundaries.`,
        riskLevel: "low",
        origin: "system_config",
      });
    }
    const tMemStart = performance.now();
    kl.retrieveForContext(storage, "validate input transaction", ["."], 2000);
    const memoryRetrieveLatencyMs = Number((performance.now() - tMemStart).toFixed(3));

    const sqliteSizeBytes = statSync(storage.dbPath).size;
    storage.close();

    // 5. Version switch & recovery kernel timing
    const kernel = new RecoveryKernel(home);
    const tVerStart = performance.now();
    kernel.registerVersion({ versionId: "v-base", versionTag: "1.0.0", sourceRoot: repoRoot, markStable: true });
    kernel.registerVersion({ versionId: "v-cand", versionTag: "1.0.1", sourceRoot: repoRoot, markStable: false });
    kernel.activateCandidateWithGuard("v-cand");
    const versionSwitchMs = Number((performance.now() - tVerStart).toFixed(3));

    const tRecStart = performance.now();
    kernel.rollbackToStable("perf benchmark recovery probe");
    const recoveryMs = Number((performance.now() - tRecStart).toFixed(3));

    const cpuDiff = process.cpuUsage(cpuStart);
    const totalWallMs = Math.max(1, performance.now() - wallStart);
    const idleCpuPercent = Number((((cpuDiff.user + cpuDiff.system) / 1000 / totalWallMs) * 100).toFixed(2));
    const idleMemoryMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));

    return {
      measuredAt: nowIso(),
      platform: `${process.platform}/${process.arch}`,
      nodeVersion: process.version,
      startupMs: Number(startupMs.toFixed(3)),
      idleMemoryMb,
      idleCpuPercent,
      eventWriteThroughputPerSec,
      eventReadLatencyMs,
      queueScheduleLatencyMs,
      memoryRetrieveLatencyMs,
      sqliteSizeBytes,
      migrationMs: Number(migrationMs.toFixed(3)),
      recoveryMs,
      versionSwitchMs,
    };
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}

export function generateLongRunningSoakConfig(durationDays: 7 | 30, projectDir: string) {
  const totalSeconds = durationDays * 86400;
  const sampleIntervalSeconds = durationDays === 7 ? 300 : 900;
  return {
    durationDays,
    totalSeconds,
    sampleIntervalSeconds,
    expectedSamples: Math.floor(totalSeconds / sampleIntervalSeconds),
    projectDir,
    command: [
      "node",
      "bin/cli.mjs",
      "autonomy",
      "daemon",
      "--project",
      projectDir,
      "--interval",
      String(sampleIntervalSeconds),
    ],
    thresholds: {
      maxIdleMemoryMb: 512,
      maxSqliteGrowthMbPerDay: 50,
      maxDeadLetterJobs: 0,
      requireZeroIntegrityErrors: true,
    },
    verificationNotice:
      "Real 7-day and 30-day endurance cannot be simulated in milliseconds; run this configuration continuously on the target host and inspect the sampled telemetry output.",
  };
}

export function runAcceleratedSoakTest(
  projectDir: string,
  options: SoakRunOptions,
  devloopHome?: string
): SoakReport {
  const started = performance.now();
  const storage: StorageHandle = openStorage(projectDir, { devloopHome });
  const queue = new PersistentTaskQueue();
  const kl = new KnowledgeLifecycleManager();
  const samples: SoakSample[] = [];
  let faultsInjectedAndRecovered = 0;
  let allIntegrityChecksPassed = true;
  let peakMemoryMb = 0;

  try {
    const eventsPerCycle = options.eventsPerCycle ?? 25;
    for (let cycle = 1; cycle <= options.cycles; cycle++) {
      const cStart = performance.now();

      for (let i = 0; i < eventsPerCycle; i++) {
        recordEventInStorage(storage, {
          type: i % 3 === 0 ? "task.completed" : "tool.called",
          dedupKey: `soak-${cycle}-${i}`,
          payload: { cycle, i },
        });
      }

      const enq = queue.enqueue(storage, {
        goal: `Soak cycle ${cycle} maintenance`,
        idempotencyKey: `soak-task-${cycle}`,
      });
      const claimed = queue.claimNext(storage, `soak-worker-${cycle}`);
      if (claimed) {
        if (options.injectFaultEvery && cycle % options.injectFaultEvery === 0) {
          queue.transitionStatus(storage, claimed.taskId, "retrying", { reason: "Injected transient fault", retryDelayMs: 0 });
          const reclaimed = queue.claimNext(storage, `soak-worker-${cycle}-retry`);
          if (reclaimed) {
            queue.transitionStatus(storage, reclaimed.taskId, "completed");
            faultsInjectedAndRecovered += 1;
          }
        } else {
          queue.transitionStatus(storage, claimed.taskId, "completed");
        }
      } else {
        queue.transitionStatus(storage, enq.taskId, "completed");
      }

      kl.maintain(storage);
      storage.maintainRetention({ archiveAfterDays: 30, maxEventsPerProject: 10000, vacuumThresholdMb: 128 });

      const integrity = storage.integrityCheck();
      if (!integrity.ok) allIntegrityChecksPassed = false;

      const memoryMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));
      peakMemoryMb = Math.max(peakMemoryMb, memoryMb);
      const sqliteBytes = statSync(storage.dbPath).size;
      const evCount = Number(storage.db.prepare("SELECT COUNT(*) AS cnt FROM task_events").get()?.cnt ?? 0);
      const dlqCount = Number(storage.db.prepare("SELECT COUNT(*) AS cnt FROM dead_letter_jobs").get()?.cnt ?? 0);

      samples.push({
        cycle,
        at: nowIso(),
        memoryMb,
        sqliteBytes,
        totalEvents: evCount,
        deadLetters: dlqCount,
        integrityOk: integrity.ok,
        cycleMs: Number((performance.now() - cStart).toFixed(2)),
      });
    }

    return {
      mode: "accelerated-verification",
      note: "Accelerated stress run completing full event/queue/retention/integrity cycles. Not a substitute for real wall-clock 7d/30d observation.",
      cyclesCompleted: options.cycles,
      durationMs: Math.round(performance.now() - started),
      faultsInjectedAndRecovered,
      allIntegrityChecksPassed,
      peakMemoryMb,
      finalSqliteBytes: samples.at(-1)?.sqliteBytes ?? 0,
      samples,
    };
  } finally {
    storage.close();
  }
}
