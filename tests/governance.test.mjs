import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { businessGraph, debt, verifyEvents } from "../scripts/governance.mjs";
import { saveData } from "../scripts/project-files.mjs";

const machine = {
  id: "order", initial: "draft", states: ["draft", "approved"],
  transitions: [{ from: "draft", to: "approved", action: "approve", role: "manager" }],
  invariants: [{ id: "scope", field: "owner", sameAs: "tenant" },
    { id: "budget", state: "approved", field: "balance", min: 0 }],
};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "devloop-policy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  saveData(dir, ".agents/rules/governance.json", { machines: [machine] });
  return dir;
}

test("rejected events do not advance state and facts stay private", t => {
  const root = fixture(t);
  const valid = { machine: "order", instance: "x", ...machine.transitions[0],
    facts: { owner: "sensitive", tenant: "sensitive", balance: 0 } };
  saveData(root, "events.json", [{ ...valid, role: "other" },
    { ...valid, facts: { owner: "a", tenant: "b", balance: -1 } }, { ...valid, facts: {} },
    valid, valid, { ...valid, instance: "y" }]);
  const report = verifyEvents(root, "events.json");
  assert.deepEqual(report.failures.map(f => [f.event, ...f.failed]), [[1, "transition-denied"],
    [2, "invariant:scope", "invariant:budget"], [3, "invariant:scope", "invariant:budget"], [5, "stale-state"]]);
  assert.ok(!JSON.stringify(report).includes("sensitive"));
  saveData(root, "events.json", [valid]);
  assert.ok(verifyEvents(root, "events.json").ok);
  assert.throws(() => verifyEvents(root, "../events.json"));
});

test("scan evidence is distinct from explicit policy and ambiguous policies fail", t => {
  const root = fixture(t);
  writeFileSync(join(root, "app.ts"), 'class Order {}\nconst state = "blocked";');
  const g = businessGraph(root);
  assert.ok(g.edges.some(e => e.origin === "scan" && e.line === 2));
  assert.ok(g.edges.some(e => e.relation === "approve" && e.role === "manager"));
  saveData(root, ".agents/rules/governance.json", { machines: [{ ...machine, transitions: machine.transitions.concat(machine.transitions) }] });
  assert.throws(() => businessGraph(root), /ambiguous/);
});

test("debt ranks forbidden dependencies and tracks resolved findings against deep samples", async t => {
  const root = fixture(t);
  writeFileSync(join(root, "db.ts"), "export const db = 1;");
  writeFileSync(join(root, "ui.ts"), 'import { db } from "./db"; console.log(db);');
  saveData(root, ".agents/rules/audit.json", { forbiddenImports: [{ from: "ui.ts", to: "db.ts" }] });
  const first = await debt(root, { record: true });
  assert.equal(first.priority[0].path, "ui.ts");
  assert.equal(first.priority[0].changes, null);
  assert.equal(first.delta, null);
  writeFileSync(join(root, "ui.ts"), "export const ui = 2;");
  const next = await debt(root);
  assert.equal(next.delta["module-boundary"], -1);
  assert.equal(next.history.length, 1);
});
