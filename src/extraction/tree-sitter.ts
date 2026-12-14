import { posix } from "node:path";
import type { Node as SyntaxNode, Tree } from "web-tree-sitter";
import { buildObjectMembersPayload, type ObjectMemberInput } from "../search/object-member-names.js";
import { extractRustSource } from "./rust.js";
import { detectGeneratedFile } from "./generated-detection.js";
import {
  detectLanguage,
  getParser,
  getUnavailableGrammarError,
  isFileLevelOnlyLanguage,
  isGrammarBackedLanguage,
  type GrammarLanguage,
} from "./grammars.js";
import {
  BUILTIN_TYPE_NAMES,
  childrenOf,
  extractGenericImportSpecifiers,
  findNamedChild,
  getChildByField,
  getNodeText,
  getPrecedingDocstring,
  GO_BUILTIN_VALUE_NAMES,
  initSignature,
  namedChildrenOf,
  NodeIdAllocator,
  normalizeGenericCallRef,
  normalizePyTypeName,
  sliceUnits,
} from "./tree-sitter-helpers.js";
import type {
  CodeEdge,
  CodeNode,
  CodeNodeKind,
  ExtractionError,
  ExtractionResult,
  ImportBindingSpec,
  ObjectMembersRecord,
  ReExportSpec,
  SupportedLanguage,
  UnresolvedReference,
} from "./types.js";

const EXPORT_TYPE_STAR_HINT = /export\s+type\s*\*/;
const EXPORT_TYPE_STAR_RE = /(^|[;{}]|\*\/)([ \t]*export\s+)type(?=\s*\*\s*(?:from|as)\b)/gm;
const TS_IMPORT_TYPE_RE = /\bimport\(\s*(?:"[^"\n]*"|'[^'\n]*')\s*\)(?=\s*\.(?!then\b|catch\b|finally\b))/g;
const TSX_ATTR_AMP_RE = /([A-Za-z_][\w:-]*=\s*"[^"\n]*")/g;
const JS_REGEX_HTML_COMMENT_RE = /(^|[=(:,!&|?;\s])\/([^\n/\\*](?:[^\n/\\]|\\.)*<!--(?:[^\n/\\]|\\.)*)\//g;

function preParseSource(source: string, lang: GrammarLanguage): string {
  if (lang !== "typescript" && lang !== "tsx" && lang !== "javascript" && lang !== "jsx") {
    return source;
  }
  let out = source;
  if (out.includes("<!--")) {
    out = out.replace(JS_REGEX_HTML_COMMENT_RE, (m) => m.replaceAll("<!--", ".!--"));
  }
  if (lang !== "typescript" && lang !== "tsx") return out;
  if (EXPORT_TYPE_STAR_HINT.test(out)) {
    out = out.replace(EXPORT_TYPE_STAR_RE, "$1$2    ");
  }
  if (out.includes("import(")) {
    out = out.replace(TS_IMPORT_TYPE_RE, (m) => `_ts_imp${"_".repeat(Math.max(1, m.length - 7))}`);
  }
  if (lang === "tsx" && out.includes("&")) {
    out = out.replace(TSX_ATTR_AMP_RE, (m) => (m.includes("&") ? m.replace(/&(?=[A-Za-z0-9_#])/g, " ") : m));
  }
  return out;
}

const JS_CALLABLE_PARENTS = new Set([
  "call_expression",
  "new_expression",
]);

function extractJsObjectMembers(objNode: SyntaxNode, source: string, depth = 0): ObjectMemberInput[] {
  if (depth > 3) return [];
  const items: ObjectMemberInput[] = [];
  for (const child of namedChildrenOf(objNode)) {
    if (items.length >= 256) break;
    if (child.type === "pair" || child.type === "property") {
      const keyNode = getChildByField(child, "key") ?? child.namedChild(0);
      const valNode = getChildByField(child, "value") ?? child.namedChild(1);
      if (!keyNode) continue;
      const rawKey = getNodeText(keyNode, source).replace(/^["'`]|["'`]$/g, "");
      if (!rawKey || !/^[\w$.-]+$/.test(rawKey)) continue;
      const children =
        valNode && valNode.type === "object"
          ? extractJsObjectMembers(valNode, source, depth + 1)
          : undefined;
      items.push({
        name: rawKey,
        startLine: keyNode.startPosition.row + 1,
        endLine: child.endPosition.row + 1,
        children: children?.length ? children : undefined,
      });
    } else if (child.type === "shorthand_property_identifier") {
      const name = getNodeText(child, source);
      if (name) {
        items.push({
          name,
          startLine: child.startPosition.row + 1,
          endLine: child.endPosition.row + 1,
        });
      }
    }
  }
  return items;
}

function isJsExported(node: SyntaxNode): boolean {
  let current: SyntaxNode | null = node.parent;
  while (current) {
    if (current.type === "export_statement") return true;
    if (
      current.type === "statement_block" ||
      current.type === "function_declaration" ||
      current.type === "class_declaration"
    ) {
      return false;
    }
    current = current.parent;
  }
  return false;
}

function hasChildToken(node: SyntaxNode, tokenType: string): boolean {
  for (const child of childrenOf(node)) {
    if (child.type === tokenType) return true;
  }
  return false;
}

function jsVisibility(node: SyntaxNode): string | undefined {
  for (const child of childrenOf(node)) {
    if (child.type === "accessibility_modifier") {
      return child.text;
    }
  }
  return undefined;
}

function normalizeTsReturnType(node: SyntaxNode | null, source: string): string | undefined {
  if (!node) return undefined;
  let text = getNodeText(node, source).replace(/^:\s*/, "").trim();
  const promiseMatch = /^(?:Promise|Array|ReadonlyArray)<\s*([A-Za-z_][\w$.]*)\s*>$/.exec(text);
  if (promiseMatch) text = promiseMatch[1]!;
  text = text.replace(/<.*>$/, "").replace(/\[\]$/, "").trim();
  const tail = text.split(".").pop()?.trim();
  if (!tail || BUILTIN_TYPE_NAMES.has(tail) || !/^[A-Za-z_$][\w$]*$/.test(tail)) return undefined;
  return tail;
}

function normalizeGoReturnType(node: SyntaxNode | null, source: string): string | undefined {
  if (!node) return undefined;
  let result: SyntaxNode | null = node;
  if (result.type === "parameter_list") {
    const first = findNamedChild(result, (c) => c.type === "parameter_declaration");
    if (!first) return undefined;
    result = getChildByField(first, "type") ?? first;
  }
  if (result.type === "pointer_type") {
    result =
      findNamedChild(
        result,
        (c) => c.type === "type_identifier" || c.type === "qualified_type" || c.type === "generic_type",
      ) ?? result;
  }
  const text = getNodeText(result, source)
    .trim()
    .replace(/^\*/, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/<[^>]*>/g, "");
  const last = text.split(".").pop()?.trim();
  if (!last || BUILTIN_TYPE_NAMES.has(last) || !/^[A-Za-z_]\w*$/.test(last)) return undefined;
  return last;
}

function extractGoReceiverType(node: SyntaxNode, source: string): string | undefined {
  const receiver = getChildByField(node, "receiver");
  if (!receiver) return undefined;
  const text = getNodeText(receiver, source);
  const match = /\(\s*(?:[A-Za-z_]\w*\s+)?\*?\s*([A-Za-z_]\w*)/.exec(text);
  return match?.[1];
}

function stripQuotes(text: string): string {
  return text.replace(/^["'`]|["'`]$/g, "");
}

function sfcScriptBlocks(source: string): Array<{ code: string; lang: GrammarLanguage; lineOffset: number }> {
  const blocks: Array<{ code: string; lang: GrammarLanguage; lineOffset: number }> = [];
  const scriptRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = scriptRe.exec(source)) !== null) {
    const attrs = m[1] ?? "";
    const code = m[2] ?? "";
    const prefix = source.slice(0, m.index + m[0].indexOf(">") + 1);
    const lineOffset = prefix.split("\n").length - 1;
    const isTs = /\blang\s*=\s*["']tsx?["']/i.test(attrs);
    const isTsx = /\blang\s*=\s*["']tsx["']/i.test(attrs);
    blocks.push({
      code,
      lang: isTsx ? "tsx" : isTs ? "typescript" : "javascript",
      lineOffset,
    });
  }
  return blocks;
}

function astroFrontmatter(source: string): { code: string; lang: GrammarLanguage; lineOffset: number } | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(source);
  if (!m) return null;
  return { code: m[1]!, lang: "typescript", lineOffset: 1 };
}

class ExtractorRunner {
  private readonly allocator = new NodeIdAllocator();
  private readonly nodes: CodeNode[] = [];
  private readonly edges: CodeEdge[] = [];
  private readonly unresolved: UnresolvedReference[] = [];
  private readonly objectMembers: ObjectMembersRecord[] = [];
  private readonly errors: ExtractionError[] = [];
  private readonly now = Date.now();
  private fileNodeId = "";

  constructor(
    private readonly filePath: string,
    private readonly source: string,
    private readonly language: SupportedLanguage,
    private readonly lineOffset = 0,
  ) {}

  private makeNode(
    kind: CodeNodeKind,
    name: string,
    qualifiedName: string,
    syntaxNode: SyntaxNode,
    extra: Partial<CodeNode> = {},
  ): CodeNode {
    const startLine = syntaxNode.startPosition.row + 1 + this.lineOffset;
    const endLine = syntaxNode.endPosition.row + 1 + this.lineOffset;
    const startColumn = syntaxNode.startPosition.column;
    const endColumn = syntaxNode.endPosition.column;
    const id = this.allocator.generate(this.filePath, kind, qualifiedName, startLine, startColumn);
    const node: CodeNode = {
      id,
      kind,
      name,
      qualifiedName,
      filePath: this.filePath,
      language: this.language,
      startLine,
      endLine,
      startColumn,
      endColumn,
      isExported: false,
      updatedAt: this.now,
      ...extra,
    };
    this.nodes.push(node);
    return node;
  }

  private addContains(parentId: string, childId: string): void {
    if (parentId === childId) return;
    this.edges.push({ source: parentId, target: childId, kind: "contains" });
  }

  private addRef(
    fromNodeId: string,
    referenceName: string,
    referenceKind: CodeEdge["kind"],
    syntaxNode: SyntaxNode,
    candidates?: string[],
  ): void {
    if (!referenceName) return;
    this.unresolved.push({
      fromNodeId,
      referenceName,
      referenceKind,
      line: syntaxNode.startPosition.row + 1 + this.lineOffset,
      column: syntaxNode.startPosition.column,
      candidates,
      filePath: this.filePath,
      language: this.language,
      status: "pending",
    });
  }

  private initFileNode(root: SyntaxNode): void {
    const endLine = Math.max(1, this.source.split("\n").length);
    const fileNode: CodeNode = {
      id: this.allocator.generate(this.filePath, "file", this.filePath, 1, 0),
      kind: "file",
      name: posix.basename(this.filePath),
      qualifiedName: this.filePath,
      filePath: this.filePath,
      language: this.language,
      startLine: 1,
      endLine: root.endPosition.row + 1 + this.lineOffset || endLine,
      startColumn: 0,
      endColumn: root.endPosition.column,
      isExported: false,
      updatedAt: this.now,
    };
    this.nodes.push(fileNode);
    this.fileNodeId = fileNode.id;
  }

  runGrammar(tree: Tree, grammarLang: GrammarLanguage, createFileNode = true): void {
    const root = tree.rootNode;
    if (createFileNode) {
      this.initFileNode(root);
    } else if (!this.fileNodeId) {
      this.fileNodeId = this.allocator.generate(this.filePath, "file", this.filePath, 1, 0);
    }

    if (root.hasError) {
      this.errors.push({
        message: `${this.filePath}: partial ${grammarLang} syntax parse`,
        filePath: this.filePath,
        severity: "warning",
        code: "syntax_error",
      });
    }

    if (
      grammarLang === "typescript" ||
      grammarLang === "tsx" ||
      grammarLang === "javascript" ||
      grammarLang === "jsx"
    ) {
      this.extractTsJs(root);
    } else if (grammarLang === "go") {
      this.extractGo(root);
    } else if (grammarLang === "python") {
      this.extractPython(root);
    } else if (grammarLang === "rust") {
      extractRustSource(
        {
          filePath: this.filePath,
          source: this.source,
          fileNodeId: this.fileNodeId,
          makeNode: (kind, name, qualifiedName, syntaxNode, extra) =>
            this.makeNode(kind, name, qualifiedName, syntaxNode, extra),
          addContains: (parentId, childId) => this.addContains(parentId, childId),
          addRef: (fromNodeId, referenceName, referenceKind, syntaxNode, candidates) =>
            this.addRef(fromNodeId, referenceName, referenceKind, syntaxNode, candidates),
        },
        root,
      );
    } else {
      this.extractGeneric(root, grammarLang);
    }
  }

  // =========================================================================
  // TypeScript / TSX / JavaScript / JSX
  // =========================================================================

  private extractTsJs(root: SyntaxNode): void {
    const localImportedNames = new Map<string, ImportBindingSpec>();
    const topLevelDeclaredNames = new Set<string>();
    const defaultReExports: string[] = [];

    const preCollectTopDeclared = (node: SyntaxNode) => {
      for (const child of namedChildrenOf(node)) {
        if (child.type === "export_statement") {
          preCollectTopDeclared(child);
        } else if (
          child.type === "function_declaration" ||
          child.type === "generator_function_declaration" ||
          child.type === "class_declaration" ||
          child.type === "abstract_class_declaration"
        ) {
          const nn = getChildByField(child, "name");
          if (nn) topLevelDeclaredNames.add(getNodeText(nn, this.source));
        } else if (child.type === "lexical_declaration" || child.type === "variable_declaration") {
          for (const decl of namedChildrenOf(child)) {
            if (decl.type === "variable_declarator") {
              const nn = getChildByField(decl, "name");
              if (nn?.type === "identifier") topLevelDeclaredNames.add(getNodeText(nn, this.source));
            }
          }
        }
      }
    };
    preCollectTopDeclared(root);

    const collectTypeRefs = (typeNode: SyntaxNode | null, scopeId: string, typeParams: Set<string>) => {
      if (!typeNode) return;
      const walkType = (n: SyntaxNode) => {
        if (n.type === "type_identifier") {
          const name = getNodeText(n, this.source);
          if (name && !BUILTIN_TYPE_NAMES.has(name) && !typeParams.has(name)) {
            const imp = localImportedNames.get(name);
            const cands = imp ? [JSON.stringify({ importBinding: imp })] : undefined;
            this.addRef(scopeId, name, "references", n, cands);
          }
          return;
        }
        if (n.type === "nested_type_identifier" || n.type === "member_expression") {
          const full = getNodeText(n, this.source);
          const impTypeMatch = full.match(
            /^import\(\s*(?:"([^"\n]+)"|'([^'\n]+)')\s*\)\.([A-Za-z_$][\w$.]*)$/,
          );
          if (impTypeMatch) {
            const modSpec = (impTypeMatch[1] ?? impTypeMatch[2] ?? "").trim();
            const memberPath = impTypeMatch[3]!;
            const tailMember = memberPath.split(".").pop() ?? memberPath;
            if (modSpec) {
              this.addRef(this.fileNodeId, modSpec, "imports", n, [
                JSON.stringify({ importStatement: { moduleSpecifier: modSpec, isTypeOnly: true, bindings: [] } }),
              ]);
              const impBinding: ImportBindingSpec = {
                localName: tailMember,
                importedName: tailMember,
                moduleSpecifier: modSpec,
                isDefault: false,
                isNamespace: false,
                isTypeOnly: true,
                line: n.startPosition.row + 1,
              };
              this.addRef(scopeId, tailMember, "references", n, [JSON.stringify({ importBinding: impBinding })]);
            }
            return;
          }
          const first = full.split(".")[0] ?? "";
          if (first && !BUILTIN_TYPE_NAMES.has(first) && !typeParams.has(first)) {
            const imp = localImportedNames.get(first);
            const cands = imp ? [JSON.stringify({ importBinding: imp })] : undefined;
            this.addRef(scopeId, full, "references", n, cands);
          }
          return;
        }
        for (const child of namedChildrenOf(n)) walkType(child);
      };
      walkType(typeNode);
    };

    const collectJsPatternNames = (paramNode: SyntaxNode | null, out: Set<string>): void => {
      if (!paramNode) return;
      if (paramNode.type === "identifier") {
        out.add(getNodeText(paramNode, this.source));
        return;
      }
      for (const child of namedChildrenOf(paramNode)) {
        if (child.type !== "type_annotation") collectJsPatternNames(child, out);
      }
    };

    const collectJsParamTypes = (
      paramsNode: SyntaxNode | null,
      scope: Set<string>,
      localTypes: Map<string, string>,
    ): void => {
      if (!paramsNode) return;
      for (const param of namedChildrenOf(paramsNode)) {
        if (param.type === "required_parameter" || param.type === "optional_parameter") {
          const pat = getChildByField(param, "pattern") ?? findNamedChild(param, (c) => c.type === "identifier");
          const tNode = getChildByField(param, "type");
          if (pat) collectJsPatternNames(pat, scope);
          if (pat?.type === "identifier" && tNode) {
            const norm = normalizeTsReturnType(tNode, this.source);
            if (norm) localTypes.set(getNodeText(pat, this.source), norm);
          }
        } else {
          collectJsPatternNames(param, scope);
        }
      }
    };

    const walkBodyRefs = (
      bodyNode: SyntaxNode,
      scopeId: string,
      localScope: Set<string>,
      localTypes: Map<string, string> = new Map(),
    ) => {
      const visitExpr = (n: SyntaxNode, insideCallee = false) => {
        if (n.type === "function_declaration" || n.type === "class_declaration") {
          return;
        }
        if (n.type === "arrow_function" || n.type === "function_expression" || n.type === "generator_function") {
          const innerScope = new Set(localScope);
          const innerTypes = new Map(localTypes);
          const fnParams = getChildByField(n, "parameters") ?? getChildByField(n, "parameter");
          const fnRet = getChildByField(n, "return_type");
          collectJsParamTypes(fnParams, innerScope, innerTypes);
          collectTypeRefs(fnParams, scopeId, new Set());
          collectTypeRefs(fnRet, scopeId, new Set());
          const body = getChildByField(n, "body");
          if (body) walkBodyRefs(body, scopeId, innerScope, innerTypes);
          return;
        }
        if (n.type === "variable_declarator") {
          const nameNode = getChildByField(n, "name");
          const typeNode = getChildByField(n, "type");
          const valNode = getChildByField(n, "value");
          if (nameNode) collectJsPatternNames(nameNode, localScope);
          if (typeNode) collectTypeRefs(typeNode, scopeId, new Set());
          if (nameNode?.type === "identifier") {
            let inferredType = normalizeTsReturnType(typeNode, this.source);
            if (!inferredType && valNode?.type === "new_expression") {
              const ctor = getChildByField(valNode, "constructor") ?? valNode.namedChild(0);
              if (ctor) {
                const rawCtor = getNodeText(ctor, this.source).replace(/<.*$/, "").trim();
                const tail = rawCtor.split(".").pop()?.trim();
                if (tail && !BUILTIN_TYPE_NAMES.has(tail) && /^[A-Za-z_$][\w$]*$/.test(tail)) {
                  inferredType = tail;
                }
              }
            }
            if (inferredType) localTypes.set(getNodeText(nameNode, this.source), inferredType);
          }
          if (valNode) visitExpr(valNode, false);
          return;
        }
        if (n.type === "call_expression" || n.type === "new_expression") {
          const isNew = n.type === "new_expression";
          const fnNode = getChildByField(n, "function") ?? getChildByField(n, "constructor") ?? n.namedChild(0);
          const argsNode = getChildByField(n, "arguments");
          const typeArgsNode = getChildByField(n, "type_arguments");
          if (typeArgsNode) collectTypeRefs(typeArgsNode, scopeId, new Set());
          if (fnNode) {
            if (fnNode.type === "import") {
              const firstArg = argsNode?.namedChild(0);
              if (firstArg && (firstArg.type === "string" || firstArg.type === "template_string")) {
                const spec = stripQuotes(getNodeText(firstArg, this.source));
                if (spec) this.addRef(scopeId, spec, "imports", n);
              }
            } else {
              const fnText = getNodeText(fnNode, this.source);
              if (fnText === "require" && argsNode?.namedChild(0)?.type === "string") {
                const spec = stripQuotes(getNodeText(argsNode.namedChild(0)!, this.source));
                if (spec) this.addRef(scopeId, spec, "imports", n);
              } else if (fnNode.type === "identifier") {
                const name = fnText;
                if (!localScope.has(name)) {
                  const imp = localImportedNames.get(name);
                  this.addRef(
                    scopeId,
                    name,
                    isNew ? "instantiates" : "calls",
                    fnNode,
                    imp ? [JSON.stringify({ importBinding: imp })] : undefined,
                  );
                }
              } else if (fnNode.type === "member_expression") {
                const obj = getChildByField(fnNode, "object");
                const prop = getChildByField(fnNode, "property");
                const objName = obj ? getNodeText(obj, this.source) : "";
                const propName = prop ? getNodeText(prop, this.source) : "";
                if (objName && propName) {
                  const rootIdent = objName.split(".")[0] ?? objName;
                  const recvType = obj?.type === "identifier" ? localTypes.get(rootIdent) : undefined;
                  const imp =
                    !localScope.has(rootIdent)
                      ? localImportedNames.get(rootIdent)
                      : recvType
                        ? localImportedNames.get(recvType)
                        : undefined;
                  const hintObj: Record<string, unknown> = {};
                  if (imp) hintObj.importBinding = imp;
                  if (recvType) hintObj.receiverType = recvType;
                  const cands = Object.keys(hintObj).length > 0 ? [JSON.stringify(hintObj)] : undefined;
                  this.addRef(
                    scopeId,
                    `${objName}.${propName}`,
                    isNew ? "instantiates" : "calls",
                    prop ?? fnNode,
                    cands,
                  );
                }
              } else {
                visitExpr(fnNode, true);
              }
            }
          }
          if (argsNode) {
            for (const arg of namedChildrenOf(argsNode)) visitExpr(arg, false);
          }
          return;
        }
        if (n.type === "jsx_opening_element" || n.type === "jsx_self_closing_element") {
          const tagNode = getChildByField(n, "name");
          if (tagNode) {
            const tagName = getNodeText(tagNode, this.source);
            const firstPart = tagName.split(".")[0] ?? tagName;
            if (/^[A-Z]/.test(firstPart) && !localScope.has(firstPart)) {
              const imp = localImportedNames.get(firstPart);
              this.addRef(
                scopeId,
                tagName,
                "calls",
                tagNode,
                imp ? [JSON.stringify({ importBinding: imp })] : undefined,
              );
            }
          }
          for (const child of namedChildrenOf(n)) {
            if (child !== tagNode) visitExpr(child, false);
          }
          return;
        }
        if (n.type === "identifier" && !insideCallee) {
          const parentType = n.parent?.type ?? "";
          if (
            parentType !== "property_identifier" &&
            parentType !== "shorthand_property_identifier" &&
            parentType !== "type_annotation" &&
            parentType !== "method_definition" &&
            parentType !== "function_declaration"
          ) {
            const name = getNodeText(n, this.source);
            if (!localScope.has(name)) {
              const imp = localImportedNames.get(name);
              if (imp) {
                this.addRef(scopeId, name, "references", n, [JSON.stringify({ importBinding: imp })]);
              } else if (topLevelDeclaredNames.has(name)) {
                this.addRef(scopeId, name, "references", n);
              }
            }
          }
        }
        if (
          n.type === "type_annotation" ||
          n.type === "type_arguments" ||
          n.type === "as_expression" ||
          n.type === "satisfies_expression"
        ) {
          collectTypeRefs(n, scopeId, new Set());
        }
        for (const child of namedChildrenOf(n)) visitExpr(child, false);
      };
      visitExpr(bodyNode);
    };

    const handleImportStatement = (node: SyntaxNode) => {
      const sourceNode = getChildByField(node, "source");
      if (!sourceNode) return;
      const spec = stripQuotes(getNodeText(sourceNode, this.source));
      if (!spec) return;
      const stmtText = getNodeText(node, this.source).trim();
      const stmtTypeOnly = /\bimport\s+type\b/.test(stmtText);
      const bindings: ImportBindingSpec[] = [];
      const line = node.startPosition.row + 1 + this.lineOffset;

      const clause = findNamedChild(node, (c) => c.type === "import_clause");
      if (clause) {
        for (const child of namedChildrenOf(clause)) {
          if (child.type === "identifier") {
            const localName = getNodeText(child, this.source);
            const b: ImportBindingSpec = {
              localName,
              importedName: "default",
              moduleSpecifier: spec,
              isDefault: true,
              isNamespace: false,
              isTypeOnly: stmtTypeOnly,
              line,
            };
            bindings.push(b);
            localImportedNames.set(localName, b);
          } else if (child.type === "namespace_import") {
            const ident = findNamedChild(child, (x) => x.type === "identifier");
            if (ident) {
              const localName = getNodeText(ident, this.source);
              const b: ImportBindingSpec = {
                localName,
                importedName: "*",
                moduleSpecifier: spec,
                isDefault: false,
                isNamespace: true,
                isTypeOnly: stmtTypeOnly,
                line,
              };
              bindings.push(b);
              localImportedNames.set(localName, b);
            }
          } else if (child.type === "named_imports") {
            for (const item of namedChildrenOf(child)) {
              if (item.type !== "import_specifier") continue;
              const nameNode = getChildByField(item, "name");
              const aliasNode = getChildByField(item, "alias");
              if (!nameNode) continue;
              const importedName = getNodeText(nameNode, this.source);
              const localName = aliasNode ? getNodeText(aliasNode, this.source) : importedName;
              const specTypeOnly = stmtTypeOnly || /^\s*type\b/.test(getNodeText(item, this.source));
              const b: ImportBindingSpec = {
                localName,
                importedName,
                moduleSpecifier: spec,
                isDefault: false,
                isNamespace: false,
                isTypeOnly: specTypeOnly,
                line,
              };
              bindings.push(b);
              localImportedNames.set(localName, b);
            }
          }
        }
      }
      const allTypeOnly =
        stmtTypeOnly || (bindings.length > 0 && bindings.every((b) => b.isTypeOnly));
      this.addRef(this.fileNodeId, spec, "imports", node, [
        JSON.stringify({ importStatement: { moduleSpecifier: spec, isTypeOnly: allTypeOnly, bindings } }),
      ]);
    };

    const handleExportStatement = (node: SyntaxNode) => {
      const sourceNode = getChildByField(node, "source");
      if (sourceNode) {
        const spec = stripQuotes(getNodeText(sourceNode, this.source));
        const text = getNodeText(node, this.source);
        const isStar = /\*/.test(text);
        const isTypeOnly = /^\s*export\s+type\b/.test(text);
        const names: Array<{ exportedName: string; localName: string }> = [];
        const clause = findNamedChild(node, (c) => c.type === "export_clause");
        if (clause) {
          for (const item of namedChildrenOf(clause)) {
            if (item.type !== "export_specifier") continue;
            const origNode = getChildByField(item, "name");
            const aliasNode = getChildByField(item, "alias");
            if (!origNode) continue;
            const localName = getNodeText(origNode, this.source);
            const exportedName = aliasNode ? getNodeText(aliasNode, this.source) : localName;
            names.push({ exportedName, localName });
          }
        }
        const reExport: ReExportSpec = {
          moduleSpecifier: spec,
          names,
          isStar,
          isTypeOnly,
          line: node.startPosition.row + 1 + this.lineOffset,
        };
        this.addRef(this.fileNodeId, spec, "exports", node, [JSON.stringify({ reExport })]);
        return;
      }
      const localClause = findNamedChild(node, (c) => c.type === "export_clause");
      if (localClause) {
        const stmtText = getNodeText(node, this.source);
        const stmtIsTypeOnly = /^\s*export\s+type\b/.test(stmtText);
        const groupedByMod = new Map<
          string,
          { names: Array<{ exportedName: string; localName: string }>; allTypeOnly: boolean }
        >();
        for (const item of namedChildrenOf(localClause)) {
          if (item.type !== "export_specifier") continue;
          const origNode = getChildByField(item, "name");
          const aliasNode = getChildByField(item, "alias");
          if (!origNode) continue;
          const localName = getNodeText(origNode, this.source);
          const exportedName = aliasNode ? getNodeText(aliasNode, this.source) : localName;
          if (!localName) continue;
          defaultReExports.push(localName);
          const imp = localImportedNames.get(localName);
          if (imp) {
            if (!imp.isNamespace) {
              this.addRef(this.fileNodeId, localName, "references", origNode, [
                JSON.stringify({ importBinding: imp }),
              ]);
            }
            const grp = groupedByMod.get(imp.moduleSpecifier) ?? { names: [], allTypeOnly: true };
            grp.names.push({ exportedName, localName: imp.importedName });
            grp.allTypeOnly = grp.allTypeOnly && (stmtIsTypeOnly || imp.isTypeOnly);
            groupedByMod.set(imp.moduleSpecifier, grp);
          }
        }
        for (const [spec, grp] of groupedByMod) {
          const reExport: ReExportSpec = {
            moduleSpecifier: spec,
            names: grp.names,
            isStar: false,
            isTypeOnly: grp.allTypeOnly,
            line: node.startPosition.row + 1 + this.lineOffset,
          };
          this.addRef(this.fileNodeId, spec, "exports", node, [JSON.stringify({ reExport })]);
        }
        return;
      }
      if (/^\s*export\s+default\b/.test(getNodeText(node, this.source))) {
        const ident = findNamedChild(node, (c) => c.type === "identifier");
        if (ident) defaultReExports.push(getNodeText(ident, this.source));
      }
    };

    const visitTop = (node: SyntaxNode, parentId: string, scopePrefix: string) => {
      for (const child of namedChildrenOf(node)) {
        switch (child.type) {
          case "import_statement": {
            handleImportStatement(child);
            break;
          }
          case "export_statement": {
            handleExportStatement(child);
            visitTop(child, parentId, scopePrefix);
            break;
          }
          case "function_declaration":
          case "generator_function_declaration": {
            const nameNode = getChildByField(child, "name");
            const name = nameNode ? getNodeText(nameNode, this.source) : "<anonymous>";
            const qName = scopePrefix ? `${scopePrefix}.${name}` : name;
            const params = getChildByField(child, "parameters");
            const retNode = getChildByField(child, "return_type");
            let sig = params ? getNodeText(params, this.source) : undefined;
            if (sig && retNode) sig += `: ${getNodeText(retNode, this.source).replace(/^:\s*/, "")}`;
            const fnNode = this.makeNode("function", name, qName, child, {
              signature: sig ? sliceUnits(sig, 200) : undefined,
              returnType: normalizeTsReturnType(retNode, this.source),
              isExported: isJsExported(child),
              isAsync: hasChildToken(child, "async"),
              docstring: getPrecedingDocstring(child, this.source),
            });
            this.addContains(parentId, fnNode.id);
            const localScope = new Set<string>();
            const localTypes = new Map<string, string>();
            collectJsParamTypes(params, localScope, localTypes);
            collectTypeRefs(params, fnNode.id, new Set());
            collectTypeRefs(retNode, fnNode.id, new Set());
            const body = getChildByField(child, "body");
            if (body) walkBodyRefs(body, fnNode.id, localScope, localTypes);
            break;
          }
          case "class_declaration":
          case "abstract_class_declaration": {
            const nameNode = getChildByField(child, "name");
            const name = nameNode ? getNodeText(nameNode, this.source) : "<anonymous>";
            const qName = scopePrefix ? `${scopePrefix}.${name}` : name;
            const clsNode = this.makeNode("class", name, qName, child, {
              isExported: isJsExported(child),
              isAbstract: child.type === "abstract_class_declaration" || hasChildToken(child, "abstract"),
              docstring: getPrecedingDocstring(child, this.source),
            });
            this.addContains(parentId, clsNode.id);
            const heritage = findNamedChild(child, (c) => c.type === "class_heritage");
            if (heritage) {
              for (const hChild of namedChildrenOf(heritage)) {
                const kind = hChild.type === "implements_clause" ? "implements" : "extends";
                for (const typeItem of namedChildrenOf(hChild)) {
                  if (typeItem.type === "type_arguments") {
                    collectTypeRefs(typeItem, clsNode.id, new Set());
                    continue;
                  }
                  const typeName = getNodeText(typeItem, this.source).replace(/<[\s\S]*$/, "").trim();
                  if (typeName && !typeName.startsWith("<") && !BUILTIN_TYPE_NAMES.has(typeName)) {
                    const imp = localImportedNames.get(typeName.split(".")[0] ?? typeName);
                    this.addRef(
                      clsNode.id,
                      typeName,
                      kind,
                      typeItem,
                      imp ? [JSON.stringify({ importBinding: imp })] : undefined,
                    );
                  }
                }
              }
            }
            const body = getChildByField(child, "body");
            if (body) {
              for (const member of namedChildrenOf(body)) {
                if (member.type === "method_definition") {
                  const mNameNode = getChildByField(member, "name");
                  const mName = mNameNode ? getNodeText(mNameNode, this.source) : "<anonymous>";
                  const mParams = getChildByField(member, "parameters");
                  const mRet = getChildByField(member, "return_type");
                  const mNode = this.makeNode("method", mName, `${qName}.${mName}`, member, {
                    signature: mParams ? sliceUnits(getNodeText(mParams, this.source), 200) : undefined,
                    returnType: normalizeTsReturnType(mRet, this.source),
                    visibility: jsVisibility(member),
                    isExported: clsNode.isExported,
                    isAsync: hasChildToken(member, "async"),
                    isStatic: hasChildToken(member, "static"),
                    docstring: getPrecedingDocstring(member, this.source),
                  });
                  this.addContains(clsNode.id, mNode.id);
                  const localScope = new Set<string>();
                  const localTypes = new Map<string, string>();
                  collectJsParamTypes(mParams, localScope, localTypes);
                  collectTypeRefs(mParams, mNode.id, new Set());
                  collectTypeRefs(mRet, mNode.id, new Set());
                  const mBody = getChildByField(member, "body");
                  if (mBody) walkBodyRefs(mBody, mNode.id, localScope, localTypes);
                } else if (
                  member.type === "public_field_definition" ||
                  member.type === "field_definition"
                ) {
                  const fNameNode = getChildByField(member, "name") ?? getChildByField(member, "property");
                  if (!fNameNode) continue;
                  const fName = getNodeText(fNameNode, this.source);
                  const fnInit = findNamedChild(
                    member,
                    (c) => c.type === "arrow_function" || c.type === "function_expression",
                  );
                  const kind: CodeNodeKind = fnInit ? "method" : "property";
                  const fNode = this.makeNode(kind, fName, `${qName}.${fName}`, member, {
                    visibility: jsVisibility(member),
                    isExported: clsNode.isExported,
                    isStatic: hasChildToken(member, "static"),
                    docstring: getPrecedingDocstring(member, this.source),
                  });
                  this.addContains(clsNode.id, fNode.id);
                  if (fnInit) {
                    const fBody = getChildByField(fnInit, "body");
                    const fParams = getChildByField(fnInit, "parameters");
                    const localScope = new Set<string>();
                    const localTypes = new Map<string, string>();
                    collectJsParamTypes(fParams, localScope, localTypes);
                    if (fBody) walkBodyRefs(fBody, fNode.id, localScope, localTypes);
                  }
                }
              }
            }
            break;
          }
          case "interface_declaration":
          case "type_alias_declaration":
          case "enum_declaration": {
            const nameNode = getChildByField(child, "name");
            if (!nameNode) break;
            const name = getNodeText(nameNode, this.source);
            const qName = scopePrefix ? `${scopePrefix}.${name}` : name;
            const kind: CodeNodeKind =
              child.type === "interface_declaration"
                ? "interface"
                : child.type === "enum_declaration"
                  ? "enum"
                  : "type_alias";
            const tNode = this.makeNode(kind, name, qName, child, {
              isExported: isJsExported(child),
              docstring: getPrecedingDocstring(child, this.source),
            });
            this.addContains(parentId, tNode.id);
            collectTypeRefs(child, tNode.id, new Set([name]));
            break;
          }
          case "lexical_declaration":
          case "variable_declaration": {
            const isConst = child.type === "lexical_declaration" && hasChildToken(child, "const");
            const exported = isJsExported(child);
            for (const decl of namedChildrenOf(child)) {
              if (decl.type !== "variable_declarator") continue;
              const nameNode = getChildByField(decl, "name");
              if (!nameNode || nameNode.type !== "identifier") continue;
              const name = getNodeText(nameNode, this.source);
              const qName = scopePrefix ? `${scopePrefix}.${name}` : name;
              const init = getChildByField(decl, "value");
              if (
                init &&
                (init.type === "arrow_function" ||
                  init.type === "function_expression" ||
                  init.type === "generator_function")
              ) {
                const params = getChildByField(init, "parameters") ?? getChildByField(init, "parameter");
                const retNode = getChildByField(init, "return_type");
                let sig = params ? getNodeText(params, this.source) : undefined;
                if (sig && retNode) sig += `: ${getNodeText(retNode, this.source).replace(/^:\s*/, "")}`;
                const fnNode = this.makeNode("function", name, qName, decl, {
                  signature: sig ? sliceUnits(sig, 200) : undefined,
                  returnType: normalizeTsReturnType(retNode, this.source),
                  isExported: exported,
                  isAsync: hasChildToken(init, "async"),
                  docstring: getPrecedingDocstring(decl, this.source),
                });
                this.addContains(parentId, fnNode.id);
                const localScope = new Set<string>();
                const localTypes = new Map<string, string>();
                collectJsParamTypes(params, localScope, localTypes);
                collectTypeRefs(params, fnNode.id, new Set());
                collectTypeRefs(retNode, fnNode.id, new Set());
                const body = getChildByField(init, "body");
                if (body) walkBodyRefs(body, fnNode.id, localScope, localTypes);
              } else {
                const vNode = this.makeNode(isConst ? "constant" : "variable", name, qName, decl, {
                  signature: init ? initSignature(getNodeText(init, this.source)) : undefined,
                  isExported: exported,
                  docstring: getPrecedingDocstring(decl, this.source),
                });
                this.addContains(parentId, vNode.id);
                if (init?.type === "object") {
                  const members = extractJsObjectMembers(init, this.source);
                  const payload = buildObjectMembersPayload(members);
                  if (payload) {
                    this.objectMembers.push({ owner: vNode.id, ...payload });
                  }
                }
                if (init) {
                  walkBodyRefs(init, vNode.id, new Set(), new Map());
                }
              }
            }
            break;
          }
          default: {
            // Top-level statements / expressions (e.g. `App()`, `require(...)`)
            if (JS_CALLABLE_PARENTS.has(child.type) || child.type === "expression_statement") {
              walkBodyRefs(child, parentId, new Set());
            } else {
              visitTop(child, parentId, scopePrefix);
            }
            break;
          }
        }
      }
    };

    visitTop(root, this.fileNodeId, "");

    for (const defName of defaultReExports) {
      const target = this.nodes.find((n) => n.name === defName && n.filePath === this.filePath);
      if (target) target.isExported = true;
    }
  }

  // =========================================================================
  // Go
  // =========================================================================

  private extractGo(root: SyntaxNode): void {
    let packageName = "main";
    const pkgAliases = new Map<string, string>(); // local alias -> full import path

    const pkgClause = findNamedChild(root, (c) => c.type === "package_clause");
    if (pkgClause) {
      const pkgId = findNamedChild(pkgClause, (c) => c.type === "package_identifier");
      if (pkgId) packageName = getNodeText(pkgId, this.source);
    }
    const fileNode = this.nodes.find((n) => n.id === this.fileNodeId);
    if (fileNode) fileNode.signature = `package ${packageName}`;

    const collectGoVars = (
      node: SyntaxNode,
      localTypes: Map<string, string>,
      localInits: Map<string, string>,
      localScope: Set<string>,
    ) => {
      for (const child of namedChildrenOf(node)) {
        if (child.type === "parameter_declaration" || child.type === "variadic_parameter_declaration") {
          const typeNode = getChildByField(child, "type");
          const norm = normalizeGoReturnType(typeNode, this.source);
          for (const sub of namedChildrenOf(child)) {
            if (sub.type === "identifier") {
              const ident = getNodeText(sub, this.source);
              localScope.add(ident);
              if (norm) localTypes.set(ident, norm);
            }
          }
        }
      }
    };

    const unwrapGoExpr = (node: SyntaxNode | null): SyntaxNode | null => {
      let cur = node;
      while (cur && (cur.type === "unary_expression" || cur.type === "parenthesized_expression")) {
        cur = getChildByField(cur, "operand") ?? cur.namedChild(0);
      }
      return cur;
    };

    const collectGoTypeRefs = (typeNode: SyntaxNode | null, scopeId: string) => {
      if (!typeNode) return;
      const walkT = (n: SyntaxNode) => {
        if (n.type === "type_identifier") {
          const tName = getNodeText(n, this.source);
          if (tName && !BUILTIN_TYPE_NAMES.has(tName)) {
            this.addRef(scopeId, tName, "references", n, [JSON.stringify({ goPackage: packageName })]);
          }
          return;
        }
        if (n.type === "qualified_type") {
          const pkg = getChildByField(n, "package");
          const name = getChildByField(n, "name");
          if (pkg && name) {
            const pkgAlias = getNodeText(pkg, this.source);
            const typeName = getNodeText(name, this.source);
            this.addRef(scopeId, `${pkgAlias}.${typeName}`, "references", name, [
              JSON.stringify({ goPackage: packageName, goImportPath: pkgAliases.get(pkgAlias) }),
            ]);
          }
          return;
        }
        for (const sub of namedChildrenOf(n)) walkT(sub);
      };
      walkT(typeNode);
    };

    const walkGoBody = (
      body: SyntaxNode,
      scopeId: string,
      localTypes: Map<string, string>,
      localInits: Map<string, string>,
      localScope: Set<string>,
    ) => {
      const recordSelectorRef = (selNode: SyntaxNode, refKind: "calls" | "references", asValueArg: boolean) => {
        const operand = getChildByField(selNode, "operand");
        const field = getChildByField(selNode, "field");
        const opName = operand ? getNodeText(operand, this.source) : "";
        const fieldName = field ? getNodeText(field, this.source) : "";
        if (!opName || !fieldName) return;
        const importPath = pkgAliases.get(opName);
        const knownType = localTypes.get(opName);
        const initCall = localInits.get(opName);
        if (asValueArg && !importPath && !knownType && !initCall && !/^[A-Z]/.test(fieldName)) {
          return;
        }
        const initAlias = initCall?.includes(".") ? initCall.split(".")[0] : undefined;
        const initImportPath = initAlias ? pkgAliases.get(initAlias) : undefined;
        this.addRef(scopeId, `${opName}.${fieldName}`, refKind, field ?? selNode, [
          JSON.stringify({
            goPackage: packageName,
            goImportPath: importPath,
            goInitImportPath: initImportPath,
            receiverType: knownType,
            initCallee: initCall,
          }),
        ]);
      };

      const visitValueExpr = (expr: SyntaxNode) => {
        const unwrapped = expr.type === "unary_expression" ? getChildByField(expr, "operand") ?? expr : expr;
        if (unwrapped.type === "identifier") {
          const name = getNodeText(unwrapped, this.source);
          if (
            !localScope.has(name) &&
            !GO_BUILTIN_VALUE_NAMES.has(name) &&
            !BUILTIN_TYPE_NAMES.has(name) &&
            /^[A-Za-z_]\w*$/.test(name)
          ) {
            this.addRef(scopeId, name, "references", unwrapped, [
              JSON.stringify({ goPackage: packageName }),
            ]);
          }
          return;
        }
        if (unwrapped.type === "selector_expression") {
          recordSelectorRef(unwrapped, "references", true);
          return;
        }
        visit(expr);
      };

      const visit = (n: SyntaxNode) => {
        if (n.type === "func_literal") {
          const innerTypes = new Map(localTypes);
          const innerInits = new Map(localInits);
          const innerScope = new Set(localScope);
          const fParams = getChildByField(n, "parameters");
          if (fParams) collectGoVars(fParams, innerTypes, innerInits, innerScope);
          const fBody = getChildByField(n, "body");
          if (fBody) walkGoBody(fBody, scopeId, innerTypes, innerInits, innerScope);
          return;
        }
        if (n.type === "range_clause") {
          const left = getChildByField(n, "left");
          if (left) {
            for (const c of namedChildrenOf(left)) {
              if (c.type === "identifier") localScope.add(getNodeText(c, this.source));
            }
          }
        }
        if (n.type === "short_var_declaration" || n.type === "assignment_statement") {
          const left = getChildByField(n, "left");
          const right = getChildByField(n, "right");
          const lhsIdents = left
            ? [...namedChildrenOf(left)].filter((c) => c.type === "identifier")
            : [];
          const rhsExprs = right ? [...namedChildrenOf(right)] : [];
          for (let i = 0; i < lhsIdents.length; i++) {
            const varName = getNodeText(lhsIdents[i]!, this.source);
            localScope.add(varName);
            const rhs = unwrapGoExpr(rhsExprs[i] ?? null);
            if (!rhs) continue;
            if (rhs.type === "composite_literal") {
              const typeNode = getChildByField(rhs, "type");
              const tName = normalizeGoReturnType(typeNode, this.source);
              if (tName) localTypes.set(varName, tName);
            } else if (rhs.type === "call_expression") {
              const fn = getChildByField(rhs, "function");
              if (fn) localInits.set(varName, getNodeText(fn, this.source));
            } else if (rhs.type === "identifier" || rhs.type === "selector_expression") {
              visitValueExpr(rhs);
            }
          }
        } else if (n.type === "var_spec") {
          const nameNode = getChildByField(n, "name");
          const typeNode = getChildByField(n, "type");
          const valNode = unwrapGoExpr(getChildByField(n, "value"));
          if (nameNode) {
            const varName = getNodeText(nameNode, this.source);
            localScope.add(varName);
            const tName = normalizeGoReturnType(typeNode, this.source);
            if (tName) localTypes.set(varName, tName);
            else if (valNode?.type === "composite_literal") {
              const cType = normalizeGoReturnType(getChildByField(valNode, "type"), this.source);
              if (cType) localTypes.set(varName, cType);
            } else if (valNode?.type === "call_expression") {
              const fn = getChildByField(valNode, "function");
              if (fn) localInits.set(varName, getNodeText(fn, this.source));
            }
          }
        } else if (n.type === "keyed_element") {
          const valExpr = n.namedChild(1);
          if (valExpr && (valExpr.type === "identifier" || valExpr.type === "selector_expression")) {
            visitValueExpr(valExpr);
          }
        } else if (n.type === "call_expression") {
          const fnNode = getChildByField(n, "function");
          const argsNode = getChildByField(n, "arguments");
          const typeArgsNode = getChildByField(n, "type_arguments");
          if (typeArgsNode) collectGoTypeRefs(typeArgsNode, scopeId);
          if (fnNode) {
            if (fnNode.type === "identifier") {
              const name = getNodeText(fnNode, this.source);
              this.addRef(scopeId, name, "calls", fnNode, [
                JSON.stringify({ goPackage: packageName }),
              ]);
            } else if (fnNode.type === "selector_expression") {
              recordSelectorRef(fnNode, "calls", false);
            } else if (fnNode.type === "call_expression" || fnNode.type === "func_literal") {
              visit(fnNode);
            }
          }
          if (argsNode) {
            for (const arg of namedChildrenOf(argsNode)) {
              if (arg.type === "identifier" || arg.type === "selector_expression" || arg.type === "unary_expression") {
                visitValueExpr(arg);
              } else {
                visit(arg);
              }
            }
          }
          return;
        } else if (n.type === "type_identifier") {
          const tName = getNodeText(n, this.source);
          if (tName && !BUILTIN_TYPE_NAMES.has(tName)) {
            this.addRef(scopeId, tName, "references", n, [JSON.stringify({ goPackage: packageName })]);
          }
        } else if (n.type === "qualified_type") {
          const pkg = getChildByField(n, "package");
          const name = getChildByField(n, "name");
          if (pkg && name) {
            const pkgAlias = getNodeText(pkg, this.source);
            const typeName = getNodeText(name, this.source);
            this.addRef(scopeId, `${pkgAlias}.${typeName}`, "references", name, [
              JSON.stringify({ goPackage: packageName, goImportPath: pkgAliases.get(pkgAlias) }),
            ]);
          }
          return;
        }
        for (const child of namedChildrenOf(n)) visit(child);
      };
      visit(body);
    };

    for (const child of namedChildrenOf(root)) {
      if (child.type === "import_declaration") {
        const specs: SyntaxNode[] = [];
        const walkSpecs = (n: SyntaxNode) => {
          if (n.type === "import_spec") specs.push(n);
          else for (const sub of namedChildrenOf(n)) walkSpecs(sub);
        };
        walkSpecs(child);
        for (const spec of specs) {
          const pathNode = getChildByField(spec, "path");
          if (!pathNode) continue;
          const importPath = stripQuotes(getNodeText(pathNode, this.source));
          if (!importPath) continue;
          const nameNode = getChildByField(spec, "name");
          const alias = nameNode
            ? getNodeText(nameNode, this.source)
            : importPath.split("/").pop() ?? importPath;
          if (alias && alias !== "_" && alias !== ".") {
            pkgAliases.set(alias, importPath);
          }
          this.addRef(this.fileNodeId, importPath, "imports", spec, [
            JSON.stringify({ goImport: { alias, importPath, goPackage: packageName } }),
          ]);
        }
      } else if (child.type === "type_declaration") {
        for (const spec of namedChildrenOf(child)) {
          if (spec.type !== "type_spec" && spec.type !== "type_alias") continue;
          const nameNode = getChildByField(spec, "name");
          const typeNode = getChildByField(spec, "type");
          if (!nameNode) continue;
          const name = getNodeText(nameNode, this.source);
          const kind: CodeNodeKind =
            typeNode?.type === "struct_type"
              ? "struct"
              : typeNode?.type === "interface_type"
                ? "interface"
                : "type_alias";
          const tNode = this.makeNode(kind, name, `${packageName}.${name}`, spec, {
            isExported: /^[A-Z]/.test(name),
            docstring: getPrecedingDocstring(spec, this.source),
          });
          this.addContains(this.fileNodeId, tNode.id);
          if (typeNode?.type === "interface_type") {
            for (const mSpec of namedChildrenOf(typeNode)) {
              if (mSpec.type === "method_spec" || mSpec.type === "method_elem") {
                const mNameNode = getChildByField(mSpec, "name");
                if (!mNameNode) continue;
                const mName = getNodeText(mNameNode, this.source);
                const mParams = getChildByField(mSpec, "parameters");
                const mResult = getChildByField(mSpec, "result");
                const mSig = `${mParams ? getNodeText(mParams, this.source) : "()"}${mResult ? ` ${getNodeText(mResult, this.source)}` : ""}`;
                const mNode = this.makeNode("method", mName, `${name}.${mName}`, mSpec, {
                  signature: sliceUnits(mSig, 200),
                  returnType: normalizeGoReturnType(mResult, this.source),
                  isExported: /^[A-Z]/.test(mName),
                });
                this.addContains(tNode.id, mNode.id);
                collectGoTypeRefs(mParams, mNode.id);
                collectGoTypeRefs(mResult, mNode.id);
              } else {
                collectGoTypeRefs(mSpec, tNode.id);
              }
            }
          } else if (typeNode?.type === "struct_type") {
            collectGoTypeRefs(typeNode, tNode.id);
          }
        }
      } else if (child.type === "function_declaration") {
        const nameNode = getChildByField(child, "name");
        if (!nameNode) continue;
        const name = getNodeText(nameNode, this.source);
        const params = getChildByField(child, "parameters");
        const result = getChildByField(child, "result");
        const sig = `${params ? getNodeText(params, this.source) : "()"}${result ? ` ${getNodeText(result, this.source)}` : ""}`;
        const fnNode = this.makeNode("function", name, `${packageName}.${name}`, child, {
          signature: sliceUnits(sig, 200),
          returnType: normalizeGoReturnType(result, this.source),
          isExported: /^[A-Z]/.test(name),
          docstring: getPrecedingDocstring(child, this.source),
        });
        this.addContains(this.fileNodeId, fnNode.id);
        collectGoTypeRefs(params, fnNode.id);
        collectGoTypeRefs(result, fnNode.id);
        const localTypes = new Map<string, string>();
        const localInits = new Map<string, string>();
        const localScope = new Set<string>();
        if (params) collectGoVars(params, localTypes, localInits, localScope);
        const body = getChildByField(child, "body");
        if (body) walkGoBody(body, fnNode.id, localTypes, localInits, localScope);
      } else if (child.type === "method_declaration") {
        const nameNode = getChildByField(child, "name");
        if (!nameNode) continue;
        const name = getNodeText(nameNode, this.source);
        const receiverType = extractGoReceiverType(child, this.source);
        const params = getChildByField(child, "parameters");
        const result = getChildByField(child, "result");
        const sig = `${params ? getNodeText(params, this.source) : "()"}${result ? ` ${getNodeText(result, this.source)}` : ""}`;
        const qName = receiverType ? `${receiverType}.${name}` : `${packageName}.${name}`;
        const mNode = this.makeNode("method", name, qName, child, {
          signature: sliceUnits(sig, 200),
          returnType: normalizeGoReturnType(result, this.source),
          isExported: /^[A-Z]/.test(name),
          docstring: getPrecedingDocstring(child, this.source),
        });
        this.addContains(this.fileNodeId, mNode.id);
        collectGoTypeRefs(params, mNode.id);
        collectGoTypeRefs(result, mNode.id);
        const localTypes = new Map<string, string>();
        const localInits = new Map<string, string>();
        const localScope = new Set<string>();
        const receiver = getChildByField(child, "receiver");
        if (receiver) collectGoVars(receiver, localTypes, localInits, localScope);
        if (params) collectGoVars(params, localTypes, localInits, localScope);
        const body = getChildByField(child, "body");
        if (body) walkGoBody(body, mNode.id, localTypes, localInits, localScope);
      } else if (child.type === "var_declaration" || child.type === "const_declaration") {
        const isConst = child.type === "const_declaration";
        for (const spec of namedChildrenOf(child)) {
          if (spec.type !== "var_spec" && spec.type !== "const_spec") continue;
          const nameNode = getChildByField(spec, "name");
          if (!nameNode) continue;
          const name = getNodeText(nameNode, this.source);
          const vNode = this.makeNode(isConst ? "constant" : "variable", name, `${packageName}.${name}`, spec, {
            isExported: /^[A-Z]/.test(name),
            docstring: getPrecedingDocstring(spec, this.source),
          });
          this.addContains(this.fileNodeId, vNode.id);
        }
      }
    }
  }

  // =========================================================================
  // Python
  // =========================================================================

  private extractPython(root: SyntaxNode): void {
    const pyBindings = new Map<string, ImportBindingSpec>();
    const moduleDeclaredNames = new Set<string>();

    for (const rawChild of namedChildrenOf(root)) {
      const ch =
        rawChild.type === "decorated_definition"
          ? findNamedChild(
              rawChild,
              (c) => c.type === "function_definition" || c.type === "class_definition",
            ) ?? rawChild
          : rawChild;
      if (ch.type === "function_definition" || ch.type === "class_definition") {
        const nn = getChildByField(ch, "name");
        if (nn) moduleDeclaredNames.add(getNodeText(nn, this.source));
      } else if (ch.type === "expression_statement") {
        const expr = ch.namedChild(0);
        if (expr?.type === "assignment") {
          const left = getChildByField(expr, "left");
          if (left?.type === "identifier") moduleDeclaredNames.add(getNodeText(left, this.source));
        }
      }
    }

    const collectPyParams = (
      paramsNode: SyntaxNode | null,
      scope: Set<string>,
      localTypes: Map<string, string>,
    ) => {
      if (!paramsNode) return;
      const walkP = (n: SyntaxNode) => {
        if (n.type === "identifier") {
          scope.add(getNodeText(n, this.source));
          return;
        }
        if (
          n.type === "typed_parameter" ||
          n.type === "typed_default_parameter"
        ) {
          const first = findNamedChild(n, (c) => c.type === "identifier");
          const typeNode = getChildByField(n, "type");
          if (first) {
            const pName = getNodeText(first, this.source);
            scope.add(pName);
            const norm = normalizePyTypeName(typeNode, this.source);
            if (norm) localTypes.set(pName, norm);
          }
          return;
        }
        if (
          n.type === "default_parameter" ||
          n.type === "list_splat_pattern" ||
          n.type === "dictionary_splat_pattern"
        ) {
          const first = findNamedChild(n, (c) => c.type === "identifier");
          if (first) scope.add(getNodeText(first, this.source));
          return;
        }
        for (const c of namedChildrenOf(n)) walkP(c);
      };
      walkP(paramsNode);
    };

    const getPyDocstring = (bodyNode: SyntaxNode | null): string | undefined => {
      if (!bodyNode) return undefined;
      const first = findNamedChild(bodyNode, (c) => c.type !== "comment");
      if (first?.type !== "expression_statement") return undefined;
      const str = first.namedChild(0);
      if (str?.type !== "string") return undefined;
      const content = findNamedChild(str, (c) => c.type === "string_content");
      const raw = content ? getNodeText(content, this.source) : stripQuotes(getNodeText(str, this.source));
      return raw.trim() ? sliceUnits(raw.trim(), 400) : undefined;
    };

    const walkPyBody = (
      bodyNode: SyntaxNode,
      scopeId: string,
      localScope: Set<string>,
      localTypes: Map<string, string>,
      localInits: Map<string, string>,
      classAttrs?: Map<string, string>,
    ) => {
      const visit = (n: SyntaxNode) => {
        if (n.type === "function_definition" || n.type === "class_definition") return;
        if (n.type === "assignment") {
          const left = getChildByField(n, "left");
          const typeNode = getChildByField(n, "type");
          const right = getChildByField(n, "right");
          if (left?.type === "identifier") {
            const varName = getNodeText(left, this.source);
            localScope.add(varName);
            const annType = normalizePyTypeName(typeNode, this.source);
            if (annType) {
              localTypes.set(varName, annType);
            } else if (right?.type === "call") {
              const fnNode = getChildByField(right, "function");
              const fnText = fnNode ? getNodeText(fnNode, this.source) : "";
              const fnTail = fnText.split(".").pop() ?? fnText;
              if (fnTail && /^[A-Z]/.test(fnTail) && !BUILTIN_TYPE_NAMES.has(fnTail)) {
                localTypes.set(varName, fnTail);
              } else if (fnText) {
                localInits.set(varName, fnText);
              }
            }
          } else if (left?.type === "attribute" && classAttrs) {
            const obj = getChildByField(left, "object");
            const attr = getChildByField(left, "attribute");
            if (obj && getNodeText(obj, this.source) === "self" && attr) {
              const attrName = getNodeText(attr, this.source);
              const annType = normalizePyTypeName(typeNode, this.source);
              if (annType) {
                classAttrs.set(attrName, annType);
              } else if (right?.type === "call") {
                const fnNode = getChildByField(right, "function");
                const fnTail = fnNode ? getNodeText(fnNode, this.source).split(".").pop() ?? "" : "";
                if (/^[A-Z]/.test(fnTail) && !BUILTIN_TYPE_NAMES.has(fnTail)) {
                  classAttrs.set(attrName, fnTail);
                }
              }
            }
          }
          if (right) visit(right);
          return;
        }
        if (n.type === "call") {
          const fnNode = getChildByField(n, "function");
          const argsNode = getChildByField(n, "arguments");
          if (fnNode) {
            if (fnNode.type === "identifier") {
              const name = getNodeText(fnNode, this.source);
              if (!localScope.has(name)) {
                const imp = pyBindings.get(name);
                this.addRef(
                  scopeId,
                  name,
                  "calls",
                  fnNode,
                  imp ? [JSON.stringify({ importBinding: imp })] : undefined,
                );
              }
            } else if (fnNode.type === "attribute") {
              const full = getNodeText(fnNode, this.source);
              const parts = full.split(".");
              const head = parts[0] ?? "";
              let recvType: string | undefined;
              let initCall: string | undefined;
              if (head === "self" && parts.length >= 3 && classAttrs) {
                recvType = classAttrs.get(parts[1] ?? "");
              } else if (head && parts.length === 2) {
                recvType = localTypes.get(head);
                initCall = localInits.get(head);
              }
              const imp = !localScope.has(head)
                ? pyBindings.get(head)
                : recvType
                  ? pyBindings.get(recvType)
                  : undefined;
              const hintObj: Record<string, unknown> = {};
              if (imp) hintObj.importBinding = imp;
              if (recvType) hintObj.receiverType = recvType;
              if (initCall) hintObj.initCallee = initCall;
              if (
                (head && !localScope.has(head)) ||
                recvType ||
                initCall ||
                head === "self"
              ) {
                this.addRef(
                  scopeId,
                  full,
                  "calls",
                  fnNode,
                  Object.keys(hintObj).length > 0 ? [JSON.stringify(hintObj)] : undefined,
                );
              }
            } else {
              visit(fnNode);
            }
          }
          if (argsNode) {
            for (const arg of namedChildrenOf(argsNode)) visit(arg);
          }
          return;
        }
        if (n.type === "identifier") {
          const parentType = n.parent?.type ?? "";
          if (parentType !== "attribute" && parentType !== "keyword_argument") {
            const name = getNodeText(n, this.source);
            if (!localScope.has(name)) {
              const imp = pyBindings.get(name);
              if (imp) {
                this.addRef(scopeId, name, "references", n, [JSON.stringify({ importBinding: imp })]);
              } else if (moduleDeclaredNames.has(name)) {
                this.addRef(scopeId, name, "references", n);
              }
            }
          }
        }
        for (const child of namedChildrenOf(n)) visit(child);
      };
      visit(bodyNode);
    };

    const handlePyImport = (node: SyntaxNode) => {
      const line = node.startPosition.row + 1 + this.lineOffset;
      if (node.type === "import_statement") {
        for (const child of namedChildrenOf(node)) {
          if (child.type === "dotted_name") {
            const mod = getNodeText(child, this.source);
            const localName = mod.split(".")[0] ?? mod;
            const b: ImportBindingSpec = {
              localName,
              importedName: "*",
              moduleSpecifier: mod,
              isDefault: false,
              isNamespace: true,
              isTypeOnly: false,
              line,
            };
            pyBindings.set(localName, b);
            this.addRef(this.fileNodeId, mod, "imports", child, [
              JSON.stringify({ pythonImport: { moduleSpecifier: mod, bindings: [b] } }),
            ]);
          } else if (child.type === "aliased_import") {
            const nameNode = getChildByField(child, "name");
            const aliasNode = getChildByField(child, "alias");
            if (!nameNode) continue;
            const mod = getNodeText(nameNode, this.source);
            const localName = aliasNode ? getNodeText(aliasNode, this.source) : (mod.split(".")[0] ?? mod);
            const b: ImportBindingSpec = {
              localName,
              importedName: "*",
              moduleSpecifier: mod,
              isDefault: false,
              isNamespace: true,
              isTypeOnly: false,
              line,
            };
            pyBindings.set(localName, b);
            this.addRef(this.fileNodeId, mod, "imports", child, [
              JSON.stringify({ pythonImport: { moduleSpecifier: mod, bindings: [b] } }),
            ]);
          }
        }
        return;
      }

      if (node.type === "import_from_statement") {
        const modNode = getChildByField(node, "module_name");
        const moduleSpec = modNode ? getNodeText(modNode, this.source) : "";
        const bindings: ImportBindingSpec[] = [];
        for (const child of namedChildrenOf(node)) {
          if (child === modNode) continue;
          if (child.type === "dotted_name" || child.type === "identifier") {
            const importedName = getNodeText(child, this.source);
            const b: ImportBindingSpec = {
              localName: importedName,
              importedName,
              moduleSpecifier: moduleSpec,
              isDefault: false,
              isNamespace: false,
              isTypeOnly: false,
              line,
            };
            bindings.push(b);
            pyBindings.set(importedName, b);
          } else if (child.type === "aliased_import") {
            const nameNode = getChildByField(child, "name");
            const aliasNode = getChildByField(child, "alias");
            if (!nameNode) continue;
            const importedName = getNodeText(nameNode, this.source);
            const localName = aliasNode ? getNodeText(aliasNode, this.source) : importedName;
            const b: ImportBindingSpec = {
              localName,
              importedName,
              moduleSpecifier: moduleSpec,
              isDefault: false,
              isNamespace: false,
              isTypeOnly: false,
              line,
            };
            bindings.push(b);
            pyBindings.set(localName, b);
          }
        }
        if (moduleSpec) {
          this.addRef(this.fileNodeId, moduleSpec, "imports", node, [
            JSON.stringify({ pythonImport: { moduleSpecifier: moduleSpec, bindings } }),
          ]);
        }
      }
    };

    const visitPyBlock = (
      block: SyntaxNode,
      parentId: string,
      scopePrefix: string,
      isClass: boolean,
      classAttrs?: Map<string, string>,
    ) => {
      for (const rawChild of namedChildrenOf(block)) {
        const child =
          rawChild.type === "decorated_definition"
            ? findNamedChild(
                rawChild,
                (c) => c.type === "function_definition" || c.type === "class_definition",
              ) ?? rawChild
            : rawChild;

        if (child.type === "import_statement" || child.type === "import_from_statement") {
          handlePyImport(child);
        } else if (child.type === "class_definition") {
          const nameNode = getChildByField(child, "name");
          if (!nameNode) continue;
          const name = getNodeText(nameNode, this.source);
          const qName = scopePrefix ? `${scopePrefix}.${name}` : name;
          const body = getChildByField(child, "body");
          const clsNode = this.makeNode("class", name, qName, child, {
            isExported: !name.startsWith("_"),
            docstring: getPyDocstring(body),
          });
          this.addContains(parentId, clsNode.id);
          const superNode = getChildByField(child, "superclasses");
          if (superNode) {
            for (const sup of namedChildrenOf(superNode)) {
              const sName = getNodeText(sup, this.source);
              if (sName && !BUILTIN_TYPE_NAMES.has(sName)) {
                this.addRef(clsNode.id, sName, "extends", sup);
              }
            }
          }
          const nextAttrs = new Map<string, string>();
          if (body) visitPyBlock(body, clsNode.id, qName, true, nextAttrs);
        } else if (child.type === "function_definition") {
          const nameNode = getChildByField(child, "name");
          if (!nameNode) continue;
          const name = getNodeText(nameNode, this.source);
          const qName = scopePrefix ? `${scopePrefix}.${name}` : name;
          const params = getChildByField(child, "parameters");
          const ret = getChildByField(child, "return_type");
          const body = getChildByField(child, "body");
          const sig = `${params ? getNodeText(params, this.source) : "()"}${ret ? ` -> ${getNodeText(ret, this.source)}` : ""}`;
          const fnNode = this.makeNode(isClass ? "method" : "function", name, qName, child, {
            signature: sliceUnits(sig, 200),
            returnType: normalizePyTypeName(ret, this.source),
            isExported: !name.startsWith("_"),
            isAsync: child.previousSibling?.type === "async",
            docstring: getPyDocstring(body),
          });
          this.addContains(parentId, fnNode.id);
          const localScope = new Set<string>();
          const localTypes = new Map<string, string>();
          const localInits = new Map<string, string>();
          collectPyParams(params, localScope, localTypes);
          if (body) walkPyBody(body, fnNode.id, localScope, localTypes, localInits, classAttrs);
        } else if (child.type === "expression_statement") {
          const expr = child.namedChild(0);
          if (expr?.type === "assignment") {
            const left = getChildByField(expr, "left");
            const typeNode = getChildByField(expr, "type");
            if (isClass && classAttrs && left?.type === "identifier") {
              const ann = normalizePyTypeName(typeNode, this.source);
              if (ann) classAttrs.set(getNodeText(left, this.source), ann);
            } else if (!isClass && left?.type === "identifier") {
              const name = getNodeText(left, this.source);
              const qName = scopePrefix ? `${scopePrefix}.${name}` : name;
              const vNode = this.makeNode(/^[A-Z0-9_]+$/.test(name) ? "constant" : "variable", name, qName, expr, {
                isExported: !name.startsWith("_"),
              });
              this.addContains(parentId, vNode.id);
            }
          }
          walkPyBody(child, parentId, new Set(), new Map(), new Map(), classAttrs);
        } else if (child.type !== "decorated_definition") {
          walkPyBody(child, parentId, new Set(), new Map(), new Map(), classAttrs);
        }
      }
    };

    visitPyBlock(root, this.fileNodeId, "", false);
  }

  // =========================================================================
  // Generic Multi-Language Extractor (Rust, Java, C, C++, C#, PHP, Ruby, etc.)
  // =========================================================================

  private extractGeneric(root: SyntaxNode, _lang: GrammarLanguage): void {
    const FUNCTION_NODES = new Set([
      "function_item", "function_declaration", "function_definition", "method_declaration",
      "method_definition", "method", "singleton_method", "constructor_declaration",
    ]);
    const CLASS_NODES = new Set([
      "class_declaration", "class_definition", "struct_item", "struct_specifier",
      "class_specifier", "interface_declaration", "trait_item", "enum_item",
      "enum_declaration", "module", "class",
    ]);
    const IMPORT_NODES = new Set([
      "use_declaration", "import_declaration", "preproc_include", "require_call",
      "namespace_use_declaration", "using_directive",
    ]);
    const CALL_NODES = new Set([
      "call_expression", "method_invocation", "invocation_expression",
      "function_call_expression", "member_call_expression", "call",
    ]);

    const walk = (node: SyntaxNode, scopeId: string, prefix: string) => {
      for (const child of namedChildrenOf(node)) {
        if (IMPORT_NODES.has(child.type)) {
          const text = getNodeText(child, this.source).trim();
          for (const spec of extractGenericImportSpecifiers(text, child.type)) {
            this.addRef(this.fileNodeId, spec, "imports", child);
          }
          continue;
        }
        if (CLASS_NODES.has(child.type)) {
          const nameNode =
            getChildByField(child, "name") ??
            findNamedChild(child, (c) => c.type === "identifier" || c.type === "type_identifier");
          if (nameNode) {
            const name = getNodeText(nameNode, this.source);
            const qName = prefix ? `${prefix}.${name}` : name;
            const kind: CodeNodeKind = child.type.includes("interface") || child.type.includes("trait")
              ? "interface"
              : child.type.includes("struct")
                ? "struct"
                : child.type.includes("enum")
                  ? "enum"
                  : "class";
            const clsNode = this.makeNode(kind, name, qName, child, {
              isExported: true,
              docstring: getPrecedingDocstring(child, this.source),
            });
            this.addContains(scopeId, clsNode.id);
            walk(child, clsNode.id, qName);
            continue;
          }
        }
        if (FUNCTION_NODES.has(child.type)) {
          const nameNode =
            getChildByField(child, "name") ??
            getChildByField(child, "declarator") ??
            findNamedChild(child, (c) => c.type === "identifier" || c.type === "field_identifier");
          if (nameNode) {
            const rawName = getNodeText(nameNode, this.source).replace(/\(.*$/, "").trim();
            const name = rawName.split(/::|\./).pop() ?? rawName;
            const qName = prefix ? `${prefix}.${name}` : name;
            const kind: CodeNodeKind =
              scopeId !== this.fileNodeId || child.type.includes("method") ? "method" : "function";
            const fnNode = this.makeNode(kind, name, qName, child, {
              isExported: true,
              docstring: getPrecedingDocstring(child, this.source),
            });
            this.addContains(scopeId, fnNode.id);
            walk(child, fnNode.id, qName);
            continue;
          }
        }
        if (CALL_NODES.has(child.type)) {
          const fnNode =
            getChildByField(child, "function") ??
            getChildByField(child, "name") ??
            getChildByField(child, "method") ??
            child.namedChild(0);
          if (fnNode) {
            const refName = normalizeGenericCallRef(getNodeText(fnNode, this.source));
            if (refName) {
              this.addRef(scopeId, refName, "calls", fnNode);
            }
          }
        }
        walk(child, scopeId, prefix);
      }
    };

    walk(root, this.fileNodeId, "");
  }

  finish(generated: boolean, startTime: number): ExtractionResult {
    return {
      nodes: this.nodes,
      edges: this.edges,
      unresolvedReferences: this.unresolved,
      objectMembers: this.objectMembers,
      errors: this.errors,
      durationMs: Math.round(performance.now() - startTime),
      generated,
    };
  }
}

export function extractFromSource(
  filePath: string,
  source: string,
  language?: SupportedLanguage,
): ExtractionResult {
  const startTime = performance.now();
  const detected = language ?? detectLanguage(filePath, source);
  const generated = detectGeneratedFile(filePath, source);

  if (isFileLevelOnlyLanguage(detected)) {
    const fileId = new NodeIdAllocator().generate(filePath, "file", filePath, 1, 0);
    return {
      nodes: [
        {
          id: fileId,
          kind: "file",
          name: posix.basename(filePath),
          qualifiedName: filePath,
          filePath,
          language: detected,
          startLine: 1,
          endLine: Math.max(1, source.split("\n").length),
          startColumn: 0,
          endColumn: 0,
          isExported: false,
          updatedAt: Date.now(),
        },
      ],
      edges: [],
      unresolvedReferences: [],
      objectMembers: [],
      errors: [],
      durationMs: Math.round(performance.now() - startTime),
      generated,
    };
  }

  if (detected === "vue" || detected === "svelte" || detected === "astro") {
    const blocks =
      detected === "astro"
        ? [astroFrontmatter(source), ...sfcScriptBlocks(source)].filter(
            (b): b is { code: string; lang: GrammarLanguage; lineOffset: number } => b !== null,
          )
        : sfcScriptBlocks(source);

    const runner = new ExtractorRunner(filePath, source, detected, 0);
    const combined = runner.finish(generated, startTime);
    let fileNodeCreated = false;
    for (const block of blocks) {
      const parser = getParser(block.lang);
      if (!parser) continue;
      const prepared = preParseSource(block.code, block.lang);
      const tree = parser.parse(prepared);
      if (!tree) continue;
      try {
        const subRunner = new ExtractorRunner(filePath, block.code, detected, block.lineOffset);
        subRunner.runGrammar(tree, block.lang, !fileNodeCreated);
        const sub = subRunner.finish(generated, startTime);
        fileNodeCreated = true;
        combined.nodes.push(...sub.nodes);
        combined.edges.push(...sub.edges);
        combined.unresolvedReferences.push(...sub.unresolvedReferences);
        combined.objectMembers.push(...sub.objectMembers);
        combined.errors.push(...sub.errors);
      } finally {
        tree.delete();
      }
    }
    if (!fileNodeCreated) {
      const fileId = new NodeIdAllocator().generate(filePath, "file", filePath, 1, 0);
      combined.nodes.push({
        id: fileId,
        kind: "file",
        name: posix.basename(filePath),
        qualifiedName: filePath,
        filePath,
        language: detected,
        startLine: 1,
        endLine: Math.max(1, source.split("\n").length),
        startColumn: 0,
        endColumn: 0,
        isExported: false,
        updatedAt: Date.now(),
      });
    } else if (combined.nodes[0]?.kind === "file") {
      combined.nodes[0].endLine = Math.max(1, source.split("\n").length);
    }
    combined.durationMs = Math.round(performance.now() - startTime);
    return combined;
  }

  if (!isGrammarBackedLanguage(detected)) {
    return extractFromSource(filePath, source, "unknown");
  }

  const parser = getParser(detected);
  if (!parser) {
    const errMsg = getUnavailableGrammarError(detected) ?? `Grammar not loaded for ${detected}`;
    return {
      nodes: [],
      edges: [],
      unresolvedReferences: [],
      objectMembers: [],
      errors: [
        {
          message: errMsg,
          filePath,
          severity: "error",
          code: "parser_error",
        },
      ],
      durationMs: Math.round(performance.now() - startTime),
      generated,
    };
  }

  const prepared = preParseSource(source, detected);
  const tree = parser.parse(prepared);
  if (!tree) {
    return {
      nodes: [],
      edges: [],
      unresolvedReferences: [],
      objectMembers: [],
      errors: [
        {
          message: `Tree-sitter failed to parse ${filePath}`,
          filePath,
          severity: "error",
          code: "parse_error",
        },
      ],
      durationMs: Math.round(performance.now() - startTime),
      generated,
    };
  }
  try {
    const runner = new ExtractorRunner(filePath, source, detected, 0);
    runner.runGrammar(tree, detected, true);
    return runner.finish(generated, startTime);
  } finally {
    tree.delete();
  }
}
