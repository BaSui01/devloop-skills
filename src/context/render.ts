import type { ProjectSummaryStats } from "./evidence.js";

export const CONTEXT_MARKER_START = "<!-- devloop:context:start -->";
export const CONTEXT_MARKER_END = "<!-- devloop:context:end -->";

export function validateContextMarkers(relPath: string, content: string): {
  hasStart: boolean;
  hasEnd: boolean;
  malformed: boolean;
} {
  const startIdx = content.indexOf(CONTEXT_MARKER_START);
  const endIdx = content.indexOf(CONTEXT_MARKER_END);
  const hasStart = startIdx >= 0;
  const hasEnd = endIdx >= 0;
  const malformed = (hasStart !== hasEnd) || (hasStart && hasEnd && endIdx <= startIdx);
  if (malformed) {
    void relPath;
  }
  return { hasStart, hasEnd, malformed };
}

/**
 * Merge generated auto-context block into a markdown document while strictly
 * preserving human-authored notes and rejecting half-broken markers.
 */
export function mergeGeneratedSection(
  existing: string | null,
  generatedSection: string,
  headerTitle: string,
  options: { relPath?: string; preserveUnmarkedHumanFile?: boolean } = {},
): string {
  const block = `${CONTEXT_MARKER_START}\n${generatedSection.trim()}\n${CONTEXT_MARKER_END}`;
  if (existing === null) {
    return `# ${headerTitle}\n\n${block}\n`;
  }
  const { hasStart, hasEnd, malformed } = validateContextMarkers(options.relPath ?? headerTitle, existing);
  if (malformed) {
    throw new Error(`Malformed project context markers in ${options.relPath ?? headerTitle}`);
  }
  if (!hasStart && !hasEnd) {
    if (options.preserveUnmarkedHumanFile) {
      return existing;
    }
    return `${existing.trimEnd()}\n\n${block}\n`;
  }
  const startIdx = existing.indexOf(CONTEXT_MARKER_START);
  const endIdx = existing.indexOf(CONTEXT_MARKER_END);
  const before = existing.slice(0, startIdx).trimEnd();
  const after = existing.slice(endIdx + CONTEXT_MARKER_END.length).trimStart();
  return `${before}\n\n${block}${after ? `\n\n${after}` : "\n"}`;
}

export function renderProjectGuide(summary: ProjectSummaryStats, fingerprint: string): string {
  const lines = [
    `## Project Guide`,
    `- **Stack**: ${summary.stack.length ? summary.stack.join(", ") : "Unknown"}`,
    `- **Indexed Sources**: ${summary.totalFiles} (tests: ${summary.testFiles.length}, styles: ${summary.styleFiles.length}, generated/legacy: ${summary.generatedFiles.length})`,
    `- **Fingerprint**: \`${fingerprint.slice(0, 16)}\``,
  ];
  if (summary.commands.length > 0) {
    lines.push("", `### Available Commands`, ...summary.commands.map((c) => `- \`${c}\``));
  }
  if (summary.env.length > 0) {
    lines.push("", `### Environment Variables`, ...summary.env.slice(0, 25).map((e) => `- \`${e}\``));
  }
  return lines.join("\n");
}

export function renderDesignSystem(summary: ProjectSummaryStats): string {
  const lines = [`## Design System`];
  if (summary.tokens.length > 0) {
    lines.push("", `### Tokens (${summary.tokens.length})`, ...summary.tokens.slice(0, 60).map((t) => `- \`${t}\``));
  }
  if (summary.componentUsages.length > 0) {
    lines.push(
      "",
      `### Components (${summary.components.length})`,
      ...summary.componentUsages.slice(0, 80).map((u) => `- ${u.file}: ${u.name} L${u.line}`),
    );
  }
  if (lines.length === 1) lines.push("- No design tokens or UI components detected.");
  return lines.join("\n");
}

export function renderCodingConventions(summary: ProjectSummaryStats): string {
  const lines = [`## Coding Conventions`];
  if (summary.styleConventions.length > 0) {
    lines.push("", `### Style & Formatting`, ...summary.styleConventions.map((s) => `- ${s}`));
  }
  if (summary.symbols.length > 0) {
    lines.push("", `### Notable Symbols (${summary.symbols.length})`, ...summary.symbols.slice(0, 50).map((s) => `- \`${s}\``));
  }
  if (lines.length === 1) lines.push("- Standard repository conventions apply.");
  return lines.join("\n");
}

export function renderArchitectureRules(summary: ProjectSummaryStats, fingerprint: string): string {
  const lines = [
    `## Workspace Architecture`,
    `- **Fingerprint**: \`${fingerprint}\``,
    `- **Total Source Files**: ${summary.totalFiles}`,
  ];
  if (summary.imports.length > 0) {
    lines.push("", `### Key Module Imports`, ...summary.imports.slice(0, 40).map((imp) => `- \`${imp}\``));
  }
  return lines.join("\n");
}

export function renderBusinessDomain(summary: ProjectSummaryStats): string {
  const lines = [`## Business Domain & Permissions`];
  if (summary.permissions.length > 0) {
    lines.push("", `### Permission Guards (${summary.permissions.length})`, ...summary.permissions.slice(0, 50).map((p) => `- \`${p}\``));
  }
  if (summary.models.length > 0) {
    lines.push("", `### Domain Entities`, ...summary.models.slice(0, 40).map((m) => `- \`${m}\``));
  }
  if (lines.length === 1) lines.push("- No explicit permission guards extracted.");
  return lines.join("\n");
}

export function renderApiContracts(summary: ProjectSummaryStats): string {
  const lines = [`## API Contracts & Entrypoints`];
  if (summary.routes.length > 0) {
    lines.push("", `### HTTP Routes`, ...summary.routes.slice(0, 60).map((r) => `- \`${r}\``));
  }
  if (summary.symbols.length > 0) {
    lines.push("", `### Exposed Functions`, ...summary.symbols.slice(0, 40).map((s) => `- \`${s}\``));
  }
  if (lines.length === 1) lines.push("- No routes or handlers extracted.");
  return lines.join("\n");
}

export function renderGlossary(summary: ProjectSummaryStats, fingerprint: string): string {
  const lines = [
    `## Project Glossary`,
    `- **Snapshot**: \`${fingerprint.slice(0, 16)}\``,
  ];
  const entries = [...new Set([...summary.models, ...summary.components, ...summary.symbols])].slice(0, 60);
  if (entries.length > 0) {
    lines.push("", ...entries.map((e) => `- \`${e}\``));
  }
  return lines.join("\n");
}
