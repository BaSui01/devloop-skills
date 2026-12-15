#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

const target = resolve(process.argv[2] ?? process.cwd());
const strict = process.argv.includes("--strict");

function runGit(args) {
  return execFileSync("git", args, { cwd: target, encoding: "utf8", timeout: 10_000 }).trim();
}

const hotspots = [];
if (existsSync(`${target}/.git`)) {
  let diff = "";
  try {
    diff = runGit(["diff", "--unified=0", "HEAD"]);
  } catch {
    diff = "";
  }
  const files = new Set();
  let currentFile = "";
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6);
      files.add(currentFile);
      if (/(?:auth|tenant|permission|migration|\.sql$|package-lock\.json|lock|payment|ledger)/i.test(currentFile)) {
        hotspots.push({ file: currentFile, risk: "high-sensitivity-path", detail: "Touches auth, tenant, payment, lockfile, or migration surface" });
      }
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      if (/catch\s*(?:\([^)]*\))?\s*\{\s*\}|\bTODO\b|\bFIXME\b|console\.log\(/.test(line)) {
        hotspots.push({ file: currentFile || "unknown", risk: "added-hygiene-risk", detail: line.slice(1).trim().slice(0, 120) });
      }
    }
  }
  console.log(JSON.stringify({ target, changedFiles: [...files], hotspotsCount: hotspots.length, hotspots }, null, 2));
} else {
  console.log(JSON.stringify({ target, changedFiles: [], hotspotsCount: 0, hotspots: [], note: "Not a git repository" }, null, 2));
}

process.exit(strict && hotspots.length > 0 ? 1 : 0);
