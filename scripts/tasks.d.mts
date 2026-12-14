export const taskHelp: string;
export function executeTask(argv: string[]): {
  task?: Record<string, unknown>;
  brief?: string;
  [key: string]: unknown;
};
export function runTask(argv: string[]): Promise<void>;
