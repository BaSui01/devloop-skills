// Minimal SKILL.md frontmatter helpers shared by the validator and installer.
// Supports plain, quoted and YAML block-scalar (| or >) descriptions, which
// upstream skills such as GoogleChrome/modern-web-guidance use verbatim, as well
// as agentskills.io optional fields (license, compatibility, metadata, allowed-tools).

export function splitFrontmatter(text) {
  const clean = text.replace(/\r\n/g, "\n");
  if (!clean.startsWith("---\n")) return null;
  const end = clean.indexOf("\n---", 4);
  if (end === -1) return null;
  return { frontmatter: clean.slice(4, end), body: clean.slice(end + 4) };
}

export function readField(frontmatter, key) {
  const lines = frontmatter.split("\n");
  const index = lines.findIndex((line) => line.startsWith(key + ":"));
  if (index === -1) return { raw: "", value: "" };
  const raw = lines[index].slice(key.length + 1).trim();
  if (!/^[|>][+-]?$/.test(raw)) {
    return { raw, value: raw.replace(/^["']|["']$/g, "") };
  }
  const block = [];
  for (const line of lines.slice(index + 1)) {
    if (line.trim() && !/^\s/.test(line)) break;
    block.push(line.trim());
  }
  while (block.length && !block.at(-1)) block.pop();
  const value = raw.startsWith(">") ? block.join(" ").replace(/\s+/g, " ") : block.join("\n");
  return { raw, value: value.trim() };
}

// One-line form for listings and ranking.
export function readDescription(text) {
  const parts = splitFrontmatter(text);
  if (!parts) return "";
  return readField(parts.frontmatter, "description").value.replace(/\s+/g, " ").trim();
}

// Parse allowed-tools in either agentskills.io space-delimited format or YAML list format.
export function readAllowedTools(text) {
  const parts = splitFrontmatter(text);
  if (!parts) return [];
  const lines = parts.frontmatter.split("\n");
  const index = lines.findIndex((line) => line.startsWith("allowed-tools:"));
  if (index === -1) return [];
  const inline = lines[index].slice("allowed-tools:".length).trim();
  if (inline) {
    return inline
      .replace(/^["'\[]|["'\]]$/g, "")
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  const tools = [];
  for (const line of lines.slice(index + 1)) {
    if (!line.trim()) continue;
    if (/^[A-Za-z0-9_-]+:/.test(line)) break;
    const m = /^\s*-\s+(.+)$/.exec(line);
    if (m) tools.push(m[1].trim().replace(/^["']|["']$/g, ""));
  }
  return tools;
}
