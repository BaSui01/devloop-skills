import type { StorageHandle } from "../storage/store.js";
import { KnowledgeLifecycleManager } from "../learning/knowledge-lifecycle.js";

const MAX_GROWTH_RATIO = 0.35;

export interface EvidenceSynthesisOptions {
  llmSynthFn?: (prompt: string) => string;
  maxLessons?: number;
  maxDiagnoses?: number;
}

/**
 * Synthesize an evidence-backed candidate revision for H_GENERATED skill evolution
 * using real SQLite diagnosis clusters and active verified memories.
 */
export function synthesizeEvidenceBasedCandidate(
  storage: StorageHandle,
  skillId: string,
  beforeContent: string,
  options: EvidenceSynthesisOptions = {}
): string {
  const maxLessons = options.maxLessons ?? 3;
  const maxDiagnoses = options.maxDiagnoses ?? 3;

  const knowledge = new KnowledgeLifecycleManager();
  const memories = knowledge
    .queryMemories(storage, { limit: 100 })
    .filter((m) => m.status === "active")
    .filter(
      (m) =>
        m.scope === "." ||
        m.scope === skillId ||
        m.content.toLowerCase().includes(skillId.toLowerCase()) ||
        m.type === "failure_pattern"
    )
    .slice(0, maxLessons);

  const diagRows = storage.db
    .prepare(
      "SELECT error_fingerprint, normalized_error, COUNT(DISTINCT task_id) AS cnt FROM diagnoses WHERE project_id = ? GROUP BY error_fingerprint ORDER BY cnt DESC, MAX(created_at) DESC LIMIT ?"
    )
    .all(storage.projectId, maxDiagnoses);

  const evidenceLines: string[] = [];
  for (const m of memories) {
    const clean = m.content.trim().replace(/\s+/g, " ").slice(0, 180);
    if (clean && !beforeContent.includes(clean)) {
      evidenceLines.push(`- ${clean}`);
    }
  }
  for (const d of diagRows) {
    const normErr = String(d.normalized_error ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
    const fp = String(d.error_fingerprint ?? "").slice(0, 8);
    if (normErr && !beforeContent.includes(normErr)) {
      evidenceLines.push(`- Guard against recurring failure (${fp}, ${Number(d.cnt ?? 1)}x): ${normErr}`);
    }
  }

  if (options.llmSynthFn) {
    const prompt = [
      `Revise skill "${skillId}" concisely based ONLY on the observed failure clusters and verified memories below.`,
      "Preserve frontmatter, scope boundaries, and existing verification gates. Keep growth under 35%.",
      "",
      "Observed evidence:",
      ...evidenceLines,
      "",
      "Current SKILL.md:",
      beforeContent,
    ].join("\n");
    const generated = options.llmSynthFn(prompt);
    if (generated && generated.trim() && generated !== beforeContent) {
      return generated;
    }
  }

  if (evidenceLines.length === 0) return beforeContent;

  const beforeBytes = Math.max(1, Buffer.byteLength(beforeContent, "utf8"));
  const selectedLines: string[] = [];
  let addedBytes = Buffer.byteLength("\n\n## Observed Failure Prevention\n\n", "utf8");

  for (const line of evidenceLines) {
    const lineBytes = Buffer.byteLength(line + "\n", "utf8");
    if ((addedBytes + lineBytes) / beforeBytes > MAX_GROWTH_RATIO && beforeBytes > 2048) {
      break;
    }
    selectedLines.push(line);
    addedBytes += lineBytes;
  }

  if (selectedLines.length === 0) return beforeContent;

  const trimmed = beforeContent.replace(/\r\n/g, "\n").trimEnd();
  if (/^##\s+Observed Failure Prevention\b/m.test(trimmed)) {
    return `${trimmed}\n${selectedLines.join("\n")}\n`;
  }
  return `${trimmed}\n\n## Observed Failure Prevention\n\n${selectedLines.join("\n")}\n`;
}
