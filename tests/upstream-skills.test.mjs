import test from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { checkUpstream, digestSkill, loadManifest, upstreamSkillIds } from "../scripts/upstream-skills.mjs";
import { readDescription } from "../scripts/skill-frontmatter.mjs";
import { readSkillMeta, repoRoot } from "../scripts/sync-skills.mjs";
import { SkillEvolutionEngine } from "../dist/skills-evolution/engine.js";

const validator = join(repoRoot, "scripts", "validate-skills.mjs");

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "devloop-upstream-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const item of ["skills", "licenses", "upstream-skills.json", "README.md", "README.zh-CN.md", "SKILL_SOURCES.md"]) {
    cpSync(join(repoRoot, item), join(root, item), { recursive: true });
  }
  return root;
}

test("modern-web-guidance is vendored verbatim with recorded provenance", () => {
  const entry = loadManifest().skills.find((s) => s.id === "modern-web-guidance");
  assert.ok(entry, "manifest entry");
  assert.equal(entry.repository, "https://github.com/GoogleChrome/modern-web-guidance");
  assert.equal(entry.license, "Apache-2.0");
  assert.match(entry.commit, /^[a-f0-9]{40}$/);
  assert.deepEqual(checkUpstream(), []);
  const skill = readFileSync(join(repoRoot, "skills", "modern-web-guidance", "SKILL.md"), "utf8");
  assert.match(skill, /npx -y modern-web-guidance@latest search/);
  assert.match(readFileSync(join(repoRoot, entry.licenseFile), "utf8"), /Apache License/);
  for (const doc of ["SKILL_SOURCES.md", "THIRD_PARTY_NOTICES.md", "README.md", "README.zh-CN.md"]) {
    assert.match(readFileSync(join(repoRoot, doc), "utf8"), /GoogleChrome\/modern-web-guidance/, doc);
  }
});

test("block-scalar descriptions are read as text, not as the YAML indicator", () => {
  const { description } = readSkillMeta("modern-web-guidance");
  assert.match(description, /^Search tool for modern web development best practices\./);
  assert.ok(!description.includes("\n"));
  assert.equal(readDescription("---\nname: x\ndescription: >\n  one\n  two\n---\n"), "one two");
  assert.equal(readDescription("---\nname: x\ndescription: \"plain\"\n---\n"), "plain");
});

test("validator rejects local edits to a vendored skill and accepts localFiles", (t) => {
  const root = fixture(t);
  const ok = spawnSync(process.execPath, [validator, root], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);

  const entry = loadManifest(root).skills[0];
  writeFileSync(join(root, "skills", entry.id, "agents", "openai.yaml"), "interface: {}\n");
  assert.deepEqual(checkUpstream(root), [], "localFiles are excluded from the digest");

  appendFileSync(join(root, "skills", entry.id, "SKILL.md"), "\nLocal rule.\n");
  const bad = spawnSync(process.execPath, [validator, root], { encoding: "utf8" });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /must stay verbatim/);
});

test("validator requires every skill to have a recorded source", (t) => {
  const root = fixture(t);
  const sources = join(root, "SKILL_SOURCES.md");
  writeFileSync(sources, readFileSync(sources, "utf8").replace("skills/retro/SKILL.md", "skills/retro/"));
  const res = spawnSync(process.execPath, [validator, root], { encoding: "utf8" });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /retro: SKILL_SOURCES\.md does not link skills\/retro\/SKILL\.md/);
});

test("CRLF checkouts hash the same as LF", (t) => {
  const root = fixture(t);
  const entry = loadManifest(root).skills[0];
  const file = join(root, "skills", entry.id, "SKILL.md");
  writeFileSync(file, readFileSync(file, "utf8").replace(/\r?\n/g, "\r\n"));
  assert.equal(digestSkill(join(root, "skills", entry.id), entry.localFiles), entry.digest);
});

test("self-evolution never targets vendored skills", (t) => {
  const root = fixture(t);
  const engine = new SkillEvolutionEngine();
  const ids = engine.listBundledSkillIds(root);
  for (const id of upstreamSkillIds(root)) assert.ok(!ids.includes(id), id);
  assert.ok(ids.includes("retro"));
  const before = readFileSync(join(root, "skills", "modern-web-guidance", "SKILL.md"), "utf8");
  const gate = engine.validateCandidateQuality(root, "modern-web-guidance", before, before + "\nExtra.\n");
  assert.equal(gate.passed, false);
  assert.ok(gate.reasons.some((r) => /vendored verbatim/.test(r)));
});
