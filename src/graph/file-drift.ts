import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { indexedHashInput } from "../extraction/file-limits.js";

export interface DriftIndex {
  getProjectRoot(): string;
  getFile(filePath: string): { size: number; modifiedAt: number; contentHash: string } | null;
}

export type DriftStatus = "current" | "changed" | "missing" | "unknown";

function resolveWithinRoot(root: string, relPath: string): string | null {
  if (!relPath || isAbsolute(relPath) || relPath.includes("\0")) return null;
  const resolved = resolve(root, relPath);
  const rel = relative(root, resolved);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  if (resolved !== root && !resolved.startsWith(root.endsWith(sep) ? root : root + sep)) {
    return null;
  }
  return resolved;
}

/**
 * Two-stage disk drift check (`statSync` fast gate -> `sha256` verification on mismatch).
 * Avoids reading bytes for unchanged files and handles oversize stamp parity cleanly.
 */
export function fileDrift(index: DriftIndex, relPath: string, content?: string): DriftStatus {
  const rec = index.getFile(relPath);
  if (!rec) return "unknown";
  const root = index.getProjectRoot();
  const absPath = resolveWithinRoot(root, relPath);
  if (!absPath) return "unknown";
  if (!existsSync(absPath)) return "missing";
  try {
    const st = statSync(absPath);
    if (!st.isFile()) return "unknown";
    if (st.size === rec.size && Math.floor(st.mtimeMs) === Math.floor(rec.modifiedAt)) {
      return "current";
    }
    const data = indexedHashInput(st.size, () => content ?? readFileSync(absPath, "utf8"));
    const diskHash = createHash("sha256").update(data).digest("hex");
    return diskHash === rec.contentHash ? "current" : "changed";
  } catch (err) {
    if (err instanceof Error && "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT") {
      return "missing";
    }
    return "unknown";
  }
}

export function filesChangedSinceIndexed(index: DriftIndex, paths: Iterable<string>): string[] {
  const seen = new Set<string>();
  const drifted: string[] = [];
  for (const filePath of paths) {
    if (seen.has(filePath)) continue;
    seen.add(filePath);
    const status = fileDrift(index, filePath);
    if (status === "changed" || status === "missing") {
      drifted.push(filePath);
    }
  }
  return drifted;
}

export function projectFileDiskPath(root: string, relPath: string): string {
  const safe = resolveWithinRoot(root, relPath);
  if (!safe) throw new Error(`Invalid project-relative path: ${relPath}`);
  return join(root, relative(root, safe));
}

export function normalizeDriftPath(root: string, targetPath: string): string {
  const clean = targetPath.trim();
  if (!clean) return "";
  if (isAbsolute(clean)) {
    return relative(root, resolve(clean)).replaceAll("\\", "/");
  }
  return clean.replaceAll("\\", "/").replace(/^\.\//, "");
}
