#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const target = resolve(process.argv[2] ?? process.cwd());
const findings = [];

function walk(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if ([".venv", "venv", "__pycache__", ".pytest_cache", ".git", "node_modules"].includes(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else if (/\.py$/.test(entry.name)) {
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
    if (/^\s*except\s*:\s*$/.test(line)) {
      findings.push({ file: rel, line: lineNo, rule: "bare-except", message: "Bare except catches SystemExit/KeyboardInterrupt" });
    }
    if (/^\s*except\s+Exception(?:\s+as\s+\w+)?\s*:\s*(?:#.*)?$/.test(line) && /^\s*pass\s*$/.test(lines[idx + 1] ?? "")) {
      findings.push({ file: rel, line: lineNo, rule: "swallowed-exception", message: "except Exception followed by pass swallows failures" });
    }
    if (/\bshell\s*=\s*True\b|\bos\.system\s*\(/.test(line)) {
      findings.push({ file: rel, line: lineNo, rule: "unsafe-shell", message: "shell=True or os.system exposes command injection" });
    }
    if (/^\s*(?:async\s+)?def\s+\w+\s*\([^)]*=\s*(?:\[\]|\{\})\b/.test(line)) {
      findings.push({ file: rel, line: lineNo, rule: "mutable-default", message: "Mutable default argument ([], {}) shares state across calls" });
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
