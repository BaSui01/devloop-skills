import { posix } from "node:path";
import type {
  CodeEdge,
  CodeEdgeKind,
  CodeNode,
  ImportBindingSpec,
  ReExportSpec,
  SupportedLanguage,
  UnresolvedReference,
} from "../extraction/types.js";
import { isTestFile } from "../search/query-utils.js";
import { referenceNameTail } from "../search/reference-tail.js";
import type { GraphQueries } from "../storage/graph-queries.js";
import type { WorkspaceImportResolver } from "./import-resolver.js";

const AMBIGUOUS_NAME_CEILING = 5;

const TS_JS_FAMILY = new Set<SupportedLanguage>([
  "typescript",
  "tsx",
  "javascript",
  "jsx",
  "vue",
  "svelte",
  "astro",
]);

const NON_CALLABLE_FILE_KINDS = new Set<CodeNode["kind"]>(["file", "import", "export"]);

const RUST_COMMON_STD_METHODS = new Set([
  "clone", "default", "into", "try_into", "from", "try_from",
  "fmt", "iter", "into_iter", "iter_mut", "to_string", "to_owned",
  "as_ref", "as_mut", "deref", "deref_mut", "borrow", "borrow_mut",
  "unwrap", "unwrap_or", "unwrap_or_else", "unwrap_or_default", "expect",
  "map", "and_then", "or_else", "ok", "err", "is_some", "is_none",
  "is_ok", "is_err", "len", "is_empty", "push", "pop", "get", "get_mut",
  "insert", "remove", "contains", "contains_key", "clear", "extend",
  "collect", "filter", "find", "any", "all", "count", "enumerate",
  "lock", "read", "write", "try_lock", "send", "recv", "await",
  "trim", "trim_start", "trim_end", "cloned", "copied", "as_str", "as_bytes",
  "is_dir", "is_file", "exists", "to_path_buf", "to_lowercase", "to_uppercase",
  "starts_with", "ends_with", "split", "chars", "bytes", "into_string",
  "as_deref", "as_deref_mut", "dedup", "sort_unstable", "sort_unstable_by",
  "sort_by", "binary_search",
]);

const JS_COMMON_BUILTIN_METHODS = new Set([
  "map", "filter", "reduce", "forEach", "find", "findIndex", "some", "every",
  "includes", "indexOf", "lastIndexOf", "slice", "splice", "concat", "join",
  "split", "replace", "replaceAll", "trim", "trimStart", "trimEnd",
  "toLowerCase", "toUpperCase", "startsWith", "endsWith", "match", "matchAll",
  "search", "addEventListener", "removeEventListener", "dispatchEvent",
  "postMessage", "terminate", "push", "pop", "shift", "unshift", "sort",
  "flat", "flatMap", "keys", "values", "entries", "get", "set", "has",
  "delete", "clear", "toString", "valueOf", "json", "text", "clone",
  "bind", "call", "apply", "then", "catch", "finally",
]);

export interface ParsedCandidateHint {
  importBinding?: ImportBindingSpec;
  importStatement?: {
    moduleSpecifier: string;
    isTypeOnly: boolean;
    bindings: ImportBindingSpec[];
  };
  reExport?: ReExportSpec;
  goImport?: {
    alias: string;
    importPath: string;
    goPackage: string;
  };
  goPackage?: string;
  goImportPath?: string;
  goInitImportPath?: string;
  receiverType?: string;
  initCallee?: string;
  pythonImport?: {
    moduleSpecifier: string;
    bindings: ImportBindingSpec[];
  };
  rustMod?: string;
  rustImplPair?: {
    structName: string;
    traitName: string;
    structImport?: ImportBindingSpec;
    traitImport?: ImportBindingSpec;
  };
}

export interface BarrelEdge {
  moduleSpecifier?: string;
  targetFiles: string[];
  names: Array<{ exportedName: string; localName: string }>;
  isStar: boolean;
}

export function parseRefHints(candidates: readonly string[] | undefined): ParsedCandidateHint {
  const merged: ParsedCandidateHint = {};
  if (!candidates?.length) return merged;
  for (const raw of candidates) {
    if (!raw || raw[0] !== "{") continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      const obj = parsed as Record<string, unknown>;
      if (obj.importBinding && typeof obj.importBinding === "object") {
        merged.importBinding = obj.importBinding as ImportBindingSpec;
      }
      if (obj.importStatement && typeof obj.importStatement === "object") {
        merged.importStatement = obj.importStatement as ParsedCandidateHint["importStatement"];
      }
      if (obj.reExport && typeof obj.reExport === "object") {
        merged.reExport = obj.reExport as ReExportSpec;
      }
      if (obj.goImport && typeof obj.goImport === "object") {
        merged.goImport = obj.goImport as ParsedCandidateHint["goImport"];
      }
      if (typeof obj.goPackage === "string") merged.goPackage = obj.goPackage;
      if (typeof obj.goImportPath === "string") merged.goImportPath = obj.goImportPath;
      if (typeof obj.goInitImportPath === "string") merged.goInitImportPath = obj.goInitImportPath;
      if (typeof obj.receiverType === "string") merged.receiverType = obj.receiverType;
      if (typeof obj.initCallee === "string") merged.initCallee = obj.initCallee;
      if (obj.pythonImport && typeof obj.pythonImport === "object") {
        merged.pythonImport = obj.pythonImport as ParsedCandidateHint["pythonImport"];
      }
      if (typeof obj.rustMod === "string") merged.rustMod = obj.rustMod;
      if (obj.rustImplPair && typeof obj.rustImplPair === "object") {
        merged.rustImplPair = obj.rustImplPair as ParsedCandidateHint["rustImplPair"];
      }
    } catch {
      // Ignore malformed candidate JSON
    }
  }
  return merged;
}

export function computeFailedRefTail(ref: UnresolvedReference, hints: ParsedCandidateHint): string {
  if (hints.importBinding && hints.importBinding.importedName && hints.importBinding.importedName !== "*" && hints.importBinding.importedName !== "default") {
    return hints.importBinding.importedName;
  }
  return referenceNameTail(ref.referenceName, ref.referenceKind);
}

export function sameLanguageFamily(a: SupportedLanguage, b: SupportedLanguage): boolean {
  if (a === b) return true;
  if (TS_JS_FAMILY.has(a) && TS_JS_FAMILY.has(b)) return true;
  if ((a === "c" || a === "cpp") && (b === "c" || b === "cpp")) return true;
  if ((a === "java" || a === "kotlin") && (b === "java" || b === "kotlin")) return true;
  return false;
}

export type ResolveDisposition =
  | "resolved_direct"
  | "resolved_heuristic"
  | "parked_failed"
  | "dropped_external"
  | "dropped_untyped_member"
  | "dropped_ambiguous"
  | "dropped_unbound_local";

export interface ResolveOutcome {
  edges: CodeEdge[];
  keepFailed: boolean;
  disposition: ResolveDisposition;
}

interface TargetMatchResult {
  target: CodeNode | null;
  tier: "direct" | "heuristic";
  failReason?: "ambiguous";
  isExternalMember?: boolean;
}

function cleanGoTypeName(raw: string): string {
  const noPtr = raw.replace(/^[*&]+/, "").replace(/^\[\]/, "");
  const dotIdx = noPtr.lastIndexOf(".");
  return dotIdx >= 0 ? noPtr.slice(dotIdx + 1) : noPtr;
}

export class ResolutionNodeCache {
  private readonly fileNodes = new Map<string, CodeNode[]>();
  private readonly fileNodeByPath = new Map<string, CodeNode | null>();
  private readonly nodesByNameCache = new Map<string, CodeNode[]>();
  private readonly generatedFiles: Set<string>;
  readonly barrelReExports = new Map<string, BarrelEdge[]>();

  constructor(
    private readonly queries: GraphQueries,
    private readonly importResolver: WorkspaceImportResolver,
    allGeneratedPaths: Iterable<string>,
  ) {
    this.generatedFiles = new Set(allGeneratedPaths);
  }

  getFileNodes(filePath: string): CodeNode[] {
    let cached = this.fileNodes.get(filePath);
    if (!cached) {
      cached = this.queries.getNodesByFile(filePath);
      this.fileNodes.set(filePath, cached);
      const fn = cached.find((n) => n.kind === "file") ?? null;
      this.fileNodeByPath.set(filePath, fn);
    }
    return cached;
  }

  getFileRootNode(filePath: string): CodeNode | null {
    if (this.fileNodeByPath.has(filePath)) {
      return this.fileNodeByPath.get(filePath) ?? null;
    }
    this.getFileNodes(filePath);
    return this.fileNodeByPath.get(filePath) ?? null;
  }

  getGlobalByName(name: string): CodeNode[] {
    let cached = this.nodesByNameCache.get(name);
    if (!cached) {
      cached = this.queries.findNodesByName(name, { limit: 60 });
      this.nodesByNameCache.set(name, cached);
    }
    return cached;
  }

  isGeneratedFile(filePath: string): boolean {
    return this.generatedFiles.has(filePath);
  }

  registerBarrelReExport(fromFilePath: string, edge: BarrelEdge): void {
    const list = this.barrelReExports.get(fromFilePath) ?? [];
    list.push(edge);
    this.barrelReExports.set(fromFilePath, list);
  }

  findSymbolInFileOrBarrel(
    targetFile: string,
    symbolName: string,
    preferDefault: boolean,
    visited = new Set<string>(),
    depth = 0,
    allowNamespaceFile = false,
  ): CodeNode | null {
    const visitKey = `${targetFile}\0${symbolName}\0${preferDefault ? 1 : 0}\0${allowNamespaceFile ? 1 : 0}`;
    if (visited.has(visitKey) || depth > 8) return null;
    visited.add(visitKey);

    const nodes = this.getFileNodes(targetFile).filter((n) => !NON_CALLABLE_FILE_KINDS.has(n.kind));
    if (preferDefault) {
      const exported = nodes.filter((n) => n.isExported);
      if (exported.length === 1) return exported[0]!;
      const comp = exported.find((n) => n.kind === "class" || n.kind === "function" || n.kind === "component");
      if (comp) return comp;
    }

    const direct = rankBestCandidate(
      nodes.filter((n) => n.name === symbolName || n.qualifiedName === symbolName),
      targetFile,
      symbolName,
      this.generatedFiles,
    );
    if (direct) return direct;

    // Follow explicit and wildcard barrel re-exports from `export ... from ...`
    const reExports = this.barrelReExports.get(targetFile) ?? [];
    for (const rx of reExports) {
      for (const mapping of rx.names) {
        if (mapping.exportedName === symbolName) {
          for (const nextFile of rx.targetFiles) {
            if (allowNamespaceFile && mapping.localName === "*") {
              const modRoot = this.getFileRootNode(nextFile);
              if (modRoot) return modRoot;
            }
            const found = this.findSymbolInFileOrBarrel(
              nextFile,
              mapping.localName,
              mapping.localName === "default",
              visited,
              depth + 1,
              allowNamespaceFile,
            );
            if (found) return found;
          }
        }
      }
      if (rx.isStar) {
        for (const nextFile of rx.targetFiles) {
          const found = this.findSymbolInFileOrBarrel(
            nextFile,
            symbolName,
            false,
            visited,
            depth + 1,
            allowNamespaceFile,
          );
          if (found) return found;
        }
      }
    }

    return null;
  }

  resolveReference(ref: UnresolvedReference, hints: ParsedCandidateHint): ResolveOutcome {
    if (ref.referenceKind === "imports") {
      return this.resolveImportEdge(ref, hints);
    }
    if (ref.referenceKind === "exports") {
      return this.resolveReExportEdge(ref, hints);
    }

    if (ref.referenceKind === "implements" && hints.rustImplPair) {
      const pairOutcome = this.resolveRustImplPair(ref, hints.rustImplPair);
      if (pairOutcome) return pairOutcome;
    }

    const detail = this.matchSymbolTargetDetail(ref, hints);
    const target = detail.target;
    if (target) {
      const importedVia = hints.importBinding?.moduleSpecifier ?? hints.goImportPath;
      const edge: CodeEdge = {
        source: ref.fromNodeId,
        target: target.id,
        kind: ref.referenceKind,
        line: ref.line,
        column: ref.column,
        provenance: target.filePath === ref.filePath ? "intra-file" : "resolved",
        metadata: {
          refName: ref.referenceName,
          refKind: ref.referenceKind,
          ...(importedVia ? { importedVia } : {}),
        },
      };
      return {
        edges: [edge],
        keepFailed: false,
        disposition: detail.tier === "direct" ? "resolved_direct" : "resolved_heuristic",
      };
    }

    if (detail.isExternalMember) {
      return { edges: [], keepFailed: false, disposition: "dropped_external" };
    }

    // If explicitly tied to an external stdlib/third-party import, drop instead of storing noise
    const externalSpec = hints.importBinding?.moduleSpecifier ?? hints.goImportPath;
    if (externalSpec) {
      const resolvedFiles = this.importResolver.resolveImport(ref.filePath, externalSpec, ref.language);
      if (resolvedFiles.length === 0) {
        const isLocal = this.importResolver.looksWorkspaceLocal(ref.filePath, externalSpec, ref.language);
        return {
          edges: [],
          keepFailed: isLocal,
          disposition: isLocal ? "parked_failed" : "dropped_external",
        };
      }
      // Target module IS already indexed, so unresolved calls to ubiquitous Rust std/trait
      // helpers (e.g. `.clone()`, `.default()`, `.iter()`) or JS Array/String/EventTarget built-ins
      // are untyped noise rather than missing files.
      if (
        (ref.referenceName.includes(".") || ref.referenceName.includes("::")) &&
        (ref.referenceKind === "calls" || ref.referenceKind === "references")
      ) {
        const tail = ref.referenceName.includes(".")
          ? ref.referenceName.slice(ref.referenceName.lastIndexOf(".") + 1)
          : ref.referenceName.slice(ref.referenceName.lastIndexOf("::") + 2);
        if (
          (ref.language === "rust" && RUST_COMMON_STD_METHODS.has(tail)) ||
          (TS_JS_FAMILY.has(ref.language) && JS_COMMON_BUILTIN_METHODS.has(tail))
        ) {
          return { edges: [], keepFailed: false, disposition: "dropped_untyped_member" };
        }
      }
      return { edges: [], keepFailed: true, disposition: "parked_failed" };
    }

    // Same-file or Go package unresolved symbols stay parked only if inheritance
    if (ref.referenceKind === "extends" || ref.referenceKind === "implements") {
      return { edges: [], keepFailed: true, disposition: "parked_failed" };
    }
    if (detail.failReason === "ambiguous") {
      return { edges: [], keepFailed: false, disposition: "dropped_ambiguous" };
    }
    if (ref.referenceName.includes(".") || ref.referenceName.includes("::")) {
      return { edges: [], keepFailed: false, disposition: "dropped_untyped_member" };
    }
    return { edges: [], keepFailed: false, disposition: "dropped_unbound_local" };
  }

  private resolveImportEdge(ref: UnresolvedReference, hints: ParsedCandidateHint): ResolveOutcome {
    const spec =
      hints.rustMod
        ? hints.rustMod.startsWith("path:")
          ? `modPath:${hints.rustMod.slice(5)}`
          : `mod:${hints.rustMod}`
        : hints.importStatement?.moduleSpecifier ??
          hints.goImport?.importPath ??
          hints.pythonImport?.moduleSpecifier ??
          ref.referenceName;
    const files = this.importResolver.resolveImport(ref.filePath, spec, ref.language);
    if (files.length === 0) {
      const isLocal = this.importResolver.looksWorkspaceLocal(ref.filePath, spec, ref.language);
      return {
        edges: [],
        keepFailed: isLocal,
        disposition: isLocal ? "parked_failed" : "dropped_external",
      };
    }

    const edges: CodeEdge[] = [];
    for (const targetFile of files) {
      if (ref.language === "rust" && spec.startsWith("modPath:")) {
        this.importResolver.registerRustModPathParent(targetFile, ref.filePath);
      }
      const targetNode = this.getFileRootNode(targetFile);
      if (!targetNode) continue;
      edges.push({
        source: ref.fromNodeId,
        target: targetNode.id,
        kind: "imports",
        line: ref.line,
        column: ref.column,
        provenance: "resolved",
        metadata: {
          refName: spec,
          refKind: "imports",
          isTypeOnly: hints.importStatement?.isTypeOnly ?? false,
        },
      });
    }
    return {
      edges,
      keepFailed: edges.length === 0,
      disposition: edges.length > 0 ? "resolved_direct" : "parked_failed",
    };
  }

  private resolveReExportEdge(ref: UnresolvedReference, hints: ParsedCandidateHint): ResolveOutcome {
    const reExport = hints.reExport;
    const spec = reExport?.moduleSpecifier ?? ref.referenceName;
    const targetFiles = this.importResolver.resolveImport(ref.filePath, spec, ref.language);
    if (targetFiles.length === 0) {
      const isLocal = this.importResolver.looksWorkspaceLocal(ref.filePath, spec, ref.language);
      return {
        edges: [],
        keepFailed: isLocal,
        disposition: isLocal ? "parked_failed" : "dropped_external",
      };
    }

    if (reExport) {
      this.registerBarrelReExport(ref.filePath, {
        moduleSpecifier: spec,
        targetFiles,
        names: reExport.names,
        isStar: reExport.isStar,
      });
    }

    const edges: CodeEdge[] = [];
    if (!reExport?.internalOnly) {
      for (const targetFile of targetFiles) {
        const targetRoot = this.getFileRootNode(targetFile);
        if (targetRoot) {
          edges.push({
            source: ref.fromNodeId,
            target: targetRoot.id,
            kind: "exports",
            line: ref.line,
            column: ref.column,
            provenance: "resolved",
            metadata: { refName: spec, refKind: "exports" },
          });
        }
        if (reExport) {
          for (const item of reExport.names) {
            const sym = this.findSymbolInFileOrBarrel(
              targetFile,
              item.localName,
              item.localName === "default",
            );
            if (sym) {
              edges.push({
                source: ref.fromNodeId,
                target: sym.id,
                kind: "exports",
                line: ref.line,
                column: ref.column,
                provenance: "resolved",
                metadata: { refName: item.exportedName, alias: item.localName, refKind: "exports" },
              });
            }
          }
        }
      }
    }
    return {
      edges,
      keepFailed: false,
      disposition: edges.length > 0 || reExport?.internalOnly ? "resolved_direct" : "dropped_external",
    };
  }

  private matchSymbolTargetDetail(ref: UnresolvedReference, hints: ParsedCandidateHint): TargetMatchResult {
    // 1. Explicit import binding (`import { a as b }`, `import * as ns`, `from m import x as y`, `use crate::...`)
    if (hints.importBinding) {
      const b = hints.importBinding;
      const targetFiles = this.importResolver.resolveImport(ref.filePath, b.moduleSpecifier, ref.language);
      if (targetFiles.length > 0) {
        const dotIdx = ref.referenceName.lastIndexOf(".");
        const memberName = dotIdx >= 0 ? ref.referenceName.slice(dotIdx + 1) : "";
        const canonicalImportedType =
          b.importedName !== "*" && b.importedName !== "default" ? b.importedName : "";
        const targetSymName =
          b.isNamespace && dotIdx >= 0
            ? memberName
            : b.importedName === "default"
              ? b.localName
              : b.importedName;

        let foundExternalInitReturn = false;

        const lookupInFiles = (files: readonly string[]): CodeNode | null => {
          // 1a. Typed receiver via imported alias/barrel (`svc.method()`, `Repo::new()`, `MyEnum::Variant`)
          if (hints.receiverType && memberName) {
            const rawRecv = cleanGoTypeName(hints.receiverType);
            const typeName = rawRecv === b.localName && canonicalImportedType ? canonicalImportedType : rawRecv;
            for (const tf of files) {
              const directMethod = this.findSymbolInFileOrBarrel(tf, `${typeName}.${memberName}`, false);
              if (directMethod) return directMethod;
              const typeDef = this.findSymbolInFileOrBarrel(tf, typeName, false);
              if (typeDef) {
                const memberHit = this.findSymbolInFileOrBarrel(typeDef.filePath, `${typeDef.name}.${memberName}`, false);
                if (memberHit) return memberHit;
                if (typeDef.kind === "enum") return typeDef;
              }
            }
          }

          // 1b. Constructor/factory init via imported alias/barrel (`let owned = Repo::new(); owned.persist();`)
          if (hints.initCallee && memberName) {
            const parts = hints.initCallee.split(".");
            const head = parts[0] ?? "";
            const fnTail = parts[parts.length - 1] ?? hints.initCallee;
            const mappedCallee =
              parts.length >= 2 && head === b.localName && canonicalImportedType
                ? `${canonicalImportedType}.${parts.slice(1).join(".")}`
                : hints.initCallee;
            for (const tf of files) {
              let calleeNode = this.findSymbolInFileOrBarrel(tf, mappedCallee, false);
              if (!calleeNode && head === b.localName) {
                calleeNode = this.findSymbolInFileOrBarrel(tf, fnTail, false);
              }
              if (!calleeNode && canonicalImportedType) {
                const typeDef = this.findSymbolInFileOrBarrel(tf, canonicalImportedType, false);
                if (typeDef) {
                  calleeNode = this.findSymbolInFileOrBarrel(typeDef.filePath, `${typeDef.name}.${fnTail}`, false);
                }
              }
              if (calleeNode?.returnType) {
                const retType = cleanGoTypeName(calleeNode.returnType);
                const memberHit =
                  this.findSymbolInFileOrBarrel(calleeNode.filePath, `${retType}.${memberName}`, false) ??
                  this.findSymbolInFileOrBarrel(tf, `${retType}.${memberName}`, false) ??
                  rankBestCandidate(
                    this.queries
                      .findNodesByQualifiedNames([`${retType}.${memberName}`])
                      .filter((n) => !NON_CALLABLE_FILE_KINDS.has(n.kind) && sameLanguageFamily(n.language, ref.language)),
                    ref.filePath,
                    `${retType}.${memberName}`,
                    this.generatedFiles,
                  );
                if (memberHit) return memberHit;
                const hasWorkspaceType = this.hasWorkspaceTypeNode(retType, ref.language);
                if (!hasWorkspaceType || ref.language === "rust") foundExternalInitReturn = true;
              }
            }
          }

          for (const tf of files) {
            const hit = this.findSymbolInFileOrBarrel(
              tf,
              targetSymName,
              b.importedName === "default" && !b.isNamespace,
              new Set<string>(),
              0,
              dotIdx < 0 && ref.referenceKind !== "calls",
            );
            if (hit) return hit;
          }
          return null;
        };

        const directHit = lookupInFiles(targetFiles);
        if (directHit) return { target: directHit, tier: "direct" };

        if (
          b.importedName === "default" &&
          !b.isNamespace &&
          /\?(?:worker|raw|url|inline)\b/i.test(b.moduleSpecifier) &&
          (ref.referenceKind === "instantiates" || (ref.referenceKind === "references" && dotIdx < 0))
        ) {
          const modRoot = this.getFileRootNode(targetFiles[0]!);
          if (modRoot) return { target: modRoot, tier: "direct" };
        }

        if (ref.language === "rust") {
          const facadeFiles = this.expandRustFacadeFiles(targetFiles, b.moduleSpecifier);
          if (facadeFiles.length > 0) {
            const facadeHit = lookupInFiles(facadeFiles);
            if (facadeHit) return { target: facadeHit, tier: "direct" };
          }

          // 1c. Rust submodule alias calls (`use crate::database; database::open_connection()` or
          //     `use other_crate::api_configs as svc; svc::list_api_configs()`):
          if (dotIdx >= 0 && memberName && canonicalImportedType) {
            const subModSpec = `${b.moduleSpecifier}::${canonicalImportedType}`;
            const subFiles = this.importResolver.resolveImport(ref.filePath, subModSpec, "rust");
            const subFacadeFiles =
              subFiles.length > 0 ? this.expandRustFacadeFiles(subFiles, subModSpec) : [];
            const prefixPart = ref.referenceName.slice(0, dotIdx);
            const preferredName = prefixPart === b.localName ? memberName : ref.referenceName;
            const subModFiles = [...subFiles, ...subFacadeFiles];
            for (const sf of subModFiles) {
              const hit =
                (hints.receiverType
                  ? this.findSymbolInFileOrBarrel(sf, `${cleanGoTypeName(hints.receiverType)}.${memberName}`, false)
                  : null) ??
                this.findSymbolInFileOrBarrel(sf, preferredName, false) ??
                (preferredName !== memberName ? this.findSymbolInFileOrBarrel(sf, memberName, false) : null) ??
                (() => {
                  if (!hints.receiverType) return null;
                  const enumNode = this.findSymbolInFileOrBarrel(sf, cleanGoTypeName(hints.receiverType), false);
                  return enumNode?.kind === "enum" ? enumNode : null;
                })();
              if (hit) return { target: hit, tier: "direct" };
            }
            if (hints.initCallee && !foundExternalInitReturn && subModFiles.length > 0) {
              const subInitHit = lookupInFiles(subModFiles);
              if (subInitHit) return { target: subInitHit, tier: "direct" };
            }
          }

          // 1d. Rust bare or scoped submodule references (`database`, `provider`, `tasks`, `crate.contract`, `services.chat_conversations`)
          if (ref.referenceKind === "references" && !hints.receiverType) {
            if (b.isNamespace && dotIdx < 0) {
              const modRoot = this.getFileRootNode(targetFiles[0]!);
              if (modRoot) return { target: modRoot, tier: "direct" };
            }
            if (canonicalImportedType) {
              const subModSpec = `${b.moduleSpecifier}::${canonicalImportedType}`;
              const subFiles = this.importResolver.resolveImport(ref.filePath, subModSpec, "rust");
              const subFacade = subFiles.length > 0 ? this.expandRustFacadeFiles(subFiles, subModSpec) : [];
              const matchingModFile =
                [...subFiles, ...subFacade].find((sf) => {
                  const base = posix.basename(sf);
                  const dir = posix.basename(posix.dirname(sf));
                  return base === `${canonicalImportedType}.rs` || (base === "mod.rs" && dir === canonicalImportedType);
                }) ?? subFacade[0];
              if (matchingModFile) {
                const modRoot = this.getFileRootNode(matchingModFile);
                if (modRoot) return { target: modRoot, tier: "direct" };
              }
            }
          }

          if (foundExternalInitReturn) {
            return { target: null, tier: "direct", isExternalMember: true };
          }
        } else if (foundExternalInitReturn) {
          return { target: null, tier: "direct", isExternalMember: true };
        }
      }
    }

    // 2. Typed receiver / constructor return-type dispatch across languages (TS/JS, Python, Rust, Go)
    if (ref.language !== "go" && ref.referenceName.includes(".") && (hints.receiverType || hints.initCallee)) {
      const memberName = ref.referenceName.slice(ref.referenceName.lastIndexOf(".") + 1);
      let recvType = hints.receiverType ? cleanGoTypeName(hints.receiverType) : "";
      if (!recvType && hints.initCallee) {
        let bestCallee: CodeNode | null = null;
        if (hints.initCallee.includes(".")) {
          const qMatches = this.queries
            .findNodesByQualifiedNames([hints.initCallee])
            .filter((n) => !NON_CALLABLE_FILE_KINDS.has(n.kind) && sameLanguageFamily(n.language, ref.language));
          bestCallee = rankBestCandidate(qMatches, ref.filePath, hints.initCallee, this.generatedFiles);
        }
        if (!bestCallee) {
          const calleeMatches = this.queries
            .findNodesByNames([hints.initCallee.split(".").pop() ?? hints.initCallee])
            .filter((n) => !NON_CALLABLE_FILE_KINDS.has(n.kind) && sameLanguageFamily(n.language, ref.language));
          bestCallee = rankBestCandidate(calleeMatches, ref.filePath, hints.initCallee, this.generatedFiles);
        }
        if (bestCallee?.returnType) {
          recvType = cleanGoTypeName(bestCallee.returnType);
        }
      }
      if (recvType) {
        const qName = `${recvType}.${memberName}`;
        const localHit = this.getFileNodes(ref.filePath).find(
          (n) => n.qualifiedName === qName || (n.kind === "method" && n.name === memberName && n.qualifiedName.startsWith(`${recvType}.`)),
        );
        if (localHit) return { target: localHit, tier: "direct" };
        const qMatches = this.queries
          .findNodesByQualifiedNames([qName])
          .filter((n) => !NON_CALLABLE_FILE_KINDS.has(n.kind) && sameLanguageFamily(n.language, ref.language));
        if (qMatches.length > 0 && qMatches.length <= AMBIGUOUS_NAME_CEILING) {
          const best = rankBestCandidate(qMatches, ref.filePath, qName, this.generatedFiles);
          if (best) return { target: best, tier: "direct" };
        }
        if (!hints.receiverType && hints.initCallee && !this.hasWorkspaceTypeNode(recvType, ref.language)) {
          return { target: null, tier: "direct", isExternalMember: true };
        }
      }
    }

    // 3. Go package alias call/type (`alias.Fn` / `alias.Order`), typed receiver, & same-package fallback
    if (ref.language === "go") {
      if (hints.goImportPath) {
        const pkgFiles = this.importResolver.resolveImport(ref.filePath, hints.goImportPath, "go");
        const memberName = ref.referenceName.includes(".")
          ? ref.referenceName.slice(ref.referenceName.lastIndexOf(".") + 1)
          : ref.referenceName;
        for (const pf of pkgFiles) {
          const hit = this.findSymbolInFileOrBarrel(pf, memberName, false);
          if (hit) return { target: hit, tier: "direct" };
        }
      }

      if (ref.referenceName.includes(".")) {
        const memberName = ref.referenceName.slice(ref.referenceName.lastIndexOf(".") + 1);
        let receiverTypeName = hints.receiverType ? cleanGoTypeName(hints.receiverType) : "";
        if (!receiverTypeName && hints.initCallee) {
          const calleeNode = this.resolveGoInitCallee(ref.filePath, hints.initCallee, hints);
          if (calleeNode?.returnType) {
            receiverTypeName = cleanGoTypeName(calleeNode.returnType);
          }
        }
        if (receiverTypeName) {
          const methodQName = `${receiverTypeName}.${memberName}`;
          const matches = this.queries.findNodesByQualifiedNames([methodQName]);
          const best = rankBestCandidate(matches, ref.filePath, methodQName, this.generatedFiles);
          if (best) return { target: best, tier: "direct" };
        }
      }

      // Go same-package bare call / type (`New()` or `Order` inside same directory)
      const siblingFiles = this.importResolver.getGoPackageFiles(posix.dirname(ref.filePath), true);
      const tail = ref.referenceName.includes(".")
        ? ref.referenceName.slice(ref.referenceName.lastIndexOf(".") + 1)
        : ref.referenceName;
      for (const sf of siblingFiles) {
        const hit = rankBestCandidate(
          this.getFileNodes(sf).filter(
            (n) => !NON_CALLABLE_FILE_KINDS.has(n.kind) && (n.name === tail || n.qualifiedName === ref.referenceName),
          ),
          ref.filePath,
          tail,
          this.generatedFiles,
        );
        if (hit) return { target: hit, tier: "heuristic" };
      }
    }

    // 4. Same-file symbol match
    const localNodes = this.getFileNodes(ref.filePath).filter((n) => !NON_CALLABLE_FILE_KINDS.has(n.kind));
    const localHit = rankBestCandidate(
      localNodes.filter(
        (n) =>
          (n.qualifiedName === ref.referenceName || n.name === ref.referenceName) &&
          n.id !== ref.fromNodeId,
      ),
      ref.filePath,
      ref.referenceName,
      this.generatedFiles,
    );
    if (localHit) return { target: localHit, tier: "direct" };

    // Dotted `this.method()` / `self.method()` -> match method in same class/file
    if (ref.referenceName.startsWith("this.") || ref.referenceName.startsWith("self.")) {
      const mName = ref.referenceName.slice(5);
      const methodHit = rankBestCandidate(
        localNodes.filter((n) => n.name === mName && n.kind === "method"),
        ref.filePath,
        mName,
        this.generatedFiles,
      );
      if (methodHit) return { target: methodHit, tier: "direct" };
    }

    // 5. Dotted qualified lookup across workspace (e.g. `ClassName.method` or `Ns.fn`)
    if (ref.referenceName.includes(".") || ref.referenceName.includes("::")) {
      const normalized = ref.referenceName.replaceAll("::", ".");
      const qMatches = this.queries
        .findNodesByQualifiedNames([normalized])
        .filter((n) => !NON_CALLABLE_FILE_KINDS.has(n.kind) && sameLanguageFamily(n.language, ref.language));
      if (qMatches.length > 0 && qMatches.length <= AMBIGUOUS_NAME_CEILING) {
        const hit = rankBestCandidate(qMatches, ref.filePath, normalized, this.generatedFiles);
        if (hit) return { target: hit, tier: "direct" };
      }
      if (qMatches.length > AMBIGUOUS_NAME_CEILING) {
        return { target: null, tier: "heuristic", failReason: "ambiguous" };
      }
      return { target: null, tier: "heuristic" };
    }

    // 6. Heritage (`extends`/`implements`) or bare unimported symbol with strict ambiguity ceiling
    const candidates = this.getGlobalByName(ref.referenceName).filter(
      (n) =>
        !NON_CALLABLE_FILE_KINDS.has(n.kind) &&
        sameLanguageFamily(n.language, ref.language) &&
        n.id !== ref.fromNodeId,
    );

    if (candidates.length === 0) return { target: null, tier: "heuristic" };

    if (ref.referenceKind === "extends" || ref.referenceKind === "implements") {
      const classOrIface = candidates.filter(
        (n) => n.kind === "class" || n.kind === "interface" || n.kind === "struct",
      );
      if (classOrIface.length > 0 && classOrIface.length <= AMBIGUOUS_NAME_CEILING) {
        const hit = rankBestCandidate(classOrIface, ref.filePath, ref.referenceName, this.generatedFiles);
        if (hit) return { target: hit, tier: "heuristic" };
      }
      return { target: null, tier: "heuristic", failReason: classOrIface.length > AMBIGUOUS_NAME_CEILING ? "ambiguous" : undefined };
    }

    // Same-directory sibling match without explicit ceiling explosion
    const refDir = posix.dirname(ref.filePath);
    const sameDirMatches = candidates.filter((n) => posix.dirname(n.filePath) === refDir);
    if (sameDirMatches.length > 0 && sameDirMatches.length <= AMBIGUOUS_NAME_CEILING) {
      const hit = rankBestCandidate(sameDirMatches, ref.filePath, ref.referenceName, this.generatedFiles);
      if (hit) return { target: hit, tier: "heuristic" };
    }

    // Global unambiguous symbol (<= 1 non-generated exported definition across repo, or unique definition)
    const exportedNonGen = candidates.filter((n) => !this.generatedFiles.has(n.filePath) && n.isExported);
    if (exportedNonGen.length === 1) return { target: exportedNonGen[0]!, tier: "heuristic" };
    if (candidates.length === 1 && !this.generatedFiles.has(candidates[0]!.filePath)) {
      return { target: candidates[0]!, tier: "heuristic" };
    }

    return { target: null, tier: "heuristic", failReason: candidates.length > 1 ? "ambiguous" : undefined };
  }

  private resolveGoInitCallee(
    fromFile: string,
    initCallee: string,
    hints: ParsedCandidateHint,
  ): CodeNode | null {
    const initImportPath = hints.goInitImportPath ?? hints.goImportPath;
    if (initImportPath && initCallee.includes(".")) {
      const fnName = initCallee.slice(initCallee.lastIndexOf(".") + 1);
      const pkgFiles = this.importResolver.resolveImport(fromFile, initImportPath, "go");
      for (const pf of pkgFiles) {
        const hit = this.findSymbolInFileOrBarrel(pf, fnName, false);
        if (hit) return hit;
      }
    }
    const siblingFiles = this.importResolver.getGoPackageFiles(posix.dirname(fromFile), true);
    const fnName = initCallee.includes(".") ? initCallee.slice(initCallee.lastIndexOf(".") + 1) : initCallee;
    for (const sf of siblingFiles) {
      const hit = this.getFileNodes(sf).find((n) => !NON_CALLABLE_FILE_KINDS.has(n.kind) && n.name === fnName);
      if (hit) return hit;
    }
    return null;
  }

  private resolveRustImplPair(
    ref: UnresolvedReference,
    pair: NonNullable<ParsedCandidateHint["rustImplPair"]>,
  ): ResolveOutcome | null {
    const locateRustType = (
      typeName: string,
      imp: ImportBindingSpec | undefined,
      wantTrait: boolean,
    ): CodeNode | null => {
      if (imp) {
        const files = this.importResolver.resolveImport(ref.filePath, imp.moduleSpecifier, "rust");
        const expanded = files.length > 0 ? this.expandRustFacadeFiles(files, imp.moduleSpecifier) : [];
        for (const f of [...files, ...expanded]) {
          const sym = this.findSymbolInFileOrBarrel(f, imp.importedName === "*" ? typeName : imp.importedName, false);
          if (sym) return sym;
        }
      }
      const local = this.getFileNodes(ref.filePath).find(
        (n) =>
          n.name === typeName &&
          (wantTrait ? n.kind === "interface" : n.kind === "struct" || n.kind === "enum"),
      );
      if (local) return local;
      const globalCands = this.getGlobalByName(typeName).filter(
        (n) =>
          n.language === "rust" &&
          (wantTrait ? n.kind === "interface" : n.kind === "struct" || n.kind === "enum"),
      );
      return globalCands.length > 0 && globalCands.length <= AMBIGUOUS_NAME_CEILING
        ? rankBestCandidate(globalCands, ref.filePath, typeName, this.generatedFiles)
        : null;
    };

    const structNode = locateRustType(pair.structName, pair.structImport, false);
    const traitNode = locateRustType(pair.traitName, pair.traitImport, true);
    if (!structNode || !traitNode) return null;

    return {
      edges: [
        {
          source: structNode.id,
          target: traitNode.id,
          kind: "implements",
          line: ref.line,
          column: ref.column,
          provenance: structNode.filePath === traitNode.filePath ? "intra-file" : "resolved",
          metadata: { refName: pair.traitName, refKind: "implements" },
        },
      ],
      keepFailed: false,
      disposition: "resolved_direct",
    };
  }

  private hasWorkspaceTypeNode(typeName: string, refLanguage: SupportedLanguage): boolean {
    return this.getGlobalByName(typeName).some(
      (n) =>
        sameLanguageFamily(n.language, refLanguage) &&
        (n.kind === "struct" || n.kind === "enum" || n.kind === "interface" || n.kind === "class"),
    );
  }

  private expandRustFacadeFiles(
    baseFiles: readonly string[],
    moduleSpec: string,
    depth = 0,
    visited = new Set<string>(),
  ): string[] {
    if (!moduleSpec || moduleSpec.startsWith("modPath:") || depth > 3) return [];
    const isModSpec = moduleSpec.startsWith("mod:");
    const rawSegs = (isModSpec ? moduleSpec.slice(4) : moduleSpec).split("::").filter(Boolean);
    if (rawSegs.length === 0) return [];
    let startIdx = 0;
    if (!isModSpec) {
      if (rawSegs[0] === "crate" || rawSegs[0] === "self") {
        startIdx = 1;
      } else if (rawSegs[0] === "super") {
        while (startIdx < rawSegs.length && rawSegs[startIdx] === "super") startIdx++;
      } else if (rawSegs.length > 1) {
        startIdx = 1;
      }
    }
    const segs = rawSegs.slice(startIdx);
    if (segs.length === 0) return [];

    const out: string[] = [];
    const seenOut = new Set<string>();
    const pushFiles = (files: readonly string[]): void => {
      for (const f of files) {
        if (!seenOut.has(f)) {
          seenOut.add(f);
          out.push(f);
        }
      }
    };

    for (const bf of baseFiles) {
      const visitKey = `${bf}\0${segs.join("::")}`;
      if (visited.has(visitKey)) continue;
      visited.add(visitKey);
      const reExports = this.barrelReExports.get(bf) ?? [];
      if (reExports.length === 0) continue;

      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i]!;
        const rest = segs.slice(i + 1);
        for (const rx of reExports) {
          for (const mapping of rx.names) {
            if (mapping.exportedName !== seg) continue;
            if (rx.moduleSpecifier?.startsWith("mod:")) {
              if (rest.length === 0) {
                pushFiles(rx.targetFiles);
              } else {
                const subSpec = `self::${rest.join("::")}`;
                for (const tf of rx.targetFiles) {
                  const subHits = this.importResolver.resolveImport(tf, subSpec, "rust");
                  pushFiles(subHits);
                  if (subHits.length > 0) {
                    pushFiles(this.expandRustFacadeFiles(subHits, subSpec, depth + 1, visited));
                  }
                }
              }
            } else if (rx.moduleSpecifier) {
              if (mapping.localName === "*") {
                // Aliased crate/module re-export: `pub use snow_team as team;` -> root targetFiles or subpath
                if (rest.length === 0) {
                  pushFiles(rx.targetFiles);
                } else {
                  const nextSpec = `${rx.moduleSpecifier}::${rest.join("::")}`;
                  const nextHits = this.importResolver.resolveImport(bf, nextSpec, "rust");
                  pushFiles(nextHits);
                  if (nextHits.length > 0) {
                    pushFiles(this.expandRustFacadeFiles(nextHits, nextSpec, depth + 1, visited));
                  }
                }
              } else {
                const nextSpec =
                  rest.length > 0
                    ? `${rx.moduleSpecifier}::${mapping.localName}::${rest.join("::")}`
                    : `${rx.moduleSpecifier}::${mapping.localName}`;
                const nextHits = this.importResolver.resolveImport(bf, nextSpec, "rust");
                pushFiles(nextHits);
                if (nextHits.length > 0) {
                  pushFiles(this.expandRustFacadeFiles(nextHits, nextSpec, depth + 1, visited));
                }
              }
            }
          }
          if (
            rx.isStar &&
            rx.moduleSpecifier &&
            rx.moduleSpecifier !== "crate" &&
            !rx.moduleSpecifier.startsWith("mod:") &&
            !rx.moduleSpecifier.startsWith("modPath:")
          ) {
            const nonSelfTargets = rx.targetFiles.filter((h) => h !== bf);
            if (nonSelfTargets.length > 0) pushFiles(nonSelfTargets);
            const specsToTry = [
              `${rx.moduleSpecifier}::${segs.slice(i).join("::")}`,
              ...(rest.length > 0 ? [`${rx.moduleSpecifier}::${rest.join("::")}`] : []),
            ];
            for (const starSpec of specsToTry) {
              const starHits = this.importResolver.resolveImport(bf, starSpec, "rust").filter((h) => h !== bf);
              if (starHits.length > 0) {
                pushFiles(starHits);
                pushFiles(this.expandRustFacadeFiles(starHits, starSpec, depth + 1, visited));
              }
            }
          }
        }
      }
    }
    return out;
  }
}

function rankBestCandidate(
  candidates: readonly CodeNode[],
  fromFilePath: string,
  targetName: string,
  generatedFiles: ReadonlySet<string>,
): CodeNode | null {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0]!;
  const fromDir = posix.dirname(fromFilePath);
  return [...candidates].sort((a, b) => {
    const score = (n: CodeNode): number => {
      let s = 0;
      if (n.filePath === fromFilePath) s += 100;
      else if (posix.dirname(n.filePath) === fromDir) s += 50;
      if (!generatedFiles.has(n.filePath)) s += 30;
      if (!isTestFile(n.filePath)) s += 20;
      if (n.isExported) s += 10;
      if (n.qualifiedName === targetName) s += 8;
      if (n.name === targetName) s += 5;
      return s;
    };
    return score(b) - score(a) || a.startLine - b.startLine || a.id.localeCompare(b.id);
  })[0]!;
}
