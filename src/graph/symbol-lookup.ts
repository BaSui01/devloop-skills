import type { CodeNode, CodeNodeKind, SearchResult } from "../extraction/types.js";
import {
  extractSegmentSearchWords,
  segmentLookupVariants,
  splitIdentifierSegments,
} from "../search/identifier-segments.js";
import {
  findListedMembers,
  findListedMembersHoldingTwo,
  listedMemberId,
} from "../search/object-member-names.js";
import {
  extractSearchTerms,
  extractSymbolsFromQuery,
  isTestFile,
  scorePathRelevance,
} from "../search/query-utils.js";
import type { GraphQueries } from "../storage/graph-queries.js";

const KIND_PRIORITY: Readonly<Record<string, number>> = {
  function: 14,
  method: 13,
  class: 13,
  struct: 13,
  interface: 12,
  component: 12,
  type_alias: 10,
  enum: 10,
  route: 11,
  constant: 7,
  variable: 6,
  property: 5,
  field: 5,
  namespace: 5,
  module: 5,
  file: 1,
};

export interface LookupOptions {
  kind?: CodeNodeKind;
  filePath?: string;
  limit?: number;
  includeGenerated?: boolean;
}

export function lookupSymbols(
  queries: GraphQueries,
  query: string,
  options: LookupOptions = {},
): SearchResult[] {
  const limit = Math.max(1, Math.min(options.limit ?? 25, 100));
  const trimmed = query.trim();
  if (!trimmed) {
    return queries.getTopExportedNodes(limit).map((node, i) => ({
      node,
      score: Math.max(1, 50 - i),
      matchType: "exact",
    }));
  }

  const symbols = extractSymbolsFromQuery(trimmed);
  const terms = extractSearchTerms(trimmed);
  const segmentWords = extractSegmentSearchWords(trimmed);
  const candidateMap = new Map<
    string,
    { node: CodeNode; score: number; matchType: SearchResult["matchType"]; snippet?: string }
  >();

  const recordHit = (
    node: CodeNode,
    baseScore: number,
    matchType: SearchResult["matchType"],
    snippet?: string,
  ) => {
    if (options.kind && node.kind !== options.kind) return;
    if (options.filePath && node.filePath !== options.filePath) return;

    const existing = candidateMap.get(node.id);
    if (!existing || existing.score < baseScore) {
      candidateMap.set(node.id, { node, score: baseScore, matchType, snippet });
    } else if (!existing.snippet && snippet) {
      existing.snippet = snippet;
    }
  };

  // 1. Exact identifier & qualified name matches (highest precision)
  const exactTargets = symbols.length > 0 ? symbols : [trimmed];
  for (const node of queries.findNodesByNames(exactTargets)) {
    const exactFull = node.name.toLowerCase() === trimmed.toLowerCase();
    recordHit(node, exactFull ? 160 : 120, "exact");
  }
  for (const node of queries.findNodesByQualifiedNames(exactTargets)) {
    const exactQ = node.qualifiedName.toLowerCase() === trimmed.toLowerCase();
    recordHit(node, exactQ ? 170 : 130, "exact");
  }
  if (!trimmed.includes(" ")) {
    for (const node of queries.findNodesByLowerName(trimmed, limit * 2)) {
      recordHit(node, 115, "exact");
    }
  }

  // 2. CamelCase / PascalCase / snake_case segment recall (`name_segment_vocab`)
  if (segmentWords.length > 0) {
    const expandedSegs = segmentWords.flatMap((w) => segmentLookupVariants(w));
    const minReq = segmentWords.length >= 2 ? 2 : 1;
    let matchedNames = queries.searchNamesBySegments(expandedSegs, minReq, 80);
    if (matchedNames.length === 0 && minReq > 1) {
      matchedNames = queries.searchNamesBySegments(expandedSegs, 1, 60);
    }
    if (matchedNames.length > 0) {
      for (const node of queries.findNodesByNames(matchedNames)) {
        recordHit(node, minReq >= 2 ? 95 : 70, "segment");
      }
    }
  }

  // 3. FTS5 search
  if (terms.length > 0) {
    for (const { node, rank } of queries.searchNodesFts(terms, limit * 3)) {
      const normalizedFts = Math.max(20, Math.min(110, 90 - Math.round(rank * 3)));
      recordHit(node, normalizedFts, "fts");
    }
  }

  // 4. Compact `object_members` search (for large config objects)
  if (terms.length > 0) {
    const omHits = queries.searchObjectMembers(terms, 15);
    const wordGroups = symbols
      .map((s) => {
        const parts = splitIdentifierSegments(s);
        return parts.length > 0 ? parts : [s.toLowerCase()];
      })
      .filter((g) => g.length > 0);
    const primaryWords = wordGroups[0] ?? splitIdentifierSegments(trimmed);
    for (const hit of omHits) {
      const members =
        wordGroups.length >= 2
          ? findListedMembersHoldingTwo(hit.names, hit.lines, wordGroups, 5)
          : findListedMembers(hit.names, hit.lines, primaryWords, 5);
      for (const member of members) {
        const virtualNode: CodeNode = {
          id: listedMemberId(hit.ownerNode.id, member),
          kind: "property",
          name: member.name,
          qualifiedName: `${hit.ownerNode.qualifiedName}.${[...member.path, member.name].join(".")}`,
          filePath: hit.ownerNode.filePath,
          language: hit.ownerNode.language,
          startLine: member.startLine,
          endLine: member.endLine,
          startColumn: 0,
          endColumn: 0,
          signature: `${member.path.length ? member.path.join(".") + "." : ""}${member.name} (member of ${hit.ownerNode.name})`,
          isExported: hit.ownerNode.isExported,
        };
        recordHit(virtualNode, 55 + member.match * 12, "object_member", virtualNode.signature);
      }
    }
  }

  // 5. Substring LIKE fallback if recall is sparse
  if (candidateMap.size < limit) {
    const probe = symbols[0] ?? trimmed.split(/\s+/)[0] ?? trimmed;
    if (probe.length >= 2) {
      for (const node of queries.findNodesByNameLike(probe, limit * 2)) {
        recordHit(node, 45, "like");
      }
    }
  }

  if (candidateMap.size === 0) return [];

  const filePaths = [...new Set([...candidateMap.values()].map((c) => c.node.filePath))];
  const generatedSet = queries.getGeneratedPathsAmong(filePaths);

  const scored: SearchResult[] = [];
  for (const item of candidateMap.values()) {
    const isGen = generatedSet.has(item.node.filePath);
    if (isGen && !options.includeGenerated && candidateMap.size > 5) {
      // Strongly demote generated code unless caller explicitly asked or few results exist
    }
    let finalScore = item.score;
    finalScore += KIND_PRIORITY[item.node.kind] ?? 3;
    if (item.node.isExported) finalScore += 12;
    if (!isTestFile(item.node.filePath)) finalScore += 14;
    if (isGen) finalScore -= 65;
    finalScore += scorePathRelevance(item.node.filePath, terms);
    scored.push({
      node: item.node,
      score: finalScore,
      matchType: item.matchType,
      snippet: item.snippet,
    });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.node.filePath.localeCompare(b.node.filePath) ||
      a.node.startLine - b.node.startLine,
  );
  return scored.slice(0, limit);
}

/**
 * Resolve a symbol specifier (`nodeId`, `file:line`, `qualifiedName`, or `name`)
 * cleanly to a primary node plus ordered disambiguation candidates.
 */
export function resolveTargetNode(
  queries: GraphQueries,
  target: string,
  filePathHint?: string,
): { node: CodeNode | null; candidates: CodeNode[] } {
  const clean = target.trim();
  if (!clean) return { node: null, candidates: [] };

  const byId = queries.getNodeById(clean);
  if (byId) return { node: byId, candidates: [byId] };

  // Support `path/to/file.ts:42` or `path/to/file.ts#Symbol`
  const colonLineMatch = clean.match(/^(.+?):(\d+)$/);
  if (colonLineMatch) {
    const filePart = colonLineMatch[1]!.replaceAll("\\", "/");
    const lineNum = Number(colonLineMatch[2]);
    const fileNodes = queries.getNodesByFile(filePart);
    const containing = fileNodes
      .filter((n) => n.kind !== "file" && n.startLine <= lineNum && n.endLine >= lineNum)
      .sort((a, b) => (b.endLine - b.startLine) * -1 - (a.endLine - a.startLine) * -1);
    const exactLine = containing.at(-1) ?? fileNodes.find((n) => n.startLine >= lineNum) ?? fileNodes[0];
    if (exactLine) return { node: exactLine, candidates: fileNodes };
  }

  // Exact file path?
  const fileNode = queries.getFileNode(clean.replaceAll("\\", "/"));
  if (fileNode) return { node: fileNode, candidates: [fileNode] };

  const ranked = lookupSymbols(queries, clean, { filePath: filePathHint, limit: 15, includeGenerated: true });
  const candidates = ranked.map((r) => r.node);
  return { node: candidates[0] ?? null, candidates };
}
