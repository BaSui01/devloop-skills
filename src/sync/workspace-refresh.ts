import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { git, revision } from "../../scripts/project-files.mjs";
import { analyzeProject, inspectContext } from "../context/project-context.js";
import { loadConfig } from "../core/config.js";
import type { SyncResult } from "../extraction/types.js";
import { computeImpactReport } from "../graph/impact.js";
import { GraphQueries } from "../storage/graph-queries.js";
import { openReadOnlyCodeDbIfReady, openStorage } from "../storage/store.js";
import { syncWorkspace } from "./sync-engine.js";
import { FileWatcher } from "./watcher.js";

export interface RefreshWorkspaceResult {
  root: string;
  contextChanged: string[];
  fingerprint: string;
  graphSync: SyncResult;
  stale: boolean;
  update: boolean;
  impacted: string[];
  staged: string[];
  headChanged: boolean;
}

/**
 * Unified workspace refresh: updates project context snapshot (`.agents/state/context-index.json`)
 * and incrementally synchronizes the SQLite code graph (`devloop.sqlite`) via `syncWorkspace`,
 * reporting changed/staged files, impacted downstream dependents, and HEAD changes.
 */
export async function refreshWorkspace(
  projectDir: string,
  options: { force?: boolean; dbPath?: string } = {},
): Promise<RefreshWorkspaceResult> {
  const root = realpathSync(projectDir);
  loadConfig(root);

  const curHead = revision(root).head ?? "";
  const rawStaged = git(root, "diff", "--cached", "--name-only", "-z");
  const staged = rawStaged
    ? rawStaged
        .split("\0")
        .filter((p) => p.length > 0)
        .sort()
    : [];

  let prevHead = "";
  const preImpacted = new Set<string>();
  const ctxPre = inspectContext(root);

  const preRo = openReadOnlyCodeDbIfReady(root, { dbPath: options.dbPath });
  if (preRo) {
    try {
      const preQueries = new GraphQueries(preRo.db);
      prevHead = preQueries.getMetadata("last_head_sha") ?? "";
      const dirtyCandidates = new Set<string>([...ctxPre.changed, ...staged]);
      for (const f of preQueries.getAllFiles()) {
        if (!existsSync(join(root, f.path))) {
          dirtyCandidates.add(f.path);
        }
      }
      for (const target of dirtyCandidates) {
        if (!existsSync(join(root, target))) {
          const rep = computeImpactReport(preQueries, root, target);
          for (const af of rep.affectedFiles) preImpacted.add(af);
        }
      }
    } finally {
      preRo.close();
    }
  }

  const headChanged = Boolean(prevHead && curHead && prevHead !== curHead);
  const ctxRes = analyzeProject(root, { force: Boolean(options.force), dryRun: false });
  const graphSync = await syncWorkspace(root, {
    force: Boolean(options.force),
    dbPath: options.dbPath,
  });

  if (curHead && curHead !== prevHead) {
    const s = openStorage(root, { dbPath: options.dbPath });
    try {
      new GraphQueries(s.db).setMetadata("last_head_sha", curHead);
    } finally {
      s.close();
    }
  }

  const postRo = openReadOnlyCodeDbIfReady(root, { dbPath: options.dbPath });
  if (postRo) {
    try {
      const postQueries = new GraphQueries(postRo.db);
      const changedTargets = new Set<string>([
        ...graphSync.changedFilePaths,
        ...staged,
      ]);
      for (const target of changedTargets) {
        if (existsSync(join(root, target))) {
          const rep = computeImpactReport(postQueries, root, target);
          for (const af of rep.affectedFiles) preImpacted.add(af);
        }
      }
    } finally {
      postRo.close();
    }
  }

  const inspect = inspectContext(root);
  const graphMutated =
    graphSync.filesAdded > 0 || graphSync.filesModified > 0 || graphSync.filesRemoved > 0;
  const update =
    graphMutated || ctxRes.changedFiles.length > 0 || headChanged || staged.length > 0;

  return {
    root,
    contextChanged: ctxRes.changedFiles,
    fingerprint: graphSync.fingerprint,
    graphSync,
    stale: inspect.stale,
    update,
    impacted: [...preImpacted].sort(),
    staged,
    headChanged,
  };
}

export async function runWatch(argv: string[] = process.argv.slice(2)): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      project: { type: "string", short: "p", default: "." },
      once: { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      debounce: { type: "string" },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });

  const projectRoot = realpathSync(values.project);

  if (values.once) {
    const res = await refreshWorkspace(projectRoot, { force: Boolean(values.force) });
    if (values.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(
        `Refreshed ${res.root}: scanned=${res.graphSync.filesScanned} added=${res.graphSync.filesAdded} modified=${res.graphSync.filesModified} removed=${res.graphSync.filesRemoved} skipped=${res.graphSync.filesSkipped} edges=${res.graphSync.edgesCreated} (${res.graphSync.durationMs}ms)`,
      );
    }
    return;
  }

  const debounceMs = values.debounce ? Math.max(100, Number(values.debounce) || 300) : undefined;
  const watcher = new FileWatcher(projectRoot, {
    debounceMs,
    initialSync: true,
    onSync: (res) => {
      if (values.json) {
        console.log(JSON.stringify(res));
      } else {
        console.log(
          `[watch] scanned=${res.filesScanned} +${res.filesAdded} ~${res.filesModified} -${res.filesRemoved} (${res.durationMs}ms)`,
        );
      }
    },
    onError: (err) => {
      console.error(`[watch] error: ${err.message}`);
    },
  });

  await watcher.start();
  console.log(`Watching ${projectRoot} for changes (Ctrl+C to stop)...`);

  await new Promise<void>((resolve) => {
    const shutdown = () => {
      watcher.close();
      resolve();
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}
