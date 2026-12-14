import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { newId, normalizeRelPath, nowIso, sha256 } from "../core/utils.js";
import { DEVLOOP_VERSION } from "../core/types.js";
import { PromotionManager } from "../deployment/manager.js";
import { createIsolatedExperimentWorkspace } from "../experiments/engine.js";
import { PolicyEngine } from "../governance/policy-engine.js";
import { RecoveryKernel } from "../recovery/kernel.js";
import { PersistentTaskQueue } from "../runtime/queue.js";
import type { StorageHandle } from "../storage/store.js";

export interface SelfInspectionFinding {
  id: string;
  category: "error_handling" | "test_gap" | "duplicate_logic" | "runtime_fault" | "efficiency";
  file: string;
  summary: string;
  severity: "high" | "medium" | "low";
  acceptanceCriteria: string[];
}

export interface SelfInspectionReport {
  repoRoot: string;
  scannedFiles: number;
  testFiles: number;
  findings: SelfInspectionFinding[];
  requirements: Array<{
    id: string;
    title: string;
    targetFiles: string[];
    acceptance: string[];
    priority: number;
  }>;
}

export interface SelfModificationPatch {
  relativePath: string;
  newContent: string;
  testFile?: { relativePath: string; content: string };
}

export interface SelfDevelopmentResult {
  success: boolean;
  versionId: string;
  isolatedWorkspace: string;
  buildPassed: boolean;
  testsPassed: boolean;
  bootProbePassed: boolean;
  promoted: boolean;
  rolledBack: boolean;
  modifiedFiles: string[];
  reason: string;
}

function listFilesRecursive(dir: string, exts: string[]): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "dist") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesRecursive(full, exts));
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

export class SelfDevelopmentController {
  inspectSelfSource(repoRoot: string, storage?: StorageHandle): SelfInspectionReport {
    const root = resolve(repoRoot);
    const srcFiles = listFilesRecursive(join(root, "src"), [".ts"]);
    const scriptFiles = listFilesRecursive(join(root, "scripts"), [".mjs"]);
    const testFiles = listFilesRecursive(join(root, "tests"), [".test.mjs"]);
    const testNames = new Set(testFiles.map((f) => f.split(/[/\\]/).at(-1)!.replace(/\.test\.mjs$/, "")));
    const findings: SelfInspectionFinding[] = [];

    for (const full of [...srcFiles, ...scriptFiles]) {
      const rel = relative(root, full).replaceAll("\\", "/");
      const content = readFileSync(full, "utf8");
      const lines = content.split("\n");

      // 1. Detect swallowed catch blocks
      if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(content)) {
        findings.push({
          id: sha256(`empty-catch:${rel}`).slice(0, 12),
          category: "error_handling",
          file: rel,
          summary: "Contains empty catch block that may suppress failures silently",
          severity: "medium",
          acceptanceCriteria: ["Replace empty catch with explicit logging, fallback state, or error propagation"],
        });
      }

      // 2. Detect overly large single files (> 900 lines)
      if (lines.length > 900) {
        findings.push({
          id: sha256(`large-file:${rel}`).slice(0, 12),
          category: "duplicate_logic",
          file: rel,
          summary: `Module has ${lines.length} lines; consider decomposing into cohesive helpers`,
          severity: "low",
          acceptanceCriteria: ["Preserve public exports and pass full regression tests after split"],
        });
      }

      // 3. Detect test gap for src modules
      if (rel.startsWith("src/")) {
        const stem = rel.split("/").at(-1)!.replace(/\.ts$/, "");
        const dirStem = rel.split("/")[1] ?? "";
        const covered =
          testNames.has(stem) ||
          testNames.has(dirStem) ||
          testFiles.some((tf) => readFileSync(tf, "utf8").includes(stem));
        if (!covered && statSync(full).size > 1500) {
          findings.push({
            id: sha256(`test-gap:${rel}`).slice(0, 12),
            category: "test_gap",
            file: rel,
            summary: `Source module ${rel} lacks direct test coverage references`,
            severity: "medium",
            acceptanceCriteria: [`Add isolated unit/integration assertions verifying ${rel}`],
          });
        }
      }
    }

    // 4. Check runtime fault diagnoses in SQLite if provided
    if (storage) {
      const faults = storage.db
        .prepare("SELECT error_fingerprint, normalized_error FROM diagnoses WHERE project_id = ? ORDER BY created_at DESC LIMIT 10")
        .all(storage.projectId);
      for (const f of faults) {
        findings.push({
          id: String(f.error_fingerprint),
          category: "runtime_fault",
          file: "runtime",
          summary: `Observed runtime fault: ${String(f.normalized_error).slice(0, 120)}`,
          severity: "high",
          acceptanceCriteria: ["Fix underlying cause and add reproducible regression test"],
        });
      }
    }

    const requirements = findings.slice(0, 10).map((f, idx) => ({
      id: `req-${f.id}`,
      title: `Self-improve [${f.category}] in ${f.file}: ${f.summary}`,
      targetFiles: f.file === "runtime" ? ["src/"] : [f.file],
      acceptance: f.acceptanceCriteria,
      priority: f.severity === "high" ? 95 - idx : f.severity === "medium" ? 75 - idx : 50 - idx,
    }));

    return {
      repoRoot: root,
      scannedFiles: srcFiles.length + scriptFiles.length,
      testFiles: testFiles.length,
      findings,
      requirements,
    };
  }

  // Execute full self-development cycle in an isolated workspace:
  // policy check -> isolate -> patch multi-files & tests -> build -> run tests -> register & boot-probe candidate -> promote or rollback via RecoveryKernel.
  developAndVerifyImprovement(
    storage: StorageHandle,
    repoRoot: string,
    patches: SelfModificationPatch[],
    options: {
      devloopHome?: string;
      testPattern?: string;
      versionTag?: string;
      simulateBootFailure?: boolean;
      applyToRepo?: boolean;
      forceAllowPolicy?: boolean;
    } = {}
  ): SelfDevelopmentResult {
    const root = resolve(repoRoot);
    const policy = new PolicyEngine(root, undefined, options.devloopHome);
    const kernel = new RecoveryKernel(options.devloopHome);
    const versionId = newId();

    if (!options.forceAllowPolicy) {
      const pVerdict = policy.evaluate(
        {
          actor: "self-development-controller",
          origin: "system_config",
          action: "self_modify",
          projectDir: root,
          target: patches.map((p) => p.relativePath).join(","),
        },
        storage
      );
      if (!pVerdict.allowed) {
        return {
          success: false,
          versionId,
          isolatedWorkspace: "",
          buildPassed: false,
          testsPassed: false,
          bootProbePassed: false,
          promoted: false,
          rolledBack: false,
          modifiedFiles: [],
          reason: pVerdict.reason,
        };
      }
    }

    // Validate candidate patches against security invariants (cannot disable recovery, weaken gates, or widen budgets)
    const candidateFiles: Array<{ path: string; content: string; beforeContent?: string }> = [];
    for (const p of patches) {
      const rel = normalizeRelPath(p.relativePath);
      const beforePath = join(root, rel);
      const beforeContent = existsSync(beforePath) ? readFileSync(beforePath, "utf8") : undefined;
      candidateFiles.push({ path: rel, content: p.newContent, beforeContent });
      if (p.testFile) {
        const tRel = normalizeRelPath(p.testFile.relativePath);
        const tBefore = existsSync(join(root, tRel)) ? readFileSync(join(root, tRel), "utf8") : undefined;
        candidateFiles.push({ path: tRel, content: p.testFile.content, beforeContent: tBefore });
      }
    }
    const invariantVerdict = policy.validateCandidateChanges(candidateFiles);
    if (!invariantVerdict.allowed) {
      return {
        success: false,
        versionId,
        isolatedWorkspace: "",
        buildPassed: false,
        testsPassed: false,
        bootProbePassed: false,
        promoted: false,
        rolledBack: false,
        modifiedFiles: [],
        reason: invariantVerdict.reason,
      };
    }

    // Ensure stable baseline exists in RecoveryKernel before testing candidate
    const currentKernelState = kernel.readState();
    if (!currentKernelState.stableVersionId) {
      kernel.registerVersion({
        versionId: "baseline-stable",
        versionTag: `${DEVLOOP_VERSION}-stable`,
        sourceRoot: root,
        markStable: true,
        generation: 0,
      });
    }

    // Create isolated workspace
    const ws = createIsolatedExperimentWorkspace(root, true);
    let buildPassed = false;
    let testsPassed = false;
    let bootProbePassed = false;
    let promoted = false;
    let rolledBack = false;
    const modifiedFiles: string[] = [];

    try {
      // Apply candidate source + generated test patches in isolated workspace
      for (const cf of candidateFiles) {
        const dest = join(ws.workspacePath, cf.path);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, cf.content, "utf8");
        modifiedFiles.push(cf.path);
      }

      // 1. Run build in isolated workspace
      const require = createRequire(import.meta.url);
      let tscScript: string | null = null;
      try {
        tscScript = require.resolve("typescript/bin/tsc");
      } catch {
        const localScript = join(root, "node_modules", "typescript", "bin", "tsc");
        if (existsSync(localScript)) tscScript = localScript;
      }
      const buildRes = tscScript
        ? spawnSync(process.execPath, [tscScript, "--project", "tsconfig.json"], {
            cwd: ws.workspacePath,
            encoding: "utf8",
            timeout: 60_000,
            windowsHide: true,
          })
        : spawnSync("npm", ["run", "build"], {
            cwd: ws.workspacePath,
            encoding: "utf8",
            timeout: 60_000,
            windowsHide: true,
          });
      buildPassed = buildRes.status === 0;
      if (!buildPassed) {
        return {
          success: false,
          versionId,
          isolatedWorkspace: ws.workspacePath,
          buildPassed: false,
          testsPassed: false,
          bootProbePassed: false,
          promoted: false,
          rolledBack: false,
          modifiedFiles,
          reason: `Isolated build failed: ${(buildRes.stderr || buildRes.stdout).slice(0, 400)}`,
        };
      }

      // 2. Run targeted/added tests in isolated workspace
      const testFilesToRun = patches
        .map((p) => p.testFile?.relativePath)
        .filter((v): v is string => Boolean(v));
      if (options.testPattern) testFilesToRun.push(options.testPattern);

      if (testFilesToRun.length > 0) {
        const env = { ...process.env };
        delete env.NODE_TEST_CONTEXT;
        const testRes = spawnSync(process.execPath, ["--test", ...testFilesToRun], {
          cwd: ws.workspacePath,
          env,
          encoding: "utf8",
          timeout: 60_000,
          windowsHide: true,
        });
        testsPassed = testRes.status === 0;
        if (!testsPassed) {
          return {
            success: false,
            versionId,
            isolatedWorkspace: ws.workspacePath,
            buildPassed: true,
            testsPassed: false,
            bootProbePassed: false,
            promoted: false,
            rolledBack: false,
            modifiedFiles,
            reason: `Isolated verification tests failed: ${(testRes.stderr || testRes.stdout).slice(0, 400)}`,
          };
        }
      } else {
        testsPassed = true;
      }

      // 3. Register candidate build in ~/.devloop/versions and run independent boot health probe
      if (options.simulateBootFailure) {
        const brokenEntry = join(ws.workspacePath, "bin", "cli.mjs");
        writeFileSync(brokenEntry, 'throw new Error("Simulated candidate boot crash");\n', "utf8");
      }

      kernel.registerVersion({
        versionId,
        versionTag: options.versionTag ?? `${DEVLOOP_VERSION}-cand-${versionId.slice(0, 8)}`,
        sourceRoot: ws.workspacePath,
        markStable: false,
      });

      if (options.applyToRepo) {
        const bootCheck = kernel.activateCandidateWithGuard(versionId);
        bootProbePassed = bootCheck.activated;
        rolledBack = bootCheck.rolledBack;

        if (!bootProbePassed) {
          return {
            success: false,
            versionId,
            isolatedWorkspace: ws.workspacePath,
            buildPassed: true,
            testsPassed: true,
            bootProbePassed: false,
            promoted: false,
            rolledBack: true,
            modifiedFiles,
            reason: `Candidate failed independent boot health probe and RecoveryKernel rolled back: ${bootCheck.reason}`,
          };
        }
      } else {
        // Dry-run / isolated verification: probe candidate without overwriting stable/ pointer
        const probe = kernel.probeVersion(versionId, ["--version"]);
        bootProbePassed = probe.ok;
        if (!bootProbePassed) {
          const rb = kernel.rollbackToStable(`Isolated candidate ${versionId} boot probe failed: ${probe.stderr || probe.error}`);
          rolledBack = rb.ok;
          return {
            success: false,
            versionId,
            isolatedWorkspace: ws.workspacePath,
            buildPassed: true,
            testsPassed: true,
            bootProbePassed: false,
            promoted: false,
            rolledBack,
            modifiedFiles,
            reason: `Candidate failed isolated boot probe: ${probe.stderr || probe.error}`,
          };
        }
      }

      // 4. Optionally promote verified multi-file changes to target repo atomically with snapshots
      if (options.applyToRepo) {
        const promotion = new PromotionManager();
        const promoRes = promotion.promote(storage, {
          objectType: "framework_source",
          targetId: "devloop-self",
          versionTag: options.versionTag ?? `self-${versionId.slice(0, 8)}`,
          sourceKind: "self-development-controller",
          promotionReason: "Verified build, tests, and independent candidate boot probe",
          files: candidateFiles.map((cf) => ({
            relativePath: cf.path,
            content: cf.content,
            expectedBeforeDigest: cf.beforeContent !== undefined ? sha256(cf.beforeContent) : null,
          })),
          syncInstalledSkillCopies: false,
        });
        promoted = promoRes.promoted;
        if (!promoted) {
          return {
            success: false,
            versionId,
            isolatedWorkspace: ws.workspacePath,
            buildPassed,
            testsPassed,
            bootProbePassed,
            promoted: false,
            rolledBack: promoRes.rolledBackOnError,
            modifiedFiles,
            reason: promoRes.reason,
          };
        }
      }

      storage.transaction((db) => {
        db.prepare(
          "INSERT INTO audit_records(id, project_id, actor, action, target, allowed, reason, details_json, created_at) VALUES(?,?,?,?,?,?,?,?,?)"
        ).run(
          newId(),
          storage.projectId,
          "self-development-controller",
          "self_improvement_verified",
          versionId,
          1,
          "Verified isolated build, tests, and independent boot probe",
          JSON.stringify({ modifiedFiles, promoted }),
          nowIso()
        );
      });

      return {
        success: true,
        versionId,
        isolatedWorkspace: ws.workspacePath,
        buildPassed,
        testsPassed,
        bootProbePassed,
        promoted,
        rolledBack,
        modifiedFiles,
        reason: "Self-development cycle completed and verified",
      };
    } finally {
      ws.cleanup();
    }
  }

  planAndExecuteSelfImprovement(
    storage: StorageHandle,
    repoRoot: string,
    options: {
      maxFindings?: number;
      enqueue?: boolean;
      apply?: boolean;
      dryRun?: boolean;
      patchGenerator?: (finding: SelfInspectionFinding, repoRoot: string) => SelfModificationPatch[] | null;
      testPattern?: string;
      devloopHome?: string;
      forceAllowPolicy?: boolean;
    } = {}
  ): {
    inspection: SelfInspectionReport;
    selectedFindings: SelfInspectionFinding[];
    enqueuedTaskIds: string[];
    results: SelfDevelopmentResult[];
  } {
    const inspection = this.inspectSelfSource(repoRoot, storage);
    const rankWeight: Record<SelfInspectionFinding["severity"], number> = {
      high: 3,
      medium: 2,
      low: 1,
    };
    const selectedFindings = [...inspection.findings]
      .sort((a, b) => rankWeight[b.severity] - rankWeight[a.severity])
      .slice(0, Math.max(1, options.maxFindings ?? 3));

    const enqueuedTaskIds: string[] = [];
    if (options.enqueue) {
      const queue = new PersistentTaskQueue();
      for (const f of selectedFindings) {
        const res = queue.enqueue(storage, {
          goal: `Self-improve [${f.category}] in ${f.file}: ${f.summary}`,
          mode: "autonomous",
          priority: f.severity === "high" ? 200 : f.severity === "medium" ? 150 : 100,
          scope: f.file === "runtime" ? ["src"] : [f.file],
          criteria: f.acceptanceCriteria,
          idempotencyKey: `self-improve:${f.id}`,
          trigger: "self-development-controller",
        });
        enqueuedTaskIds.push(res.taskId);
      }
    }

    const results: SelfDevelopmentResult[] = [];
    if (options.apply && options.patchGenerator) {
      for (const f of selectedFindings) {
        const patches = options.patchGenerator(f, repoRoot);
        if (!patches || !patches.length) continue;
        results.push(
          this.developAndVerifyImprovement(storage, repoRoot, patches, {
            applyToRepo: !options.dryRun,
            testPattern: options.testPattern,
            devloopHome: options.devloopHome,
            forceAllowPolicy: options.forceAllowPolicy,
            versionTag: `self-${f.id}`,
          })
        );
      }
    }

    return {
      inspection,
      selectedFindings,
      enqueuedTaskIds,
      results,
    };
  }
}
