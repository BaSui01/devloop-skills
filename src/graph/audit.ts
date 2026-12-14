import type { CodeEdgeKind, ExtractionError, ResolutionDiagnostics } from "../extraction/types.js";
import type { GraphQueries } from "../storage/graph-queries.js";

export type LanguageSupportTier =
  | "tier1_deep_semantic_ast"
  | "tier2_deep_package_receiver"
  | "tier3_medium_import_class"
  | "tier4_generic_symbols"
  | "tier5_file_only";

export interface LanguageAuditEntry {
  language: string;
  tier: LanguageSupportTier;
  files: number;
  generated: number;
  nodes: number;
  failedRefs: number;
  resolution?: {
    resolved: number;
    parkedFailed: number;
    droppedExternal: number;
    droppedUntypedMember: number;
    droppedAmbiguous: number;
    droppedUnboundLocal: number;
  };
}

export interface CodeGraphAuditReport {
  ok: boolean;
  invariants: {
    integrityOk: boolean;
    integrityDetail: string;
    foreignKeyViolations: number;
    orphanEdges: number;
    codeNodesCount: number;
    ftsNodesCount: number | null;
    ftsInSync: boolean;
  };
  summary: {
    filesCount: number;
    generatedFilesCount: number;
    nodesCount: number;
    edgesCount: number;
    unresolvedPending: number;
    unresolvedFailed: number;
    fingerprint: string | null;
    edgeKindCounts: Record<string, number>;
  };
  resolutionDiagnostics: ResolutionDiagnostics | null;
  languages: LanguageAuditEntry[];
  filesWithErrors: Array<{ path: string; language: string; errors: ExtractionError[] }>;
  sampleFailedRefs: Array<{
    referenceName: string;
    referenceKind: CodeEdgeKind;
    filePath: string;
    language: string;
    line: number;
  }>;
  warnings: string[];
}

export function languageSupportTier(language: string): LanguageSupportTier {
  switch (language) {
    case "typescript":
    case "tsx":
    case "javascript":
    case "jsx":
    case "vue":
    case "svelte":
    case "astro":
      return "tier1_deep_semantic_ast";
    case "go":
    case "rust":
      return "tier2_deep_package_receiver";
    case "python":
      return "tier3_medium_import_class";
    case "yaml":
    case "json":
    case "css":
    case "html":
    case "sql":
    case "bash":
    case "markdown":
    case "unknown":
      return "tier5_file_only";
    default:
      return "tier4_generic_symbols";
  }
}

function parseSavedDiagnostics(raw: string | null): ResolutionDiagnostics | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as ResolutionDiagnostics;
  } catch {
    return null;
  }
}

export function buildCodeGraphAudit(queries: GraphQueries): CodeGraphAuditReport {
  const summaryStats = queries.getGraphSummaryStats();
  const snap = queries.getAuditStorageSnapshot();
  const resolutionDiagnostics = parseSavedDiagnostics(queries.getMetadata("resolution_diagnostics"));

  const ftsInSync = snap.ftsNodesCount === null || snap.ftsNodesCount === snap.codeNodesCount;
  const ok =
    snap.integrityOk &&
    snap.foreignKeyViolations === 0 &&
    snap.orphanEdges === 0 &&
    ftsInSync;

  const warnings: string[] = [];
  if (!snap.integrityOk) warnings.push(`SQLite integrity check failed: ${snap.integrityDetail}`);
  if (snap.foreignKeyViolations > 0) warnings.push(`Found ${snap.foreignKeyViolations} foreign key violation(s)`);
  if (snap.orphanEdges > 0) warnings.push(`Found ${snap.orphanEdges} orphan edge(s)`);
  if (!ftsInSync) warnings.push(`FTS5 node count (${snap.ftsNodesCount}) != code_nodes (${snap.codeNodesCount})`);
  if (snap.filesWithErrors.length > 0) {
    warnings.push(`${snap.filesWithErrors.length} file(s) recorded AST/parse warnings or errors`);
  }

  const languages: LanguageAuditEntry[] = snap.languageSummary.map((item) => ({
    language: item.language,
    tier: languageSupportTier(item.language),
    files: item.files,
    generated: item.generated,
    nodes: item.nodes,
    failedRefs: item.failedRefs,
    resolution: resolutionDiagnostics?.byLanguage[item.language],
  }));

  return {
    ok,
    invariants: {
      integrityOk: snap.integrityOk,
      integrityDetail: snap.integrityDetail,
      foreignKeyViolations: snap.foreignKeyViolations,
      orphanEdges: snap.orphanEdges,
      codeNodesCount: snap.codeNodesCount,
      ftsNodesCount: snap.ftsNodesCount,
      ftsInSync,
    },
    summary: {
      filesCount: summaryStats.filesCount,
      generatedFilesCount: summaryStats.generatedFilesCount,
      nodesCount: summaryStats.nodesCount,
      edgesCount: summaryStats.edgesCount,
      unresolvedPending: summaryStats.unresolvedPending,
      unresolvedFailed: summaryStats.unresolvedFailed,
      fingerprint: summaryStats.fingerprint,
      edgeKindCounts: snap.edgeKindCounts,
    },
    resolutionDiagnostics,
    languages,
    filesWithErrors: snap.filesWithErrors,
    sampleFailedRefs: snap.sampleFailedRefs,
    warnings,
  };
}

export function formatGraphAuditMarkdown(audit: CodeGraphAuditReport): string {
  const lines: string[] = [
    `## Code Graph Audit (${audit.ok ? "OK" : "ISSUES FOUND"})`,
    `- Files: ${audit.summary.filesCount} (generated: ${audit.summary.generatedFilesCount}) | Nodes: ${audit.summary.nodesCount} | Edges: ${audit.summary.edgesCount}`,
    `- Invariants: integrity=${audit.invariants.integrityDetail}, fk_violations=${audit.invariants.foreignKeyViolations}, orphan_edges=${audit.invariants.orphanEdges}, fts_sync=${audit.invariants.ftsInSync}`,
  ];
  if (audit.resolutionDiagnostics) {
    const d = audit.resolutionDiagnostics;
    lines.push(
      `- Last Resolution: processed=${d.totalProcessed}, direct=${d.resolvedDirect}, heuristic=${d.resolvedHeuristic}, parked_failed=${d.parkedFailed}, dropped_external=${d.droppedExternal}, dropped_untyped_member=${d.droppedUntypedMember}, dropped_ambiguous=${d.droppedAmbiguous}, dropped_unbound_local=${d.droppedUnboundLocal}`,
    );
  }
  lines.push("", "### Language Coverage Tiers");
  for (const lang of audit.languages.slice(0, 15)) {
    const resStr = lang.resolution
      ? `, resolved=${lang.resolution.resolved}, untyped_member=${lang.resolution.droppedUntypedMember}, ambiguous=${lang.resolution.droppedAmbiguous}`
      : "";
    lines.push(
      `- \`${lang.language}\` (${lang.tier}): files=${lang.files} (gen=${lang.generated}), nodes=${lang.nodes}, failed_refs=${lang.failedRefs}${resStr}`,
    );
  }
  if (audit.warnings.length > 0) {
    lines.push("", "### Warnings");
    for (const w of audit.warnings) lines.push(`- ${w}`);
  }
  return lines.join("\n");
}
