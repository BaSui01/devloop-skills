import { existsSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { AutonomyCoordinator } from "../autonomy/coordinator.js";
import { BudgetManager, listCostRecords } from "../budgeting/manager.js";
import { loadConfig, migrateConfigObject, saveGlobalConfig, saveProjectConfig } from "../core/config.js";
import { DEVLOOP_VERSION } from "../core/types.js";
import { CrossProjectTransferManager } from "../cross-project/transfer.js";
import { CanaryReleaseManager } from "../deployment/canary.js";
import { PromotionManager } from "../deployment/manager.js";
import { compute25Metrics } from "../evaluation/metrics.js";
import { listCodingFixtures, runCodingEvalSuite } from "../evaluation/coding-eval.js";
import { detectDefaultVerificationGates } from "../execution/tiered-gates.js";
import { listEvents, replayBufferedEvents } from "../events/bus.js";
import { HostAdapterRegistry } from "../host-adapters/registry.js";
import { KnowledgeLifecycleManager } from "../learning/knowledge-lifecycle.js";
import { MetaEvolutionEngine } from "../meta-evolution/engine.js";
import {
  collectSystemHealth,
  generateLongRunningSoakConfig,
  runAcceleratedSoakTest,
  runPerformanceBenchmarks,
} from "../observability/metrics-and-soak.js";
import { RecoveryKernel } from "../recovery/kernel.js";
import { PersistentTaskQueue } from "../runtime/queue.js";
import { DaemonServiceManager } from "../runtime/service-manager.js";
import { SelfDevelopmentController } from "../self-development/controller.js";
import { openStorage } from "../storage/store.js";

function parseCommon(args: string[], extraOptions: Record<string, { type: "string" | "boolean"; multiple?: boolean; short?: string }> = {}) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: false,
    options: {
      project: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      limit: { type: "string" },
      offset: { type: "string" },
      "dry-run": { type: "boolean" },
      ...extraOptions,
    },
  });
  const root = realpathSync(String(values.project ?? "."));
  return { values, positionals, root };
}

function outputResult(data: unknown, asJson?: boolean): void {
  if (asJson || typeof data !== "string") {
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(data);
  }
}

export function initializeProjectRuntime(projectDir: string, options: { devloopHome?: string } = {}) {
  const root = realpathSync(projectDir);
  const storage = openStorage(root, { devloopHome: options.devloopHome });
  try {
    const cfg = loadConfig(root, { devloopHome: options.devloopHome });
    // Persist initial project config file if missing, auto-detecting default gates when empty
    const hasConfiguredGates = (cfg.config.verification?.gates?.length ?? 0) > 0;
    const detectedGates = hasConfiguredGates ? [] : detectDefaultVerificationGates(root);
    saveProjectConfig(
      root,
      detectedGates.length > 0 ? { verification: { gates: detectedGates, failFast: true } } : {}
    );
    const kernel = new RecoveryKernel(options.devloopHome);
    if (!kernel.readState().stableVersionId) {
      const repoRoot = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
      kernel.registerVersion({
        versionId: `v${DEVLOOP_VERSION}-initial`,
        versionTag: DEVLOOP_VERSION,
        sourceRoot: repoRoot,
        markStable: true,
        generation: 0,
      });
    }
    const hosts = new HostAdapterRegistry().compatibilityReport(root, storage);
    return {
      ok: true,
      projectDir: root,
      dbPath: storage.dbPath,
      schemaVersion: storage.migration.schemaVersion,
      importedLegacy: storage.migration.importedLegacyCounts,
      configPath: cfg.projectPath,
      hosts: hosts.hosts.map((h) => ({ id: h.id, available: h.available, configured: h.configured })),
    };
  } finally {
    storage.close();
  }
}

const V1_HELP: Record<string, string> = {
  status: "status [--project DIR] [--json]",
  health: "health [--project DIR] [--json]",
  start: "start [--project DIR] [--json]",
  stop: "stop [--project DIR] [--json]",
  restart: "restart [--project DIR] [--json]",
  pause: "pause [--project DIR] [--json]",
  resume: "resume [--project DIR] [--json]",
  daemon: "daemon install|uninstall|start|stop|pause|resume|restart|status|health|logs [--autostart] [--dry-run] [--project DIR] [--json]",
  events: "events list|replay [--type TYPE] [--task ID] [--limit N] [--offset N] [--project DIR] [--json]",
  queue: "queue list|enqueue \"goal\"|retry ID|cancel ID|dlq [--status S] [--priority N] [--mode M] [--project DIR] [--json]",
  knowledge: "knowledge status|verify|maintain|sync-global|import-global [--project DIR] [--json]",
  research: "research status|run|discover [--project DIR] [--json]",
  self: "self inspect|improve|verify [--project DIR] [--json]",
  generations: "generations list|compare [ID_A ID_B]|run [--generations N] [--project DIR] [--json]",
  versions: "versions list|activate ID|rollback [ID] [--reason TEXT] [--project DIR] [--json]",
  budget: "budget status [--project DIR] [--json]",
  perf: "perf [--json]",
  soak: "soak [--cycles N] [--days 7|30] [--project DIR] [--json]",
  config: "config show|explain|migrate [--global] [--project DIR] [--json]",
  "eval-coding": "eval-coding [--fixture ID] [--skill ID] [--host HOST] [--list] [--json]",
};

export async function runV1Command(rawCommand: string, args: string[]): Promise<boolean> {
  const command = rawCommand.toLowerCase();
  if (args.includes("--help") || args.includes("-h")) {
    if (Object.hasOwn(V1_HELP, command)) {
      console.log(`Usage: devloop-skills ${V1_HELP[command]}`);
      return true;
    }
    return false;
  }
  switch (command) {
    case "status": {
      const { values, root } = parseCommon(args);
      const storage = openStorage(root);
      try {
        const daemon = new DaemonServiceManager({ projectDir: root, skipSystemRegistration: true }).status();
        const kernel = new RecoveryKernel().verifyIntegrity();
        const queue = new PersistentTaskQueue();
        const queued = queue.list(storage, { limit: 20 });
        const events = listEvents(storage, { projectId: storage.projectId, limit: 10 });
        const budget = new BudgetManager(root).getStatus(storage);
        const metrics = compute25Metrics(storage);
        const canaries = storage.queryPaged("canary_results", {
          whereSql: "project_id = ?",
          params: [storage.projectId],
          orderBy: "started_at DESC",
          limit: 10,
        }).items;
        const generations = new MetaEvolutionEngine().listGenerations(storage, 10);
        outputResult(
          {
            version: DEVLOOP_VERSION,
            projectDir: root,
            daemon,
            recoveryKernel: kernel,
            queueTotal: queued.total,
            eventsTotal: events.total,
            budget,
            metrics,
            canaries,
            generationsCount: generations.length,
          },
          Boolean(values.json)
        );
      } finally {
        storage.close();
      }
      return true;
    }

    case "health": {
      const { values, root } = parseCommon(args);
      const report = collectSystemHealth(root);
      outputResult(report, Boolean(values.json));
      if (!report.ok) process.exitCode = 1;
      return true;
    }

    case "start":
    case "stop":
    case "restart":
    case "pause":
    case "resume": {
      const { values, root } = parseCommon(args, { autostart: { type: "boolean" } });
      const mgr = new DaemonServiceManager({ projectDir: root, skipSystemRegistration: true });
      const state =
        command === "start"
          ? mgr.start()
          : command === "stop"
            ? mgr.stop()
            : command === "restart"
              ? mgr.restart()
              : command === "pause"
                ? mgr.pause()
                : mgr.resume();
      outputResult(state, Boolean(values.json));
      return true;
    }

    case "daemon": {
      const { values, positionals, root } = parseCommon(args, {
        autostart: { type: "boolean" },
        lines: { type: "string" },
      });
      const action = positionals[0] ?? "status";
      const registerSystem = process.env.DEVLOOP_SYSTEM_SERVICE === "1";
      const mgr = new DaemonServiceManager({
        projectDir: root,
        skipSystemRegistration: !registerSystem,
      });
      if (action === "install") {
        outputResult(
          mgr.install({
            autostart: Boolean(values.autostart),
            dryRun: Boolean(values["dry-run"]),
            requirePolicy: registerSystem,
          }),
          Boolean(values.json)
        );
      } else if (action === "uninstall") {
        outputResult(mgr.uninstall(), Boolean(values.json));
      } else if (action === "start") {
        outputResult(mgr.start(), Boolean(values.json));
      } else if (action === "stop") {
        outputResult(mgr.stop(), Boolean(values.json));
      } else if (action === "pause") {
        outputResult(mgr.pause(), Boolean(values.json));
      } else if (action === "resume") {
        outputResult(mgr.resume(), Boolean(values.json));
      } else if (action === "restart") {
        outputResult(mgr.restart(), Boolean(values.json));
      } else if (action === "status") {
        outputResult(mgr.status(), Boolean(values.json));
      } else if (action === "health") {
        const h = mgr.health();
        outputResult(h, Boolean(values.json));
        if (!h.ok) process.exitCode = 1;
      } else if (action === "logs") {
        outputResult({ logFile: mgr.status().logFile, lines: mgr.logs(Number(values.lines ?? 100)) }, Boolean(values.json));
      } else {
        throw new Error("Usage: daemon install|uninstall|start|stop|pause|resume|restart|status|health|logs [--autostart] [--dry-run]");
      }
      return true;
    }

    case "events": {
      const { values, positionals, root } = parseCommon(args, {
        type: { type: "string" },
        task: { type: "string" },
      });
      const action = positionals[0] ?? "list";
      if (action === "replay") {
        outputResult(replayBufferedEvents(root), Boolean(values.json));
        return true;
      }
      if (action === "list") {
        const storage = openStorage(root);
        try {
          const res = listEvents(storage, {
            projectId: storage.projectId,
            type: values.type ? String(values.type) : undefined,
            taskId: values.task ? String(values.task) : undefined,
            limit: values.limit ? Number(values.limit) : 50,
            offset: values.offset ? Number(values.offset) : 0,
          });
          outputResult(res, Boolean(values.json));
        } finally {
          storage.close();
        }
        return true;
      }
      throw new Error("Usage: events list|replay [--type TYPE] [--task ID] [--limit N] [--offset N]");
    }

    case "queue": {
      const { values, positionals, root } = parseCommon(args, {
        status: { type: "string" },
        priority: { type: "string" },
        mode: { type: "string" },
        reason: { type: "string" },
      });
      const action = positionals[0] ?? "list";
      const storage = openStorage(root);
      const q = new PersistentTaskQueue();
      try {
        if (action === "list") {
          outputResult(
            q.list(storage, {
              status: values.status ? String(values.status) : undefined,
              limit: values.limit ? Number(values.limit) : 50,
              offset: values.offset ? Number(values.offset) : 0,
            }),
            Boolean(values.json)
          );
        } else if (action === "dlq") {
          outputResult(q.listDeadLetters(storage, values.limit ? Number(values.limit) : 50), Boolean(values.json));
        } else if (action === "enqueue") {
          const goal = positionals.slice(1).join(" ").trim();
          if (!goal) throw new Error("Supply task goal: queue enqueue \"goal\"");
          outputResult(
            q.enqueue(storage, {
              goal,
              priority: values.priority ? Number(values.priority) : 100,
              mode: (values.mode as "autonomous" | "continuous" | "assisted" | "manual") ?? "autonomous",
            }),
            Boolean(values.json)
          );
        } else if (action === "retry") {
          const id = positionals[1];
          if (!id) throw new Error("Supply task ID: queue retry ID");
          const ok = q.retryTask(storage, id);
          outputResult({ retried: ok, taskId: id }, Boolean(values.json));
          if (!ok) process.exitCode = 1;
        } else if (action === "cancel") {
          const id = positionals[1];
          if (!id) throw new Error("Supply task ID: queue cancel ID");
          const ok = q.cancelTask(storage, id, values.reason ? String(values.reason) : "Cancelled via CLI");
          outputResult({ cancelled: ok, taskId: id }, Boolean(values.json));
          if (!ok) process.exitCode = 1;
        } else {
          throw new Error("Usage: queue list|enqueue|retry|cancel|dlq");
        }
      } finally {
        storage.close();
      }
      return true;
    }

    case "knowledge": {
      const { values, positionals, root } = parseCommon(args);
      const action = positionals[0] ?? "status";
      const storage = openStorage(root);
      const kl = new KnowledgeLifecycleManager();
      try {
        if (action === "status") {
          const all = kl.queryMemories(storage, {
            includePending: true,
            includeStale: true,
            includeQuarantined: true,
            limit: 500,
          });
          const byStatus: Record<string, number> = {};
          const byType: Record<string, number> = {};
          for (const m of all) {
            byStatus[m.status] = (byStatus[m.status] ?? 0) + 1;
            byType[m.type] = (byType[m.type] ?? 0) + 1;
          }
          outputResult({ total: all.length, byStatus, byType, memories: all.slice(0, 30) }, Boolean(values.json));
        } else if (action === "verify" || action === "maintain") {
          outputResult(kl.maintain(storage), Boolean(values.json));
        } else if (action === "sync-global") {
          outputResult(new CrossProjectTransferManager().extractAndPublishToGlobal(storage), Boolean(values.json));
        } else if (action === "import-global") {
          outputResult(new CrossProjectTransferManager().importIntoTargetProject(storage), Boolean(values.json));
        } else {
          throw new Error("Usage: knowledge status|verify|maintain|sync-global|import-global");
        }
      } finally {
        storage.close();
      }
      return true;
    }

    case "research": {
      const { values, positionals, root } = parseCommon(args);
      const action = positionals[0] ?? "status";
      const storage = openStorage(root);
      const meta = new MetaEvolutionEngine();
      try {
        if (action === "status") {
          const goals = storage.queryPaged("evolution_goals", {
            whereSql: "project_id = ?",
            params: [storage.projectId],
            orderBy: "priority DESC, created_at DESC",
            limit: 50,
          });
          outputResult({ efficiency: meta.analyzeEfficiency(storage), goals }, Boolean(values.json));
        } else if (action === "run" || action === "discover") {
          const research = meta.discoverResearchHypotheses(storage);
          outputResult({ ...research, efficiency: meta.analyzeEfficiency(storage) }, Boolean(values.json));
        } else {
          throw new Error("Usage: research status|run|discover");
        }
      } finally {
        storage.close();
      }
      return true;
    }

    case "self": {
      const { values, positionals, root } = parseCommon(args, {
        force: { type: "boolean" },
        enqueue: { type: "boolean" },
        apply: { type: "boolean" },
        max: { type: "string" },
      });
      const action = positionals[0] ?? "inspect";
      const storage = openStorage(root);
      const ctrl = new SelfDevelopmentController();
      const repoRoot = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
      try {
        if (action === "inspect") {
          outputResult(ctrl.inspectSelfSource(repoRoot, storage), Boolean(values.json));
        } else if (action === "verify") {
          const kernel = new RecoveryKernel();
          const inspect = ctrl.inspectSelfSource(repoRoot, storage);
          const verify = kernel.verifyIntegrity();
          outputResult({ kernel: verify, findingsCount: inspect.findings.length, requirements: inspect.requirements }, Boolean(values.json));
        } else if (action === "improve") {
          const coord = new AutonomyCoordinator().runCycle(storage, { applySkills: false });
          const plan = ctrl.planAndExecuteSelfImprovement(storage, repoRoot, {
            maxFindings: values.max ? Number(values.max) : 3,
            enqueue: Boolean(values.enqueue),
            apply: Boolean(values.apply),
            dryRun: Boolean(values["dry-run"]),
            forceAllowPolicy: Boolean(values.force),
          });
          outputResult({ coordinator: coord, ...plan }, Boolean(values.json));
        } else {
          throw new Error("Usage: self inspect|improve|verify [--enqueue] [--apply] [--dry-run] [--max N]");
        }
      } finally {
        storage.close();
      }
      return true;
    }

    case "generations": {
      const { values, positionals, root } = parseCommon(args, { generations: { type: "string" } });
      const action = positionals[0] ?? "list";
      const storage = openStorage(root);
      const meta = new MetaEvolutionEngine();
      const repoRoot = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
      try {
        if (action === "list") {
          outputResult({ generations: meta.listGenerations(storage, values.limit ? Number(values.limit) : 50) }, Boolean(values.json));
        } else if (action === "run") {
          const outcome = await meta.runRecursiveGenerations(storage, {
            repoRoot,
            generations: values.generations ? Number(values.generations) : 3,
          });
          outputResult(outcome, Boolean(values.json));
        } else if (action === "compare") {
          const [aId, bId] = positionals.slice(1);
          const gens = meta.listGenerations(storage, 100);
          const gA = aId ? gens.find((g) => g.id === aId) : gens.at(-1);
          const gB = bId ? gens.find((g) => g.id === bId) : gens[0];
          outputResult({ base: gA ?? null, target: gB ?? null }, Boolean(values.json));
        } else {
          throw new Error("Usage: generations list|compare [ID_A ID_B]|run [--generations N]");
        }
      } finally {
        storage.close();
      }
      return true;
    }

    case "versions": {
      const { values, positionals, root } = parseCommon(args, { reason: { type: "string" } });
      const action = positionals[0] ?? "list";
      const storage = openStorage(root);
      const kernel = new RecoveryKernel();
      const promo = new PromotionManager();
      try {
        if (action === "list") {
          outputResult(
            {
              runtimeVersions: kernel.readState(),
              lineage: promo.listVersions(storage, values.limit ? Number(values.limit) : 50),
            },
            Boolean(values.json)
          );
        } else if (action === "activate") {
          const id = positionals[1];
          if (!id) throw new Error("Supply version ID: versions activate ID");
          const res = kernel.activateCandidateWithGuard(id);
          outputResult(res, Boolean(values.json));
          if (!res.activated) process.exitCode = 1;
        } else if (action === "rollback") {
          const id = positionals[1];
          if (id) {
            const res = promo.rollback(storage, id, String(values.reason ?? "CLI version rollback"));
            outputResult(res, Boolean(values.json));
          } else {
            const res = kernel.rollbackToStable(String(values.reason ?? "CLI runtime rollback"));
            outputResult(res, Boolean(values.json));
          }
        } else {
          throw new Error("Usage: versions list|activate ID|rollback [ID]");
        }
      } finally {
        storage.close();
      }
      return true;
    }

    case "budget": {
      const { values, positionals, root } = parseCommon(args);
      const action = positionals[0] ?? "status";
      const storage = openStorage(root);
      try {
        if (action === "status") {
          const mgr = new BudgetManager(root);
          outputResult({ status: mgr.getStatus(storage), records: listCostRecords(storage, 50) }, Boolean(values.json));
        } else {
          throw new Error("Usage: budget status");
        }
      } finally {
        storage.close();
      }
      return true;
    }

    case "perf": {
      const { values } = parseCommon(args);
      const repoRoot = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
      const report = runPerformanceBenchmarks(repoRoot);
      outputResult(report, Boolean(values.json));
      return true;
    }

    case "soak": {
      const { values, root } = parseCommon(args, {
        cycles: { type: "string" },
        days: { type: "string" },
      });
      if (values.days) {
        const d = Number(values.days) === 30 ? 30 : 7;
        outputResult(generateLongRunningSoakConfig(d, root), Boolean(values.json));
        return true;
      }
      const report = runAcceleratedSoakTest(root, {
        cycles: values.cycles ? Number(values.cycles) : 20,
        eventsPerCycle: 20,
        injectFaultEvery: 5,
      });
      outputResult(report, Boolean(values.json));
      if (!report.allIntegrityChecksPassed) process.exitCode = 1;
      return true;
    }

    case "config": {
      const { values, positionals, root } = parseCommon(args, { global: { type: "boolean" } });
      const action = positionals[0] ?? "show";
      if (action === "show") {
        outputResult(loadConfig(root).config, Boolean(values.json));
      } else if (action === "explain") {
        const loaded = loadConfig(root);
        outputResult(
          {
            globalPath: loaded.globalPath,
            projectPath: loaded.projectPath,
            hostPath: loaded.hostPath,
            warnings: loaded.warnings,
            sources: loaded.sources,
          },
          Boolean(values.json)
        );
      } else if (action === "migrate") {
        const loaded = loadConfig(root);
        const targetPath = values.global ? loaded.globalPath : loaded.projectPath;
        const raw = existsSync(targetPath) ? (JSON.parse(readFileSync(targetPath, "utf8")) as Record<string, unknown>) : {};
        const { migrated } = migrateConfigObject(raw);
        const saved = values.global ? saveGlobalConfig(migrated) : saveProjectConfig(root, migrated);
        outputResult({ migrated: true, path: targetPath, config: saved }, Boolean(values.json));
      } else {
        throw new Error("Usage: config show|explain|migrate [--global]");
      }
      return true;
    }

    case "eval-coding": {
      const { values } = parseCommon(args, {
        fixture: { type: "string" },
        skill: { type: "string" },
        host: { type: "string" },
        list: { type: "boolean" },
      });
      const repoRoot = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
      if (values.list) {
        outputResult({ fixtures: listCodingFixtures(repoRoot) }, Boolean(values.json));
        return true;
      }
      const report = await runCodingEvalSuite(repoRoot, {
        fixtureId: values.fixture ? String(values.fixture) : undefined,
        skill: values.skill ? String(values.skill) : undefined,
        host: values.host ? String(values.host) : undefined,
      });
      outputResult(report, Boolean(values.json));
      return true;
    }

    default:
      return false;
  }
}
