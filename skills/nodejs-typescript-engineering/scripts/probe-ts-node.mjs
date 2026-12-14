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
    } else if (/\.(?:ts|mts|js|mjs)$/.test(entry.name)) {
      scanFile(full);
    }
  }
}

function scanFile(full) {
  const rel = relative(target, full).replaceAll("\\", "/");
  const text = readFileSync(full, "utf8");
  const lines = text.split("\n");

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}/.test(line)) {
      findings.push({ file: rel, line: lineNo, rule: "empty-catch", message: "Empty catch block swallows errors" });
    }
    if (/\b(?:exec|execSync)\s*\(\s*`[^`]*\$\{/.test(line)) {
      findings.push({ file: rel, line: lineNo, rule: "shell-interpolation", message: "Template interpolation in exec/execSync" });
    }
    if (/from\s+["']\.{1,2}\/[^"']+\.ts["']/.test(line)) {
      findings.push({ file: rel, line: lineNo, rule: "ts-import-specifier", message: "Relative import ends with .ts instead of .js" });
    }
  });
}

if (statSync(target).isDirectory()) {
  walk(target);
} else {
  scanFile(target);
}

console.log(JSON.stringify({ target, findingsCount: findings.length, findings }, null, 2));
process.exit(findings.length > 0 ? 1 : 0);
