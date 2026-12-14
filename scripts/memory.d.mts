export interface MemoryEntryRecord {
  id: string;
  text: string;
  kind: string;
  status?: string;
  stale?: boolean;
  changed?: string[];
  source?: string[];
}

export function recall(
  root: string,
  query?: string,
  options?: { history?: boolean },
): MemoryEntryRecord[];

export function memoryBrief(
  root: string,
  goal: string,
  scope: readonly string[],
): MemoryEntryRecord[];

export function addMemory(
  root: string,
  text: string,
  values?: { source?: string[]; kind?: string; module?: string; replaces?: string },
): { id: string; [key: string]: unknown };

export function runMemory(args: string[]): void;
