#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const target = resolve(process.argv[2] ?? process.cwd());
const findings = [];

function walk(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else if (entry.name === "SKILL.md") {
      scanSkill(full);
    } else if (/\.(?:ts|mts|js|mjs)$/.test(entry.name)) {
      scanMcpSource(full);
    }
  }
}

function scanSkill(full) {
  const rel = relative(target, full).replaceAll("\\", "/");
  const text = readFileSync(full, "utf8").replaceAll("\r\n", "\n");
  const lines = text.split("\n");
  if (lines.length > 500) {
    findings.push({ file: rel, line: 501, rule: "oversized-skill", message: "SKILL.md exceeds 500 lines; offload sections to references/" });
  }
  const fm = /^---\n([\s\S]+?)\n---/.exec(text)?.[1] ?? "";
  if (!/^description:/m.test(fm)) {
    findings.push({ file: rel, line: 1, rule: "missing-description", message: "SKILL.md frontmatter missing description" });
  }
}

function scanMcpSource(full) {
  const rel = relative(target, full).replaceAll("\\", "/");
  const text = readFileSync(full, "utf8");
  if (!/(?:CallToolRequestSchema|server\.tool\(|registerTool|McpServer)/.test(text)) return;

  const lines = text.split("\n");
  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    if (/\bconsole\.log\s*\(/.test(line)) {
      findings.push({ file: rel, line: lineNo, rule: "stdio-stdout-pollution", message: "console.log in MCP server file can corrupt JSON-RPC stdout framing" });
    }
  });
}

if (statSync(target).isDirectory()) {
  walk(target);
} else if (target.endsWith("SKILL.md")) {
  scanSkill(target);
} else {
  scanMcpSource(target);
}

console.log(JSON.stringify({ target, findingsCount: findings.length, findings }, null, 2));
process.exit(findings.length > 0 ? 1 : 0);
