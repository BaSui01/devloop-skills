#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";

const target = resolve(process.argv[2] ?? process.cwd());
const findings = [];

function walk(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else if (/^Dockerfile(?:\..*)?$/i.test(entry.name)) {
      scanDockerfile(full);
    } else if (/\.ya?ml$/i.test(entry.name) && full.replaceAll("\\", "/").includes(".github/workflows/")) {
      scanWorkflow(full);
    }
  }
}

function scanDockerfile(full) {
  const rel = relative(target, full).replaceAll("\\", "/");
  const text = readFileSync(full, "utf8");
  const lines = text.split("\n");
  let hasUser = false;
  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    if (/^\s*FROM\s+[^\s:]+:latest\b/i.test(line)) {
      findings.push({ file: rel, line: lineNo, rule: "unpinned-base-image", message: "Avoid :latest tag in Dockerfile FROM" });
    }
    if (/curl[^\n]*\|\s*(?:sh|bash)\b/i.test(line)) {
      findings.push({ file: rel, line: lineNo, rule: "piped-remote-script", message: "Avoid curl | sh inside container build" });
    }
    if (/^\s*USER\s+(?!root\b)\S+/i.test(line)) hasUser = true;
  });
  if (!hasUser) {
    findings.push({ file: rel, line: 1, rule: "missing-non-root-user", message: "Dockerfile lacks non-root USER instruction" });
  }
}

function scanWorkflow(full) {
  const rel = relative(target, full).replaceAll("\\", "/");
  const text = readFileSync(full, "utf8");
  if (!/^\s*permissions:/m.test(text)) {
    findings.push({ file: rel, line: 1, rule: "missing-permissions", message: "Workflow omits explicit least-privilege permissions:" });
  } else if (/permissions:\s*write-all\b/i.test(text)) {
    findings.push({ file: rel, line: 1, rule: "write-all-permissions", message: "Avoid permissions: write-all in GitHub Actions" });
  }
  if (/pull_request_target\b/.test(text) && /github\.event\.pull_request\.head\./.test(text)) {
    findings.push({ file: rel, line: 1, rule: "pwn-request-risk", message: "pull_request_target checks out untrusted PR head ref" });
  }
}

if (statSync(target).isDirectory()) {
  walk(target);
} else if (/^Dockerfile/i.test(basename(target))) {
  scanDockerfile(target);
} else {
  scanWorkflow(target);
}

console.log(JSON.stringify({ target, findingsCount: findings.length, findings }, null, 2));
process.exit(findings.length > 0 ? 1 : 0);
