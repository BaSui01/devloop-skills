export type SupportedLanguage =
  | "typescript"
  | "tsx"
  | "javascript"
  | "jsx"
  | "go"
  | "python"
  | "rust"
  | "java"
  | "c"
  | "cpp"
  | "csharp"
  | "php"
  | "ruby"
  | "kotlin"
  | "swift"
  | "scala"
  | "lua"
  | "solidity"
  | "vue"
  | "svelte"
  | "astro"
  | "css"
  | "html"
  | "json"
  | "yaml"
  | "sql"
  | "bash"
  | "markdown"
  | "unknown";

export type CodeNodeKind =
  | "file"
  | "namespace"
  | "module"
  | "function"
  | "method"
  | "class"
  | "struct"
  | "interface"
  | "enum"
  | "type_alias"
  | "variable"
  | "constant"
  | "property"
  | "field"
  | "component"
  | "route"
  | "import"
  | "export";

export type CodeEdgeKind =
  | "contains"
  | "calls"
  | "imports"
  | "exports"
  | "extends"
  | "implements"
  | "references"
  | "instantiates";

export type RefStatus = "pending" | "failed";

export interface CodeNode {
  id: string;
  kind: CodeNodeKind;
  name: string;
  qualifiedName: string;
  filePath: string;
  language: SupportedLanguage;
  startLine: number;
  endLine: number;
  startColumn: number;
  endColumn: number;
  docstring?: string;
  signature?: string;
  visibility?: string;
  isExported: boolean;
  isAsync?: boolean;
  isStatic?: boolean;
  isAbstract?: boolean;
  decorators?: string[];
  typeParameters?: string[];
  returnType?: string;
  updatedAt?: number;
}

export interface CodeEdgeMetadata {
  refName?: string;
  refKind?: CodeEdgeKind;
  importedVia?: string;
  typeFrom?: string[];
  fnRef?: boolean;
  alias?: string;
  isTypeOnly?: boolean;
  [key: string]: unknown;
}

export interface CodeEdge {
  id?: number;
  source: string;
  target: string;
  kind: CodeEdgeKind;
  metadata?: CodeEdgeMetadata;
  line?: number;
  column?: number;
  provenance?: string | null;
}

export interface UnresolvedReference {
  rowId?: number;
  fromNodeId: string;
  referenceName: string;
  referenceKind: CodeEdgeKind;
  line: number;
  column: number;
  candidates?: string[];
  filePath: string;
  language: SupportedLanguage;
  status?: RefStatus;
  nameTail?: string;
}

export interface ExtractionError {
  message: string;
  filePath: string;
  severity: "warning" | "error";
  code?: string;
  line?: number;
}

export interface ObjectMembersRecord {
  owner: string;
  lines: string;
  names: string;
}

export interface ImportBindingSpec {
  localName: string;
  importedName: string;
  moduleSpecifier: string;
  isDefault: boolean;
  isNamespace: boolean;
  isTypeOnly: boolean;
  line: number;
}

export interface ReExportSpec {
  moduleSpecifier: string;
  names: Array<{ exportedName: string; localName: string }>;
  isStar: boolean;
  isTypeOnly: boolean;
  internalOnly?: boolean;
  line: number;
}

export interface ExtractionResult {
  nodes: CodeNode[];
  edges: CodeEdge[];
  unresolvedReferences: UnresolvedReference[];
  objectMembers: ObjectMembersRecord[];
  errors: ExtractionError[];
  durationMs: number;
  generated: boolean;
}

export type FactEntry = [value: string, line: number];
export type FileFacts = Record<string, FactEntry[]>;

export interface CodeFileRecord {
  path: string;
  contentHash: string;
  language: SupportedLanguage;
  size: number;
  modifiedAt: number;
  indexedAt: number;
  nodeCount: number;
  errors: ExtractionError[];
  generated: boolean;
  facts?: FileFacts;
}

export interface ResolutionLanguageDiagnostics {
  resolved: number;
  parkedFailed: number;
  droppedExternal: number;
  droppedUntypedMember: number;
  droppedAmbiguous: number;
  droppedUnboundLocal: number;
}

export interface ResolutionDiagnostics {
  totalProcessed: number;
  resolvedDirect: number;
  resolvedHeuristic: number;
  parkedFailed: number;
  droppedExternal: number;
  droppedUntypedMember: number;
  droppedAmbiguous: number;
  droppedUnboundLocal: number;
  byLanguage: Record<string, ResolutionLanguageDiagnostics>;
}

export interface SyncResult {
  success: boolean;
  filesScanned: number;
  filesAdded: number;
  filesModified: number;
  filesRemoved: number;
  filesSkipped: number;
  filesErrored: number;
  nodesCreated: number;
  edgesCreated: number;
  refsResolved: number;
  refsRetried: number;
  refsFailed: number;
  resolutionDiagnostics?: ResolutionDiagnostics;
  changedFilePaths: string[];
  removedFilePaths: string[];
  warnings: string[];
  fingerprint: string;
  durationMs: number;
}

export interface SearchResult {
  node: CodeNode;
  score: number;
  matchType: "exact" | "fts" | "segment" | "object_member" | "like";
  snippet?: string;
}

export interface Subgraph {
  nodes: Map<string, CodeNode>;
  edges: CodeEdge[];
  roots: string[];
  truncated?: boolean;
}

export interface TraversalOptions {
  maxDepth?: number;
  edgeKinds?: CodeEdgeKind[];
  nodeKinds?: CodeNodeKind[];
  direction?: "outgoing" | "incoming" | "both";
  limit?: number;
  includeStart?: boolean;
}

export interface ImpactOptions {
  maxDepth?: number;
  maxNodes?: number;
  maxEdges?: number;
  edgeKinds?: CodeEdgeKind[];
}

export interface ContextBlock {
  filePath: string;
  startLine: number;
  endLine: number;
  language: SupportedLanguage;
  content: string;
  node?: CodeNode;
}

export interface ExploreContext {
  query: string;
  summary: string;
  entryPoints: CodeNode[];
  subgraph: Subgraph;
  codeBlocks: ContextBlock[];
  relatedFiles: string[];
  staleFiles: string[];
  warnings: string[];
  stats: {
    totalNodes: number;
    totalEdges: number;
    filesCount: number;
    estimatedChars: number;
    estimatedTokens: number;
    truncated: boolean;
  };
}
