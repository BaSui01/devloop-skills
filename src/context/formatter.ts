import type { CodeNode, SearchResult } from "../extraction/types.js";
import type { FileCyclesResult } from "../graph/file-cycles.js";
import type { FileImpactReport } from "../graph/impact.js";
import type { CalleeSiteItem, CallSiteItem } from "../graph/traversal.js";
import type { ContextBlock, ExploreContext } from "../extraction/types.js";

export function formatExploreContextMarkdown(ctx: ExploreContext): string {
  const parts: string[] = [];
  parts.push(`## Explore: \`${ctx.query}\``);
  parts.push(
    `Nodes: ${ctx.stats.totalNodes} | Edges: ${ctx.stats.totalEdges} | Files: ${ctx.stats.filesCount} | ~${ctx.stats.estimatedTokens} tokens${ctx.stats.truncated ? " (truncated)" : ""}`,
  );
  if (ctx.staleFiles.length > 0) {
    parts.push(`> Auto-healed drifted files: ${ctx.staleFiles.slice(0, 5).join(", ")}`);
  }
  if (ctx.warnings.length > 0) {
    parts.push(...ctx.warnings.slice(0, 3).map((w) => `> ${w}`));
  }

  if (ctx.entryPoints.length > 0) {
    parts.push("", "### Entry Symbols");
    for (const ep of ctx.entryPoints.slice(0, 12)) {
      const sig = ep.signature ? ` \`${ep.signature}\`` : "";
      const exp = ep.isExported ? " exported" : "";
      parts.push(`- **${ep.qualifiedName}** (${ep.kind}${exp}) — \`${ep.filePath}:${ep.startLine}-${ep.endLine}\`${sig}`);
    }
  }

  const relEdges = ctx.subgraph.edges.filter((e) => e.kind !== "contains");
  if (relEdges.length > 0) {
    parts.push("", "### Key Relationships");
    for (const edge of relEdges.slice(0, 20)) {
      const src = ctx.subgraph.nodes.get(edge.source);
      const tgt = ctx.subgraph.nodes.get(edge.target);
      if (!src || !tgt) continue;
      const loc = edge.line ? `:${edge.line}` : "";
      parts.push(`- \`${src.qualifiedName}\` --[${edge.kind}${loc}]--> \`${tgt.qualifiedName}\` (${tgt.filePath}:${tgt.startLine})`);
    }
  }

  for (const block of ctx.codeBlocks) {
    parts.push("", `### \`${block.filePath}:${block.startLine}-${block.endLine}\``);
    parts.push("```" + (block.language === "unknown" ? "" : block.language));
    parts.push(block.content);
    parts.push("```");
  }

  return parts.join("\n");
}

export function formatSearchResultsMarkdown(
  query: string,
  results: readonly SearchResult[],
  generatedFiles: ReadonlySet<string>,
): string {
  if (results.length === 0) {
    return `No symbols matched \`${query}\`.`;
  }
  const lines = [`## Symbol Search: \`${query}\` (${results.length} hit${results.length === 1 ? "" : "s"})`];
  for (const r of results) {
    const n = r.node;
    const flags: string[] = [n.kind, r.matchType];
    if (n.isExported) flags.push("exported");
    if (generatedFiles.has(n.filePath)) flags.push("generated");
    const sig = n.signature ? ` — \`${n.signature.slice(0, 100)}\`` : "";
    lines.push(`- **${n.qualifiedName}** [${flags.join(", ")}] \`${n.filePath}:${n.startLine}-${n.endLine}\` (score=${r.score})${sig}`);
  }
  return lines.join("\n");
}

export function formatNodeMarkdown(
  node: CodeNode,
  opts: {
    children?: readonly CodeNode[];
    callers?: readonly CallSiteItem[];
    callees?: readonly CalleeSiteItem[];
    snippetBlock?: ContextBlock | null;
    candidatesCount?: number;
  } = {},
): string {
  const lines = [
    `## ${node.kind}: \`${node.qualifiedName}\``,
    `- **Location**: \`${node.filePath}:${node.startLine}-${node.endLine}\` (${node.language})`,
    `- **ID**: \`${node.id}\` | **Exported**: ${node.isExported ? "yes" : "no"}`,
  ];
  if (node.signature) lines.push(`- **Signature**: \`${node.signature}\``);
  if (node.returnType) lines.push(`- **Returns**: \`${node.returnType}\``);
  if (node.docstring) lines.push(`- **Doc**: ${node.docstring.slice(0, 200)}`);
  if (opts.candidatesCount && opts.candidatesCount > 1) {
    lines.push(`- **Disambiguation**: showing top match of ${opts.candidatesCount} candidates`);
  }

  if (opts.children?.length) {
    lines.push("", `### Members (${opts.children.length})`);
    for (const c of opts.children.slice(0, 20)) {
      lines.push(`- \`${c.name}\` (${c.kind}) \`${c.filePath}:${c.startLine}\`${c.signature ? ` \`${c.signature.slice(0, 80)}\`` : ""}`);
    }
  }
  if (opts.callers?.length) {
    lines.push("", `### Callers (${opts.callers.length})`);
    for (const c of opts.callers.slice(0, 15)) {
      const flags = [
        c.isTest ? "test" : "",
        c.isGenerated ? "generated" : "",
        c.viaTrait ? `via ${c.viaTrait}` : "",
      ].filter(Boolean);
      const tag = flags.length ? ` [${flags.join(", ")}]` : "";
      lines.push(`- \`${c.caller.qualifiedName}\`${tag} — \`${c.caller.filePath}\` lines: ${c.callSiteLines.join(", ")}`);
    }
  }
  if (opts.callees?.length) {
    lines.push("", `### Callees (${opts.callees.length})`);
    for (const c of opts.callees.slice(0, 15)) {
      lines.push(`- \`${c.callee.qualifiedName}\` (${c.edgeKind}) — \`${c.callee.filePath}:${c.callee.startLine}\` (at lines: ${c.callSiteLines.join(", ") || c.callee.startLine})`);
    }
  }
  if (opts.snippetBlock) {
    lines.push("", `### Source (\`${opts.snippetBlock.filePath}:${opts.snippetBlock.startLine}-${opts.snippetBlock.endLine}\`)`);
    lines.push("```" + (opts.snippetBlock.language === "unknown" ? "" : opts.snippetBlock.language));
    lines.push(opts.snippetBlock.content);
    lines.push("```");
  }
  return lines.join("\n");
}

export function formatCallSitesMarkdown(
  title: string,
  target: CodeNode,
  direction: "callers" | "callees",
  total: number,
  items: readonly (CallSiteItem | CalleeSiteItem)[],
  hasMore: boolean,
): string {
  const lines = [
    `## ${title}: \`${target.qualifiedName}\` (\`${target.filePath}:${target.startLine}\`)`,
    `Showing ${items.length} of ${total} ${direction}${hasMore ? " (use offset for more)" : ""}:`,
  ];
  for (const item of items) {
    const node = "caller" in item ? item.caller : item.callee;
    const flags = [
      item.isTest ? "test" : "",
      item.isGenerated ? "generated" : "",
      "viaTrait" in item && item.viaTrait ? `via ${item.viaTrait}` : "",
    ].filter(Boolean);
    const tag = flags.length ? ` [${flags.join(", ")}]` : "";
    const siteStr = item.callSiteLines.length ? ` lines: ${item.callSiteLines.join(", ")}` : "";
    lines.push(`- **${node.qualifiedName}** (${node.kind}, ${item.edgeKind})${tag} — \`${node.filePath}:${node.startLine}\`${siteStr}`);
  }
  return lines.join("\n");
}

export function formatImpactMarkdown(report: FileImpactReport): string {
  const lines = [
    `## Impact (${report.kind}): \`${report.target}\``,
    `Drift: \`${report.driftStatus}\` | Direct files: ${report.directFiles.length} | Affected files: ${report.affectedFiles.length} | Tests: ${report.tests.length} | Callers: ${report.callers.length}${report.truncated ? " (BOUNDED)" : ""}`,
  ];
  if (report.warnings.length > 0) {
    lines.push(...report.warnings.map((w) => `> ${w}`));
  }
  if (report.directFiles.length > 0) {
    lines.push("", "### Direct Dependents");
    for (const f of report.directFiles.slice(0, 25)) lines.push(`- \`${f}\``);
  }
  if (report.affectedFiles.length > report.directFiles.length) {
    const transitive = report.affectedFiles.filter((f) => !report.directFiles.includes(f));
    lines.push("", `### Transitive Dependents (${transitive.length})`);
    for (const f of transitive.slice(0, 25)) lines.push(`- \`${f}\``);
  }
  if (report.callers.length > 0) {
    lines.push("", "### Direct Callers (non-test first)");
    for (const c of report.callers.slice(0, 20)) {
      const flags = [
        c.isTest ? "test" : "",
        c.viaTrait ? `via ${c.viaTrait}` : "",
      ].filter(Boolean);
      const tag = flags.length ? ` [${flags.join(", ")}]` : "";
      lines.push(`- \`${c.qualifiedName}\`${tag} — \`${c.filePath}:${c.startLine}\` (at lines: ${c.lines.join(", ")})`);
    }
  }
  if (report.tests.length > 0) {
    lines.push("", "### Affected Tests");
    for (const t of report.tests.slice(0, 20)) lines.push(`- \`${t}\``);
  }
  return lines.join("\n");
}

export function formatFileCyclesMarkdown(res: FileCyclesResult): string {
  if (res.totalSccCount === 0) {
    return "No circular import/export cycles detected.";
  }
  const lines = [`## File Import Cycles (${res.totalSccCount} SCC${res.totalSccCount === 1 ? "" : "s"})`];
  for (let i = 0; i < res.cycles.length; i++) {
    const cyc = res.cycles[i]!;
    lines.push(`- **Cycle ${i + 1}** (${cyc.files.length} files, ${cyc.edgeCount} edge(s)): ${cyc.cyclePath.map((f) => `\`${f}\``).join(" -> ")}`);
  }
  return lines.join("\n");
}
