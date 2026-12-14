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
    } else if (/\.(?:ts|mts|js|mjs|cjs|tsx|jsx)$/.test(entry.name)) {
      scanSource(full);
    }
  }
}

function scanSource(full) {
  const rel = relative(target, full).replaceAll("\\", "/");
  const lines = readFileSync(full, "utf8").split("\n");
  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    if (/\beval\s*\(|\bnew\s+Function\s*\(/.test(line)) {
      findings.push({ file: rel, line: lineNo, rule: "dynamic-code-eval", message: "Avoid eval() or new Function() on dynamic input" });
    }
    if (/\b(?:SELECT|INSERT|UPDATE|DELETE)\b[^`]*\$\{/.test(line)) {
      findings.push({ file: rel, line: lineNo, rule: "sql-interpolation", message: "Use parameterized SQL queries instead of template interpolation" });
    }
    if (/\bexec(?:Sync)?\s*\(\s*`[^`]*\$\{/.test(line)) {
      findings.push({ file: rel, line: lineNo, rule: "shell-interpolation", message: "Use spawnSync/execFile with argv array instead of shell interpolation" });
    }
  });
}

if (statSync(target).isDirectory()) {
  walk(target);
} else {
  scanSource(target);
}

console.log(JSON.stringify({ target, findingsCount: findings.length, findings }, null, 2));
process.exit(findings.length > 0 ? 1 : 0);
