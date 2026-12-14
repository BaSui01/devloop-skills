import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { CodeNode, ContextBlock, ExploreContext } from "../extraction/types.js";
import { lookupSymbols } from "../graph/symbol-lookup.js";
import { GraphTraverser } from "../graph/traversal.js";
import { isTestFile } from "../search/query-utils.js";
import type { GraphQueries } from "../storage/graph-queries.js";

const DEFAULT_MAX_TOKENS = 1800;
const CHARS_PER_TOKEN = 4;
const MAX_SNIPPET_LINES = 65;

export function readNumberedCodeSlice(
  projectRoot: string,
  filePath: string,
  startLine: number,
  endLine: number,
  maxLines = MAX_SNIPPET_LINES,
): { startLine: number; endLine: number; content: string } | null {
  try {
    const abs = resolve(projectRoot, filePath);
    const raw = readFileSync(abs, "utf8");
    const lines = raw.split(/\r?\n/);
    const from = Math.max(1, startLine);
    const clampedEnd = Math.min(lines.length, Math.max(from, Math.min(endLine, from + maxLines - 1)));
    const numbered: string[] = [];
    for (let ln = from; ln <= clampedEnd; ln++) {
      numbered.push(`${ln}: ${lines[ln - 1] ?? ""}`);
    }
    if (clampedEnd < Math.min(lines.length, endLine)) {
      numbered.push(`... (${Math.min(lines.length, endLine) - clampedEnd} more lines)`);
    }
    return { startLine: from, endLine: clampedEnd, content: numbered.join("\n") };
  } catch {
    return null;
  }
}

export class ContextBuilder {
  private readonly traverser: GraphTraverser;

  constructor(
    private readonly queries: GraphQueries,
    private readonly projectRoot: string,
  ) {
    this.traverser = new GraphTraverser(queries);
  }

  buildExploreContext(
    query: string,
    options: {
      maxTokens?: number;
      maxDepth?: number;
      maxNodes?: number;
      limit?: number;
      includeTests?: boolean;
      staleFiles?: string[];
      warnings?: string[];
    } = {},
  ): ExploreContext {
    const maxTokens = Math.max(250, Math.min(options.maxTokens ?? DEFAULT_MAX_TOKENS, 12_000));
    const maxChars = maxTokens * CHARS_PER_TOKEN;
    const limit = Math.max(1, Math.min(options.limit ?? 8, 25));

    const hits = lookupSymbols(this.queries, query, {
      limit: limit * 2,
      includeGenerated: false,
    });
    const entryPoints: CodeNode[] = [];
    for (const h of hits) {
      if (!options.includeTests && isTestFile(h.node.filePath) && entryPoints.length >= 2) continue;
      entryPoints.push(h.node);
      if (entryPoints.length >= limit) break;
    }

    const subgraph = this.traverser.traverseBFS(
      entryPoints.map((n) => n.id),
      {
        maxDepth: Math.max(1, Math.min(options.maxDepth ?? 2, 4)),
        limit: Math.max(10, Math.min(options.maxNodes ?? 60, 200)),
        direction: "both",
        includeStart: true,
      },
    );

    const relatedFilesSet = new Set<string>();
    for (const node of subgraph.nodes.values()) {
      relatedFilesSet.add(node.filePath);
    }

    const generatedSet = this.queries.getGeneratedPathsAmong([...relatedFilesSet]);
    const codeBlocks: ContextBlock[] = [];
    let estimatedChars = 0;
    let truncated = Boolean(subgraph.truncated);

    // Put entry points first, then non-generated non-test related symbols within token budget
    const blockCandidates: CodeNode[] = [...entryPoints];
    for (const n of subgraph.nodes.values()) {
      if (n.kind === "file") continue;
      if (blockCandidates.some((e) => e.id === n.id)) continue;
      if (generatedSet.has(n.filePath)) continue;
      if (!options.includeTests && isTestFile(n.filePath)) continue;
      blockCandidates.push(n);
    }

    const coveredRanges = new Set<string>();
    for (const node of blockCandidates) {
      if (estimatedChars >= maxChars || codeBlocks.length >= 10) {
        truncated = true;
        break;
      }
      const rangeKey = `${node.filePath}:${node.startLine}`;
      if (coveredRanges.has(rangeKey)) continue;
      const sliced = readNumberedCodeSlice(
        this.projectRoot,
        node.filePath,
        node.startLine,
        node.endLine,
        45,
      );
      if (!sliced) continue;
      if (estimatedChars + sliced.content.length > maxChars && codeBlocks.length > 0) {
        truncated = true;
        break;
      }
      coveredRanges.add(rangeKey);
      estimatedChars += sliced.content.length;
      codeBlocks.push({
        filePath: node.filePath,
        startLine: sliced.startLine,
        endLine: sliced.endLine,
        language: node.language,
        content: sliced.content,
        node,
      });
    }

    const relatedFiles = [...relatedFilesSet].sort();
    const summary = `${entryPoints.length} entry symbol(s), ${subgraph.nodes.size} nodes across ${relatedFiles.length} file(s)`;

    return {
      query,
      summary,
      entryPoints,
      subgraph,
      codeBlocks,
      relatedFiles,
      staleFiles: options.staleFiles ?? [],
      warnings: options.warnings ?? [],
      stats: {
        totalNodes: subgraph.nodes.size,
        totalEdges: subgraph.edges.length,
        filesCount: relatedFiles.length,
        estimatedChars,
        estimatedTokens: Math.ceil(estimatedChars / CHARS_PER_TOKEN),
        truncated,
      },
    };
  }
}
