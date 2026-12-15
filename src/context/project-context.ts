import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { atomicWriteFile, atomicWriteJson } from "../core/utils.js";
import { scan, type ScanSnapshot, type ScannedFileEntry } from "../extraction/scanner.js";
import { extract, summarize, type ProjectSummaryStats } from "./evidence.js";
import {
  mergeGeneratedSection,
  renderApiContracts,
  renderArchitectureRules,
  renderBusinessDomain,
  renderCodingConventions,
  renderDesignSystem,
  renderGlossary,
  renderProjectGuide,
  validateContextMarkers,
} from "./render.js";

export interface ContextIndexData {
  version: 2;
  fingerprint: string;
  generatedAt: string;
  files: Record<string, ScannedFileEntry>;
  summary: ProjectSummaryStats;
}

export interface ProjectContextInspection {
  ok: boolean;
  exists: boolean;
  indexPath: string;
  files: number;
  changed: string[];
  changedFiles: string[];
  totalFiles: number;
  stale: boolean;
  fingerprint: string | null;
  indexedFingerprint: string | null;
  stack: string[];
  commands: string[];
  summary: ProjectSummaryStats | null;
  issues: string[];
  warnings: string[];
}

export interface AnalyzeProjectOptions {
  dryRun?: boolean;
  force?: boolean;
  silent?: boolean;
  designOnly?: boolean;
}

export interface AnalyzeProjectResult {
  root: string;
  dryRun: boolean;
  fingerprint: string;
  files: number;
  totalFiles: number;
  changed: string[];
  changedFiles: string[];
  written: string[];
  writtenFiles: string[];
  planned: string[];
  design: {
    tokens: string[];
    components: string[];
    references: string[];
  };
  stack: string[];
  summary: ProjectSummaryStats;
  warnings: string[];
}

const CONTEXT_OUTPUT_SPECS = [
  "rules/project-guide.md",
  "rules/design-system.md",
  "rules/coding-conventions.md",
  "rules/architecture.md",
  "knowledge/business-domain.md",
  "knowledge/api-contracts.md",
  "knowledge/glossary.md",
] as const;

function readPackageMetadata(
  root: string,
  files: Record<string, ScannedFileEntry>,
): { deps?: Record<string, string>; commands: string[]; hasSpringBoot: boolean } {
  const deps: Record<string, string> = {};
  const pkgPaths = Object.keys(files).filter(
    (p) => p === "package.json" || p.endsWith("/package.json"),
  );
  for (const rel of pkgPaths) {
    const abs = join(root, rel);
    if (!existsSync(abs)) continue;
    try {
      const parsed: unknown = JSON.parse(readFileSync(abs, "utf8"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      const rec = parsed as Record<string, unknown>;
      for (const field of ["dependencies", "devDependencies", "peerDependencies"]) {
        const sub = rec[field];
        if (sub && typeof sub === "object" && !Array.isArray(sub)) {
          for (const [k, v] of Object.entries(sub)) {
            if (typeof v === "string") deps[k] = v;
          }
        }
      }
    } catch {
      // Ignore invalid package.json
    }
  }

  let hasSpringBoot = false;
  for (const pomRel of Object.keys(files).filter((p) => p === "pom.xml" || p.endsWith("/pom.xml"))) {
    const abs = join(root, pomRel);
    try {
      if (existsSync(abs) && /spring-boot/i.test(readFileSync(abs, "utf8"))) {
        hasSpringBoot = true;
      }
    } catch {
      // Ignore unreadable pom.xml
    }
  }

  const commands: string[] = [];
  const hasPnpm = Object.keys(files).some((p) => p.endsWith("pnpm-lock.yaml"));
  const hasYarn = Object.keys(files).some((p) => p.endsWith("yarn.lock"));
  const runner = hasPnpm ? "pnpm run " : hasYarn ? "yarn " : "npm run ";
  for (const entry of Object.values(files)) {
    for (const [scriptName] of entry.facts?.scripts ?? []) {
      commands.push(runner + scriptName);
    }
    for (const [cmd] of entry.facts?.commands ?? []) {
      commands.push(cmd);
    }
  }

  return {
    deps: Object.keys(deps).length > 0 ? deps : undefined,
    commands: [...new Set(commands)].sort(),
    hasSpringBoot,
  };
}

function assertSafeAgentsHierarchy(root: string): string[] {
  const symlinkIssues: string[] = [];
  const dirs = [
    join(root, ".agents"),
    join(root, ".agents", "rules"),
    join(root, ".agents", "knowledge"),
    join(root, ".agents", "state"),
  ];
  for (const dir of dirs) {
    const st = lstatSync(dir, { throwIfNoEntry: false });
    if (st?.isSymbolicLink()) {
      symlinkIssues.push(`Refusing symlink directory: ${dir}`);
    }
  }
  for (const rel of CONTEXT_OUTPUT_SPECS) {
    const full = join(root, ".agents", rel);
    const st = lstatSync(full, { throwIfNoEntry: false });
    if (st?.isSymbolicLink()) {
      symlinkIssues.push(`Refusing symlink file: ${full}`);
    }
  }
  const indexSt = lstatSync(join(root, ".agents", "state", "context-index.json"), {
    throwIfNoEntry: false,
  });
  if (indexSt?.isSymbolicLink()) {
    symlinkIssues.push("Refusing symlink at context-index.json");
  }
  return symlinkIssues;
}

export function resolveContextIndexPath(root: string): string {
  return join(realpathSync(root), ".agents", "state", "context-index.json");
}

export function readContextIndex(root: string): ContextIndexData | null {
  const indexPath = resolveContextIndexPath(root);
  if (!existsSync(indexPath)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(indexPath, "utf8"));
  } catch (err) {
    throw new Error(
      `Invalid context index at ${indexPath}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid context index at ${indexPath}: expected object`);
  }
  const obj = parsed as Record<string, unknown>;
  if (
    typeof obj.fingerprint !== "string" ||
    !obj.files ||
    typeof obj.files !== "object" ||
    Array.isArray(obj.files)
  ) {
    throw new Error(`Invalid context index at ${indexPath}: missing fingerprint or files map`);
  }
  const filesMap = obj.files as Record<string, ScannedFileEntry>;
  const meta = readPackageMetadata(root, filesMap);
  const summary =
    obj.summary && typeof obj.summary === "object" && !Array.isArray(obj.summary)
      ? (obj.summary as ProjectSummaryStats)
      : summarize(filesMap, meta.deps, { hasSpringBoot: meta.hasSpringBoot });
  return {
    version: 2,
    fingerprint: obj.fingerprint,
    generatedAt: typeof obj.generatedAt === "string" ? obj.generatedAt : new Date().toISOString(),
    files: filesMap,
    summary,
  };
}

/**
 * Inspect `.agents/state/context-index.json` & generated rule/knowledge docs without mutating disk.
 */
export function inspectContext(projectDir: string): ProjectContextInspection {
  const root = realpathSync(projectDir);
  const indexPath = resolveContextIndexPath(root);
  const issues: string[] = [...assertSafeAgentsHierarchy(root)];

  let existing: ContextIndexData | null = null;
  try {
    existing = readContextIndex(root);
  } catch (err) {
    issues.push(err instanceof Error ? err.message : String(err));
  }

  for (const rel of CONTEXT_OUTPUT_SPECS) {
    const full = join(root, ".agents", rel);
    const st = lstatSync(full, { throwIfNoEntry: false });
    if (!st) {
      if (existing || existsSync(indexPath)) {
        issues.push(`Missing generated context file: .agents/${rel}`);
      }
      continue;
    }
    if (!st.isSymbolicLink() && st.isFile()) {
      const content = readFileSync(full, "utf8");
      if (validateContextMarkers(rel, content).malformed) {
        issues.push(`Malformed project context markers in .agents/${rel}`);
      }
    }
  }

  if (!existing) {
    if (issues.length === 0) {
      issues.push("Context index not initialized yet; run analyze or refresh to generate.");
    }
    return {
      ok: false,
      exists: false,
      indexPath,
      files: 0,
      changed: [],
      changedFiles: [],
      totalFiles: 0,
      stale: true,
      fingerprint: null,
      indexedFingerprint: null,
      stack: [],
      commands: [],
      summary: null,
      issues,
      warnings: [...issues],
    };
  }

  const current: ScanSnapshot = scan(root, { files: existing.files, verifyContent: true }, extract);
  const stale = current.fingerprint !== existing.fingerprint || current.changed.length > 0;
  if (stale) {
    issues.push(`${current.changed.length} file(s) changed since last context snapshot.`);
  }

  const fileCount = Object.keys(existing.files).length;
  const ok = issues.length === 0;
  return {
    ok,
    exists: true,
    indexPath,
    files: fileCount,
    changed: current.changed,
    changedFiles: current.changed,
    totalFiles: fileCount,
    stale,
    fingerprint: current.fingerprint,
    indexedFingerprint: existing.fingerprint,
    stack: existing.summary.stack,
    commands: existing.summary.commands ?? [],
    summary: existing.summary,
    issues,
    warnings: [...issues],
  };
}

/**
 * Scan workspace metadata and update `.agents/state/context-index.json` plus
 * `.agents/rules/*` & `.agents/knowledge/*` reports when needed.
 */
export function analyzeProject(
  projectDir: string,
  options: AnalyzeProjectOptions = {},
): AnalyzeProjectResult {
  const root = realpathSync(projectDir);
  const symlinkIssues = assertSafeAgentsHierarchy(root);
  if (symlinkIssues.length > 0) {
    throw new Error(symlinkIssues[0]!);
  }

  let existing: ContextIndexData | null = null;
  const indexPath = resolveContextIndexPath(root);
  if (!options.force && existsSync(indexPath)) {
    try {
      existing = readContextIndex(root);
    } catch {
      existing = null;
    }
  }

  const snapshot = scan(root, existing && !options.force ? { files: existing.files } : null, extract);
  const meta = readPackageMetadata(root, snapshot.files);
  const summary = summarize(snapshot.files, meta.deps, { hasSpringBoot: meta.hasSpringBoot });

  const targets: Array<{
    rel: string;
    abs: string;
    body: string;
    title: string;
    preserveUnmarked?: boolean;
  }> = [
    {
      rel: "rules/project-guide.md",
      abs: join(root, ".agents", "rules", "project-guide.md"),
      body: renderProjectGuide(summary, snapshot.fingerprint),
      title: "Project Guide",
      preserveUnmarked: true,
    },
    {
      rel: "rules/design-system.md",
      abs: join(root, ".agents", "rules", "design-system.md"),
      body: renderDesignSystem(summary),
      title: "Design System",
    },
    {
      rel: "rules/coding-conventions.md",
      abs: join(root, ".agents", "rules", "coding-conventions.md"),
      body: renderCodingConventions(summary),
      title: "Coding Conventions",
    },
    {
      rel: "rules/architecture.md",
      abs: join(root, ".agents", "rules", "architecture.md"),
      body: renderArchitectureRules(summary, snapshot.fingerprint),
      title: "Workspace Architecture",
    },
    {
      rel: "knowledge/business-domain.md",
      abs: join(root, ".agents", "knowledge", "business-domain.md"),
      body: renderBusinessDomain(summary),
      title: "Business Domain",
    },
    {
      rel: "knowledge/api-contracts.md",
      abs: join(root, ".agents", "knowledge", "api-contracts.md"),
      body: renderApiContracts(summary),
      title: "API Contracts",
    },
    {
      rel: "knowledge/glossary.md",
      abs: join(root, ".agents", "knowledge", "glossary.md"),
      body: renderGlossary(summary, snapshot.fingerprint),
      title: "Project Glossary",
    },
  ];

  const pendingWrites: Array<{ path: string; content: string }> = [];
  for (const item of targets) {
    const existingText = existsSync(item.abs) ? readFileSync(item.abs, "utf8") : null;
    const merged = mergeGeneratedSection(existingText, item.body, item.title, {
      relPath: `.agents/${item.rel}`,
      preserveUnmarkedHumanFile: item.preserveUnmarked,
    });
    if (existingText !== merged) {
      pendingWrites.push({ path: item.abs, content: merged });
    }
  }

  const indexChanged = !existing || existing.fingerprint !== snapshot.fingerprint || Boolean(options.force);
  const planned = [
    ...(indexChanged ? [indexPath] : []),
    ...pendingWrites.map((w) => w.path),
  ];

  const written: string[] = [];
  if (!options.dryRun && planned.length > 0) {
    mkdirSync(join(root, ".agents", "rules"), { recursive: true, mode: 0o700 });
    mkdirSync(join(root, ".agents", "knowledge"), { recursive: true, mode: 0o700 });
    mkdirSync(join(root, ".agents", "state"), { recursive: true, mode: 0o700 });

    if (indexChanged) {
      const payload: ContextIndexData = {
        version: 2,
        fingerprint: snapshot.fingerprint,
        generatedAt: new Date().toISOString(),
        files: snapshot.files,
        summary,
      };
      atomicWriteJson(indexPath, payload);
      written.push(indexPath);
    }
    for (const w of pendingWrites) {
      atomicWriteFile(w.path, w.content);
      written.push(w.path);
    }
  }

  return {
    root,
    dryRun: Boolean(options.dryRun),
    fingerprint: snapshot.fingerprint,
    files: summary.totalFiles,
    totalFiles: summary.totalFiles,
    changed: snapshot.changed,
    changedFiles: snapshot.changed,
    written,
    writtenFiles: written,
    planned,
    design: {
      tokens: summary.tokens,
      components: summary.components,
      references: summary.componentRefs,
    },
    stack: summary.stack,
    summary,
    warnings: [],
  };
}
