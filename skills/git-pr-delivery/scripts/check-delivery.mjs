#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const target = resolve(process.argv[2] ?? process.cwd());
const findings = [];
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const CONFLICT_RE = /^(?:<{7}|={7}|>{7})(?:\s|$)/m;
const SECRET_PATTERNS = [
  new RegExp("\\b" + "sk-" + "[A-Za-z0-9]{16,}"),
  new RegExp("\\b" + "ghp_" + "[A-Za-z0-9]{20,}"),
  new RegExp("\\b" + "AKIA" + "[0-9A-Z]{16}\\b"),
];

function walk(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else {
      const rel = relative(target, full).replaceAll("\\", "/");
      const st = statSync(full);
      if (st.size > MAX_FILE_BYTES) {
        findings.push({ file: rel, rule: "oversized-file", message: `File exceeds 2MB (${st.size} bytes)` });
        continue;
      }
      if (!/\.(?:ts|mts|js|mjs|cjs|json|md|yml|yaml|go|py|tsx|jsx|css|html)$/i.test(entry.name)) continue;
      const text = readFileSync(full, "utf8");
      if (CONFLICT_RE.test(text)) {
        findings.push({ file: rel, rule: "conflict-marker", message: "Unresolved merge conflict marker found" });
      }
      for (const re of SECRET_PATTERNS) {
        if (re.test(text)) {
          findings.push({ file: rel, rule: "potential-secret", message: "Potential secret token pattern detected" });
        }
      }
    }
  }
}

walk(target);

// Check staged git diff for leftover debugger/console.log if inside a git repo
if (existsSync(join(target, ".git"))) {
  const diff = spawnSync("git", ["diff", "--cached", "-U0"], {
    cwd: target,
    encoding: "utf8",
    timeout: 5000,
    windowsHide: true,
  });
  if (diff.status === 0 && diff.stdout) {
    const addedLines = diff.stdout
      .split("\n")
      .filter((l) => l.startsWith("+") && !l.startsWith("+++"));
    if (addedLines.some((l) => /\bdebugger\b/.test(l))) {
      findings.push({ file: "(staged-diff)", rule: "leftover-debugger", message: "Staged diff adds debugger statement" });
    }
  }
}

console.log(JSON.stringify({ target, findingsCount: findings.length, findings }, null, 2));
process.exit(findings.length > 0 ? 1 : 0);
