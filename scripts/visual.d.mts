export const visualHelp: string;
export function inspectVisual(argv: string[]): Promise<{
  ok: boolean;
  report: string;
  frames: Array<{
    id: string;
    issues: string[];
    changes: Array<{ selector: string; property: string; before: unknown; after: unknown }>;
  }>;
}>;
export function runVisual(argv: string[]): Promise<void>;
