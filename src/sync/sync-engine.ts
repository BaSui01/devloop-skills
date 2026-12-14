import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { extract as extractEvidence } from "../context/evidence.js";
import { detectGeneratedFile } from "../extraction/generated-detection.js";
import { MAX_SOURCE_FILE_SIZE_BYTES, oversizeStamp } from "../extraction/file-limits.js";
import { detectLanguage } from "../extraction/grammars.js";
import { parseFilesBatch, type ParseTask } from "../extraction/parse-pool.js";
import { posix } from "node:path";
import { computeContentFingerprint, isPathIgnored, listWorkspaceFilesWithStats, PRIVATE_FILE_RE } from "../extraction/scanner.js";
import type {
  CodeFileRecord,
  ExtractionResult,
  FileFacts,
  SupportedLanguage,
  SyncResult,
  UnresolvedReference,
} from "../extraction/types.js";
import { resolvePendingReferences } from "../resolution/index.js";
import { splitIdentifierSegments } from "../search/identifier-segments.js";
import { GraphQueries } from "../storage/graph-queries.js";
import { openStorage } from "../storage/store.js";

export interface SyncWorkspaceOptions {
  dbPath?: string;
  paths?: readonly string[];
  force?: boolean;
  useWorkerPool?: boolean;
  includeFacts?: boolean;
}

interface PendingParseFile {
  relPath: string;
  size: number;
  modifiedAt: number;
  contentHash: string;
  language: SupportedLanguage;
  content: string;
  isNew: boolean;
  oversize: boolean;
  facts?: FileFacts;
}

interface StatTouch {
  path: string;
  size: number;
  modifiedAt: number;
}

function sha256Hex(data: Buffer | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function computeWorkspaceFingerprint(queries: GraphQueries): string {
  const stats = queries.getAllFileStatMap();
  return computeContentFingerprint(
    [...stats.entries()].map(([p, s]) => [p, s.contentHash] as const),
  );
}

function readCandidateSource(
  absPath: string,
  size: number,
): { content: string; contentHash: string; oversize: boolean } {
  if (size > MAX_SOURCE_FILE_SIZE_BYTES) {
    return {
      content: "",
      contentHash: sha256Hex(oversizeStamp(size)),
      oversize: true,
    };
  }
  const buf = readFileSync(absPath);
  const contentHash = sha256Hex(buf);
  const isBinary = buf.includes(0);
  return {
    content: isBinary ? "" : buf.toString("utf8"),
    contentHash,
    oversize: false,
  };
}

export async function syncWorkspace(
  projectDir: string,
  options: SyncWorkspaceOptions = {},
): Promise<SyncResult> {
  const startTime = performance.now();
  const root = realpathSync(projectDir);
  const storage = openStorage(root, { dbPath: options.dbPath });
  const queries = new GraphQueries(storage.db);

  try {
    const existingStats = queries.getAllFileStatMap();
    const force = Boolean(options.force);
    const targetedMode = Boolean(options.paths?.length && existingStats.size > 0 && !force);

    const toProcess: PendingParseFile[] = [];
    const removedPaths: string[] = [];
    const touches: StatTouch[] = [];
    const warnings: string[] = [];
    let filesSkipped = 0;
    let filesScanned = 0;

    if (targetedMode) {
      const normalizedTargets = [...new Set(options.paths!.map((p) => p.replaceAll("\\", "/").replace(/^\.\//, "")))];
      filesScanned = normalizedTargets.length;
      for (const relPath of normalizedTargets) {
        const abs = join(root, relPath);
        const prev = existingStats.get(relPath);
        const baseName = posix.basename(relPath);
        if (PRIVATE_FILE_RE.test(baseName) || isPathIgnored(root, relPath, false)) {
          if (prev) removedPaths.push(relPath);
          continue;
        }
        const st = lstatSync(abs, { throwIfNoEntry: false });
        if (!st || !st.isFile() || st.isSymbolicLink()) {
          if (prev) removedPaths.push(relPath);
          continue;
        }
        const size = st.size;
        const modifiedAt = Math.floor(st.mtimeMs);
        if (prev && prev.size === size && prev.modifiedAt === modifiedAt) {
          filesSkipped += 1;
          continue;
        }
        const { content, contentHash, oversize } = readCandidateSource(abs, size);
        if (prev && prev.contentHash === contentHash) {
          touches.push({ path: relPath, size, modifiedAt });
          filesSkipped += 1;
          continue;
        }
        const language = detectLanguage(relPath, content);
        if (oversize) {
          warnings.push(`${relPath}: skipped body parsing (> ${MAX_SOURCE_FILE_SIZE_BYTES} bytes)`);
        }
        toProcess.push({
          relPath,
          size,
          modifiedAt,
          contentHash,
          language,
          content,
          isNew: !prev,
          oversize,
          facts: options.includeFacts === false ? undefined : extractEvidence(relPath, content, oversize),
        });
      }
    } else {
      const diskStats = listWorkspaceFilesWithStats(root);
      const onDiskSet = new Set<string>();
      filesScanned = diskStats.length;

      for (const entry of diskStats) {
        onDiskSet.add(entry.path);
        const prev = existingStats.get(entry.path);
        if (!force && prev && prev.size === entry.size && prev.modifiedAt === entry.modifiedAt) {
          filesSkipped += 1;
          continue;
        }
        const abs = join(root, entry.path);
        const { content, contentHash, oversize } = readCandidateSource(abs, entry.size);
        if (!force && prev && prev.contentHash === contentHash) {
          touches.push({ path: entry.path, size: entry.size, modifiedAt: entry.modifiedAt });
          filesSkipped += 1;
          continue;
        }
        const language = detectLanguage(entry.path, content);
        if (oversize) {
          warnings.push(`${entry.path}: skipped body parsing (> ${MAX_SOURCE_FILE_SIZE_BYTES} bytes)`);
        }
        toProcess.push({
          relPath: entry.path,
          size: entry.size,
          modifiedAt: entry.modifiedAt,
          contentHash,
          language,
          content,
          isNew: !prev,
          oversize,
          facts: options.includeFacts === false ? undefined : extractEvidence(entry.path, content, oversize),
        });
      }

      for (const prevPath of existingStats.keys()) {
        if (!onDiskSet.has(prevPath)) {
          removedPaths.push(prevPath);
        }
      }
    }

    // Stat fast-path early return when nothing changed
    if (toProcess.length === 0 && removedPaths.length === 0) {
      if (touches.length > 0) {
        queries.transaction(() => {
          const stmt = storage.db.prepare(
            "UPDATE code_files SET size = ?, modified_at = ? WHERE path = ?",
          );
          for (const t of touches) stmt.run(t.size, t.modifiedAt, t.path);
        });
      }
      let fingerprint = queries.getMetadata("fingerprint");
      if (!fingerprint) {
        fingerprint = computeWorkspaceFingerprint(queries);
        queries.setMetadata("fingerprint", fingerprint);
      }
      queries.setMetadata("last_sync_at", String(Date.now()));
      return {
        success: true,
        filesScanned,
        filesAdded: 0,
        filesModified: 0,
        filesRemoved: 0,
        filesSkipped,
        filesErrored: 0,
        nodesCreated: 0,
        edgesCreated: 0,
        refsResolved: 0,
        refsRetried: 0,
        refsFailed: 0,
        changedFilePaths: [],
        removedFilePaths: [],
        warnings,
        fingerprint,
        durationMs: Math.round(performance.now() - startTime),
      };
    }

    // Parse modified/added source files via tree-sitter WASM (parallel worker pool when large)
    const parseTasks: ParseTask[] = toProcess.map((f) => ({
      filePath: f.relPath,
      content: f.oversize ? "" : f.content,
      language: f.language,
    }));
    const extractions: Map<string, ExtractionResult> =
      options.useWorkerPool === false && parseTasks.length > 24
        ? await parseSequentialBatch(parseTasks)
        : await parseFilesBatch(parseTasks);

    const addedPaths: string[] = [];
    const modifiedPaths: string[] = [];
    for (const f of toProcess) {
      if (f.isNew) addedPaths.push(f.relPath);
      else modifiedPaths.push(f.relPath);
    }

    const isBulkColdLoad =
      existingStats.size === 0 && toProcess.length >= 100 && removedPaths.length === 0;

    // Resurrect incoming cross-file edges pointing into modified/removed files before cascade delete
    const replacedSet = new Set<string>([...modifiedPaths, ...removedPaths]);
    const resurrectedRefs: UnresolvedReference[] = [];
    if (!isBulkColdLoad && replacedSet.size > 0) {
      const dropped = queries.getIncomingCrossFileEdgesIntoFiles([...replacedSet], replacedSet);
      for (const item of dropped) {
        const refKind = item.edge.metadata?.refKind ?? item.edge.kind;
        const refName =
          item.edge.metadata?.refName ??
          (refKind === "imports" ? item.targetNode.filePath : item.targetNode.name);
        const importedVia = item.edge.metadata?.importedVia;
        const candidates = importedVia
          ? [
              JSON.stringify({
                importBinding: {
                  localName: item.targetNode.name,
                  importedName: item.targetNode.name,
                  moduleSpecifier: importedVia,
                  isDefault: false,
                  isNamespace: false,
                  isTypeOnly: false,
                  line: item.edge.line ?? item.sourceNode.startLine,
                },
              }),
            ]
          : undefined;
        resurrectedRefs.push({
          fromNodeId: item.sourceNode.id,
          referenceName: refName,
          referenceKind: refKind,
          line: item.edge.line ?? item.sourceNode.startLine,
          column: item.edge.column ?? 0,
          candidates,
          filePath: item.sourceNode.filePath,
          language: item.sourceNode.language,
          status: "pending",
        });
      }
    }

    let nodesCreated = 0;
    let edgesCreated = 0;
    let filesErrored = 0;
    const now = Date.now();

    if (isBulkColdLoad) {
      queries.beginBulkCodeLoad();
    }

    const CHUNK = 500;
    if (!isBulkColdLoad) {
      queries.transaction(() => {
        if (removedPaths.length > 0) queries.deleteFiles(removedPaths);

        for (const f of toProcess) {
          const extRes = extractions.get(f.relPath);
          if (!extRes) continue;
          if (extRes.errors.some((e) => e.severity === "error")) filesErrored += 1;
          const fileRec: CodeFileRecord = {
            path: f.relPath,
            contentHash: f.contentHash,
            language: f.language,
            size: f.size,
            modifiedAt: f.modifiedAt,
            indexedAt: now,
            nodeCount: extRes.nodes.length,
            errors: extRes.errors,
            generated: extRes.generated || detectGeneratedFile(f.relPath, f.content),
            facts: f.facts,
          };
          const counts = queries.replaceFileBundle(fileRec, extRes, {
            knownNew: f.isNew,
            skipSegments: false,
          });
          nodesCreated += counts.nodesCreated;
          edgesCreated += counts.edgesCreated;
        }

        for (const ref of resurrectedRefs) {
          queries.insertUnresolvedRef(ref);
        }

        if (touches.length > 0) {
          const touchStmt = storage.db.prepare(
            "UPDATE code_files SET size = ?, modified_at = ? WHERE path = ?",
          );
          for (const t of touches) touchStmt.run(t.size, t.modifiedAt, t.path);
        }
      });
    } else {
      const seenSymbolNames = new Set<string>();
      for (let i = 0; i < toProcess.length; i += CHUNK) {
        const slice = toProcess.slice(i, i + CHUNK);
        queries.transaction(() => {
          for (const f of slice) {
            const extRes = extractions.get(f.relPath);
            if (!extRes) continue;
            if (extRes.errors.some((e) => e.severity === "error")) filesErrored += 1;
            const fileRec: CodeFileRecord = {
              path: f.relPath,
              contentHash: f.contentHash,
              language: f.language,
              size: f.size,
              modifiedAt: f.modifiedAt,
              indexedAt: now,
              nodeCount: extRes.nodes.length,
              errors: extRes.errors,
              generated: extRes.generated || detectGeneratedFile(f.relPath, f.content),
              facts: f.facts,
            };
            const counts = queries.replaceFileBundle(fileRec, extRes, {
              knownNew: true,
              skipSegments: true,
            });
            nodesCreated += counts.nodesCreated;
            edgesCreated += counts.edgesCreated;
            for (const n of extRes.nodes) {
              if (n.kind !== "file") seenSymbolNames.add(n.name);
            }
          }
        });
      }

      // Deduplicated camelCase/PascalCase segment population
      queries.transaction(() => {
        const segStmt = storage.db.prepare(
          "INSERT OR IGNORE INTO name_segment_vocab (segment, name) VALUES (?, ?)",
        );
        for (const symName of seenSymbolNames) {
          for (const seg of splitIdentifierSegments(symName)) {
            segStmt.run(seg, symName);
          }
        }
      });

      queries.endBulkCodeLoad();
    }

    const resStats = resolvePendingReferences(queries, root, {
      incrementalAddedOrModified: isBulkColdLoad ? undefined : [...addedPaths, ...modifiedPaths],
    });
    edgesCreated += resStats.edgesCreated;

    const fingerprint = computeWorkspaceFingerprint(queries);
    queries.setMetadata("fingerprint", fingerprint);
    queries.setMetadata("last_sync_at", String(Date.now()));
    if (resStats.pendingProcessed > 0) {
      queries.setMetadata("resolution_diagnostics", JSON.stringify(resStats.diagnostics));
    }

    return {
      success: true,
      filesScanned,
      filesAdded: addedPaths.length,
      filesModified: modifiedPaths.length,
      filesRemoved: removedPaths.length,
      filesSkipped,
      filesErrored,
      nodesCreated,
      edgesCreated,
      refsResolved: resStats.edgesCreated,
      refsRetried: resStats.retriedFromFailed,
      refsFailed: resStats.refsFailed,
      resolutionDiagnostics: resStats.diagnostics,
      changedFilePaths: [...addedPaths, ...modifiedPaths],
      removedFilePaths: removedPaths,
      warnings,
      fingerprint,
      durationMs: Math.round(performance.now() - startTime),
    };
  } finally {
    storage.close();
  }
}

async function parseSequentialBatch(tasks: readonly ParseTask[]): Promise<Map<string, ExtractionResult>> {
  const { loadGrammarsForLanguages } = await import("../extraction/grammars.js");
  const { extractFromSource } = await import("../extraction/tree-sitter.js");
  await loadGrammarsForLanguages([...new Set(tasks.map((t) => t.language))]);
  const out = new Map<string, ExtractionResult>();
  for (const t of tasks) {
    out.set(t.filePath, extractFromSource(t.filePath, t.content, t.language));
  }
  return out;
}
