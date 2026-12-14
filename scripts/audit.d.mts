export interface AuditFinding {
  severity: "warning" | "error";
  rule: string;
  path: string;
  line?: number;
  message: string;
  related?: string;
}

export interface AuditReport {
  ok: boolean;
  errors: number;
  warnings: number;
  files: number;
  edges: number;
  rules: Record<string, unknown>;
  findings: AuditFinding[];
}

export function audit(root: string, options?: { strict?: boolean }): Promise<AuditReport>;
export function runAudit(args: string[]): Promise<void>;
