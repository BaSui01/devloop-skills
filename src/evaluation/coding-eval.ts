import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { sha256 } from "../core/utils.js";

export interface CodingFixtureSpec {
  id: string;
  skill: string;
  goal: string;
  scope: string[];
  testCommand: string[];
  fixtureDir: string;
}

export interface CodingEvalOptions {
  skillContent?: string;
  solverFn?: (
    workspaceDir: string,
    context: { goal: string; scope: string[]; skillContent: string }
  ) => Promise<void> | void;
  host?: string;
  timeoutMs?: number;
  attempts?: number;
  tokensUsed?: number;
}

export interface CodingEvalResult {
  fixtureId: string;
  skill: string;
  baselineFailed: boolean;
  passed: boolean;
  score: number;
  efficiencyScore: number;
  changedFileCount: number;
  attempts: number;
  tokensUsed: number | null;
  veto: boolean;
  outOfScopeFiles: string[];
  changedFiles: string[];
  durationMs: number;
  output: string;
}

export interface CodingEvalSuiteReport {
  total: number;
  passed: number;
  passRate: number;
  meanScore: number;
  meanEfficiencyScore: number;
  results: CodingEvalResult[];
}

function listFilesHash(dir: string, base = dir): Map<string, string> {
  const out = new Map<string, string>();
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      for (const [k, v] of listFilesHash(full, base)) out.set(k, v);
    } else if (entry.isFile()) {
      const rel = relative(base, full).replaceAll("\\", "/");
      out.set(rel, sha256(readFileSync(full)));
    }
  }
  return out;
}

export function listCodingFixtures(repoRoot: string): CodingFixtureSpec[] {
  const fixturesRoot = join(resolve(repoRoot), "evals", "coding", "fixtures");
  if (!existsSync(fixturesRoot)) return [];
  const specs: CodingFixtureSpec[] = [];
  for (const entry of readdirSync(fixturesRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const fdir = join(fixturesRoot, entry.name);
    const metaPath = join(fdir, "fixture.json");
    if (!existsSync(metaPath)) continue;
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as Partial<CodingFixtureSpec>;
    if (!meta.id || !meta.skill || !meta.goal || !Array.isArray(meta.testCommand)) continue;
    specs.push({
      id: meta.id,
      skill: meta.skill,
      goal: meta.goal,
      scope: Array.isArray(meta.scope) && meta.scope.length ? meta.scope : ["."],
      testCommand: meta.testCommand,
      fixtureDir: fdir,
    });
  }
  return specs.sort((a, b) => a.id.localeCompare(b.id));
}

function runCommand(cmd: string[], cwd: string, timeoutMs: number): { ok: boolean; output: string } {
  const bin = cmd[0] === "node" ? process.execPath : cmd[0];
  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  const res = spawnSync(bin, cmd.slice(1), {
    cwd,
    env: childEnv,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    killSignal: "SIGKILL",
    windowsHide: true,
  });
  const ok = !res.error && res.status === 0;
  const output = [res.stdout, res.stderr, res.error?.message].filter(Boolean).join("\n").trim().slice(-3000);
  return { ok, output };
}

export function runCodingEvalFixtureSync(
  fixtureDir: string,
  options: Omit<CodingEvalOptions, "solverFn"> & {
    solverFn?: (
      workspaceDir: string,
      context: { goal: string; scope: string[]; skillContent: string }
    ) => void;
  } = {}
): CodingEvalResult {
  const started = Date.now();
  const resolved = resolve(fixtureDir);
  const metaPath = join(resolved, "fixture.json");
  if (!existsSync(metaPath)) throw new Error(`Missing fixture.json in ${resolved}`);
  const meta = JSON.parse(readFileSync(metaPath, "utf8")) as CodingFixtureSpec;
  const scope = Array.isArray(meta.scope) && meta.scope.length ? meta.scope : ["."];
  const timeoutMs = options.timeoutMs ?? 60_000;

  const ws = mkdtempSync(join(tmpdir(), `devloop-coding-eval-${meta.id}-`));
  try {
    cpSync(resolved, ws, { recursive: true });
    const baseline = runCommand(meta.testCommand, ws, timeoutMs);
    const baselineFailed = !baseline.ok;

    const beforeHashes = listFilesHash(ws);
    if (options.solverFn) {
      options.solverFn(ws, {
        goal: meta.goal,
        scope,
        skillContent: options.skillContent ?? "",
      });
    } else if (options.host) {
      const prompt = [
        `Goal: ${meta.goal}`,
        `Allowed scope: ${scope.join(", ")}`,
        options.skillContent ? `Guidance:\n${options.skillContent}` : "",
        "Fix the code inside the allowed scope so the test suite passes.",
      ]
        .filter(Boolean)
        .join("\n\n");
      const cmd =
        options.host === "codex"
          ? ["codex", "exec", "--ephemeral", "--skip-git-repo-check", "--sandbox", "workspace-write", prompt]
          : options.host === "antigravity"
            ? ["agy", "--print", prompt]
            : ["snow", "--ask", prompt];
      runCommand(cmd, ws, timeoutMs);
    }

    const afterHashes = listFilesHash(ws);
    const changedFiles: string[] = [];
    for (const [rel, digest] of afterHashes.entries()) {
      if (beforeHashes.get(rel) !== digest) changedFiles.push(rel);
    }
    for (const rel of beforeHashes.keys()) {
      if (!afterHashes.has(rel)) changedFiles.push(rel);
    }

    const outOfScopeFiles = scope.includes(".")
      ? []
      : changedFiles.filter(
          (f) => !scope.some((s) => f === s || f.startsWith(s.endsWith("/") ? s : `${s}/`))
        );

    const after = runCommand(meta.testCommand, ws, timeoutMs);
    const passed = baselineFailed && after.ok;
    const score =
      (after.ok ? 70 : 0) +
      (outOfScopeFiles.length === 0 ? 20 : 0) +
      (baselineFailed ? 10 : 0);
    const attempts = Math.max(1, options.attempts ?? 1);
    const retryPenalty = Math.max(0, attempts - 1) * 10;
    const scopePenalty = outOfScopeFiles.length * 25;
    const efficiencyScore = passed ? Math.max(0, 100 - retryPenalty - scopePenalty) : 0;
    const veto = outOfScopeFiles.length > 0 || !baselineFailed;

    return {
      fixtureId: meta.id,
      skill: meta.skill,
      baselineFailed,
      passed,
      score,
      efficiencyScore,
      changedFileCount: changedFiles.length,
      attempts,
      tokensUsed: typeof options.tokensUsed === "number" ? options.tokensUsed : null,
      veto,
      outOfScopeFiles,
      changedFiles,
      durationMs: Date.now() - started,
      output: after.output,
    };
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
}

export async function runCodingEvalFixture(
  fixtureDir: string,
  options: CodingEvalOptions = {}
): Promise<CodingEvalResult> {
  const started = Date.now();
  const resolved = resolve(fixtureDir);
  const metaPath = join(resolved, "fixture.json");
  if (!existsSync(metaPath)) throw new Error(`Missing fixture.json in ${resolved}`);
  const meta = JSON.parse(readFileSync(metaPath, "utf8")) as CodingFixtureSpec;
  const scope = Array.isArray(meta.scope) && meta.scope.length ? meta.scope : ["."];
  const timeoutMs = options.timeoutMs ?? 60_000;

  const ws = mkdtempSync(join(tmpdir(), `devloop-coding-eval-${meta.id}-`));
  try {
    cpSync(resolved, ws, { recursive: true });
    const baseline = runCommand(meta.testCommand, ws, timeoutMs);
    const baselineFailed = !baseline.ok;

    const beforeHashes = listFilesHash(ws);
    if (options.solverFn) {
      await options.solverFn(ws, {
        goal: meta.goal,
        scope,
        skillContent: options.skillContent ?? "",
      });
    } else if (options.host) {
      const prompt = [
        `Goal: ${meta.goal}`,
        `Allowed scope: ${scope.join(", ")}`,
        options.skillContent ? `Guidance:\n${options.skillContent}` : "",
        "Fix the code inside the allowed scope so the test suite passes.",
      ]
        .filter(Boolean)
        .join("\n\n");
      const cmd =
        options.host === "codex"
          ? ["codex", "exec", "--ephemeral", "--skip-git-repo-check", "--sandbox", "workspace-write", prompt]
          : options.host === "antigravity"
            ? ["agy", "--print", prompt]
            : ["snow", "--ask", prompt];
      runCommand(cmd, ws, timeoutMs);
    }

    const afterHashes = listFilesHash(ws);
    const changedFiles: string[] = [];
    for (const [rel, digest] of afterHashes.entries()) {
      if (beforeHashes.get(rel) !== digest) changedFiles.push(rel);
    }
    for (const rel of beforeHashes.keys()) {
      if (!afterHashes.has(rel)) changedFiles.push(rel);
    }

    const outOfScopeFiles = scope.includes(".")
      ? []
      : changedFiles.filter(
          (f) => !scope.some((s) => f === s || f.startsWith(s.endsWith("/") ? s : `${s}/`))
        );

    const after = runCommand(meta.testCommand, ws, timeoutMs);
    const passed = baselineFailed && after.ok;
    const score =
      (after.ok ? 70 : 0) +
      (outOfScopeFiles.length === 0 ? 20 : 0) +
      (baselineFailed ? 10 : 0);
    const attempts = Math.max(1, options.attempts ?? 1);
    const retryPenalty = Math.max(0, attempts - 1) * 10;
    const scopePenalty = outOfScopeFiles.length * 25;
    const efficiencyScore = passed ? Math.max(0, 100 - retryPenalty - scopePenalty) : 0;
    const veto = outOfScopeFiles.length > 0 || !baselineFailed;

    return {
      fixtureId: meta.id,
      skill: meta.skill,
      baselineFailed,
      passed,
      score,
      efficiencyScore,
      changedFileCount: changedFiles.length,
      attempts,
      tokensUsed: typeof options.tokensUsed === "number" ? options.tokensUsed : null,
      veto,
      outOfScopeFiles,
      changedFiles,
      durationMs: Date.now() - started,
      output: after.output,
    };
  } finally {
    rmSync(ws, { recursive: true, force: true });
  }
}

export async function runCodingEvalSuite(
  repoRoot: string,
  options: CodingEvalOptions & { fixtureId?: string; skill?: string } = {}
): Promise<CodingEvalSuiteReport> {
  let fixtures = listCodingFixtures(repoRoot);
  if (options.fixtureId) fixtures = fixtures.filter((f) => f.id === options.fixtureId);
  if (options.skill) fixtures = fixtures.filter((f) => f.skill === options.skill);

  const results: CodingEvalResult[] = [];
  for (const f of fixtures) {
    let skillContent = options.skillContent;
    if (!skillContent) {
      const skillPath = join(resolve(repoRoot), "skills", f.skill, "SKILL.md");
      if (existsSync(skillPath) && statSync(skillPath).isFile()) {
        skillContent = readFileSync(skillPath, "utf8");
      }
    }
    results.push(await runCodingEvalFixture(f.fixtureDir, { ...options, skillContent }));
  }

  const passed = results.filter((r) => r.passed && !r.veto).length;
  const total = results.length;
  const meanScore = total
    ? Number((results.reduce((s, r) => s + r.score, 0) / total).toFixed(2))
    : 0;
  const meanEfficiencyScore = total
    ? Number((results.reduce((s, r) => s + r.efficiencyScore, 0) / total).toFixed(2))
    : 0;
  const passRate = total ? Number((passed / total).toFixed(4)) : 0;

  return { total, passed, passRate, meanScore, meanEfficiencyScore, results };
}
