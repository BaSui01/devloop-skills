import { spawnSync } from "node:child_process";
import type { FeedbackAnalysis } from "../core/types.js";
import { newId, nowIso, redactSensitive, sha256 } from "../core/utils.js";
import { listEvents, recordEventInStorage } from "../events/bus.js";
import { terms } from "../knowledge/rank.js";
import type { StorageHandle } from "../storage/store.js";

const ERROR_CATEGORY_PATTERNS: Array<[RegExp, string]> = [
  [
    /enoent|no such file or directory|cannot find module|module not found|err_module_not_found|filenotfounderror|unresolved import/i,
    "missing_module_or_file",
  ],
  [/eacces|eperm|permission denied|unauthorized|forbidden|\b401\b|\b403\b/i, "permission_or_auth_denied"],
  [/etimedout|timed? ?out|deadline exceeded|timeout of \d+/i, "timeout_exceeded"],
  [/econnrefused|econnreset|enotfound|network error|socket hang up/i, "network_unavailable"],
  [
    /cannot read propert(?:y|ies) of (?:undefined|null)|nullpointerexception|typeerror:.*undefined|referenceerror:/i,
    "null_or_undefined_reference",
  ],
  [/assertionerror|expected .* to (?:equal|be|match)|assert\.(?:equal|deepEqual)/i, "assertion_mismatch"],
  [/sqlite_busy|database is locked/i, "sqlite_lock_contention"],
  [/syntaxerror|unexpected token|ts\d{4}:|compile error|type '.*' is not assignable/i, "compile_or_type_error"],
  [/rate limit|too many requests|\b429\b|quota exceeded/i, "rate_limit_or_quota"],
  [/out of memory|heap out of memory|enomem/i, "memory_exhausted"],
];

export function normalizeErrorText(raw: string): {
  category: string;
  normalized: string;
  fingerprint: string;
  semanticTokens: string[];
} {
  const redacted = redactSensitive(raw || "");
  // Extract target module or file basename before normalizing full paths so
  // "/tmp/a/config.json" and "./config.json" yield the same subject token.
  const quotedPath = /['"`]([^'"`\r\n]{1,200})['"`]/.exec(redacted)?.[1] ?? "";
  const subjectBase = quotedPath
    ? quotedPath.replaceAll("\\", "/").split("/").filter((s) => s && s !== "." && s !== "..").at(-1) ?? ""
    : "";

  let normalized = redacted
    .replace(/\r?\n/g, " ")
    // Replace timestamps, UUIDs, absolute paths, temp names, hex/numeric line/col numbers
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, "<TS>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<UUID>")
    .replace(/(?:[A-Za-z]:\\|\/Users\/|\/home\/|\/tmp\/|\/var\/)[^\s"'`,;)}\]]+/g, "<PATH>")
    .replace(/:\d+:\d+/g, ":<LINE>:<COL>")
    .replace(/\bline \d+\b/gi, "line <LINE>")
    .replace(/\bport \d+\b/gi, "port <PORT>")
    .replace(/\b0x[0-9a-f]+\b/gi, "<HEX>")
    .replace(/\b\d{4,}\b/g, "<NUM>")
    .replace(/\s+/g, " ")
    .trim();

  let category = "unclassified_failure";
  for (const [pattern, cat] of ERROR_CATEGORY_PATTERNS) {
    if (pattern.test(redacted) || pattern.test(normalized)) {
      category = cat;
      break;
    }
  }

  const semanticTokens = [...new Set([category, ...terms(normalized), ...(subjectBase ? terms(subjectBase) : [])])].sort();

  // Fingerprint unifies semantically equivalent errors under the same category + canonical subject
  const fingerprintKey =
    category !== "unclassified_failure"
      ? `${category}:${subjectBase ? subjectBase.toLowerCase() : semanticTokens.slice(0, 4).join("|")}`
      : semanticTokens.slice(0, 6).join("|") || normalized.toLowerCase().slice(0, 120);

  return {
    category,
    normalized: normalized.slice(0, 500),
    fingerprint: sha256(fingerprintKey).slice(0, 24),
    semanticTokens,
  };
}

export function semanticErrorSimilarity(a: string, b: string): number {
  const normA = normalizeErrorText(a);
  const normB = normalizeErrorText(b);
  if (normA.fingerprint === normB.fingerprint) return 1;
  const setA = new Set(normA.semanticTokens);
  const setB = new Set(normB.semanticTokens);
  if (!setA.size || !setB.size) return 0;
  let intersect = 0;
  for (const t of setA) if (setB.has(t)) intersect += 1;
  const jaccard = intersect / (setA.size + setB.size - intersect);
  return normA.category === normB.category && normA.category !== "unclassified_failure"
    ? Math.max(jaccard, 0.7)
    : jaccard;
}

function detectRecentGitReverts(projectRoot: string): string[] {
  const res = spawnSync(
    "git",
    ["--no-optional-locks", "log", "-n", "10", "--grep=Revert", "--name-only", "--pretty=format:%H"],
    { cwd: projectRoot, encoding: "utf8", timeout: 4000, windowsHide: true }
  );
  if (res.status !== 0 || !res.stdout) return [];
  return res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^[a-f0-9]{40}$/.test(l));
}

export interface TaskRowView {
  id: string;
  goal: string;
  phase: string;
  scope: string[];
  checks: Array<{ gate?: string; digest?: string; ok: boolean; exitCode: number | null; output?: string; at?: string }>;
  diagnoses: string[];
  timeline: Array<{ action?: string; phase?: string; at?: string }>;
  criteria: string[];
  evidence: string[];
  usage?: {
    calls?: number;
    estimatedUsd?: number | null;
    contexts?: Array<{ files?: string[]; memory?: string[] }>;
    byRole?: Record<string, number>;
    events?: Array<{ host?: string; role?: string; result?: string; durationMs?: number }>;
  } | null;
  feedback?: Record<string, unknown> | null;
  startedAt: string;
  endedAt: string | null;
}

export class AutomaticFeedbackEngine {
  analyzeTask(storage: StorageHandle, taskId: string): FeedbackAnalysis {
    const row = storage.db
      .prepare("SELECT * FROM tasks WHERE id = ? AND project_id = ?")
      .get(taskId, storage.projectId);
    if (!row) throw new Error(`Task not found for feedback analysis: ${taskId}`);

    const task: TaskRowView = {
      id: String(row.id),
      goal: String(row.goal),
      phase: String(row.phase),
      scope: JSON.parse(String(row.scope_json ?? '["."]')),
      checks: JSON.parse(String(row.checks_json ?? "[]")),
      diagnoses: JSON.parse(String(row.diagnoses_json ?? "[]")),
      timeline: JSON.parse(String(row.timeline_json ?? "[]")),
      criteria: JSON.parse(String(row.criteria_json ?? "[]")),
      evidence: JSON.parse(String(row.evidence_json ?? "[]")),
      usage: row.usage_json ? JSON.parse(String(row.usage_json)) : null,
      feedback: row.feedback_json ? JSON.parse(String(row.feedback_json)) : null,
      startedAt: String(row.started_at),
      endedAt: row.ended_at ? String(row.ended_at) : null,
    };

    const events = listEvents(storage, { projectId: storage.projectId, taskId, limit: 500, order: "asc" }).items;
    const signals: string[] = [];

    const failedChecks = task.checks.filter((c) => !c.ok);
    const passedChecks = task.checks.filter((c) => c.ok);
    if (task.phase === "completed" && failedChecks.length === 0 && passedChecks.length > 0) {
      signals.push("first_pass_success");
    } else if (task.phase === "completed" && failedChecks.length > 0 && passedChecks.length > 0) {
      signals.push("multi_attempt_success");
      const anyCompile = failedChecks.some((c) => /build|tsc|compile/i.test(c.gate ?? "") || /ts\d{4}|syntax/i.test(c.output ?? ""));
      signals.push(anyCompile ? "compile_failure_then_fixed" : "test_failure_then_fixed");
    }

    // Detect repeated errors within the same task
    if (failedChecks.length >= 2) {
      const outputs = failedChecks.map((c) => normalizeErrorText(c.output ?? c.gate ?? String(c.exitCode)));
      const uniq = new Set(outputs.map((o) => o.fingerprint));
      if (uniq.size < outputs.length) signals.push("repeated_error");
    }

    // Detect user corrections, rejections, reopens, and false completions from events or feedback
    const userCorrected =
      Boolean(task.feedback?.corrected) || events.some((e) => e.type === "user.corrected");
    const userRejected = events.some((e) => e.type === "user.rejected");
    const reopened = task.timeline.filter((t) => t.action === "start" || t.action === "retry").length > 2;

    if (userCorrected) signals.push("user_reedit_requested");
    if (userRejected) signals.push("user_rejected_output");
    if (reopened) signals.push("task_reopened");

    if (
      Boolean(task.feedback?.falseCompletion) ||
      (task.phase === "completed" && (task.criteria.length > task.evidence.length || !passedChecks.length))
    ) {
      signals.push("false_completion");
    }
    if (task.criteria.length > task.evidence.length) {
      signals.push("requirement_missed");
    }

    // Check subsequent Git reverts touching this task's scope
    const revertedFiles = detectRecentGitReverts(storage.projectRoot);
    if (revertedFiles.some((f) => task.scope.some((s) => s === "." || f.startsWith(s)))) {
      signals.push("subsequent_git_revert");
    }

    // Check tool failures / redundant tool calls
    const toolCalls = storage.db
      .prepare("SELECT tool_name, ok FROM tool_calls WHERE task_id = ?")
      .all(taskId);
    const failedTools = new Map<string, number>();
    for (const tc of toolCalls) {
      if (Number(tc.ok) === 0) {
        const name = String(tc.tool_name);
        failedTools.set(name, (failedTools.get(name) ?? 0) + 1);
      }
    }
    if ([...failedTools.values()].some((n) => n >= 2)) {
      signals.push("redundant_tool_calls");
    }

    // Check context retrieval relevance
    const retrievedFiles = new Set((task.usage?.contexts ?? []).flatMap((c) => c.files ?? []));
    const relevantFiles = Array.isArray(task.feedback?.relevant) ? (task.feedback?.relevant as string[]) : [];
    if (retrievedFiles.size > 0 && relevantFiles.length > 0) {
      const hits = relevantFiles.filter((f) => retrievedFiles.has(f)).length;
      if (hits === 0) signals.push("ineffective_context");
    }

    // Check team collaboration efficiency
    const roleCount = Object.keys(task.usage?.byRole ?? {}).length;
    if (roleCount > 1 && task.phase !== "completed") {
      signals.push("ineffective_team_collaboration");
    }

    // Analyze primary error & cross-task aggregation
    const lastFailure = failedChecks.at(-1);
    const errText = lastFailure?.output || task.diagnoses.at(-1) || String(task.feedback?.cause ?? "");
    const normErr = errText ? normalizeErrorText(errText) : null;

    let priorMatchingTasks = 0;
    if (normErr) {
      const priorRows = storage.db
        .prepare("SELECT COUNT(DISTINCT task_id) AS cnt FROM diagnoses WHERE project_id = ? AND error_fingerprint = ? AND task_id != ?")
        .get(storage.projectId, normErr.fingerprint, taskId);
      priorMatchingTasks = Number(priorRows?.cnt ?? 0);
      if (priorMatchingTasks >= 1) {
        signals.push("cross_task_recurring_error");
      }
    }

    // Distinguish correlation vs causation: check that the skill was ACTUALLY used (never conflate recommendation with usage)
    const usedSkillEvents = events.filter((e) => e.type === "skill.used").map((e) => String(e.payload.skillId ?? ""));
    const confirmedSkills = Array.isArray(task.feedback?.skills) ? (task.feedback?.skills as string[]) : [];
    const actuallyUsedSkills = [...new Set([...usedSkillEvents, ...confirmedSkills])].filter(Boolean);

    // Derive root cause hypothesis & evidence-grounded confidence
    let hypothesis = "Task executed cleanly without observed anomalies.";
    let confidence = 0.85;
    const evidenceLinks: string[] = [`task:${taskId}`];
    const counterExamples: string[] = [];
    let causalLinkVerified = false;
    const recommendedActions: string[] = [];

    if (signals.includes("false_completion") || signals.includes("subsequent_git_revert")) {
      hypothesis = "Premature completion or regression detected after initial task closure.";
      confidence = 0.85;
      causalLinkVerified = true;
      recommendedActions.push("generate_regression_case", "review_acceptance_criteria");
    } else if (normErr) {
      hypothesis = `Failure category "${normErr.category}": ${normErr.normalized.slice(0, 180)}`;
      confidence = priorMatchingTasks >= 1 ? 0.82 : failedChecks.length > 0 && passedChecks.length > 0 ? 0.76 : 0.55;
      causalLinkVerified = failedChecks.length > 0 && passedChecks.length > 0;
      evidenceLinks.push(`error_fp:${normErr.fingerprint}`);
      if (priorMatchingTasks >= 1) {
        recommendedActions.push("extract_long_term_lesson", "generate_regression_case");
      }
      if (actuallyUsedSkills.length > 0 && signals.includes("repeated_error")) {
        // Only note skill correlation when skill was actually used and task had repeated errors; require verification before attributing blame.
        recommendedActions.push("evaluate_skill_guidance");
      }
    } else if (signals.includes("user_reedit_requested") || signals.includes("user_rejected_output")) {
      hypothesis = "Output required manual user correction or rejection; alignment or acceptance check gap.";
      confidence = 0.72;
      recommendedActions.push("record_user_correction_lesson");
    } else if (signals.includes("first_pass_success") && actuallyUsedSkills.length > 0) {
      hypothesis = `Verified first-pass success utilizing skills [${actuallyUsedSkills.join(", ")}].`;
      confidence = 0.8;
      causalLinkVerified = true;
      recommendedActions.push("reinforce_strategy");
    }

    const status: FeedbackAnalysis["status"] =
      confidence >= 0.65 ? "confirmed" : "pending_verification";

    const analysis: FeedbackAnalysis = {
      id: newId(),
      projectId: storage.projectId,
      taskId,
      signals: [...new Set(signals)],
      errorFingerprint: normErr?.fingerprint ?? null,
      normalizedError: normErr?.normalized ?? null,
      rootCauseHypothesis: hypothesis,
      confidence,
      evidenceLinks,
      counterExamples,
      causalLinkVerified,
      status,
      recommendedActions: [...new Set(recommendedActions)],
      createdAt: nowIso(),
    };

    // Persist automatic feedback & diagnosis into SQLite
    storage.transaction((db) => {
      db.prepare(`
        INSERT OR REPLACE INTO feedback(
          id, project_id, task_id, source, trust_level, corrected, regression, false_completion,
          model, skills_json, relevant_json, memory_votes_json, tokens, questions, cause, details_json, created_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        sha256(`auto-fb:${taskId}`),
        storage.projectId,
        taskId,
        "automatic-feedback-engine",
        "devloop-observed",
        userCorrected ? 1 : 0,
        signals.includes("subsequent_git_revert") || signals.includes("version_regression") ? 1 : 0,
        signals.includes("false_completion") ? 1 : 0,
        typeof task.feedback?.model === "string" ? task.feedback.model : null,
        JSON.stringify(actuallyUsedSkills),
        JSON.stringify(relevantFiles),
        JSON.stringify(task.feedback?.memory ?? {}),
        typeof task.feedback?.tokens === "number" ? task.feedback.tokens : null,
        typeof task.feedback?.questions === "number" ? task.feedback.questions : null,
        normErr?.category ?? null,
        JSON.stringify({ signals: analysis.signals, confidence }),
        analysis.createdAt
      );

      if (normErr) {
        db.prepare(`
          INSERT INTO diagnoses(
            id, project_id, task_id, error_fingerprint, normalized_error, hypothesis,
            confidence, causal_verified, status, evidence_json, counter_examples_json, actions_json, created_at
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
        `).run(
          analysis.id,
          storage.projectId,
          taskId,
          normErr.fingerprint,
          normErr.normalized,
          analysis.rootCauseHypothesis,
          analysis.confidence,
          analysis.causalLinkVerified ? 1 : 0,
          analysis.status,
          JSON.stringify(analysis.evidenceLinks),
          JSON.stringify(analysis.counterExamples),
          JSON.stringify(analysis.recommendedActions),
          analysis.createdAt
        );
      }
    });

    if (signals.includes("false_completion") || signals.includes("subsequent_git_revert")) {
      recordEventInStorage(storage, {
        type: "regression.detected",
        taskId,
        payload: { signals, fingerprint: normErr?.fingerprint ?? null },
      });
    }

    return analysis;
  }

  clusterFailures(storage: StorageHandle, limit = 1000): Array<{
    fingerprint: string;
    normalizedError: string;
    taskIds: string[];
    count: number;
    avgConfidence: number;
    causalVerifiedCount: number;
  }> {
    const rows = storage.queryPaged("diagnoses", {
      whereSql: "project_id = ?",
      params: [storage.projectId],
      orderBy: "created_at DESC",
      limit,
    }).items;

    const groups: Array<{
      fingerprint: string;
      normalizedError: string;
      taskIds: Set<string>;
      confidences: number[];
      causalVerifiedCount: number;
    }> = [];

    for (const r of rows) {
      const fp = String(r.error_fingerprint);
      const err = String(r.normalized_error);
      const taskId = String(r.task_id);
      const conf = Number(r.confidence ?? 0.5);
      const causal = Number(r.causal_verified ?? 0) === 1;

      let target = groups.find((g) => g.fingerprint === fp || semanticErrorSimilarity(g.normalizedError, err) >= 0.72);
      if (!target) {
        target = {
          fingerprint: fp,
          normalizedError: err,
          taskIds: new Set<string>(),
          confidences: [],
          causalVerifiedCount: 0,
        };
        groups.push(target);
      }
      target.taskIds.add(taskId);
      target.confidences.push(conf);
      if (causal) target.causalVerifiedCount += 1;
    }

    return groups
      .map((g) => ({
        fingerprint: g.fingerprint,
        normalizedError: g.normalizedError,
        taskIds: [...g.taskIds],
        count: g.taskIds.size,
        avgConfidence: g.confidences.reduce((a, b) => a + b, 0) / g.confidences.length,
        causalVerifiedCount: g.causalVerifiedCount,
      }))
      .sort((a, b) => b.count - a.count);
  }
}
