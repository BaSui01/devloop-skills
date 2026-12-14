import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { analyzeProject } from "../dist/context/project-context.js";
import { health, reviewChanges } from "../dist/health.js";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "devloop-health-"));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  const put = (file, text) => writeFileSync(join(dir, file), text);
  return { dir, put };
}

test("deep audit reports static leads, keeps normal audit unchanged and records bounded counts", async t => {
  const { dir, put } = fixture(t);
  const code = 'export function BillingPanel() { return <section className="billing">Invoice</section>; }';
  put("invoice.jsx", code);
  put("oldPanel.jsx", code);
  put("theme.css", ":root { --brand: #fff; --ink: #FFFFFF; }");
  put("server.js", "app.get('/orders', list);");
  put("client.js", "fetch('/orders', { method: 'POST' });");
  put("service.js", "export function identity(x) {return x;}");
  put("service.test.js", "import {identity} from './service.js'; identity(1);");
  analyzeProject(dir);
  const path = join(dir, ".agents/state/health.json");
  assert.equal((await health(dir)).findings.length, 0);
  assert.equal(existsSync(path), false);
  const report = await health(dir, {deep:true,record:true});
  assert.equal(report.ok,true);
  assert.equal(report.stats.testLinked,1);
  const rules = new Set(report.findings.map((f) => f.rule));
  for (const rule of ["duplicate-component","unused-export","contract-gap","coverage-gap","duplicate-color"]) {
    assert.ok(rules.has(rule),rule);
  }
  assert.ok(!report.findings.some((f) => f.path === "service.js"));
  const previous = JSON.parse(readFileSync(path,"utf8"));
  assert.ok(!JSON.stringify(previous).includes("/orders"));
  previous.samples = Array(100).fill(previous.samples[0]);
  put(".agents/state/health.json",JSON.stringify(previous));
  put("client.js","fetch('/orders');");
  analyzeProject(dir);
  const next = await health(dir,{deep:true,record:true,strict:true});
  assert.equal(next.ok,false);
  assert.equal(next.trend.samples,100);
  assert.equal(next.trend.delta.warnings,-1);
});

test("change review filters warnings down to modified paths", async t => {
  const {dir,put} = fixture(t);
  const git = (...args) => {
    const r=spawnSync("git",["-c","user.name=Fixture","-c","user.email=test@example.com",
      "-c","commit.gpgsign=false",...args],{cwd:dir,encoding:"utf8"});
    assert.equal(r.status,0,r.stderr);
  };
  git("init","-q");
  put("a.js","export const active = 1;");
  put("b.js","export const older = 2;");
  git("add",".");
  git("commit","-qm","initial");
  put("a.js","export const active = 3;");
  analyzeProject(dir);
  const result = await reviewChanges(dir);
  assert.deepEqual(result.changed,["a.js"]);
  assert.ok(result.findings.length > 0);
  assert.ok(result.findings.every((f) => f.path === "a.js"));
});
