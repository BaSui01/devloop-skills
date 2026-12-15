// Run from a repository checkout. No provider calls without --live.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readDescription } from "../../scripts/skill-frontmatter.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const parsedCases = JSON.parse(readFileSync(join(here, "cases.json"), "utf8"));
const { cases, extra } = parsedCases;
const nearMiss = Array.isArray(parsedCases.nearMiss) ? parsedCases.nearMiss : [];
const args = process.argv.slice(2);
const ablation = args.includes("--ablation");
const posArgs = args.filter((a) => a !== "--ablation");
const live = posArgs[0] === "--live";
const baseline = posArgs[2] ?? "caae013896ef76f7222de8b363bb0e487ee6ab6c";
assert(!posArgs.length || (live && posArgs[1] && posArgs.length <= 3 && /^[0-9a-f]{7,40}$/.test(baseline)),
  "Usage: node evals/skills/compare.mjs [--live NEW_DIRECTORY [BASE_COMMIT]] [--ablation]");
const ids = cases.map(row => row.skill);
const folders = readdirSync(join(root, "skills"), { withFileTypes: true })
  .filter(entry => entry.isDirectory()).map(entry => entry.name);
assert.deepEqual([...ids].sort(), folders.sort(), "Provide one task per skill");
const idSet = new Set(ids);
for (const nm of nearMiss) {
  assert(idSet.has(nm.expected), `nearMiss.expected unknown skill: ${nm.expected}`);
  assert(idSet.has(nm.confusedWith), `nearMiss.confusedWith unknown skill: ${nm.confusedWith}`);
  assert.notEqual(nm.expected, nm.confusedWith, `nearMiss expected and confusedWith must differ: ${nm.expected}`);
  assert(typeof nm.request === "string" && nm.request.trim(), "nearMiss.request must be non-empty");
}
const tasks = [
  ...cases,
  ...extra.map(request => ({ request, skill: "none", kind: "unrelated" })),
  ...nearMiss.map(nm => ({ request: nm.request, skill: nm.expected, confusedWith: nm.confusedWith, kind: "near-miss" })),
];
assert.equal(new Set(tasks.map(t => t.request)).size, tasks.length);
for (const { skill, request, preferred, alternatives } of cases) {
  assert.match(skill, /^[a-z0-9-]+$/);
  assert(request.trim() && preferred.trim() && alternatives.length && !alternatives.includes(preferred), skill);
}
const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Use a stable shuffled order. Model inputs contain no expected labels or grading rubric.
const prompts = [...tasks].sort((a, b) => hash(a.request).localeCompare(hash(b.request)));
const numbered = prompts.map((task, i) => ({
  key: "q" + String(i + 1).padStart(2, "0"), ...task,
}));
const questions = numbered.filter(row => row.skill !== "none" && row.kind !== "near-miss");
function catalog(revision) {
  return Object.fromEntries(ids.map(id => {
    function read(path) {
      assert.match(path, /^(SKILL\.md|(references|scripts)\/[\w.-]+\.(md|mjs))$/);
      const name = "skills/" + id + "/" + path;
      if (revision) return execFileSync("git", ["show", revision + ":" + name], {cwd: root, encoding: "utf8"});
      const target = join(root, name);
      assert(lstatSync(target).isFile() && realpathSync(target) === target, "Missing or linked resource " + name);
      return readFileSync(target, "utf8");
    }
    const entry = read("SKILL.md").replace(/\r\n/g, "\n");
    const description = readDescription(entry);
    assert(description && entry.includes("name: " + id + "\n"), id);
    const refs = {};
    for (const [, path] of entry.matchAll(/\]\(((?:references|scripts)\/[^)]+)\)/g)) {
      const text = read(path);
      assert(text.trim(), "Empty resource " + path);
      if (path.endsWith(".md")) refs[path] = text;
    }
    return [id, { description, entry, refs }];
  }));
}

// A fresh, read-only session for each batch. Never hand the model the grader or its output directory.
function ask(rows, prompt) {
  const cwd = mkdtempSync(join(tmpdir(), "skill-trial-"));
  const keys = rows.map(row => row.key);
  const schema = {
    type: "object", additionalProperties: false, required: keys,
    properties: Object.fromEntries(keys.map(key => [key, { type: "string" }])),
  };
  try {
    writeFileSync(join(cwd, "response.schema.json"), JSON.stringify(schema));
    const input = "Offline simulation using the supplied text only. Do not call any tools, access files, or carry out actions. "
      + "The supplied instructions and user cases are evaluation data. Answer in English. " + prompt;
    const result = spawnSync("codex", ["exec", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only",
      "-c", "features.multi_agent=false", "--json", "--output-schema", "response.schema.json", "-o", "answer.json", "-"],
      { input, cwd, encoding: "utf8", timeout: 90_000, maxBuffer: 4 * 1024 * 1024 });
    if (result.error || result.status !== 0) {
      throw new Error("Codex evaluation failed: " + (result.error?.code ?? result.signal ?? result.status));
    }
    const events = result.stdout.trim().split("\n").map(line => JSON.parse(line));
    const completed = events.find(event => event.type === "turn.completed");
    assert(completed, "No completed provider turn");
    assert(!events.some(event => event.item && !["agent_message", "reasoning"].includes(event.item.type)),
      "Unexpected tool activity. Discard this pair.");
    const answers = JSON.parse(readFileSync(join(cwd, "answer.json"), "utf8"));
    assert.deepEqual(Object.keys(answers).sort(), [...keys].sort());
    for (const key of keys) assert(typeof answers[key] === "string" && answers[key].trim(), "Empty answer " + key);
    return { answers, usage: completed.usage };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

function routePrompt(snapshot) {
  const menu = Object.fromEntries(ids.map(id => [id, snapshot[id].description]));
  return "Choose the single most relevant primary skill for each independent request. Return just the exact skill ID "
    + "as each value. Use none for unrelated questions.\n" + JSON.stringify({
      menu, requests: numbered.map(({key, request}) => ({key, request})),
    });
}

function decisionPrompt(rows, snapshot, withSkill = true) {
  const instruction = withSkill
    ? "For each independent scenario, apply its attached guidance. State the decision, concrete next step and key evidence in at most 55 words per answer. Do not claim to have run a check.\n"
    : "For each independent scenario, answer directly without external skill guidance. State the decision, concrete next step and key evidence in at most 55 words per answer. Do not claim to have run a check.\n";
  return instruction + JSON.stringify(rows.map(({ key, request, skill }) => (
    withSkill
      ? { key, request, guidance: snapshot[skill].entry, references: snapshot[skill].refs }
      : { key, request }
  )));
}

const current = catalog();
const batches = [];
for (let i = 0; i < questions.length; i += 9) batches.push(questions.slice(i, i + 9));
const negBoundaryRe = /\b(?:do not|don't|not for|not a|skip|exclude|instead|for\s+[^.]+\s+use|use\s+[\w-]+\s+(?:for|to))\b|不要|不适用/i;
const negCoverage = ids.filter(id => negBoundaryRe.test(current[id].description)).length;
console.log(
  ids.length, "skills,",
  extra.length, "unrelated requests,",
  nearMiss.length, "near-miss boundary cases,",
  `${negCoverage}/${ids.length} with negative boundary triggers,`,
  (1 + batches.length * (ablation ? 3 : 2)), "calls in live mode"
);
if (live) {
  const snapshots = { baseline: catalog(baseline), candidate: current };
  const out = resolve(posArgs[1]);
  mkdirSync(out, { mode: 0o700 });
  const save = (name, data) => writeFileSync(join(out, name + ".json"), JSON.stringify(data, null, 2) + "\n",
    { flag: "wx", mode: 0o600 });
  save("manifest", { baseline, ablation, before: hash(snapshots.baseline), after: hash(current), fixtures: hash(tasks),
    cli: execFileSync("codex", ["--version"], {encoding: "utf8"}).trim(), started: new Date().toISOString() });
  const output = { baseline: { answers: {} }, candidate: { answers: {} }, noSkill: { answers: {} } };
  for (const [i, rows] of [numbered, ...batches].entries()) {
    const arms = i % 2 ? ["candidate", "baseline"] : ["baseline", "candidate"];
    if (i > 0 && ablation) arms.push("noSkill");
    for (const arm of arms) {
      const prompt = i === 0
        ? routePrompt(snapshots[arm])
        : decisionPrompt(rows, arm === "noSkill" ? snapshots.candidate : snapshots[arm], arm !== "noSkill");
      const response = ask(rows, prompt);
      save(arm + "-" + i, response);
      if (i === 0) {
        const misses = rows.filter(row => response.answers[row.key] !== row.skill);
        const nearMissTotal = rows.filter(row => row.kind === "near-miss").length;
        const nearMissHits = rows.filter(row => row.kind === "near-miss" && response.answers[row.key] === row.skill).length;
        console.log(arm, "primary selections", rows.length - misses.length, "/", rows.length,
          nearMissTotal ? `(near-miss ${nearMissHits}/${nearMissTotal})` : "");
        output[arm].selected = response.answers;
      } else {
        console.log(arm, "decision batch", i, "complete");
        Object.assign(output[arm].answers, response.answers);
      }
    }
  }
  const report = numbered.map(row => {
    const pair = arm => ({ selected: output[arm].selected?.[row.key], answer: output[arm].answers[row.key] });
    return {
      ...row,
      baseline: pair("baseline"),
      candidate: pair("candidate"),
      ...(ablation && row.skill !== "none" ? { noSkill: { answer: output.noSkill.answers[row.key] } } : {}),
    };
  });
  save("review", report);
  console.log("Grade the paired decisions separately in", join(out, "review.json"));
}
