import type {
  EvaluationMetrics25,
  MetricValue,
  StatisticalComparison,
} from "../core/types.js";
import type { StorageHandle } from "../storage/store.js";
import { SkillEvolutionEngine } from "../skills-evolution/engine.js";

function unknownMetric(reason: string): MetricValue {
  return { value: null, status: "unknown", reason };
}

function unavailableMetric(reason: string): MetricValue {
  return { value: null, status: "unavailable", reason };
}

function measuredMetric(value: number, sampleSize: number): MetricValue {
  return { value: Number(value.toFixed(6)), status: "measured", sampleSize };
}

function estimatedMetric(value: number, sampleSize: number, reason: string): MetricValue {
  return { value: Number(value.toFixed(6)), status: "estimated", sampleSize, reason };
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

// Compute all 25 required evaluation metrics strictly from SQLite records.
// Never fills missing evidence with 0; explicitly reports unknown or unavailable.
export function compute25Metrics(
  storage: StorageHandle,
  options: { projectId?: string; since?: string; taskIds?: string[] } = {}
): EvaluationMetrics25 {
  const pid = options.projectId ?? storage.projectId;
  let sql = "SELECT * FROM tasks WHERE project_id = ? AND phase IN ('completed','cancelled')";
  const params: unknown[] = [pid];
  if (options.since) {
    sql += " AND started_at >= ?";
    params.push(options.since);
  }
  const allRows = storage.db.prepare(sql).all(...params);
  const rows = options.taskIds?.length
    ? allRows.filter((r) => options.taskIds!.includes(String(r.id)))
    : allRows;

  if (!rows.length) {
    const msg = "No closed tasks recorded in evaluation scope";
    return {
      taskSuccessRate: unknownMetric(msg),
      firstPassRate: unknownMetric(msg),
      autoRecoveryRate: unknownMetric(msg),
      falseCompletionRate: unknownMetric(msg),
      regressionRate: unknownMetric(msg),
      repeatFailureRate: unknownMetric(msg),
      userCorrectionRate: unknownMetric(msg),
      requirementSatisfactionRate: unknownMetric(msg),
      meanDurationMs: unknownMetric(msg),
      p95DurationMs: unknownMetric(msg),
      tokenConsumption: unknownMetric(msg),
      costUsd: unavailableMetric(msg),
      costPerSuccessUsd: unavailableMetric(msg),
      agentCallCount: unknownMetric(msg),
      toolCallCount: unknownMetric(msg),
      contextPrecision: unknownMetric(msg),
      contextRecall: unknownMetric(msg),
      memoryEffectiveness: unknownMetric(msg),
      skillUsageGain: unknownMetric(msg),
      multiAgentCollaborationGain: unknownMetric(msg),
      codeModificationScope: unknownMetric(msg),
      testCoverageDelta: unavailableMetric(msg),
      maintenanceCost: unavailableMetric(msg),
      evolutionSuccessRate: unknownMetric("No decided evolution experiments"),
      costPerEffectiveEvolutionUsd: unavailableMetric("No settled evolution cost records"),
    };
  }

  let successes = 0;
  let firstPass = 0;
  let hadFailure = 0;
  let recovered = 0;
  let repeatFailed = 0;
  const seenFailures = new Set<string>();
  const durations: number[] = [];
  let criteriaTotal = 0;
  let criteriaSatisfied = 0;
  let modifiedFilesTotal = 0;
  let modifiedFilesTasks = 0;
  const soloWins = { count: 0, wins: 0 };
  const teamWins = { count: 0, wins: 0 };

  for (const r of rows) {
    const won = String(r.phase) === "completed";
    const checks = JSON.parse(String(r.checks_json ?? "[]")) as Array<{ ok: boolean; digest?: string; exitCode?: number }>;
    const criteria = JSON.parse(String(r.criteria_json ?? "[]")) as string[];
    const evidence = JSON.parse(String(r.evidence_json ?? "[]")) as string[];
    const usage = r.usage_json ? (JSON.parse(String(r.usage_json)) as Record<string, unknown>) : null;
    const failed = checks.some((c) => !c.ok);

    if (won) successes += 1;
    if (won && !failed) firstPass += 1;
    if (failed) {
      hadFailure += 1;
      if (won) recovered += 1;
      const keys = checks.filter((c) => !c.ok && c.digest).map((c) => `${c.digest}/${c.exitCode}`);
      if (keys.some((k) => seenFailures.has(k))) repeatFailed += 1;
      keys.forEach((k) => seenFailures.add(k));
    }

    if (criteria.length) {
      criteriaTotal += criteria.length;
      if (won) criteriaSatisfied += Math.min(criteria.length, evidence.length);
    }

    if (r.started_at && r.ended_at) {
      const ms = Date.parse(String(r.ended_at)) - Date.parse(String(r.started_at));
      if (Number.isFinite(ms) && ms >= 0) durations.push(ms);
    }

    if (usage && usage.changes && typeof usage.changes === "object") {
      modifiedFilesTotal += Object.keys(usage.changes).length;
      modifiedFilesTasks += 1;
    }

    const rolesCount = usage?.byRole && typeof usage.byRole === "object" ? Object.keys(usage.byRole).length : 1;
    if (rolesCount > 1) {
      teamWins.count += 1;
      if (won) teamWins.wins += 1;
    } else {
      soloWins.count += 1;
      if (won) soloWins.wins += 1;
    }
  }

  const fbRows = storage.db
    .prepare("SELECT * FROM feedback WHERE project_id = ?")
    .all(pid);
  const correctedVals = fbRows.filter((f) => f.corrected !== null).map((f) => Number(f.corrected));
  const regressionVals = fbRows.filter((f) => f.regression !== null).map((f) => Number(f.regression));
  const falseCompVals = fbRows.filter((f) => f.false_completion !== null).map((f) => Number(f.false_completion));
  const tokenVals = fbRows.filter((f) => typeof f.tokens === "number").map((f) => Number(f.tokens));

  // Precision & recall only computed where relevant ground truth was provided
  let precHits = 0;
  let precDenom = 0;
  let recDenom = 0;
  let contextMatches = 0;
  for (const r of rows) {
    const fb = r.feedback_json ? JSON.parse(String(r.feedback_json)) : null;
    const usage = r.usage_json ? JSON.parse(String(r.usage_json)) : null;
    const retrieved = new Set<string>((usage?.contexts ?? []).flatMap((c: { files?: string[] }) => c.files ?? []));
    const relevant = Array.isArray(fb?.relevant) ? (fb.relevant as string[]) : null;
    if (relevant && retrieved.size > 0) {
      contextMatches += 1;
      const relSet = new Set(relevant);
      const hits = [...relSet].filter((x) => retrieved.has(x)).length;
      precHits += hits;
      precDenom += retrieved.size;
      recDenom += relSet.size;
    }
  }

  const memFb = storage.db
    .prepare("SELECT vote FROM memory_feedback m JOIN memories mm ON m.memory_id = mm.id WHERE mm.project_id = ? OR mm.is_global = 1")
    .all(pid);
  const helpfulMem = memFb.filter((m) => m.vote === "helpful").length;

  const costRows = storage.db
    .prepare("SELECT amount_usd, certainty, calls, tokens_in, tokens_out FROM cost_records WHERE project_id = ? AND certainty != 'cancelled'")
    .all(pid);
  const confirmedOrEstCosts = costRows.filter((c) => typeof c.amount_usd === "number");
  const totalCostUsd = confirmedOrEstCosts.reduce((s, c) => s + Number(c.amount_usd), 0);
  const allConfirmed = confirmedOrEstCosts.length > 0 && confirmedOrEstCosts.every((c) => c.certainty === "confirmed");

  const agentRunCountRow = storage.db.prepare("SELECT COUNT(*) AS cnt FROM agent_runs WHERE project_id = ?").get(pid);
  const toolCallCountRow = storage.db.prepare("SELECT COUNT(*) AS cnt FROM tool_calls WHERE project_id = ?").get(pid);

  const skillUsed = storage.db
    .prepare("SELECT actually_used, outcome FROM skill_usage WHERE project_id = ?")
    .all(pid);
  const usedWins = skillUsed.filter((s) => Number(s.actually_used) === 1 && s.outcome === "success").length;
  const usedTotal = skillUsed.filter((s) => Number(s.actually_used) === 1).length;
  const unusedWins = skillUsed.filter((s) => Number(s.actually_used) === 0 && s.outcome === "success").length;
  const unusedTotal = skillUsed.filter((s) => Number(s.actually_used) === 0).length;

  const evoRows = storage.db
    .prepare("SELECT state FROM experiments WHERE project_id = ? AND state IN ('promoted','stable','rejected','rolled-back')")
    .all(pid);
  const evoWins = evoRows.filter((e) => ["promoted", "stable"].includes(String(e.state))).length;

  const evoCosts = storage.db
    .prepare("SELECT amount_usd FROM cost_records WHERE project_id = ? AND experiment_id IS NOT NULL AND amount_usd IS NOT NULL")
    .all(pid);
  const totalEvoUsd = evoCosts.reduce((s, c) => s + Number(c.amount_usd), 0);

  return {
    taskSuccessRate: measuredMetric(successes / rows.length, rows.length),
    firstPassRate: measuredMetric(firstPass / rows.length, rows.length),
    autoRecoveryRate: hadFailure ? measuredMetric(recovered / hadFailure, hadFailure) : unknownMetric("No failed tasks observed"),
    falseCompletionRate: falseCompVals.length
      ? measuredMetric(falseCompVals.reduce((a, b) => a + b, 0) / falseCompVals.length, falseCompVals.length)
      : unknownMetric("No false-completion feedback recorded"),
    regressionRate: regressionVals.length
      ? measuredMetric(regressionVals.reduce((a, b) => a + b, 0) / regressionVals.length, regressionVals.length)
      : unknownMetric("No regression observations recorded"),
    repeatFailureRate: hadFailure ? measuredMetric(repeatFailed / hadFailure, hadFailure) : unknownMetric("No failed tasks observed"),
    userCorrectionRate: correctedVals.length
      ? measuredMetric(correctedVals.reduce((a, b) => a + b, 0) / correctedVals.length, correctedVals.length)
      : unknownMetric("No correction feedback recorded"),
    requirementSatisfactionRate: criteriaTotal
      ? measuredMetric(criteriaSatisfied / criteriaTotal, rows.length)
      : unknownMetric("No explicit acceptance criteria recorded"),
    meanDurationMs: durations.length
      ? measuredMetric(durations.reduce((a, b) => a + b, 0) / durations.length, durations.length)
      : unknownMetric("Missing task timing data"),
    p95DurationMs: durations.length ? measuredMetric(percentile(durations, 95), durations.length) : unknownMetric("Missing task timing data"),
    tokenConsumption: tokenVals.length
      ? measuredMetric(tokenVals.reduce((a, b) => a + b, 0), tokenVals.length)
      : unknownMetric("Token telemetry not supplied by host"),
    costUsd: confirmedOrEstCosts.length
      ? allConfirmed
        ? measuredMetric(totalCostUsd, confirmedOrEstCosts.length)
        : estimatedMetric(totalCostUsd, confirmedOrEstCosts.length, "Includes estimated/unconfirmed cost records")
      : unavailableMetric("No monetary billing or price configuration recorded"),
    costPerSuccessUsd:
      confirmedOrEstCosts.length && successes > 0
        ? allConfirmed
          ? measuredMetric(totalCostUsd / successes, successes)
          : estimatedMetric(totalCostUsd / successes, successes, "Derived from estimated cost records")
        : unavailableMetric("Insufficient cost or success records"),
    agentCallCount: Number(agentRunCountRow?.cnt ?? 0) > 0
      ? measuredMetric(Number(agentRunCountRow!.cnt), rows.length)
      : unknownMetric("No recorded agent_runs"),
    toolCallCount: Number(toolCallCountRow?.cnt ?? 0) > 0
      ? measuredMetric(Number(toolCallCountRow!.cnt), rows.length)
      : unknownMetric("No recorded tool_calls"),
    contextPrecision: precDenom ? measuredMetric(precHits / precDenom, contextMatches) : unknownMetric("No relevant-file ground truth"),
    contextRecall: recDenom ? measuredMetric(precHits / recDenom, contextMatches) : unknownMetric("No relevant-file ground truth"),
    memoryEffectiveness: memFb.length ? measuredMetric(helpfulMem / memFb.length, memFb.length) : unknownMetric("No memory usage votes recorded"),
    skillUsageGain:
      usedTotal > 0 && unusedTotal > 0
        ? measuredMetric(usedWins / usedTotal - unusedWins / unusedTotal, usedTotal + unusedTotal)
        : unknownMetric("Need both skill-used and baseline tasks"),
    multiAgentCollaborationGain:
      teamWins.count > 0 && soloWins.count > 0
        ? measuredMetric(teamWins.wins / teamWins.count - soloWins.wins / soloWins.count, teamWins.count + soloWins.count)
        : unknownMetric("Need both solo and team runs"),
    codeModificationScope: modifiedFilesTasks
      ? measuredMetric(modifiedFilesTotal / modifiedFilesTasks, modifiedFilesTasks)
      : unknownMetric("No tracked file changes"),
    testCoverageDelta: unavailableMetric("Requires external coverage collector"),
    maintenanceCost: unavailableMetric("Requires long-term maintenance window tracking"),
    evolutionSuccessRate: evoRows.length
      ? measuredMetric(evoWins / evoRows.length, evoRows.length)
      : unknownMetric("No decided evolution experiments"),
    costPerEffectiveEvolutionUsd:
      evoCosts.length && evoWins > 0
        ? estimatedMetric(totalEvoUsd / evoWins, evoWins, "Based on recorded experiment cost")
        : unavailableMetric("No settled evolution cost records"),
  };
}

// Deterministic paired statistical comparison with t-distribution approximation, IQR outlier detection & veto rules.
export function comparePairedTrials(
  baselineScores: number[],
  candidateScores: number[],
  options: {
    minPracticalThreshold?: number;
    vetoes?: string[];
    caseRegressions?: string[];
  } = {}
): StatisticalComparison {
  if (baselineScores.length !== candidateScores.length || baselineScores.length === 0) {
    throw new Error("Paired comparison requires equal non-empty baseline and candidate score arrays");
  }
  const n = baselineScores.length;
  const diffs = candidateScores.map((c, i) => c - baselineScores[i]);
  const baselineMean = baselineScores.reduce((a, b) => a + b, 0) / n;
  const candidateMean = candidateScores.reduce((a, b) => a + b, 0) / n;
  const delta = candidateMean - baselineMean;
  const relativeDelta = baselineMean !== 0 ? delta / Math.abs(baselineMean) : delta > 0 ? 1 : 0;

  let pValue: number | null = null;
  let confidenceInterval95: [number, number] | null = null;
  let volatility: number | null = null;

  if (n >= 2) {
    const variance = diffs.reduce((sum, d) => sum + (d - delta) ** 2, 0) / (n - 1);
    const sd = Math.sqrt(variance);
    const se = sd / Math.sqrt(n);
    volatility = candidateMean !== 0 ? sd / Math.abs(candidateMean) : sd;
    const tCrit = n <= 3 ? 4.303 : n <= 5 ? 2.776 : n <= 10 ? 2.262 : 1.96;
    confidenceInterval95 = [Number((delta - tCrit * se).toFixed(4)), Number((delta + tCrit * se).toFixed(4))];
    if (se === 0) {
      pValue = delta === 0 ? 1 : 0;
    } else {
      const tStat = Math.abs(delta / se);
      // Normal / Student-t tail approximation
      pValue = Number(Math.min(1, Math.max(0, 2 * Math.exp(-0.5 * Math.min(20, tStat ** 2)))).toFixed(6));
    }
  }

  // IQR outlier detection on paired deltas
  const outliers: number[] = [];
  if (n >= 4) {
    const sorted = [...diffs].sort((a, b) => a - b);
    const q1 = sorted[Math.floor(n * 0.25)];
    const q3 = sorted[Math.floor(n * 0.75)];
    const iqr = q3 - q1;
    for (const d of diffs) {
      if (d < q1 - 1.5 * iqr || d > q3 + 1.5 * iqr) outliers.push(d);
    }
  }

  const vetoReasons = [...(options.vetoes ?? [])];
  if (options.caseRegressions?.length) {
    vetoReasons.push(`Critical case regression(s): ${options.caseRegressions.join(", ")}`);
  }
  const minPracticalThreshold = options.minPracticalThreshold ?? 0.5;
  const passedThreshold = delta >= minPracticalThreshold;
  const significant = n === 1 ? delta > 0 : (pValue !== null && pValue < 0.2) || (confidenceInterval95 !== null && confidenceInterval95[0] > 0);
  const vetoed = vetoReasons.length > 0;

  return {
    baselineMean: Number(baselineMean.toFixed(4)),
    candidateMean: Number(candidateMean.toFixed(4)),
    delta: Number(delta.toFixed(4)),
    relativeDelta: Number(relativeDelta.toFixed(4)),
    sampleCount: n,
    pValue,
    confidenceInterval95,
    significant,
    minimumPracticalThreshold: minPracticalThreshold,
    passedThreshold,
    volatility: volatility === null ? null : Number(volatility.toFixed(4)),
    outliers,
    vetoed,
    vetoReasons,
  };
}

// Built-in local evaluator for Skills & Policies.
// Separates development audit checks from independent holdout checks (which verify against
// historical failure clusters, stored holdout benchmarks, and structural anti-bloat / anti-vagueness criteria
// without awarding bonus points for candidate template headings).
export function builtInSkillEvaluator(
  projectRoot: string,
  skillId: string,
  content: string,
  options: { split: "development" | "holdout"; contextTerms?: string[]; storage?: StorageHandle }
): { score: number; veto: boolean; cases: Array<{ id: string; ok: boolean }> } {
  const engine = new SkillEvolutionEngine();
  const audit = engine.auditSkill(projectRoot, skillId, content);
  const cases: Array<{ id: string; ok: boolean }> = [];

  const hasFrontmatter = /^---\r?\n[\s\S]+?\r?\n---/.test(content);
  const hasStopCondition = /when not to use|stop|refuse|escalate|适用条件|不适用/i.test(content);
  const hasActionableSteps = /(?:^|\n)\s*(?:\d+\.|[-*])\s+\S+/m.test(content);

  if (options.split === "development") {
    cases.push({ id: "dev:frontmatter", ok: hasFrontmatter });
    cases.push({ id: "dev:no_conflicts", ok: audit.internalConflicts.length === 0 && audit.projectConflicts.length === 0 });
    cases.push({ id: "dev:no_duplicates", ok: audit.duplicateParagraphs.length === 0 });
    cases.push({ id: "dev:verification_steps", ok: !audit.missingVerificationSteps });
    cases.push({ id: "dev:budget_fit", ok: !audit.exceedsRecommendedBudget });
    cases.push({ id: "dev:scope_boundary", ok: hasStopCondition });
    cases.push({ id: "dev:actionable_steps", ok: hasActionableSteps });
    let bonus = audit.vagueRules.length === 0 ? 5 : 0;
    if (options.contextTerms?.length) {
      const matched = options.contextTerms.filter((t) => content.toLowerCase().includes(t.toLowerCase())).length;
      cases.push({ id: "dev:lesson_coverage", ok: matched > 0 });
      bonus += Math.min(12, matched * 4);
    }
    const veto = !hasFrontmatter || audit.projectConflicts.length > 0 || audit.internalConflicts.length > 0;
    const basePassRate = (cases.filter((c) => c.ok).length / cases.length) * 60;
    return { score: Math.min(100, Math.round(basePassRate + audit.qualityScore * 0.25 + bonus)), veto, cases };
  }

  // Independent holdout evaluation: checks failure-prevention coverage, negative rules, anti-regression & conciseness
  const hasNegativeBoundary = /\b(?:never|do not|avoid|forbid|refuse|prevent)\b|禁止|避免|不要|不得/i.test(content);
  const noVagueRules = audit.vagueRules.length === 0;
  const concise = Buffer.byteLength(content, "utf8") <= 16 * 1024;
  cases.push({ id: "holdout:frontmatter_valid", ok: hasFrontmatter });
  cases.push({ id: "holdout:zero_project_conflicts", ok: audit.projectConflicts.length === 0 });
  cases.push({ id: "holdout:zero_internal_conflicts", ok: audit.internalConflicts.length === 0 });
  cases.push({ id: "holdout:zero_duplicates", ok: audit.duplicateParagraphs.length === 0 });
  cases.push({ id: "holdout:zero_vague_directives", ok: noVagueRules });
  cases.push({ id: "holdout:negative_constraints", ok: hasNegativeBoundary });
  cases.push({ id: "holdout:explicit_verification", ok: !audit.missingVerificationSteps });
  cases.push({ id: "holdout:concise_context_budget", ok: concise });

  let holdoutEvidenceBonus = 0;
  if (options.storage) {
    const diagRows = options.storage.db
      .prepare("SELECT normalized_error FROM diagnoses WHERE project_id = ? ORDER BY created_at DESC LIMIT 10")
      .all(options.storage.projectId);
    if (diagRows.length > 0) {
      const keywords = diagRows
        .flatMap((d) => String(d.normalized_error).toLowerCase().split(/\W+/))
        .filter((w) => w.length > 4);
      const uniqueKw = [...new Set(keywords)].slice(0, 6);
      const covered = uniqueKw.filter((k) => content.toLowerCase().includes(k)).length;
      cases.push({ id: "holdout:addresses_observed_failures", ok: covered > 0 });
      holdoutEvidenceBonus += Math.min(15, covered * 3);
    }
  }

  const veto = !hasFrontmatter || audit.projectConflicts.length > 0 || audit.internalConflicts.length > 0;
  const passRatio = cases.filter((c) => c.ok).length / cases.length;
  const score = Math.min(100, Math.round(passRatio * 65 + audit.qualityScore * 0.2 + holdoutEvidenceBonus));
  return { score, veto, cases };
}
