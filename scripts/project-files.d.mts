export function projectPath(root: string, relative: string): string;
export function readData<T = Record<string, unknown>>(
  root: string,
  relative: string,
  fallback: unknown,
): T;
export function saveData(root: string, relative: string, data: unknown): void;
export function git(root: string, ...args: string[]): string | null;
export function revision(root: string): { branch: string; head: string };
