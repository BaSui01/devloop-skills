#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const target = resolve(process.argv[2] ?? process.cwd());
const findings = [];

function walk(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "target" || entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else if (/\.(?:go|java)$/.test(entry.name)) {
      scanFile(full);
    }
  }
}

function scanFile(full) {
  const rel = relative(target, full).replaceAll("\\", "/");
  const text = readFileSync(full, "utf8");
  const lines = text.split("\n");
  const isGo = full.endsWith(".go");

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    if (isGo) {
      if (/\bfmt\.Sprintf\s*\([^)]*\b(?:SELECT|INSERT|UPDATE|DELETE)\b/i.test(line)) {
        findings.push({ file: rel, line: lineNo, rule: "go-sql-interpolation", message: "SQL built via fmt.Sprintf; use parameterized queries" });
      }
      if (/\.Query(?:Context)?\s*\(/.test(line) && !/Close\(\)/.test(text)) {
        findings.push({ file: rel, line: lineNo, rule: "go-unclosed-rows", message: "Query result may lack defer rows.Close()" });
      }
      if (/\bcontext\.Background\(\)/.test(line) && /(?:Handler|ServeHTTP|Controller)/i.test(text)) {
        findings.push({ file: rel, line: lineNo, rule: "go-detached-request-ctx", message: "context.Background() inside request handler drops caller cancellation" });
      }
    } else {
      if (/@Transactional\b/.test(line) && /\bprivate\s+/.test(lines[idx + 1] ?? "")) {
        findings.push({ file: rel, line: lineNo, rule: "spring-private-transactional", message: "@Transactional on private method is bypassed by Spring proxy" });
      }
      if (/catch\s*\(\s*Exception\b[^)]*\)\s*\{\s*(?:return\s+null\s*;)?\s*\}/.test(line)) {
        findings.push({ file: rel, line: lineNo, rule: "java-swallowed-exception", message: "Empty or null-returning catch(Exception) hides failure" });
      }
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
