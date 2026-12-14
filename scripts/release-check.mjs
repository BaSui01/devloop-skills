#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..");

const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
const plugin = JSON.parse(readFileSync(join(repoRoot, "plugin.json"), "utf8"));
const codexPlugin = JSON.parse(readFileSync(join(repoRoot, ".codex-plugin", "plugin.json"), "utf8"));
const snowAppPlugin = JSON.parse(readFileSync(join(repoRoot, "templates", "snow-app", "plugin.json"), "utf8"));
const changelog = readFileSync(join(repoRoot, "CHANGELOG.md"), "utf8");

for (const [name, manifest] of [
  ["plugin.json", plugin],
  [".codex-plugin/plugin.json", codexPlugin],
  ["templates/snow-app/plugin.json", snowAppPlugin],
]) {
  if (pkg.version !== manifest.version) {
    console.error(`Version mismatch: package.json=${pkg.version}, ${name}=${manifest.version}`);
    process.exit(1);
  }
}

if (!changelog.includes(`## [${pkg.version}]`)) {
  console.error(`CHANGELOG.md missing section "## [${pkg.version}]"`);
  process.exit(1);
}

const checks = [
  ["validate", [process.execPath, [join(repoRoot, "bin", "cli.mjs"), "validate"]]],
  ["verify-notes", [process.execPath, [join(repoRoot, "scripts", "verify-notes.mjs"), repoRoot]]],
  ["tests", [process.execPath, ["--test"]]],
  ["npm-pack", process.env.npm_execpath ? [process.execPath, [process.env.npm_execpath, "pack", "--dry-run"]] : ["npm", ["pack", "--dry-run"]]],
];

for (const [label, [cmd, args]] of checks) {
  console.log(`\n==> ${label}`);
  const res = spawnSync(cmd, args, { cwd: repoRoot, stdio: "inherit" });
  if (res.status !== 0) {
    console.error(`Release check failed at "${label}"`);
    process.exit(res.status ?? 1);
  }
}

console.log(`\nRelease check OK for v${pkg.version}`);
