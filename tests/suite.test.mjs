import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { suite, compareSuite } from "../scripts/suite.mjs";

test("100 offline cases cover each category and disjoint holdouts", async () => {
  const result = await suite();
  assert.deepEqual(result.cases.filter(c => !c.ok), []);
  assert.equal(result.passed, 100);
  assert.equal(new Set(result.cases.map(c => c.id)).size, 100);
  const counts = {};
  for (const item of result.cases) counts[item.category] = (counts[item.category] || 0) + 1;
  assert.deepEqual(counts, { understanding:10, backend:15, frontend:15, fullstack:10, debugging:10,
    architecture:10, security:10, memory:8, orchestration:7, evolution:5 });
  const holdout = await suite(["--split","holdout"]);
  assert.equal(holdout.total, 20);
  assert.deepEqual(holdout.cases.map(c => c.id), result.cases.filter(c => c.split === "holdout").map(c => c.id));
  await assert.rejects(() => suite(["--case","unknown"]), /No matching/);
});

test("comparison exposes regressions even when net score is unchanged", async () => {
  const before = await suite(["--category","evolution"]);
  const after = structuredClone(before);
  before.cases[0].ok = false;
  after.cases[1].ok = false;
  assert.deepEqual(compareSuite(before, after), {
    regressions:[after.cases[1].id], improvements:[before.cases[0].id], deltaPoints:0,
  });
  after.cases[1] = after.cases[0];
  assert.throws(() => compareSuite(before, after), /Invalid/);
});

test("baseline files must refer to the same scenarios", async t => {
  const dir = mkdtempSync(join(tmpdir(), "suite-test-"));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const path = join(dir, "baseline.json");
  const selected = ["--case","frontend/theme-token"];
  const baseline = await suite(selected);
  baseline.cases[0].ok = false;
  writeFileSync(path, JSON.stringify(baseline));
  const result = await suite([...selected, "--baseline", path]);
  assert.equal(result.comparison.deltaPoints, 100);
  await assert.rejects(() => suite(["--category", "memory", "--baseline", path]), /same cases/);
});
