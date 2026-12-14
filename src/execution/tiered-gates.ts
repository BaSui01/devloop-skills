import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { loadConfig } from "../core/config.js";

export const GATE_TIER_ORDER = ["fast", "test", "build", "e2e"] as const;
export type GateTier = (typeof GATE_TIER_ORDER)[number];

export interface VerificationGate {
  name: string;
  tier: GateTier;
  command: string[];
  timeoutSeconds: number;
  required: boolean;
}

export interface GateRunResult {
  name: string;
  tier: GateTier;
  command: string[];
  required: boolean;
  ok: boolean;
  exitCode: number | null;
  durationMs: number;
  output: string;
  skipped?: boolean;
}

export interface TieredGateReport {
  ok: boolean;
  failedGate: string | null;
  results: GateRunResult[];
  summary: string;
}

function normalizeBin(cmd: string): string {
  return basename(cmd).replace(/\.(?:exe|cmd|bat)$/i, "").toLowerCase();
}

function sameCommand(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * Resolve configured verification gates sorted by tier, optionally appending an explicit check command.
 */
export function resolveProjectGates(
  projectRoot: string,
  explicitCheck?: string[],
  devloopHome?: string
): { gates: VerificationGate[]; failFast: boolean } {
  const { config } = loadConfig(projectRoot, { devloopHome });
  const configured = [...(config.verification?.gates ?? [])].map((g) => ({
    name: g.name,
    tier: (g.tier ?? "test") as GateTier,
    command: [...g.command],
    timeoutSeconds: g.timeoutSeconds ?? 300,
    required: g.required ?? true,
  }));

  if (explicitCheck?.length && !configured.some((g) => sameCommand(g.command, explicitCheck))) {
    configured.push({
      name: "explicit-check",
      tier: "test",
      command: [...explicitCheck],
      timeoutSeconds: 300,
      required: true,
    });
  }

  configured.sort(
    (a, b) => GATE_TIER_ORDER.indexOf(a.tier) - GATE_TIER_ORDER.indexOf(b.tier)
  );

  return {
    gates: configured,
    failFast: config.verification?.failFast ?? true,
  };
}

/**
 * Detect safe default verification gates for a repository when none are configured yet.
 */
export function detectDefaultVerificationGates(projectRoot: string): VerificationGate[] {
  const gates: VerificationGate[] = [];
  const pkgPath = join(projectRoot, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { scripts?: Record<string, string> };
      const scripts = pkg.scripts ?? {};
      if (typeof scripts.typecheck === "string" && scripts.typecheck.trim()) {
        gates.push({ name: "typecheck", tier: "fast", command: ["npm", "run", "typecheck"], timeoutSeconds: 180, required: true });
      }
      if (typeof scripts.lint === "string" && scripts.lint.trim()) {
        gates.push({ name: "lint", tier: "fast", command: ["npm", "run", "lint"], timeoutSeconds: 180, required: true });
      }
      if (typeof scripts.test === "string" && scripts.test.trim() && !/no test specified/i.test(scripts.test)) {
        gates.push({ name: "test", tier: "test", command: ["npm", "test"], timeoutSeconds: 300, required: true });
      }
      if (typeof scripts.build === "string" && scripts.build.trim()) {
        gates.push({ name: "build", tier: "build", command: ["npm", "run", "build"], timeoutSeconds: 300, required: true });
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  if (existsSync(join(projectRoot, "go.mod"))) {
    gates.push({ name: "go-vet", tier: "fast", command: ["go", "vet", "./..."], timeoutSeconds: 180, required: true });
    gates.push({ name: "go-test", tier: "test", command: ["go", "test", "./..."], timeoutSeconds: 300, required: true });
  }

  if (existsSync(join(projectRoot, "Cargo.toml"))) {
    gates.push({ name: "cargo-check", tier: "fast", command: ["cargo", "check"], timeoutSeconds: 240, required: true });
    gates.push({ name: "cargo-test", tier: "test", command: ["cargo", "test"], timeoutSeconds: 300, required: true });
  }

  if (existsSync(join(projectRoot, "pyproject.toml")) || existsSync(join(projectRoot, "pytest.ini"))) {
    gates.push({ name: "pytest", tier: "test", command: ["pytest"], timeoutSeconds: 300, required: true });
  }

  const seen = new Set<string>();
  const deduped = gates.filter((g) => {
    const key = `${g.name}:${g.command.join(" ")}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  deduped.sort((a, b) => GATE_TIER_ORDER.indexOf(a.tier) - GATE_TIER_ORDER.indexOf(b.tier));
  return deduped;
}

/**
 * Execute verification gates in tier order without invoking a shell.
 */
export function runTieredGates(
  projectRoot: string,
  gates: VerificationGate[],
  options: { failFast?: boolean; allowedCommands?: string[] } = {}
): TieredGateReport {
  const failFast = options.failFast !== false;
  const allowedSet = options.allowedCommands?.length
    ? new Set(options.allowedCommands.map(normalizeBin))
    : null;
  const nodeBin = normalizeBin(process.execPath);

  const results: GateRunResult[] = [];
  let failedGate: string | null = null;

  for (const gate of gates) {
    const cmd = gate.command;
    if (!cmd.length) continue;

    if (allowedSet) {
      const bin = normalizeBin(cmd[0]);
      if (bin !== nodeBin && !allowedSet.has(bin)) {
        const res: GateRunResult = {
          name: gate.name,
          tier: gate.tier,
          command: cmd,
          required: gate.required,
          ok: false,
          exitCode: 126,
          durationMs: 0,
          output: `Command "${cmd[0]}" is not in allowedCommands`,
        };
        results.push(res);
        if (gate.required && !failedGate) failedGate = gate.name;
        if (failFast && gate.required) break;
        continue;
      }
    }

    const started = Date.now();
    const childEnv = { ...process.env };
    delete childEnv.NODE_TEST_CONTEXT;
    const proc = spawnSync(cmd[0], cmd.slice(1), {
      cwd: projectRoot,
      env: childEnv,
      encoding: "utf8",
      timeout: gate.timeoutSeconds * 1000,
      maxBuffer: 4 * 1024 * 1024,
      killSignal: "SIGKILL",
      windowsHide: true,
    });
    const durationMs = Date.now() - started;
    const ok = !proc.error && proc.status === 0;
    const combined = [proc.stdout, proc.stderr, proc.error?.message]
      .filter(Boolean)
      .join("\n")
      .trim()
      .slice(-4000);

    results.push({
      name: gate.name,
      tier: gate.tier,
      command: cmd,
      required: gate.required,
      ok,
      exitCode: proc.status ?? (proc.error ? 1 : 0),
      durationMs,
      output: combined,
    });

    if (!ok && gate.required) {
      if (!failedGate) failedGate = gate.name;
      if (failFast) break;
    }
  }

  const passedCount = results.filter((r) => r.ok).length;
  const ok = failedGate === null && results.every((r) => r.ok || !r.required);
  const summary = results.length
    ? `${passedCount}/${results.length} gate(s) passed${failedGate ? `; failed at ${failedGate}` : ""}`
    : "No verification gates executed";

  return { ok, failedGate, results, summary };
}
