import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { openCodeGraph } from "../dist/codegraph.js";
import { analyzeProject, inspectContext } from "../dist/context/project-context.js";
import { runGraph } from "../dist/graph/cli.js";
import { GraphQueries } from "../dist/storage/graph-queries.js";
import { openReadOnlyCodeDbIfReady } from "../dist/storage/store.js";

function fixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), "devloop 图谱 "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  return root;
}

test("typed aliases, reexports, JSX, cycles and live tests resolve without loading project code", async (t) => {
  const dir = fixture(t, {
    "tsconfig.json": '{"compilerOptions":{"paths":{"@/*":["src/*"]}}}',
    "src/lib.ts": 'import "./view"; export interface Order { id:number }; export function format(order:Order) {return order.id}',
    "src/index.ts": 'export {format, Order} from "./lib";',
    "src/view.tsx": 'import {format as label, type Order} from "@/index";\nexport const View = (order:Order) => <b>{label(order)}</b>',
    "src/app.tsx": 'import {View} from "./view"; export const App = () => <View id={2}/>;',
    "spec/app.test.ts": 'import {App} from "../src/app"; App();',
    "unrelated.ts": 'export function format() { return 1; }',
    "private.ts": "export const Private = 5",
    ".devloopignore": "private.ts",
    "package.json": '{"scripts":{"prepare":"touch unsafe"}}',
    "must-not-execute.js": "throw new Error('unexpected execution');",
  });

  // Read-only probe before sync must not create `.agents`
  assert.equal(openReadOnlyCodeDbIfReady(dir), null);
  assert.ok(!existsSync(join(dir, ".agents")));

  const reader = openCodeGraph(dir);
  const syncRes = await reader.sync();
  analyzeProject(dir);
  assert.equal(syncRes.fingerprint, inspectContext(dir).fingerprint);
  assert.ok(!existsSync(join(dir, ".agents", "state", "graph.json")));

  const ro = openReadOnlyCodeDbIfReady(dir);
  assert.ok(ro);
  try {
    const queries = new GraphQueries(ro.db);
    assert.equal(queries.getFile("private.ts"), null);
    const edges = queries.getCrossFileEdgeRecords(["calls", "references", "exports", "instantiates", "imports"]);
    assert.ok(edges.some((e) => e.kind === "references" && e.symbol === "Order" && e.from === "src/view.tsx"));
    assert.ok(queries.getExportedSymbolSummaries().some((s) => s.kind === "interface" && s.name === "Order"));
    assert.ok(edges.some((e) => (e.kind === "calls" || e.kind === "instantiates") && e.symbol === "View" && e.caller === "App"));
    assert.ok(edges.some((e) => e.kind === "exports" && e.from === "src/index.ts"));
  } finally {
    ro.close();
  }

  const report = (await reader.impact("src/lib.ts")).report;
  assert.deepEqual(report.tests, ["spec/app.test.ts"]);
  assert.ok(report.callers.some((call) => call.name === "View" && call.lines.includes(2)));
  assert.ok(!report.affectedFiles.includes("src/lib.ts"));
  assert.deepEqual((await reader.impact("unrelated.ts")).report.affectedFiles, []);
});

test("deleted module retains prior consumers until the next snapshot", async (t) => {
  const dir = fixture(t, { "lib.js": "export const f = () => 1;", "index.js": 'import {f} from "./lib"; f()' });
  const reader = openCodeGraph(dir);
  await reader.sync();
  rmSync(join(dir, "lib.js"));
  const result = await runGraph(["impact", "lib.js", "--project", dir, "--json"]);
  assert.equal(result.exists, false);
  assert.equal(result.driftStatus, "missing");
  assert.deepEqual(result.directFiles, ["index.js"]);
  await assert.rejects(() => reader.impact("../outside"), /relative/);
});

test("Go WASM AST locates package calls and receiver methods across files", async (t) => {
  const dir = fixture(t, {
    "go.mod": "module example.org/shop\ngo 1.20\n",
    "model/item.go": "package model\ntype Order struct{}\nfunc (o Order) Label() string{return \"order\"}",
    "model/create.go": "package model\nfunc New() Order {return Order{}}",
    "app/main.go": 'package main\nimport alias "example.org/shop/model"\nfunc main(){v:=alias.New(); v.Label()}',
    "model/item_test.go": "package model\nfunc TestLabel(){v:=New();v.Label()}",
  });
  const reader = openCodeGraph(dir);
  const syncRes = await reader.sync();
  assert.deepEqual(syncRes.warnings, []);
  const ro = openReadOnlyCodeDbIfReady(dir);
  try {
    const edges = new GraphQueries(ro.db).getCrossFileEdgeRecords(["calls"]);
    assert.ok(edges.some((e) => e.from === "app/main.go" && e.symbol === "Label" && e.to === "model/item.go"));
  } finally {
    ro.close();
  }
  assert.deepEqual((await reader.impact("model/create.go")).report.tests, ["model/item_test.go"]);
});

test("Python WASM AST traces imports and aliases while respecting parameter shadowing", async (t) => {
  const dir = fixture(t, {
    "app/orders.py": "def number(): return 42\n",
    "app/labels.py": "from .orders import number as get_id\ndef render(): return get_id()\ndef shadow(get_id): return get_id()",
    "test_orders.py": "import app.labels as mod\nmod.render()",
  });
  const reader = openCodeGraph(dir);
  const syncRes = await reader.sync();
  assert.deepEqual(syncRes.warnings, []);
  const report = (await reader.impact("app/orders.py")).report;
  assert.deepEqual(report.tests, ["test_orders.py"]);
  assert.deepEqual(report.callers.map((edge) => edge.name), ["render"]);
});
