import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { experiment } from "../scripts/experiments.mjs";

const original = "---\nname: example\ndescription: Example for local tests\n---\nCheck inputs.\n";
const lesson = "Check output too.";
const command = [process.execPath, "-e", 'const changed = require("fs").readFileSync(process.env.DEVLOOP_SKILL_FILE,"utf8").includes("output"); console.log(changed ? 90 : 50)'];
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "experiment-"));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  mkdirSync(join(root, "skills/example"), { recursive:true });
  const skill = join(root, "skills/example/SKILL.md");
  writeFileSync(skill, original);
  const { id } = experiment(root, "propose", "example", { lesson });
  return { root, skill, id, run:(action, options) => experiment(root, action, id, options) };
}

test("paired trials, explicit promotion and exact rollback", t => {
  const { run, skill } = fixture(t);
  assert.ok(run("diff").diff.added.includes(lesson));
  assert.throws(() => run("promote"), /verified/);
  const { evaluation } = run("evaluate", { command });
  assert.equal(evaluation.pairs.length, 2);
  assert.equal(evaluation.baseline, 50);
  assert.equal(evaluation.candidate, 90);
  assert.equal(readFileSync(skill, "utf8"), original);
  run("promote");
  assert.match(readFileSync(skill, "utf8"), /output/);
  run("rollback");
  assert.equal(readFileSync(skill, "utf8"), original);
});

test("case regression blocks higher score and evaluator failure clears old approval", t => {
  const { run } = fixture(t);
  run("evaluate", { command, repeat:1 });
  assert.throws(() => run("evaluate", { command:[process.execPath, "-e", "process.exit(2)"] }), /failed/);
  assert.throws(() => run("promote"), /verified/);
  const regression = command[2].replace("console.log(changed ? 90 : 50)",
    'console.log(JSON.stringify({score:changed?90:50,cases:[{id:"tenant",ok:!changed}]}))');
  const result = run("evaluate", { command:[process.execPath,"-e",regression], repeat:1 });
  assert.equal(result.evaluation.eligible, false);
  assert.throws(() => run("promote"), /verified/);
});

test("local edits survive rollback and edited proposals are rejected", t => {
  const { root, skill, id, run } = fixture(t);
  run("evaluate", { command, repeat:1 });
  run("promote");
  writeFileSync(skill, "personal edit");
  assert.throws(() => run("rollback"), /changed/);
  assert.equal(readFileSync(skill, "utf8"), "personal edit");
  const path = join(root, ".agents/state/experiments", id + ".json");
  const record = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...record, after:"tampered" }));
  assert.throws(() => run("diff"), /modified/);
});
