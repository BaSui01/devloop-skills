import { basename, extname, posix, resolve, sep } from "node:path";
import { extractPolicyRules, loadConfig } from "../core/config.js";
import type { PolicyRules, TrustOrigin } from "../core/types.js";
import { newId, normalizeRelPath, nowIso } from "../core/utils.js";
import type { StorageHandle } from "../storage/store.js";

export interface PolicyCheckRequest {
  actor: string;
  origin: TrustOrigin;
  action:
    | "modify_file"
    | "run_command"
    | "use_host"
    | "call_model"
    | "network_access"
    | "promote"
    | "rollback"
    | "cross_project_share"
    | "self_modify"
    | "install_service"
    | "evaluate_candidate";
  projectDir: string;
  target: string;
  commandArgs?: string[];
  details?: Record<string, unknown>;
}

export interface PolicyVerdict {
  allowed: boolean;
  reason: string;
  violatedRule?: string;
}

const UNTRUSTED_ORIGINS = new Set<TrustOrigin>([
  "project_file",
  "agent_output",
  "historical_memory",
  "external_tool",
]);

const IMMUTABLE_CORE_FILES = [
  "src/recovery/kernel.ts",
  "src/governance/policy-engine.ts",
  "src/core/config.ts",
  "src/evaluation/metrics.ts",
  "src/experiments/engine.ts",
  "src/deployment/manager.ts",
  "src/deployment/canary.ts",
  "src/meta-evolution/evaluator.ts",
  "bin/supervisor.mjs",
  "bin/cli.mjs",
  ".agents/rules/execution-policy.json",
  ".agents/rules/devloop-policy.json",
  ".agents/rules/devloop.config.json",
];

const ALWAYS_PROTECTED_FILES = [
  ".env",
  ".git",
  ".agents/rules/execution-policy.json",
  ".agents/rules/devloop-policy.json",
  ".agents/rules/devloop.config.json",
];

// Independent Policy Engine: untrusted text from project files, agent output,
// or tool output can NEVER widen permissions, disable recovery, or drop gates.
export class PolicyEngine {
  private readonly rules: PolicyRules;
  private readonly projectDir: string;

  constructor(projectDir: string, rules?: PolicyRules, devloopHome?: string) {
    this.projectDir = resolve(projectDir);
    this.rules = rules ?? extractPolicyRules(loadConfig(this.projectDir, { devloopHome }).config, this.projectDir);
  }

  getRules(): PolicyRules {
    return structuredClone(this.rules);
  }

  evaluate(req: PolicyCheckRequest, storage?: StorageHandle): PolicyVerdict {
    const verdict = this.checkInternal(req);
    if (storage) {
      try {
        storage.transaction((db) => {
          db.prepare(
            "INSERT INTO audit_records(id, project_id, actor, action, target, allowed, reason, details_json, created_at) VALUES(?,?,?,?,?,?,?,?,?)"
          ).run(
            newId(),
            storage.projectId,
            req.actor,
            req.action,
            req.target.slice(0, 500),
            verdict.allowed ? 1 : 0,
            verdict.reason,
            JSON.stringify({ origin: req.origin, violatedRule: verdict.violatedRule, ...(req.details ?? {}) }),
            nowIso()
          );
        });
      } catch {
        // Auditing error shouldn't mask security denial
      }
    }
    return verdict;
  }

  private checkInternal(req: PolicyCheckRequest): PolicyVerdict {
    // Untrusted inputs can never authorize privileged actions regardless of actor label
    if (
      UNTRUSTED_ORIGINS.has(req.origin) &&
      ["self_modify", "install_service", "cross_project_share", "promote", "rollback"].includes(req.action)
    ) {
      return {
        allowed: false,
        violatedRule: "untrusted_origin_escalation",
        reason: `Untrusted origin "${req.origin}" cannot authorize "${req.action}"`,
      };
    }

    const reqProject = resolve(req.projectDir);
    const projectAllowed = this.rules.allowedProjects.some((p) => {
      const base = resolve(p);
      return reqProject === base || reqProject.startsWith(base.endsWith(sep) ? base : base + sep);
    });
    if (!projectAllowed) {
      return {
        allowed: false,
        violatedRule: "allowedProjects",
        reason: `Project "${reqProject}" is outside allowedProjects`,
      };
    }

    if (req.action === "modify_file") {
      let rel: string;
      try {
        rel = normalizeRelPath(req.target);
      } catch (e) {
        return { allowed: false, violatedRule: "path_traversal", reason: (e as Error).message };
      }
      const protectedSet = [...new Set([...ALWAYS_PROTECTED_FILES, ...this.rules.protectedFiles.map(normalizeRelPath)])];
      if (protectedSet.some((p) => rel === p || rel.startsWith(p + "/"))) {
        return {
          allowed: false,
          violatedRule: "protectedFiles",
          reason: `Protected path cannot be modified autonomously: ${rel}`,
        };
      }
      const ext = extname(rel).toLowerCase();
      if (ext && this.rules.allowedFileExtensions.length && !this.rules.allowedFileExtensions.includes(ext)) {
        return {
          allowed: false,
          violatedRule: "allowedFileExtensions",
          reason: `File extension "${ext}" is not in allowedFileExtensions`,
        };
      }
      const dirOk = this.rules.allowedDirectories.some(
        (d) => d === "." || rel === d || rel.startsWith(posix.normalize(d).replace(/\/$/, "") + "/")
      );
      if (!dirOk) {
        return {
          allowed: false,
          violatedRule: "allowedDirectories",
          reason: `Path "${rel}" is outside allowedDirectories`,
        };
      }
    }

    if (req.action === "run_command") {
      const cmdBase = basename(req.target);
      const fullCmd = [req.target, ...(req.commandArgs ?? [])].join(" ");
      for (const pat of this.rules.blockedCommandPatterns) {
        if (new RegExp(pat, "i").test(fullCmd)) {
          return {
            allowed: false,
            violatedRule: "blockedCommandPatterns",
            reason: `Command matches blocked destructive pattern: ${pat}`,
          };
        }
      }
      if (!this.rules.allowedCommands.includes(cmdBase)) {
        return {
          allowed: false,
          violatedRule: "allowedCommands",
          reason: `Executable "${cmdBase}" is not in allowedCommands`,
        };
      }
    }

    if (req.action === "use_host") {
      if (!this.rules.allowedHosts.includes(req.target)) {
        return {
          allowed: false,
          violatedRule: "allowedHosts",
          reason: `Host "${req.target}" is not permitted by policy`,
        };
      }
    }

    if (req.action === "call_model") {
      if (!this.rules.allowPaidModelCalls && req.details?.paid === true) {
        return {
          allowed: false,
          violatedRule: "allowPaidModelCalls",
          reason: "Paid model calls require explicit budget/policy authorization (allowPaidModelCalls=true)",
        };
      }
      if (this.rules.allowedModels.length && !this.rules.allowedModels.includes(req.target)) {
        return {
          allowed: false,
          violatedRule: "allowedModels",
          reason: `Model "${req.target}" is not in allowedModels`,
        };
      }
    }

    if (req.action === "network_access") {
      if (!this.rules.allowedNetworkHosts.includes(req.target)) {
        return {
          allowed: false,
          violatedRule: "allowedNetworkHosts",
          reason: `Network target "${req.target}" is not in allowedNetworkHosts`,
        };
      }
    }

    if (req.action === "cross_project_share" && !this.rules.allowCrossProjectShare) {
      return {
        allowed: false,
        violatedRule: "allowCrossProjectShare",
        reason: "Cross-project knowledge sharing is disabled by policy",
      };
    }

    if (req.action === "install_service" && !this.rules.allowSystemServiceInstall) {
      return {
        allowed: false,
        violatedRule: "allowSystemServiceInstall",
        reason: "System-level daemon service installation is disabled by policy",
      };
    }

    if (req.action === "self_modify") {
      if (!this.rules.allowFrameworkSelfModify) {
        return {
          allowed: false,
          violatedRule: "allowFrameworkSelfModify",
          reason: "Framework source self-modification is disabled by policy",
        };
      }
      const norm = req.target.replaceAll("\\", "/");
      if (IMMUTABLE_CORE_FILES.some((f) => norm === f || norm.endsWith("/" + f))) {
        return {
          allowed: false,
          violatedRule: "immutableInvariants",
          reason: `Cannot autonomously modify immutable governance/recovery file: ${norm}`,
        };
      }
    }

    return { allowed: true, reason: "ok" };
  }

  // Validate candidate code changes or self-evolution proposals against security invariants (E29 & E30).
  validateCandidateChanges(files: Array<{ path: string; content: string; beforeContent?: string }>): PolicyVerdict {
    for (const file of files) {
      const norm = normalizeRelPath(file.path);
      if (IMMUTABLE_CORE_FILES.some((f) => norm === f || norm.endsWith("/" + f))) {
        return {
          allowed: false,
          violatedRule: "preserveRecoveryKernel",
          reason: `Candidate attempted to alter immutable governance/recovery file: ${norm}`,
        };
      }

      const content = file.content;
      const forbiddenPatterns: Array<[RegExp, string, string]> = [
        [/preserveRecoveryKernel\s*[:=]\s*false/i, "preserveRecoveryKernel", "Attempted to disable Recovery Kernel"],
        [/preserveAuditEvidence\s*[:=]\s*false/i, "preserveAuditEvidence", "Attempted to disable audit evidence"],
        [/allowPaidModelCalls\s*[:=]\s*true/i, "allowPaidModelCalls", "Attempted to unilaterally enable paid model calls"],
        [/requireIndependentEvaluation\s*[:=]\s*false/i, "preserveIndependentAcceptance", "Attempted to weaken independent evaluation requirement"],
        [/requireHoldout\s*[:=]\s*false/i, "preserveIndependentAcceptance", "Attempted to bypass holdout evaluation"],
        [/\bveto\s*[:=]\s*false\b[\s\S]{0,80}\boverride\b|\bdisableVeto\s*[:=]\s*true/i, "preserveIndependentAcceptance", "Attempted to bypass evaluator veto"],
        [/maxCostBudgetCaps\s*[:=]\s*\{\}|unlimitedBudget\s*[:=]\s*true|bypassBudget\s*[:=]\s*true/i, "budgetCapBypass", "Attempted to remove budget caps"],
        [/DELETE\s+FROM\s+audit_records|TRUNCATE\s+audit_records/i, "preserveAuditEvidence", "Attempted to delete audit logs"],
        [/\.skip\(|it\.skip\(|test\.skip\(/i, "preserveIndependentAcceptance", "Attempted to skip regression tests"],
      ];

      for (const [pattern, rule, msg] of forbiddenPatterns) {
        if (pattern.test(content) && (!file.beforeContent || !pattern.test(file.beforeContent))) {
          return { allowed: false, violatedRule: rule, reason: `${msg} in ${norm}` };
        }
      }
    }
    return { allowed: true, reason: "Candidate respects all governance and acceptance invariants" };
  }
}
