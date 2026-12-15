export type SkillTier = "core" | "governance" | "stack";

export interface SkillCatalogEntry {
  tier: SkillTier;
  stacks?: string[];
}

export const SKILL_TIERS: Record<string, SkillCatalogEntry> = {
  // Core autonomous workflow skills (always active)
  "autonomous-development": { tier: "core" },
  "plan-execute": { tier: "core" },
  "diagnosing-bugs": { tier: "core" },
  "testing-engineering": { tier: "core" },
  "code-review": { tier: "core" },
  handoff: { tier: "core" },
  grilling: { tier: "core" },

  // Stack-specific skills (activated when repository stack matches or explicitly requested)
  "nodejs-typescript-engineering": { tier: "stack", stacks: ["TypeScript", "Node", "JavaScript", "MCP", "Zod"] },
  "python-engineering": { tier: "stack", stacks: ["Python", "FastAPI", "Django", "Pytest"] },
  "ci-cd-containers": { tier: "stack", stacks: ["Docker", "Kubernetes", "GitHub Actions", "CI"] },
  "mcp-agent-engineering": { tier: "stack", stacks: ["MCP", "TypeScript", "Python", "Agent"] },
  "backend-engineering": { tier: "stack", stacks: ["Go", "Java", "Spring", "Spring Boot"] },
  "react-typescript-engineering": { tier: "stack", stacks: ["React", "Next", "TypeScript", "JSX", "TSX"] },
  "modern-web-guidance": { tier: "stack", stacks: ["React", "Vue", "HTML", "CSS", "Web", "Frontend"] },
  "database-engineering": { tier: "stack", stacks: ["SQL", "Postgres", "PostgreSQL", "SQLite", "Prisma"] },
  "ui-verification": { tier: "stack", stacks: ["React", "Vue", "HTML", "CSS", "Frontend", "Web"] },
  "browser-devtools-debugging": { tier: "stack", stacks: ["React", "Vue", "HTML", "CSS", "Frontend", "Web"] },
  "design-system": { tier: "stack", stacks: ["React", "Vue", "HTML", "CSS", "Frontend", "Web"] },
};

export function getSkillTier(skillId: string): SkillCatalogEntry {
  return SKILL_TIERS[skillId] ?? { tier: "governance" };
}

function matchesStack(entryStacks: string[], detectedLower: string[]): boolean {
  return entryStacks.some((s) => {
    const sl = s.toLowerCase();
    return detectedLower.some((d) => d === sl || d.includes(sl) || sl.includes(d));
  });
}

export function selectSkillsForStack(
  detectedStack: string[],
  skillIds: string[]
): {
  core: string[];
  stackMatched: string[];
  governance: string[];
  suppressed: string[];
} {
  const detectedLower = detectedStack.map((s) => s.toLowerCase());
  const core: string[] = [];
  const stackMatched: string[] = [];
  const governance: string[] = [];
  const suppressed: string[] = [];

  for (const id of skillIds) {
    const entry = getSkillTier(id);
    if (entry.tier === "core") {
      core.push(id);
    } else if (entry.tier === "stack") {
      if (detectedLower.length === 0 || matchesStack(entry.stacks ?? [], detectedLower)) {
        stackMatched.push(id);
      } else {
        suppressed.push(id);
      }
    } else {
      governance.push(id);
    }
  }

  return { core, stackMatched, governance, suppressed };
}

export function stackBoostForSkill(skillId: string, detectedStack: string[], goal = ""): number {
  const entry = getSkillTier(skillId);
  if (entry.tier === "core") return 0.15;
  if (entry.tier !== "stack") return 0;
  if (!detectedStack.length) return 0;

  const detectedLower = detectedStack.map((s) => s.toLowerCase());
  const stacks = entry.stacks ?? [];
  if (matchesStack(stacks, detectedLower)) return 0.35;

  // If the user explicitly names a stack in the goal, do not suppress it
  const goalLower = goal.toLowerCase();
  if (stacks.some((s) => goalLower.includes(s.toLowerCase()))) return 0.1;

  return -0.5;
}
