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
    } else if (/\.sql$/i.test(entry.name)) {
      scanSql(full);
    }
  }
}

function scanSql(full) {
  const rel = relative(target, full).replaceAll("\\", "/");
  const text = readFileSync(full, "utf8");
  const lines = text.split("\n");

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("--")) return;

    if (/\bALTER\s+TABLE\b[^\n]*\bADD\s+(?:COLUMN\s+)?[^\n]*\bNOT\s+NULL\b/i.test(trimmed) && !/\bDEFAULT\b/i.test(trimmed)) {
      findings.push({
        file: rel,
        line: lineNo,
        rule: "not-null-without-default",
        message: "ADD COLUMN ... NOT NULL without DEFAULT can rewrite/lock existing rows; stage nullable + backfill",
      });
    }
    if (/\bCREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(trimmed) && !/\bCONCURRENTLY\b|\bIF\s+NOT\s+EXISTS\b/i.test(trimmed)) {
      findings.push({
        file: rel,
        line: lineNo,
        rule: "blocking-index-build",
        message: "CREATE INDEX without CONCURRENTLY may block concurrent writes on large tables",
      });
    }
    if (/^\s*(?:UPDATE|DELETE\s+FROM)\b/i.test(trimmed) && !/\bWHERE\b/i.test(trimmed) && trimmed.endsWith(";")) {
      findings.push({
        file: rel,
        line: lineNo,
        rule: "unbounded-dml",
        message: "Unbounded UPDATE/DELETE without WHERE clause",
      });
    }
  });
}

if (statSync(target).isDirectory()) {
  walk(target);
} else {
  scanSql(target);
}

console.log(JSON.stringify({ target, findingsCount: findings.length, findings }, null, 2));
process.exit(findings.length > 0 ? 1 : 0);
