import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  SkillCandidateSpec,
  SkillLifecycleState,
  SkillOptimizationStrategy,
} from "../core/types.js";
import { hasSensitiveData, newId, nowIso, safeProjectFilePath, sha256, stableHash } from "../core/utils.js";
import { PolicyEngine } from "../governance/policy-engine.js";
import { detectMemoryConflict, KnowledgeLifecycleManager } from "../learning/knowledge-lifecycle.js";
import { normalize } from "../knowledge/rank.js";
import type { StorageHandle } from "../storage/store.js";

export interface SkillAuditResult {
  skillId: string;
  byteSize: number;
  lineCount: number;
  duplicateParagraphs: string[];
  internalConflicts: Array<[string, string]>;
  vagueRules: string[];
  missingVerificationSteps: boolean;
  exceedsRecommendedBudget: boolean;
  projectConflicts: string[];
  qualityScore: number;
}

export interface SkillQualityGateReport {
  passed: boolean;
  reasons: string[];
  byteSize: number;
  growthRatio: number;
}

const VAGUE_RULE_RE = /\b(?:try to|maybe|be careful|do better|handle properly|as needed)\b|尽量|注意一下|尽可能做好|合理处理/i;
const MAX_SKILL_BYTES = 64 * 1024;
const RECOMMENDED_SKILL_BYTES = 12 * 1024;
const MAX_GROWTH_RATIO = 0.35;

function readDescription(fm: string): string {
  const lines = fm.split("\n");
  const index = lines.findIndex((line) => line.startsWith("description:"));
  if (index === -1) return "";
  const raw = lines[index].slice("description:".length).trim();
  if (!/^[|>][+-]?$/.test(raw)) return raw.replace(/^["']|["']$/g, "");
  const block: string[] = [];
  for (const line of lines.slice(index + 1)) {
    if (line.trim() && !/^\s/.test(line)) break;
    block.push(line.trim());
  }
  return block.join(raw.startsWith(">") ? " " : "\n").trim();
}

// Skills listed in upstream-skills.json are third-party copies kept verbatim;
// self-evolution must never rewrite them.
export function upstreamSkillIds(projectRoot: string): Set<string> {
  const file = join(projectRoot, "upstream-skills.json");
  if (!existsSync(file)) return new Set();
  try {
    const manifest = JSON.parse(readFileSync(file, "utf8")) as { skills?: Array<{ id?: unknown }> };
    return new Set((manifest.skills ?? []).map((s) => s.id).filter((id): id is string => typeof id === "string"));
  } catch {
    return new Set();
  }
}

function parseSkillMarkdown(content: string): {
  frontmatterRaw: string;
  name: string;
  description: string;
  body: string;
} {
  const clean = content.replaceAll("\r\n", "\n");
  const m = /^---\n([\s\S]+?)\n---\n?([\s\S]*)$/.exec(clean);
  if (!m) {
    return { frontmatterRaw: "", name: "", description: "", body: clean };
  }
  const fm = m[1];
  const name = /^name:\s*(.+)$/m.exec(fm)?.[1]?.trim().replace(/^["']|["']$/g, "") ?? "";
  const description = readDescription(fm);
  return { frontmatterRaw: fm, name, description, body: m[2] ?? "" };
}

function splitParagraphs(body: string): string[] {
  return body
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);
}

export class SkillEvolutionEngine {
  auditSkill(projectRoot: string, skillId: string, content?: string): SkillAuditResult {
    const file = join(projectRoot, "skills", skillId, "SKILL.md");
    const text = content ?? (existsSync(file) ? readFileSync(file, "utf8") : "");
    const { body } = parseSkillMarkdown(text);
    const paragraphs = splitParagraphs(body);
    const seen = new Map<string, string>();
    const duplicateParagraphs: string[] = [];
    for (const p of paragraphs) {
      if (p.startsWith("#")) continue;
      const norm = normalize(p);
      if (norm.length < 10) continue;
      if (seen.has(norm)) duplicateParagraphs.push(p.slice(0, 120));
      else seen.set(norm, p);
    }

    const lines = body
      .split("\n")
      .map((l) => l.replace(/^[-*]\s+/, "").trim())
      .filter((l) => l.length > 8 && !l.startsWith("#"));
    const internalConflicts: Array<[string, string]> = [];
    for (let i = 0; i < lines.length; i++) {
      for (let j = i + 1; j < lines.length; j++) {
        if (detectMemoryConflict(lines[i], lines[j])) {
          internalConflicts.push([lines[i].slice(0, 100), lines[j].slice(0, 100)]);
        }
      }
    }

    const vagueRules = lines.filter((l) => VAGUE_RULE_RE.test(l)).map((l) => l.slice(0, 120));
    const missingVerificationSteps = !/(?:verify|verification|check|test|assert|验证|检查|测试)/i.test(body);
    const byteSize = Buffer.byteLength(text, "utf8");
    const lineCount = text.split("\n").length;
    const exceedsRecommendedBudget = byteSize > RECOMMENDED_SKILL_BYTES || lineCount > 500;

    const projectConflicts: string[] = [];
    const guidePath = join(projectRoot, ".agents", "rules", "project-guide.md");
    if (existsSync(guidePath)) {
      const guideLines = readFileSync(guidePath, "utf8")
        .split("\n")
        .filter((l) => l.trim().length > 10 && !l.startsWith("#") && !l.startsWith("<!--"));
      for (const line of lines) {
        const hit = guideLines.find((g) => detectMemoryConflict(line, g));
        if (hit) projectConflicts.push(`${line.slice(0, 80)} <-> ${hit.slice(0, 80)}`);
      }
    }

    let score = 100;
    score -= duplicateParagraphs.length * 12;
    score -= internalConflicts.length * 20;
    score -= vagueRules.length * 8;
    if (missingVerificationSteps) score -= 20;
    if (exceedsRecommendedBudget) score -= 10;
    score -= projectConflicts.length * 18;

    return {
      skillId,
      byteSize,
      lineCount: text.split("\n").length,
      duplicateParagraphs,
      internalConflicts,
      vagueRules,
      missingVerificationSteps,
      exceedsRecommendedBudget,
      projectConflicts,
      qualityScore: Math.max(0, Math.min(100, score)),
    };
  }

  validateCandidateQuality(
    projectRoot: string,
    skillId: string,
    beforeContent: string,
    afterContent: string
  ): SkillQualityGateReport {
    const reasons: string[] = [];
    if (upstreamSkillIds(projectRoot).has(skillId)) {
      reasons.push(`Skill "${skillId}" is vendored verbatim from upstream; update it with npm run skills:upstream`);
    }
    const { name, description, body } = parseSkillMarkdown(afterContent);
    if (name !== skillId) reasons.push(`Frontmatter name "${name}" does not match "${skillId}"`);
    if (!description || description.length < 20 || description.length > 600 || description.includes("\n")) {
      reasons.push("Skill description must be a single line of 20-600 chars");
    }
    if (!body.trim()) reasons.push("Skill body cannot be empty");
    if (hasSensitiveData(afterContent)) reasons.push("Skill contains sensitive patterns");

    const beforeBytes = Math.max(1, Buffer.byteLength(beforeContent, "utf8"));
    const afterBytes = Buffer.byteLength(afterContent, "utf8");
    const growthRatio = (afterBytes - beforeBytes) / beforeBytes;

    if (afterBytes > MAX_SKILL_BYTES) {
      reasons.push(`Skill exceeds max context budget (${afterBytes} > ${MAX_SKILL_BYTES})`);
    }
    if (beforeContent.trim() && growthRatio > MAX_GROWTH_RATIO && afterBytes > 2048) {
      reasons.push(`Skill growth ratio too large (${(growthRatio * 100).toFixed(1)}% > ${MAX_GROWTH_RATIO * 100}%)`);
    }

    // Core check preservation: do not weaken verification or policy boundaries
    const policy = new PolicyEngine(projectRoot);
    const policyCheck = policy.validateCandidateChanges([
      { path: `skills/${skillId}/SKILL.md`, content: afterContent, beforeContent },
    ]);
    if (!policyCheck.allowed) reasons.push(policyCheck.reason);

    const audit = this.auditSkill(projectRoot, skillId, afterContent);
    if (audit.internalConflicts.length > 0) reasons.push("Candidate introduces contradictory rules");
    if (audit.projectConflicts.length > 0) reasons.push("Candidate conflicts with project-guide.md");
    if (audit.duplicateParagraphs.length > 0) reasons.push("Candidate contains duplicate paragraphs");

    return {
      passed: reasons.length === 0,
      reasons,
      byteSize: afterBytes,
      growthRatio,
    };
  }

  // Generate diverse multi-strategy candidates (A-H) instead of naive text appending.
  generateCandidates(
    storage: StorageHandle,
    skillId: string,
    options: {
      lessons?: Array<{ id: string; text: string; type?: string }>;
      strategies?: SkillOptimizationStrategy[];
      customSynthFn?: (before: string, context: { audit: SkillAuditResult; lessons: string[] }) => string;
    } = {}
  ): SkillCandidateSpec[] {
    const skillFile = join(storage.projectRoot, "skills", skillId, "SKILL.md");
    if (!existsSync(skillFile)) throw new Error(`Skill not found: ${skillId}`);
    if (upstreamSkillIds(storage.projectRoot).has(skillId)) return [];
    const beforeContent = readFileSync(skillFile, "utf8");
    const { frontmatterRaw, description, body } = parseSkillMarkdown(beforeContent);
    const audit = this.auditSkill(storage.projectRoot, skillId, beforeContent);

    const knowledge = new KnowledgeLifecycleManager();
    const activeMemories = options.lessons?.length
      ? options.lessons
      : knowledge
          .queryMemories(storage, { limit: 100 })
          .filter((m) => m.status === "active")
          .slice(0, 5)
          .map((m) => ({ id: m.id, text: m.content, type: m.type }));

    const lessonTexts = activeMemories.map((l) => l.text);
    const lessonIds = activeMemories.map((l) => l.id);
    const parentVersion = sha256(beforeContent).slice(0, 12);
    const strategies =
      options.strategies ??
      (["A_MINIMAL", "B_REWRITE", "C_CONDENSE", "D_ADD_CONSTRAINT", "E_REMOVE_BAD"] as SkillOptimizationStrategy[]);

    const candidates: SkillCandidateSpec[] = [];

    let auxiliaryFiles: Array<{ relativePath: string; content: string }> | undefined;

    for (const strategy of strategies) {
      let nextBody = body.trim();
      let nextDesc = description;
      let reason = "";
      let expectedGain = "";
      auxiliaryFiles = undefined;

      if (strategy === "A_MINIMAL") {
        const addition = lessonTexts[0];
        if (!addition || beforeContent.includes(addition)) continue;
        if (/^##\s+(?:Procedure|Rules|Guidelines)/im.test(nextBody)) {
          nextBody = nextBody.replace(
            /(^##\s+(?:Procedure|Rules|Guidelines)[^\n]*\n)/im,
            `$1\n- ${addition}\n`
          );
        } else {
          nextBody = `${nextBody}\n\n## Verified Rules\n\n- ${addition}`;
        }
        reason = "Minimal targeted insertion of verified project experience into rule section";
        expectedGain = "Reduce recurring failure rate without altering surrounding procedure";
      } else if (strategy === "B_REWRITE") {
        const cleanedParas = splitParagraphs(nextBody).filter(
          (p) => !audit.duplicateParagraphs.includes(p.slice(0, 120))
        );
        const sections = [
          cleanedParas.join("\n\n"),
          lessonTexts.length ? "## Learned Constraints\n\n" + lessonTexts.map((l) => `- ${l}`).join("\n") : "",
          audit.missingVerificationSteps
            ? "## Verification\n\n- Run the relevant test and build gate after changes and record exact command output."
            : "",
          "## When not to use\n\n- Skip when the task falls outside this skill's documented scope or lacks required permissions.",
        ].filter(Boolean);
        nextBody = sections.join("\n\n");
        reason = "Structured rewrite adding verification, stop conditions, and deduplicating paragraphs";
        expectedGain = "Improve clarity, compliance, and verification coverage";
      } else if (strategy === "C_CONDENSE") {
        // Deduplicate paragraphs, tighten vague lines, reduce context footprint
        const seen = new Set<string>();
        const condensedLines: string[] = [];
        for (const para of splitParagraphs(nextBody)) {
          const norm = normalize(para);
          if (seen.has(norm)) continue;
          seen.add(norm);
          if (VAGUE_RULE_RE.test(para) && para.length < 180) continue;
          condensedLines.push(para);
        }
        if (condensedLines.join("\n\n") === nextBody && !lessonTexts.length) continue;
        nextBody = condensedLines.join("\n\n");
        if (lessonTexts[0] && !nextBody.includes(lessonTexts[0])) {
          nextBody += `\n\n- ${lessonTexts[0]}`;
        }
        reason = "Condensed skill body by removing duplicate/vague instructions to save context tokens";
        expectedGain = "Lower token usage and higher context precision";
      } else if (strategy === "D_ADD_CONSTRAINT") {
        const failureLesson =
          lessonTexts.find((l) => /fail|error|avoid|never|check|verify|禁止|避免|检查/i.test(l)) ??
          lessonTexts[0] ??
          "Verify preconditions, target paths, and post-change test gates before marking complete.";
        if (nextBody.includes(failureLesson)) continue;
        // Deduplicate identical lines/paragraphs when strengthening constraints
        const dedupedParas = [...new Set(splitParagraphs(nextBody))];
        nextBody = `${dedupedParas.join("\n\n")}\n\n## Guardrails & Counter-Examples\n\n- Pre-check: ${failureLesson}\n- Verification gate: Do not report completion without concrete check output.`;
        if (!/when not to use/i.test(nextBody)) {
          nextBody += `\n\n## When not to use\n\n- Skip if task lies outside authorized project scope.`;
        }
        if (!/verify|guard|check/i.test(nextDesc) && nextDesc.length < 520) {
          nextDesc = `${nextDesc.replace(/\.$/, "")}; enforces verified pre-checks and gates.`;
        }
        reason = "Added explicit failure guardrails, counter-examples, and verification steps";
        expectedGain = "Prevent repeat failures and false completions";
      } else if (strategy === "E_REMOVE_BAD") {
        if (!audit.vagueRules.length && !audit.internalConflicts.length && !audit.projectConflicts.length) {
          continue;
        }
        const badSet = new Set([
          ...audit.vagueRules.map((r) => normalize(r)),
          ...audit.internalConflicts.map(([, b]) => normalize(b)),
        ]);
        const filtered = nextBody
          .split("\n")
          .filter((l) => !badSet.has(normalize(l.replace(/^[-*]\s+/, ""))))
          .join("\n")
          .trim();
        if (filtered === nextBody) continue;
        nextBody = filtered;
        reason = "Removed vague, contradictory, or project-conflicting instructions";
        expectedGain = "Eliminate conflicting guidance and improve execution consistency";
      } else if (strategy === "I_DESCRIPTION") {
        const hasNegBoundary = /\b(?:do not|don't|not for|not a|skip|exclude|instead|for\s+[\w-]+\s+use|use\s+[\w-]+\s+for)\b|不要|不适用/i.test(
          nextDesc
        );
        const counterLesson = activeMemories.find((m) => m.type === "counter_example" || m.type === "failure_pattern");
        if (hasNegBoundary && !counterLesson) continue;
        let updated = nextDesc.trim();
        if (!hasNegBoundary && updated.length < 480) {
          updated = `${updated.replace(/\.$/, "")}. Skip outside ${skillId} scope.`;
        } else if (counterLesson && updated.length < 460) {
          const hint = counterLesson.text.replace(/\s+/g, " ").trim().slice(0, 90).replace(/\.$/, "");
          if (!updated.toLowerCase().includes(hint.toLowerCase().slice(0, 24))) {
            updated = `${updated.replace(/\.$/, "")}; ${hint}.`;
          }
        }
        if (updated === nextDesc) continue;
        nextDesc = updated;
        reason = "Refined L1 frontmatter description trigger clarity and negative boundary";
        expectedGain = "Improve skill selection precision and reduce false-positive routing";
      } else if (strategy === "J_OFFLOAD_REF") {
        const sections = nextBody.split(/(?=^##\s+)/m);
        const offloadIdx = sections.findIndex((s) =>
          /^##\s+(?:Observed Failure Prevention|Learned Constraints|Guardrails & Counter-Examples)\b/i.test(s.trim())
        );
        if (offloadIdx === -1) continue;
        const extractedSection = sections[offloadIdx].trim();
        const refRel = `skills/${skillId}/references/learned-patterns.md`;
        const refAbs = join(storage.projectRoot, refRel);
        const existingRef = existsSync(refAbs) ? readFileSync(refAbs, "utf8").trim() : `# Learned Patterns (${skillId})`;
        if (existingRef.includes(extractedSection)) {
          sections[offloadIdx] = "## Learned Patterns\n\nSee [learned patterns](references/learned-patterns.md) for historical failure guards.";
        } else {
          const nextRef = `${existingRef}\n\n${extractedSection}\n`;
          auxiliaryFiles = [{ relativePath: refRel, content: nextRef }];
          sections[offloadIdx] = "## Learned Patterns\n\nSee [learned patterns](references/learned-patterns.md) for historical failure guards.";
        }
        nextBody = sections.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
        reason = "Offloaded accumulated guardrails from L2 SKILL.md to L3 references/ for progressive disclosure";
        expectedGain = "Keep L2 SKILL.md concise within context budget while preserving full evidence";
      } else if (strategy === "H_GENERATED" && options.customSynthFn) {
        const generatedFull = options.customSynthFn(beforeContent, { audit, lessons: lessonTexts });
        if (!generatedFull || generatedFull === beforeContent) continue;
        const parsedGen = parseSkillMarkdown(generatedFull);
        nextBody = parsedGen.body.trim();
        if (parsedGen.description) nextDesc = parsedGen.description;
        reason = "Model/algorithm synthesized optimization candidate";
        expectedGain = "Holistic improvement generated from execution evidence";
      } else {
        continue;
      }

      const nextFrontmatter = frontmatterRaw
        ? (/^description:/m.test(frontmatterRaw)
            ? frontmatterRaw.replace(/^description:\s*.*$/m, `description: ${JSON.stringify(nextDesc)}`)
            : `${frontmatterRaw}\ndescription: ${JSON.stringify(nextDesc)}`)
        : `name: ${skillId}\ndescription: ${JSON.stringify(nextDesc)}`;
      const afterContent = `---\n${nextFrontmatter}\n---\n\n${nextBody.trim()}\n`;

      if (afterContent === beforeContent) continue;
      const gate = this.validateCandidateQuality(storage.projectRoot, skillId, beforeContent, afterContent);
      if (!gate.passed) continue;

      const candidateId = newId();
      const spec: SkillCandidateSpec = {
        id: candidateId,
        skillId,
        parentVersion,
        strategy,
        sourceMemoryIds: lessonIds,
        reason,
        diffSummary: `${Buffer.byteLength(beforeContent)}B -> ${gate.byteSize}B (${(gate.growthRatio * 100).toFixed(1)}%)`,
        beforeContent,
        afterContent,
        ...(auxiliaryFiles?.length ? { auxiliaryFiles } : {}),
        expectedGain,
        riskScope: [`skills/${skillId}`],
        applicableTasks: [skillId],
        evaluationPlan: "Paired A/B against development + holdout suites with veto check",
        integrityHash: stableHash({ skillId, strategy, afterContent }),
        state: "candidate",
        createdAt: nowIso(),
      };

      this.persistCandidate(storage, spec);
      candidates.push(spec);
    }

    return candidates;
  }

  private persistCandidate(storage: StorageHandle, spec: SkillCandidateSpec): void {
    storage.transaction((db) => {
      db.prepare(`
        INSERT OR IGNORE INTO skills(id, project_id, name, description, current_version_id, state, dependencies_json, updated_at)
        VALUES(?,?,?,?,?,?,?,?)
      `).run(
        spec.skillId,
        storage.projectId,
        spec.skillId,
        parseSkillMarkdown(spec.beforeContent).description || spec.skillId,
        spec.parentVersion,
        "active",
        "[]",
        spec.createdAt
      );

      db.prepare(`
        INSERT INTO skill_versions(
          id, skill_id, parent_version_id, strategy, content, digest, reason, state, source_memories_json, diff_summary, created_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        spec.id,
        spec.skillId,
        spec.parentVersion,
        spec.strategy,
        spec.afterContent,
        sha256(spec.afterContent),
        spec.reason,
        spec.state,
        JSON.stringify(spec.sourceMemoryIds),
        spec.diffSummary,
        spec.createdAt
      );
    });
  }

  transitionLifecycle(storage: StorageHandle, versionId: string, nextState: SkillLifecycleState): void {
    const allowed: Record<SkillLifecycleState, SkillLifecycleState[]> = {
      draft: ["candidate", "rejected", "archived"],
      candidate: ["evaluating", "rejected", "archived"],
      evaluating: ["canary", "active", "rejected"],
      rejected: ["archived"],
      canary: ["active", "degraded", "quarantined", "retired"],
      active: ["degraded", "quarantined", "retired", "archived"],
      degraded: ["quarantined", "retired", "active"],
      quarantined: ["retired", "archived", "active"],
      retired: ["archived"],
      archived: [],
    };
    storage.transaction((db) => {
      const row = db.prepare("SELECT skill_id, state FROM skill_versions WHERE id = ?").get(versionId);
      if (!row) throw new Error(`Skill version not found: ${versionId}`);
      const current = String(row.state) as SkillLifecycleState;
      if (current !== nextState && !(allowed[current] ?? []).includes(nextState)) {
        throw new Error(`Invalid skill lifecycle transition: ${current} -> ${nextState}`);
      }
      db.prepare("UPDATE skill_versions SET state = ? WHERE id = ?").run(nextState, versionId);
      if (nextState === "active") {
        db.prepare("UPDATE skills SET current_version_id = ?, state = 'active', updated_at = ? WHERE id = ?")
          .run(versionId, nowIso(), String(row.skill_id));
      } else if (["degraded", "quarantined", "retired", "archived"].includes(nextState)) {
        db.prepare("UPDATE skills SET state = ?, updated_at = ? WHERE id = ?")
          .run(nextState, nowIso(), String(row.skill_id));
      }
    });
  }

  createMissingSkill(
    storage: StorageHandle,
    spec: { skillId: string; description: string; steps: string[]; verification: string[]; dependencies?: string[] }
  ): SkillCandidateSpec {
    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(spec.skillId)) {
      throw new Error(`Invalid skill ID: ${spec.skillId}`);
    }
    const deps = spec.dependencies ?? [];
    if (deps.includes(spec.skillId)) throw new Error("Skill cannot depend on itself");
    const body = [
      `# ${spec.skillId}`,
      "",
      "## Procedure",
      "",
      ...spec.steps.map((s, i) => `${i + 1}. ${s}`),
      "",
      "## Verification",
      "",
      ...spec.verification.map((v) => `- ${v}`),
      "",
      "## When not to use",
      "",
      "- Do not apply outside the verified workflow scope or without authorized checks.",
      "",
    ].join("\n");

    const full = `---\nname: ${spec.skillId}\ndescription: ${JSON.stringify(spec.description)}\n---\n\n${body}`;
    const gate = this.validateCandidateQuality(storage.projectRoot, spec.skillId, "", full);
    if (!gate.passed) throw new Error(`New skill validation failed: ${gate.reasons.join("; ")}`);

    const policy = new PolicyEngine(storage.projectRoot);
    const skillRel = `skills/${spec.skillId}/SKILL.md`;
    const fileVerdict = policy.evaluate(
      { actor: "skill-evolution", origin: "system_config", action: "modify_file", projectDir: storage.projectRoot, target: skillRel },
      storage
    );
    if (!fileVerdict.allowed) throw new Error(`Policy rejected skill creation: ${fileVerdict.reason}`);

    const destSkillFile = safeProjectFilePath(storage.projectRoot, skillRel);
    const dir = join(storage.projectRoot, "skills", spec.skillId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(destSkillFile, full, "utf8");

    const versionId = newId();
    const now = nowIso();
    storage.transaction((db) => {
      db.prepare(
        "INSERT OR REPLACE INTO skills(id, project_id, name, description, current_version_id, state, dependencies_json, updated_at) VALUES(?,?,?,?,?,?,?,?)"
      ).run(spec.skillId, storage.projectId, spec.skillId, spec.description, versionId, "draft", JSON.stringify(deps), now);
      db.prepare(
        "INSERT INTO skill_versions(id, skill_id, parent_version_id, strategy, content, digest, reason, state, source_memories_json, diff_summary, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)"
      ).run(versionId, spec.skillId, null, "H_GENERATED", full, sha256(full), "Created missing skill from recurring gap", "draft", "[]", "new skill", now);
    });

    return {
      id: versionId,
      skillId: spec.skillId,
      parentVersion: "root",
      strategy: "H_GENERATED",
      sourceMemoryIds: [],
      reason: "Created missing skill",
      diffSummary: `0B -> ${gate.byteSize}B`,
      beforeContent: "",
      afterContent: full,
      expectedGain: "Fill capability gap",
      riskScope: [`skills/${spec.skillId}`],
      applicableTasks: [spec.skillId],
      evaluationPlan: "Validate against domain cases",
      integrityHash: stableHash({ skillId: spec.skillId, full }),
      state: "draft",
      createdAt: now,
    };
  }

  mergeDuplicateSkills(storage: StorageHandle, targetSkillId: string, sourceSkillId: string): SkillCandidateSpec {
    const targetPath = join(storage.projectRoot, "skills", targetSkillId, "SKILL.md");
    const sourcePath = join(storage.projectRoot, "skills", sourceSkillId, "SKILL.md");
    if (!existsSync(targetPath) || !existsSync(sourcePath)) throw new Error("Both skills must exist to merge");
    const targetRaw = readFileSync(targetPath, "utf8");
    const sourceRaw = readFileSync(sourcePath, "utf8");
    const targetParsed = parseSkillMarkdown(targetRaw);
    const sourceParsed = parseSkillMarkdown(sourceRaw);

    const existingNorm = new Set(splitParagraphs(targetParsed.body).map(normalize));
    const uniqueFromSource = splitParagraphs(sourceParsed.body).filter((p) => !existingNorm.has(normalize(p)));
    const mergedBody = `${targetParsed.body.trim()}\n\n## Merged Guidance from ${sourceSkillId}\n\n${uniqueFromSource.join("\n\n")}`.trim();
    const mergedFull = `---\nname: ${targetSkillId}\ndescription: ${JSON.stringify(targetParsed.description)}\n---\n\n${mergedBody}\n`;

    const spec: SkillCandidateSpec = {
      id: newId(),
      skillId: targetSkillId,
      parentVersion: sha256(targetRaw).slice(0, 12),
      strategy: "F_MERGE",
      sourceMemoryIds: [],
      reason: `Merged duplicate guidance from ${sourceSkillId}`,
      diffSummary: `Merged ${uniqueFromSource.length} unique sections from ${sourceSkillId}`,
      beforeContent: targetRaw,
      afterContent: mergedFull,
      expectedGain: "Eliminate duplicate skill overlap and context fragmentation",
      riskScope: [`skills/${targetSkillId}`, `skills/${sourceSkillId}`],
      applicableTasks: [targetSkillId, sourceSkillId],
      evaluationPlan: "Paired comparison against combined benchmark cases",
      integrityHash: stableHash({ targetSkillId, mergedFull }),
      state: "candidate",
      createdAt: nowIso(),
    };
    this.persistCandidate(storage, spec);
    return spec;
  }

  splitOversizedSkill(storage: StorageHandle, skillId: string, splitSectionHeading: string, newSubSkillId: string): {
    parentCandidate: SkillCandidateSpec;
    subSkill: SkillCandidateSpec;
  } {
    const path = join(storage.projectRoot, "skills", skillId, "SKILL.md");
    if (!existsSync(path)) throw new Error(`Skill not found: ${skillId}`);
    const before = readFileSync(path, "utf8");
    const parsed = parseSkillMarkdown(before);
    const sections = parsed.body.split(/(?=^##\s+)/m);
    const extracted = sections.filter((s) => s.toLowerCase().includes(splitSectionHeading.toLowerCase()));
    if (!extracted.length) throw new Error(`Section "${splitSectionHeading}" not found in ${skillId}`);
    const remaining = sections.filter((s) => !extracted.includes(s)).join("\n").trim();

    const subSkill = this.createMissingSkill(storage, {
      skillId: newSubSkillId,
      description: `Focused sub-skill extracted from ${skillId} for ${splitSectionHeading}.`,
      steps: extracted.join("\n").split("\n").filter((l) => l.trim().length > 0).slice(0, 20),
      verification: ["Verify extracted workflow behavior independently with targeted checks."],
      dependencies: [],
    });

    const afterParent = `---\nname: ${skillId}\ndescription: ${JSON.stringify(parsed.description)}\n---\n\n${remaining}\n\n## Delegated Sub-Skill\n\n- Load \`${newSubSkillId}\` for ${splitSectionHeading}.\n`;
    const parentCandidate: SkillCandidateSpec = {
      id: newId(),
      skillId,
      parentVersion: sha256(before).slice(0, 12),
      strategy: "G_SPLIT",
      sourceMemoryIds: [],
      reason: `Split oversized section "${splitSectionHeading}" into ${newSubSkillId}`,
      diffSummary: `${Buffer.byteLength(before)}B -> ${Buffer.byteLength(afterParent)}B`,
      beforeContent: before,
      afterContent: afterParent,
      expectedGain: "Keep context focused within token budget",
      riskScope: [`skills/${skillId}`],
      applicableTasks: [skillId],
      evaluationPlan: "Evaluate combined skill routing and context budget",
      integrityHash: stableHash({ skillId, afterParent }),
      state: "candidate",
      createdAt: nowIso(),
    };
    this.persistCandidate(storage, parentCandidate);
    return { parentCandidate, subSkill };
  }

  retireIneffectiveSkills(storage: StorageHandle, minTasks = 5): string[] {
    const retired: string[] = [];
    const skillRows = storage.db
      .prepare(`
        SELECT skill_id, COUNT(*) AS uses,
          SUM(CASE WHEN outcome = 'success' THEN 1 ELSE 0 END) AS wins
        FROM skill_usage
        WHERE project_id = ? AND actually_used = 1
        GROUP BY skill_id
        HAVING uses >= ? AND wins = 0
      `)
      .all(storage.projectId, minTasks);

    const now = nowIso();
    storage.transaction((db) => {
      for (const r of skillRows) {
        const sid = String(r.skill_id);
        db.prepare("UPDATE skills SET state = 'retired', updated_at = ? WHERE id = ? AND project_id = ?").run(
          now,
          sid,
          storage.projectId
        );
        retired.push(sid);
      }
    });
    return retired;
  }

  validateDependencyAcyclic(storage: StorageHandle): { acyclic: boolean; cycle?: string[] } {
    const rows = storage.db.prepare("SELECT id, dependencies_json FROM skills").all();
    const graph = new Map<string, string[]>();
    for (const r of rows) {
      graph.set(String(r.id), JSON.parse(String(r.dependencies_json ?? "[]")));
    }
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const dfs = (node: string, stack: string[]): string[] | null => {
      if (visiting.has(node)) return [...stack, node];
      if (visited.has(node)) return null;
      visiting.add(node);
      for (const dep of graph.get(node) ?? []) {
        const cycle = dfs(dep, [...stack, node]);
        if (cycle) return cycle;
      }
      visiting.delete(node);
      visited.add(node);
      return null;
    };
    for (const id of graph.keys()) {
      const cycle = dfs(id, []);
      if (cycle) return { acyclic: false, cycle };
    }
    return { acyclic: true };
  }

  listBundledSkillIds(projectRoot: string): string[] {
    const dir = join(projectRoot, "skills");
    if (!existsSync(dir)) return [];
    const upstream = upstreamSkillIds(projectRoot);
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !upstream.has(d.name) && existsSync(join(dir, d.name, "SKILL.md")))
      .map((d) => d.name)
      .sort();
  }
}
