import { existsSync, readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import type { SupportedLanguage } from "../extraction/types.js";

const EXTENSION_RESOLUTION: Readonly<Record<string, readonly string[]>> = {
  typescript: [".ts", ".tsx", ".d.ts", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", "/index.ts", "/index.tsx", "/index.d.ts", "/index.js", "/index.jsx"],
  tsx: [".tsx", ".ts", ".d.ts", ".mts", ".cts", ".jsx", ".js", "/index.tsx", "/index.ts", "/index.jsx", "/index.js"],
  javascript: [".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", "/index.js", "/index.jsx", "/index.mjs", "/index.ts", "/index.tsx"],
  jsx: [".jsx", ".js", ".tsx", ".ts", "/index.jsx", "/index.js", "/index.tsx", "/index.ts"],
  vue: [".ts", ".js", ".vue", ".tsx", ".jsx", "/index.ts", "/index.js", "/index.vue"],
  svelte: [".ts", ".js", ".svelte", ".tsx", ".jsx", "/index.ts", "/index.js", "/index.svelte"],
  astro: [".ts", ".js", ".astro", ".tsx", ".jsx", "/index.ts", "/index.js", "/index.astro"],
  python: [".py", "/__init__.py"],
  go: [".go"],
  rust: [".rs", "/mod.rs"],
  java: [".java"],
  c: [".h", ".c"],
  cpp: [".h", ".hpp", ".hxx", ".cpp", ".cc", ".cxx"],
  csharp: [".cs"],
  php: [".php"],
  ruby: [".rb"],
  kotlin: [".kt", ".kts"],
  swift: [".swift"],
  scala: [".scala", ".sc"],
  lua: [".lua"],
  solidity: [".sol"],
};

const JS_EXTENSION_REWRITE: Readonly<Record<string, readonly string[]>> = {
  ".js": [".ts", ".tsx", ".d.ts", ".js", ".jsx"],
  ".jsx": [".tsx", ".ts", ".jsx", ".js"],
  ".mjs": [".mts", ".ts", ".mjs", ".js"],
  ".cjs": [".cts", ".ts", ".cjs", ".js"],
};

const GO_STDLIB_PREFIXES = new Set([
  "archive", "bufio", "builtin", "bytes", "cmp", "compress", "container", "context",
  "crypto", "database", "debug", "embed", "encoding", "errors", "expvar", "flag",
  "fmt", "go", "hash", "html", "image", "index", "io", "iter", "log", "maps",
  "math", "mime", "net", "os", "path", "plugin", "reflect", "regexp", "runtime",
  "slices", "sort", "strconv", "strings", "structs", "sync", "syscall", "testing",
  "text", "time", "unicode", "unique", "unsafe", "weak",
]);

const PYTHON_STDLIB_MODULES = new Set([
  "abc", "argparse", "ast", "asyncio", "base64", "collections", "concurrent", "contextlib",
  "copy", "csv", "ctypes", "dataclasses", "datetime", "decimal", "enum", "functools",
  "glob", "hashlib", "heapq", "http", "importlib", "inspect", "io", "itertools", "json",
  "logging", "math", "multiprocessing", "os", "pathlib", "pickle", "platform", "queue",
  "random", "re", "shutil", "signal", "socket", "sqlite3", "ssl", "stat", "string",
  "subprocess", "sys", "tempfile", "textwrap", "threading", "time", "traceback", "typing",
  "unittest", "urllib", "uuid", "warnings", "weakref", "xml", "zipfile",
]);

export interface GoModuleInfo {
  moduleName: string;
  dir: string;
  replaces: ReadonlyMap<string, string>;
}

export interface CargoCrateInfo {
  name: string;
  crateDir: string;
  srcRoot: string;
}

interface TsAliasConfig {
  baseDir: string;
  baseUrl?: string;
  paths: ReadonlyArray<{ pattern: string; prefix: string; suffix: string; targets: string[] }>;
}

function normalizePosix(p: string): string {
  return p.replaceAll("\\", "/").replace(/\/+/g, "/").replace(/^\.\//, "");
}

function stripJsonc(raw: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i]!;
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === "\"") inString = false;
      i += 1;
      continue;
    }
    if (ch === "\"") {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i + 1 < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function readJsoncSafe(absPath: string): Record<string, unknown> | null {
  try {
    const raw = readFileSync(absPath, "utf8");
    const parsed: unknown = JSON.parse(stripJsonc(raw));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

const NON_CODE_ASSET_EXT_RE =
  /\.(?:png|jpe?g|gif|webp|avif|ico|bmp|svg|tiff?|woff2?|ttf|eot|otf|mp3|wav|ogg|flac|mp4|webm|mov|avi|pdf|wasm|bin|dat)(?:[?#].*)?$/i;

export class WorkspaceImportResolver {
  private readonly indexedSet: Set<string>;
  private readonly lowerMap = new Map<string, string>();
  private readonly goModules = new Map<string, GoModuleInfo | null>();
  private readonly goFilesByDir = new Map<string, string[]>();
  private readonly cargoCrates = new Map<string, CargoCrateInfo>();
  private readonly cargoCrateByDir = new Map<string, CargoCrateInfo>();
  private readonly tsConfigs = new Map<string, TsAliasConfig | null>();
  private readonly packageNameMap = new Map<string, string>();
  private readonly rustModPathParents = new Map<string, string>();
  private readonly resolveCache = new Map<string, string[]>();
  private readonly rootPythonSubroots: string[] = [];

  constructor(
    private readonly projectRoot: string,
    indexedPaths: Iterable<string>,
  ) {
    this.indexedSet = new Set<string>();
    const cargoTomls: string[] = [];
    for (const raw of indexedPaths) {
      const p = normalizePosix(raw);
      this.indexedSet.add(p);
      this.lowerMap.set(p.toLowerCase(), p);
      if (p.endsWith(".go")) {
        const dir = posix.dirname(p);
        const list = this.goFilesByDir.get(dir) ?? [];
        list.push(p);
        this.goFilesByDir.set(dir, list);
      }
      if (posix.basename(p) === "package.json") {
        this.indexPackageJson(p);
      }
      if (posix.basename(p) === "Cargo.toml") {
        cargoTomls.push(p);
      }
    }
    for (const ct of cargoTomls) {
      this.indexCargoToml(ct);
    }
    for (const p of this.indexedSet) {
      if (p.endsWith("/__init__.py")) {
        const topDir = p.split("/")[0];
        if (topDir && !this.rootPythonSubroots.includes(topDir)) {
          this.rootPythonSubroots.push(topDir);
        }
      }
    }
  }

  registerRustModPathParent(targetFilePath: string, ownerFilePath: string): void {
    const t = normalizePosix(targetFilePath);
    const o = normalizePosix(ownerFilePath);
    if (!t || !o || t === o) return;
    this.rustModPathParents.set(t, o);
    const tDirPrefix = `rust\0${posix.dirname(t)}\0`;
    for (const k of this.resolveCache.keys()) {
      if (k.startsWith(tDirPrefix) || k.startsWith(`rust\0${t}\0`)) {
        this.resolveCache.delete(k);
      }
    }
  }

  hasFile(relPath: string): string | null {
    const clean = normalizePosix(relPath);
    if (this.indexedSet.has(clean)) return clean;
    return this.lowerMap.get(clean.toLowerCase()) ?? null;
  }

  getGoPackageFiles(relDir: string, includeTests = false): string[] {
    const cleanDir = relDir === "" || relDir === "." ? "." : normalizePosix(relDir);
    const list = this.goFilesByDir.get(cleanDir) ?? [];
    return includeTests ? [...list] : list.filter((f) => !f.endsWith("_test.go"));
  }

  isDefinitelyExternal(specifier: string, language: SupportedLanguage): boolean {
    if (!specifier) return true;
    if (specifier.startsWith("node:") || specifier.startsWith("bun:") || specifier.startsWith("jsr:") || specifier.startsWith("http://") || specifier.startsWith("https://")) {
      return true;
    }
    if (language === "go") {
      const firstSeg = specifier.split("/")[0] ?? "";
      if (GO_STDLIB_PREFIXES.has(firstSeg)) return true;
      return false;
    }
    if (language === "python") {
      if (specifier.startsWith(".")) return false;
      const rootPkg = specifier.split(".")[0] ?? "";
      return PYTHON_STDLIB_MODULES.has(rootPkg);
    }
    if (language === "java" || language === "kotlin" || language === "scala") {
      return /^(?:java|javax|jakarta|kotlin|kotlinx|scala|android|androidx)\./.test(specifier);
    }
    if (language === "rust") {
      return /^(?:std|core|alloc|proc_macro|test)(?:::|$)/u.test(specifier);
    }
    if (language === "csharp") {
      return /^(?:System|Microsoft)\b/.test(specifier);
    }
    return false;
  }

  looksWorkspaceLocal(fromFilePath: string, specifier: string, language: SupportedLanguage): boolean {
    if (!specifier || this.isDefinitelyExternal(specifier, language)) return false;
    if (language !== "rust" && NON_CODE_ASSET_EXT_RE.test(specifier)) {
      return false;
    }
    if (specifier.startsWith("./") || specifier.startsWith("../") || specifier.startsWith("/") || specifier.startsWith("@/") || specifier.startsWith("~/")) {
      return true;
    }
    const normFrom = normalizePosix(fromFilePath);
    const fromDir = posix.dirname(normFrom);
    if (language === "go") {
      const mod = this.findNearestGoMod(fromDir);
      if (mod && (specifier === mod.moduleName || specifier.startsWith(`${mod.moduleName}/`))) {
        return true;
      }
      return false;
    }
    if (language === "python") {
      if (specifier.startsWith(".")) return true;
      const rootPkg = (specifier.split(".")[0] ?? "").trim();
      if (!rootPkg || /\s/.test(specifier)) return false;
      if (
        this.hasFile(`${rootPkg}.py`) ||
        this.hasFile(`${rootPkg}/__init__.py`) ||
        this.hasFile(posix.join(fromDir === "." ? "" : fromDir, `${rootPkg}.py`)) ||
        this.hasFile(posix.join(fromDir === "." ? "" : fromDir, `${rootPkg}/__init__.py`))
      ) {
        return true;
      }
      for (const sub of this.rootPythonSubroots) {
        if (this.hasFile(`${sub}/${rootPkg}.py`) || this.hasFile(`${sub}/${rootPkg}/__init__.py`)) {
          return true;
        }
      }
      return false;
    }
    if (language === "rust") {
      if (specifier.startsWith("mod:") || /^(?:crate|self|super)(?:::|$)/u.test(specifier)) {
        return true;
      }
      const head = (specifier.split("::")[0] ?? "").replaceAll("-", "_");
      return Boolean(head && this.cargoCrates.has(head));
    }
    if (language === "java" || language === "kotlin" || language === "scala") {
      return specifier.includes(".") && !this.isDefinitelyExternal(specifier, language);
    }
    const tsCfg = this.findNearestTsConfig(fromDir);
    if (tsCfg) {
      for (const mapping of tsCfg.paths) {
        if (matchPathPattern(specifier, mapping.prefix, mapping.suffix) !== null) return true;
      }
    }
    for (const pkgName of this.packageNameMap.keys()) {
      if (specifier === pkgName || specifier.startsWith(`${pkgName}/`)) return true;
    }
    return false;
  }

  resolveImport(fromFilePath: string, specifier: string, language: SupportedLanguage): string[] {
    const normFrom = normalizePosix(fromFilePath);
    const cacheKey =
      language === "rust" && this.rustModPathParents.has(normFrom)
        ? `rust\0${normFrom}\0${specifier}`
        : `${language}\0${posix.dirname(normFrom)}\0${specifier}`;
    const cached = this.resolveCache.get(cacheKey);
    if (cached) return cached;

    let resolved: string[] = [];
    if (language === "go") {
      resolved = this.resolveGoImport(normFrom, specifier);
    } else if (language === "python") {
      resolved = this.resolvePythonImport(normFrom, specifier);
    } else if (language === "rust") {
      resolved = this.resolveRustImport(normFrom, specifier);
    } else if (language === "java" || language === "kotlin" || language === "scala") {
      resolved = this.resolveJvmImport(normFrom, specifier, language);
    } else {
      resolved = this.resolveJsLikeImport(normFrom, specifier, language);
    }
    this.resolveCache.set(cacheKey, resolved);
    return resolved;
  }

  // ---------------------------------------------------------------------------
  // JS / TS / JSX / TSX / SFC / Generic
  // ---------------------------------------------------------------------------

  private resolveJsLikeImport(fromFile: string, specifier: string, language: SupportedLanguage): string[] {
    if (!specifier || specifier.startsWith("node:") || specifier.startsWith("data:")) return [];
    const cleanSpec = specifier.replace(/[?#][^?#]*$/, "");
    if (!cleanSpec) return [];

    const fromDir = posix.dirname(fromFile);
    const exts = EXTENSION_RESOLUTION[language] ?? EXTENSION_RESOLUTION.typescript!;

    // 1. Relative path
    if (cleanSpec.startsWith("./") || cleanSpec.startsWith("../") || cleanSpec === "." || cleanSpec === "..") {
      const base = normalizePosix(posix.join(fromDir === "." ? "" : fromDir, cleanSpec));
      const hit = this.probeCandidatePath(base, exts);
      return hit ? [hit] : [];
    }

    // 2. Repo-relative / leading-slash path
    if (cleanSpec.startsWith("/")) {
      const hit = this.probeCandidatePath(cleanSpec.slice(1), exts);
      return hit ? [hit] : [];
    }

    // 3. tsconfig / jsconfig baseUrl + paths
    const tsCfg = this.findNearestTsConfig(fromDir);
    if (tsCfg) {
      for (const mapping of tsCfg.paths) {
        const matched = matchPathPattern(cleanSpec, mapping.prefix, mapping.suffix);
        if (matched === null) continue;
        for (const targetPattern of mapping.targets) {
          const substituted = targetPattern.replace("*", matched);
          const relTarget = normalizePosix(posix.join(tsCfg.baseDir === "." ? "" : tsCfg.baseDir, substituted));
          const hit = this.probeCandidatePath(relTarget, exts);
          if (hit) return [hit];
        }
      }
      if (tsCfg.baseUrl !== undefined) {
        const baseRoot = normalizePosix(
          posix.join(tsCfg.baseDir === "." ? "" : tsCfg.baseDir, tsCfg.baseUrl === "." ? "" : tsCfg.baseUrl),
        );
        const relTarget = normalizePosix(posix.join(baseRoot, cleanSpec));
        const hit = this.probeCandidatePath(relTarget, exts);
        if (hit) return [hit];
      }
    }

    // 4. Local workspace package name match (monorepos)
    for (const [pkgName, pkgDir] of this.packageNameMap) {
      if (cleanSpec === pkgName || cleanSpec.startsWith(`${pkgName}/`)) {
        const sub = cleanSpec === pkgName ? "" : cleanSpec.slice(pkgName.length + 1);
        if (!sub) {
          for (const entry of ["src/index", "index", "dist/index"]) {
            const hit = this.probeCandidatePath(normalizePosix(posix.join(pkgDir === "." ? "" : pkgDir, entry)), exts);
            if (hit) return [hit];
          }
        } else {
          const hit = this.probeCandidatePath(
            normalizePosix(posix.join(pkgDir === "." ? "" : pkgDir, sub)),
            exts,
          );
          if (hit) return [hit];
          const srcHit = this.probeCandidatePath(
            normalizePosix(posix.join(pkgDir === "." ? "" : pkgDir, "src", sub)),
            exts,
          );
          if (srcHit) return [srcHit];
        }
      }
    }

    // 5. Direct repo-root relative lookup (e.g. Go-style or src/...)
    if (cleanSpec.includes("/") && !cleanSpec.startsWith("@")) {
      const hit = this.probeCandidatePath(normalizePosix(cleanSpec), exts);
      if (hit) return [hit];
    }

    return [];
  }

  private probeCandidatePath(basePath: string, exts: readonly string[]): string | null {
    const clean = normalizePosix(basePath).replace(/\/+$/, "");
    if (!clean) {
      for (const idxExt of ["/index.ts", "/index.tsx", "/index.js", "/index.jsx"]) {
        const exact = this.hasFile(idxExt.slice(1));
        if (exact) return exact;
      }
      return null;
    }

    // ESM TS extension rewriting: importing `./foo.js` -> `./foo.ts`
    const ext = posix.extname(clean).toLowerCase();
    const rewrites = JS_EXTENSION_REWRITE[ext];
    if (rewrites) {
      const stem = clean.slice(0, clean.length - ext.length);
      for (const rw of rewrites) {
        const match = this.hasFile(stem + rw);
        if (match) return match;
      }
    }

    const direct = this.hasFile(clean);
    if (direct) return direct;

    for (const suffix of exts) {
      const match = this.hasFile(clean + suffix);
      if (match) return match;
    }

    return null;
  }

  // ---------------------------------------------------------------------------
  // Go
  // ---------------------------------------------------------------------------

  private resolveGoImport(fromFile: string, importPath: string): string[] {
    if (!importPath) return [];
    const firstSeg = importPath.split("/")[0] ?? "";
    if (GO_STDLIB_PREFIXES.has(firstSeg)) return [];

    const fromDir = posix.dirname(fromFile);
    if (importPath.startsWith("./") || importPath.startsWith("../")) {
      const targetDir = normalizePosix(posix.join(fromDir === "." ? "" : fromDir, importPath));
      return this.getGoPackageFiles(targetDir, false);
    }

    const mod = this.findNearestGoMod(fromDir);
    if (!mod) return [];

    // Check replace directives first
    for (const [oldMod, replaceTarget] of mod.replaces) {
      if (importPath === oldMod || importPath.startsWith(`${oldMod}/`)) {
        const sub = importPath === oldMod ? "" : importPath.slice(oldMod.length + 1);
        const relDir = normalizePosix(posix.join(mod.dir === "." ? "" : mod.dir, replaceTarget, sub));
        const files = this.getGoPackageFiles(relDir, false);
        if (files.length > 0) return files;
      }
    }

    if (importPath === mod.moduleName) {
      return this.getGoPackageFiles(mod.dir, false);
    }
    if (importPath.startsWith(`${mod.moduleName}/`)) {
      const sub = importPath.slice(mod.moduleName.length + 1);
      const relDir = normalizePosix(posix.join(mod.dir === "." ? "" : mod.dir, sub));
      return this.getGoPackageFiles(relDir, false);
    }

    return [];
  }

  private findNearestGoMod(startDir: string): GoModuleInfo | null {
    let cur = startDir || ".";
    const visited: string[] = [];
    while (true) {
      if (this.goModules.has(cur)) {
        const hit = this.goModules.get(cur) ?? null;
        for (const v of visited) this.goModules.set(v, hit);
        return hit;
      }
      visited.push(cur);
      const relGoMod = cur === "." ? "go.mod" : `${cur}/go.mod`;
      if (this.hasFile(relGoMod) || existsSync(resolve(this.projectRoot, relGoMod))) {
        const parsed = this.parseGoMod(relGoMod, cur);
        for (const v of visited) this.goModules.set(v, parsed);
        return parsed;
      }
      if (cur === "." || cur === "") break;
      const parent = posix.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    for (const v of visited) this.goModules.set(v, null);
    return null;
  }

  private parseGoMod(relGoMod: string, dir: string): GoModuleInfo | null {
    try {
      const text = readFileSync(resolve(this.projectRoot, relGoMod), "utf8");
      const modMatch = text.match(/^\s*module\s+([^\s]+)\s*$/m);
      if (!modMatch?.[1]) return null;
      const replaces = new Map<string, string>();
      for (const m of text.matchAll(/^\s*replace\s+([^\s]+)\s+=>\s+([^\s]+)\s*$/gm)) {
        const left = m[1];
        const right = m[2];
        if (left && right && (right.startsWith("./") || right.startsWith("../"))) {
          replaces.set(left, right);
        }
      }
      return { moduleName: modMatch[1], dir, replaces };
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Python
  // ---------------------------------------------------------------------------

  private resolvePythonImport(fromFile: string, specifier: string): string[] {
    if (!specifier) return [];
    const exts = EXTENSION_RESOLUTION.python!;

    const dotMatch = specifier.match(/^(\.+)(.*)$/);
    if (dotMatch) {
      const dots = dotMatch[1]!.length;
      const rest = (dotMatch[2] ?? "").replaceAll(".", "/");
      let baseDir = posix.dirname(fromFile);
      for (let i = 1; i < dots; i++) {
        baseDir = posix.dirname(baseDir);
      }
      const candidate = rest
        ? normalizePosix(posix.join(baseDir === "." ? "" : baseDir, rest))
        : baseDir === "."
          ? "__init__.py"
          : `${baseDir}/__init__.py`;
      const hit = this.probeCandidatePath(candidate, exts);
      return hit ? [hit] : [];
    }

    const dottedPath = specifier.replaceAll(".", "/");
    for (const rootPrefix of ["", "src/", ...this.rootPythonSubroots.map((s) => `${s}/`)]) {
      const hit = this.probeCandidatePath(normalizePosix(rootPrefix + dottedPath), exts);
      if (hit) return [hit];
    }

    // `from a.b.c import item` when specifier includes trailing symbol -> try parent module
    const slashParts = dottedPath.split("/");
    if (slashParts.length > 1) {
      const parentModule = slashParts.slice(0, -1).join("/");
      for (const rootPrefix of ["", "src/"]) {
        const hit = this.probeCandidatePath(normalizePosix(rootPrefix + parentModule), exts);
        if (hit) return [hit];
      }
    }

    return [];
  }

  // ---------------------------------------------------------------------------
  // Rust / JVM Tier-4 Helpers
  // ---------------------------------------------------------------------------

  private resolveRustImport(fromFile: string, specifier: string): string[] {
    const clean = specifier.trim();
    if (!clean || this.isDefinitelyExternal(clean, "rust")) return [];
    const exts = EXTENSION_RESOLUTION.rust!;
    const fromDir = posix.dirname(fromFile);
    const baseName = posix.basename(fromFile);
    const stem = baseName.endsWith(".rs") ? baseName.slice(0, -3) : baseName;
    const isDirModule = baseName === "lib.rs" || baseName === "main.rs" || baseName === "mod.rs";

    // 1. `mod foo;` and `#[path = "..."] mod foo;` declarations
    if (clean.startsWith("modPath:")) {
      const relPath = clean.slice("modPath:".length).trim().replace(/^\.\//, "");
      if (!relPath) return [];
      const candidateDirs = isDirModule
        ? [fromDir]
        : [fromDir, normalizePosix(posix.join(fromDir === "." ? "" : fromDir, stem))];
      for (const dir of candidateDirs) {
        const fullRel = normalizePosix(posix.join(dir === "." ? "" : dir, relPath));
        const direct = this.hasFile(fullRel) ?? this.probeCandidatePath(fullRel, exts);
        if (direct) return [direct];
      }
      return [];
    }

    if (clean.startsWith("mod:")) {
      const modName = clean.slice(4).trim().replaceAll("::", "/");
      if (!modName) return [];
      const candidateDirs = isDirModule
        ? [fromDir]
        : [normalizePosix(posix.join(fromDir === "." ? "" : fromDir, stem)), fromDir];
      for (const dir of candidateDirs) {
        const full = normalizePosix(posix.join(dir === "." ? "" : dir, modName));
        const probe = this.probeCandidatePath(full, exts);
        if (probe) return [probe];
      }
      // Sibling item path inside `mod foo;` such as `mod:types::LspError` -> `<modDir>/types.rs`
      const lastSlash = modName.lastIndexOf("/");
      if (lastSlash > 0) {
        const parentMod = modName.slice(0, lastSlash);
        for (const dir of candidateDirs) {
          const full = normalizePosix(posix.join(dir === "." ? "" : dir, parentMod));
          const probe = this.probeCandidatePath(full, exts);
          if (probe) return [probe];
        }
      }
      return [];
    }

    const probeRustTarget = (base: string, crateSrcRoot?: string): string[] => {
      const direct = this.probeCandidatePath(base, exts);
      if (direct) return [direct];
      const lastSlash = base.lastIndexOf("/");
      if (lastSlash > 0) {
        const parentHit = this.probeCandidatePath(base.slice(0, lastSlash), exts);
        if (parentHit) return [parentHit];
      }
      if (crateSrcRoot) {
        for (const rootEntry of ["lib.rs", "main.rs"]) {
          const hit = this.hasFile(normalizePosix(posix.join(crateSrcRoot === "." ? "" : crateSrcRoot, rootEntry)));
          if (hit) return [hit];
        }
      }
      return [];
    };

    const crateSrcForFile = (): string => {
      const crate = this.findNearestCargoCrate(fromDir);
      if (crate) return crate.srcRoot;
      const srcIdx = fromFile.indexOf("/src/");
      if (srcIdx >= 0) return `${fromFile.slice(0, srcIdx)}/src`;
      if (fromFile.startsWith("src/")) return "src";
      return ".";
    };

    // 2. `crate::...`
    if (clean === "crate" || clean.startsWith("crate::")) {
      const crateSrc = crateSrcForFile();
      const rest = clean === "crate" ? "" : clean.slice("crate::".length).replaceAll("::", "/");
      return probeRustTarget(normalizePosix(posix.join(crateSrc === "." ? "" : crateSrc, rest)), crateSrc);
    }

    // 3. `self::...`
    if (clean === "self" || clean.startsWith("self::")) {
      const modBase = isDirModule
        ? fromDir
        : normalizePosix(posix.join(fromDir === "." ? "" : fromDir, stem));
      const rest = clean === "self" ? "" : clean.slice("self::".length).replaceAll("::", "/");
      if (!rest) {
        for (const candidate of [
          fromFile,
          normalizePosix(posix.join(modBase === "." ? "" : modBase, "mod.rs")),
        ]) {
          const hit = this.hasFile(candidate);
          if (hit) return [hit];
        }
        return [];
      }
      return probeRustTarget(normalizePosix(posix.join(modBase === "." ? "" : modBase, rest)));
    }

    // 4. Repeated `super::super::...` (honoring `#[path = "..."]` logical parent mount if registered)
    if (clean === "super" || clean.startsWith("super::")) {
      let rest = clean === "super" ? "" : clean.slice("super::".length);
      const mountOwner = this.rustModPathParents.get(fromFile);
      if (mountOwner) {
        if (!rest) return [mountOwner];
        if (rest === "super" || rest.startsWith("super::")) {
          return this.resolveRustImport(mountOwner, rest);
        }
        const ownerDir = posix.dirname(mountOwner);
        const ownerHit = probeRustTarget(
          normalizePosix(posix.join(ownerDir === "." ? "" : ownerDir, rest.replaceAll("::", "/"))),
          crateSrcForFile(),
        );
        return ownerHit.length > 0 ? ownerHit : [mountOwner];
      }
      let curDir = isDirModule ? posix.dirname(fromDir) : fromDir;
      while (rest === "super" || rest.startsWith("super::")) {
        curDir = posix.dirname(curDir);
        rest = rest === "super" ? "" : rest.slice("super::".length);
      }
      if (rest) {
        const rel = normalizePosix(posix.join(curDir === "." ? "" : curDir, rest.replaceAll("::", "/")));
        const hit = probeRustTarget(rel, crateSrcForFile());
        if (hit.length > 0) return hit;
      }
      // In Rust, `use super::Symbol` inside a submodule often refers to `main.rs` / `lib.rs` / `mod.rs` or `<dir>.rs`
      const parentEntries = [
        normalizePosix(`${curDir}.rs`),
        normalizePosix(posix.join(curDir === "." ? "" : curDir, "mod.rs")),
        normalizePosix(posix.join(curDir === "." ? "" : curDir, "lib.rs")),
        normalizePosix(posix.join(curDir === "." ? "" : curDir, "main.rs")),
      ];
      for (const pe of parentEntries) {
        const match = this.hasFile(pe);
        if (match && match !== fromFile) return [match];
      }
      return [];
    }

    // 5. Cross-crate workspace import via Cargo.toml (`use other_crate::store::persist;`)
    const parts = clean.split("::").filter(Boolean);
    const firstSeg = (parts[0] ?? "").replaceAll("-", "_");
    const crateInfo = firstSeg ? this.cargoCrates.get(firstSeg) : undefined;
    if (crateInfo) {
      const sub = parts.slice(1).join("/");
      const targetBase = sub
        ? normalizePosix(posix.join(crateInfo.srcRoot === "." ? "" : crateInfo.srcRoot, sub))
        : normalizePosix(posix.join(crateInfo.srcRoot === "." ? "" : crateInfo.srcRoot, "lib"));
      return probeRustTarget(targetBase, crateInfo.srcRoot);
    }

    // Bare submodule import in Rust 2015/sibling fallback
    if (parts.length === 1 && /^[a-z_]\w*$/i.test(firstSeg)) {
      const hit = this.probeCandidatePath(normalizePosix(posix.join(fromDir === "." ? "" : fromDir, firstSeg)), exts);
      if (hit) return [hit];
    }

    return [];
  }

  private findNearestCargoCrate(startDir: string): CargoCrateInfo | null {
    let cur = startDir || ".";
    while (true) {
      const hit = this.cargoCrateByDir.get(cur);
      if (hit) return hit;
      if (cur === "." || cur === "") break;
      const parent = posix.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    return null;
  }

  private indexCargoToml(relCargoToml: string): void {
    try {
      const text = readFileSync(join(this.projectRoot, relCargoToml), "utf8");
      const crateDir = posix.dirname(relCargoToml);
      let section = "";
      let rawName = "";
      let libPath = "";
      for (const rawLine of text.split(/\r?\n/)) {
        const line = rawLine.replace(/#.*$/, "").trim();
        if (!line) continue;
        const secMatch = /^\[([^\]]+)\]$/.exec(line);
        if (secMatch) {
          section = secMatch[1]!.trim();
          continue;
        }
        if (section === "package") {
          const nm = /^name\s*=\s*["']([^"']+)["']/.exec(line);
          if (nm?.[1]) rawName = nm[1].trim();
        } else if (section === "lib") {
          const lp = /^path\s*=\s*["']([^"']+)["']/.exec(line);
          if (lp?.[1]) libPath = lp[1].trim();
        }
      }
      if (!rawName) return;
      const normName = rawName.replaceAll("-", "_");
      let srcRoot = crateDir === "." ? "src" : `${crateDir}/src`;
      if (libPath) {
        srcRoot = normalizePosix(posix.join(crateDir === "." ? "" : crateDir, posix.dirname(libPath)));
      } else if (
        !this.hasFile(`${srcRoot}/lib.rs`) &&
        !this.hasFile(`${srcRoot}/main.rs`) &&
        (this.hasFile(crateDir === "." ? "lib.rs" : `${crateDir}/lib.rs`) ||
          this.hasFile(crateDir === "." ? "main.rs" : `${crateDir}/main.rs`))
      ) {
        srcRoot = crateDir;
      }
      const info: CargoCrateInfo = { name: normName, crateDir, srcRoot: srcRoot || "." };
      this.cargoCrates.set(normName, info);
      this.cargoCrateByDir.set(crateDir, info);
    } catch {
      // Ignore unreadable Cargo.toml
    }
  }

  private resolveJvmImport(fromFile: string, specifier: string, language: SupportedLanguage): string[] {
    const clean = specifier.trim().replace(/\.\*$/, "");
    if (!clean || this.isDefinitelyExternal(clean, language)) return [];
    const exts = EXTENSION_RESOLUTION[language] ?? [".java", ".kt", ".scala"];
    const relPath = clean.replaceAll(".", "/");
    const prefixes: string[] = [];
    const srcRootMatch = /^(.*\/src\/(?:main|test)\/(?:java|kotlin|scala)\/|.*\/src\/)/.exec(fromFile);
    if (srcRootMatch?.[1]) prefixes.push(srcRootMatch[1]);
    for (const stdPrefix of ["", "src/", "src/main/java/", "src/main/kotlin/", "src/main/scala/", "app/src/main/java/"]) {
      if (!prefixes.includes(stdPrefix)) prefixes.push(stdPrefix);
    }
    for (const prefix of prefixes) {
      const hit = this.probeCandidatePath(normalizePosix(prefix + relPath), exts);
      if (hit) return [hit];
    }
    return this.resolveJsLikeImport(fromFile, clean, language);
  }

  // ---------------------------------------------------------------------------
  // tsconfig / package.json Discovery
  // ---------------------------------------------------------------------------

  private findNearestTsConfig(startDir: string): TsAliasConfig | null {
    let cur = startDir || ".";
    const visited: string[] = [];
    while (true) {
      if (this.tsConfigs.has(cur)) {
        const hit = this.tsConfigs.get(cur) ?? null;
        for (const v of visited) this.tsConfigs.set(v, hit);
        return hit;
      }
      visited.push(cur);
      for (const cfgName of ["tsconfig.json", "jsconfig.json"]) {
        const relCfg = cur === "." ? cfgName : `${cur}/${cfgName}`;
        const absCfg = resolve(this.projectRoot, relCfg);
        if (this.hasFile(relCfg) || existsSync(absCfg)) {
          const parsed = this.loadTsConfigChain(absCfg, cur, 0);
          if (parsed) {
            for (const v of visited) this.tsConfigs.set(v, parsed);
            return parsed;
          }
        }
      }
      if (cur === "." || cur === "") break;
      const parent = posix.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    for (const v of visited) this.tsConfigs.set(v, null);
    return null;
  }

  private loadTsConfigChain(absPath: string, baseDir: string, depth: number): TsAliasConfig | null {
    if (depth > 5) return null;
    const json = readJsoncSafe(absPath);
    if (!json) return null;

    let inherited: TsAliasConfig | null = null;
    if (typeof json.extends === "string" && json.extends.startsWith(".")) {
      const parentAbs = resolve(dirname(absPath), json.extends.endsWith(".json") ? json.extends : `${json.extends}.json`);
      if (existsSync(parentAbs)) {
        inherited = this.loadTsConfigChain(parentAbs, baseDir, depth + 1);
      }
    }

    const comp =
      json.compilerOptions && typeof json.compilerOptions === "object" && !Array.isArray(json.compilerOptions)
        ? (json.compilerOptions as Record<string, unknown>)
        : {};
    const baseUrl = typeof comp.baseUrl === "string" ? comp.baseUrl : inherited?.baseUrl;
    const rawPaths =
      comp.paths && typeof comp.paths === "object" && !Array.isArray(comp.paths)
        ? (comp.paths as Record<string, unknown>)
        : undefined;

    const paths: TsAliasConfig["paths"][number][] = [...(inherited?.paths ?? [])];
    if (rawPaths) {
      for (const [pattern, val] of Object.entries(rawPaths)) {
        if (!Array.isArray(val)) continue;
        const targets = val.filter((v): v is string => typeof v === "string");
        if (targets.length === 0) continue;
        const starIdx = pattern.indexOf("*");
        const prefix = starIdx >= 0 ? pattern.slice(0, starIdx) : pattern;
        const suffix = starIdx >= 0 ? pattern.slice(starIdx + 1) : "";
        paths.push({ pattern, prefix, suffix, targets });
      }
    }
    if (!baseUrl && paths.length === 0) return inherited;
    return { baseDir, baseUrl, paths };
  }

  private indexPackageJson(relPkgJson: string): void {
    try {
      const abs = join(this.projectRoot, relPkgJson);
      const parsed: unknown = JSON.parse(readFileSync(abs, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      const name = (parsed as Record<string, unknown>).name;
      if (typeof name === "string" && name.trim()) {
        this.packageNameMap.set(name.trim(), posix.dirname(relPkgJson));
      }
    } catch {
      // Ignore malformed package.json
    }
  }
}

function matchPathPattern(specifier: string, prefix: string, suffix: string): string | null {
  if (!prefix && !suffix) return null;
  if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) return null;
  if (prefix.length + suffix.length > specifier.length) return null;
  return specifier.slice(prefix.length, specifier.length - suffix.length);
}
