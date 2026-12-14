import type { Node as SyntaxNode } from "web-tree-sitter";
import type {
  CodeEdge,
  CodeEdgeKind,
  CodeNode,
  CodeNodeKind,
  ImportBindingSpec,
  ReExportSpec,
} from "./types.js";
import {
  BUILTIN_TYPE_NAMES,
  findNamedChild,
  getChildByField,
  getNodeText,
  getPrecedingDocstring,
  namedChildrenOf,
  sliceUnits,
} from "./tree-sitter-helpers.js";

export interface RustExtractionSink {
  readonly filePath: string;
  readonly source: string;
  readonly fileNodeId: string;
  makeNode(
    kind: CodeNodeKind,
    name: string,
    qualifiedName: string,
    syntaxNode: SyntaxNode,
    extra?: Partial<CodeNode>,
  ): CodeNode;
  addContains(parentId: string, childId: string): void;
  addRef(
    fromNodeId: string,
    referenceName: string,
    referenceKind: CodeEdgeKind,
    syntaxNode: SyntaxNode,
    candidates?: string[],
  ): void;
}

const RUST_BUILTIN_TYPES = new Set([
  "i8", "i16", "i32", "i64", "i128", "isize",
  "u8", "u16", "u32", "u64", "u128", "usize",
  "f32", "f64", "bool", "char", "str", "String",
  "Vec", "Option", "Result", "Box", "Arc", "Rc",
  "Cell", "RefCell", "Mutex", "RwLock", "Pin", "Cow",
  "HashMap", "BTreeMap", "HashSet", "BTreeSet", "VecDeque",
  "Future", "Send", "Sync", "Sized", "Copy", "Clone",
  "Debug", "Default", "Display", "PartialEq", "Eq", "PartialOrd", "Ord", "Hash",
  "Drop", "Deref", "DerefMut", "Unpin", "Index", "IndexMut", "Borrow", "BorrowMut", "ToOwned", "ToString",
  "From", "Into", "TryFrom", "TryInto", "AsRef", "AsMut", "Iterator", "IntoIterator",
  "PhantomData", "Self",
]);

const RUST_EXTERNAL_DERIVES = new Set(["serde", "Serialize", "Deserialize"]);

const RUST_BUILTIN_VALUES = new Set(["Ok", "Err", "Some", "None", "self", "true", "false"]);

const RUST_STD_MACROS = new Set([
  "println", "print", "eprintln", "eprint", "format", "format_args",
  "vec", "panic", "assert", "assert_eq", "assert_ne", "debug_assert",
  "debug_assert_eq", "debug_assert_ne", "dbg", "matches", "todo",
  "unimplemented", "unreachable", "write", "writeln", "cfg",
  "include_str", "include_bytes", "env", "option_env", "stringify",
  "concat", "line", "column", "file", "module_path",
]);

const RUST_SMART_PTR_CTORS = new Set([
  "Box::new", "std::boxed::Box::new",
  "Arc::new", "std::sync::Arc::new",
  "Rc::new", "std::rc::Rc::new",
  "Mutex::new", "std::sync::Mutex::new",
  "RwLock::new", "std::sync::RwLock::new",
  "RefCell::new", "std::cell::RefCell::new",
  "Cell::new", "std::cell::Cell::new",
  "Pin::new", "std::pin::Pin::new",
  "Some", "Ok",
]);

const RUST_PASS_THROUGH_CHAIN_METHODS = new Set([
  "map_err", "map", "and_then", "or_else", "ok", "err",
  "unwrap", "unwrap_or", "unwrap_or_else", "unwrap_or_default",
  "expect", "context", "with_context",
]);

const RUST_ROUTE_ATTRS = new Set([
  "get", "post", "put", "delete", "patch", "head", "options", "trace", "route",
]);

const RUST_WRAPPER_GENERICS = new Set([
  "Result", "Option", "Box", "Arc", "Rc", "Vec", "Cow", "Pin",
  "Mutex", "RwLock", "RefCell", "Cell",
]);

function collectPrecedingAttributeNodes(node: SyntaxNode): SyntaxNode[] {
  const attrs: SyntaxNode[] = [];
  let prev = node.previousNamedSibling;
  while (prev && prev.type === "attribute_item") {
    attrs.unshift(prev);
    prev = prev.previousNamedSibling;
  }
  return attrs;
}

function rustVisibility(node: SyntaxNode, source: string): { visibility?: string; isExported: boolean } {
  const visNode = findNamedChild(node, (c) => c.type === "visibility_modifier");
  if (!visNode) return { isExported: false };
  const text = getNodeText(visNode, source).trim();
  return {
    visibility: text || "pub",
    isExported: text.startsWith("pub"),
  };
}

function normalizeRustTypeName(
  typeNode: SyntaxNode | null,
  source: string,
  implTypeName?: string,
): string | undefined {
  if (!typeNode) return undefined;
  let cur: SyntaxNode | null = typeNode;
  while (cur) {
    if (cur.type === "reference_type" || cur.type === "pointer_type") {
      cur = getChildByField(cur, "type") ?? cur.namedChild(0);
      continue;
    }
    if (cur.type === "abstract_type" || cur.type === "dynamic_type") {
      cur = getChildByField(cur, "trait") ?? cur.namedChild(0);
      continue;
    }
    if (cur.type === "generic_type") {
      const baseNode = getChildByField(cur, "type");
      const baseName = baseNode ? getNodeText(baseNode, source).split("::").pop()?.trim() : "";
      if (baseName && RUST_WRAPPER_GENERICS.has(baseName)) {
        const typeArgs = getChildByField(cur, "type_arguments");
        const firstArg = typeArgs?.namedChild(0) ?? null;
        if (firstArg) {
          cur = firstArg;
          continue;
        }
      }
      cur = baseNode;
      continue;
    }
    break;
  }
  if (!cur) return undefined;
  const raw = getNodeText(cur, source).replace(/<[\s\S]*$/, "").trim();
  const tail = raw.split("::").pop()?.trim();
  if (!tail) return undefined;
  if (tail === "Self") return implTypeName;
  if (RUST_BUILTIN_TYPES.has(tail) || BUILTIN_TYPE_NAMES.has(tail) || !/^[A-Za-z_]\w*$/.test(tail)) {
    return undefined;
  }
  return tail;
}

function collectRustUseBindings(
  node: SyntaxNode,
  prefix: string,
  source: string,
  line: number,
  out: ImportBindingSpec[],
  moduleSpecs: Set<string>,
): void {
  const joinPath = (left: string, right: string) => (left ? `${left}::${right}` : right);

  switch (node.type) {
    case "identifier":
    case "crate":
    case "super":
    case "self": {
      const name = getNodeText(node, source).trim();
      if (!name) return;
      if (name === "self" && prefix) {
        const localName = prefix.split("::").pop() ?? prefix;
        moduleSpecs.add(prefix);
        out.push({
          localName,
          importedName: "*",
          moduleSpecifier: prefix,
          isDefault: false,
          isNamespace: true,
          isTypeOnly: false,
          line,
        });
        return;
      }
      const modSpec = prefix || name;
      moduleSpecs.add(modSpec);
      out.push({
        localName: name,
        importedName: name,
        moduleSpecifier: modSpec,
        isDefault: false,
        isNamespace: false,
        isTypeOnly: false,
        line,
      });
      return;
    }
    case "scoped_identifier": {
      const pathNode = getChildByField(node, "path");
      const nameNode = getChildByField(node, "name");
      const pathPart = pathNode ? getNodeText(pathNode, source).trim() : "";
      const symName = nameNode ? getNodeText(nameNode, source).trim() : "";
      const modSpec = joinPath(prefix, pathPart);
      if (modSpec && symName) {
        moduleSpecs.add(modSpec);
        out.push({
          localName: symName,
          importedName: symName,
          moduleSpecifier: modSpec,
          isDefault: false,
          isNamespace: false,
          isTypeOnly: false,
          line,
        });
      }
      return;
    }
    case "use_as_clause": {
      const pathNode = getChildByField(node, "path");
      const aliasNode = getChildByField(node, "alias");
      if (!pathNode || !aliasNode) return;
      const alias = getNodeText(aliasNode, source).trim();
      if (!alias || alias === "_") return;
      if (pathNode.type === "scoped_identifier") {
        const pNode = getChildByField(pathNode, "path");
        const nNode = getChildByField(pathNode, "name");
        const modSpec = joinPath(prefix, pNode ? getNodeText(pNode, source).trim() : "");
        const orig = nNode ? getNodeText(nNode, source).trim() : "";
        if (modSpec && orig) {
          moduleSpecs.add(modSpec);
          out.push({
            localName: alias,
            importedName: orig,
            moduleSpecifier: modSpec,
            isDefault: false,
            isNamespace: false,
            isTypeOnly: false,
            line,
          });
        }
      } else {
        const orig = getNodeText(pathNode, source).trim();
        if (orig === "self" && prefix) {
          moduleSpecs.add(prefix);
          out.push({
            localName: alias,
            importedName: "*",
            moduleSpecifier: prefix,
            isDefault: false,
            isNamespace: true,
            isTypeOnly: false,
            line,
          });
        } else if (prefix && orig) {
          moduleSpecs.add(prefix);
          out.push({
            localName: alias,
            importedName: orig,
            moduleSpecifier: prefix,
            isDefault: false,
            isNamespace: false,
            isTypeOnly: false,
            line,
          });
        } else if (!prefix && orig) {
          // Root crate/module alias: `use snow_team as team_net;` / `pub use snow_team as team;`
          moduleSpecs.add(orig);
          out.push({
            localName: alias,
            importedName: "*",
            moduleSpecifier: orig,
            isDefault: false,
            isNamespace: true,
            isTypeOnly: false,
            line,
          });
        }
      }
      return;
    }
    case "use_wildcard": {
      const pathNode = findNamedChild(node, () => true);
      const raw = pathNode ? getNodeText(pathNode, source).trim() : "";
      const modSpec = joinPath(prefix, raw);
      if (modSpec) {
        moduleSpecs.add(modSpec);
        out.push({
          localName: "*",
          importedName: "*",
          moduleSpecifier: modSpec,
          isDefault: false,
          isNamespace: true,
          isTypeOnly: false,
          line,
        });
      }
      return;
    }
    case "scoped_use_list": {
      const pathNode = getChildByField(node, "path");
      const listNode = getChildByField(node, "list");
      const nextPrefix = joinPath(prefix, pathNode ? getNodeText(pathNode, source).trim() : "");
      if (listNode) {
        for (const item of namedChildrenOf(listNode)) {
          collectRustUseBindings(item, nextPrefix, source, line, out, moduleSpecs);
        }
      }
      return;
    }
    case "use_list": {
      for (const item of namedChildrenOf(node)) {
        collectRustUseBindings(item, prefix, source, line, out, moduleSpecs);
      }
      return;
    }
    default: {
      for (const sub of namedChildrenOf(node)) {
        collectRustUseBindings(sub, prefix, source, line, out, moduleSpecs);
      }
    }
  }
}

export function extractRustSource(sink: RustExtractionSink, root: SyntaxNode): void {
  const { source } = sink;
  const rustBindings = new Map<string, ImportBindingSpec>();
  const structFields = new Map<string, Map<string, string>>();
  const localDeclaredNames = new Set<string>();
  const fileStructNodes = new Map<string, CodeNode>();

  const preCollectTop = (listNode: SyntaxNode) => {
    for (const ch of namedChildrenOf(listNode)) {
      if (
        ch.type === "function_item" ||
        ch.type === "struct_item" ||
        ch.type === "enum_item" ||
        ch.type === "trait_item" ||
        ch.type === "type_item" ||
        ch.type === "const_item" ||
        ch.type === "static_item" ||
        ch.type === "mod_item"
      ) {
        const nn = getChildByField(ch, "name");
        if (nn) localDeclaredNames.add(getNodeText(nn, source));
      }
    }
  };
  preCollectTop(root);

  const collectTypeRefs = (
    typeNode: SyntaxNode | null,
    scopeId: string,
    implTypeName?: string,
  ): void => {
    if (!typeNode) return;
    const walkT = (n: SyntaxNode) => {
      if (n.type === "type_identifier") {
        const name = getNodeText(n, source);
        if (name && name !== "Self" && !RUST_BUILTIN_TYPES.has(name) && !BUILTIN_TYPE_NAMES.has(name)) {
          const imp = rustBindings.get(name);
          sink.addRef(
            scopeId,
            name,
            "references",
            n,
            imp ? [JSON.stringify({ importBinding: imp })] : undefined,
          );
        }
        return;
      }
      if (n.type === "scoped_type_identifier") {
        const full = getNodeText(n, source).replaceAll("::", ".");
        const firstSeg = full.split(".")[0] ?? "";
        const imp = firstSeg ? rustBindings.get(firstSeg) : undefined;
        sink.addRef(
          scopeId,
          full,
          "references",
          n,
          imp ? [JSON.stringify({ importBinding: imp })] : undefined,
        );
        return;
      }
      if (n.type === "abstract_type" || n.type === "dynamic_type") {
        const traitNode = getChildByField(n, "trait") ?? n.namedChild(0);
        if (traitNode) walkT(traitNode);
        return;
      }
      if (n.type === "generic_type") {
        const baseNode = getChildByField(n, "type");
        const argsNode = getChildByField(n, "type_arguments");
        if (baseNode) {
          const baseName = getNodeText(baseNode, source);
          if (!RUST_BUILTIN_TYPES.has(baseName)) walkT(baseNode);
        }
        if (argsNode) walkT(argsNode);
        return;
      }
      if (n.type === "struct_expression") {
        const nm = getChildByField(n, "name");
        if (nm) {
          const tName = normalizeRustTypeName(nm, source, implTypeName);
          if (tName) {
            const imp = rustBindings.get(tName);
            sink.addRef(
              scopeId,
              tName,
              "instantiates",
              nm,
              imp ? [JSON.stringify({ importBinding: imp })] : undefined,
            );
          }
        }
        return;
      }
      for (const sub of namedChildrenOf(n)) walkT(sub);
    };
    walkT(typeNode);
  };

  const collectParams = (
    paramsNode: SyntaxNode | null,
    scope: Set<string>,
    localTypes: Map<string, string>,
    implTypeName?: string,
  ): void => {
    if (!paramsNode) return;
    for (const p of namedChildrenOf(paramsNode)) {
      if (p.type === "self_parameter") {
        scope.add("self");
        if (implTypeName) localTypes.set("self", implTypeName);
      } else if (p.type === "parameter") {
        const pat = getChildByField(p, "pattern");
        const tNode = getChildByField(p, "type");
        if (pat?.type === "identifier") {
          const pName = getNodeText(pat, source);
          scope.add(pName);
          const norm = normalizeRustTypeName(tNode, source, implTypeName);
          if (norm) localTypes.set(pName, norm);
        }
      } else if (p.type === "identifier") {
        scope.add(getNodeText(p, source));
      }
    }
  };

  const adjustSuperSpec = (rawSpec: string, depth: number): string => {
    if (depth <= 0 || (rawSpec !== "super" && !rawSpec.startsWith("super::"))) return rawSpec;
    const parts = rawSpec.split("::");
    let superCount = 0;
    while (superCount < parts.length && parts[superCount] === "super") superCount++;
    const peel = Math.min(superCount, depth);
    const tail = parts.slice(peel);
    if (tail.length === 0) return "self";
    if (tail[0] === "super") return tail.join("::");
    return `self::${tail.join("::")}`;
  };

  const walkRustBody = (
    bodyNode: SyntaxNode,
    scopeId: string,
    localScope: Set<string>,
    localTypes: Map<string, string>,
    localInits: Map<string, string>,
    implTypeName?: string,
    inlineModDepth = 0,
  ): void => {
    const unwrapValExpr = (n: SyntaxNode): SyntaxNode => {
      let cur = n;
      while (cur.type === "await_expression" || cur.type === "try_expression" || cur.type === "reference_expression") {
        const inner = cur.namedChild(0);
        if (!inner) break;
        cur = inner;
      }
      return cur;
    };

    const emitScopedCallOrRef = (
      node: SyntaxNode,
      kind: "calls" | "references",
    ): void => {
      const full = getNodeText(node, source);
      const segments = full.split("::").filter(Boolean);
      if (segments.length === 0) return;
      const firstSeg = segments[0]!;
      const lastSeg = segments[segments.length - 1]!;
      const imp = rustBindings.get(firstSeg);
      const dotted = segments.length >= 2 ? `${segments[segments.length - 2]}.${lastSeg}` : lastSeg;
      const hintObj: Record<string, unknown> = {};
      if (imp) {
        if (segments.length >= 3) {
          const extraMod = segments.slice(1, -1).join("::");
          const modPrefix =
            imp.importedName && imp.importedName !== "*" && imp.importedName !== "default"
              ? `${imp.moduleSpecifier}::${imp.importedName}`
              : imp.moduleSpecifier;
          hintObj.importBinding = {
            ...imp,
            localName: lastSeg,
            importedName: lastSeg,
            moduleSpecifier: `${modPrefix}::${extraMod}`,
          };
          const prevSeg = segments[segments.length - 2]!;
          if (/^[A-Z]/.test(prevSeg)) {
            hintObj.receiverType = prevSeg;
          }
        } else {
          hintObj.importBinding = imp;
        }
      } else if (segments.length >= 2 && firstSeg !== "Self" && /^[a-z_]/.test(firstSeg)) {
        hintObj.importBinding = {
          localName: lastSeg,
          importedName: lastSeg,
          moduleSpecifier: adjustSuperSpec(segments.slice(0, -1).join("::"), inlineModDepth),
          isDefault: false,
          isNamespace: false,
          isTypeOnly: false,
          line: node.startPosition.row + 1,
        } satisfies ImportBindingSpec;
        const prevSeg = segments[segments.length - 2]!;
        if (/^[A-Z]/.test(prevSeg)) {
          hintObj.receiverType = prevSeg;
        }
      }
      if (segments.length === 2 && /^[A-Z]/.test(firstSeg)) {
        hintObj.receiverType = firstSeg === "Self" && implTypeName ? implTypeName : firstSeg;
      }
      const refName =
        segments[0] === "Self" && implTypeName && segments.length === 2
          ? `${implTypeName}.${lastSeg}`
          : dotted;
      sink.addRef(
        scopeId,
        refName,
        kind,
        node,
        Object.keys(hintObj).length > 0 ? [JSON.stringify(hintObj)] : undefined,
      );
    };

    const visitValueArg = (arg: SyntaxNode): void => {
      if (arg.type === "identifier") {
        const name = getNodeText(arg, source);
        if (
          !localScope.has(name) &&
          !RUST_BUILTIN_VALUES.has(name) &&
          !RUST_BUILTIN_TYPES.has(name) &&
          (rustBindings.has(name) || localDeclaredNames.has(name))
        ) {
          const imp = rustBindings.get(name);
          sink.addRef(
            scopeId,
            name,
            "references",
            arg,
            imp ? [JSON.stringify({ importBinding: imp })] : undefined,
          );
        }
        return;
      }
      if (arg.type === "scoped_identifier") {
        emitScopedCallOrRef(arg, "references");
        return;
      }
      visit(arg);
    };

    const visit = (n: SyntaxNode): void => {
      if (n.type === "function_item" || n.type === "struct_item" || n.type === "impl_item") {
        return;
      }
      if (n.type === "closure_expression") {
        const innerScope = new Set(localScope);
        const innerTypes = new Map(localTypes);
        const innerInits = new Map(localInits);
        const params = getChildByField(n, "parameters");
        if (params) collectParams(params, innerScope, innerTypes, implTypeName);
        const cBody = getChildByField(n, "body");
        if (cBody) walkRustBody(cBody, scopeId, innerScope, innerTypes, innerInits, implTypeName, inlineModDepth);
        return;
      }
      if (n.type === "for_expression") {
        const pat = getChildByField(n, "pattern");
        if (pat?.type === "identifier") localScope.add(getNodeText(pat, source));
      }
      if (n.type === "let_declaration") {
        const pat = getChildByField(n, "pattern");
        const typeNode = getChildByField(n, "type");
        const valNode = getChildByField(n, "value");
        if (typeNode) collectTypeRefs(typeNode, scopeId, implTypeName);
        if (pat?.type === "identifier") {
          const varName = getNodeText(pat, source);
          localScope.add(varName);
          const annType = normalizeRustTypeName(typeNode, source, implTypeName);

          const extractWrappedInit = (
            expr: SyntaxNode | null,
            depth = 0,
          ): { typeName?: string; initCallee?: string } => {
            if (!expr || depth > 4) return {};
            const unwrapped = unwrapValExpr(expr);
            if (unwrapped.type === "struct_expression") {
              const sType = normalizeRustTypeName(getChildByField(unwrapped, "name"), source, implTypeName);
              return sType ? { typeName: sType } : {};
            }
            if (unwrapped.type === "call_expression") {
              const fn = getChildByField(unwrapped, "function");
              const args = getChildByField(unwrapped, "arguments");
              if (fn) {
                if (fn.type === "field_expression") {
                  const chainRecv = getChildByField(fn, "value");
                  const chainField = getChildByField(fn, "field");
                  const chainMethod = chainField ? getNodeText(chainField, source).trim() : "";
                  if (chainRecv && RUST_PASS_THROUGH_CHAIN_METHODS.has(chainMethod)) {
                    const inner = extractWrappedInit(chainRecv, depth + 1);
                    if (inner.typeName || inner.initCallee) return inner;
                  }
                }
                const fnText = getNodeText(fn, source).trim();
                if (RUST_SMART_PTR_CTORS.has(fnText) && args) {
                  const firstArg = args.namedChild(0);
                  const inner = extractWrappedInit(firstArg, depth + 1);
                  if (inner.typeName || inner.initCallee) return inner;
                }
                const rawFn = fnText.replaceAll("::", ".");
                const cleanFn =
                  rawFn.startsWith("Self.") && implTypeName
                    ? `${implTypeName}.${rawFn.slice(5)}`
                    : rawFn;
                return { initCallee: cleanFn };
              }
            }
            return {};
          };

          const rhsInfo = extractWrappedInit(valNode ?? null);
          if (rhsInfo.typeName) {
            localTypes.set(varName, rhsInfo.typeName);
          } else if (rhsInfo.initCallee) {
            localInits.set(varName, rhsInfo.initCallee);
            if (annType) localTypes.set(varName, annType);
          } else if (annType) {
            localTypes.set(varName, annType);
          }
        }
        if (valNode) visit(valNode);
        return;
      }
      if (n.type === "struct_expression") {
        const nameNode = getChildByField(n, "name");
        if (nameNode) {
          const tName = normalizeRustTypeName(nameNode, source, implTypeName);
          if (tName) {
            const imp = rustBindings.get(tName);
            sink.addRef(
              scopeId,
              tName,
              "instantiates",
              nameNode,
              imp ? [JSON.stringify({ importBinding: imp })] : undefined,
            );
          }
        }
        const fList = getChildByField(n, "body");
        if (fList) {
          for (const item of namedChildrenOf(fList)) visit(item);
        }
        return;
      }
      if (n.type === "macro_invocation") {
        const macNode = getChildByField(n, "macro");
        const macName = macNode ? getNodeText(macNode, source).split("::").pop()?.trim() : "";
        if (macNode && macName && !RUST_STD_MACROS.has(macName)) {
          const imp = rustBindings.get(macName);
          sink.addRef(
            scopeId,
            macName,
            "calls",
            macNode,
            imp ? [JSON.stringify({ importBinding: imp })] : undefined,
          );
        }
        const ttNode = findNamedChild(n, (c) => c.type === "token_tree");
        if (ttNode) {
          const walkMacroTokenTree = (tt: SyntaxNode) => {
            const kids = [...namedChildrenOf(tt)];
            for (let i = 0; i < kids.length; i++) {
              const tok = kids[i]!;
              if (tok.type === "token_tree") {
                walkMacroTokenTree(tok);
                continue;
              }
              const next = kids[i + 1];
              const betweenNext = next ? source.slice(tok.endIndex, next.startIndex) : "";
              const isMacroBang = betweenNext.includes("!");
              const isCallParens =
                next?.type === "token_tree" &&
                getNodeText(next, source).trimStart().startsWith("(");
              if (isCallParens && (tok.type === "identifier" || tok.type === "field_identifier")) {
                const callName = getNodeText(tok, source);
                if (isMacroBang && RUST_STD_MACROS.has(callName)) {
                  continue;
                }
                const prevTok = i > 0 ? kids[i - 1] : undefined;
                const gap = prevTok ? source.slice(prevTok.endIndex, tok.startIndex).trim() : "";
                if (gap === "." && prevTok && (prevTok.type === "identifier" || prevTok.type === "self")) {
                  const recvName = getNodeText(prevTok, source);
                  const recvType = localTypes.get(recvName);
                  const initCall = localInits.get(recvName);
                  const initHead = initCall?.includes(".") ? initCall.split(".")[0] : undefined;
                  const imp = recvType
                    ? rustBindings.get(recvType)
                    : initHead
                      ? rustBindings.get(initHead)
                      : undefined;
                  const hintObj: Record<string, unknown> = {};
                  if (imp) hintObj.importBinding = imp;
                  if (recvType) hintObj.receiverType = recvType;
                  if (initCall) hintObj.initCallee = initCall;
                  sink.addRef(
                    scopeId,
                    `${recvType ?? recvName}.${callName}`,
                    "calls",
                    tok,
                    Object.keys(hintObj).length > 0 ? [JSON.stringify(hintObj)] : undefined,
                  );
                } else if (!localScope.has(callName) && !RUST_BUILTIN_VALUES.has(callName)) {
                  const imp = rustBindings.get(callName);
                  sink.addRef(
                    scopeId,
                    callName,
                    "calls",
                    tok,
                    imp ? [JSON.stringify({ importBinding: imp })] : undefined,
                  );
                }
              } else if (isCallParens && tok.type === "scoped_identifier") {
                emitScopedCallOrRef(tok, "calls");
              } else if (tok.type === "identifier" && !isCallParens) {
                const name = getNodeText(tok, source);
                if (
                  !localScope.has(name) &&
                  !RUST_BUILTIN_VALUES.has(name) &&
                  !RUST_BUILTIN_TYPES.has(name) &&
                  (rustBindings.has(name) || localDeclaredNames.has(name))
                ) {
                  const imp = rustBindings.get(name);
                  sink.addRef(
                    scopeId,
                    name,
                    "references",
                    tok,
                    imp ? [JSON.stringify({ importBinding: imp })] : undefined,
                  );
                }
              }
            }
          };
          walkMacroTokenTree(ttNode);
        }
        return;
      }
      if (n.type === "call_expression") {
        const fnNode = getChildByField(n, "function");
        const argsNode = getChildByField(n, "arguments");
        const typeArgs = getChildByField(n, "type_arguments");
        if (typeArgs) collectTypeRefs(typeArgs, scopeId, implTypeName);

        if (fnNode) {
          if (fnNode.type === "identifier") {
            const name = getNodeText(fnNode, source);
            if (!localScope.has(name) && !RUST_BUILTIN_VALUES.has(name)) {
              const imp = rustBindings.get(name);
              sink.addRef(
                scopeId,
                name,
                "calls",
                fnNode,
                imp ? [JSON.stringify({ importBinding: imp })] : undefined,
              );
            }
          } else if (fnNode.type === "scoped_identifier") {
            emitScopedCallOrRef(fnNode, "calls");
          } else if (fnNode.type === "field_expression") {
            const recvRaw = getChildByField(fnNode, "value");
            const methodNode = getChildByField(fnNode, "field");
            const methodName = methodNode ? getNodeText(methodNode, source) : "";
            if (recvRaw && methodName) {
              const recv = unwrapValExpr(recvRaw);
              let recvType: string | undefined;
              let initCall: string | undefined;
              let opLabel = getNodeText(recv, source);
              if (recv.type === "identifier") {
                const varName = opLabel;
                recvType = localTypes.get(varName);
                initCall = localInits.get(varName);
              } else if (recv.type === "field_expression") {
                const base = getChildByField(recv, "value");
                const fld = getChildByField(recv, "field");
                if (base && getNodeText(base, source) === "self" && fld && implTypeName) {
                  const fldName = getNodeText(fld, source);
                  recvType = structFields.get(implTypeName)?.get(fldName);
                  opLabel = `self.${fldName}`;
                }
              } else {
                visit(recv);
              }
              const initHead = initCall?.includes(".") ? initCall.split(".")[0] : undefined;
              const imp = recvType
                ? rustBindings.get(recvType)
                : initHead
                  ? rustBindings.get(initHead)
                  : undefined;
              const hintObj: Record<string, unknown> = {};
              if (imp) hintObj.importBinding = imp;
              if (recvType) hintObj.receiverType = recvType;
              if (initCall) hintObj.initCallee = initCall;
              sink.addRef(
                scopeId,
                `${recvType ?? opLabel}.${methodName}`,
                "calls",
                methodNode ?? fnNode,
                Object.keys(hintObj).length > 0 ? [JSON.stringify(hintObj)] : undefined,
              );
            }
          } else {
            visit(fnNode);
          }
        }
        if (argsNode) {
          for (const arg of namedChildrenOf(argsNode)) visitValueArg(arg);
        }
        return;
      }
      if (n.type === "scoped_identifier") {
        emitScopedCallOrRef(n, "references");
        return;
      }
      for (const child of namedChildrenOf(n)) visit(child);
    };

    visit(bodyNode);
  };

  const isDirModFile = /(?:^|\/)(?:lib|main|mod)\.rs$/i.test(sink.filePath);

  const handleUseDeclaration = (node: SyntaxNode, inlineModDepth = 0): void => {
    const line = node.startPosition.row + 1;
    const { isExported } = rustVisibility(node, source);
    const argNode = getChildByField(node, "argument") ?? findNamedChild(node, (c) => c.type !== "visibility_modifier");
    if (!argNode) return;

    const bindings: ImportBindingSpec[] = [];
    const rawModSpecs = new Set<string>();
    collectRustUseBindings(argNode, "", source, line, bindings, rawModSpecs);
    const modSpecs = new Set<string>();
    for (const b of bindings) {
      let spec = adjustSuperSpec(b.moduleSpecifier, inlineModDepth);
      const segs = spec.split("::").filter(Boolean);
      const head = segs[0] ?? "";
      const aliasMod =
        head && head !== "crate" && head !== "super" && head !== "self"
          ? rustBindings.get(head)
          : undefined;
      if (aliasMod) {
        if (aliasMod.isNamespace && aliasMod.moduleSpecifier.startsWith("modPath:")) {
          const restPath = segs.slice(1).join("/");
          if (restPath) {
            const baseDir = aliasMod.moduleSpecifier.slice("modPath:".length).replace(/\.rs$/, "");
            spec = `modPath:${baseDir}/${restPath}`;
          } else {
            spec = aliasMod.moduleSpecifier;
          }
        } else if (aliasMod.moduleSpecifier) {
          const aliasBase =
            aliasMod.importedName && aliasMod.importedName !== "*" && aliasMod.importedName !== "default"
              ? `${aliasMod.moduleSpecifier}::${aliasMod.importedName}`
              : aliasMod.moduleSpecifier;
          spec = segs.length > 1 ? `${aliasBase}::${segs.slice(1).join("::")}` : aliasBase;
        }
      }
      b.moduleSpecifier = spec;
      modSpecs.add(spec);
      if (b.localName && b.localName !== "*") {
        rustBindings.set(b.localName, b);
      }
    }

    for (const modSpec of modSpecs) {
      const modBindings = bindings.filter((b) => b.moduleSpecifier === modSpec);
      sink.addRef(sink.fileNodeId, modSpec, "imports", node, [
        JSON.stringify({
          importStatement: {
            moduleSpecifier: modSpec,
            isTypeOnly: false,
            bindings: modBindings,
          },
        }),
      ]);
      if (isExported || (isDirModFile && inlineModDepth === 0)) {
        const isStar = modBindings.some((b) => b.localName === "*" && b.importedName === "*");
        const reExport: ReExportSpec = {
          moduleSpecifier: modSpec,
          names: modBindings
            .filter((b) => b.localName !== "*")
            .map((b) => ({ exportedName: b.localName, localName: b.importedName })),
          isStar,
          isTypeOnly: false,
          ...(isExported ? {} : { internalOnly: true }),
          line,
        };
        sink.addRef(sink.fileNodeId, modSpec, "exports", node, [JSON.stringify({ reExport })]);
      }
    }
  };

  const processAttributes = (
    declNode: SyntaxNode,
    targetNode: CodeNode,
  ): string[] => {
    const decorators: string[] = [];
    for (const attrItem of collectPrecedingAttributeNodes(declNode)) {
      const attr = findNamedChild(attrItem, (c) => c.type === "attribute");
      if (!attr) continue;
      const attrNameNode = attr.namedChild(0);
      if (!attrNameNode) continue;
      const fullAttrName = getNodeText(attrNameNode, source).trim();
      const shortAttrName = fullAttrName.split("::").pop() ?? fullAttrName;
      const argsTree = getChildByField(attr, "arguments");
      const rawText = getNodeText(attr, source).trim();
      decorators.push(rawText);

      if (shortAttrName === "derive" && argsTree) {
        for (const item of namedChildrenOf(argsTree)) {
          const fullItemText = getNodeText(item, source).trim();
          const tName = normalizeRustTypeName(item, source);
          if (!tName) continue;
          const imp = rustBindings.get(tName);
          const impMod = imp?.moduleSpecifier ?? "";
          const isExternalDerive =
            RUST_EXTERNAL_DERIVES.has(tName) &&
            (!imp || impMod === "serde" || impMod.startsWith("serde::"));
          if (isExternalDerive || fullItemText.startsWith("serde::")) continue;
          sink.addRef(
            targetNode.id,
            tName,
            "implements",
            item,
            imp ? [JSON.stringify({ importBinding: imp })] : undefined,
          );
        }
      } else if (RUST_ROUTE_ATTRS.has(shortAttrName.toLowerCase()) && argsTree) {
        const pathLit = findNamedChild(argsTree, (c) => c.type === "string_literal");
        const routePath = pathLit ? getNodeText(pathLit, source).replace(/^["']|["']$/g, "") : "";
        if (routePath) {
          const routeLabel = `${shortAttrName.toUpperCase()} ${routePath}`;
          const routeNode = sink.makeNode("route", routeLabel, `${targetNode.qualifiedName}:${routeLabel}`, attrItem, {
            isExported: targetNode.isExported,
            signature: routeLabel,
          });
          sink.addContains(sink.fileNodeId, routeNode.id);
          sink.addRef(routeNode.id, targetNode.name, "calls", attrItem);
        }
      }
    }
    if (decorators.length > 0) {
      targetNode.decorators = decorators;
    }
    return decorators;
  };

  const visitRustList = (listNode: SyntaxNode, parentId: string, scopePrefix: string, inlineModDepth = 0): void => {
    for (const child of namedChildrenOf(listNode)) {
      if (child.type === "use_declaration") {
        handleUseDeclaration(child, inlineModDepth);
      } else if (child.type === "mod_item") {
        const nameNode = getChildByField(child, "name");
        const bodyNode = getChildByField(child, "body");
        if (!nameNode) continue;
        const name = getNodeText(nameNode, source);
        const { visibility, isExported } = rustVisibility(child, source);
        if (bodyNode) {
          const qName = scopePrefix ? `${scopePrefix}.${name}` : name;
          const mNode = sink.makeNode("module", name, qName, child, {
            visibility,
            isExported,
            docstring: getPrecedingDocstring(child, source),
          });
          sink.addContains(parentId, mNode.id);
          visitRustList(bodyNode, mNode.id, qName, inlineModDepth + 1);
        } else {
          // Check preceding `#[path = "..."]` attribute on external `mod foo;` declarations
          let explicitModPath: string | undefined;
          for (const attrItem of collectPrecedingAttributeNodes(child)) {
            const attr = findNamedChild(attrItem, (c) => c.type === "attribute");
            const attrNameNode = attr?.namedChild(0);
            if (!attr || !attrNameNode || getNodeText(attrNameNode, source).trim() !== "path") continue;
            const pathLit = findNamedChild(attr, (c) => c.type === "string_literal");
            if (pathLit) {
              const rawPath = getNodeText(pathLit, source).replace(/^["']|["']$/g, "").trim();
              if (rawPath) explicitModPath = rawPath;
            }
          }
          const modSpec = explicitModPath
            ? `modPath:${explicitModPath}`
            : scopePrefix
              ? `mod:${scopePrefix.replaceAll(".", "::")}::${name}`
              : `mod:${name}`;
          rustBindings.set(name, {
            localName: name,
            importedName: "*",
            moduleSpecifier: modSpec,
            isDefault: false,
            isNamespace: true,
            isTypeOnly: false,
            line: child.startPosition.row + 1,
          });
          sink.addRef(sink.fileNodeId, modSpec, "imports", child, [
            JSON.stringify({ rustMod: explicitModPath ? `path:${explicitModPath}` : scopePrefix ? `${scopePrefix.replaceAll(".", "::")}::${name}` : name }),
          ]);
          if (isExported) {
            const reExport: ReExportSpec = {
              moduleSpecifier: modSpec,
              names: [{ exportedName: name, localName: name }],
              isStar: false,
              isTypeOnly: false,
              line: child.startPosition.row + 1,
            };
            sink.addRef(sink.fileNodeId, modSpec, "exports", child, [JSON.stringify({ reExport })]);
          }
        }
      } else if (child.type === "struct_item") {
        const nameNode = getChildByField(child, "name");
        if (!nameNode) continue;
        const name = getNodeText(nameNode, source);
        const qName = scopePrefix ? `${scopePrefix}.${name}` : name;
        const { visibility, isExported } = rustVisibility(child, source);
        const sNode = sink.makeNode("struct", name, qName, child, {
          visibility,
          isExported,
          docstring: getPrecedingDocstring(child, source),
        });
        processAttributes(child, sNode);
        sink.addContains(parentId, sNode.id);
        fileStructNodes.set(name, sNode);
        const fieldMap = new Map<string, string>();
        structFields.set(name, fieldMap);
        const body = getChildByField(child, "body");
        if (body) {
          for (const fld of namedChildrenOf(body)) {
            if (fld.type !== "field_declaration") continue;
            const fn = getChildByField(fld, "name");
            const ft = getChildByField(fld, "type");
            if (fn && ft) {
              const fType = normalizeRustTypeName(ft, source);
              if (fType) fieldMap.set(getNodeText(fn, source), fType);
            }
            if (ft) collectTypeRefs(ft, sNode.id);
          }
        }
      } else if (child.type === "enum_item") {
        const nameNode = getChildByField(child, "name");
        if (!nameNode) continue;
        const name = getNodeText(nameNode, source);
        const qName = scopePrefix ? `${scopePrefix}.${name}` : name;
        const { visibility, isExported } = rustVisibility(child, source);
        const eNode = sink.makeNode("enum", name, qName, child, {
          visibility,
          isExported,
          docstring: getPrecedingDocstring(child, source),
        });
        processAttributes(child, eNode);
        sink.addContains(parentId, eNode.id);
        const body = getChildByField(child, "body");
        if (body) collectTypeRefs(body, eNode.id);
      } else if (child.type === "trait_item") {
        const nameNode = getChildByField(child, "name");
        if (!nameNode) continue;
        const name = getNodeText(nameNode, source);
        const qName = scopePrefix ? `${scopePrefix}.${name}` : name;
        const { visibility, isExported } = rustVisibility(child, source);
        const tNode = sink.makeNode("interface", name, qName, child, {
          visibility,
          isExported,
          docstring: getPrecedingDocstring(child, source),
        });
        sink.addContains(parentId, tNode.id);
        const bounds = getChildByField(child, "bounds");
        if (bounds) {
          for (const bNode of namedChildrenOf(bounds)) {
            const bName = normalizeRustTypeName(bNode, source);
            if (bName) {
              const imp = rustBindings.get(bName);
              sink.addRef(
                tNode.id,
                bName,
                "extends",
                bNode,
                imp ? [JSON.stringify({ importBinding: imp })] : undefined,
              );
            }
          }
        }
        const body = getChildByField(child, "body");
        if (body) {
          for (const m of namedChildrenOf(body)) {
            if (m.type === "function_signature_item" || m.type === "function_item") {
              const mn = getChildByField(m, "name");
              if (!mn) continue;
              const mName = getNodeText(mn, source);
              const params = getChildByField(m, "parameters");
              const ret = getChildByField(m, "return_type");
              const sig = `${params ? getNodeText(params, source) : "()"}${ret ? ` -> ${getNodeText(ret, source)}` : ""}`;
              const mNode = sink.makeNode("method", mName, `${qName}.${mName}`, m, {
                signature: sliceUnits(sig, 200),
                returnType: normalizeRustTypeName(ret, source, name),
                isExported,
                docstring: getPrecedingDocstring(m, source),
              });
              sink.addContains(tNode.id, mNode.id);
              collectTypeRefs(params, mNode.id, name);
              collectTypeRefs(ret, mNode.id, name);
              const mBody = getChildByField(m, "body");
              if (mBody) {
                const lScope = new Set<string>();
                const lTypes = new Map<string, string>();
                collectParams(params, lScope, lTypes, name);
                walkRustBody(mBody, mNode.id, lScope, lTypes, new Map(), name, inlineModDepth);
              }
            }
          }
        }
      } else if (child.type === "type_item") {
        const nameNode = getChildByField(child, "name");
        if (!nameNode) continue;
        const name = getNodeText(nameNode, source);
        const qName = scopePrefix ? `${scopePrefix}.${name}` : name;
        const { visibility, isExported } = rustVisibility(child, source);
        const node = sink.makeNode("type_alias", name, qName, child, {
          visibility,
          isExported,
          docstring: getPrecedingDocstring(child, source),
        });
        sink.addContains(parentId, node.id);
        collectTypeRefs(getChildByField(child, "type"), node.id);
      } else if (child.type === "const_item" || child.type === "static_item") {
        const nameNode = getChildByField(child, "name");
        if (!nameNode) continue;
        const name = getNodeText(nameNode, source);
        const qName = scopePrefix ? `${scopePrefix}.${name}` : name;
        const { visibility, isExported } = rustVisibility(child, source);
        const node = sink.makeNode(
          child.type === "const_item" ? "constant" : "variable",
          name,
          qName,
          child,
          { visibility, isExported, docstring: getPrecedingDocstring(child, source) },
        );
        sink.addContains(parentId, node.id);
        collectTypeRefs(getChildByField(child, "type"), node.id);
      } else if (child.type === "function_item") {
        const nameNode = getChildByField(child, "name");
        if (!nameNode) continue;
        const name = getNodeText(nameNode, source);
        const qName = scopePrefix ? `${scopePrefix}.${name}` : name;
        const { visibility, isExported } = rustVisibility(child, source);
        const params = getChildByField(child, "parameters");
        const ret = getChildByField(child, "return_type");
        const mods = findNamedChild(child, (c) => c.type === "function_modifiers");
        const sig = `${params ? getNodeText(params, source) : "()"}${ret ? ` -> ${getNodeText(ret, source)}` : ""}`;
        const fnNode = sink.makeNode("function", name, qName, child, {
          signature: sliceUnits(sig, 200),
          returnType: normalizeRustTypeName(ret, source),
          visibility,
          isExported,
          isAsync: Boolean(mods && /\basync\b/.test(getNodeText(mods, source))),
          docstring: getPrecedingDocstring(child, source),
        });
        processAttributes(child, fnNode);
        sink.addContains(parentId, fnNode.id);
        collectTypeRefs(params, fnNode.id);
        collectTypeRefs(ret, fnNode.id);
        const body = getChildByField(child, "body");
        if (body) {
          const lScope = new Set<string>();
          const lTypes = new Map<string, string>();
          collectParams(params, lScope, lTypes);
          walkRustBody(body, fnNode.id, lScope, lTypes, new Map(), undefined, inlineModDepth);
        }
      } else if (child.type === "impl_item") {
        const traitNode = getChildByField(child, "trait");
        const typeNode = getChildByField(child, "type");
        const body = getChildByField(child, "body");
        const implTypeName = normalizeRustTypeName(typeNode, source);
        const typeRawName = typeNode ? getNodeText(typeNode, source).replace(/<[\s\S]*$/, "").split("::").pop()?.trim() : undefined;
        const targetType = implTypeName ?? typeRawName ?? "<impl>";
        const qType = scopePrefix ? `${scopePrefix}.${targetType}` : targetType;
        const localStruct = fileStructNodes.get(targetType);
        const methodParentId = localStruct?.id ?? parentId;

        if (traitNode) {
          const traitName = normalizeRustTypeName(traitNode, source);
          if (traitName) {
            const traitImp = rustBindings.get(traitName);
            const structImp = rustBindings.get(targetType);
            if (localStruct) {
              sink.addRef(
                localStruct.id,
                traitName,
                "implements",
                traitNode,
                traitImp ? [JSON.stringify({ importBinding: traitImp })] : undefined,
              );
            } else {
              sink.addRef(sink.fileNodeId, traitName, "implements", traitNode, [
                JSON.stringify({
                  rustImplPair: {
                    structName: targetType,
                    traitName,
                    structImport: structImp,
                    traitImport: traitImp,
                  },
                }),
              ]);
            }
          }
        }

        if (body) {
          for (const m of namedChildrenOf(body)) {
            if (m.type !== "function_item") continue;
            const mn = getChildByField(m, "name");
            if (!mn) continue;
            const mName = getNodeText(mn, source);
            const { visibility, isExported } = rustVisibility(m, source);
            const params = getChildByField(m, "parameters");
            const ret = getChildByField(m, "return_type");
            const mods = findNamedChild(m, (c) => c.type === "function_modifiers");
            const sig = `${params ? getNodeText(params, source) : "()"}${ret ? ` -> ${getNodeText(ret, source)}` : ""}`;
            const mNode = sink.makeNode("method", mName, `${qType}.${mName}`, m, {
              signature: sliceUnits(sig, 200),
              returnType: normalizeRustTypeName(ret, source, targetType),
              visibility,
              isExported: isExported || Boolean(traitNode),
              isAsync: Boolean(mods && /\basync\b/.test(getNodeText(mods, source))),
              docstring: getPrecedingDocstring(m, source),
            });
            sink.addContains(methodParentId, mNode.id);
            collectTypeRefs(params, mNode.id, targetType);
            collectTypeRefs(ret, mNode.id, targetType);
            const mBody = getChildByField(m, "body");
            if (mBody) {
              const lScope = new Set<string>();
              const lTypes = new Map<string, string>();
              collectParams(params, lScope, lTypes, targetType);
              walkRustBody(mBody, mNode.id, lScope, lTypes, new Map(), targetType, inlineModDepth);
            }
          }
        }
      }
    }
  };

  visitRustList(root, sink.fileNodeId, "");
}
