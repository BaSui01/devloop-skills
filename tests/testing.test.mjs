import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateTest, runSelectedTests, testPlan } from "../dist/testing.js";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "devloop-testing-"));
  t.after(() => rmSync(dir, { recursive:true, force:true }));
  const write = (file, text) => writeFileSync(join(dir, file), text);
  write("format.mjs", "export const label = (value) => String(value)");
  write("cases.json", JSON.stringify({
    module: "format.mjs", export: "label", cases: [{name:"pads values",args:[7],expected:"007"}],
  }));
  return { dir, write };
}

test("generate requires input expectations, selects real coverage, records red then green", async t => {
  const {dir, write} = fixture(t);
  const {file} = generateTest(dir, "cases.json");
  assert.throws(() => generateTest(dir, "cases.json"), /EEXIST/);
  assert.deepEqual((await testPlan(dir, ["format.mjs"])).tests, [file]);
  const red = await runSelectedTests(dir, ["format.mjs"], false);
  assert.equal(red.status, "FAILED", JSON.stringify(red.checks));
  write("format.mjs", 'export const label = (value) => String(value).padStart(3,"0")');
  const green = await runSelectedTests(dir, ["format.mjs"], false);
  assert.equal(green.status, "PASSED", JSON.stringify(green.checks));
  assert.equal(green.recovered, true);
  assert.equal(JSON.parse(readFileSync(join(dir, ".agents/state/regression.json"))).previous.status, "FAILED");
});

test("empty coverage, unsupported checks and unsafe output cannot report success", async t => {
  const {dir, write} = fixture(t);
  assert.equal((await runSelectedTests(dir, ["format.mjs"], false)).status, "NOT_VERIFIED");
  assert.throws(() => generateTest(dir, "cases.json", "../outside.test.mjs"), /relative/);
  write("cases.json", '{"module":"format.mjs","export":"label","cases":[{"name":"no expectation","args":[0]}]}');
  assert.throws(() => generateTest(dir, "cases.json"), /expected or throws/);
  write("format.test.ts", "import { label } from './format.mjs'; label(7);");
  assert.equal((await runSelectedTests(dir, [], true)).status, "NOT_VERIFIED");
});
