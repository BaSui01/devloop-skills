import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { openCodeGraph } from "../codegraph.js";

function usageText(): string {
  return [
    "DevLoop Code Graph CLI",
    "",
    "Usage:",
    "  devloop graph [--project dir] [--sync | --force] [--json]",
    "  devloop impact <file-or-symbol> [--project dir] [--depth N] [--json]",
    "  devloop explore <query> [--project dir] [--tokens N] [--depth N] [--json]",
    "  devloop search <query> [--project dir] [--kind K] [--limit N] [--json]",
    "  devloop node <target> [--project dir] [--file path] [--json]",
    "  devloop callers <target> [--project dir] [--limit N] [--offset N] [--json]",
    "  devloop callees <target> [--project dir] [--limit N] [--offset N] [--json]",
    "  devloop cycles [--project dir] [--limit N] [--json]",
    "  devloop graph audit [--project dir] [--db path] [--json]",
    "  devloop graph enrich [--project dir] [--db path] [--mode auto|lsp|expand] [--limit N] [--target-dir dir] [--ready-timeout ms] [--json]",
  ].join("\n");
}

export async function runGraph(argv: string[] = process.argv.slice(2)): Promise<unknown> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      project: { type: "string", short: "p", default: "." },
      db: { type: "string" },
      file: { type: "string", short: "f" },
      kind: { type: "string" },
      sync: { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      depth: { type: "string" },
      limit: { type: "string" },
      offset: { type: "string" },
      tokens: { type: "string" },
      mode: { type: "string" },
      "target-dir": { type: "string" },
      "ready-timeout": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
    allowPositionals: true,
    strict: false,
  });

  if (values.help) {
    console.log(usageText());
    return undefined;
  }

  const root = realpathSync(String(values.project ?? "."));
  const dbPath = values.db ? resolve(String(values.db)) : undefined;
  const reader = openCodeGraph(root, dbPath ? { dbPath } : undefined);
  const effectivePos = positionals[0] === "graph" ? positionals.slice(1) : positionals;
  const sub = effectivePos[0] ?? "sync";
  const restArg = effectivePos.slice(1).join(" ").trim();
  const limit = values.limit ? Math.max(1, Number(values.limit) || 25) : undefined;
  const offset = values.offset ? Math.max(0, Number(values.offset) || 0) : undefined;
  const maxDepth = values.depth ? Math.max(1, Number(values.depth) || 4) : undefined;
  const maxTokens = values.tokens ? Math.max(250, Number(values.tokens) || 1800) : undefined;

  if (sub === "impact") {
    const target = restArg || String(values.file ?? "");
    if (!target) {
      throw new Error("Missing target file or symbol for `impact`.");
    }
    const res = await reader.impact(target, { maxDepth });
    console.log(values.json ? JSON.stringify(res.report, null, 2) : res.markdown);
    return res.report;
  }

  if (sub === "explore") {
    if (!restArg) throw new Error("Missing query for `explore`.");
    const res = await reader.explore(restArg, { maxTokens, maxDepth, limit });
    const payload = {
      query: res.context.query,
      summary: res.context.summary,
      entryPoints: res.context.entryPoints,
      relatedFiles: res.context.relatedFiles,
      staleFiles: res.context.staleFiles,
      stats: res.context.stats,
      codeBlocks: res.context.codeBlocks,
    };
    console.log(values.json ? JSON.stringify(payload, null, 2) : res.markdown);
    return payload;
  }

  if (sub === "search") {
    if (!restArg) throw new Error("Missing query for `search`.");
    const res = await reader.search(restArg, {
      filePath: typeof values.file === "string" ? values.file : undefined,
      limit,
    });
    console.log(values.json ? JSON.stringify(res.results, null, 2) : res.markdown);
    return res.results;
  }

  if (sub === "node") {
    const target = restArg || String(values.file ?? "");
    if (!target) throw new Error("Missing target for `node`.");
    const res = await reader.node(target, {
      filePath: typeof values.file === "string" ? values.file : undefined,
    });
    const payload = {
      node: res.node,
      candidatesCount: res.candidatesCount,
      children: res.children,
      callers: res.callers,
      callees: res.callees,
    };
    console.log(values.json ? JSON.stringify(payload, null, 2) : res.markdown);
    return payload;
  }

  if (sub === "callers") {
    const target = restArg || String(values.file ?? "");
    if (!target) throw new Error("Missing target for `callers`.");
    const res = await reader.callers(target, {
      filePath: typeof values.file === "string" ? values.file : undefined,
      limit,
      offset,
    });
    console.log(values.json ? JSON.stringify(res, null, 2) : res.markdown);
    return res;
  }

  if (sub === "callees") {
    const target = restArg || String(values.file ?? "");
    if (!target) throw new Error("Missing target for `callees`.");
    const res = await reader.callees(target, {
      filePath: typeof values.file === "string" ? values.file : undefined,
      limit,
      offset,
    });
    console.log(values.json ? JSON.stringify(res, null, 2) : res.markdown);
    return res;
  }

  if (sub === "cycles") {
    const res = await reader.cycles({ limit });
    console.log(values.json ? JSON.stringify(res.result, null, 2) : res.markdown);
    return res.result;
  }

  if (sub === "audit") {
    const res = await reader.audit();
    console.log(values.json ? JSON.stringify(res.audit, null, 2) : res.markdown);
    return res.audit;
  }

  if (sub === "enrich") {
    const rawMode = String(values.mode ?? "auto");
    const mode = rawMode === "lsp" || rawMode === "expand" ? rawMode : "auto";
    const cargoTargetDir = values["target-dir"] ? String(values["target-dir"]) : undefined;
    const readyTimeoutMs = values["ready-timeout"]
      ? Math.max(1000, Number(values["ready-timeout"]) || 12_000)
      : undefined;
    const res = await reader.enrich({
      mode,
      cargoTargetDir,
      readyTimeoutMs,
      maxMacroQueries: limit,
      maxTraitQueries: limit,
      maxRefQueries: limit,
    });
    console.log(values.json ? JSON.stringify(res, null, 2) : res.markdown);
    return res;
  }

  if (sub === "stats" && !values.sync && !values.force) {
    const st = reader.stats();
    if (st) {
      console.log(values.json ? JSON.stringify(st, null, 2) : `Files=${st.filesCount} Nodes=${st.nodesCount} Edges=${st.edgesCount} Fingerprint=${st.fingerprint ?? "none"}`);
      return st;
    }
  }

  // Default or explicit `sync`: run incremental sync
  const syncRes = await reader.sync({ force: Boolean(values.force) });
  if (values.json) {
    console.log(JSON.stringify(syncRes, null, 2));
  } else {
    console.log(
      `Synced ${root}: scanned=${syncRes.filesScanned} +${syncRes.filesAdded} ~${syncRes.filesModified} -${syncRes.filesRemoved} skipped=${syncRes.filesSkipped} nodes=${syncRes.nodesCreated} edges=${syncRes.edgesCreated} (${syncRes.durationMs}ms)`,
    );
  }
  return syncRes;
}
