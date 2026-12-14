export function tasks(root: string): Record<string, unknown>[];
export function evolutionReport(root: string): Record<string, unknown>;
export function guidance(root: string, scope: readonly string[], goal: string): Map<string, number>;
