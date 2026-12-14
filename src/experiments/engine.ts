import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ExperimentDatasetSplit, StatisticalComparison } from "../core/types.js";
import { newId, normalizeRelPath, nowIso, sha256, stableHash } from "../core/utils.js";
import { recordEventInStorage } from "../events/bus.js";
import { BudgetManager } from "../budgeting/manager.js";
import { builtInSkillEvaluator, comparePairedTrials } from "../evaluation/metrics.js";
import { runCodingEvalFixtureSync } from "../evaluation/coding-eval.js";
import type { StorageHandle } from "../storage/store.js";

export interface ExperimentWorkspace {
  workspacePath: string;
  kind: "git-worktree" | "temp-copy";
  cleanup(): void;
}

export interface EvaluatorSpec {
  type: "external" | "builtin-skill" | "coding-fixture";
  command?: string[];
  timeoutSeconds?: number;
  contextTerms?: string[];
  fixtureDir?: string;
  host?: string;
}

export interface ExperimentRunOptions {
  kind: "skill" | "source" | "strategy" | "config";
  targetId: string;
  targetPath: string;
  baselineContent: string;
  candidateContent: string;
  devEvaluator: EvaluatorSpec;
  holdoutEvaluator: EvaluatorSpec;
  repeat?: number;
  seed?: number;
  minPracticalThreshold?: number;
  maxConcurrent?: number;
}

export interface ExperimentReport {
  experimentId: string;
  targetId: string;
  eligible: boolean;
  decision: "eligible" | "rejected_dev" | "rejected_holdout" | "vetoed" | "budget_exhausted";
  devComparison: StatisticalComparison;
  holdoutComparison: StatisticalComparison | null;
  trials: Array<{
    trialIndex: number;
    split: ExperimentDatasetSplit;
    orderMode: "AB" | "BA";
    baselineScore: number;
    candidateScore: number;
    veto: boolean;
    regressions: string[];
  }>;
  reasons: string[];
}

// Deterministic seeded PRNG for reproducible trial ordering (mulberry32)
function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let x = Math.imul(t ^ (t >>> 15), t | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function linkNodeModules(projectRoot: string, destDir: string): void {
  const candidates = [join(projectRoot, "node_modules"), join(projectRoot, "..")];
  const srcNm = candidates.find((p) => existsSync(join(p, "typescript")) || existsSync(join(p, "zod")));
  const destNm = join(destDir, "node_modules");
  if (!srcNm || existsSync(destNm)) return;
  try {
    symlinkSync(realpathSync(srcNm), destNm, process.platform === "win32" ? "junction" : "dir");
  } catch {
    cpSync(realpathSync(srcNm), destNm, { recursive: true, dereference: true });
  }
}

export function createIsolatedExperimentWorkspace(
  projectRoot: string,
  preferGitWorktree = true
): ExperimentWorkspace {
  const dir = mkdtempSync(join(tmpdir(), "devloop-exp-ws-"));
  const hasGit = existsSync(join(projectRoot, ".git"));
  let dirty = false;
  if (hasGit) {
    const st = spawnSync("git", ["--no-optional-locks", "status", "--porcelain"], {
      cwd: projectRoot,
      encoding: "utf8",
      timeout: 5000,
    });
    dirty = Boolean(st.stdout?.trim());
  }
  if (preferGitWorktree && hasGit && !dirty) {
    const wt = join(dir, "wt");
    const res = spawnSync("git", ["--no-optional-locks", "worktree", "add", "--detach", wt, "HEAD"], {
      cwd: projectRoot,
      encoding: "utf8",
      timeout: 15_000,
      windowsHide: true,
    });
    if (res.status === 0) {
      linkNodeModules(projectRoot, wt);
      return {
        workspacePath: wt,
        kind: "git-worktree",
        cleanup: () => {
          spawnSync("git", ["--no-optional-locks", "worktree", "remove", "--force", wt], {
            cwd: projectRoot,
            encoding: "utf8",
            timeout: 10_000,
          });
          rmSync(dir, { recursive: true, force: true });
        },
      };
    }
  }

  // Isolated copy of current working source + symlinked dependencies
  const copyRoot = join(dir, "copy");
  mkdirSync(copyRoot, { recursive: true });
  for (const sub of ["package.json", "tsconfig.json", "tsconfig.dashboard.json", "src", "scripts", "skills", "templates", "bin", "dashboard", "tests", "dist"]) {
    const src = join(projectRoot, sub);
    if (existsSync(src)) {
      cpSync(src, join(copyRoot, sub), { recursive: true });
    }
  }
  linkNodeModules(projectRoot, copyRoot);
  return {
    workspacePath: copyRoot,
    kind: "temp-copy",
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function runSingleEvaluation(
  storage: StorageHandle,
  spec: EvaluatorSpec,
  targetId: string,
  targetPath: string,
  content: string,
  trialIndex: number,
  split: "development" | "holdout"
): { score: number; veto: boolean; cases: Array<{ id: string; ok: boolean }> } {
  if (spec.type === "builtin-skill") {
    return builtInSkillEvaluator(storage.projectRoot, targetId, content, {
      split,
      contextTerms: spec.contextTerms,
      storage,
    });
  }
  if (spec.type === "coding-fixture") {
    if (!spec.fixtureDir) throw new Error("coding-fixture evaluator requires fixtureDir");
    const res = runCodingEvalFixtureSync(spec.fixtureDir, {
      skillContent: content,
      host: spec.host,
      timeoutMs: (spec.timeoutSeconds ?? 60) * 1000,
    });
    return {
      score: res.score,
      veto: res.veto,
      cases: [{ id: res.fixtureId, ok: res.passed }],
    };
  }
  const cmd = spec.command;
  if (!cmd || !cmd.length) throw new Error("Missing external evaluator command");
  const cwd = mkdtempSync(join(tmpdir(), "devloop-eval-"));
  try {
    const rel = normalizeRelPath(targetPath);
    const inputPath = join(cwd, rel);
    mkdirSync(dirname(inputPath), { recursive: true });
    writeFileSync(inputPath, content, { mode: 0o400 });
    const res = spawnSync(cmd[0], cmd.slice(1), {
      cwd,
      encoding: "utf8",
      timeout: (spec.timeoutSeconds ?? 30) * 1000,
      killSignal: "SIGKILL",
      maxBuffer: 2 * 1024 * 1024,
      env: {
        ...process.env,
        DEVLOOP_INPUT_FILE: inputPath,
        DEVLOOP_SKILL_FILE: inputPath,
        DEVLOOP_TRIAL: String(trialIndex),
        DEVLOOP_SPLIT: split,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (res.status !== 0 || res.error) {
      throw new Error(`Evaluator exited with ${res.status ?? res.error?.message}: ${res.stderr?.slice(0, 300)}`);
    }
    const stat = lstatSync(inputPath, { throwIfNoEntry: false });
    if (!stat?.isFile() || readFileSync(inputPath, "utf8") !== content) {
      throw new Error("Evaluator illegally altered its read-only input file");
    }
    const parsed = JSON.parse(res.stdout);
    const score = typeof parsed === "number" ? parsed : Number(parsed?.score);
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      throw new Error("Evaluator must output score between 0 and 100");
    }
    const rawCases = Array.isArray(parsed?.cases) ? parsed.cases : [];
    const cases = rawCases.map((c: { id: string; ok: boolean }) => ({
      id: createHash("sha256").update(String(c.id)).digest("hex").slice(0, 12),
      ok: Boolean(c.ok),
    }));
    return { score, veto: parsed?.veto === true || parsed?.ok === false, cases };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

export class ExperimentEngine {
  runPairedExperiment(storage: StorageHandle, opts: ExperimentRunOptions): ExperimentReport {
    const maxConcurrent = opts.maxConcurrent ?? 2;
    const activeCountRow = storage.db
      .prepare("SELECT COUNT(*) AS cnt FROM experiments WHERE project_id = ? AND state = 'running'")
      .get(storage.projectId);
    if (Number(activeCountRow?.cnt ?? 0) >= maxConcurrent) {
      throw new Error(`Concurrent experiment limit (${maxConcurrent}) reached`);
    }

    const repeat = Math.max(1, Math.min(10, opts.repeat ?? 2));
    const seed = opts.seed ?? 42;
    const rng = mulberry32(seed);
    const experimentId = newId();
    const expKey = stableHash({
      kind: opts.kind,
      targetId: opts.targetId,
      baseline: sha256(opts.baselineContent),
      candidate: sha256(opts.candidateContent),
      seed,
    });

    // Reserve budget before running evaluations
    const budget = new BudgetManager(storage.projectRoot);
    const reservation = budget.reserve(storage, {
      experimentId,
      calls: repeat * 4,
      paid: false,
      certainty: "reserved",
    });

    if (!reservation.allowed) {
      return {
        experimentId,
        targetId: opts.targetId,
        eligible: false,
        decision: "budget_exhausted",
        devComparison: {
          baselineMean: 0,
          candidateMean: 0,
          delta: 0,
          relativeDelta: 0,
          sampleCount: 0,
          pValue: null,
          confidenceInterval95: null,
          significant: false,
          minimumPracticalThreshold: opts.minPracticalThreshold ?? 0.5,
          passedThreshold: false,
          volatility: null,
          outliers: [],
          vetoed: true,
          vetoReasons: [reservation.reason ?? "Budget exhausted"],
        },
        holdoutComparison: null,
        trials: [],
        reasons: [reservation.reason ?? "Budget exhausted"],
      };
    }

    const now = nowIso();
    storage.transaction((db) => {
      db.prepare(`
        INSERT OR REPLACE INTO experiments(
          id, project_id, kind, target_id, key, state, baseline_digest, candidate_digest, workspace_path, summary_json, created_at, updated_at
        ) VALUES(?,?,?,?,?,'running',?,?,?,?,?,?)
      `).run(
        experimentId,
        storage.projectId,
        opts.kind,
        opts.targetId,
        expKey,
        sha256(opts.baselineContent),
        sha256(opts.candidateContent),
        null,
        JSON.stringify({ repeat, seed }),
        now,
        now
      );
    });

    const trials: ExperimentReport["trials"] = [];
    const devBase: number[] = [];
    const devCand: number[] = [];
    const holdBase: number[] = [];
    const holdCand: number[] = [];
    const vetoes: string[] = [];
    const devRegressions: string[] = [];
    const holdRegressions: string[] = [];
    let settledCalls = 0;

    try {
      for (const split of ["development", "holdout"] as const) {
        const spec = split === "development" ? opts.devEvaluator : opts.holdoutEvaluator;
        for (let i = 1; i <= repeat; i++) {
          const orderMode: "AB" | "BA" = (rng() < 0.5 ? i % 2 === 1 : i % 2 === 0) ? "AB" : "BA";
          const runInput = (content: string) => {
            settledCalls += 1;
            return runSingleEvaluation(storage, spec, opts.targetId, opts.targetPath, content, i, split);
          };

          const [first, second] =
            orderMode === "AB"
              ? [runInput(opts.baselineContent), runInput(opts.candidateContent)]
              : [runInput(opts.candidateContent), runInput(opts.baselineContent)];
          const baseRes = orderMode === "AB" ? first : second;
          const candRes = orderMode === "AB" ? second : first;

          const baseCases = new Map(baseRes.cases.map((c) => [c.id, c.ok]));
          const trialRegressions = candRes.cases
            .filter((c) => !c.ok && baseCases.get(c.id) === true)
            .map((c) => c.id);
          if (candRes.veto) vetoes.push(`${split}#${i}: evaluator veto`);
          if (trialRegressions.length) {
            if (split === "development") devRegressions.push(...trialRegressions);
            else holdRegressions.push(...trialRegressions);
          }

          if (split === "development") {
            devBase.push(baseRes.score);
            devCand.push(candRes.score);
          } else {
            holdBase.push(baseRes.score);
            holdCand.push(candRes.score);
          }

          trials.push({
            trialIndex: i,
            split,
            orderMode,
            baselineScore: baseRes.score,
            candidateScore: candRes.score,
            veto: candRes.veto,
            regressions: trialRegressions,
          });

          storage.transaction((db) => {
            db.prepare(`
              INSERT INTO experiment_trials(
                id, experiment_id, trial_index, order_mode, seed, baseline_score, candidate_score, veto, regressions_json, metrics_json, duration_ms, created_at
              ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
            `).run(
              newId(),
              experimentId,
              i,
              orderMode,
              seed,
              baseRes.score,
              candRes.score,
              candRes.veto ? 1 : 0,
              JSON.stringify(trialRegressions),
              JSON.stringify({ split }),
              0,
              nowIso()
            );
          });
        }
      }

      const minThreshold = opts.minPracticalThreshold ?? 0.5;
      const devComparison = comparePairedTrials(devBase, devCand, {
        minPracticalThreshold: minThreshold,
        vetoes: vetoes.filter((v) => v.startsWith("development")),
        caseRegressions: devRegressions.slice(0, 20),
      });
      const holdoutComparison = comparePairedTrials(holdBase, holdCand, {
        minPracticalThreshold: minThreshold,
        vetoes: vetoes.filter((v) => v.startsWith("holdout")),
        caseRegressions: holdRegressions.slice(0, 20),
      });

      const reasons: string[] = [];
      let decision: ExperimentReport["decision"] = "eligible";
      if (vetoes.length > 0 || devRegressions.length > 0 || holdRegressions.length > 0) {
        decision = "vetoed";
        reasons.push(
          ...vetoes,
          ...(devRegressions.length ? [`Dev regressions: ${devRegressions.join(", ")}`] : []),
          ...(holdRegressions.length ? [`Holdout regressions: ${holdRegressions.join(", ")}`] : [])
        );
      } else if (!devComparison.passedThreshold || devComparison.delta <= 0) {
        decision = "rejected_dev";
        reasons.push(`Development delta (${devComparison.delta}) did not meet minimum threshold (${minThreshold})`);
      } else if (!holdoutComparison.passedThreshold || holdoutComparison.delta <= 0) {
        decision = "rejected_holdout";
        reasons.push(
          `Holdout delta (${holdoutComparison.delta}) failed independent validation gate despite dev delta (${devComparison.delta})`
        );
      } else if (holdoutComparison.sampleCount >= 2 && !holdoutComparison.significant) {
        decision = "rejected_holdout";
        reasons.push(
          `Holdout improvement (${holdoutComparison.delta}) lacked statistical significance (p=${holdoutComparison.pValue})`
        );
      }

      const eligible = decision === "eligible";
      storage.transaction((db) => {
        db.prepare("UPDATE experiments SET state = ?, summary_json = ?, updated_at = ? WHERE id = ?").run(
          eligible ? "evaluated" : "rejected",
          JSON.stringify({ decision, devComparison, holdoutComparison, reasons }),
          nowIso(),
          experimentId
        );
        db.prepare(`
          INSERT INTO evaluation_results(
            id, experiment_id, target_type, target_id, split, eligible, metrics_25_json, stats_json, veto_reasons_json, evaluator_digest, created_at
          ) VALUES(?,?,?,?,?,?,?,?,?,?,?)
        `).run(
          newId(),
          experimentId,
          opts.kind,
          opts.targetId,
          "holdout",
          eligible ? 1 : 0,
          "{}",
          JSON.stringify({ devComparison, holdoutComparison }),
          JSON.stringify(reasons),
          stableHash({ dev: opts.devEvaluator, holdout: opts.holdoutEvaluator }),
          nowIso()
        );
      });

      recordEventInStorage(storage, {
        type: "evolution.completed",
        payload: { experimentId, targetId: opts.targetId, eligible, decision },
      });

      return {
        experimentId,
        targetId: opts.targetId,
        eligible,
        decision,
        devComparison,
        holdoutComparison,
        trials,
        reasons,
      };
    } catch (err) {
      storage.transaction((db) => {
        db.prepare("UPDATE experiments SET state = 'failed', updated_at = ? WHERE id = ?").run(nowIso(), experimentId);
      });
      throw err;
    } finally {
      if (reservation.reservationId) {
        budget.settle(storage, reservation.reservationId, {
          calls: settledCalls,
          amountUsd: null,
          certainty: "unconfirmed",
        });
      }
    }
  }
}
