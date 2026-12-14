import { evolutionReport } from "../scripts/insights.mjs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { DEVLOOP_VERSION } from "./core/types.js";
import { openCodeGraph } from "./codegraph.js";
import { inspectContext } from "./context/project-context.js";
import type { CodeNodeKind } from "./extraction/types.js";
import { executeTask } from "../scripts/tasks.mjs";
import { addMemory, recall } from "../scripts/memory.mjs";
import { inspectVisual } from "../scripts/visual.mjs";
import { designCatalog } from "./design.js";
import { buildContext, contracts, domain, trace } from "./knowledge/index.js";
import { testPlan } from "./testing.js";
import { reviewChanges, health } from "./health.js";
import { argumentsFor, display, listed } from "./common.js";
import { installMcp, appSetup } from "./host-config.js";
import { openStorage } from "./storage/store.js";
import { collectSystemHealth } from "./observability/metrics-and-soak.js";
import { BudgetManager } from "./budgeting/manager.js";
import { listEvents } from "./events/bus.js";
import { PersistentTaskQueue } from "./runtime/queue.js";
import { KnowledgeLifecycleManager } from "./learning/knowledge-lifecycle.js";
import { compute25Metrics } from "./evaluation/metrics.js";
import { MetaEvolutionEngine } from "./meta-evolution/engine.js";
import { PromotionManager } from "./deployment/manager.js";
import { SelfDevelopmentController } from "./self-development/controller.js";
import { AutonomyCoordinator } from "./autonomy/coordinator.js";
import { PolicyEngine } from "./governance/policy-engine.js";
import {
  checkDebugDiagnosisGate,
  checkDestructiveGit,
  classifyUserIntent,
  evaluateStopGate,
  validateSubagentReceipt,
} from "./governance/workflow-guard.js";
import { resolveProjectGates, runTieredGates } from "./execution/tiered-gates.js";
import { loadConfig } from "./core/config.js";

const message = (data: unknown) => {
  const raw = JSON.stringify(data);
  const text = raw.length <= 100000 ? raw : JSON.stringify({ truncated: true, preview: raw.slice(0, 90000) });
  return { content: [{ type: "text" as const, text }] };
};

const markdownResult = (text: string) => ({ content: [{ type: "text" as const, text }] });

export function createMcp(root: string, writable = false, browser = false, gates = new Map<string, string[]>()) {
  const server = new McpServer({ name: "devloop-skills", version: DEVLOOP_VERSION });
  server.registerTool("evolution_report", { description: "Read local completion, retrieval and recovery metrics by version." }, async () =>
    message(evolutionReport(root))
  );
  const input = z.string().trim().min(1).max(4000);
  const paths = z.array(input).max(50);
  const positive = z.number().int().nonnegative();
  const limitParam = positive.min(1).max(200);
  const task = (action: string, ...args: string[]) => executeTask([action, "--project", root, ...args]);
  const role = z.enum(["researcher", "architect", "designer", "implementer", "backend-developer", "frontend-developer", "browser-verifier", "reviewer"]);
  const strings = (name: string, values: string[]) => values.flatMap((item) => [name, item]);
  const graphReader = () => openCodeGraph(root);

  // Existing v0.4 - v0.6 tools (preserved)
  server.registerTool("project_analyze", { description: "Read the current project and check index freshness." }, async () => {
    const { ok, files, changed, stack, commands, fingerprint, issues } = inspectContext(root);
    return message({ root, ok, files, changed: changed.slice(0, 100), stack, commands, fingerprint, issues, writable, browser, gates: [...gates.keys()] });
  });
  server.registerTool(
    "project_context",
    {
      description: "Rank relevant project sources, peers, decisions and tests.",
      inputSchema: {
        goal: input,
        scope: paths.optional(),
        maxTokens: z.number().int().min(256).max(50000).optional(),
      },
    },
    async ({ goal, ...opts }) => message(await buildContext(root, goal, opts))
  );
  server.registerTool(
    "graph_explore",
    {
      description: "Explore the codebase for a query using FTS5, camelCase segment recall, and bounded BFS slices.",
      inputSchema: {
        query: input,
        maxTokens: z.number().int().min(250).max(12000).default(1800),
        maxDepth: z.number().int().min(1).max(4).default(2),
        limit: z.number().int().min(1).max(25).default(8),
        includeTests: z.boolean().default(false),
        format: z.enum(["markdown", "json"]).default("markdown"),
      },
    },
    async ({ query, maxTokens, maxDepth, limit, includeTests, format }) => {
      const res = await graphReader().explore(query, { maxTokens, maxDepth, limit, includeTests });
      return format === "json"
        ? message({
            query: res.context.query,
            summary: res.context.summary,
            entryPoints: res.context.entryPoints,
            relatedFiles: res.context.relatedFiles,
            staleFiles: res.context.staleFiles,
            stats: res.context.stats,
            codeBlocks: res.context.codeBlocks,
          })
        : markdownResult(res.markdown);
    }
  );
  server.registerTool(
    "graph_search",
    {
      description: "Search indexed symbols by exact name, FTS5, camelCase/PascalCase segments, and object members.",
      inputSchema: {
        query: input,
        kind: input.optional(),
        filePath: input.optional(),
        limit: limitParam.default(20),
        includeGenerated: z.boolean().default(false),
        format: z.enum(["markdown", "json"]).default("markdown"),
      },
    },
    async ({ query, kind, filePath, limit, includeGenerated, format }) => {
      const res = await graphReader().search(query, {
        kind: kind as CodeNodeKind | undefined,
        filePath,
        limit,
        includeGenerated,
      });
      return format === "json"
        ? message({ count: res.results.length, results: res.results })
        : markdownResult(res.markdown);
    }
  );
  server.registerTool(
    "graph_node",
    {
      description: "Inspect a symbol or file:line with stat-verified source slice, members, callers, and callees.",
      inputSchema: {
        target: input,
        filePath: input.optional(),
        includeSource: z.boolean().default(true),
        maxLines: z.number().int().min(5).max(200).default(65),
        format: z.enum(["markdown", "json"]).default("markdown"),
      },
    },
    async ({ target, filePath, includeSource, maxLines, format }) => {
      const res = await graphReader().node(target, { filePath, includeSource, maxLines });
      return format === "json" ? message(res) : markdownResult(res.markdown);
    }
  );
  server.registerTool(
    "graph_callers",
    {
      description: "Find callers of a symbol or file (non-test files prioritized) with exact call-site line numbers.",
      inputSchema: {
        target: input,
        filePath: input.optional(),
        limit: limitParam.default(25),
        offset: positive.default(0),
        nonTestFirst: z.boolean().default(true),
        format: z.enum(["markdown", "json"]).default("markdown"),
      },
    },
    async ({ target, filePath, limit, offset, nonTestFirst, format }) => {
      const res = await graphReader().callers(target, { filePath, limit, offset, nonTestFirst });
      return format === "json" ? message(res) : markdownResult(res.markdown);
    }
  );
  server.registerTool(
    "graph_callees",
    {
      description: "Find callees invoked or referenced by a symbol or file with call-site line numbers.",
      inputSchema: {
        target: input,
        filePath: input.optional(),
        limit: limitParam.default(25),
        offset: positive.default(0),
        format: z.enum(["markdown", "json"]).default("markdown"),
      },
    },
    async ({ target, filePath, limit, offset, format }) => {
      const res = await graphReader().callees(target, { filePath, limit, offset });
      return format === "json" ? message(res) : markdownResult(res.markdown);
    }
  );
  server.registerTool(
    "graph_impact",
    {
      description: "Compute bounded reverse-dependency impact (files, callers, tests) for a relative path or symbol.",
      inputSchema: {
        path: input,
        maxDepth: z.number().int().min(1).max(8).default(4),
        maxNodes: z.number().int().min(10).max(10000).optional(),
        format: z.enum(["markdown", "json"]).default("markdown"),
      },
    },
    async ({ path, maxDepth, maxNodes, format }) => {
      const res = await graphReader().impact(path, { maxDepth, maxNodes });
      return format === "json" ? message(res.report) : markdownResult(res.markdown);
    }
  );
  server.registerTool(
    "graph_cycles",
    {
      description: "Detect circular file import/export strongly-connected components via Tarjan SCC.",
      inputSchema: {
        limit: limitParam.default(30),
        includeGenerated: z.boolean().default(false),
        format: z.enum(["markdown", "json"]).default("markdown"),
      },
    },
    async ({ limit, includeGenerated, format }) => {
      const res = await graphReader().cycles({ limit, includeGenerated });
      return format === "json" ? message(res.result) : markdownResult(res.markdown);
    }
  );
  server.registerTool("business_trace", { description: "Trace route or domain evidence.", inputSchema: { query: input } }, async ({ query }) =>
    message(await trace(root, query))
  );
  server.registerTool(
    "project_contracts",
    {
      description: "Match source API registrations and clients (supports summary and pagination).",
      inputSchema: {
        summary: z.boolean().default(false),
        offset: positive.default(0),
        limit: limitParam.default(40),
      },
    },
    async ({ summary, offset, limit }) => {
      const data = contracts(root);
      if (summary) {
        return message({
          summary: true,
          routes: data.routes,
          clients: data.clients,
          declarations: data.declarations,
          totalLinks: data.links.length,
          totalGaps: data.gaps.length,
          sampleGaps: data.gaps.slice(0, 10),
          warnings: data.warnings,
        });
      }
      return message({
        totalLinks: data.links.length,
        totalGaps: data.gaps.length,
        offset,
        limit,
        hasMore: offset + limit < data.links.length || offset + limit < data.gaps.length,
        links: data.links.slice(offset, offset + limit),
        gaps: data.gaps.slice(offset, offset + limit),
        warnings: data.warnings,
      });
    }
  );
  server.registerTool(
    "project_domain",
    {
      description: "Find business entities and process evidence (supports summary and pagination).",
      inputSchema: {
        summary: z.boolean().default(false),
        offset: positive.default(0),
        limit: limitParam.default(40),
      },
    },
    async ({ summary, offset, limit }) => {
      const data = domain(root);
      const counts = {
        routes: data.routes.length,
        clients: data.clients.length,
        declarations: data.declarations.length,
        schemas: data.schemas.length,
        permissions: data.permissions.length,
        states: data.states.length,
        effects: data.effects.length,
      };
      if (summary) {
        return message({ fingerprint: data.fingerprint, summary: true, counts, warnings: data.warnings });
      }
      const slice = <T>(arr: readonly T[]) => arr.slice(offset, offset + limit);
      return message({
        fingerprint: data.fingerprint,
        offset,
        limit,
        counts,
        hasMore: Object.values(counts).some((c) => offset + limit < c),
        routes: slice(data.routes),
        clients: slice(data.clients),
        declarations: slice(data.declarations),
        schemas: slice(data.schemas),
        permissions: slice(data.permissions),
        states: slice(data.states),
        effects: slice(data.effects),
        warnings: data.warnings,
      });
    }
  );
  server.registerTool(
    "design_inspect",
    {
      description: "Inventory components, references and design tokens (supports summary and pagination).",
      inputSchema: {
        summary: z.boolean().default(false),
        offset: positive.default(0),
        limit: limitParam.default(40),
      },
    },
    async ({ summary, offset, limit }) => {
      const data = designCatalog(root);
      const counts = {
        components: data.components.length,
        references: data.references.length,
        tokens: data.tokens.length,
        layout: data.layout.length,
        accessibility: data.accessibility.length,
      };
      if (summary) {
        return message({ fingerprint: data.fingerprint, summary: true, counts, warnings: data.warnings });
      }
      const slice = <T>(arr: readonly T[]) => arr.slice(offset, offset + limit);
      return message({
        fingerprint: data.fingerprint,
        offset,
        limit,
        counts,
        hasMore: Object.values(counts).some((c) => offset + limit < c),
        components: slice(data.components),
        references: slice(data.references),
        tokens: slice(data.tokens),
        layout: slice(data.layout),
        accessibility: slice(data.accessibility),
        warnings: data.warnings,
      });
    }
  );
  if (browser) {
    server.registerTool(
      "design_compare",
      {
        description: "Compare a local browser view with a named baseline.",
        inputSchema: {
          url: input,
          name: input,
          selectors: paths.optional(),
        },
      },
      async ({ url, name, selectors }) => {
        const result = await inspectVisual(["compare", "--project", root, "--name", name, "--url", url, ...strings("--selector", selectors ?? [])]);
        return message({
          ok: result.ok,
          report: result.report,
          frames: result.frames.map((f: { id: string; issues: string[] }) => ({ id: f.id, issues: f.issues })),
        });
      }
    );
  }
  server.registerTool("memory_search", { description: "Find active decisions and recheck stale sources.", inputSchema: { query: input } }, async ({ query }) =>
    message(recall(root, query))
  );
  if (writable) {
    server.registerTool(
      "memory_record",
      {
        description: "Save a confirmed decision with source evidence.",
        inputSchema: {
          text: input,
          source: paths.default([]),
          kind: z.enum(["decision", "rule", "pitfall"]).default("decision"),
        },
      },
      async ({ text, ...values }) => {
        return message(addMemory(root, text, values));
      }
    );
    server.registerTool(
      "task_create",
      { description: "Start an authorized project task.", inputSchema: { goal: input, scope: paths, criteria: paths.min(1) } },
      async ({ goal, scope, criteria }) => {
        return message(task("start", goal, ...strings("--scope", scope), ...strings("--accept", criteria)));
      }
    );
  }
  server.registerTool("task_resume", { description: "Read the current task, pending checks and handoff." }, async () => message(task("status")));
  server.registerTool(
    "task_dispatch",
    { description: "Prepare a scoped assignment for a host role. The calling host delegates it.", inputSchema: { role } },
    async ({ role }) => message({ role, brief: task("brief", role).brief })
  );
  if (writable) {
    server.registerTool(
      "verification_run",
      { description: "Run a named, operator-supplied command on the active task.", inputSchema: { gate: input } },
      async ({ gate }) => {
        const command = gates.get(gate);
        if (!command) throw new Error("Gate not configured");
        return message(task("check", "--gate", gate, "--", ...command));
      }
    );
    server.registerTool(
      "task_complete",
      { description: "Complete a verified task with evidence per criterion.", inputSchema: { evidence: paths.min(1) } },
      async ({ evidence }) => {
        return message(task("complete", ...strings("--evidence", evidence)));
      }
    );
    server.registerTool(
      "graph_enrich",
      {
        description: "Run offline compiler enrichment (rust-analyzer LSP / cargo expand) to index macro-generated Rust symbols and trait implementations.",
        inputSchema: {
          mode: z.enum(["auto", "lsp", "expand"]).default("auto"),
          maxQueries: limitParam.default(60),
          format: z.enum(["markdown", "json"]).default("markdown"),
        },
      },
      async ({ mode, maxQueries, format }) => {
        const res = await graphReader().enrich({
          mode,
          maxMacroQueries: maxQueries,
          maxTraitQueries: maxQueries,
          maxRefQueries: maxQueries,
        });
        return format === "json" ? message(res) : markdownResult(res.markdown);
      }
    );
  }
  server.registerTool("review_changes", { description: "Review Git changes and related static findings." }, async () => message(await reviewChanges(root)));
  server.registerTool(
    "audit_project",
    { description: "Audit source and project policy.", inputSchema: { deep: z.boolean().default(false) } },
    async ({ deep }) => message(await health(root, { deep }))
  );
  server.registerTool(
    "test_plan",
    { description: "Recommend regression tests for changes.", inputSchema: { files: paths.optional() } },
    async ({ files }) => message(await testPlan(root, files))
  );
  server.registerTool("snow_app_setup", { description: "Read native Snow App role and hook settings for config-manage." }, async () =>
    message(appSetup(root))
  );

  // New v1.0.0 Read-Only Structured Tools
  server.registerTool("system_health", { description: "Inspect SQLite integrity, RecoveryKernel, daemon and budget health." }, async () =>
    message(collectSystemHealth(root))
  );
  server.registerTool("budget_status", { description: "Inspect multi-period resource and cost budgets." }, async () => {
    const s = openStorage(root);
    try {
      return message(new BudgetManager(root).getStatus(s));
    } finally {
      s.close();
    }
  });
  server.registerTool(
    "events_list",
    {
      description: "Query unified DevLoop events from SQLite with pagination.",
      inputSchema: { type: input.optional(), taskId: input.optional(), limit: positive.min(1).max(200).default(50), offset: positive.default(0) },
    },
    async ({ type, taskId, limit, offset }) => {
      const s = openStorage(root);
      try {
        return message(listEvents(s, { projectId: s.projectId, type, taskId, limit, offset }));
      } finally {
        s.close();
      }
    }
  );
  server.registerTool(
    "queue_list",
    {
      description: "Inspect persistent priority task queue and dead-letter jobs.",
      inputSchema: { status: input.optional(), limit: positive.min(1).max(200).default(50) },
    },
    async ({ status, limit }) => {
      const s = openStorage(root);
      const q = new PersistentTaskQueue();
      try {
        return message({ queue: q.list(s, { status, limit }), deadLetters: q.listDeadLetters(s, 20) });
      } finally {
        s.close();
      }
    }
  );
  server.registerTool(
    "knowledge_status",
    {
      description: "Inspect long-term memory types, confidence, staleness and quarantine state (supports summary and pagination).",
      inputSchema: {
        summary: z.boolean().default(false),
        offset: positive.default(0),
        limit: limitParam.default(25),
      },
    },
    async ({ summary, offset, limit }) => {
      const s = openStorage(root);
      try {
        const allMemories = new KnowledgeLifecycleManager().queryMemories(s, {
          includePending: true,
          includeStale: true,
          includeQuarantined: true,
          limit: 500,
        });
        if (summary) {
          const byStatus: Record<string, number> = {};
          for (const m of allMemories) {
            byStatus[m.status] = (byStatus[m.status] ?? 0) + 1;
          }
          return message({ total: allMemories.length, summary: true, byStatus });
        }
        return message({
          total: allMemories.length,
          offset,
          limit,
          hasMore: offset + limit < allMemories.length,
          memories: allMemories.slice(offset, offset + limit),
        });
      } finally {
        s.close();
      }
    }
  );
  server.registerTool("evolve_status", { description: "Inspect 25-dimension evolution metrics, efficiency, active canaries and goals." }, async () => {
    const s = openStorage(root);
    try {
      return message({
        metrics25: compute25Metrics(s),
        efficiency: new MetaEvolutionEngine().analyzeEfficiency(s),
        canaries: s.queryPaged("canary_results", { whereSql: "project_id = ?", params: [s.projectId], limit: 20 }).items,
        goals: s.queryPaged("evolution_goals", { whereSql: "project_id = ?", params: [s.projectId], orderBy: "priority DESC", limit: 20 }).items,
      });
    } finally {
      s.close();
    }
  });
  server.registerTool("generations_list", { description: "List recursive meta-evolution generations and parent-child code lineage." }, async () => {
    const s = openStorage(root);
    try {
      return message(new MetaEvolutionEngine().listGenerations(s, 50));
    } finally {
      s.close();
    }
  });
  server.registerTool("versions_list", { description: "List promoted versions, snapshots and rollback records." }, async () => {
    const s = openStorage(root);
    try {
      return message({
        lineage: new PromotionManager().listVersions(s, 50),
        rollbacks: s.queryPaged("rollback_records", { whereSql: "project_id = ?", params: [s.projectId], orderBy: "created_at DESC", limit: 20 }).items,
      });
    } finally {
      s.close();
    }
  });
  server.registerTool("self_inspect", { description: "Inspect framework source health, test gaps and improvement candidates." }, async () => {
    const s = openStorage(root);
    try {
      return message(new SelfDevelopmentController().inspectSelfSource(root, s));
    } finally {
      s.close();
    }
  });
  server.registerTool(
    "workflow_guard_check",
    {
      description: "Run host-agnostic workflow guard checks (stop gate, destructive git, diagnosis gate, intent classify, or receipt check).",
      inputSchema: {
        mode: z.enum(["stop", "guard", "classify", "evidence"]),
        command: input.optional(),
        targetPath: input.optional(),
        message: input.optional(),
        summary: input.optional(),
      },
    },
    async ({ mode, command, targetPath, message: userMsg, summary }) => {
      if (mode === "stop") return message(evaluateStopGate(root));
      if (mode === "classify") return message(classifyUserIntent(userMsg ?? ""));
      if (mode === "evidence") return message(validateSubagentReceipt(summary ?? ""));
      const gitRes = command ? checkDestructiveGit(command) : { allowed: true };
      if (!gitRes.allowed) return message(gitRes);
      const diagRes = targetPath ? checkDebugDiagnosisGate(root, targetPath) : { allowed: true };
      return message(diagRes);
    }
  );

  // Policy-guarded write tools (require --allow-write)
  if (writable) {
    server.registerTool(
      "queue_enqueue",
      {
        description: "Enqueue a prioritized autonomous task into the persistent queue.",
        inputSchema: {
          goal: input,
          priority: z.number().int().min(1).max(1000).default(100),
          mode: z.enum(["manual", "assisted", "autonomous", "continuous"]).default("autonomous"),
        },
      },
      async ({ goal, priority, mode }) => {
        const s = openStorage(root);
        try {
          return message(new PersistentTaskQueue().enqueue(s, { goal, priority, mode, trigger: "mcp" }));
        } finally {
          s.close();
        }
      }
    );
    server.registerTool("autonomy_once", { description: "Run one bounded autonomous feedback, learning and maintenance cycle." }, async () => {
      const s = openStorage(root);
      try {
        return message(new AutonomyCoordinator().runCycle(s, { applySkills: false }));
      } finally {
        s.close();
      }
    });
    server.registerTool(
      "evolve_rollback",
      { description: "Roll back a promoted version to its previous snapshot within policy.", inputSchema: { versionId: input, reason: input } },
      async ({ versionId, reason }) => {
        const s = openStorage(root);
        try {
          const verdict = new PolicyEngine(root).evaluate(
            { actor: "mcp", origin: "user_goal", action: "rollback", projectDir: root, target: versionId },
            s
          );
          if (!verdict.allowed) throw new Error(verdict.reason);
          return message(new PromotionManager().rollback(s, versionId, reason));
        } finally {
          s.close();
        }
      }
    );
    server.registerTool(
      "task_diagnose",
      {
        description: "Record confirmed root cause during diagnose phase and reopen the task for repair.",
        inputSchema: { reason: input },
      },
      async ({ reason }) => message(task("retry", "--reason", reason))
    );
    server.registerTool(
      "verification_run_auto",
      {
        description: "Run configured tiered verification gates (and server --gate commands) in fast -> test -> build -> e2e order.",
        inputSchema: { failFast: z.boolean().default(true) },
      },
      async ({ failFast }) => {
        const cfg = loadConfig(root).config;
        const { gates: configured } = resolveProjectGates(root);
        const merged = [...configured];
        for (const [name, cmd] of gates.entries()) {
          if (!merged.some((g) => g.name === name)) {
            merged.push({ name, tier: "test", command: cmd, timeoutSeconds: 300, required: true });
          }
        }
        const report = runTieredGates(root, merged, {
          failFast,
          allowedCommands: cfg.policy.allowedCommands,
        });
        return message(report);
      }
    );
  }

  return server;
}

export async function runMcp(argv: string[]) {
  const { root, items, flags } = argumentsFor(argv, {
    target: { type: "string" },
    "allow-write": { type: "boolean" },
    "allow-browser": { type: "boolean" },
    "dry-run": { type: "boolean" },
    gate: { type: "string", multiple: true },
  });
  if (flags.help || !items.length)
    return console.log(
      "mcp serve [--project DIR] [--allow-write] [--allow-browser] [--gate name=JSON-argv]\nmcp install --target all|snow-cli|snow-app|codex|antigravity|json [--dry-run] [--allow-write]"
    );
  if (items.length !== 1) throw new Error("Choose mcp serve or install");
  if (items[0] === "install") return display(installMcp(root, String(flags.target ?? "json"), !!flags["allow-write"], !!flags["dry-run"]));
  if (items[0] !== "serve") throw new Error("Choose mcp serve or install");
  const gates = new Map<string, string[]>();
  for (const spec of listed(flags.gate)) {
    const i = spec.indexOf("=");
    const key = spec.slice(0, i);
    const cmd = JSON.parse(spec.slice(i + 1));
    if (i <= 0 || !/^[\w.-]+$/.test(key) || !Array.isArray(cmd) || !cmd.length || !cmd.every((s) => typeof s === "string") || gates.has(key))
      throw new Error("Invalid gate specification");
    gates.set(key, cmd);
  }
  await createMcp(root, !!flags["allow-write"], !!flags["allow-browser"], gates).connect(new StdioServerTransport());
}
