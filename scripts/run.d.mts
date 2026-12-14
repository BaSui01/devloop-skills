export const hosts: Record<
  string,
  (prompt: string, resume: boolean) => [string, ...string[]]
>;
export function invoke(
  opts: Record<string, unknown>,
  prompt: string,
): Promise<string>;
export function readReply(
  text: string,
  count: number,
  retry: boolean,
  host: string,
): {
  devloop?: string;
  files?: string[];
  evidence?: string[];
  summary?: string;
  reason?: string;
  [key: string]: unknown;
};
export function runAgent(args: string[], launch?: typeof invoke): Promise<unknown>;
