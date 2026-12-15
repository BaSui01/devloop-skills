import { createHash } from "node:crypto";
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync, type Dirent } from "node:fs";
import { join } from "node:path";
import { MAX_SOURCE_FILE_SIZE_BYTES, oversizeStamp } from "./file-limits.js";
import type { FileFacts } from "./types.js";

export const DEFAULT_IGNORE_DIRS = new Set([
  "node_modules", "vendor", "dist", "build", "target", "coverage", "out", "generated",
  "__pycache__", "__pypackages__", "venv", ".venv", ".pixi", ".pytest_cache", ".mypy_cache", ".ruff_cache",
  "Pods", "DerivedData", "bin-debug", "bower_components", ".next", ".nuxt", ".svelte-kit",
  ".turbo", ".vite", ".parcel-cache", ".angular", ".gradle", "obj", ".dart_tool", ".cache",
]);

export const PRIVATE_FILE_RE =
  /(?:^|[-_.])(?:env|secrets?|credentials?|passwords?|private[-_]?keys?|service[-_]?accounts?|id_rsa|kubeconfig)(?:[-_.]|$)/i;

export const CONFIG_FILE_RE =
  /^(?:\.editorconfig|\.prettier(?:rc)?(?:\.\w+)?|\.eslintrc(?:\.\w+)?|\.gitignore|\.devloopignore|Makefile|Dockerfile|go\.(mod|work|sum)|Cargo\.toml|Cargo\.lock|Gemfile|gradlew|mvnw|pnpm-lock\.yaml|yarn\.lock|bun\.lock)$/i;

export const SOURCE_FILE_RE =
  /\.(?:[cm]?[jt]sx?|html?|vue|svelte|astro|css|s[ac]ss|less|go|java|kt[s]?|gradle|scala|py|rs|php|rb|cs|csproj|swift|dart|sh|sql|graphql|gql|proto|xml|mdx?|json[c]?|ya?ml|toml|ini|properties)$/i;

export interface IgnoreRule {
  folder: string;
  negate: boolean;
  directory: boolean;
  anchored: boolean;
  parts: string[];
}

export interface ScannedFileEntry {
  hash: string;
  size: number;
  modifiedAt: number;
  facts: FileFacts;
}

export interface ScanSnapshot {
  files: Record<string, ScannedFileEntry>;
  fingerprint: string;
  changed: string[];
}

export interface WorkspaceFileStat {
  path: string;
  size: number;
  modifiedAt: number;
}

export function digest(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export function computeContentFingerprint(entries: Iterable<readonly [string, string]>): string {
  const sorted = [...entries].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const hash = createHash("sha256");
  for (const [relPath, contentHash] of sorted) {
    hash.update(JSON.stringify([relPath, contentHash]));
  }
  return hash.digest("hex");
}

function ignoreRules(folder: string, contents: string): IgnoreRule[] {
  const rules: IgnoreRule[] = [];
  for (let pattern of contents.split(/\r?\n/)) {
    pattern = pattern.trim();
    if (!pattern || pattern.startsWith("#")) continue;
    const negate = pattern.startsWith("!");
    if (negate) pattern = pattern.slice(1);
    const directory = pattern.endsWith("/");
    if (directory) pattern = pattern.slice(0, -1);
    const anchored = pattern.includes("/");
    const parts = pattern.replace(/^\//, "").split("/");
    rules.push({ folder, negate, directory, anchored, parts });
  }
  return rules;
}

function matchesGlob(pattern: string, name: string): boolean {
  let i = 0;
  let j = 0;
  let lastStar = -1;
  let retry = 0;
  while (j < name.length) {
    if (pattern[i] === "*") {
      lastStar = i++;
      retry = j;
    } else if (pattern[i] === "?" || pattern[i] === name[j]) {
      i++;
      j++;
    } else if (lastStar >= 0) {
      i = lastStar + 1;
      j = ++retry;
    } else {
      return false;
    }
  }
  while (pattern[i] === "*") i++;
  return i === pattern.length;
}

function matchesPath(pattern: readonly string[], parts: readonly string[]): boolean {
  let positions = new Set([0]);
  for (const part of pattern) {
    if (positions.size === 0) return false;
    if (part === "**") {
      const start = Math.min(...positions);
      for (let i = start; i <= parts.length; i++) positions.add(i);
    } else {
      const next = new Set<number>();
      for (const i of positions) {
        if (i < parts.length && matchesGlob(part, parts[i]!)) next.add(i + 1);
      }
      positions = next;
    }
  }
  return positions.has(parts.length);
}

export function ignored(rules: readonly IgnoreRule[], relative: string, entry: Dirent): boolean {
  let result = false;
  for (const rule of rules) {
    if (rule.directory && !entry.isDirectory()) continue;
    const match = rule.anchored
      ? matchesPath(rule.parts, relative.slice(rule.folder.length).split("/"))
      : matchesGlob(rule.parts[0]!, entry.name);
    if (match) result = !rule.negate;
  }
  return result;
}

export function directoryRules(
  root: string,
  folder: string,
  entries: readonly Dirent[],
  inherited: readonly IgnoreRule[],
): IgnoreRule[] {
  const rules = [...inherited];
  for (const file of [".gitignore", ".devloopignore"]) {
    if (!entries.some((e) => e.name === file && e.isFile())) continue;
    rules.push(...ignoreRules(folder, readFileSync(join(root, folder, file), "utf8")));
  }
  return rules;
}

function isIgnoredDirName(name: string): boolean {
  if (DEFAULT_IGNORE_DIRS.has(name)) return true;
  const lower = name.toLowerCase();
  for (const dir of DEFAULT_IGNORE_DIRS) {
    if (dir.toLowerCase() === lower) return true;
  }
  return false;
}

export function* walkWorkspace(root: string, folder = "", inherited: readonly IgnoreRule[] = []): Generator<string> {
  const entries = readdirSync(join(root, folder), { withFileTypes: true });
  const rules = directoryRules(root, folder, entries, inherited);
  for (const entry of entries) {
    const name = entry.name;
    const relPath = folder + name;
    const contracts =
      name === "generated" &&
      entry.isDirectory() &&
      /(?:^|\/)(?:contracts|api|schemas)(?:\/src)?\/$/i.test(folder);
    if (
      (name.startsWith(".") && !CONFIG_FILE_RE.test(name)) ||
      PRIVATE_FILE_RE.test(name) ||
      (isIgnoredDirName(name) && !contracts)
    ) {
      continue;
    }
    if (/[\x00-\x1f]/.test(name) || ignored(rules, relPath, entry)) continue;
    if (entry.isDirectory()) {
      yield* walkWorkspace(root, relPath + "/", rules);
    } else if (entry.isFile() && (SOURCE_FILE_RE.test(name) || CONFIG_FILE_RE.test(name))) {
      if (!/\.min\.[cm]?[jt]s$|\.min\.css$|^AGENTS\.md$/i.test(name)) {
        yield relPath;
      }
    }
  }
}

export function listWorkspaceFiles(root: string): string[] {
  return [...walkWorkspace(root)].sort();
}

export function isPathIgnored(root: string, relPath: string, isDir = false): boolean {
  const clean = relPath.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (!clean) return false;
  const parts = clean.split("/");
  let rules: IgnoreRule[] = [];
  let folder = "";
  for (let i = 0; i < parts.length; i++) {
    const name = parts[i]!;
    const isLast = i === parts.length - 1;
    const entryIsDir = !isLast || isDir;
    const curRel = folder + name;
    const contracts =
      name === "generated" &&
      entryIsDir &&
      /(?:^|\/)(?:contracts|api|schemas)(?:\/src)?\/$/i.test(folder);
    if (
      (name.startsWith(".") && !CONFIG_FILE_RE.test(name)) ||
      PRIVATE_FILE_RE.test(name) ||
      (entryIsDir && isIgnoredDirName(name) && !contracts)
    ) {
      return true;
    }
    try {
      const entries = readdirSync(join(root, folder), { withFileTypes: true });
      rules = directoryRules(root, folder, entries, rules);
      const dirent = entries.find((e) => e.name === name);
      if (dirent && ignored(rules, curRel, dirent)) return true;
    } catch {
      return false;
    }
    if (!isLast) folder += name + "/";
  }
  return false;
}

export function listWorkspaceFilesWithStats(root: string): WorkspaceFileStat[] {
  const paths = listWorkspaceFiles(root);
  const out: WorkspaceFileStat[] = [];
  for (const relPath of paths) {
    try {
      const st = statSync(join(root, relPath));
      if (!st.isFile()) continue;
      out.push({ path: relPath, size: st.size, modifiedAt: st.mtimeMs });
    } catch (err) {
      if (err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT") {
        continue;
      }
      throw err;
    }
  }
  return out;
}

function readSourceBounded(filePath: string, buffer: Buffer): { hash: string; text: string; truncated: boolean } {
  const st = statSync(filePath);
  if (st.size > MAX_SOURCE_FILE_SIZE_BYTES) {
    return { hash: digest(oversizeStamp(st.size)), text: "", truncated: true };
  }
  const fd = openSync(filePath, "r");
  const hash = createHash("sha256");
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (!n) break;
      hash.update(buffer.subarray(0, n));
      if (size < MAX_SOURCE_FILE_SIZE_BYTES) {
        chunks.push(Buffer.from(buffer.subarray(0, Math.min(MAX_SOURCE_FILE_SIZE_BYTES - size, n))));
      }
      size += n;
    }
  } finally {
    closeSync(fd);
  }
  const combined = Buffer.concat(chunks);
  const text = combined.includes(0) ? "" : combined.toString("utf8");
  return { hash: hash.digest("hex"), text, truncated: size > MAX_SOURCE_FILE_SIZE_BYTES };
}

/**
 * Scan workspace sources using two-stage stat fast-path (`size` + `modifiedAt`)
 * before hashing file contents.
 */
export function scan(
  root: string,
  previous: { files?: Record<string, Partial<ScannedFileEntry>>; verifyContent?: boolean } | null,
  extract: (filePath: string, text: string, truncated: boolean) => FileFacts,
): ScanSnapshot {
  const files: Record<string, ScannedFileEntry> = Object.create(null);
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const paths = listWorkspaceFiles(root);
  const hashEntries: Array<[string, string]> = [];
  const verifyContent = Boolean(previous?.verifyContent);

  for (const relPath of paths) {
    const absPath = join(root, relPath);
    const st = statSync(absPath);
    const size = st.size;
    const modifiedAt = st.mtimeMs;
    const old = previous?.files?.[relPath];

    // Stage 1: stat fast-path — zero file read when size & mtime match (unless content verification is requested)
    if (
      !verifyContent &&
      old &&
      typeof old.hash === "string" &&
      old.facts &&
      old.size === size &&
      old.modifiedAt === modifiedAt
    ) {
      files[relPath] = { hash: old.hash, size, modifiedAt, facts: old.facts };
      hashEntries.push([relPath, old.hash]);
      continue;
    }

    // Stage 2: hash content and re-extract only on true content change
    const { hash: contentHash, text, truncated } = readSourceBounded(absPath, buffer);
    hashEntries.push([relPath, contentHash]);
    if (old && old.hash === contentHash && old.facts) {
      files[relPath] = { hash: contentHash, size, modifiedAt, facts: old.facts };
    } else {
      files[relPath] = {
        hash: contentHash,
        size,
        modifiedAt,
        facts: extract(relPath, text, truncated),
      };
    }
  }

  const prevFiles = previous?.files ?? {};
  const changed = [...new Set([...Object.keys(prevFiles), ...paths])]
    .filter((relPath) => prevFiles[relPath]?.hash !== files[relPath]?.hash)
    .sort();

  return { files, fingerprint: computeContentFingerprint(hashEntries), changed };
}
