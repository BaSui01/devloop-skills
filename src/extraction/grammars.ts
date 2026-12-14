import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Language as WasmLanguage, Parser } from "web-tree-sitter";
import type { ExtractionError, SupportedLanguage } from "./types.js";

export type GrammarLanguage =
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
  | "css"
  | "html"
  | "json"
  | "bash";

const WASM_GRAMMAR_FILES: Record<GrammarLanguage, string> = {
  typescript: "tree-sitter-typescript.wasm",
  tsx: "tree-sitter-tsx.wasm",
  javascript: "tree-sitter-javascript.wasm",
  jsx: "tree-sitter-javascript.wasm",
  go: "tree-sitter-go.wasm",
  python: "tree-sitter-python.wasm",
  rust: "tree-sitter-rust.wasm",
  java: "tree-sitter-java.wasm",
  c: "tree-sitter-c.wasm",
  cpp: "tree-sitter-cpp.wasm",
  csharp: "tree-sitter-c_sharp.wasm",
  php: "tree-sitter-php.wasm",
  ruby: "tree-sitter-ruby.wasm",
  kotlin: "tree-sitter-kotlin.wasm",
  swift: "tree-sitter-swift.wasm",
  scala: "tree-sitter-scala.wasm",
  lua: "tree-sitter-lua.wasm",
  solidity: "tree-sitter-solidity.wasm",
  css: "tree-sitter-css.wasm",
  html: "tree-sitter-html.wasm",
  json: "tree-sitter-json.wasm",
  bash: "tree-sitter-bash.wasm",
};

export const EXTENSION_MAP: Record<string, SupportedLanguage> = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "tsx",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "jsx",
  ".go": "go",
  ".py": "python",
  ".pyw": "python",
  ".rs": "rust",
  ".java": "java",
  ".c": "c",
  ".h": "c",
  ".cpp": "cpp",
  ".cc": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".hxx": "cpp",
  ".cs": "csharp",
  ".php": "php",
  ".rb": "ruby",
  ".rake": "ruby",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".swift": "swift",
  ".scala": "scala",
  ".sc": "scala",
  ".lua": "lua",
  ".sol": "solidity",
  ".vue": "vue",
  ".svelte": "svelte",
  ".astro": "astro",
  ".css": "css",
  ".scss": "css",
  ".less": "css",
  ".sass": "css",
  ".html": "html",
  ".htm": "html",
  ".json": "json",
  ".jsonc": "json",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".sql": "sql",
  ".sh": "bash",
  ".bash": "bash",
  ".md": "markdown",
  ".mdx": "markdown",
};

const __extractionDir = dirname(fileURLToPath(import.meta.url));
const parserCache = new Map<GrammarLanguage, Parser>();
const languageCache = new Map<GrammarLanguage, WasmLanguage>();
const unavailableGrammarErrors = new Map<GrammarLanguage, string>();
let parserInitPromise: Promise<void> | null = null;
let parserInitialized = false;

function resolveCoreWasmPath(): string {
  const candidates = [
    join(__extractionDir, "wasm", "tree-sitter.wasm"),
    resolve(__extractionDir, "../../node_modules/web-tree-sitter/tree-sitter.wasm"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error("Unable to locate tree-sitter.wasm");
}

export function resolveGrammarWasmPath(lang: GrammarLanguage): string {
  const file = WASM_GRAMMAR_FILES[lang];
  const candidates = [
    join(__extractionDir, "wasm", file),
    resolve(__extractionDir, "../../node_modules/tree-sitter-wasms/out", file),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`Unable to locate WASM grammar file: ${file}`);
}

export function hasFlowPragma(source: string): boolean {
  const head = source.slice(0, 512);
  return /@flow\b/.test(head);
}

export function detectLanguage(filePath: string, source?: string): SupportedLanguage {
  const ext = extname(filePath).toLowerCase();
  const lang = EXTENSION_MAP[ext] ?? "unknown";
  if ((lang === "javascript" || lang === "jsx") && source && hasFlowPragma(source)) {
    return "tsx";
  }
  return lang;
}

export function isGrammarBackedLanguage(language: SupportedLanguage): language is GrammarLanguage {
  return Object.hasOwn(WASM_GRAMMAR_FILES, language);
}

export function isFileLevelOnlyLanguage(language: SupportedLanguage): boolean {
  return (
    language === "yaml" ||
    language === "json" ||
    language === "css" ||
    language === "html" ||
    language === "sql" ||
    language === "bash" ||
    language === "markdown" ||
    language === "unknown"
  );
}

export function grammarLanguagesFor(language: SupportedLanguage): GrammarLanguage[] {
  if (language === "vue" || language === "svelte" || language === "astro") {
    return ["typescript", "tsx", "javascript"];
  }
  if (isGrammarBackedLanguage(language)) {
    return [language];
  }
  return [];
}

export async function initGrammars(): Promise<void> {
  if (parserInitialized) return;
  if (!parserInitPromise) {
    parserInitPromise = Parser.init({
      locateFile: () => resolveCoreWasmPath(),
    }).then(() => {
      parserInitialized = true;
    });
  }
  await parserInitPromise;
}

export async function readGrammarWasmBytes(
  languages: readonly SupportedLanguage[],
): Promise<Record<string, Uint8Array>> {
  const out: Record<string, Uint8Array> = {};
  const needed = new Set<GrammarLanguage>();
  for (const lang of languages) {
    for (const gl of grammarLanguagesFor(lang)) needed.add(gl);
  }
  for (const lang of needed) {
    try {
      const buf = await readFile(resolveGrammarWasmPath(lang));
      out[lang] = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      unavailableGrammarErrors.set(lang, msg);
    }
  }
  return out;
}

export async function loadGrammarsForLanguages(
  languages: readonly SupportedLanguage[],
  preloadedBytes?: Record<string, Uint8Array>,
): Promise<void> {
  await initGrammars();
  const toLoad = new Set<GrammarLanguage>();
  for (const lang of languages) {
    for (const gl of grammarLanguagesFor(lang)) {
      if (!languageCache.has(gl) && !unavailableGrammarErrors.has(gl)) {
        toLoad.add(gl);
      }
    }
  }
  // Load sequentially to prevent Emscripten WASM loader races
  for (const lang of toLoad) {
    try {
      const bytes = preloadedBytes?.[lang] ?? new Uint8Array(await readFile(resolveGrammarWasmPath(lang)));
      const loaded = await WasmLanguage.load(bytes);
      languageCache.set(lang, loaded);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      unavailableGrammarErrors.set(lang, msg);
    }
  }
}

export function getParser(language: GrammarLanguage): Parser | null {
  const cached = parserCache.get(language);
  if (cached) return cached;
  const wasmLang = languageCache.get(language);
  if (!wasmLang) return null;
  const parser = new Parser();
  parser.setLanguage(wasmLang);
  parserCache.set(language, parser);
  return parser;
}

export function resetParser(language: GrammarLanguage): void {
  const old = parserCache.get(language);
  if (old) {
    old.delete();
    parserCache.delete(language);
  }
}

export function clearParserCache(): void {
  for (const parser of parserCache.values()) {
    parser.delete();
  }
  parserCache.clear();
  unavailableGrammarErrors.clear();
}

export function getUnavailableGrammarError(language: GrammarLanguage): string | undefined {
  return unavailableGrammarErrors.get(language);
}

export function hasGrammarLoadFailure(errors: readonly ExtractionError[] | undefined): boolean {
  return Boolean(errors?.some((e) => e.code === "parser_error"));
}
