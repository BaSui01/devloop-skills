#!/usr/bin/env node
// Upstream (third-party) skills are vendored verbatim. upstream-skills.json
// records where each one comes from, its license and a digest of the copied
// files, so provenance stays visible and accidental local edits are caught.
//
//   node scripts/upstream-skills.mjs check
//   node scripts/upstream-skills.mjs sync [skill-id] [--ref <git-ref>]
//
// `sync` without --ref re-fetches the pinned commit; `--ref main` updates to
// the latest upstream revision and rewrites the pin and digest.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const MANIFEST = "upstream-skills.json";
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function loadManifest(root = repoRoot) {
  const file = join(root, MANIFEST);
  if (!existsSync(file)) return { skills: [] };
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(manifest.skills)) throw new Error(MANIFEST + ": skills must be an array");
  return manifest;
}

export function upstreamSkillIds(root = repoRoot) {
  return loadManifest(root).skills.map((entry) => entry.id);
}

function listFiles(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(path, base) : [relative(base, path).split(sep).join("/")];
  });
}

// Line endings are normalized so Git checkouts with autocrlf hash the same.
export function digestSkill(dir, localFiles = []) {
  const skip = new Set(localFiles);
  const hash = createHash("sha256");
  for (const file of listFiles(dir).filter((f) => !skip.has(f)).sort()) {
    const text = readFileSync(join(dir, file)).toString("utf8").replace(/\r\n/g, "\n");
    hash.update(file + "\0" + createHash("sha256").update(text).digest("hex") + "\n");
  }
  return hash.digest("hex");
}

export function checkUpstream(root = repoRoot) {
  const errors = [];
  for (const entry of loadManifest(root).skills) {
    const dir = join(root, "skills", entry.id);
    for (const key of ["id", "repository", "path", "commit", "license", "licenseFile", "digest"]) {
      if (!entry[key]) errors.push(`${entry.id ?? "?"}: ${MANIFEST} is missing "${key}"`);
    }
    if (!existsSync(join(dir, "SKILL.md"))) {
      errors.push(`${entry.id}: vendored skill directory is missing`);
      continue;
    }
    if (entry.licenseFile && !existsSync(join(root, entry.licenseFile))) {
      errors.push(`${entry.id}: license file ${entry.licenseFile} is missing`);
    }
    if (digestSkill(dir, entry.localFiles) !== entry.digest) {
      errors.push(`${entry.id}: differs from ${entry.repository}@${String(entry.commit).slice(0, 7)}; ` +
        "vendored skills must stay verbatim (run `npm run skills:upstream -- sync " + entry.id + "`)");
    }
  }
  return errors;
}

function git(cwd, ...args) {
  return execFileSync("git", ["-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export function syncSkill(root, entry, ref) {
  const work = mkdtempSync(join(tmpdir(), "devloop-upstream-"));
  try {
    git(work, "init", "-q");
    git(work, "remote", "add", "origin", entry.repository);
    git(work, "fetch", "-q", "--depth", "1", "origin", ref ?? entry.commit);
    git(work, "checkout", "-q", "FETCH_HEAD");
    const commit = git(work, "rev-parse", "HEAD");
    const source = join(work, ...entry.path.split("/"));
    if (!existsSync(join(source, "SKILL.md"))) throw new Error(`${entry.path}/SKILL.md not found upstream`);

    const dest = join(root, "skills", entry.id);
    const kept = (entry.localFiles ?? []).filter((f) => existsSync(join(dest, f)))
      .map((f) => [f, readFileSync(join(dest, f))]);
    rmSync(dest, { recursive: true, force: true });
    cpSync(source, dest, { recursive: true });
    for (const [file, bytes] of kept) {
      mkdirSync(dirname(join(dest, file)), { recursive: true });
      writeFileSync(join(dest, file), bytes);
    }
    const license = join(work, "LICENSE");
    if (existsSync(license)) {
      mkdirSync(dirname(join(root, entry.licenseFile)), { recursive: true });
      cpSync(license, join(root, entry.licenseFile));
    }
    return { ...entry, commit, digest: digestSkill(dest, entry.localFiles) };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function main(argv) {
  const [command = "check", ...rest] = argv;
  if (command === "check") {
    const errors = checkUpstream();
    if (errors.length) {
      console.error(`upstream-skills: ${errors.length} issue(s)`);
      for (const error of errors) console.error("- " + error);
      process.exit(1);
    }
    console.log(`upstream-skills: ${upstreamSkillIds().length} vendored skill(s) match their pinned source`);
    return;
  }
  if (command !== "sync") throw new Error(`Unknown command "${command}". Expected check or sync.`);
  const refIndex = rest.indexOf("--ref");
  const ref = refIndex === -1 ? undefined : rest[refIndex + 1];
  const ids = rest.filter((arg, i) => !arg.startsWith("--") && i !== refIndex + 1);
  const manifest = loadManifest();
  manifest.skills = manifest.skills.map((entry) => {
    if (ids.length && !ids.includes(entry.id)) return entry;
    const next = syncSkill(repoRoot, entry, ref);
    console.log(`${entry.id}: ${entry.repository}@${next.commit.slice(0, 7)} (${next.digest.slice(0, 12)})`);
    return next;
  });
  writeFileSync(join(repoRoot, MANIFEST), JSON.stringify(manifest, null, 2) + "\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
