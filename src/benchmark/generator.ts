import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { BenchmarkCase, ExperimentDatasetSplit } from "../core/types.js";
import { newId, normalizeRelPath, nowIso, redactSensitive, sha256, stableHash } from "../core/utils.js";
import type { StorageHandle } from "../storage/store.js";

export interface FailureFixSample {
  title: string;
  category: string;
  groupKey: string;
  sourceTaskId?: string;
  brokenRevision?: string;
  fixedRevision?: string;
  brokenFiles: Record<string, string>;
  fixedFiles: Record<string, string>;
  testCommand: string[];
  preferredSplit?: ExperimentDatasetSplit;
}

export interface GeneratedRegressionResult {
  benchmarkCase: BenchmarkCase;
  testFile: string | null;
  verifiedBrokenFails: boolean;
  verifiedFixedPasses: boolean;
  flakyDetected: boolean;
}

const VALID_SPLITS: ExperimentDatasetSplit[] = [
  "development",
  "validation",
  "holdout",
  "regression",
  "canary",
  "critical",
];

// Deterministic group-based split prevents data leakage of similar issues across train & holdout.
export function assignSplitByGroup(
  groupKey: string,
  preferredSplit?: ExperimentDatasetSplit
): ExperimentDatasetSplit {
  if (preferredSplit && VALID_SPLITS.includes(preferredSplit)) return preferredSplit;
  const bucket = parseInt(sha256(groupKey).slice(0, 8), 16) % 10;
  if (bucket < 5) return "development";
  if (bucket < 7) return "validation";
  if (bucket < 9) return "holdout";
  return "regression";
}

function runIsolatedHarness(
  files: Record<string, string>,
  testCommand: string[],
  timeoutMs = 15_000
): { ok: boolean; exitCode: number | null; output: string } {
  const dir = mkdtempSync(join(tmpdir(), "devloop-bench-"));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const cleanRel = normalizeRelPath(rel);
      const target = join(dir, cleanRel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content, "utf8");
    }
    const [cmd, ...args] = testCommand;
    const res = spawnSync(cmd, args, {
      cwd: dir,
      encoding: "utf8",
      timeout: timeoutMs,
      killSignal: "SIGKILL",
      shell: false,
      windowsHide: true,
    });
    return {
      ok: res.status === 0 && !res.error,
      exitCode: res.status,
      output: redactSensitive([res.stdout, res.stderr, res.error?.message].filter(Boolean).join("\n")).slice(-1000),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export class AutomaticBenchmarkGenerator {
  // E20: Convert a real failure + subsequent fix into an isolated verified regression benchmark.
  generateFromFailureAndFix(
    storage: StorageHandle,
    sample: FailureFixSample,
    options: { emitRegressionTestFile?: boolean; regressionFilePath?: string } = {}
  ): GeneratedRegressionResult {
    // 1. Sanitize sensitive data FIRST so verification tests the exact stored files
    const sanitizedBroken: Record<string, string> = {};
    for (const [k, v] of Object.entries(sample.brokenFiles)) {
      sanitizedBroken[normalizeRelPath(k)] = redactSensitive(v);
    }
    const sanitizedFixed: Record<string, string> = {};
    for (const [k, v] of Object.entries(sample.fixedFiles)) {
      sanitizedFixed[normalizeRelPath(k)] = redactSensitive(v);
    }

    // 2. Verify sanitized broken version actually fails
    const brokenRun = runIsolatedHarness(sanitizedBroken, sample.testCommand);
    const verifiedBrokenFails = !brokenRun.ok;

    // 3. Verify sanitized fixed version passes consistently (run twice to exclude flaky passes)
    const fixedRun1 = runIsolatedHarness(sanitizedFixed, sample.testCommand);
    const fixedRun2 = runIsolatedHarness(sanitizedFixed, sample.testCommand);
    const verifiedFixedPasses = fixedRun1.ok && fixedRun2.ok;
    const flakyDetected = fixedRun1.ok !== fixedRun2.ok;

    if (!verifiedBrokenFails) {
      throw new Error("Rejected benchmark case: supplied broken version did not fail the reproduction check");
    }
    if (!verifiedFixedPasses) {
      throw new Error("Rejected benchmark case: fixed version did not pass consistently");
    }

    const split = assignSplitByGroup(sample.groupKey, sample.preferredSplit);
    const reproInput = {
      brokenFiles: sanitizedBroken,
      fixedFiles: sanitizedFixed,
      testCommand: sample.testCommand,
    };
    const assertions = {
      expectBrokenFail: true,
      expectFixedPass: true,
      brokenExitCode: brokenRun.exitCode,
      fixedExitCode: fixedRun1.exitCode,
    };
    const id = newId();
    const integrityHash = stableHash({
      groupKey: sample.groupKey,
      split,
      reproInput,
      assertions,
    });
    const now = nowIso();

    const bench: BenchmarkCase = {
      id,
      projectId: storage.projectId,
      split,
      groupKey: sample.groupKey,
      category: sample.category,
      title: redactSensitive(sample.title),
      sourceTaskId: sample.sourceTaskId ?? null,
      brokenRevision: sample.brokenRevision ?? null,
      fixedRevision: sample.fixedRevision ?? null,
      reproInput,
      assertions,
      verifiedBrokenFails,
      verifiedFixedPasses,
      integrityHash,
      version: 1,
      createdAt: now,
    };

    let testFile: string | null = null;
    if (options.emitRegressionTestFile) {
      const targetRel = normalizeRelPath(
        options.regressionFilePath ?? `.agents/state/benchmarks/reg-${id.slice(0, 8)}.test.mjs`
      );
      const absTarget = join(storage.projectRoot, targetRel);
      mkdirSync(dirname(absTarget), { recursive: true });
      const testCode = [
        'import test from "node:test";',
        'import assert from "node:assert/strict";',
        'import { spawnSync } from "node:child_process";',
        'import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";',
        'import { dirname, join } from "node:path";',
        'import { tmpdir } from "node:os";',
        "",
        `const spec = ${JSON.stringify({ title: bench.title, reproInput })};`,
        "",
        "function runFiles(files) {",
        '  const dir = mkdtempSync(join(tmpdir(), "dl-reg-"));',
        "  try {",
        "    for (const [f, body] of Object.entries(files)) {",
        "      mkdirSync(dirname(join(dir, f)), { recursive: true });",
        '      writeFileSync(join(dir, f), body, "utf8");',
        "    }",
        "    const [cmd, ...args] = spec.reproInput.testCommand;",
        '    return spawnSync(cmd, args, { cwd: dir, encoding: "utf8", timeout: 15000 }).status === 0;',
        "  } finally { rmSync(dir, { recursive: true, force: true }); }",
        "}",
        "",
        "test(spec.title, () => {",
        '  assert.equal(runFiles(spec.reproInput.brokenFiles), false, "Broken snapshot must fail");',
        '  assert.equal(runFiles(spec.reproInput.fixedFiles), true, "Fixed snapshot must pass");',
        "});",
        "",
      ].join("\n");
      writeFileSync(absTarget, testCode, "utf8");
      testFile = targetRel;
    }

    storage.transaction((db) => {
      db.prepare(`
        INSERT INTO benchmark_cases(
          id, project_id, split, group_key, category, title, source_task_id,
          broken_revision, fixed_revision, repro_json, assertions_json,
          verified_broken_fails, verified_fixed_passes, integrity_hash, version, created_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        bench.id,
        bench.projectId,
        bench.split,
        bench.groupKey,
        bench.category,
        bench.title,
        bench.sourceTaskId,
        bench.brokenRevision,
        bench.fixedRevision,
        JSON.stringify(bench.reproInput),
        JSON.stringify(bench.assertions),
        1,
        1,
        bench.integrityHash,
        bench.version,
        bench.createdAt
      );

      db.prepare(`
        INSERT INTO regression_cases(
          id, project_id, task_id, error_fingerprint, check_digest, exit_code, recovered, test_file, benchmark_case_id, created_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?)
      `).run(
        newId(),
        storage.projectId,
        sample.sourceTaskId ?? null,
        sha256(sample.groupKey).slice(0, 24),
        sha256(sample.testCommand.join(" ")),
        brokenRun.exitCode,
        1,
        testFile,
        bench.id,
        now
      );
    });

    return {
      benchmarkCase: bench,
      testFile,
      verifiedBrokenFails,
      verifiedFixedPasses,
      flakyDetected,
    };
  }

  // Strictly prevent candidate generators from reading holdout answers (anti-leakage guard).
  getCasesBySplit(
    storage: StorageHandle,
    split: ExperimentDatasetSplit,
    options: { callerRole: "evaluator" | "candidate_generator" | "auditor"; limit?: number } = { callerRole: "evaluator" }
  ): BenchmarkCase[] {
    if (options.callerRole === "candidate_generator" && (split === "holdout" || split === "critical")) {
      throw new Error(`Access denied: candidate_generator cannot read "${split}" dataset (data-leakage guard)`);
    }
    const rows = storage.queryPaged("benchmark_cases", {
      whereSql: "split = ? AND (project_id = ? OR project_id IS NULL)",
      params: [split, storage.projectId],
      orderBy: "created_at DESC",
      limit: options.limit ?? 1000,
    }).items;

    return rows.map((r) => {
      const reproInput = JSON.parse(String(r.repro_json));
      const assertions = JSON.parse(String(r.assertions_json));
      const groupKey = String(r.group_key);
      const expectedHash = stableHash({ groupKey, split: String(r.split), reproInput, assertions });
      if (expectedHash !== String(r.integrity_hash)) {
        throw new Error(`Benchmark case integrity failure for ${String(r.id)}`);
      }
      return {
        id: String(r.id),
        projectId: r.project_id ? String(r.project_id) : null,
        split: String(r.split) as ExperimentDatasetSplit,
        groupKey,
        category: String(r.category),
        title: String(r.title),
        sourceTaskId: r.source_task_id ? String(r.source_task_id) : null,
        brokenRevision: r.broken_revision ? String(r.broken_revision) : null,
        fixedRevision: r.fixed_revision ? String(r.fixed_revision) : null,
        reproInput,
        assertions,
        verifiedBrokenFails: Number(r.verified_broken_fails) === 1,
        verifiedFixedPasses: Number(r.verified_fixed_passes) === 1,
        integrityHash: String(r.integrity_hash),
        version: Number(r.version),
        createdAt: String(r.created_at),
      };
    });
  }

  // Built-in executable evaluator for regression / benchmark suites (zero external script required).
  evaluateStoredBenchmarks(
    storage: StorageHandle,
    split: ExperimentDatasetSplit
  ): { total: number; passed: number; score: number; cases: Array<{ id: string; ok: boolean; durationMs: number }> } {
    const list = this.getCasesBySplit(storage, split, { callerRole: "evaluator" });
    const results: Array<{ id: string; ok: boolean; durationMs: number }> = [];
    for (const item of list) {
      const started = performance.now();
      const fixedFiles = (item.reproInput.fixedFiles ?? {}) as Record<string, string>;
      const cmd = (item.reproInput.testCommand ?? []) as string[];
      const res = cmd.length ? runIsolatedHarness(fixedFiles, cmd) : { ok: false };
      results.push({ id: item.id, ok: res.ok, durationMs: Math.round(performance.now() - started) });
    }
    const passed = results.filter((r) => r.ok).length;
    return {
      total: results.length,
      passed,
      score: results.length ? Math.round((passed / results.length) * 100) : 0,
      cases: results,
    };
  }
}
