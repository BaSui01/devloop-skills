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
    } else if (/\.(?:tsx|jsx|ts|js)$/.test(entry.name)) {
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
    if (/dangerouslySetInnerHTML\s*=/.test(line) && !/sanitize|purify|dompurify/i.test(text)) {
      findings.push({
        file: rel,
        line: lineNo,
        rule: "unsanitized-html",
        message: "dangerouslySetInnerHTML used without visible sanitization",
      });
    }
    if (/react-hooks\/exhaustive-deps/.test(line)) {
      findings.push({
        file: rel,
        line: lineNo,
        rule: "suppressed-hook-deps",
        message: "exhaustive-deps lint rule suppressed; verify stale closure safety",
      });
    }
    if (/\.map\(\s*\([^,)]+,\s*(idx|index|i)\s*\)\s*=>[^\n]*key=\{\s*\1\s*\}/.test(line)) {
      findings.push({
        file: rel,
        line: lineNo,
        rule: "array-index-key",
        message: "Array index used as React key inside .map(); use stable item identity",
      });
    }
    if (/:\s*any\b|\bas\s+any\b/.test(line) && !/\.test\.|\.spec\./.test(rel)) {
      findings.push({
        file: rel,
        line: lineNo,
        rule: "explicit-any-cast",
        message: "Explicit `any` weakens boundary type safety; narrow from `unknown`",
      });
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
