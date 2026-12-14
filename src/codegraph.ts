import { realpathSync } from "node:fs";
import {
  formatCallSitesMarkdown,
  formatExploreContextMarkdown,
  formatFileCyclesMarkdown,
  formatImpactMarkdown,
  formatNodeMarkdown,
  formatSearchResultsMarkdown,
} from "./context/formatter.js";
import { ContextBuilder, readNumberedCodeSlice } from "./context/context-builder.js";
import type {
  CodeEdgeKind,
  CodeNode,
  CodeNodeKind,
  ExploreContext,
  SearchResult,
  SyncResult,
} from "./extraction/types.js";
import {
  filesChangedSinceIndexed,
  fileDrift,
  normalizeDriftPath,
  type DriftIndex,
} from "./graph/file-drift.js";
import { buildCodeGraphAudit, type CodeGraphAuditReport, formatGraphAuditMarkdown } from "./graph/audit.js";
import { findFileCycles, type FileCyclesResult } from "./graph/file-cycles.js";
import { computeImpactReport, type FileImpactReport } from "./graph/impact.js";
import { lookupSymbols, resolveTargetNode } from "./graph/symbol-lookup.js";
import {
  GraphTraverser,
  type CalleeSiteItem,
  type CallSiteItem,
} from "./graph/traversal.js";
import { loadCodeGraphEngine } from "./lazy-engine.js";
import { GraphQueries, type GraphSummaryStats } from "./storage/graph-queries.js";
import { openReadOnlyCodeDbIfReady } from "./storage/store.js";
import type { FileWatcher, FileWatcherOptions } from "./sync/watcher.js";
import type { SyncWorkspaceOptions } from "./sync/sync-engine.js";
import type { EnrichWorkspaceOptions, EnrichWorkspaceResult } from "./resolution/rust-enricher.js";

export interface CodeGraphReaderOptions {
  dbPath?: string;
  autoSync?: boolean;
}

export interface ExploreResponse {
  context: ExploreContext;
  markdown: string;
}

export interface SearchResponse {
  results: SearchResult[];
  markdown: string;
}

export interface NodeInspectResponse {
  node: CodeNode | null;
  candidatesCount: number;
  children: CodeNode[];
  callers: CallSiteItem[];
  callees: CalleeSiteItem[];
  healedFiles: string[];
  markdown: string;
}

export interface CallersResponse {
  target: CodeNode | null;
  total: number;
  items: CallSiteItem[];
  hasMore: boolean;
  healedFiles: string[];
  markdown: string;
}

export interface CalleesResponse {
  source: CodeNode | null;
  total: number;
  items: CalleeSiteItem[];
  hasMore: boolean;
  healedFiles: string[];
  markdown: string;
}

export interface ImpactResponse {
  report: FileImpactReport;
  healedFiles: string[];
  markdown: string;
}

export interface CyclesResponse {
  result: FileCyclesResult;
  markdown: string;
}

export interface AuditResponse {
  audit: CodeGraphAuditReport;
  markdown: string;
}

/**
 * Lightweight read-side facade over the SQLite code graph.
 * Does NOT statically import web-tree-sitter, grammar WASMs, resolver, or watcher;
 * delegates to `loadCodeGraphEngine()` lazily only on sync or fileDrift repair.
 */
export class CodeGraphReader {
  readonly projectRoot: string;
  private readonly dbPath?: string;
  private readonly autoSync: boolean;

  constructor(projectDir: string, options: CodeGraphReaderOptions = {}) {
    this.projectRoot = realpathSync(projectDir);
    this.dbPath = options.dbPath;
    this.autoSync = options.autoSync !== false;
  }

  private openReadOnly(): { queries: GraphQueries; close(): void } | null {
    const handle = openReadOnlyCodeDbIfReady(this.projectRoot, { dbPath: this.dbPath });
    if (!handle) return null;
    return {
      queries: new GraphQueries(handle.db),
      close: handle.close,
    };
  }

  private async ensureReady(): Promise<{ queries: GraphQueries; close(): void } | null> {
    const existing = this.openReadOnly();
    if (existing) {
      // If DB schema is initialized but empty and autoSync is enabled, populate once
      const stats = existing.queries.getGraphSummaryStats();
      if (stats.filesCount > 0 || !this.autoSync) {
        return existing;
      }
      existing.close();
    } else if (!this.autoSync) {
      return null;
    }

    const engine = await loadCodeGraphEngine();
    await engine.syncWorkspace(this.projectRoot, { dbPath: this.dbPath });
    return this.openReadOnly();
  }

  private async healDriftedFiles(
    queries: GraphQueries,
    candidatePaths: readonly string[],
    allowMissingTarget = false,
  ): Promise<string[]> {
    if (!this.autoSync || candidatePaths.length === 0) return [];
    const driftIndex: DriftIndex = {
      getProjectRoot: () => this.projectRoot,
      getFile: (p) => queries.getFile(p),
    };
    const dirty: string[] = [];
    for (const p of candidatePaths) {
      const status = fileDrift(driftIndex, p);
      if (status === "changed" || (status === "missing" && !allowMissingTarget)) {
        dirty.push(p);
      }
    }
    if (dirty.length === 0) return [];
    const engine = await loadCodeGraphEngine();
    await engine.syncWorkspace(this.projectRoot, {
      dbPath: this.dbPath,
      paths: dirty,
    });
    return dirty;
  }

  async sync(options: Omit<SyncWorkspaceOptions, "dbPath"> = {}): Promise<SyncResult> {
    const engine = await loadCodeGraphEngine();
    return engine.syncWorkspace(this.projectRoot, { ...options, dbPath: this.dbPath });
  }

  async enrich(options: Omit<EnrichWorkspaceOptions, "dbPath"> = {}): Promise<EnrichWorkspaceResult> {
    const engine = await loadCodeGraphEngine();
    return engine.enrichWorkspace(this.projectRoot, { ...options, dbPath: this.dbPath });
  }

  async startWatcher(options: Omit<FileWatcherOptions, "dbPath"> = {}): Promise<FileWatcher> {
    const engine = await loadCodeGraphEngine();
    const watcher = new engine.FileWatcher(this.projectRoot, { ...options, dbPath: this.dbPath });
    await watcher.start();
    return watcher;
  }

  stats(): GraphSummaryStats | null {
    const ro = this.openReadOnly();
    if (!ro) return null;
    try {
      return ro.queries.getGraphSummaryStats();
    } finally {
      ro.close();
    }
  }

  async search(
    query: string,
    options: { kind?: CodeNodeKind; filePath?: string; limit?: number; includeGenerated?: boolean } = {},
  ): Promise<SearchResponse> {
    const ro = await this.ensureReady();
    if (!ro) {
      return { results: [], markdown: `No code graph indexed for \`${this.projectRoot}\`.` };
    }
    try {
      const fileFilter = options.filePath
        ? normalizeDriftPath(this.projectRoot, options.filePath)
        : undefined;
      let results = lookupSymbols(ro.queries, query, { ...options, filePath: fileFilter });
      const checkPaths = [
        ...new Set([
          ...(fileFilter ? [fileFilter] : []),
          ...results.slice(0, 12).map((r) => r.node.filePath),
        ]),
      ];
      const stale = filesChangedSinceIndexed(
        { getProjectRoot: () => this.projectRoot, getFile: (p) => ro.queries.getFile(p) },
        checkPaths,
      );
      if (stale.length > 0 && this.autoSync) {
        ro.close();
        const engine = await loadCodeGraphEngine();
        await engine.syncWorkspace(this.projectRoot, { dbPath: this.dbPath, paths: stale });
        const fresh = this.openReadOnly();
        if (!fresh) return { results: [], markdown: "Database unavailable after sync." };
        try {
          results = lookupSymbols(fresh.queries, query, { ...options, filePath: fileFilter });
          const gen = fresh.queries.getGeneratedPathsAmong(results.map((r) => r.node.filePath));
          return { results, markdown: formatSearchResultsMarkdown(query, results, gen) };
        } finally {
          fresh.close();
        }
      }
      const gen = ro.queries.getGeneratedPathsAmong(results.map((r) => r.node.filePath));
      return { results, markdown: formatSearchResultsMarkdown(query, results, gen) };
    } finally {
      ro.close();
    }
  }

  async explore(
    query: string,
    options: { maxTokens?: number; maxDepth?: number; maxNodes?: number; limit?: number; includeTests?: boolean } = {},
  ): Promise<ExploreResponse> {
    let ro = await this.ensureReady();
    if (!ro) {
      const empty: ExploreContext = {
        query,
        summary: "No code graph available.",
        entryPoints: [],
        subgraph: { nodes: new Map(), edges: [], roots: [] },
        codeBlocks: [],
        relatedFiles: [],
        staleFiles: [],
        warnings: ["Run sync/refresh first to index repository."],
        stats: { totalNodes: 0, totalEdges: 0, filesCount: 0, estimatedChars: 0, estimatedTokens: 0, truncated: false },
      };
      return { context: empty, markdown: formatExploreContextMarkdown(empty) };
    }

    let healed: string[] = [];
    try {
      const preCtx = new ContextBuilder(ro.queries, this.projectRoot).buildExploreContext(query, options);
      healed = await this.healDriftedFiles(ro.queries, preCtx.relatedFiles, false);
      if (healed.length === 0) {
        return { context: preCtx, markdown: formatExploreContextMarkdown(preCtx) };
      }
    } finally {
      ro.close();
    }

    ro = this.openReadOnly();
    if (!ro) throw new Error("Code graph database unavailable after incremental repair");
    try {
      const ctx = new ContextBuilder(ro.queries, this.projectRoot).buildExploreContext(query, {
        ...options,
        staleFiles: healed,
      });
      return { context: ctx, markdown: formatExploreContextMarkdown(ctx) };
    } finally {
      ro.close();
    }
  }

  async node(
    target: string,
    options: { filePath?: string; includeSource?: boolean; maxLines?: number } = {},
  ): Promise<NodeInspectResponse> {
    let ro = await this.ensureReady();
    if (!ro) {
      return {
        node: null,
        candidatesCount: 0,
        children: [],
        callers: [],
        callees: [],
        healedFiles: [],
        markdown: `Code graph not indexed yet.`,
      };
    }

    const hint = options.filePath ? normalizeDriftPath(this.projectRoot, options.filePath) : undefined;
    let healed: string[] = [];
    try {
      const probe = resolveTargetNode(ro.queries, target, hint);
      const inspectPaths = [
        ...(hint ? [hint] : []),
        ...(probe.node ? [probe.node.filePath] : []),
      ];
      healed = await this.healDriftedFiles(ro.queries, inspectPaths, false);
      if (healed.length === 0) {
        return this.assembleNodeResponse(ro.queries, probe.node, probe.candidates.length, options, healed);
      }
    } finally {
      ro.close();
    }

    ro = this.openReadOnly();
    if (!ro) throw new Error("Code graph database unavailable after incremental repair");
    try {
      const probe = resolveTargetNode(ro.queries, target, hint);
      return this.assembleNodeResponse(ro.queries, probe.node, probe.candidates.length, options, healed);
    } finally {
      ro.close();
    }
  }

  private assembleNodeResponse(
    queries: GraphQueries,
    node: CodeNode | null,
    candidatesCount: number,
    options: { includeSource?: boolean; maxLines?: number },
    healedFiles: string[],
  ): NodeInspectResponse {
    if (!node) {
      return {
        node: null,
        candidatesCount: 0,
        children: [],
        callers: [],
        callees: [],
        healedFiles,
        markdown: "Symbol not found in code graph.",
      };
    }
    const traverser = new GraphTraverser(queries);
    const children = traverser.getChildren(node.id);
    const callers = traverser.getCallSites(node.id, { limit: 15, nonTestFirst: true }).items;
    const callees = traverser.getCalleeSites(node.id, { limit: 15 }).items;
    const sliced =
      options.includeSource !== false
        ? readNumberedCodeSlice(
            this.projectRoot,
            node.filePath,
            node.startLine,
            node.endLine,
            options.maxLines ?? 65,
          )
        : null;
    const snippetBlock = sliced
      ? {
          filePath: node.filePath,
          startLine: sliced.startLine,
          endLine: sliced.endLine,
          language: node.language,
          content: sliced.content,
          node,
        }
      : null;

    return {
      node,
      candidatesCount,
      children,
      callers,
      callees,
      healedFiles,
      markdown: formatNodeMarkdown(node, {
        children,
        callers,
        callees,
        snippetBlock,
        candidatesCount,
      }),
    };
  }

  async callers(
    target: string,
    options: {
      filePath?: string;
      edgeKinds?: readonly CodeEdgeKind[];
      limit?: number;
      offset?: number;
      nonTestFirst?: boolean;
    } = {},
  ): Promise<CallersResponse> {
    let ro = await this.ensureReady();
    if (!ro) {
      return { target: null, total: 0, items: [], hasMore: false, healedFiles: [], markdown: "No code graph indexed." };
    }
    const hint = options.filePath ? normalizeDriftPath(this.projectRoot, options.filePath) : undefined;
    let healed: string[] = [];
    try {
      const probe = resolveTargetNode(ro.queries, target, hint);
      if (probe.node) {
        const pre = new GraphTraverser(ro.queries).getCallSites(probe.node.id, options);
        const filesToCheck = [probe.node.filePath, ...pre.items.map((i) => i.caller.filePath)];
        healed = await this.healDriftedFiles(ro.queries, [...new Set(filesToCheck)], false);
        if (healed.length === 0) {
          return {
            target: pre.target,
            total: pre.total,
            items: pre.items,
            hasMore: pre.hasMore,
            healedFiles: healed,
            markdown: pre.target
              ? formatCallSitesMarkdown("Callers", pre.target, "callers", pre.total, pre.items, pre.hasMore)
              : "Target symbol not found.",
          };
        }
      } else {
        return { target: null, total: 0, items: [], hasMore: false, healedFiles: [], markdown: `Target not found: ${target}` };
      }
    } finally {
      ro.close();
    }

    ro = this.openReadOnly();
    if (!ro) throw new Error("Code graph database unavailable after incremental repair");
    try {
      const probe = resolveTargetNode(ro.queries, target, hint);
      if (!probe.node) {
        return { target: null, total: 0, items: [], hasMore: false, healedFiles: healed, markdown: `Target not found after sync: ${target}` };
      }
      const res = new GraphTraverser(ro.queries).getCallSites(probe.node.id, options);
      return {
        target: res.target,
        total: res.total,
        items: res.items,
        hasMore: res.hasMore,
        healedFiles: healed,
        markdown: res.target
          ? formatCallSitesMarkdown("Callers", res.target, "callers", res.total, res.items, res.hasMore)
          : "Target symbol not found.",
      };
    } finally {
      ro.close();
    }
  }

  async callees(
    target: string,
    options: {
      filePath?: string;
      edgeKinds?: readonly CodeEdgeKind[];
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<CalleesResponse> {
    let ro = await this.ensureReady();
    if (!ro) {
      return { source: null, total: 0, items: [], hasMore: false, healedFiles: [], markdown: "No code graph indexed." };
    }
    const hint = options.filePath ? normalizeDriftPath(this.projectRoot, options.filePath) : undefined;
    let healed: string[] = [];
    try {
      const probe = resolveTargetNode(ro.queries, target, hint);
      if (probe.node) {
        healed = await this.healDriftedFiles(ro.queries, [probe.node.filePath], false);
        if (healed.length === 0) {
          const res = new GraphTraverser(ro.queries).getCalleeSites(probe.node.id, options);
          return {
            source: res.source,
            total: res.total,
            items: res.items,
            hasMore: res.hasMore,
            healedFiles: healed,
            markdown: res.source
              ? formatCallSitesMarkdown("Callees", res.source, "callees", res.total, res.items, res.hasMore)
              : "Source symbol not found.",
          };
        }
      } else {
        return { source: null, total: 0, items: [], hasMore: false, healedFiles: [], markdown: `Source not found: ${target}` };
      }
    } finally {
      ro.close();
    }

    ro = this.openReadOnly();
    if (!ro) throw new Error("Code graph database unavailable after incremental repair");
    try {
      const probe = resolveTargetNode(ro.queries, target, hint);
      if (!probe.node) {
        return { source: null, total: 0, items: [], hasMore: false, healedFiles: healed, markdown: `Source not found: ${target}` };
      }
      const res = new GraphTraverser(ro.queries).getCalleeSites(probe.node.id, options);
      return {
        source: res.source,
        total: res.total,
        items: res.items,
        hasMore: res.hasMore,
        healedFiles: healed,
        markdown: res.source
          ? formatCallSitesMarkdown("Callees", res.source, "callees", res.total, res.items, res.hasMore)
          : "Source symbol not found.",
      };
    } finally {
      ro.close();
    }
  }

  async impact(
    target: string,
    options: { maxDepth?: number; maxNodes?: number; maxEdges?: number } = {},
  ): Promise<ImpactResponse> {
    let ro = await this.ensureReady();
    if (!ro) {
      const empty: FileImpactReport = {
        target,
        kind: "file",
        exists: false,
        driftStatus: "unknown",
        affectedFiles: [],
        directFiles: [],
        tests: [],
        dependencies: [],
        callers: [],
        paths: {},
        truncated: false,
        visitedNodes: 0,
        traversedEdges: 0,
        fingerprint: null,
        warnings: ["No code graph indexed."],
      };
      return { report: empty, healedFiles: [], markdown: formatImpactMarkdown(empty) };
    }

    let healed: string[] = [];
    try {
      const pre = computeImpactReport(ro.queries, this.projectRoot, target, options);
      // Only auto-heal `changed` (edited) or newly untracked files; keep `missing` (deleted) intact so impact can report callers of a deleted file
      if (pre.driftStatus === "changed") {
        const normTarget = normalizeDriftPath(this.projectRoot, target);
        healed = await this.healDriftedFiles(ro.queries, [normTarget], true);
      }
      if (healed.length === 0) {
        return { report: pre, healedFiles: [], markdown: formatImpactMarkdown(pre) };
      }
    } finally {
      ro.close();
    }

    ro = this.openReadOnly();
    if (!ro) throw new Error("Code graph database unavailable after incremental repair");
    try {
      const report = computeImpactReport(ro.queries, this.projectRoot, target, options);
      return { report, healedFiles: healed, markdown: formatImpactMarkdown(report) };
    } finally {
      ro.close();
    }
  }

  async cycles(options: { limit?: number; includeGenerated?: boolean } = {}): Promise<CyclesResponse> {
    const ro = await this.ensureReady();
    if (!ro) {
      return {
        result: { cycles: [], totalSccCount: 0 },
        markdown: "No code graph indexed.",
      };
    }
    try {
      const result = findFileCycles(ro.queries, options);
      return { result, markdown: formatFileCyclesMarkdown(result) };
    } finally {
      ro.close();
    }
  }

  async audit(): Promise<AuditResponse> {
    const ro = await this.ensureReady();
    if (!ro) {
      return {
        audit: {
          ok: false,
          invariants: {
            integrityOk: false,
            integrityDetail: "No code graph indexed",
            foreignKeyViolations: 0,
            orphanEdges: 0,
            codeNodesCount: 0,
            ftsNodesCount: null,
            ftsInSync: false,
          },
          summary: {
            filesCount: 0,
            generatedFilesCount: 0,
            nodesCount: 0,
            edgesCount: 0,
            unresolvedPending: 0,
            unresolvedFailed: 0,
            fingerprint: null,
            edgeKindCounts: {},
          },
          resolutionDiagnostics: null,
          languages: [],
          filesWithErrors: [],
          sampleFailedRefs: [],
          warnings: ["No code graph indexed yet."],
        },
        markdown: "No code graph indexed.",
      };
    }
    try {
      const report = buildCodeGraphAudit(ro.queries);
      return { audit: report, markdown: formatGraphAuditMarkdown(report) };
    } finally {
      ro.close();
    }
  }
}

export function openCodeGraph(
  projectDir: string,
  options?: CodeGraphReaderOptions,
): CodeGraphReader {
  return new CodeGraphReader(projectDir, options);
}
