export function fingerprint(project: string): string;
export function checkRelative(path: unknown): string;
export function evidenceFile(
  project: string,
  path: string,
): { path: string; hash: string; size: number };
export function withRunLock<T>(project: string, fn: () => Promise<T> | T): Promise<T>;
export function withTaskState<T, S = Record<string, unknown>>(
  project: string,
  write: boolean,
  fn: (state: S) => T,
): T;
