import type {
  CodeEdge,
  CodeEdgeKind,
  CodeEdgeMetadata,
  CodeFileRecord,
  CodeNode,
  CodeNodeKind,
  ExtractionError,
  ExtractionResult,
  FileFacts,
  RefStatus,
  SupportedLanguage,
  UnresolvedReference,
} from "../extraction/types.js";
import { splitIdentifierSegments } from "../search/identifier-segments.js";
import { referenceNameTail } from "../search/reference-tail.js";
import { CODE_GRAPH_FTS_MARKER, loadCodeGraphSchemaSql } from "./schema.js";
import { isFts5Available, type SqliteDatabase, type SqliteStatement } from "./sqlite-adapter.js";

const SQL_IN_CHUNK = 400;
const SQL_EDGE_CHUNK = 250;

const SECONDARY_INDEX_NAMES = [
  "idx_code_files_language",
  "idx_code_files_modified_at",
  "idx_code_files_generated",
  "idx_code_nodes_kind",
  "idx_code_nodes_name",
  "idx_code_nodes_qualified_name",
  "idx_code_nodes_file_path",
  "idx_code_nodes_language",
  "idx_code_nodes_file_line",
  "idx_code_nodes_lower_name",
  "idx_code_edges_kind",
  "idx_code_edges_source_kind",
  "idx_code_edges_target_kind",
  "idx_code_edges_provenance",
  "idx_unresolved_from_node",
  "idx_unresolved_name",
  "idx_unresolved_file_path",
  "idx_unresolved_from_name",
  "idx_unresolved_status",
  "idx_unresolved_failed_tail",
  "idx_unresolved_failed_import_tail",
  "idx_unresolved_failed_import_name",
  "idx_unresolved_failed_module_name",
  "idx_unresolved_failed_module_member",
] as const;

const FTS_TRIGGER_NAMES = [
  "code_nodes_ai",
  "code_nodes_ad",
  "code_nodes_au",
  "object_members_ai",
  "object_members_ad",
] as const;

export interface FileStatEntry {
  contentHash: string;
  size: number;
  modifiedAt: number;
  generated: boolean;
}

export interface FileLinkSummary {
  sourceFile: string;
  targetFile: string;
  kind: CodeEdgeKind;
  count: number;
  sampleLine: number | null;
}

export interface IncomingCallSiteRow {
  edge: CodeEdge;
  caller: CodeNode;
}

export interface OutgoingCalleeRow {
  edge: CodeEdge;
  callee: CodeNode;
}

export interface GraphSummaryStats {
  filesCount: number;
  generatedFilesCount: number;
  nodesCount: number;
  edgesCount: number;
  unresolvedPending: number;
  unresolvedFailed: number;
  languages: Record<string, number>;
  fingerprint: string | null;
}

function asString(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v : v === null || v === undefined ? fallback : String(v);
}

function asOptionalString(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function asNumber(v: unknown, fallback = 0): number {
  return typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : Number(v ?? fallback) || fallback;
}

function asOptionalNumber(v: unknown): number | undefined {
  if (v === null || v === undefined) return undefined;
  const n = asNumber(v, Number.NaN);
  return Number.isFinite(n) ? n : undefined;
}

function parseJsonStringArray(raw: unknown): string[] | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return undefined;
    return parsed.map((item) => String(item));
  } catch {
    return undefined;
  }
}

function parseJsonMetadata(raw: unknown): CodeEdgeMetadata | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as CodeEdgeMetadata;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function parseExtractionErrors(raw: unknown): ExtractionError[] {
  if (typeof raw !== "string" || !raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: ExtractionError[] = [];
    for (const item of parsed) {
      if (item && typeof item === "object" && "message" in item) {
        const rec = item as Record<string, unknown>;
        out.push({
          message: asString(rec.message),
          filePath: asString(rec.filePath),
          severity: rec.severity === "warning" ? "warning" : "error",
          code: asOptionalString(rec.code),
          line: asOptionalNumber(rec.line),
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

function parseFileFacts(raw: unknown): FileFacts | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const out: FileFacts = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (!Array.isArray(v)) continue;
      out[k] = v
        .filter((entry): entry is [string, number] =>
          Array.isArray(entry) && entry.length >= 2 && typeof entry[0] === "string" && typeof entry[1] === "number"
        )
        .map(([val, line]) => [val, line]);
    }
    return out;
  } catch {
    return undefined;
  }
}

export function rowToCodeFile(row: Record<string, unknown>): CodeFileRecord {
  return {
    path: asString(row.path),
    contentHash: asString(row.content_hash),
    language: asString(row.language, "unknown") as SupportedLanguage,
    size: asNumber(row.size),
    modifiedAt: asNumber(row.modified_at),
    indexedAt: asNumber(row.indexed_at),
    nodeCount: asNumber(row.node_count),
    errors: parseExtractionErrors(row.errors),
    generated: asNumber(row.generated) === 1,
    facts: parseFileFacts(row.facts_json),
  };
}

export function rowToCodeNode(row: Record<string, unknown>): CodeNode {
  return {
    id: asString(row.id),
    kind: asString(row.kind, "variable") as CodeNodeKind,
    name: asString(row.name),
    qualifiedName: asString(row.qualified_name),
    filePath: asString(row.file_path),
    language: asString(row.language, "unknown") as SupportedLanguage,
    startLine: asNumber(row.start_line, 1),
    endLine: asNumber(row.end_line, 1),
    startColumn: asNumber(row.start_column, 0),
    endColumn: asNumber(row.end_column, 0),
    docstring: asOptionalString(row.docstring),
    signature: asOptionalString(row.signature),
    visibility: asOptionalString(row.visibility),
    isExported: asNumber(row.is_exported) === 1,
    isAsync: row.is_async ? asNumber(row.is_async) === 1 : undefined,
    isStatic: row.is_static ? asNumber(row.is_static) === 1 : undefined,
    isAbstract: row.is_abstract ? asNumber(row.is_abstract) === 1 : undefined,
    decorators: parseJsonStringArray(row.decorators),
    typeParameters: parseJsonStringArray(row.type_parameters),
    returnType: asOptionalString(row.return_type),
    updatedAt: asOptionalNumber(row.updated_at),
  };
}

export function rowToCodeEdge(row: Record<string, unknown>, prefix = ""): CodeEdge {
  return {
    id: asOptionalNumber(row[`${prefix}id`]),
    source: asString(row[`${prefix}source`]),
    target: asString(row[`${prefix}target`]),
    kind: asString(row[`${prefix}kind`], "references") as CodeEdgeKind,
    metadata: parseJsonMetadata(row[`${prefix}metadata`]),
    line: asOptionalNumber(row[`${prefix}line`]),
    column: asOptionalNumber(row[`${prefix}col`]),
    provenance: row[`${prefix}provenance`] === null ? null : asOptionalString(row[`${prefix}provenance`]),
  };
}

export function rowToUnresolvedRef(row: Record<string, unknown>): UnresolvedReference {
  return {
    rowId: asOptionalNumber(row.id),
    fromNodeId: asString(row.from_node_id),
    referenceName: asString(row.reference_name),
    referenceKind: asString(row.reference_kind, "references") as CodeEdgeKind,
    line: asNumber(row.line, 1),
    column: asNumber(row.col, 0),
    candidates: parseJsonStringArray(row.candidates),
    filePath: asString(row.file_path),
    language: asString(row.language, "unknown") as SupportedLanguage,
    status: (asString(row.status, "pending") as RefStatus),
    nameTail: asOptionalString(row.name_tail),
  };
}

function chunkList<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

function placeholders(count: number): string {
  return Array.from({ length: count }, () => "?").join(",");
}

export function escapeFts5Query(rawTerms: readonly string[]): string {
  const clean = rawTerms
    .map((t) => t.replace(/"/g, "").trim())
    .filter((t) => t.length > 0 && !/^(AND|OR|NOT|NEAR)$/i.test(t));
  if (clean.length === 0) return "";
  return clean.map((t) => `"${t}"`).join(" OR ");
}

export class GraphQueries {
  private readonly stmts = new Map<string, SqliteStatement>();
  private readonly ftsEnabled: boolean;

  constructor(private readonly db: SqliteDatabase) {
    this.ftsEnabled = isFts5Available(db);
  }

  get hasFts5(): boolean {
    return this.ftsEnabled;
  }

  clearStatementCache(): void {
    this.stmts.clear();
  }

  private stmt(key: string, sql: string): SqliteStatement {
    let cached = this.stmts.get(key);
    if (!cached) {
      cached = this.db.prepare(sql);
      this.stmts.set(key, cached);
    }
    return cached;
  }

  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK;");
      } catch (rbErr) {
        void rbErr;
      }
      throw err;
    }
  }

  // ---------------------------------------------------------------------------
  // Bulk Load Optimization (for cold/large sync >= 100 files)
  // ---------------------------------------------------------------------------

  beginBulkCodeLoad(): void {
    this.clearStatementCache();
    for (const trig of FTS_TRIGGER_NAMES) {
      this.db.exec(`DROP TRIGGER IF EXISTS ${trig};`);
    }
    for (const idx of SECONDARY_INDEX_NAMES) {
      this.db.exec(`DROP INDEX IF EXISTS ${idx};`);
    }
  }

  endBulkCodeLoad(): void {
    const schemaSql = loadCodeGraphSchemaSql();
    const qIdxMarker = "-- Query Indexes";
    const startIdx = schemaSql.indexOf(qIdxMarker);
    const ftsMarkerIdx = schemaSql.indexOf(CODE_GRAPH_FTS_MARKER);

    if (startIdx >= 0) {
      const indexSection =
        ftsMarkerIdx > startIdx ? schemaSql.slice(startIdx, ftsMarkerIdx) : schemaSql.slice(startIdx);
      this.db.exec(indexSection);
    }
    if (this.ftsEnabled && ftsMarkerIdx >= 0) {
      this.db.exec(schemaSql.slice(ftsMarkerIdx));
      this.db.exec("INSERT INTO code_nodes_fts(code_nodes_fts) VALUES ('rebuild');");
      this.db.exec("INSERT INTO object_members_fts(object_members_fts) VALUES ('rebuild');");
    }
    this.clearStatementCache();
  }

  // ---------------------------------------------------------------------------
  // Metadata
  // ---------------------------------------------------------------------------

  getMetadata(key: string): string | null {
    const row = this.stmt("meta.get", "SELECT value FROM code_metadata WHERE key = ?").get(key);
    return row ? asString(row.value) : null;
  }

  setMetadata(key: string, value: string): void {
    this.stmt(
      "meta.set",
      `INSERT INTO code_metadata (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(key, value, Date.now());
  }

  // ---------------------------------------------------------------------------
  // Files
  // ---------------------------------------------------------------------------

  getFile(filePath: string): CodeFileRecord | null {
    const row = this.stmt("file.get", "SELECT * FROM code_files WHERE path = ?").get(filePath);
    return row ? rowToCodeFile(row) : null;
  }

  getAllFiles(): CodeFileRecord[] {
    const rows = this.stmt("file.all", "SELECT * FROM code_files ORDER BY path ASC").all();
    return rows.map(rowToCodeFile);
  }

  getAllFileStatMap(): Map<string, FileStatEntry> {
    const map = new Map<string, FileStatEntry>();
    for (const row of this.stmt(
      "file.statMap",
      "SELECT path, content_hash, size, modified_at, generated FROM code_files",
    ).iterate()) {
      map.set(asString(row.path), {
        contentHash: asString(row.content_hash),
        size: asNumber(row.size),
        modifiedAt: asNumber(row.modified_at),
        generated: asNumber(row.generated) === 1,
      });
    }
    return map;
  }

  getGeneratedPathsAmong(paths: readonly string[]): Set<string> {
    const out = new Set<string>();
    if (paths.length === 0) return out;
    for (const chunk of chunkList(paths, SQL_IN_CHUNK)) {
      const sql = `SELECT path FROM code_files WHERE generated = 1 AND path IN (${placeholders(chunk.length)})`;
      for (const row of this.db.prepare(sql).all(...chunk)) {
        out.add(asString(row.path));
      }
    }
    return out;
  }

  upsertFile(file: CodeFileRecord): void {
    this.stmt(
      "file.upsert",
      `INSERT INTO code_files (path, content_hash, language, size, modified_at, indexed_at, node_count, errors, generated, facts_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(path) DO UPDATE SET
         content_hash = excluded.content_hash,
         language = excluded.language,
         size = excluded.size,
         modified_at = excluded.modified_at,
         indexed_at = excluded.indexed_at,
         node_count = excluded.node_count,
         errors = excluded.errors,
         generated = excluded.generated,
         facts_json = excluded.facts_json`,
    ).run(
      file.path,
      file.contentHash,
      file.language,
      file.size,
      file.modifiedAt,
      file.indexedAt,
      file.nodeCount,
      file.errors.length > 0 ? JSON.stringify(file.errors) : null,
      file.generated ? 1 : 0,
      file.facts ? JSON.stringify(file.facts) : null,
    );
  }

  deleteFile(filePath: string): number {
    const res = this.stmt("file.del", "DELETE FROM code_files WHERE path = ?").run(filePath);
    return Number(res.changes);
  }

  deleteFiles(filePaths: readonly string[]): number {
    if (filePaths.length === 0) return 0;
    let total = 0;
    for (const chunk of chunkList(filePaths, SQL_IN_CHUNK)) {
      const res = this.db
        .prepare(`DELETE FROM code_files WHERE path IN (${placeholders(chunk.length)})`)
        .run(...chunk);
      total += Number(res.changes);
    }
    return total;
  }

  // ---------------------------------------------------------------------------
  // Nodes / Edges / Bundle Persistence
  // ---------------------------------------------------------------------------

  insertNode(node: CodeNode): void {
    this.stmt(
      "node.insert",
      `INSERT OR REPLACE INTO code_nodes (
         id, kind, name, qualified_name, file_path, language,
         start_line, end_line, start_column, end_column,
         docstring, signature, visibility, is_exported, is_async,
         is_static, is_abstract, decorators, type_parameters, return_type, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      node.id,
      node.kind,
      node.name,
      node.qualifiedName,
      node.filePath,
      node.language,
      node.startLine,
      node.endLine,
      node.startColumn,
      node.endColumn,
      node.docstring ?? null,
      node.signature ?? null,
      node.visibility ?? null,
      node.isExported ? 1 : 0,
      node.isAsync ? 1 : 0,
      node.isStatic ? 1 : 0,
      node.isAbstract ? 1 : 0,
      node.decorators?.length ? JSON.stringify(node.decorators) : null,
      node.typeParameters?.length ? JSON.stringify(node.typeParameters) : null,
      node.returnType ?? null,
      node.updatedAt ?? Date.now(),
    );
  }

  insertEdge(edge: CodeEdge): boolean {
    const res = this.stmt(
      "edge.insert",
      `INSERT OR IGNORE INTO code_edges (source, target, kind, metadata, line, col, provenance)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      edge.source,
      edge.target,
      edge.kind,
      edge.metadata ? JSON.stringify(edge.metadata) : null,
      edge.line ?? null,
      edge.column ?? null,
      edge.provenance ?? null,
    );
    return Number(res.changes) > 0;
  }

  insertEdges(edges: readonly CodeEdge[]): number {
    let inserted = 0;
    for (const edge of edges) {
      if (this.insertEdge(edge)) inserted += 1;
    }
    return inserted;
  }

  insertUnresolvedRef(ref: UnresolvedReference): void {
    const status = ref.status ?? "pending";
    const nameTail =
      ref.nameTail ??
      (status === "failed" ? referenceNameTail(ref.referenceName, ref.referenceKind) : "");
    this.stmt(
      "ref.insert",
      `INSERT INTO unresolved_refs (
         from_node_id, reference_name, reference_kind, line, col,
         candidates, file_path, language, status, name_tail
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      ref.fromNodeId,
      ref.referenceName,
      ref.referenceKind,
      ref.line,
      ref.column,
      ref.candidates?.length ? JSON.stringify(ref.candidates) : null,
      ref.filePath,
      ref.language,
      status,
      nameTail,
    );
  }

  replaceFileBundle(
    file: CodeFileRecord,
    extraction: ExtractionResult,
    opts: { knownNew?: boolean; skipSegments?: boolean } = {},
  ): { nodesCreated: number; edgesCreated: number } {
    if (!opts.knownNew) {
      this.stmt("node.delFile", "DELETE FROM code_nodes WHERE file_path = ?").run(file.path);
    }

    const validNodes = extraction.nodes.filter(
      (n) => Boolean(n.id && n.kind && n.name && n.filePath && n.language),
    );
    const insertedIds = new Set(validNodes.map((n) => n.id));
    const validEdges = extraction.edges.filter(
      (e) => insertedIds.has(e.source) && insertedIds.has(e.target),
    );
    const validRefs = extraction.unresolvedReferences.filter((r) => insertedIds.has(r.fromNodeId));

    this.upsertFile({ ...file, nodeCount: validNodes.length });

    for (const node of validNodes) {
      this.insertNode(node);
    }

    if (!opts.skipSegments) {
      const insertSeg = this.stmt(
        "seg.insert",
        "INSERT OR IGNORE INTO name_segment_vocab (segment, name) VALUES (?, ?)",
      );
      for (const node of validNodes) {
        if (node.kind === "file") continue;
        for (const seg of splitIdentifierSegments(node.name)) {
          insertSeg.run(seg, node.name);
        }
      }
    }

    let edgesCreated = 0;
    for (const edge of validEdges) {
      if (this.insertEdge(edge)) edgesCreated += 1;
    }

    for (const om of extraction.objectMembers) {
      if (!insertedIds.has(om.owner)) continue;
      this.stmt(
        "om.upsert",
        `INSERT INTO object_members (owner, lines, names) VALUES (?, ?, ?)
         ON CONFLICT(owner) DO UPDATE SET lines = excluded.lines, names = excluded.names`,
      ).run(om.owner, om.lines, om.names);
    }

    for (const ref of validRefs) {
      this.insertUnresolvedRef({
        ...ref,
        filePath: ref.filePath || file.path,
        language: ref.language || file.language,
      });
    }

    return { nodesCreated: validNodes.length, edgesCreated };
  }

  // ---------------------------------------------------------------------------
  // Node / Edge Reads
  // ---------------------------------------------------------------------------

  getNodeById(id: string): CodeNode | null {
    const row = this.stmt("node.byId", "SELECT * FROM code_nodes WHERE id = ?").get(id);
    return row ? rowToCodeNode(row) : null;
  }

  getNodesByIds(ids: readonly string[]): CodeNode[] {
    if (ids.length === 0) return [];
    const out: CodeNode[] = [];
    for (const chunk of chunkList(ids, SQL_IN_CHUNK)) {
      const rows = this.db
        .prepare(`SELECT * FROM code_nodes WHERE id IN (${placeholders(chunk.length)})`)
        .all(...chunk);
      for (const r of rows) out.push(rowToCodeNode(r));
    }
    return out;
  }

  getNodesByFile(filePath: string): CodeNode[] {
    const rows = this.stmt(
      "node.byFile",
      "SELECT * FROM code_nodes WHERE file_path = ? ORDER BY start_line ASC, start_column ASC",
    ).all(filePath);
    return rows.map(rowToCodeNode);
  }

  getFileNode(filePath: string): CodeNode | null {
    const row = this.stmt(
      "node.file",
      "SELECT * FROM code_nodes WHERE file_path = ? AND kind = 'file' LIMIT 1",
    ).get(filePath);
    return row ? rowToCodeNode(row) : null;
  }

  findNodesByName(
    name: string,
    opts: { kind?: CodeNodeKind; language?: SupportedLanguage; limit?: number } = {},
  ): CodeNode[] {
    const conditions = ["name = ?"];
    const params: unknown[] = [name];
    if (opts.kind) {
      conditions.push("kind = ?");
      params.push(opts.kind);
    }
    if (opts.language) {
      conditions.push("language = ?");
      params.push(opts.language);
    }
    const limit = Math.max(1, opts.limit ?? 100);
    params.push(limit);
    const rows = this.db
      .prepare(`SELECT * FROM code_nodes WHERE ${conditions.join(" AND ")} ORDER BY is_exported DESC, id ASC LIMIT ?`)
      .all(...params);
    return rows.map(rowToCodeNode);
  }

  findNodesByNames(names: readonly string[]): CodeNode[] {
    if (names.length === 0) return [];
    const out: CodeNode[] = [];
    for (const chunk of chunkList(names, SQL_IN_CHUNK)) {
      const rows = this.db
        .prepare(`SELECT * FROM code_nodes WHERE name IN (${placeholders(chunk.length)})`)
        .all(...chunk);
      for (const r of rows) out.push(rowToCodeNode(r));
    }
    return out;
  }

  findNodesByQualifiedNames(names: readonly string[]): CodeNode[] {
    if (names.length === 0) return [];
    const out: CodeNode[] = [];
    for (const chunk of chunkList(names, SQL_IN_CHUNK)) {
      const rows = this.db
        .prepare(`SELECT * FROM code_nodes WHERE qualified_name IN (${placeholders(chunk.length)})`)
        .all(...chunk);
      for (const r of rows) out.push(rowToCodeNode(r));
    }
    return out;
  }

  findNodesByLowerName(lowerName: string, limit = 50): CodeNode[] {
    const rows = this.stmt(
      "node.lowerName",
      "SELECT * FROM code_nodes WHERE lower(name) = ? ORDER BY is_exported DESC LIMIT ?",
    ).all(lowerName.toLowerCase(), limit);
    return rows.map(rowToCodeNode);
  }

  findNodesByNameLike(pattern: string, limit = 50): CodeNode[] {
    const rows = this.stmt(
      "node.likeName",
      `SELECT * FROM code_nodes
       WHERE kind != 'file' AND (name LIKE ? OR qualified_name LIKE ?)
       ORDER BY is_exported DESC, length(name) ASC LIMIT ?`,
    ).all(`%${pattern}%`, `%${pattern}%`, limit);
    return rows.map(rowToCodeNode);
  }

  getTopExportedNodes(limit = 50): CodeNode[] {
    const rows = this.stmt(
      "node.topExported",
      `SELECT n.* FROM code_nodes n
       JOIN code_files f ON f.path = n.file_path
       WHERE n.kind != 'file' AND n.is_exported = 1 AND f.generated = 0
       ORDER BY n.file_path ASC, n.start_line ASC LIMIT ?`,
    ).all(limit);
    return rows.map(rowToCodeNode);
  }

  getOutgoingEdges(nodeId: string, kinds?: readonly CodeEdgeKind[]): CodeEdge[] {
    if (kinds?.length) {
      const rows = this.db
        .prepare(`SELECT * FROM code_edges WHERE source = ? AND kind IN (${placeholders(kinds.length)})`)
        .all(nodeId, ...kinds);
      return rows.map((r) => rowToCodeEdge(r));
    }
    const rows = this.stmt("edge.out", "SELECT * FROM code_edges WHERE source = ?").all(nodeId);
    return rows.map((r) => rowToCodeEdge(r));
  }

  getIncomingEdges(nodeId: string, kinds?: readonly CodeEdgeKind[]): CodeEdge[] {
    if (kinds?.length) {
      const rows = this.db
        .prepare(`SELECT * FROM code_edges WHERE target = ? AND kind IN (${placeholders(kinds.length)})`)
        .all(nodeId, ...kinds);
      return rows.map((r) => rowToCodeEdge(r));
    }
    const rows = this.stmt("edge.in", "SELECT * FROM code_edges WHERE target = ?").all(nodeId);
    return rows.map((r) => rowToCodeEdge(r));
  }

  getCallersForTargetIds(targetIds: readonly string[], edgeKinds: readonly CodeEdgeKind[] = ["calls", "references", "instantiates"]): IncomingCallSiteRow[] {
    if (targetIds.length === 0) return [];
    const kindSql = edgeKinds.length > 0 ? `AND e.kind IN (${placeholders(edgeKinds.length)})` : "";
    const out: IncomingCallSiteRow[] = [];
    for (const chunk of chunkList(targetIds, SQL_EDGE_CHUNK)) {
      const sql = `
        SELECT
          e.id AS e_id, e.source AS e_source, e.target AS e_target, e.kind AS e_kind,
          e.metadata AS e_metadata, e.line AS e_line, e.col AS e_col, e.provenance AS e_provenance,
          n.*
        FROM code_edges e
        JOIN code_nodes n ON n.id = e.source
        WHERE e.target IN (${placeholders(chunk.length)}) ${kindSql}
      `;
      const rows = this.db.prepare(sql).all(...chunk, ...edgeKinds);
      for (const r of rows) {
        out.push({ edge: rowToCodeEdge(r, "e_"), caller: rowToCodeNode(r) });
      }
    }
    return out;
  }

  getCalleesForSourceIds(sourceIds: readonly string[], edgeKinds: readonly CodeEdgeKind[] = ["calls", "references", "instantiates"]): OutgoingCalleeRow[] {
    if (sourceIds.length === 0) return [];
    const kindSql = edgeKinds.length > 0 ? `AND e.kind IN (${placeholders(edgeKinds.length)})` : "";
    const out: OutgoingCalleeRow[] = [];
    for (const chunk of chunkList(sourceIds, SQL_EDGE_CHUNK)) {
      const sql = `
        SELECT
          e.id AS e_id, e.source AS e_source, e.target AS e_target, e.kind AS e_kind,
          e.metadata AS e_metadata, e.line AS e_line, e.col AS e_col, e.provenance AS e_provenance,
          n.*
        FROM code_edges e
        JOIN code_nodes n ON n.id = e.target
        WHERE e.source IN (${placeholders(chunk.length)}) ${kindSql}
      `;
      const rows = this.db.prepare(sql).all(...chunk, ...edgeKinds);
      for (const r of rows) {
        out.push({ edge: rowToCodeEdge(r, "e_"), callee: rowToCodeNode(r) });
      }
    }
    return out;
  }

  getEdgesBetweenFiles(kinds?: readonly CodeEdgeKind[]): FileLinkSummary[] {
    const kindFilter = kinds?.length ? `AND e.kind IN (${placeholders(kinds.length)})` : "";
    const sql = `
      SELECT
        s.file_path AS source_file,
        t.file_path AS target_file,
        e.kind AS kind,
        COUNT(*) AS cnt,
        MIN(e.line) AS sample_line
      FROM code_edges e
      JOIN code_nodes s ON s.id = e.source
      JOIN code_nodes t ON t.id = e.target
      WHERE s.file_path != t.file_path ${kindFilter}
      GROUP BY s.file_path, t.file_path, e.kind
      ORDER BY source_file ASC, target_file ASC
    `;
    const rows = kinds?.length ? this.db.prepare(sql).all(...kinds) : this.db.prepare(sql).all();
    return rows.map((r) => ({
      sourceFile: asString(r.source_file),
      targetFile: asString(r.target_file),
      kind: asString(r.kind) as CodeEdgeKind,
      count: asNumber(r.cnt),
      sampleLine: r.sample_line === null || r.sample_line === undefined ? null : asNumber(r.sample_line),
    }));
  }

  getIncomingCrossFileEdgesIntoFiles(
    targetFilePaths: readonly string[],
    excludeSourceFiles: ReadonlySet<string>,
  ): Array<{ edge: CodeEdge; sourceNode: CodeNode; targetNode: CodeNode }> {
    if (targetFilePaths.length === 0) return [];
    const out: Array<{ edge: CodeEdge; sourceNode: CodeNode; targetNode: CodeNode }> = [];
    for (const chunk of chunkList(targetFilePaths, SQL_EDGE_CHUNK)) {
      const sql = `
        SELECT
          e.id AS e_id, e.source AS e_source, e.target AS e_target, e.kind AS e_kind,
          e.metadata AS e_metadata, e.line AS e_line, e.col AS e_col, e.provenance AS e_provenance,
          sn.id AS sn_id, sn.kind AS sn_kind, sn.name AS sn_name, sn.qualified_name AS sn_qualified_name,
          sn.file_path AS sn_file_path, sn.language AS sn_language, sn.start_line AS sn_start_line,
          sn.end_line AS sn_end_line, sn.start_column AS sn_start_column, sn.end_column AS sn_end_column,
          sn.is_exported AS sn_is_exported,
          tn.id AS tn_id, tn.kind AS tn_kind, tn.name AS tn_name, tn.qualified_name AS tn_qualified_name,
          tn.file_path AS tn_file_path, tn.language AS tn_language, tn.start_line AS tn_start_line,
          tn.end_line AS tn_end_line, tn.start_column AS tn_start_column, tn.end_column AS tn_end_column,
          tn.is_exported AS tn_is_exported
        FROM code_edges e
        JOIN code_nodes tn ON tn.id = e.target
        JOIN code_nodes sn ON sn.id = e.source
        WHERE tn.file_path IN (${placeholders(chunk.length)})
          AND sn.file_path != tn.file_path
          AND e.kind != 'contains'
      `;
      for (const r of this.db.prepare(sql).all(...chunk)) {
        const srcFile = asString(r.sn_file_path);
        if (excludeSourceFiles.has(srcFile)) continue;
        out.push({
          edge: rowToCodeEdge(r, "e_"),
          sourceNode: {
            id: asString(r.sn_id),
            kind: asString(r.sn_kind) as CodeNodeKind,
            name: asString(r.sn_name),
            qualifiedName: asString(r.sn_qualified_name),
            filePath: srcFile,
            language: asString(r.sn_language, "unknown") as SupportedLanguage,
            startLine: asNumber(r.sn_start_line, 1),
            endLine: asNumber(r.sn_end_line, 1),
            startColumn: asNumber(r.sn_start_column, 0),
            endColumn: asNumber(r.sn_end_column, 0),
            isExported: asNumber(r.sn_is_exported) === 1,
          },
          targetNode: {
            id: asString(r.tn_id),
            kind: asString(r.tn_kind) as CodeNodeKind,
            name: asString(r.tn_name),
            qualifiedName: asString(r.tn_qualified_name),
            filePath: asString(r.tn_file_path),
            language: asString(r.tn_language, "unknown") as SupportedLanguage,
            startLine: asNumber(r.tn_start_line, 1),
            endLine: asNumber(r.tn_end_line, 1),
            startColumn: asNumber(r.tn_start_column, 0),
            endColumn: asNumber(r.tn_end_column, 0),
            isExported: asNumber(r.tn_is_exported) === 1,
          },
        });
      }
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Unresolved Refs & Selective Failed-Ref Retry
  // ---------------------------------------------------------------------------

  getPendingReferences(limit?: number): UnresolvedReference[] {
    if (limit !== undefined) {
      const rows = this.stmt(
        "ref.pendingLimit",
        "SELECT * FROM unresolved_refs WHERE status = 'pending' ORDER BY id ASC LIMIT ?",
      ).all(limit);
      return rows.map(rowToUnresolvedRef);
    }
    const rows = this.stmt(
      "ref.pendingAll",
      "SELECT * FROM unresolved_refs WHERE status = 'pending' ORDER BY id ASC",
    ).all();
    return rows.map(rowToUnresolvedRef);
  }

  getPendingReferenceCount(): number {
    const row = this.stmt(
      "ref.pendingCount",
      "SELECT COUNT(*) AS cnt FROM unresolved_refs WHERE status = 'pending'",
    ).get();
    return asNumber(row?.cnt);
  }

  deleteUnresolvedRefsByRowIds(rowIds: readonly number[]): void {
    if (rowIds.length === 0) return;
    for (const chunk of chunkList(rowIds, SQL_IN_CHUNK)) {
      this.db
        .prepare(`DELETE FROM unresolved_refs WHERE id IN (${placeholders(chunk.length)})`)
        .run(...chunk);
    }
  }

  markReferencesFailed(
    items: ReadonlyArray<{
      rowId: number;
      referenceName: string;
      referenceKind: CodeEdgeKind;
      nameTail?: string;
    }>,
  ): void {
    if (items.length === 0) return;
    const upd = this.stmt(
      "ref.markFailed",
      "UPDATE unresolved_refs SET status = 'failed', name_tail = ? WHERE id = ?",
    );
    for (const item of items) {
      const tail = item.nameTail ?? referenceNameTail(item.referenceName, item.referenceKind);
      upd.run(tail, item.rowId);
    }
  }

  getRetryableFailedReferences(names: readonly string[], totalLimit = 5000): UnresolvedReference[] {
    const unique = [...new Set(names.filter(Boolean))];
    if (unique.length === 0) return [];
    const out: UnresolvedReference[] = [];
    for (const chunk of chunkList(unique, SQL_IN_CHUNK)) {
      const remaining = totalLimit - out.length;
      if (remaining <= 0) break;
      const rows = this.db
        .prepare(
          `SELECT * FROM unresolved_refs
           WHERE status = 'failed' AND name_tail IN (${placeholders(chunk.length)})
           LIMIT ?`,
        )
        .all(...chunk, remaining);
      for (const r of rows) out.push(rowToUnresolvedRef(r));
    }
    return out;
  }

  getRetryableFailedImports(pathKeys: readonly string[], limit = 2000): UnresolvedReference[] {
    const unique = [...new Set(pathKeys.filter(Boolean))];
    if (unique.length === 0) return [];
    const out: UnresolvedReference[] = [];
    for (const chunk of chunkList(unique, SQL_IN_CHUNK)) {
      const remaining = limit - out.length;
      if (remaining <= 0) break;
      const rows = this.db
        .prepare(
          `SELECT * FROM unresolved_refs
           WHERE status = 'failed' AND reference_kind = 'imports' AND name_tail IN (${placeholders(chunk.length)})
           LIMIT ?`,
        )
        .all(...chunk, remaining);
      for (const r of rows) out.push(rowToUnresolvedRef(r));
    }
    return out;
  }

  reopenFailedReferences(rowIds: readonly number[]): number {
    if (rowIds.length === 0) return 0;
    let total = 0;
    for (const chunk of chunkList(rowIds, SQL_IN_CHUNK)) {
      const res = this.db
        .prepare(
          `UPDATE unresolved_refs SET status = 'pending' WHERE id IN (${placeholders(chunk.length)}) AND status = 'failed'`,
        )
        .run(...chunk);
      total += Number(res.changes);
    }
    return total;
  }

  reopenFailedRefsInFiles(filePaths: readonly string[]): number {
    if (filePaths.length === 0) return 0;
    let total = 0;
    for (const chunk of chunkList(filePaths, SQL_IN_CHUNK)) {
      const res = this.db
        .prepare(
          `UPDATE unresolved_refs SET status = 'pending' WHERE status = 'failed' AND file_path IN (${placeholders(chunk.length)})`,
        )
        .run(...chunk);
      total += Number(res.changes);
    }
    return total;
  }

  // ---------------------------------------------------------------------------
  // Search (FTS5 + CamelCase/PascalCase Segment Vocab + ObjectMembers + LIKE)
  // ---------------------------------------------------------------------------

  searchNodesFts(terms: readonly string[], limit = 30): Array<{ node: CodeNode; rank: number }> {
    const matchExpr = escapeFts5Query(terms);
    if (!matchExpr) return [];
    if (!this.ftsEnabled) {
      return this.findNodesByNameLike(terms[0] ?? "", limit).map((node, i) => ({
        node,
        rank: -(100 - i),
      }));
    }
    try {
      const rows = this.stmt(
        "search.fts",
        `SELECT n.*, bm25(code_nodes_fts, 0.0, 10.0, 6.0, 2.0, 3.0) AS rank
         FROM code_nodes_fts f
         JOIN code_nodes n ON n.rowid = f.rowid
         WHERE code_nodes_fts MATCH ?
         ORDER BY rank ASC
         LIMIT ?`,
      ).all(matchExpr, limit);
      return rows.map((r) => ({ node: rowToCodeNode(r), rank: asNumber(r.rank) }));
    } catch {
      return this.findNodesByNameLike(terms[0] ?? "", limit).map((node, i) => ({
        node,
        rank: -(100 - i),
      }));
    }
  }

  searchNamesBySegments(segments: readonly string[], minMatchCount = 1, limit = 80): string[] {
    const unique = [...new Set(segments.map((s) => s.toLowerCase()).filter((s) => s.length >= 2))];
    if (unique.length === 0) return [];
    const reqMatches = Math.max(1, Math.min(minMatchCount, unique.length));
    const sql = `
      SELECT name, COUNT(DISTINCT segment) AS hits
      FROM name_segment_vocab
      WHERE segment IN (${placeholders(unique.length)})
      GROUP BY name
      HAVING COUNT(DISTINCT segment) >= ?
      ORDER BY hits DESC, length(name) ASC
      LIMIT ?
    `;
    const rows = this.db.prepare(sql).all(...unique, reqMatches, limit);
    return rows.map((r) => asString(r.name));
  }

  searchObjectMembers(
    terms: readonly string[],
    limit = 20,
  ): Array<{ ownerNode: CodeNode; names: string; lines: string }> {
    const clean = terms.filter((t) => t.length >= 2);
    if (clean.length === 0) return [];
    const ftsExpr = escapeFts5Query(clean);
    if (!ftsExpr) return [];
    if (this.ftsEnabled) {
      try {
        const rows = this.stmt(
          "search.objFts",
          `SELECT om.names AS om_names, om.lines AS om_lines, n.*
           FROM object_members_fts f
           JOIN object_members om ON om.id = f.rowid
           JOIN code_nodes n ON n.id = om.owner
           WHERE object_members_fts MATCH ?
           LIMIT ?`,
        ).all(ftsExpr, limit);
        return rows.map((r) => ({
          ownerNode: rowToCodeNode(r),
          names: asString(r.om_names),
          lines: asString(r.om_lines),
        }));
      } catch (err) {
        void err;
      }
    }
    const rows = this.stmt(
      "search.objLike",
      `SELECT om.names AS om_names, om.lines AS om_lines, n.*
       FROM object_members om
       JOIN code_nodes n ON n.id = om.owner
       WHERE lower(om.names) LIKE ?
       LIMIT ?`,
    ).all(`%${clean[0]!.toLowerCase()}%`, limit);
    return rows.map((r) => ({
      ownerNode: rowToCodeNode(r),
      names: asString(r.om_names),
      lines: asString(r.om_lines),
    }));
  }

  // ---------------------------------------------------------------------------
  // Summary & Counts
  // ---------------------------------------------------------------------------

  getGraphSummaryStats(): GraphSummaryStats {
    const counts = this.stmt(
      "stats.summary",
      `SELECT
        (SELECT COUNT(*) FROM code_files) AS files_count,
        (SELECT COUNT(*) FROM code_files WHERE generated = 1) AS gen_count,
        (SELECT COUNT(*) FROM code_nodes) AS nodes_count,
        (SELECT COUNT(*) FROM code_edges) AS edges_count,
        (SELECT COUNT(*) FROM unresolved_refs WHERE status = 'pending') AS pending_count,
        (SELECT COUNT(*) FROM unresolved_refs WHERE status = 'failed') AS failed_count`,
    ).get();

    const languages: Record<string, number> = {};
    for (const row of this.stmt(
      "stats.langs",
      "SELECT language, COUNT(*) AS cnt FROM code_files GROUP BY language ORDER BY cnt DESC",
    ).all()) {
      languages[asString(row.language, "unknown")] = asNumber(row.cnt);
    }

    return {
      filesCount: asNumber(counts?.files_count),
      generatedFilesCount: asNumber(counts?.gen_count),
      nodesCount: asNumber(counts?.nodes_count),
      edgesCount: asNumber(counts?.edges_count),
      unresolvedPending: asNumber(counts?.pending_count),
      unresolvedFailed: asNumber(counts?.failed_count),
      languages,
      fingerprint: this.getMetadata("fingerprint"),
    };
  }

  getCrossFileEdgeRecords(
    kinds: readonly CodeEdgeKind[] = ["imports", "calls", "references", "instantiates", "exports"],
    limit = 10000,
  ): Array<{ from: string; to: string; kind: CodeEdgeKind; line: number; symbol: string; caller: string }> {
    const kindSql = kinds.length > 0 ? `AND e.kind IN (${placeholders(kinds.length)})` : "";
    const rows = this.db
      .prepare(
        `SELECT s.file_path AS from_file, t.file_path AS to_file, e.kind AS kind,
                COALESCE(e.line, s.start_line, 1) AS line,
                t.name AS symbol, s.name AS caller
         FROM code_edges e
         JOIN code_nodes s ON s.id = e.source
         JOIN code_nodes t ON t.id = e.target
         WHERE s.file_path != t.file_path ${kindSql}
         LIMIT ?`,
      )
      .all(...kinds, limit);
    return rows.map((r) => ({
      from: asString(r.from_file),
      to: asString(r.to_file),
      kind: asString(r.kind) as CodeEdgeKind,
      line: asNumber(r.line, 1),
      symbol: asString(r.symbol),
      caller: asString(r.caller),
    }));
  }

  getExportedSymbolSummaries(): Array<{ name: string; filePath: string; kind: CodeNodeKind; startLine: number }> {
    const rows = this.stmt(
      "node.exportedSummary",
      `SELECT name, file_path, kind, start_line FROM code_nodes
       WHERE kind != 'file' AND is_exported = 1`,
    ).all();
    return rows.map((r) => ({
      name: asString(r.name),
      filePath: asString(r.file_path),
      kind: asString(r.kind) as CodeNodeKind,
      startLine: asNumber(r.start_line, 1),
    }));
  }

  getAllNonFileSymbolNamesByFile(): Array<{ name: string; filePath: string; startLine: number }> {
    const rows = this.stmt(
      "node.allNamesSummary",
      "SELECT name, file_path, start_line FROM code_nodes WHERE kind != 'file'",
    ).all();
    return rows.map((r) => ({
      name: asString(r.name),
      filePath: asString(r.file_path),
      startLine: asNumber(r.start_line, 1),
    }));
  }

  getReferencedSymbolKeys(): Set<string> {
    const out = new Set<string>();
    const rows = this.stmt(
      "edge.referencedKeys",
      `SELECT DISTINCT t.file_path || char(0) || t.name AS key
       FROM code_edges e
       JOIN code_nodes t ON t.id = e.target
       WHERE e.kind != 'contains' AND t.kind != 'file'`,
    ).all();
    for (const r of rows) out.add(asString(r.key));
    return out;
  }

  getGoTypesAndMethods(): Array<{
    id: string;
    kind: "interface" | "struct" | "method";
    name: string;
    qualifiedName: string;
    filePath: string;
    startLine: number;
  }> {
    const rows = this.stmt(
      "node.goStructImplementsPool",
      `SELECT id, kind, name, qualified_name, file_path, start_line
       FROM code_nodes
       WHERE language = 'go' AND kind IN ('interface', 'struct', 'method')`,
    ).all();
    return rows.map((r) => ({
      id: asString(r.id),
      kind: asString(r.kind) as "interface" | "struct" | "method",
      name: asString(r.name),
      qualifiedName: asString(r.qualified_name),
      filePath: asString(r.file_path),
      startLine: asNumber(r.start_line, 1),
    }));
  }

  getTypeImplementsAndMethods(): {
    pairs: Array<{
      structId: string;
      structName: string;
      structFile: string;
      structLanguage: string;
      ifaceId: string;
      ifaceName: string;
    }>;
    containedMethods: Array<{
      ownerId: string;
      methodId: string;
      methodName: string;
      qualifiedName: string;
      filePath: string;
      language: string;
      startLine: number;
    }>;
    allMethods: Array<{
      methodId: string;
      methodName: string;
      qualifiedName: string;
      filePath: string;
      language: string;
      startLine: number;
    }>;
  } {
    const pairRows = this.stmt(
      "edge.typeImplementsPairs",
      `SELECT s.id AS struct_id, s.name AS struct_name, s.file_path AS struct_file, s.language AS struct_lang,
              t.id AS iface_id, t.name AS iface_name
       FROM code_edges e
       JOIN code_nodes s ON s.id = e.source
       JOIN code_nodes t ON t.id = e.target
       WHERE e.kind = 'implements'
         AND s.kind IN ('struct', 'class', 'enum')
         AND t.kind = 'interface'`,
    ).all();

    if (pairRows.length === 0) {
      return { pairs: [], containedMethods: [], allMethods: [] };
    }

    const containedRows = this.stmt(
      "node.containedMethods",
      `SELECT e.source AS owner_id, m.id AS method_id, m.name AS method_name,
              m.qualified_name, m.file_path, m.language, m.start_line
       FROM code_edges e
       JOIN code_nodes m ON m.id = e.target
       WHERE e.kind = 'contains' AND m.kind = 'method'`,
    ).all();

    const methodRows = this.stmt(
      "node.allMethods",
      `SELECT id AS method_id, name AS method_name, qualified_name, file_path, language, start_line
       FROM code_nodes WHERE kind = 'method'`,
    ).all();

    return {
      pairs: pairRows.map((r) => ({
        structId: asString(r.struct_id),
        structName: asString(r.struct_name),
        structFile: asString(r.struct_file),
        structLanguage: asString(r.struct_lang),
        ifaceId: asString(r.iface_id),
        ifaceName: asString(r.iface_name),
      })),
      containedMethods: containedRows.map((r) => ({
        ownerId: asString(r.owner_id),
        methodId: asString(r.method_id),
        methodName: asString(r.method_name),
        qualifiedName: asString(r.qualified_name),
        filePath: asString(r.file_path),
        language: asString(r.language),
        startLine: asNumber(r.start_line, 1),
      })),
      allMethods: methodRows.map((r) => ({
        methodId: asString(r.method_id),
        methodName: asString(r.method_name),
        qualifiedName: asString(r.qualified_name),
        filePath: asString(r.file_path),
        language: asString(r.language),
        startLine: asNumber(r.start_line, 1),
      })),
    };
  }

  getAuditStorageSnapshot(): {
    integrityOk: boolean;
    integrityDetail: string;
    foreignKeyViolations: number;
    orphanEdges: number;
    codeNodesCount: number;
    ftsNodesCount: number | null;
    edgeKindCounts: Record<string, number>;
    languageSummary: Array<{
      language: string;
      files: number;
      generated: number;
      nodes: number;
      failedRefs: number;
    }>;
    filesWithErrors: Array<{ path: string; language: string; errors: ExtractionError[] }>;
    sampleFailedRefs: Array<{
      referenceName: string;
      referenceKind: CodeEdgeKind;
      filePath: string;
      language: string;
      line: number;
    }>;
  } {
    const integrityRows = this.db.prepare("PRAGMA integrity_check").all();
    const integrityDetail = integrityRows.map((r) => asString(r.integrity_check)).join("; ") || "ok";
    const integrityOk = integrityDetail.toLowerCase() === "ok";
    const fkRows = this.db.prepare("PRAGMA foreign_key_check").all();
    const orphanRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM code_edges e
         WHERE NOT EXISTS (SELECT 1 FROM code_nodes s WHERE s.id = e.source)
            OR NOT EXISTS (SELECT 1 FROM code_nodes t WHERE t.id = e.target)`,
      )
      .get();
    const nodesRow = this.db.prepare("SELECT COUNT(*) AS cnt FROM code_nodes").get();

    let ftsNodesCount: number | null = null;
    if (isFts5Available(this.db)) {
      const ftsRow = this.db.prepare("SELECT COUNT(*) AS cnt FROM code_nodes_fts").get();
      ftsNodesCount = asNumber(ftsRow?.cnt);
    }

    const edgeKindCounts: Record<string, number> = {};
    for (const row of this.db
      .prepare("SELECT kind, COUNT(*) AS cnt FROM code_edges GROUP BY kind ORDER BY cnt DESC")
      .all()) {
      edgeKindCounts[asString(row.kind)] = asNumber(row.cnt);
    }

    const langFiles = new Map<string, { files: number; generated: number; nodes: number; failedRefs: number }>();
    const ensureLang = (lang: string) => {
      let item = langFiles.get(lang);
      if (!item) {
        item = { files: 0, generated: 0, nodes: 0, failedRefs: 0 };
        langFiles.set(lang, item);
      }
      return item;
    };
    for (const r of this.db
      .prepare("SELECT language, COUNT(*) AS cnt, SUM(generated) AS gen FROM code_files GROUP BY language")
      .all()) {
      const entry = ensureLang(asString(r.language, "unknown"));
      entry.files = asNumber(r.cnt);
      entry.generated = asNumber(r.gen);
    }
    for (const r of this.db
      .prepare("SELECT language, COUNT(*) AS cnt FROM code_nodes GROUP BY language")
      .all()) {
      ensureLang(asString(r.language, "unknown")).nodes = asNumber(r.cnt);
    }
    for (const r of this.db
      .prepare("SELECT language, COUNT(*) AS cnt FROM unresolved_refs WHERE status = 'failed' GROUP BY language")
      .all()) {
      ensureLang(asString(r.language, "unknown")).failedRefs = asNumber(r.cnt);
    }
    const languageSummary = [...langFiles.entries()]
      .map(([language, stats]) => ({ language, ...stats }))
      .sort((a, b) => b.files - a.files);

    const errorRows = this.db
      .prepare("SELECT path, language, errors FROM code_files WHERE errors IS NOT NULL AND errors != '[]' LIMIT 50")
      .all();
    const filesWithErrors: Array<{ path: string; language: string; errors: ExtractionError[] }> = [];
    for (const r of errorRows) {
      try {
        const parsed: unknown = JSON.parse(asString(r.errors, "[]"));
        if (Array.isArray(parsed) && parsed.length > 0) {
          filesWithErrors.push({
            path: asString(r.path),
            language: asString(r.language, "unknown"),
            errors: parsed as ExtractionError[],
          });
        }
      } catch {
        // Ignore malformed error JSON in legacy row
      }
    }

    const failedRows = this.db
      .prepare(
        `SELECT reference_name, reference_kind, file_path, language, line
         FROM unresolved_refs WHERE status = 'failed'
         ORDER BY id DESC LIMIT 40`,
      )
      .all();

    return {
      integrityOk,
      integrityDetail,
      foreignKeyViolations: fkRows.length,
      orphanEdges: asNumber(orphanRow?.cnt),
      codeNodesCount: asNumber(nodesRow?.cnt),
      ftsNodesCount,
      edgeKindCounts,
      languageSummary,
      filesWithErrors,
      sampleFailedRefs: failedRows.map((r) => ({
        referenceName: asString(r.reference_name),
        referenceKind: asString(r.reference_kind) as CodeEdgeKind,
        filePath: asString(r.file_path),
        language: asString(r.language, "unknown"),
        line: asNumber(r.line, 1),
      })),
    };
  }
}
