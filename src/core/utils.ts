import { createHash, randomUUID } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(): string {
  return randomUUID();
}

export function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalJson).join(",") + "]";
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return "{" + entries.map(([k, v]) => JSON.stringify(k) + ":" + canonicalJson(v)).join(",") + "}";
}

export function stableHash(value: unknown): string {
  return sha256(canonicalJson(value));
}

export function resolveDevloopHome(override?: string): string {
  if (override) return resolve(override);
  if (process.env.DEVLOOP_HOME) return resolve(process.env.DEVLOOP_HOME);
  return join(homedir(), ".devloop");
}

export function ensureDir(dir: string, mode = 0o700): string {
  mkdirSync(dir, { recursive: true, mode });
  return dir;
}

export function atomicWriteFile(filePath: string, content: string | Buffer, mode = 0o600): void {
  ensureDir(dirname(filePath), 0o700);
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, content, { flag: "wx", mode });
    renameSync(tmp, filePath);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function atomicWriteJson(filePath: string, data: unknown, mode = 0o600): void {
  atomicWriteFile(filePath, JSON.stringify(data, null, 2) + "\n", mode);
}

export function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    const st = lstatSync(filePath, { throwIfNoEntry: false });
    if (!st || !st.isFile() || st.isSymbolicLink() || st.size > 64 * 1024 * 1024) return fallback;
    return JSON.parse(readFileSync(filePath, "utf8")) as T;
  } catch {
    return fallback;
  }
}

export function normalizeRelPath(inputPath: string): string {
  if (
    typeof inputPath !== "string" ||
    !inputPath ||
    /^(?:[\\/]|[A-Za-z]:)|(?:^|[\\/])\.\.(?:[\\/]|$)|[\x00-\x1f]/.test(inputPath)
  ) {
    throw new Error(`Invalid project-relative path: ${String(inputPath)}`);
  }
  const normalized = posix.normalize(inputPath.replaceAll("\\", "/")).replace(/\/$/, "");
  if (normalized === ".." || normalized.startsWith("../")) {
    throw new Error(`Invalid project-relative path: ${String(inputPath)}`);
  }
  return normalized || ".";
}

export function safeProjectFilePath(projectRoot: string, relPath: string): string {
  const rel = normalizeRelPath(relPath);
  const root = realpathSync(projectRoot);
  let cursor = root;
  if (rel === ".") return root;
  for (const seg of rel.split("/")) {
    if (!seg || seg === ".") continue;
    cursor = join(cursor, seg);
    const st = lstatSync(cursor, { throwIfNoEntry: false });
    if (st?.isSymbolicLink()) {
      throw new Error(`Refusing symlink in project path: ${rel}`);
    }
  }
  const resolved = resolve(cursor);
  if (resolved !== root && !resolved.startsWith(root.endsWith(sep) ? root : root + sep)) {
    throw new Error(`Path escapes project root: ${rel}`);
  }
  return resolved;
}

export function projectIdentifier(projectRoot: string): string {
  let canonical: string;
  try {
    canonical = realpathSync(projectRoot);
  } catch {
    canonical = resolve(projectRoot);
  }
  return sha256(canonical).slice(0, 16);
}

const SECRET_PATTERNS: RegExp[] = [
  /\b(?:gh[pousr]_|github_pat_|npm_|sk-[a-zA-Z0-9-]*|xox[baprs]-|AKIA)[A-Za-z0-9_-]{10,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /(?:token|password|passwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|authorization|密码|密钥|令牌)\s*[:=：]\s*["']?[^\s"',;}{]+["']?/gi,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
];

export function hasSensitiveData(text: string): boolean {
  if (!text) return false;
  for (const re of SECRET_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(text)) return true;
  }
  return false;
}

export function redactSensitive(text: string): string {
  if (!text) return "";
  let out = text;
  out = out.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, "[REDACTED_PRIVATE_KEY]");
  out = out.replace(/\b(?:gh[pousr]_|github_pat_|npm_|sk-[a-zA-Z0-9-]*|xox[baprs]-|AKIA)[A-Za-z0-9_-]{10,}\b/g, "[REDACTED_SECRET]");
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [REDACTED]");
  out = out.replace(
    /((?:token|password|passwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|authorization|密码|密钥|令牌)\s*[:=：]\s*)(?:["']?)[^\s"',;}{]+(?:["']?)/gi,
    "$1[REDACTED]"
  );
  return out;
}

export function sanitizeCrossProjectText(
  text: string,
  projectNames: string[] = [],
  entityNames: string[] = []
): string {
  let clean = redactSensitive(text);
  // Strip local filesystem absolute paths (Unix, macOS, Windows)
  clean = clean.replace(/(?:[A-Za-z]:\\|\/Users\/|\/home\/|\/tmp\/|\/var\/|\/opt\/|\/etc\/)[^\s"'`,;)}\]]+/g, "<LOCAL_PATH>");
  // Strip URLs with internal hosts/tokens or emails
  clean = clean.replace(/https?:\/\/[^\s"'`<>)]+/gi, "<URL>");
  clean = clean.replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, "<EMAIL>");
  // Strip code fences or inline large code snippets
  clean = clean.replace(/```[\s\S]*?```/g, "<CODE_BLOCK>");
  for (const name of [...projectNames, ...entityNames]) {
    if (!name || name.length < 2) continue;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const isAsciiWord = /^[A-Za-z0-9_]+$/.test(name);
    const re = isAsciiWord ? new RegExp(`\\b${escaped}\\b`, "gi") : new RegExp(escaped, "gi");
    clean = clean.replace(re, "<PROJECT_ENTITY>");
  }
  return clean.replace(/\s+/g, " ").trim().slice(0, 800);
}

export function resolveSafeSubpath(baseDir: string, target: string): string {
  const absBase = resolve(baseDir);
  const absTarget = isAbsolute(target) ? resolve(target) : resolve(absBase, target);
  const rel = relative(absBase, absTarget);
  if (rel.startsWith("..") || isAbsolute(rel)) {
    throw new Error(`Target path ${target} escapes ${baseDir}`);
  }
  return absTarget;
}
