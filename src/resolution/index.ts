import { posix } from "node:path";
import type {
  CodeEdge,
  CodeEdgeKind,
  ResolutionDiagnostics,
  ResolutionLanguageDiagnostics,
  UnresolvedReference,
} from "../extraction/types.js";
import { importPathKeys, moduleReferenceKeys } from "../search/reference-tail.js";
import type { GraphQueries } from "../storage/graph-queries.js";
import { WorkspaceImportResolver } from "./import-resolver.js";
import {
  computeFailedRefTail,
  parseRefHints,
  type ResolveDisposition,
  ResolutionNodeCache,
} from "./name-matcher.js";

export interface ResolutionStats {
  pendingProcessed: number;
  retriedFromFailed: number;
  edgesCreated: number;
  refsFailed: number;
  refsPruned: number;
  diagnostics: ResolutionDiagnostics;
}

const IMPORT_LIKE_PRIORITY: Readonly<Record<CodeEdgeKind, number>> = {
  imports: 0,
  exports: 1,
  extends: 2,
  implements: 2,
  instantiates: 3,
  calls: 3,
  references: 4,
  contains: 5,
};

const TRIVIAL_GO_SINGLE_METHODS = new Set([
  "Error", "String", "Close", "Read", "Write", "ServeHTTP",
  "MarshalJSON", "UnmarshalJSON", "Scan", "Value", "Len", "Less", "Swap", "Next", "Reset",
]);

function createEmptyDiagnostics(): ResolutionDiagnostics {
  return {
    totalProcessed: 0,
    resolvedDirect: 0,
    resolvedHeuristic: 0,
    parkedFailed: 0,
    droppedExternal: 0,
    droppedUntypedMember: 0,
    droppedAmbiguous: 0,
    droppedUnboundLocal: 0,
    byLanguage: {},
  };
}

function recordDisposition(
  diag: ResolutionDiagnostics,
  language: string,
  disposition: ResolveDisposition,
): void {
  diag.totalProcessed += 1;
  let langStat: ResolutionLanguageDiagnostics | undefined = diag.byLanguage[language];
  if (!langStat) {
    langStat = {
      resolved: 0,
      parkedFailed: 0,
      droppedExternal: 0,
      droppedUntypedMember: 0,
      droppedAmbiguous: 0,
      droppedUnboundLocal: 0,
    };
    diag.byLanguage[language] = langStat;
  }

  switch (disposition) {
    case "resolved_direct":
      diag.resolvedDirect += 1;
      langStat.resolved += 1;
      break;
    case "resolved_heuristic":
      diag.resolvedHeuristic += 1;
      langStat.resolved += 1;
      break;
    case "parked_failed":
      diag.parkedFailed += 1;
      langStat.parkedFailed += 1;
      break;
    case "dropped_external":
      diag.droppedExternal += 1;
      langStat.droppedExternal += 1;
      break;
    case "dropped_untyped_member":
      diag.droppedUntypedMember += 1;
      langStat.droppedUntypedMember += 1;
      break;
    case "dropped_ambiguous":
      diag.droppedAmbiguous += 1;
      langStat.droppedAmbiguous += 1;
      break;
    case "dropped_unbound_local":
      diag.droppedUnboundLocal += 1;
      langStat.droppedUnboundLocal += 1;
      break;
  }
}

function collectGoStructuralImplementsEdges(queries: GraphQueries): CodeEdge[] {
  const goNodes = queries.getGoTypesAndMethods();
  if (goNodes.length === 0) return [];

  const structsByDirName = new Map<
    string,
    { id: string; name: string; filePath: string; dir: string; startLine: number; methods: Set<string> }
  >();
  const interfacesByFileName = new Map<
    string,
    { id: string; name: string; filePath: string; dir: string; methods: Set<string> }
  >();

  for (const n of goNodes) {
    const dir = posix.dirname(n.filePath);
    if (n.kind === "struct") {
      structsByDirName.set(`${dir}\0${n.name}`, {
        id: n.id,
        name: n.name,
        filePath: n.filePath,
        dir,
        startLine: n.startLine,
        methods: new Set(),
      });
    } else if (n.kind === "interface") {
      interfacesByFileName.set(`${n.filePath}\0${n.name}`, {
        id: n.id,
        name: n.name,
        filePath: n.filePath,
        dir,
        methods: new Set(),
      });
    }
  }

  if (structsByDirName.size === 0 || interfacesByFileName.size === 0) return [];

  for (const n of goNodes) {
    if (n.kind !== "method") continue;
    const dotIdx = n.qualifiedName.lastIndexOf(".");
    if (dotIdx <= 0) continue;
    const typeName = n.qualifiedName.slice(0, dotIdx);
    const iface = interfacesByFileName.get(`${n.filePath}\0${typeName}`);
    if (iface) {
      iface.methods.add(n.name);
      continue;
    }
    const dir = posix.dirname(n.filePath);
    const st = structsByDirName.get(`${dir}\0${typeName}`);
    if (st) st.methods.add(n.name);
  }

  const methodToStructs = new Map<string, Array<ReturnType<typeof structsByDirName.get> & object>>();
  for (const st of structsByDirName.values()) {
    if (st.methods.size === 0) continue;
    for (const m of st.methods) {
      let bucket = methodToStructs.get(m);
      if (!bucket) {
        bucket = [];
        methodToStructs.set(m, bucket);
      }
      bucket.push(st);
    }
  }

  const out: CodeEdge[] = [];
  for (const iface of interfacesByFileName.values()) {
    const mNames = [...iface.methods];
    if (mNames.length === 0) continue;
    if (mNames.length === 1 && TRIVIAL_GO_SINGLE_METHODS.has(mNames[0]!)) continue;

    // Pick rarest method bucket to keep matching sub-millisecond
    let rarestBucket = methodToStructs.get(mNames[0]!) ?? [];
    for (let i = 1; i < mNames.length; i++) {
      const b = methodToStructs.get(mNames[i]!) ?? [];
      if (b.length < rarestBucket.length) rarestBucket = b;
    }
    if (rarestBucket.length === 0) continue;

    let matchedCount = 0;
    for (const st of rarestBucket) {
      if (mNames.length === 1 && st.dir !== iface.dir) continue;
      if (st.methods.size < mNames.length) continue;
      if (!mNames.every((m) => st.methods.has(m))) continue;
      out.push({
        source: st.id,
        target: iface.id,
        kind: "implements",
        line: st.startLine,
        column: 0,
        provenance: "structural",
        metadata: { refName: iface.name, refKind: "implements" },
      });
      matchedCount += 1;
      if (matchedCount >= 16) break;
    }
  }
  return out;
}

export function collectMethodImplementsEdges(queries: GraphQueries): CodeEdge[] {
  const { pairs, containedMethods, allMethods } = queries.getTypeImplementsAndMethods();
  if (pairs.length === 0) return [];

  const byOwner = new Map<
    string,
    Array<{ id: string; name: string; qualifiedName: string; filePath: string; startLine: number }>
  >();
  for (const row of containedMethods) {
    let list = byOwner.get(row.ownerId);
    if (!list) {
      list = [];
      byOwner.set(row.ownerId, list);
    }
    list.push({
      id: row.methodId,
      name: row.methodName,
      qualifiedName: row.qualifiedName,
      filePath: row.filePath,
      startLine: row.startLine,
    });
  }

  const byLangQName = new Map<
    string,
    Array<{ id: string; name: string; qualifiedName: string; filePath: string; startLine: number }>
  >();
  for (const row of allMethods) {
    const key = `${row.language}\0${row.qualifiedName}`;
    let list = byLangQName.get(key);
    if (!list) {
      list = [];
      byLangQName.set(key, list);
    }
    list.push({
      id: row.methodId,
      name: row.methodName,
      qualifiedName: row.qualifiedName,
      filePath: row.filePath,
      startLine: row.startLine,
    });
  }

  const edges: CodeEdge[] = [];
  for (const pair of pairs) {
    const ifaceMethods = byOwner.get(pair.ifaceId);
    if (!ifaceMethods?.length) continue;

    const directStructMethods = new Map<string, { id: string; startLine: number }>();
    for (const sm of byOwner.get(pair.structId) ?? []) {
      directStructMethods.set(sm.name, { id: sm.id, startLine: sm.startLine });
    }

    const structDir = posix.dirname(pair.structFile);
    for (const im of ifaceMethods) {
      let smMatch = directStructMethods.get(im.name);
      if (!smMatch) {
        const candidates = byLangQName.get(`${pair.structLanguage}\0${pair.structName}.${im.name}`) ?? [];
        const picked =
          pair.structLanguage === "go"
            ? candidates.find((c) => posix.dirname(c.filePath) === structDir)
            : candidates[0];
        if (picked) smMatch = { id: picked.id, startLine: picked.startLine };
      }
      if (!smMatch) continue;
      edges.push({
        source: smMatch.id,
        target: im.id,
        kind: "implements",
        line: smMatch.startLine,
        column: 0,
        provenance: "structural",
        metadata: { refName: im.qualifiedName, refKind: "implements" },
      });
    }
  }
  return edges;
}

/**
 * Resolve pending unresolved_refs into cross-file/intra-file edges.
 * When `incrementalAddedOrModified` is provided, wakes up ONLY the `failed`
 * references whose `name_tail` or import path keys match newly indexed symbols/files.
 */
export function resolvePendingReferences(
  queries: GraphQueries,
  projectRoot: string,
  options: {
    incrementalAddedOrModified?: readonly string[];
    onlyFiles?: readonly string[];
  } = {},
): ResolutionStats {
  let retriedFromFailed = 0;
  const diagnostics = createEmptyDiagnostics();

  if (options.incrementalAddedOrModified?.length) {
    const symbolNames = new Set<string>();
    const pathKeys = new Set<string>();
    for (const relPath of options.incrementalAddedOrModified) {
      for (const key of importPathKeys(relPath)) pathKeys.add(key);
      for (const mk of moduleReferenceKeys(relPath)) pathKeys.add(mk);
      for (const node of queries.getNodesByFile(relPath)) {
        if (node.kind === "file") continue;
        symbolNames.add(node.name);
        if (node.qualifiedName.includes(".")) {
          const tail = node.qualifiedName.slice(node.qualifiedName.lastIndexOf(".") + 1);
          if (tail) symbolNames.add(tail);
        }
      }
    }

    const toReopenIds = new Set<number>();
    const reopenedImportFiles = new Set<string>();
    if (symbolNames.size > 0) {
      for (const ref of queries.getRetryableFailedReferences([...symbolNames], 5000)) {
        if (ref.rowId !== undefined) toReopenIds.add(ref.rowId);
      }
    }
    if (pathKeys.size > 0) {
      for (const ref of queries.getRetryableFailedImports([...pathKeys], 2000)) {
        if (ref.rowId !== undefined) {
          toReopenIds.add(ref.rowId);
          reopenedImportFiles.add(ref.filePath);
        }
      }
    }
    if (toReopenIds.size > 0) {
      retriedFromFailed = queries.reopenFailedReferences([...toReopenIds]);
    }
    if (reopenedImportFiles.size > 0) {
      retriedFromFailed += queries.reopenFailedRefsInFiles([...reopenedImportFiles]);
    }
  }

  let pending = queries.getPendingReferences();
  if (options.onlyFiles?.length) {
    const fileSet = new Set(options.onlyFiles);
    pending = pending.filter((r) => fileSet.has(r.filePath) || r.status === "pending");
  }

  const goTouched =
    !options.incrementalAddedOrModified?.length ||
    options.incrementalAddedOrModified.some((p) => p.endsWith(".go")) ||
    pending.some((p) => p.language === "go");
  const goImplEdges = goTouched ? collectGoStructuralImplementsEdges(queries) : [];

  if (pending.length === 0 && goImplEdges.length === 0) {
    return {
      pendingProcessed: 0,
      retriedFromFailed,
      edgesCreated: 0,
      refsFailed: 0,
      refsPruned: 0,
      diagnostics,
    };
  }

  const allFiles = queries.getAllFileStatMap();
  const generatedPaths: string[] = [];
  for (const [p, stat] of allFiles) {
    if (stat.generated) generatedPaths.push(p);
  }
  const importResolver = new WorkspaceImportResolver(projectRoot, allFiles.keys());
  const cache = new ResolutionNodeCache(queries, importResolver, generatedPaths);

  // Resolve imports & barrel re-exports before calls/references so barrel aliases resolve in 1 pass
  pending.sort(
    (a, b) =>
      (IMPORT_LIKE_PRIORITY[a.referenceKind] ?? 9) - (IMPORT_LIKE_PRIORITY[b.referenceKind] ?? 9),
  );

  const newEdges: CodeEdge[] = [...goImplEdges];
  const deleteRowIds: number[] = [];
  const failItems: Array<{
    rowId: number;
    referenceName: string;
    referenceKind: CodeEdgeKind;
    nameTail: string;
  }> = [];

  for (const ref of pending) {
    const hints = parseRefHints(ref.candidates);
    const outcome = cache.resolveReference(ref, hints);
    recordDisposition(diagnostics, ref.language, outcome.disposition);
    if (outcome.edges.length > 0) {
      newEdges.push(...outcome.edges);
      if (ref.rowId !== undefined) deleteRowIds.push(ref.rowId);
    } else if (outcome.keepFailed) {
      if (ref.rowId !== undefined) {
        failItems.push({
          rowId: ref.rowId,
          referenceName: ref.referenceName,
          referenceKind: ref.referenceKind,
          nameTail: computeFailedRefTail(ref, hints),
        });
      }
    } else if (ref.rowId !== undefined) {
      deleteRowIds.push(ref.rowId);
    }
  }

  const edgesCreated = queries.transaction(() => {
    let created = queries.insertEdges(newEdges);
    queries.deleteUnresolvedRefsByRowIds(deleteRowIds);
    queries.markReferencesFailed(failItems);
    const methodImplEdges = collectMethodImplementsEdges(queries);
    if (methodImplEdges.length > 0) {
      created += queries.insertEdges(methodImplEdges);
    }
    return created;
  });

  const refsPruned = deleteRowIds.length - (diagnostics.resolvedDirect + diagnostics.resolvedHeuristic) > 0
    ? Math.max(0, pending.length - failItems.length - (diagnostics.resolvedDirect + diagnostics.resolvedHeuristic))
    : 0;

  return {
    pendingProcessed: pending.length,
    retriedFromFailed,
    edgesCreated,
    refsFailed: failItems.length,
    refsPruned,
    diagnostics,
  };
}
