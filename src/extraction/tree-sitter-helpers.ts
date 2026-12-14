import { createHash } from "node:crypto";
import type { Node as SyntaxNode } from "web-tree-sitter";
import type { CodeNodeKind } from "./types.js";

export function generateNodeId(
  filePath: string,
  kind: CodeNodeKind,
  name: string,
  line: number,
): string {
  const hash = createHash("sha256")
    .update(`${filePath}:${kind}:${name}:${line}`)
    .digest("hex")
    .slice(0, 32);
  return `${kind}:${hash}`;
}

export class NodeIdAllocator {
  private firstColumns = new Map<string, number>();

  generate(
    filePath: string,
    kind: CodeNodeKind,
    name: string,
    line: number,
    column: number,
  ): string {
    const id = generateNodeId(filePath, kind, name, line);
    const firstColumn = this.firstColumns.get(id);
    if (firstColumn === undefined) {
      this.firstColumns.set(id, column);
      return id;
    }
    return firstColumn === column ? id : `${id}:${column}`;
  }
}

export function sliceUnits(text: string, units: number): string {
  if (text.length <= units) return text;
  const last = text.charCodeAt(units - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? units - 1 : units);
}

export const INIT_SIGNATURE_CHARS = 100;

export function initSignature(text: string | undefined): string | undefined {
  if (!text) return undefined;
  return `= ${sliceUnits(text, INIT_SIGNATURE_CHARS)}${text.length >= INIT_SIGNATURE_CHARS ? "..." : ""}`;
}

export function* childrenOf(node: SyntaxNode): Generator<SyntaxNode, void, undefined> {
  const cursor = node.walk();
  try {
    if (!cursor.gotoFirstChild()) return;
    do {
      yield cursor.currentNode;
    } while (cursor.gotoNextSibling());
  } finally {
    cursor.delete();
  }
}

export function* namedChildrenOf(node: SyntaxNode): Generator<SyntaxNode, void, undefined> {
  const cursor = node.walk();
  try {
    if (!cursor.gotoFirstChild()) return;
    do {
      if (cursor.nodeIsNamed) yield cursor.currentNode;
    } while (cursor.gotoNextSibling());
  } finally {
    cursor.delete();
  }
}

export function findNamedChild(
  node: SyntaxNode,
  predicate: (child: SyntaxNode) => boolean,
): SyntaxNode | undefined {
  for (const child of namedChildrenOf(node)) {
    if (predicate(child)) return child;
  }
  return undefined;
}

export function getNodeText(node: SyntaxNode, source: string): string {
  return source.slice(node.startIndex, node.endIndex);
}

export function getChildByField(node: SyntaxNode, fieldName: string): SyntaxNode | null {
  return node.childForFieldName(fieldName);
}

export const BUILTIN_TYPE_NAMES: ReadonlySet<string> = new Set([
  // TS / JS
  "any", "unknown", "never", "void", "null", "undefined", "boolean", "number", "string",
  "symbol", "bigint", "object", "Promise", "Array", "ReadonlyArray", "Record", "Partial",
  "Required", "Readonly", "Pick", "Omit", "Exclude", "Extract", "NonNullable", "ReturnType",
  "Parameters", "ConstructorParameters", "InstanceType", "Map", "Set", "WeakMap", "WeakSet",
  "Error", "Date", "RegExp", "Buffer", "Uint8Array", "URL", "URLSearchParams", "Iterable",
  "AsyncIterable", "IterableIterator", "Generator", "AsyncGenerator", "JSX",
  // Go
  "bool", "byte", "comparable", "complex64", "complex128", "error", "float32", "float64",
  "int", "int8", "int16", "int32", "int64", "rune", "uint", "uint8", "uint16", "uint32",
  "uint64", "uintptr",
  // Python / Java / Rust / C++
  "str", "bytes", "float", "list", "dict", "tuple", "set", "frozenset", "Optional",
  "List", "Dict", "Set", "Tuple", "Union", "Any", "Callable", "Sequence", "Mapping",
  "String", "Integer", "Boolean", "Object", "Class", "Void", "Vec", "Option", "Result",
  "Box", "Arc", "Rc", "Self", "self", "cls", "super", "this",
]);

const DOCSTRING_WRAPPER_TYPES = new Set([
  "export_statement",
  "decorated_definition",
  "lexical_declaration",
  "variable_declaration",
]);

function cleanCommentMarkers(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*\/\*\*?/, "")
        .replace(/\*\/\s*$/, "")
        .replace(/^\s*\*\s?/, "")
        .replace(/^\s*(?:\/\/\/?|#|--)\s?/, "")
        .trimEnd(),
    )
    .filter((line) => line.length > 0)
    .join("\n")
    .trim();
}

export function getPrecedingDocstring(node: SyntaxNode, source: string): string | undefined {
  let anchor = node;
  while (anchor.parent && DOCSTRING_WRAPPER_TYPES.has(anchor.parent.type)) {
    anchor = anchor.parent;
  }
  let sibling = anchor.previousNamedSibling;
  const comments: SyntaxNode[] = [];
  while (sibling) {
    if (
      sibling.type === "comment" ||
      sibling.type === "line_comment" ||
      sibling.type === "block_comment" ||
      sibling.type === "documentation_comment"
    ) {
      // Stop if separated by more than 1 blank line
      const nextLine = comments.length ? comments[0]!.startPosition.row : anchor.startPosition.row;
      if (nextLine - sibling.endPosition.row > 2) break;
      comments.unshift(sibling);
      sibling = sibling.previousNamedSibling;
    } else {
      break;
    }
  }
  if (!comments.length) return undefined;
  const cleaned = comments.map((c) => cleanCommentMarkers(getNodeText(c, source))).filter(Boolean).join("\n");
  return cleaned ? sliceUnits(cleaned, 400) : undefined;
}

export const GO_BUILTIN_VALUE_NAMES: ReadonlySet<string> = new Set([
  "_", "nil", "true", "false", "iota", "append", "cap", "clear", "close",
  "complex", "copy", "delete", "imag", "len", "make", "max", "min", "new",
  "panic", "print", "println", "real", "recover",
]);

export function normalizePyTypeName(node: SyntaxNode | null, source: string): string | undefined {
  if (!node) return undefined;
  let text = getNodeText(node, source).replace(/^:\s*/, "").replace(/^->\s*/, "").trim();
  // Handle `Optional[T]`, `List[T]`, `Sequence[T]`, `Annotated[T, ...]`
  const optMatch = /^(?:Optional|Annotated|Sequence|Iterable|List|list|set|Set)<\s*([^,>\]]+)|^(?:Optional|Annotated|Sequence|Iterable|List|list|set|Set)\[\s*([^,\]]+)/.exec(text);
  if (optMatch) text = (optMatch[1] ?? optMatch[2] ?? text).trim();
  // Handle `T | None` / `None | T`
  if (text.includes("|")) {
    const nonNone = text
      .split("|")
      .map((s) => s.trim())
      .filter((s) => s && s !== "None");
    if (nonNone.length === 1) text = nonNone[0]!;
  }
  text = text.replace(/\[.*\]$/, "").trim();
  const tail = text.split(".").pop()?.trim();
  if (!tail || BUILTIN_TYPE_NAMES.has(tail) || tail === "None" || !/^[A-Za-z_]\w*$/.test(tail)) {
    return undefined;
  }
  return tail;
}

export function extractGenericImportSpecifiers(rawText: string, nodeType: string): string[] {
  const clean = rawText.replace(/\s+/g, " ").trim();
  if (nodeType === "preproc_include") {
    const quoted = /"([^"]+)"/.exec(clean);
    return quoted?.[1] ? [quoted[1]] : [];
  }
  if (nodeType === "use_declaration") {
    const body = clean.replace(/^use\s+/, "").replace(/;$/, "").trim();
    const braceMatch = /^(.+?)::\{([^}]+)\}$/.exec(body);
    if (braceMatch?.[1] && braceMatch[2]) {
      const prefix = braceMatch[1].trim();
      return braceMatch[2]
        .split(",")
        .map((part) => part.trim().split(/\s+as\s+/)[0]?.trim())
        .filter((part): part is string => Boolean(part && part !== "*"))
        .map((part) => (part === "self" ? prefix : `${prefix}::${part}`));
    }
    const single = body.split(/\s+as\s+/)[0]?.trim();
    return single ? [single] : [];
  }
  const stripped = clean
    .replace(/^(?:import\s+static|import|using\s+static|using|require|use|include)\s+/, "")
    .replace(/;$/, "")
    .replace(/\s+as\s+[A-Za-z_]\w*$/, "")
    .trim();
  const quoted = /^["']([^"']+)["']$/.exec(stripped);
  const spec = quoted?.[1] ?? stripped;
  return spec && !spec.includes(" ") ? [spec] : [];
}

export function normalizeGenericCallRef(rawText: string): string | null {
  const noArgs = rawText.replace(/\(.*$/, "").trim();
  const parts = noArgs
    .split(/::|\./)
    .map((p) => p.replace(/<.*>$/, "").trim())
    .filter((p) => /^[A-Za-z_]\w*$/.test(p));
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0]!;
  return `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
}
