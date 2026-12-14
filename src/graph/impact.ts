import type { CodeEdgeKind } from "../extraction/types.js";
import { isTestFile } from "../search/query-utils.js";
import type { GraphQueries } from "../storage/graph-queries.js";
import { type DriftStatus, fileDrift, normalizeDriftPath } from "./file-drift.js";
import { resolveTargetNode } from "./symbol-lookup.js";
import { GraphTraverser } from "./traversal.js";

export interface ImpactCallerEntry {
  name: string;
  qualifiedName: string;
  filePath: string;
  startLine: number;
  lines: number[];
  isTest: boolean;
  kind: string;
  viaTrait?: string;
}

export interface FileImpactReport {
  target: string;
  kind: "file" | "symbol";
  exists: boolean;
  driftStatus: DriftStatus;
  affectedFiles: string[];
  directFiles: string[];
  tests: string[];
  dependencies: string[];
  callers: ImpactCallerEntry[];
  paths: Record<string, string[]>;
  truncated: boolean;
  visitedNodes: number;
  traversedEdges: number;
  fingerprint: string | null;
  warnings: string[];
}

export function computeImpactReport(
  queries: GraphQueries,
  projectRoot: string,
  target: string,
  options: {
    maxDepth?: number;
    maxNodes?: number;
    maxEdges?: number;
    edgeKinds?: readonly CodeEdgeKind[];
  } = {},
): FileImpactReport {
  const norm = normalizeDriftPath(projectRoot, target);
  if (!norm || norm === ".." || norm.startsWith("../") || norm.includes("/../")) {
    throw new Error(`Expected project-relative path without traversal: ${target}`);
  }
  const resolved = resolveTargetNode(queries, norm);
  const fileRecord = queries.getFile(resolved.node?.filePath ?? norm);
  const warnings: string[] = [];

  if (!resolved.node && !fileRecord) {
    return {
      target: norm,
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
      fingerprint: queries.getMetadata("fingerprint"),
      warnings: [`Target not found in code graph: ${target}`],
    };
  }

  const targetNode = resolved.node ?? queries.getFileNode(fileRecord!.path);
  if (!targetNode) {
    return {
      target: norm,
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
      fingerprint: queries.getMetadata("fingerprint"),
      warnings: [`Target node missing for ${norm}`],
    };
  }

  const checkRecord = fileRecord ?? queries.getFile(targetNode.filePath);
  const driftStatus: DriftStatus = checkRecord
    ? fileDrift(
        {
          getProjectRoot: () => projectRoot,
          getFile: (p) => queries.getFile(p),
        },
        targetNode.filePath,
      )
    : "unknown";

  const traverser = new GraphTraverser(queries);
  const bounded = traverser.getImpact([targetNode.id], options);
  const directCallSites = traverser.getCallSites(targetNode.id, {
    limit: 50,
    edgeKinds: ["calls", "instantiates", "references", "extends", "implements"],
    nonTestFirst: true,
    includeSelfMembers: true,
  });
  const directCallees = traverser.getCalleeSites(targetNode.id, {
    limit: 50,
    includeSelfMembers: true,
  });

  const dependencies = [...new Set(directCallees.items.map((i) => i.callee.filePath))]
    .filter((f) => f !== targetNode.filePath)
    .sort();

  const callers: ImpactCallerEntry[] = directCallSites.items.map((item) => ({
    name: item.caller.name,
    qualifiedName: item.caller.qualifiedName,
    filePath: item.caller.filePath,
    startLine: item.caller.startLine,
    lines: item.callSiteLines,
    isTest: item.isTest,
    kind: item.edgeKind,
    ...(item.viaTrait ? { viaTrait: item.viaTrait } : {}),
  }));

  if (driftStatus === "missing") {
    warnings.push(`Indexed target file no longer exists on disk: ${targetNode.filePath}`);
  } else if (driftStatus === "changed") {
    warnings.push(`Indexed target file has drifted on disk: ${targetNode.filePath}`);
  }
  if (bounded.truncated) {
    warnings.push(
      `Impact traversal reached safety bound (${bounded.visitedNodes} nodes, ${bounded.traversedEdges} edges)`,
    );
  }

  // Also ensure any direct test file importers are present
  const testSet = new Set(bounded.testFiles);
  for (const c of callers) {
    if (isTestFile(c.filePath)) testSet.add(c.filePath);
  }

  return {
    target: targetNode.kind === "file" ? targetNode.filePath : targetNode.qualifiedName,
    kind: targetNode.kind === "file" ? "file" : "symbol",
    exists: driftStatus !== "missing",
    driftStatus,
    affectedFiles: bounded.affectedFiles,
    directFiles: bounded.directFiles,
    tests: [...testSet].sort(),
    dependencies,
    callers,
    paths: bounded.paths,
    truncated: bounded.truncated,
    visitedNodes: bounded.visitedNodes,
    traversedEdges: bounded.traversedEdges,
    fingerprint: queries.getMetadata("fingerprint"),
    warnings,
  };
}
