import { detectGeneratedFile } from "../extraction/generated-detection.js";
import type { FactEntry, FileFacts } from "../extraction/types.js";
import { isTestFile } from "../search/query-utils.js";

export type FactsMap = FileFacts;

const LEGACY_PATH_RE = /(?:^|\/)(?:legacy|vendor|fixtures|mocks)\//i;

function pushFact(
  facts: FileFacts,
  key: string,
  value: string,
  line: number,
  cap = 80,
): void {
  const clean = value.trim();
  if (!clean) return;
  const list = (facts[key] ??= []);
  if (list.length >= cap) return;
  if (!list.some(([v, l]) => v === clean && l === line)) {
    list.push([clean, line]);
  }
}

/**
 * Lightweight, synchronous line-based evidence extractor used by project-context,
 * design catalog, business domain inventory, and file fact snapshots.
 */
export function extract(filePath: string, text: string, oversize = false): FileFacts {
  const facts: FileFacts = {};
  const norm = filePath.replaceAll("\\", "/");

  if (oversize) {
    pushFact(facts, "legacy", "oversize", 1, 4);
    return facts;
  }

  if (LEGACY_PATH_RE.test(norm) || detectGeneratedFile(norm, text)) {
    pushFact(facts, "legacy", "generated", 1, 4);
  }
  if (isTestFile(norm)) {
    pushFact(facts, "tests", norm, 1, 4);
  }

  const ext = norm.slice(norm.lastIndexOf(".")).toLowerCase();
  if (ext === ".css" || ext === ".scss" || ext === ".sass" || ext === ".less") {
    pushFact(facts, "styles", norm, 1, 4);
  }
  if (/(?:^|\/)(?:pages|app|routes|views)\/.*\.(?:[jt]sx?|vue|svelte|astro|html)$/i.test(norm)) {
    pushFact(facts, "pages", norm, 1, 4);
  }

  if (!text) return facts;

  const isPkgJson = norm === "package.json" || norm.endsWith("/package.json");
  const isMakefile = /(?:^|\/)Makefile$/i.test(norm);
  const isEditorConfig = /(?:^|\/)\.editorconfig$/i.test(norm);
  const isJava = ext === ".java";
  const isGo = ext === ".go";
  const isPy = ext === ".py";

  if (isPkgJson) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const scripts = (parsed as Record<string, unknown>).scripts;
        if (scripts && typeof scripts === "object" && !Array.isArray(scripts)) {
          for (const name of Object.keys(scripts)) {
            pushFact(facts, "scripts", name, 1, 40);
          }
        }
      }
    } catch {
      // Ignore invalid package.json
    }
    return facts;
  }

  const lines = text.split(/\r?\n/);
  let spaceLines = 0;
  let tabLines = 0;

  for (let i = 0; i < lines.length; i++) {
    const lineNum = i + 1;
    const raw = lines[i]!;
    if (raw.length > 2000) continue;
    if (/^ {2,}\S/.test(raw)) spaceLines += 1;
    else if (/^\t+\S/.test(raw)) tabLines += 1;
    const trimmed = raw.trim();
    if (!trimmed) continue;

    if (isEditorConfig) {
      const m = /^(indent_style|indent_size)\s*=\s*(\S+)/i.exec(trimmed);
      if (m) pushFact(facts, "style", `${m[1]!.toLowerCase()}=${m[2]!.toLowerCase()}`, lineNum, 10);
      continue;
    }

    if (isMakefile) {
      const m = /^([A-Za-z0-9_.-]+)\s*:(?![=:])/.exec(raw);
      if (m && !m[1]!.startsWith(".")) pushFact(facts, "commands", `make ${m[1]}`, lineNum, 40);
      continue;
    }

    if (ext === ".css" || ext === ".scss" || ext === ".less") {
      for (const m of trimmed.matchAll(/(--[a-zA-Z0-9_-]{2,64})\s*:\s*([^;}{]{1,80})/g)) {
        pushFact(facts, "tokens", `${m[1]}: ${m[2]!.trim()}`, lineNum, 100);
      }
      for (const m of trimmed.matchAll(/\b([a-z-]+)\s*:\s*(#[\da-f]{3,8}\b|(?:rgba?|hsla?)\([^)]+\))/gi)) {
        if (!m[1]!.startsWith("--")) {
          pushFact(facts, "tokens", `${m[1]}: ${m[2]}`, lineNum, 100);
        }
      }
      if (trimmed.startsWith("@media")) {
        pushFact(facts, "media", trimmed.slice(0, 100), lineNum, 30);
      }
      continue;
    }

    if (/^(?:\/\/|#|\/\*|\*)/.test(trimmed)) continue;

    // Imports / dependencies
    const impMatch = /^\s*import\s+(?:type\s+)?(?:[^"']+\s+from\s+)?["']([^"']+)["']/.exec(raw);
    if (impMatch?.[1]) {
      pushFact(facts, "imports", impMatch[1], lineNum, 60);
    }

    // Environment variable reads
    for (const m of trimmed.matchAll(/(?:process\.env\.|import\.meta\.env\.|os\.Getenv\(\s*["']|os\.environ(?:\.get)?\[?\s*["']?)([A-Z][A-Z0-9_]{1,64})/g)) {
      pushFact(facts, "env", m[1]!, lineNum, 40);
    }

    // Permission / guard clues
    for (const m of trimmed.matchAll(/\b([A-Za-z_]\w*(?:Tenant|Permission|Auth|Authorize|Role|Scope|Policy|Guard)[A-Za-z0-9_]*)\b/g)) {
      pushFact(facts, "permissions", m[1]!, lineNum, 40);
    }

    // Exported / public data models & schemas
    for (const m of trimmed.matchAll(/\b(?:export\s+)?(?:interface|type|class|struct|enum)\s+([A-Z][A-Za-z0-9_]{1,64})\b/g)) {
      pushFact(facts, "models", m[1]!, lineNum, 60);
    }
    for (const m of trimmed.matchAll(/\bCREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+["`']?([A-Za-z_][A-Za-z0-9_]{1,64})/gi)) {
      pushFact(facts, "models", m[1]!, lineNum, 60);
    }

    // Exported symbols / functions / hooks
    for (const m of trimmed.matchAll(/\b(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]{1,64})\b/g)) {
      pushFact(facts, "symbols", m[1]!, lineNum, 60);
    }
    if (isPy) {
      const defM = /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]{1,64})\s*\(/.exec(trimmed);
      if (defM?.[1]) pushFact(facts, "symbols", defM[1], lineNum, 60);
    }
    if (isGo) {
      const fnM = /^func\s+(?:\([^)]+\)\s*)?([A-Za-z_][A-Za-z0-9_]{1,64})\s*\(/.exec(trimmed);
      if (fnM?.[1]) pushFact(facts, "symbols", fnM[1], lineNum, 60);
    }

    // UI components in JSX / templates / exports
    if (/\.(?:[jt]sx|vue|svelte|astro|html)$/i.test(norm)) {
      for (const m of trimmed.matchAll(/<([A-Z][A-Za-z0-9_]{1,64})(?:[\s/>])/g)) {
        pushFact(facts, "components", m[1]!, lineNum, 80);
      }
      for (const m of trimmed.matchAll(/\bexport\s+(?:default\s+)?(?:function|const|class)\s+([A-Z][A-Za-z0-9_]{1,64})\b/g)) {
        pushFact(facts, "components", m[1]!, lineNum, 40);
      }
    }

    // HTTP route hints (JS/Go/Python/Spring)
    if (isJava) {
      const springM = /@(Get|Post|Put|Delete|Patch|Request)Mapping\(\s*["']([^"']+)["']/i.exec(trimmed);
      if (springM) {
        const method = springM[1]!.toUpperCase() === "REQUEST" ? "ANY" : springM[1]!.toUpperCase();
        pushFact(facts, "routes", `${method} ${springM[2]}`, lineNum, 60);
      }
    }
    const routeMatch = /\.(get|post|put|patch|delete|head|options|route|HandleFunc|GET|POST|PUT|PATCH|DELETE)\s*\(\s*r?["'`]([^"'`]{1,120})["'`]/i.exec(trimmed);
    if (routeMatch?.[1] && routeMatch?.[2]) {
      pushFact(facts, "routes", `${routeMatch[1].toUpperCase()} ${routeMatch[2]}`, lineNum, 60);
    }
  }

  if (tabLines > spaceLines && tabLines > 0) {
    pushFact(facts, "style", "tabs", 1, 10);
  } else if (spaceLines > 0) {
    pushFact(facts, "style", "spaces", 1, 10);
  }

  return facts;
}

export interface ProjectSummaryStats {
  stack: string[];
  commands: string[];
  tokens: string[];
  components: string[];
  componentUsages: Array<{ file: string; name: string; line: number }>;
  componentRefs: string[];
  models: string[];
  symbols: string[];
  imports: string[];
  permissions: string[];
  routes: string[];
  env: string[];
  styleConventions: string[];
  testFiles: string[];
  styleFiles: string[];
  pageFiles: string[];
  generatedFiles: string[];
  totalFiles: number;
}

export function detectProjectStack(
  paths: Iterable<string>,
  rootPkgDeps?: Record<string, string>,
  hasSpringBoot = false,
): string[] {
  const stack = new Set<string>();
  let hasReact = false;
  let hasJava = false;
  for (const p of paths) {
    const lower = p.toLowerCase();
    if (lower.endsWith(".ts") || lower.endsWith(".tsx")) stack.add("TypeScript");
    else if (lower.endsWith(".go") || lower === "go.mod") stack.add("Go");
    else if (lower.endsWith(".py") || lower === "pyproject.toml" || lower === "requirements.txt") stack.add("Python");
    else if (lower.endsWith(".rs") || lower === "cargo.toml") stack.add("Rust");
    else if (lower.endsWith(".java") || lower.endsWith("pom.xml")) {
      stack.add("Java");
      hasJava = true;
    } else if (lower.endsWith(".sql")) stack.add("SQL");
    else if (lower.endsWith(".vue")) stack.add("Vue");
    else if (lower.endsWith(".svelte")) stack.add("Svelte");
    if (lower.endsWith(".tsx") || lower.endsWith(".jsx")) hasReact = true;
  }
  if (hasReact) stack.add("React");
  if (hasJava && hasSpringBoot) stack.add("Spring Boot");
  if (rootPkgDeps) {
    for (const dep of Object.keys(rootPkgDeps)) {
      if (dep === "react" || dep === "react-dom") stack.add("React");
      if (dep === "next") stack.add("Next.js");
      if (dep === "vite") stack.add("Vite");
      if (dep === "tailwindcss") stack.add("Tailwind CSS");
      if (dep === "zod") stack.add("Zod");
      if (dep === "express" || dep === "fastify" || dep === "hono") stack.add(dep);
      if (dep === "@modelcontextprotocol/sdk") stack.add("MCP");
    }
  }
  return [...stack].sort();
}

export function summarize(
  files: Readonly<Record<string, { facts: FileFacts }>>,
  rootPkgDeps?: Record<string, string>,
  extra: { hasSpringBoot?: boolean } = {},
): ProjectSummaryStats {
  const filePaths = Object.keys(files);
  const hasPnpm = filePaths.some((p) => p.endsWith("pnpm-lock.yaml"));
  const hasYarn = filePaths.some((p) => p.endsWith("yarn.lock"));
  const tokens = new Set<string>();
  const components = new Set<string>();
  const componentUsages: Array<{ file: string; name: string; line: number }> = [];
  const componentRefs = new Set<string>();
  const models = new Set<string>();
  const symbols = new Set<string>();
  const imports = new Set<string>();
  const permissions = new Set<string>();
  const routes = new Set<string>();
  const env = new Set<string>();
  const commands = new Set<string>();
  const styleConventions = new Set<string>();
  const testFiles: string[] = [];
  const styleFiles: string[] = [];
  const pageFiles: string[] = [];
  const generatedFiles: string[] = [];

  for (const [filePath, entry] of Object.entries(files)) {
    const f = entry.facts ?? {};
    const isLegacy = Boolean(f.legacy?.length);
    const isTest = Boolean(f.tests?.length);
    if (isLegacy) generatedFiles.push(filePath);
    if (isTest) testFiles.push(filePath);
    if (f.styles?.length) styleFiles.push(filePath);
    if (f.pages?.length) pageFiles.push(filePath);

    if (!isLegacy && !isTest && (f.styles?.length || f.pages?.length || (f.components?.length ?? 0) > 0)) {
      componentRefs.add(filePath);
    }

    for (const [s] of (f.style ?? []) as FactEntry[]) styleConventions.add(s);
    for (const [c] of (f.commands ?? []) as FactEntry[]) commands.add(c);
    for (const [s] of (f.scripts ?? []) as FactEntry[]) {
      const runner = hasPnpm ? "pnpm run " : hasYarn ? "yarn " : "npm run ";
      commands.add(runner + s);
    }

    if (isLegacy) continue;

    for (const [v] of (f.tokens ?? []) as FactEntry[]) tokens.add(v);
    for (const [v, ln] of (f.components ?? []) as FactEntry[]) {
      components.add(v);
      if (componentUsages.length < 150) componentUsages.push({ file: filePath, name: v, line: ln });
    }
    for (const [v] of (f.models ?? []) as FactEntry[]) models.add(v);
    for (const [v] of (f.symbols ?? []) as FactEntry[]) symbols.add(v);
    for (const [v] of (f.imports ?? []) as FactEntry[]) imports.add(v);
    for (const [v] of (f.permissions ?? []) as FactEntry[]) permissions.add(v);
    for (const [v] of (f.routes ?? []) as FactEntry[]) routes.add(v);
    for (const [v] of (f.env ?? []) as FactEntry[]) env.add(v);
  }

  return {
    stack: detectProjectStack(filePaths, rootPkgDeps, Boolean(extra.hasSpringBoot)),
    commands: [...commands].sort().slice(0, 60),
    tokens: [...tokens].sort().slice(0, 120),
    components: [...components].sort().slice(0, 120),
    componentUsages,
    componentRefs: [...componentRefs].sort().slice(0, 120),
    models: [...models].sort().slice(0, 120),
    symbols: [...symbols].sort().slice(0, 120),
    imports: [...imports].sort().slice(0, 80),
    permissions: [...permissions].sort().slice(0, 80),
    routes: [...routes].sort().slice(0, 120),
    env: [...env].sort().slice(0, 80),
    styleConventions: [...styleConventions].sort(),
    testFiles: testFiles.sort(),
    styleFiles: styleFiles.sort(),
    pageFiles: pageFiles.sort(),
    generatedFiles: generatedFiles.sort(),
    totalFiles: filePaths.length,
  };
}
