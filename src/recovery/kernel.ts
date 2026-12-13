import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  atomicWriteJson,
  ensureDir,
  nowIso,
  readJsonSafe,
  resolveDevloopHome,
} from "../core/utils.js";

export interface RuntimeVersionManifest {
  versionId: string;
  versionTag: string;
  entryPath: string;
  sourceDir: string;
  installedAt: string;
  healthy: boolean;
  generation?: number;
  parentVersionId?: string | null;
}

export interface SupervisorState {
  schemaVersion: number;
  stableVersionId: string | null;
  activeVersionId: string | null;
  candidateVersionId: string | null;
  lastKnownGoodPath: string | null;
  consecutiveBootFailures: number;
  maxBootFailuresBeforeRollback: number;
  versions: Record<string, RuntimeVersionManifest>;
  recoveryHistory: Array<{
    at: string;
    failedVersionId: string | null;
    restoredVersionId: string | null;
    reason: string;
    verified: boolean;
  }>;
  updatedAt: string;
}

// Independent Recovery Kernel: zero dependence on complex runtime/evolution modules
// so it keeps working even if a candidate DevLoop release fails to compile or start.
export class RecoveryKernel {
  readonly homeDir: string;
  readonly supervisorDir: string;
  readonly versionsDir: string;
  readonly backupsDir: string;
  readonly statePath: string;

  constructor(devloopHome?: string) {
    this.homeDir = resolveDevloopHome(devloopHome);
    this.supervisorDir = ensureDir(join(this.homeDir, "supervisor"), 0o700);
    this.versionsDir = ensureDir(join(this.homeDir, "versions"), 0o700);
    this.backupsDir = ensureDir(join(this.homeDir, "backups"), 0o700);
    ensureDir(join(this.homeDir, "stable"), 0o700);
    ensureDir(join(this.homeDir, "candidate"), 0o700);
    ensureDir(join(this.homeDir, "logs"), 0o700);
    ensureDir(join(this.homeDir, "checkpoints"), 0o700);
    this.statePath = join(this.supervisorDir, "state.json");
  }

  readState(): SupervisorState {
    const fallback: SupervisorState = {
      schemaVersion: 1,
      stableVersionId: null,
      activeVersionId: null,
      candidateVersionId: null,
      lastKnownGoodPath: null,
      consecutiveBootFailures: 0,
      maxBootFailuresBeforeRollback: 2,
      versions: {},
      recoveryHistory: [],
      updatedAt: nowIso(),
    };
    const state = readJsonSafe<SupervisorState>(this.statePath, fallback);
    if (!state || typeof state !== "object" || !state.versions) return fallback;
    return state;
  }

  writeState(state: SupervisorState): void {
    state.updatedAt = nowIso();
    atomicWriteJson(this.statePath, state, 0o600);
  }

  registerVersion(manifest: {
    versionId: string;
    versionTag: string;
    sourceRoot: string;
    entryRelativePath?: string;
    markStable?: boolean;
    generation?: number;
    parentVersionId?: string | null;
  }): RuntimeVersionManifest {
    const state = this.readState();
    const destRoot = join(this.versionsDir, manifest.versionId);
    ensureDir(destRoot, 0o700);

    // Copy build/runtime artifacts into isolated version directory
    for (const sub of ["bin", "dist", "scripts", "skills", "templates", "package.json", "plugin.json"]) {
      const src = join(manifest.sourceRoot, sub);
      if (existsSync(src)) {
        cpSync(src, join(destRoot, sub), { recursive: true, force: true });
      }
    }

    // Link node_modules cleanly (supporting both direct and hoisted ancestor node_modules)
    const destNm = join(destRoot, "node_modules");
    if (!existsSync(destNm)) {
      const candidates = [join(manifest.sourceRoot, "node_modules"), join(manifest.sourceRoot, "..")];
      const srcNm = candidates.find((p) => existsSync(join(p, "zod")) || existsSync(join(p, "typescript")));
      if (srcNm) {
        const realNm = realpathSync(srcNm);
        try {
          symlinkSync(realNm, destNm, process.platform === "win32" ? "junction" : "dir");
        } catch {
          cpSync(realNm, destNm, { recursive: true, dereference: true });
        }
      }
    }

    const entryPath = join(destRoot, manifest.entryRelativePath ?? join("bin", "cli.mjs"));
    const record: RuntimeVersionManifest = {
      versionId: manifest.versionId,
      versionTag: manifest.versionTag,
      entryPath,
      sourceDir: destRoot,
      installedAt: nowIso(),
      healthy: false,
      generation: manifest.generation,
      parentVersionId: manifest.parentVersionId ?? null,
    };

    state.versions[manifest.versionId] = record;
    if (manifest.markStable) {
      record.healthy = true;
      state.stableVersionId = manifest.versionId;
      state.activeVersionId = manifest.versionId;
      state.lastKnownGoodPath = destRoot;
      this.syncRoleDirectory(destRoot, join(this.homeDir, "stable"));
    } else {
      state.candidateVersionId = manifest.versionId;
      this.syncRoleDirectory(destRoot, join(this.homeDir, "candidate"));
    }

    this.writeState(state);
    return record;
  }

  private syncRoleDirectory(srcDir: string, roleDir: string): void {
    rmSync(roleDir, { recursive: true, force: true });
    mkdirSync(roleDir, { recursive: true, mode: 0o700 });
    for (const entry of readdirSync(srcDir)) {
      cpSync(join(srcDir, entry), join(roleDir, entry), { recursive: true, force: true });
    }
  }

  probeVersion(versionId: string, args: string[] = ["--version"], timeoutMs = 10000): {
    ok: boolean;
    exitCode: number | null;
    stdout: string;
    stderr: string;
    error?: string;
  } {
    const state = this.readState();
    const manifest = state.versions[versionId];
    if (!manifest || !existsSync(manifest.entryPath)) {
      return { ok: false, exitCode: null, stdout: "", stderr: "", error: `Missing entry for version ${versionId}` };
    }
    // Isolate probe's DEVLOOP_HOME so an untrusted candidate cannot mutate supervisor/state.json or stable/
    const probeHome = mkdtempSync(join(tmpdir(), "devloop-probe-home-"));
    try {
      const res = spawnSync(process.execPath, [manifest.entryPath, ...args], {
        cwd: manifest.sourceDir,
        encoding: "utf8",
        timeout: timeoutMs,
        killSignal: "SIGKILL",
        env: { ...process.env, DEVLOOP_HOME: probeHome },
      });
      const ok = res.status === 0 && !res.error;
      return {
        ok,
        exitCode: res.status,
        stdout: (res.stdout ?? "").trim(),
        stderr: (res.stderr ?? "").trim(),
        error: res.error?.message,
      };
    } finally {
      rmSync(probeHome, { recursive: true, force: true });
    }
  }

  activateCandidateWithGuard(candidateVersionId: string): {
    activated: boolean;
    rolledBack: boolean;
    activeVersionId: string | null;
    probeOutput: string;
    reason: string;
  } {
    const state = this.readState();
    const candidate = state.versions[candidateVersionId];
    if (!candidate) {
      throw new Error(`Unknown candidate version: ${candidateVersionId}`);
    }

    const probe = this.probeVersion(candidateVersionId, ["--version"]);
    if (probe.ok) {
      candidate.healthy = true;
      state.activeVersionId = candidateVersionId;
      state.candidateVersionId = null;
      state.consecutiveBootFailures = 0;
      this.syncRoleDirectory(candidate.sourceDir, join(this.homeDir, "stable"));
      state.stableVersionId = candidateVersionId;
      state.lastKnownGoodPath = candidate.sourceDir;
      this.writeState(state);
      return {
        activated: true,
        rolledBack: false,
        activeVersionId: candidateVersionId,
        probeOutput: probe.stdout,
        reason: "Candidate passed independent boot health check and became active",
      };
    }

    // Boot failed! Automatically recover to Last Known Good stable version.
    state.consecutiveBootFailures += 1;
    const reason = probe.error || probe.stderr || `Exit code ${probe.exitCode}`;
    const recovery = this.rollbackToStable(`Candidate ${candidateVersionId} failed health probe: ${reason}`);
    return {
      activated: false,
      rolledBack: true,
      activeVersionId: recovery.restoredVersionId,
      probeOutput: probe.stderr || probe.stdout,
      reason: recovery.reason,
    };
  }

  rollbackToStable(reason: string): {
    ok: boolean;
    failedVersionId: string | null;
    restoredVersionId: string | null;
    verified: boolean;
    reason: string;
  } {
    const state = this.readState();
    const failedId = state.candidateVersionId ?? state.activeVersionId;
    const stableId = state.stableVersionId;

    if (!stableId || !state.versions[stableId]) {
      return {
        ok: false,
        failedVersionId: failedId,
        restoredVersionId: null,
        verified: false,
        reason: `No stable version registered to restore (failure: ${reason})`,
      };
    }

    const stableManifest = state.versions[stableId];
    const probe = this.probeVersion(stableId, ["--version"]);
    if (existsSync(stableManifest.sourceDir)) {
      this.syncRoleDirectory(stableManifest.sourceDir, join(this.homeDir, "stable"));
    }
    state.activeVersionId = stableId;
    state.candidateVersionId = null;
    state.consecutiveBootFailures = 0;
    state.recoveryHistory.push({
      at: nowIso(),
      failedVersionId: failedId,
      restoredVersionId: stableId,
      reason,
      verified: probe.ok,
    });
    this.writeState(state);

    return {
      ok: probe.ok,
      failedVersionId: failedId,
      restoredVersionId: stableId,
      verified: probe.ok,
      reason,
    };
  }

  verifyIntegrity(): {
    healthy: boolean;
    stableVersionId: string | null;
    activeVersionId: string | null;
    issues: string[];
  } {
    const state = this.readState();
    const issues: string[] = [];
    if (!state.activeVersionId) issues.push("No active version configured");
    if (state.activeVersionId && !state.versions[state.activeVersionId]) {
      issues.push(`Active version ${state.activeVersionId} missing manifest`);
    }
    if (state.stableVersionId) {
      const m = state.versions[state.stableVersionId];
      if (!m || !existsSync(m.entryPath) || !statSync(m.entryPath).isFile()) {
        issues.push(`Stable version ${state.stableVersionId} entry missing`);
      } else {
        const probe = this.probeVersion(state.stableVersionId, ["--version"]);
        if (!probe.ok) issues.push(`Stable version probe failed: ${probe.stderr || probe.error}`);
      }
    }
    return {
      healthy: issues.length === 0,
      stableVersionId: state.stableVersionId,
      activeVersionId: state.activeVersionId,
      issues,
    };
  }
}

export function runRecoveryCli(argv: string[]): number {
  const kernel = new RecoveryKernel();
  const cmd = argv[0] ?? "status";
  if (cmd === "status" || cmd === "verify") {
    const info = kernel.verifyIntegrity();
    console.log(JSON.stringify({ ...info, state: kernel.readState() }, null, 2));
    return info.healthy ? 0 : 1;
  }
  if (cmd === "rollback") {
    const reason = argv.slice(1).join(" ") || "Manual recovery kernel rollback";
    const res = kernel.rollbackToStable(reason);
    console.log(JSON.stringify(res, null, 2));
    return res.ok ? 0 : 1;
  }
  if (cmd === "boot") {
    const state = kernel.readState();
    const targetId = state.candidateVersionId ?? state.activeVersionId ?? state.stableVersionId;
    if (!targetId) {
      console.error("RecoveryKernel: no registered version to boot");
      return 1;
    }
    const check = kernel.probeVersion(targetId, argv.slice(1).length ? argv.slice(1) : ["--version"]);
    if (check.ok) {
      if (check.stdout) console.log(check.stdout);
      return 0;
    }
    const rolled = kernel.rollbackToStable(`Boot failure on ${targetId}: ${check.stderr || check.error}`);
    console.error(`RecoveryKernel restored stable version ${rolled.restoredVersionId}: ${rolled.reason}`);
    return rolled.ok ? 0 : 1;
  }
  console.error(`Unknown supervisor action: ${cmd}`);
  return 1;
}

export function readPackageVersionSafe(dir: string): string | null {
  try {
    return JSON.parse(readFileSync(join(resolve(dir), "package.json"), "utf8")).version ?? null;
  } catch {
    return null;
  }
}
