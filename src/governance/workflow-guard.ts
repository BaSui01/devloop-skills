import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const DESTRUCTIVE_GIT: RegExp[] = [
  /\bgit\s+reset\s+--hard\b/i,
  /\bgit\s+checkout\s+--\b/i,
  /\bgit\s+clean\s+-[a-z]*f/i,
  /\bgit\s+push\b[^\n]*--force/i,
  /\bgit\s+restore\b[^\n]*(\s\.|\s--staged|\s--worktree)/i,
];

const SYMPTOM_PATTERN =
  /报错|异常|崩溃|闪退|白屏|黑屏|卡死|卡顿|很慢|变慢|失效|不生效|回归|堆栈|失败|打不开|没反应|卡住|转圈|超时|\b(?:[45]\d\d|errors?|exceptions?|crash(?:ed|es)?|blank|white\s*screen|hang(?:s|ing)?|slow|regression|flaky|stack\s*trace|timeouts?)\b/i;

const CHANGE_PATTERN =
  /加一个|新增|做(?:一)?个|做一下|实现|开发|改造|重构|设计一下|项目风格|搭建|\b(?:implement|create|build|changes?|add|refactor|redesign)\b/i;

const SYMPTOM_CONTEXT =
  "[Workflow] Failure-shaped request. Load diagnosing-bugs and follow it: reproduce first, confirm the root cause with evidence, then fix. Never edit source to see whether it helps.";

const CHANGE_CONTEXT =
  "[Workflow] Load autonomous-development. Read .agents/rules/project-guide.md, locate the current implementation and design references, resolve facts from source, and execute with verified gates. Ask only about unresolved decisions.";

export function checkDestructiveGit(text: string): { allowed: boolean; reason?: string } {
  if (DESTRUCTIVE_GIT.some((pattern) => pattern.test(text))) {
    return {
      allowed: false,
      reason:
        "Workflow guard: destructive git command blocked. Discard a failed batch through the session checkpoint or by fixing the failure; never reset, force-push or clean the worktree.",
    };
  }
  return { allowed: true };
}

export function checkDebugDiagnosisGate(
  projectDir: string,
  targetPath: string
): { allowed: boolean; reason?: string } {
  const rel = relative(resolve(projectDir), resolve(projectDir, targetPath)).replace(/\\/g, "/");
  if (/^\.(?:snow\/(?:bugs\/|workflow-state\.json$)|agents\/notes\/)/.test(rel) && !rel.split("/").includes("..")) {
    return { allowed: true };
  }

  const snowStatePath = join(projectDir, ".snow", "workflow-state.json");
  if (existsSync(snowStatePath)) {
    try {
      const state = JSON.parse(readFileSync(snowStatePath, "utf8")) as Record<string, unknown>;
      if (state.recipe === "debug" && state.phase === "diagnose" && state.rootCause === "unconfirmed") {
        return {
          allowed: false,
          reason: `Workflow guard: source edits are blocked while debug root cause is unconfirmed. Record evidence in ${String(state.bugNote ?? ".snow/bugs/")} and confirm root cause before editing.`,
        };
      }
    } catch (err) {
      return {
        allowed: false,
        reason: `Workflow guard: cannot read ${snowStatePath}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  const taskPath = join(projectDir, ".agents", "state", "current-task.json");
  if (existsSync(taskPath)) {
    try {
      const state = JSON.parse(readFileSync(taskPath, "utf8")) as { current?: Record<string, unknown> } & Record<string, unknown>;
      const task = state.current && typeof state.current === "object" ? state.current : state;
      const phase = String(task?.phase ?? "").toLowerCase();
      if (phase === "diagnose") {
        const diagnoses = Array.isArray(task?.diagnoses) ? task.diagnoses : [];
        const attempts = Number(task?.attempts ?? 0);
        if (diagnoses.length < attempts) {
          return {
            allowed: false,
            reason:
              "Workflow guard: task is in diagnose phase without a confirmed root cause for the latest failure. Run `devloop-skills task retry --reason \"confirmed cause\"` or MCP `task_diagnose` before editing source.",
          };
        }
      }
    } catch {
      // Ignore malformed task state read during guard check
    }
  }

  return { allowed: true };
}

export function validateSubagentReceipt(
  summary: unknown,
  requiredAcceptance: unknown[] = []
): { ok: boolean; reason?: string } {
  const text =
    typeof summary === "object" && summary !== null
      ? JSON.stringify(summary)
      : String(summary ?? "").trim();

  if (text.startsWith("{")) {
    let receipt: Record<string, unknown>;
    try {
      receipt = JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { ok: false, reason: "Workflow acceptance: malformed receipt." };
    }
    const filled = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
    const all = <T>(values: unknown, predicate: (v: T) => boolean): values is T[] =>
      Array.isArray(values) && values.length > 0 && values.every(predicate);

    const files = receipt.files;
    const gates = receipt.gates;
    const acceptance = receipt.acceptance;
    const status = receipt.status;
    if (
      status !== "passed" ||
      !all<string>(files, (file) => filled(file) && !/^(?:[a-z]:|[\\/])|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(file)) ||
      !all<{ command?: unknown; exitCode?: unknown }>(gates, (g) => filled(g?.command) && g?.exitCode === 0) ||
      !all<{ id?: unknown; verified?: unknown; evidence?: unknown }>(
        acceptance,
        (item) => filled(item?.id) && item?.verified === true && filled(item?.evidence)
      ) ||
      requiredAcceptance.some((item) => {
        const obj = item as { id?: unknown; satisfied?: unknown } | string;
        const reqId = typeof obj === "object" && obj !== null ? obj.id : obj;
        const sat = typeof obj === "object" && obj !== null ? obj.satisfied : undefined;
        return sat === false || !acceptance.some((a) => a.id === reqId);
      })
    ) {
      return {
        ok: false,
        reason: "Workflow acceptance: missing files, unsuccessful checks, or unverified criteria.",
      };
    }
    return { ok: true };
  }

  const hasPath = /(?:^|[\s`"'(])(?:[\p{L}\d_.@+-]+[\\/])*[\p{L}\d_@+-]+\.[\w.-]+(?=$|[\s`"':,;)。])/mu.test(text);
  const hasGate =
    /(?:exit(?:\s*code)?|退出码)\s*[:=：]?\s*0\b|\b(?:tests?|build|lint|typecheck|check|gate)\b[^\n]{0,80}\b(?:passed|ok|success)\b|(?:测试|检查|构建)通过/i.test(
      text
    );
  const hasEvidence = /(?:acceptance|evidence|证据|验收)\s*[:：=-]?\s*[^\s:：=-].{2,}/i.test(text);
  const failed =
    /\b(?:failed|failing|unverified|blocked|skipped|incomplete|no evidence|not (?:passed|verified|run|tested))\b|失败|未验证|未通过|未执行|无证据|(?:exit(?:\s*code)?|退出码)\s*[:=：]?\s*-?[1-9]\d*/i.test(
      text
    );
  if (failed || !hasPath || !hasGate || !hasEvidence || requiredAcceptance.length > 0) {
    return {
      ok: false,
      reason:
        "Workflow acceptance: incomplete or failed. Report changed paths, the command and exit code 0, and concrete evidence per acceptance item.",
    };
  }
  return { ok: true };
}

const DOMAIN_ROUTE_HINTS: Array<{ skill: string; pattern: RegExp }> = [
  { skill: "database-engineering", pattern: /\b(?:sql|postgres|postgresql|sqlite|migration|index|backfill|query\s*plan)\b|数据库|迁移|索引|慢查询/i },
  { skill: "react-typescript-engineering", pattern: /\b(?:react|tsx|jsx|next\.?js|hook|render|component)\b|组件|页面/i },
  { skill: "ui-verification", pattern: /\b(?:layout|overflow|viewport|css|responsive|theme|dark\s*mode|screenshot)\b|布局|样式|响应式|截图/i },
  { skill: "nodejs-typescript-engineering", pattern: /\b(?:node\.?js|esm|zod|typescript|child_process|spawnsync)\b/i },
  { skill: "backend-engineering", pattern: /\b(?:golang|go\s+service|spring\s*boot|java|transaction|idempoten)\b|事务|幂等/i },
  { skill: "python-engineering", pattern: /\b(?:python|fastapi|pytest|pydantic|asyncio|uv|pip)\b/i },
  { skill: "ci-cd-containers", pattern: /\b(?:docker|dockerfile|kubernetes|k8s|github\s*actions|ci\/cd|workflow\s*yaml|helm)\b|容器|镜像|流水线/i },
  { skill: "mcp-agent-engineering", pattern: /\b(?:mcp|model\s*context\s*protocol|tool\s*schema|skill\.md|subagent\s*hook)\b/i },
  { skill: "security-engineering", pattern: /\b(?:auth|rbac|tenant|xss|csrf|ssrf|injection|secret|token)\b|鉴权|权限|租户|安全/i },
  { skill: "git-pr-delivery", pattern: /\b(?:git|pull\s*request|pr\b|rebase|merge\s*conflict|commit)\b|提交|冲突|合并/i },
  { skill: "code-review", pattern: /\b(?:review|audit\s+patch|inspect\s+diff)\b|审查|评审/i },
];

export function classifyUserIntent(message: string): {
  kind: "debug" | "change" | "question";
  skill: string | null;
  suggestedSkills: string[];
  context: string;
} {
  const trimmed = message.trim();
  if (!trimmed) return { kind: "question", skill: null, suggestedSkills: [], context: "" };
  const domainMatches = DOMAIN_ROUTE_HINTS.filter((h) => h.pattern.test(trimmed))
    .map((h) => h.skill)
    .slice(0, 3);

  if (SYMPTOM_PATTERN.test(trimmed)) {
    const suggestedSkills = ["diagnosing-bugs", ...domainMatches.filter((s) => s !== "diagnosing-bugs")].slice(0, 4);
    const extraHint = domainMatches.length ? ` Domain skills: ${domainMatches.join(", ")}.` : "";
    return {
      kind: "debug",
      skill: "diagnosing-bugs",
      suggestedSkills,
      context: `${SYMPTOM_CONTEXT}${extraHint}`,
    };
  }
  if (CHANGE_PATTERN.test(trimmed)) {
    const suggestedSkills = ["autonomous-development", ...domainMatches.filter((s) => s !== "autonomous-development")].slice(0, 4);
    const extraHint = domainMatches.length ? ` Domain skills: ${domainMatches.join(", ")}.` : "";
    return {
      kind: "change",
      skill: "autonomous-development",
      suggestedSkills,
      context: `${CHANGE_CONTEXT}${extraHint}`,
    };
  }
  if (domainMatches.length > 0 && /\b(?:review|check|audit|inspect|how\s+to)\b|审查|排查/i.test(trimmed)) {
    return {
      kind: "question",
      skill: domainMatches[0],
      suggestedSkills: domainMatches,
      context: `[Workflow] Relevant skills: ${domainMatches.join(", ")}. Keep read-only requests read-only.`,
    };
  }
  return { kind: "question", skill: null, suggestedSkills: domainMatches, context: "" };
}

export function evaluateStopGate(projectDir: string): {
  hasActiveTask: boolean;
  status: string | null;
  goal: string | null;
  failedGates: string[];
  message: string | null;
  shouldBlock: boolean;
} {
  const taskPath = join(projectDir, ".agents", "state", "current-task.json");
  if (!existsSync(taskPath)) {
    return { hasActiveTask: false, status: null, goal: null, failedGates: [], message: null, shouldBlock: false };
  }
  try {
    const raw = JSON.parse(readFileSync(taskPath, "utf8")) as Record<string, unknown>;
    const task = raw.current && typeof raw.current === "object" ? (raw.current as Record<string, unknown>) : raw;
    const status = String(task?.phase ?? task?.status ?? "").toLowerCase();
    if (!status || status === "completed" || status === "cancelled") {
      return { hasActiveTask: false, status: status || null, goal: null, failedGates: [], message: null, shouldBlock: false };
    }

    const failedGates: string[] = [];
    const verifyPath = join(projectDir, ".agents", "state", "verification.json");
    if (existsSync(verifyPath)) {
      const verify = JSON.parse(readFileSync(verifyPath, "utf8")) as { gates?: Record<string, { passed?: boolean }> };
      const gates = verify?.gates && typeof verify.gates === "object" ? Object.entries(verify.gates) : [];
      for (const [name, g] of gates) {
        if (g && g.passed === false) failedGates.push(name);
      }
    }

    const checks = Array.isArray(task?.checks) ? (task.checks as Array<{ ok?: boolean; gate?: string }>) : [];
    const lastCheck = checks.at(-1);
    if (lastCheck && lastCheck.ok === false && lastCheck.gate && !failedGates.includes(lastCheck.gate)) {
      failedGates.push(lastCheck.gate);
    }

    const goal = String(task?.goal ?? "current task").slice(0, 80);
    const gateNote = failedGates.length > 0 ? ` Failed gate(s): ${failedGates.join(", ")}.` : "";
    const message = `[DevLoop] Active task "${goal}" (${status}): verify pending gates, run code-review before completion, or record handoff/continuous-learning.${gateNote}`;
    return {
      hasActiveTask: true,
      status,
      goal,
      failedGates,
      message,
      shouldBlock: failedGates.length > 0 || status === "diagnose",
    };
  } catch {
    return { hasActiveTask: false, status: null, goal: null, failedGates: [], message: null, shouldBlock: false };
  }
}
