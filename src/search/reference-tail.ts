/**
 * Reference-tail utilities for indexing and selectively retrying failed unresolved_refs.
 */

const FILE_NAME = /^[\w$@+~.-]+\.[A-Za-z][A-Za-z0-9]*$/;
const MODULE_REFERENCE = /^(?:layout:)?(?:lazy-import:(.+)|import:(.+)#[^#]+)$/;
const MODULE_KEY = "module:";

export const MEMBER_TAIL_SQL =
  "substr(reference_name, length(rtrim(reference_name, replace(reference_name, '.', ''))) + 1)";

export const MODULE_PARKED_SQL = "status = 'failed' AND name_tail GLOB 'module:*'";

export function isModuleKey(key: string): boolean {
  return key.startsWith(MODULE_KEY);
}

function fileNameStem(name: string): string {
  const dot = name.indexOf(".", 1);
  return dot > 0 ? name.slice(0, dot) : name;
}

function pathStem(targetPath: string): string {
  const trimmed = targetPath.replace(/\/+$/, "");
  const stem = fileNameStem(trimmed.slice(trimmed.lastIndexOf("/") + 1));
  return /^\.*$/.test(stem) ? "" : stem;
}

export function moduleTail(modulePath: string): string {
  const stem = pathStem(modulePath);
  return stem ? MODULE_KEY + stem : "";
}

export function referenceNameTail(referenceName: string, referenceKind?: string): string {
  if (referenceKind === "imports" && referenceName.replace(/\/+$/, "").includes("/")) {
    const stem = pathStem(referenceName);
    if (stem) return stem;
  }
  if (referenceKind === "references" || referenceKind === "calls") {
    const route = MODULE_REFERENCE.exec(referenceName);
    const tail = route ? moduleTail(route[1] ?? route[2] ?? "") : "";
    if (tail) return tail;
  }
  if (referenceKind === "references") {
    const fileName = referenceName.slice(referenceName.lastIndexOf("/") + 1);
    if (fileName !== referenceName && FILE_NAME.test(fileName)) return fileName;
  }
  const base = referenceName.replace(/\/\d{1,3}$/, "") || referenceName;
  const idx = Math.max(base.lastIndexOf("."), base.lastIndexOf(":"));
  return idx >= 0 ? base.slice(idx + 1) : base;
}

export function importPathKeys(filePath: string): string[] {
  const parts = filePath.split("/");
  const keys = new Set<string>();
  for (const name of parts.slice(-2)) {
    if (!name) continue;
    keys.add(name);
    keys.add(fileNameStem(name));
  }
  return [...keys];
}

export function moduleReferenceKeys(filePath: string): string[] {
  const keys = importPathKeys(filePath);
  const parts = filePath.split("/");
  const above =
    parts.length >= 3 && parts[parts.length - 1] === "__init__.py"
      ? parts[parts.length - 3]!
      : "";
  if (above && !keys.includes(above)) keys.push(above);
  return keys.map((key) => MODULE_KEY + key);
}
