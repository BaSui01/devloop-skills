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
    } else if (/\.(?:test|spec)\.(?:ts|mts|js|mjs|tsx|jsx)$/.test(entry.name)) {
      scanTestFile(full);
    }
  }
}

function scanTestFile(full) {
  const rel = relative(target, full).replaceAll("\\", "/");
  const text = readFileSync(full, "utf8");
  const lines = text.split("\n");

  const hasAssertion = /\b(?:assert|expect)\b|\btoBe\b|\btoEqual\b|\bdeepEqual\b|\bstrictEqual\b|\brejects\b|\bthrows\b/.test(text);
  if (/\b(?:test|it)\s*\(/.test(text) && !hasAssertion) {
    findings.push({ file: rel, line: 1, rule: "no-assertions", message: "Test file declares tests without observable assertions" });
  }

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    if (/\b(?:test|it|describe)\.only\b/.test(line)) {
      findings.push({ file: rel, line: lineNo, rule: "focused-test", message: "Remove .only before committing test suite" });
    }
    if (/\bsetTimeout\s*\(/.test(line) && !/abort|controller|timeout/i.test(line)) {
      findings.push({ file: rel, line: lineNo, rule: "sleep-sync", message: "Prefer deterministic boundary/event waits over raw setTimeout" });
    }
  });
}

if (statSync(target).isDirectory()) {
  walk(target);
} else {
  scanTestFile(target);
}

console.log(JSON.stringify({ target, findingsCount: findings.length, findings }, null, 2));
process.exit(findings.length > 0 ? 1 : 0);
