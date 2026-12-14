import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { loadGrammarsForLanguages, getParser } from "../extraction/grammars.js";
import { extractFromSource } from "../extraction/tree-sitter.js";
import { generateNodeId } from "../extraction/tree-sitter-helpers.js";
import type { CodeEdge, CodeNode } from "../extraction/types.js";
import { GraphQueries } from "../storage/graph-queries.js";
import { openStorage } from "../storage/store.js";
import { syncWorkspace } from "../sync/sync-engine.js";
import { collectMethodImplementsEdges, resolvePendingReferences } from "./index.js";

export interface EnrichWorkspaceOptions {
  dbPath?: string;
  mode?: "auto" | "lsp" | "expand";
  rustAnalyzerBin?: string;
  cargoBin?: string;
  cargoTargetDir?: string;
  maxMacroQueries?: number;
  maxTraitQueries?: number;
  maxRefQueries?: number;
  readyTimeoutMs?: number;
}

export interface EnrichWorkspaceResult {
  available: boolean;
  usedTools: Array<"rust-analyzer" | "cargo-expand">;
  cargoRoots: string[];
  macrosScanned: number;
  macrosExpanded: number;
  traitsQueried: number;
  refsQueried: number;
  nodesAdded: number;
  edgesAdded: number;
  durationMs: number;
  warnings: string[];
  markdown: string;
}

const STD_SKIP_MACROS = new Set([
  "println", "print", "eprintln", "eprint", "format", "format_args",
  "vec", "panic", "assert", "assert_eq", "assert_ne", "debug_assert",
  "debug_assert_eq", "debug_assert_ne", "dbg", "matches", "todo",
  "unimplemented", "unreachable", "write", "writeln", "cfg",
  "include_str", "include_bytes", "env", "option_env", "stringify",
  "concat", "line", "column", "file", "module_path",
]);

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string };
}

class StdioLspClient {
  private nextId = 1;
  private buffer = Buffer.alloc(0);
  private readonly pending = new Map<
    number | string,
    { resolve: (val: unknown) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  private readonly notificationListeners: Array<(method: string, params: unknown) => void> = [];
  private closed = false;

  constructor(private readonly proc: ReturnType<typeof spawn>) {
    proc.stdout?.on("data", (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.drainMessages();
    });
    proc.on("exit", () => {
      this.closed = true;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error("LSP process exited"));
      }
      this.pending.clear();
    });
  }

  onNotification(cb: (method: string, params: unknown) => void): void {
    this.notificationListeners.push(cb);
  }

  private drainMessages(): void {
    while (true) {
      let headerEnd = this.buffer.indexOf("\r\n\r\n");
      let sepLen = 4;
      if (headerEnd === -1) {
        headerEnd = this.buffer.indexOf("\n\n");
        sepLen = 2;
      }
      if (headerEnd === -1) return;

      const headerStr = this.buffer.slice(0, headerEnd).toString("utf8");
      const lenMatch = /Content-Length:\s*(\d+)/i.exec(headerStr);
      if (!lenMatch?.[1]) {
        this.buffer = this.buffer.slice(headerEnd + sepLen);
        continue;
      }
      const byteLen = Number(lenMatch[1]);
      const msgStart = headerEnd + sepLen;
      if (this.buffer.length < msgStart + byteLen) return;

      const body = this.buffer.slice(msgStart, msgStart + byteLen).toString("utf8");
      this.buffer = this.buffer.slice(msgStart + byteLen);

      let parsed: JsonRpcMessage;
      try {
        parsed = JSON.parse(body) as JsonRpcMessage;
      } catch {
        continue;
      }

      if (parsed.id !== undefined && parsed.method === undefined) {
        const entry = this.pending.get(parsed.id);
        if (entry) {
          this.pending.delete(parsed.id);
          clearTimeout(entry.timer);
          if (parsed.error) {
            entry.reject(new Error(parsed.error.message ?? `LSP error ${parsed.error.code ?? -1}`));
          } else {
            entry.resolve(parsed.result);
          }
        }
      } else if (parsed.id !== undefined && parsed.method !== undefined) {
        // Server-initiated request (workDoneProgress/create, workspace/configuration, etc.)
        const reply =
          parsed.method === "workspace/configuration"
            ? [null]
            : null;
        this.sendRaw({ jsonrpc: "2.0", id: parsed.id, result: reply });
      } else if (parsed.method) {
        for (const listener of this.notificationListeners) {
          listener(parsed.method, parsed.params);
        }
      }
    }
  }

  private sendRaw(payload: unknown): void {
    if (this.closed || !this.proc.stdin?.writable) return;
    const json = JSON.stringify(payload);
    const byteLen = Buffer.byteLength(json, "utf8");
    this.proc.stdin.write(`Content-Length: ${byteLen}\r\n\r\n${json}`, "utf8");
  }

  notify(method: string, params?: unknown): void {
    this.sendRaw({ jsonrpc: "2.0", method, params });
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs = 8000): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error("LSP client already closed"));
    }
    const id = this.nextId++;
    return new Promise<T>((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectReq(new Error(`LSP request timeout (${method})`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (val) => resolveReq(val as T),
        reject: rejectReq,
        timer,
      });
      this.sendRaw({ jsonrpc: "2.0", id, method, params });
    });
  }

  async shutdown(): Promise<void> {
    if (this.closed) return;
    try {
      await this.request("shutdown", undefined, 1500);
    } catch {
      // Ignore shutdown error during teardown
    }
    this.notify("exit");
    await new Promise<void>((done) => {
      if (this.closed) {
        done();
        return;
      }
      const killTimer = setTimeout(() => {
        try {
          this.proc.kill();
        } catch {
          // Process already exited
        }
        done();
      }, 600);
      this.proc.once("exit", () => {
        clearTimeout(killTimer);
        done();
      });
    });
  }
}

interface LspPosition {
  line: number;
  character: number;
}

interface LspRange {
  start: LspPosition;
  end: LspPosition;
}

interface LspLocationLike {
  uri?: string;
  range?: LspRange;
  targetUri?: string;
  targetRange?: LspRange;
  targetSelectionRange?: LspRange;
}

interface MacroInvocationSite {
  filePath: string;
  line: number; // 0-based
  character: number; // 0-based
  name: string;
}

function collectMacroSitesFromAst(
  relPath: string,
  source: string,
  parser: NonNullable<ReturnType<typeof getParser>>,
): MacroInvocationSite[] {
  const sites: MacroInvocationSite[] = [];
  const tree = parser.parse(source);
  if (!tree) return sites;
  try {
    const walk = (n: ReturnType<typeof tree.rootNode.namedChild>) => {
      if (!n) return;
      if (n.type === "macro_invocation") {
        const macNode = n.childForFieldName("macro");
        if (macNode) {
          const full = source.slice(macNode.startIndex, macNode.endIndex);
          const shortName = full.split("::").pop()?.trim() ?? full;
          if (shortName && !STD_SKIP_MACROS.has(shortName)) {
            sites.push({
              filePath: relPath,
              line: macNode.startPosition.row,
              character: macNode.endPosition.column > 0 ? macNode.endPosition.column - 1 : macNode.startPosition.column,
              name: shortName,
            });
          }
        }
      }
      for (const c of n.namedChildren) walk(c);
    };
    walk(tree.rootNode);
  } finally {
    tree.delete();
  }
  return sites;
}

function findEnclosingCallableNode(
  nodes: readonly CodeNode[],
  oneBasedLine: number,
  allowedKinds: ReadonlySet<CodeNode["kind"]>,
): CodeNode | null {
  let best: CodeNode | null = null;
  let bestSpan = Number.POSITIVE_INFINITY;
  for (const n of nodes) {
    if (!allowedKinds.has(n.kind)) continue;
    if (n.startLine <= oneBasedLine && n.endLine >= oneBasedLine) {
      const span = n.endLine - n.startLine;
      if (span < bestSpan) {
        bestSpan = span;
        best = n;
      }
    }
  }
  return best;
}

function findNodeSymbolPosition(source: string, node: CodeNode): LspPosition {
  const lines = source.split(/\r?\n/);
  const row = Math.max(0, node.startLine - 1);
  const lineText = lines[row] ?? "";
  const idx = lineText.indexOf(node.name, Math.max(0, node.startColumn));
  const charPos = idx >= 0 ? idx : Math.max(0, lineText.indexOf(node.name));
  return { line: row, character: Math.max(0, charPos) };
}

function findCargoRoots(projectRoot: string, queries: GraphQueries): string[] {
  const cargoTomls = queries
    .getAllFiles()
    .map((f) => f.path)
    .filter((p) => p === "Cargo.toml" || p.endsWith("/Cargo.toml"))
    .sort((a, b) => a.length - b.length);
  const roots: string[] = [];
  for (const ct of cargoTomls) {
    const dir = ct === "Cargo.toml" ? "." : dirname(ct).replaceAll("\\", "/");
    // Skip workspace sub-crates when a parent Cargo.toml exists above them
    if (roots.some((parent) => parent === "." || dir.startsWith(`${parent}/`))) continue;
    roots.push(dir);
  }
  if (roots.length === 0 && existsSync(join(projectRoot, "Cargo.toml"))) {
    roots.push(".");
  }
  return roots;
}

function normalizeLocationResult(raw: unknown): Array<{ fileUri: string; oneBasedLine: number }> {
  const items = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out: Array<{ fileUri: string; oneBasedLine: number }> = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const loc = item as LspLocationLike;
    const uri = loc.targetUri ?? loc.uri;
    const range = loc.targetSelectionRange ?? loc.targetRange ?? loc.range;
    if (uri && range) {
      out.push({ fileUri: uri, oneBasedLine: range.start.line + 1 });
    }
  }
  return out;
}

function uriToRepoRelative(projectRoot: string, uri: string): string | null {
  try {
    const abs = realpathSync(fileURLToPath(uri));
    const normRoot = realpathSync(projectRoot);
    const rel = relative(normRoot, abs).replaceAll("\\", "/");
    if (!rel || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) return null;
    return rel;
  } catch {
    return null;
  }
}

function formatEnrichMarkdown(res: Omit<EnrichWorkspaceResult, "markdown">): string {
  if (!res.available) {
    return [
      "## Rust Compiler Enrichment (Unavailable)",
      `- Cargo roots checked: ${res.cargoRoots.join(", ") || "none"}`,
      ...res.warnings.map((w) => `- ${w}`),
    ].join("\n");
  }
  return [
    `## Rust Compiler Enrichment (${res.usedTools.join(", ")})`,
    `- Cargo roots: ${res.cargoRoots.join(", ")}`,
    `- Macros scanned/expanded: ${res.macrosScanned}/${res.macrosExpanded}`,
    `- Traits queried: ${res.traitsQueried} | References queried: ${res.refsQueried}`,
    `- Added: +${res.nodesAdded} node(s), +${res.edgesAdded} edge(s) (${res.durationMs}ms)`,
    ...(res.warnings.length > 0 ? ["", "### Notes", ...res.warnings.map((w) => `- ${w}`)] : []),
  ].join("\n");
}

function ingestGeneratedRustSnippet(
  queries: GraphQueries,
  filePath: string,
  anchorLine: number,
  expansionCode: string,
  provenance: string,
  existingNodes: Map<string, CodeNode>,
): { nodesAdded: number; edgesAdded: number; generatedNodes: CodeNode[] } {
  const ext = extractFromSource(filePath, expansionCode, "rust");
  const fileNode = queries.getFileNode(filePath);
  if (!fileNode) return { nodesAdded: 0, edgesAdded: 0, generatedNodes: [] };

  let nodesAdded = 0;
  let edgesAdded = 0;
  const generatedNodes: CodeNode[] = [];
  const generatedIdMap = new Map<string, string>();
  const existingKeys = new Set<string>();
  for (const n of existingNodes.values()) {
    existingKeys.add(`${n.kind}\0${n.qualifiedName}`);
  }

  for (const node of ext.nodes) {
    if (node.kind === "file") {
      generatedIdMap.set(node.id, fileNode.id);
      continue;
    }
    const key = `${node.kind}\0${node.qualifiedName}`;
    if (existingKeys.has(key)) {
      const existing = [...existingNodes.values()].find(
        (n) => n.kind === node.kind && n.qualifiedName === node.qualifiedName,
      );
      if (existing) generatedIdMap.set(node.id, existing.id);
      continue;
    }
    const remappedId = generateNodeId(filePath, node.kind, `macro:${node.qualifiedName}`, anchorLine);
    const enrichedNode: CodeNode = {
      ...node,
      id: remappedId,
      startLine: anchorLine,
      endLine: anchorLine,
      signature: `[${provenance}] ${node.signature ?? node.name}`,
    };
    generatedIdMap.set(node.id, remappedId);
    queries.insertNode(enrichedNode);
    existingNodes.set(remappedId, enrichedNode);
    existingKeys.add(key);
    generatedNodes.push(enrichedNode);
    nodesAdded += 1;

    if (queries.insertEdge({ source: fileNode.id, target: remappedId, kind: "contains", provenance })) {
      edgesAdded += 1;
    }
  }

  for (const uref of ext.unresolvedReferences) {
    if (uref.referenceKind === "imports") continue;
    const mappedSource = generatedIdMap.get(uref.fromNodeId) ?? fileNode.id;
    queries.insertUnresolvedRef({
      ...uref,
      fromNodeId: mappedSource,
      line: anchorLine,
      status: "pending",
    });
  }

  return { nodesAdded, edgesAdded, generatedNodes };
}

export async function enrichWorkspace(
  projectDir: string,
  options: EnrichWorkspaceOptions = {},
): Promise<EnrichWorkspaceResult> {
  const start = performance.now();
  const root = realpathSync(projectDir);
  let storage = openStorage(root, { dbPath: options.dbPath });
  if (new GraphQueries(storage.db).getGraphSummaryStats().filesCount === 0) {
    storage.close();
    await syncWorkspace(root, { dbPath: options.dbPath });
    storage = openStorage(root, { dbPath: options.dbPath });
  }
  const queries = new GraphQueries(storage.db);

  const warnings: string[] = [];
  const usedTools: Array<"rust-analyzer" | "cargo-expand"> = [];
  let macrosScanned = 0;
  let macrosExpanded = 0;
  let traitsQueried = 0;
  let refsQueried = 0;
  let nodesAdded = 0;
  let edgesAdded = 0;
  let cargoRoots: string[] = [];

  try {
    cargoRoots = findCargoRoots(root, queries);
    if (cargoRoots.length === 0) {
      warnings.push("No Cargo.toml workspace found in indexed files.");
      const base = {
        available: false,
        usedTools,
        cargoRoots,
        macrosScanned,
        macrosExpanded,
        traitsQueried,
        refsQueried,
        nodesAdded,
        edgesAdded,
        durationMs: Math.round(performance.now() - start),
        warnings,
      };
      return { ...base, markdown: formatEnrichMarkdown(base) };
    }

    const mode = options.mode ?? "auto";
    const raBin = options.rustAnalyzerBin ?? "rust-analyzer";
    const cargoBin = options.cargoBin ?? "cargo";

    const spawnSpec = (bin: string, extraArgs: string[] = []): { cmd: string; args: string[] } =>
      bin.endsWith(".mjs") || bin.endsWith(".js")
        ? { cmd: process.execPath, args: [bin, ...extraArgs] }
        : { cmd: bin, args: extraArgs };

    const probeTool = (cmd: string, args: string[]): boolean => {
      try {
        const sp = spawnSpec(cmd, args);
        const res = spawnSync(sp.cmd, sp.args, { stdio: "pipe", timeout: 4000 });
        return res.status === 0;
      } catch {
        return false;
      }
    };

    const hasRa = (mode === "auto" || mode === "lsp") && probeTool(raBin, ["--version"]);
    const hasCargoExpand =
      (mode === "expand" || (mode === "auto" && !hasRa)) && probeTool(cargoBin, ["expand", "--version"]);

    if (!hasRa && !hasCargoExpand) {
      warnings.push(
        `Neither \`${raBin}\` LSP nor \`cargo expand\` was detected; install rust-analyzer or cargo-expand for offline compiler enrichment.`,
      );
      const base = {
        available: false,
        usedTools,
        cargoRoots,
        macrosScanned,
        macrosExpanded,
        traitsQueried,
        refsQueried,
        nodesAdded,
        edgesAdded,
        durationMs: Math.round(performance.now() - start),
        warnings,
      };
      return { ...base, markdown: formatEnrichMarkdown(base) };
    }

    await loadGrammarsForLanguages(["rust"]);
    const rustParser = getParser("rust");
    const allRsFiles = queries
      .getAllFiles()
      .filter((f) => f.language === "rust" && !f.generated)
      .map((f) => f.path);

    const fileCache = new Map<string, string>();
    const readCachedFile = (rel: string): string | null => {
      if (fileCache.has(rel)) return fileCache.get(rel)!;
      const abs = join(root, rel);
      if (!existsSync(abs)) return null;
      const txt = readFileSync(abs, "utf8");
      fileCache.set(rel, txt);
      return txt;
    };

    const nodesByFile = new Map<string, Map<string, CodeNode>>();
    const loadFileNodeMap = (rel: string): Map<string, CodeNode> => {
      let m = nodesByFile.get(rel);
      if (!m) {
        m = new Map<string, CodeNode>();
        for (const n of queries.getNodesByFile(rel)) m.set(n.id, n);
        nodesByFile.set(rel, m);
      }
      return m;
    };

    const CALLABLE_KINDS = new Set<CodeNode["kind"]>(["function", "method", "module", "file"]);
    const IMPL_TYPE_KINDS = new Set<CodeNode["kind"]>(["struct", "enum", "class"]);
    const IMPL_METHOD_KINDS = new Set<CodeNode["kind"]>(["method"]);

    const isolatedTargetDir = options.cargoTargetDir ? resolve(root, options.cargoTargetDir) : undefined;
    const childEnv = isolatedTargetDir
      ? { ...process.env, CARGO_TARGET_DIR: isolatedTargetDir }
      : process.env;

    if (hasRa) {
      usedTools.push("rust-analyzer");
      for (const relRoot of cargoRoots) {
        const cargoAbs = resolve(root, relRoot);
        const raSpawn = spawnSpec(raBin);
        const proc = spawn(raSpawn.cmd, raSpawn.args, {
          cwd: cargoAbs,
          env: childEnv,
          stdio: ["pipe", "pipe", "pipe"],
        });
        const client = new StdioLspClient(proc);
        const openedUris = new Set<string>();
        const openDoc = (relFile: string): string | null => {
          const text = readCachedFile(relFile);
          if (text === null) return null;
          const abs = join(root, relFile);
          const uri = pathToFileURL(abs).href;
          if (!openedUris.has(uri)) {
            openedUris.add(uri);
            client.notify("textDocument/didOpen", {
              textDocument: { uri, languageId: "rust", version: 1, text },
            });
          }
          return uri;
        };

        let resolveReady!: () => void;
        let isQuiescent = false;
        const readyPromise = new Promise<void>((r) => {
          resolveReady = r;
        });
        const readyTimeout = setTimeout(() => resolveReady(), options.readyTimeoutMs ?? 12_000);
        const activeProgress = new Set<string>();
        let idleTimer: NodeJS.Timeout | null = null;

        client.onNotification((method, params) => {
          if (method === "experimental/serverStatus" && params && typeof params === "object") {
            const p = params as { quiescent?: boolean };
            if (p.quiescent) {
              isQuiescent = true;
              clearTimeout(readyTimeout);
              if (idleTimer) clearTimeout(idleTimer);
              resolveReady();
            }
          } else if (method === "$/progress" && params && typeof params === "object") {
            const p = params as { token?: string | number; value?: { kind?: string } };
            const tok = String(p.token ?? "");
            if (p.value?.kind === "begin") {
              activeProgress.add(tok);
              if (idleTimer) clearTimeout(idleTimer);
            } else if (p.value?.kind === "end") {
              activeProgress.delete(tok);
              if (activeProgress.size === 0 && !isQuiescent) {
                if (idleTimer) clearTimeout(idleTimer);
                idleTimer = setTimeout(() => {
                  clearTimeout(readyTimeout);
                  resolveReady();
                }, 400);
              }
            }
          }
        });

        try {
          const rootUri = pathToFileURL(cargoAbs).href;
          await client.request(
            "initialize",
            {
              processId: process.pid,
              rootUri,
              workspaceFolders: [{ uri: rootUri, name: relRoot }],
              ...(isolatedTargetDir
                ? { initializationOptions: { cargo: { targetDir: isolatedTargetDir } } }
                : {}),
              capabilities: {
                experimental: { serverStatusNotification: true },
                window: { workDoneProgress: true },
                textDocument: {
                  implementation: { linkSupport: true },
                  references: {},
                  documentSymbol: { hierarchicalDocumentSymbolSupport: true },
                },
              },
            },
            10_000,
          );
          client.notify("initialized", {});

          // Open crate root files early to trigger workspace loading immediately
          const cratePrefix = relRoot === "." ? "" : `${relRoot}/`;
          const crateFiles = allRsFiles.filter((f) => !cratePrefix || f.startsWith(cratePrefix));
          for (const rf of crateFiles.slice(0, 10)) openDoc(rf);

          await readyPromise;

          const touchedFiles = new Set<string>();

          // 1. Expand non-std macro invocations via `rust-analyzer/expandMacro`
          const maxMacros = options.maxMacroQueries ?? 60;
          if (rustParser) {
            for (const rf of crateFiles) {
              if (macrosScanned >= maxMacros) break;
              const src = readCachedFile(rf);
              if (!src) continue;
              const sites = collectMacroSitesFromAst(rf, src, rustParser);
              if (sites.length === 0) continue;
              const uri = openDoc(rf);
              if (!uri) continue;
              const fileNodes = loadFileNodeMap(rf);
              for (const site of sites) {
                if (macrosScanned >= maxMacros) break;
                macrosScanned += 1;
                try {
                  const res = await client.request<{ name?: string; expansion?: string } | null>(
                    "rust-analyzer/expandMacro",
                    {
                      textDocument: { uri },
                      position: { line: site.line, character: site.character },
                    },
                    4000,
                  );
                  if (res?.expansion && res.expansion.trim()) {
                    macrosExpanded += 1;
                    const ing = ingestGeneratedRustSnippet(
                      queries,
                      rf,
                      site.line + 1,
                      res.expansion,
                      "rust-analyzer",
                      fileNodes,
                    );
                    nodesAdded += ing.nodesAdded;
                    edgesAdded += ing.edgesAdded;
                    if (ing.nodesAdded > 0) touchedFiles.add(rf);
                  }
                } catch {
                  // Single macro failure should not abort workspace enrichment
                }
              }
            }
          }

          // Reconnect unresolved references created by expanded macro nodes
          if (touchedFiles.size > 0) {
            const res = resolvePendingReferences(queries, root, { onlyFiles: [...touchedFiles] });
            edgesAdded += res.edgesCreated;
          }

          // 2. Query compiler-verified trait implementations (`textDocument/implementation`)
          const maxTraits = options.maxTraitQueries ?? 60;
          const traitTargets: CodeNode[] = [];
          for (const rf of crateFiles) {
            for (const n of loadFileNodeMap(rf).values()) {
              if (n.kind === "interface" || (n.kind === "method" && traitTargets.some((t) => t.filePath === rf && n.qualifiedName.startsWith(`${t.name}.`)))) {
                traitTargets.push(n);
              }
            }
          }

          const newEdges: CodeEdge[] = [];
          const existingLineKeys = new Set<string>(
            storage.db
              .prepare(
                "SELECT source || char(0) || target || char(0) || kind || char(0) || COALESCE(line, -1) AS k FROM code_edges",
              )
              .all()
              .map((r) => String(r.k)),
          );
          const pushDedupEdge = (edge: CodeEdge) => {
            const key = `${edge.source}\0${edge.target}\0${edge.kind}\0${edge.line ?? -1}`;
            if (existingLineKeys.has(key)) return;
            existingLineKeys.add(key);
            newEdges.push(edge);
          };

          for (const traitNode of traitTargets.slice(0, maxTraits)) {
            const src = readCachedFile(traitNode.filePath);
            if (!src) continue;
            const uri = openDoc(traitNode.filePath);
            if (!uri) continue;
            traitsQueried += 1;
            const allowedImplKinds = traitNode.kind === "method" ? IMPL_METHOD_KINDS : IMPL_TYPE_KINDS;
            try {
              const raw = await client.request<unknown>(
                "textDocument/implementation",
                {
                  textDocument: { uri },
                  position: findNodeSymbolPosition(src, traitNode),
                },
                5000,
              );
              for (const loc of normalizeLocationResult(raw)) {
                const targetRel = uriToRepoRelative(root, loc.fileUri);
                if (!targetRel) continue;
                const owner = findEnclosingCallableNode(
                  [...loadFileNodeMap(targetRel).values()],
                  loc.oneBasedLine,
                  allowedImplKinds,
                );
                if (owner && owner.id !== traitNode.id) {
                  pushDedupEdge({
                    source: owner.id,
                    target: traitNode.id,
                    kind: "implements",
                    line: loc.oneBasedLine,
                    column: 0,
                    provenance: "rust-analyzer",
                    metadata: { refName: traitNode.qualifiedName, refKind: "implements" },
                  });
                }
              }
            } catch {
              // Ignore per-symbol implementation request error
            }
          }

          // 3. Query compiler references (`textDocument/references`) for traits & macro-generated functions
          const maxRefs = options.maxRefQueries ?? 60;
          const refTargets = [
            ...traitTargets.slice(0, Math.ceil(maxRefs / 2)),
            ...crateFiles
              .flatMap((rf) => [...loadFileNodeMap(rf).values()])
              .filter((n) => n.kind === "function" && n.signature?.startsWith("[rust-analyzer]")),
          ].slice(0, maxRefs);

          for (const targetNode of refTargets) {
            const src = readCachedFile(targetNode.filePath);
            if (!src) continue;
            const uri = openDoc(targetNode.filePath);
            if (!uri) continue;
            refsQueried += 1;
            try {
              const raw = await client.request<unknown>(
                "textDocument/references",
                {
                  textDocument: { uri },
                  position: findNodeSymbolPosition(src, targetNode),
                  context: { includeDeclaration: false },
                },
                5000,
              );
              for (const loc of normalizeLocationResult(raw)) {
                const refRel = uriToRepoRelative(root, loc.fileUri);
                if (!refRel) continue;
                const fileNodeVals = [...loadFileNodeMap(refRel).values()];
                const caller = findEnclosingCallableNode(fileNodeVals, loc.oneBasedLine, CALLABLE_KINDS);
                if (!caller || caller.id === targetNode.id) continue;
                // Skip trait-implementation header/signature locations mistaken for calls
                if (
                  queries
                    .getOutgoingEdges(caller.id, ["implements"])
                    .some((e) => e.target === targetNode.id)
                ) {
                  continue;
                }
                const enclosingType = findEnclosingCallableNode(fileNodeVals, loc.oneBasedLine, IMPL_TYPE_KINDS);
                if (
                  enclosingType &&
                  queries
                    .getOutgoingEdges(enclosingType.id, ["implements"])
                    .some((e) => e.target === targetNode.id)
                ) {
                  continue;
                }
                pushDedupEdge({
                  source: caller.id,
                  target: targetNode.id,
                  kind: targetNode.kind === "function" || targetNode.kind === "method" ? "calls" : "references",
                  line: loc.oneBasedLine,
                  column: 0,
                  provenance: "rust-analyzer",
                  metadata: { refName: targetNode.qualifiedName },
                });
              }
            } catch {
              // Ignore per-symbol references error
            }
          }

          if (newEdges.length > 0) {
            edgesAdded += queries.transaction(() => queries.insertEdges(newEdges));
          }
        } finally {
          clearTimeout(readyTimeout);
          if (idleTimer) clearTimeout(idleTimer);
          await client.shutdown();
        }
      }
    } else if (hasCargoExpand) {
      usedTools.push("cargo-expand");
      for (const relRoot of cargoRoots) {
        const cargoAbs = resolve(root, relRoot);
        const expandRes = spawnSync(cargoBin, ["expand", "--color", "never"], {
          cwd: cargoAbs,
          env: childEnv,
          encoding: "utf8",
          maxBuffer: 32 * 1024 * 1024,
          timeout: 30_000,
        });
        if (expandRes.status === 0 && expandRes.stdout) {
          macrosExpanded += 1;
          const entryCandidate = allRsFiles.find(
            (f) => f === (relRoot === "." ? "src/lib.rs" : `${relRoot}/src/lib.rs`) ||
                   f === (relRoot === "." ? "src/main.rs" : `${relRoot}/src/main.rs`),
          );
          if (entryCandidate) {
            const ing = ingestGeneratedRustSnippet(
              queries,
              entryCandidate,
              1,
              expandRes.stdout,
              "cargo-expand",
              loadFileNodeMap(entryCandidate),
            );
            nodesAdded += ing.nodesAdded;
            edgesAdded += ing.edgesAdded;
          }
        } else if (expandRes.stderr) {
          warnings.push(`cargo expand in ${relRoot}: ${expandRes.stderr.trim().slice(0, 200)}`);
        }
      }
    }

    const extraImpls = collectMethodImplementsEdges(queries);
    if (extraImpls.length > 0) {
      edgesAdded += queries.transaction(() => queries.insertEdges(extraImpls));
    }

    queries.setMetadata("last_enrich_at", String(Date.now()));
    const resultPayload = {
      available: true,
      usedTools,
      cargoRoots,
      macrosScanned,
      macrosExpanded,
      traitsQueried,
      refsQueried,
      nodesAdded,
      edgesAdded,
      durationMs: Math.round(performance.now() - start),
      warnings,
    };
    return { ...resultPayload, markdown: formatEnrichMarkdown(resultPayload) };
  } finally {
    storage.close();
  }
}
