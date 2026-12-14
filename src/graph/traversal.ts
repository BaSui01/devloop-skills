import type {
  CodeEdge,
  CodeEdgeKind,
  CodeNode,
  Subgraph,
  TraversalOptions,
} from "../extraction/types.js";
import { isTestFile } from "../search/query-utils.js";
import type { GraphQueries } from "../storage/graph-queries.js";

export const DEFAULT_IMPACT_MAX_NODES = 10_000;
export const DEFAULT_IMPACT_MAX_EDGES = 50_000;

export interface CallSiteItem {
  caller: CodeNode;
  edgeKind: CodeEdgeKind;
  callSiteLines: number[];
  callCount: number;
  isTest: boolean;
  isGenerated: boolean;
  viaTrait?: string;
}

export interface CalleeSiteItem {
  callee: CodeNode;
  edgeKind: CodeEdgeKind;
  callSiteLines: number[];
  callCount: number;
  isTest: boolean;
  isGenerated: boolean;
}

export interface BoundedImpactResult {
  roots: CodeNode[];
  direct: CodeNode[];
  transitive: CodeNode[];
  affectedFiles: string[];
  directFiles: string[];
  testFiles: string[];
  paths: Record<string, string[]>;
  depths: Map<string, number>;
  visitedNodes: number;
  traversedEdges: number;
  truncated: boolean;
}

export class GraphTraverser {
  constructor(private readonly queries: GraphQueries) {}

  getChildren(nodeId: string): CodeNode[] {
    const outEdges = this.queries.getOutgoingEdges(nodeId, ["contains"]);
    if (outEdges.length === 0) return [];
    const children = this.queries.getNodesByIds(outEdges.map((e) => e.target));
    return children.sort((a, b) => a.startLine - b.startLine || a.startColumn - b.startColumn);
  }

  getAncestors(nodeId: string): CodeNode[] {
    const ancestors: CodeNode[] = [];
    const seen = new Set<string>([nodeId]);
    let cur = nodeId;
    while (ancestors.length < 16) {
      const inEdges = this.queries.getIncomingEdges(cur, ["contains"]);
      const parentId = inEdges[0]?.source;
      if (!parentId || seen.has(parentId)) break;
      seen.add(parentId);
      const parentNode = this.queries.getNodeById(parentId);
      if (!parentNode) break;
      ancestors.push(parentNode);
      cur = parentNode.id;
    }
    return ancestors;
  }

  getCallSites(
    targetNodeId: string,
    opts: {
      edgeKinds?: readonly CodeEdgeKind[];
      limit?: number;
      offset?: number;
      nonTestFirst?: boolean;
      includeSelfMembers?: boolean;
      includePolymorphic?: boolean;
    } = {},
  ): {
    target: CodeNode | null;
    total: number;
    items: CallSiteItem[];
    hasMore: boolean;
  } {
    const target = this.queries.getNodeById(targetNodeId);
    if (!target) return { target: null, total: 0, items: [], hasMore: false };

    const targetIds = new Set<string>([target.id]);
    const methodTargetIds: string[] = target.kind === "method" ? [target.id] : [];
    if (opts.includeSelfMembers !== false && (target.kind === "file" || target.kind === "class" || target.kind === "struct" || target.kind === "interface")) {
      for (const child of this.getChildren(target.id)) {
        targetIds.add(child.id);
        if (child.kind === "method") methodTargetIds.push(child.id);
      }
    }

    const edgeKinds: readonly CodeEdgeKind[] = opts.edgeKinds?.length
      ? opts.edgeKinds
      : ["calls", "references", "instantiates", "extends", "implements", "imports"];
    const rows = this.queries.getCallersForTargetIds([...targetIds], edgeKinds);

    // Group call sites by caller node + edgeKind + optional trait hop
    const grouped = new Map<
      string,
      { caller: CodeNode; edgeKind: CodeEdgeKind; lines: Set<number>; count: number; viaTrait?: string }
    >();
    const addGrouped = (
      caller: CodeNode,
      edge: CodeEdge,
      viaTrait?: string,
    ) => {
      if (targetIds.has(caller.id)) return;
      const key = `${caller.id}\0${edge.kind}\0${viaTrait ?? ""}`;
      let entry = grouped.get(key);
      if (!entry) {
        entry = {
          caller,
          edgeKind: edge.kind,
          lines: new Set<number>(),
          count: 0,
          ...(viaTrait ? { viaTrait } : {}),
        };
        grouped.set(key, entry);
      }
      entry.count += 1;
      if (typeof edge.line === "number" && edge.line > 0) {
        entry.lines.add(edge.line);
      } else {
        entry.lines.add(caller.startLine);
      }
    };

    for (const row of rows) {
      addGrouped(row.caller, row.edge);
    }

    // Include polymorphic callers invoking the abstract interface/trait method implemented by `methodTargetIds`
    if (opts.includePolymorphic !== false && methodTargetIds.length > 0) {
      const traitByMethodId = new Map<string, CodeNode>();
      const polyMethodIds: string[] = [];
      for (const mid of methodTargetIds) {
        for (const implEdge of this.queries.getOutgoingEdges(mid, ["implements"])) {
          if (!traitByMethodId.has(implEdge.target)) {
            const ifaceMethod = this.queries.getNodeById(implEdge.target);
            if (ifaceMethod && ifaceMethod.kind === "method") {
              traitByMethodId.set(ifaceMethod.id, ifaceMethod);
              polyMethodIds.push(ifaceMethod.id);
            }
          }
        }
      }
      if (polyMethodIds.length > 0) {
        const polyKinds = edgeKinds.filter((k) => k === "calls" || k === "references");
        if (polyKinds.length > 0) {
          for (const row of this.queries.getCallersForTargetIds(polyMethodIds, polyKinds)) {
            const ifaceMethod = traitByMethodId.get(row.edge.target);
            addGrouped(row.caller, row.edge, ifaceMethod?.qualifiedName);
          }
        }
      }
    }

    const generatedPaths = this.queries.getGeneratedPathsAmong(
      [...grouped.values()].map((g) => g.caller.filePath),
    );

    const allItems: CallSiteItem[] = [...grouped.values()].map((g) => ({
      caller: g.caller,
      edgeKind: g.edgeKind,
      callSiteLines: [...g.lines].sort((a, b) => a - b),
      callCount: g.count,
      isTest: isTestFile(g.caller.filePath),
      isGenerated: generatedPaths.has(g.caller.filePath),
      ...(g.viaTrait ? { viaTrait: g.viaTrait } : {}),
    }));

    const nonTestFirst = opts.nonTestFirst !== false;
    allItems.sort((a, b) => {
      if (nonTestFirst && a.isTest !== b.isTest) return a.isTest ? 1 : -1;
      if (a.isGenerated !== b.isGenerated) return a.isGenerated ? 1 : -1;
      return (
        b.callCount - a.callCount ||
        a.caller.filePath.localeCompare(b.caller.filePath) ||
        (a.callSiteLines[0] ?? a.caller.startLine) - (b.callSiteLines[0] ?? b.caller.startLine)
      );
    });

    const offset = Math.max(0, opts.offset ?? 0);
    const limit = Math.max(1, Math.min(opts.limit ?? 25, 200));
    const paged = allItems.slice(offset, offset + limit);
    return {
      target,
      total: allItems.length,
      items: paged,
      hasMore: offset + paged.length < allItems.length,
    };
  }

  getCalleeSites(
    sourceNodeId: string,
    opts: {
      edgeKinds?: readonly CodeEdgeKind[];
      limit?: number;
      offset?: number;
      includeSelfMembers?: boolean;
    } = {},
  ): {
    source: CodeNode | null;
    total: number;
    items: CalleeSiteItem[];
    hasMore: boolean;
  } {
    const source = this.queries.getNodeById(sourceNodeId);
    if (!source) return { source: null, total: 0, items: [], hasMore: false };

    const sourceIds = new Set<string>([source.id]);
    if (opts.includeSelfMembers !== false && (source.kind === "file" || source.kind === "class" || source.kind === "struct")) {
      for (const child of this.getChildren(source.id)) {
        sourceIds.add(child.id);
      }
    }

    const edgeKinds: readonly CodeEdgeKind[] = opts.edgeKinds?.length
      ? opts.edgeKinds
      : ["calls", "references", "instantiates", "extends", "implements", "imports"];
    const rows = this.queries.getCalleesForSourceIds([...sourceIds], edgeKinds);

    const grouped = new Map<
      string,
      { callee: CodeNode; edgeKind: CodeEdgeKind; lines: Set<number>; count: number }
    >();
    for (const row of rows) {
      if (sourceIds.has(row.callee.id)) continue;
      const key = `${row.callee.id}\0${row.edge.kind}`;
      let entry = grouped.get(key);
      if (!entry) {
        entry = {
          callee: row.callee,
          edgeKind: row.edge.kind,
          lines: new Set<number>(),
          count: 0,
        };
        grouped.set(key, entry);
      }
      entry.count += 1;
      if (typeof row.edge.line === "number" && row.edge.line > 0) {
        entry.lines.add(row.edge.line);
      }
    }

    const generatedPaths = this.queries.getGeneratedPathsAmong(
      [...grouped.values()].map((g) => g.callee.filePath),
    );

    const allItems: CalleeSiteItem[] = [...grouped.values()].map((g) => ({
      callee: g.callee,
      edgeKind: g.edgeKind,
      callSiteLines: [...g.lines].sort((a, b) => a - b),
      callCount: g.count,
      isTest: isTestFile(g.callee.filePath),
      isGenerated: generatedPaths.has(g.callee.filePath),
    }));

    allItems.sort(
      (a, b) =>
        (a.callSiteLines[0] ?? a.callee.startLine) - (b.callSiteLines[0] ?? b.callee.startLine) ||
        a.callee.filePath.localeCompare(b.callee.filePath),
    );

    const offset = Math.max(0, opts.offset ?? 0);
    const limit = Math.max(1, Math.min(opts.limit ?? 25, 200));
    const paged = allItems.slice(offset, offset + limit);
    return {
      source,
      total: allItems.length,
      items: paged,
      hasMore: offset + paged.length < allItems.length,
    };
  }

  traverseBFS(startIds: readonly string[], options: TraversalOptions = {}): Subgraph {
    const maxDepth = Math.max(1, options.maxDepth ?? 2);
    const direction = options.direction ?? "both";
    const limit = Math.max(1, Math.min(options.limit ?? 150, DEFAULT_IMPACT_MAX_NODES));
    const includeStart = options.includeStart !== false;
    const edgeKinds = options.edgeKinds;
    const nodeKindFilter = options.nodeKinds ? new Set(options.nodeKinds) : null;

    const nodes = new Map<string, CodeNode>();
    const edges: CodeEdge[] = [];
    const seenEdgeKeys = new Set<string>();
    const visited = new Set<string>();
    const frontier: Array<{ id: string; depth: number }> = [];
    let truncated = false;

    for (const sid of startIds) {
      if (visited.has(sid)) continue;
      visited.add(sid);
      const node = this.queries.getNodeById(sid);
      if (!node) continue;
      if (includeStart && (!nodeKindFilter || nodeKindFilter.has(node.kind))) {
        nodes.set(node.id, node);
      }
      frontier.push({ id: node.id, depth: 0 });
    }

    let head = 0;
    while (head < frontier.length) {
      const current = frontier[head++]!;
      if (current.depth >= maxDepth) continue;
      if (nodes.size >= limit || edges.length >= DEFAULT_IMPACT_MAX_EDGES) {
        truncated = true;
        break;
      }

      const adj: CodeEdge[] = [];
      if (direction === "outgoing" || direction === "both") {
        adj.push(...this.queries.getOutgoingEdges(current.id, edgeKinds));
      }
      if (direction === "incoming" || direction === "both") {
        adj.push(...this.queries.getIncomingEdges(current.id, edgeKinds));
      }

      const neighborIds = new Set<string>();
      for (const e of adj) {
        const key = `${e.source}\0${e.target}\0${e.kind}\0${e.line ?? -1}`;
        if (!seenEdgeKeys.has(key)) {
          seenEdgeKeys.add(key);
          edges.push(e);
        }
        const neighborId = e.source === current.id ? e.target : e.source;
        if (!visited.has(neighborId)) neighborIds.add(neighborId);
      }

      if (neighborIds.size === 0) continue;
      const neighborNodes = this.queries.getNodesByIds([...neighborIds]);
      for (const n of neighborNodes) {
        if (nodes.size >= limit) {
          truncated = true;
          break;
        }
        if (visited.has(n.id)) continue;
        visited.add(n.id);
        if (!nodeKindFilter || nodeKindFilter.has(n.kind)) {
          nodes.set(n.id, n);
        }
        frontier.push({ id: n.id, depth: current.depth + 1 });
      }
    }

    return { nodes, edges, roots: [...startIds], truncated };
  }

  /**
   * Bounded reverse-dependency BFS (`impact`) across file and symbol edges.
   * Respects MAX_NODES and MAX_EDGES hard bounds to stay sub-second on large graphs.
   */
  getImpact(
    startNodeIds: readonly string[],
    options: {
      maxDepth?: number;
      maxNodes?: number;
      maxEdges?: number;
      edgeKinds?: readonly CodeEdgeKind[];
    } = {},
  ): BoundedImpactResult {
    const maxDepth = Math.max(1, options.maxDepth ?? 4);
    const maxNodes = Math.max(1, Math.min(options.maxNodes ?? DEFAULT_IMPACT_MAX_NODES, DEFAULT_IMPACT_MAX_NODES));
    const maxEdges = Math.max(1, Math.min(options.maxEdges ?? DEFAULT_IMPACT_MAX_EDGES, DEFAULT_IMPACT_MAX_EDGES));
    const edgeKinds: readonly CodeEdgeKind[] = options.edgeKinds?.length
      ? options.edgeKinds
      : ["calls", "references", "instantiates", "extends", "implements", "imports", "exports"];

    const rootNodes = this.queries.getNodesByIds(startNodeIds);
    const rootSet = new Set(rootNodes.map((n) => n.id));
    const seedIds = new Set<string>(rootSet);
    const rootFiles = new Set<string>(rootNodes.map((n) => n.filePath));

    // Include contained members of root file/type nodes so file-level impact catches symbol callers cleanly
    for (const root of rootNodes) {
      if (root.kind === "file" || root.kind === "class" || root.kind === "struct" || root.kind === "interface") {
        for (const ch of this.queries.getNodesByFile(root.filePath)) {
          if (root.kind === "file" || ch.filePath === root.filePath && ch.startLine >= root.startLine && ch.endLine <= root.endLine) {
            seedIds.add(ch.id);
          }
        }
      }
    }

    const depths = new Map<string, number>();
    const nodeCache = new Map<string, CodeNode>();
    const directNodes = new Map<string, CodeNode>();
    const transitiveNodes = new Map<string, CodeNode>();
    const filePathsByShortestChain = new Map<string, string[]>();

    for (const rf of rootFiles) {
      filePathsByShortestChain.set(rf, [rf]);
    }

    const queue: Array<{ id: string; depth: number; fileChain: string[] }> = [];
    for (const r of rootNodes) nodeCache.set(r.id, r);
    for (const sid of seedIds) {
      depths.set(sid, 0);
      const n = nodeCache.get(sid) ?? this.queries.getNodeById(sid);
      if (n) {
        nodeCache.set(n.id, n);
        queue.push({ id: sid, depth: 0, fileChain: [n.filePath] });
      }
    }

    let traversedEdges = 0;
    let truncated = false;
    let cursor = 0;
    const CHUNK = 50;

    while (cursor < queue.length) {
      if (nodeCache.size >= maxNodes || traversedEdges >= maxEdges) {
        truncated = true;
        break;
      }

      const batch: Array<{ id: string; depth: number; fileChain: string[] }> = [];
      const depth = queue[cursor]!.depth;
      while (cursor < queue.length && queue[cursor]!.depth === depth && batch.length < CHUNK) {
        batch.push(queue[cursor++]!);
      }
      if (depth >= maxDepth) continue;

      const callerRows = this.queries.getCallersForTargetIds(
        batch.map((b) => b.id),
        edgeKinds,
      );
      const chainByTarget = new Map(batch.map((b) => [b.id, b.fileChain]));

      // Also expand method -> trait/interface method (`implements`) so polymorphic callers enter impact
      const polyRows: typeof callerRows = [];
      for (const b of batch) {
        const bNode = nodeCache.get(b.id);
        if (!bNode || bNode.kind !== "method") continue;
        for (const implEdge of this.queries.getOutgoingEdges(b.id, ["implements"])) {
          const ifaceCalls = this.queries.getCallersForTargetIds([implEdge.target], ["calls", "references"]);
          for (const ic of ifaceCalls) {
            if (!chainByTarget.has(implEdge.target)) {
              chainByTarget.set(implEdge.target, b.fileChain);
            }
            polyRows.push(ic);
          }
        }
      }

      for (const row of [...callerRows, ...polyRows]) {
        traversedEdges += 1;
        if (traversedEdges >= maxEdges) {
          truncated = true;
          break;
        }
        const caller = row.caller;
        if (seedIds.has(caller.id)) continue;

        const nextDepth = depth + 1;
        const prevDepth = depths.get(caller.id);
        if (prevDepth !== undefined && prevDepth <= nextDepth) continue;

        if (nodeCache.size >= maxNodes && !nodeCache.has(caller.id)) {
          truncated = true;
          break;
        }

        depths.set(caller.id, nextDepth);
        nodeCache.set(caller.id, caller);
        if (nextDepth === 1) directNodes.set(caller.id, caller);
        else transitiveNodes.set(caller.id, caller);

        const baseChain = chainByTarget.get(row.edge.target) ?? [];
        const nextChain =
          baseChain.at(-1) === caller.filePath ? baseChain : [...baseChain, caller.filePath];

        const existingPath = filePathsByShortestChain.get(caller.filePath);
        if (!existingPath || nextChain.length < existingPath.length) {
          filePathsByShortestChain.set(caller.filePath, nextChain);
        }

        queue.push({ id: caller.id, depth: nextDepth, fileChain: nextChain });
      }
    }

    const affectedSet = new Set<string>();
    const directFileSet = new Set<string>();
    for (const n of directNodes.values()) {
      if (!rootFiles.has(n.filePath)) {
        directFileSet.add(n.filePath);
        affectedSet.add(n.filePath);
      }
    }
    for (const n of transitiveNodes.values()) {
      if (!rootFiles.has(n.filePath)) {
        affectedSet.add(n.filePath);
      }
    }

    const affectedFiles = [...affectedSet].sort();
    const directFiles = [...directFileSet].sort();
    const testFiles = affectedFiles.filter((f) => isTestFile(f));
    const paths: Record<string, string[]> = {};
    for (const af of affectedFiles) {
      const chain = filePathsByShortestChain.get(af);
      if (chain) paths[af] = chain;
    }

    return {
      roots: rootNodes,
      direct: [...directNodes.values()],
      transitive: [...transitiveNodes.values()],
      affectedFiles,
      directFiles,
      testFiles,
      paths,
      depths,
      visitedNodes: nodeCache.size,
      traversedEdges,
      truncated,
    };
  }
}
