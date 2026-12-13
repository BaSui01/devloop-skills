import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { buildGraph, impact, readGraph, runGraph, saveGraph } from "../scripts/graph.mjs";
import { inspectContext } from "../scripts/context.mjs";

function fixture(t, files) {
  const root = mkdtempSync(join(tmpdir(), "devloop 图谱 "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  return root;
}

test("typed aliases, reexports, JSX, cycles and live tests resolve without loading project code", (t) => {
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
  const graph = buildGraph(dir);
  assert.equal(graph.fingerprint, inspectContext(dir).fingerprint);
  assert.ok(!existsSync(join(dir, ".agents")));
  assert.ok(!graph.nodes.some((node) => node.path === "private.ts"));
  assert.ok(graph.edges.some((e) => e.kind === "reference" && e.symbol === "Order" && e.from === "src/view.tsx"));
  assert.ok(graph.symbols.some((s) => s.kind === "type" && s.name === "Order" && s.exported));
  assert.ok(graph.edges.some((e) => e.kind === "call" && e.symbol === "View" && e.caller === "App"));
  assert.ok(graph.edges.some((e) => e.kind === "export" && e.from === "src/index.ts"));
  const report = impact(graph, "src/lib.ts");
  assert.deepEqual(report.tests, ["spec/app.test.ts"]);
  assert.ok(report.callers.some((call) => call.symbol === "format" && call.caller === "View" && call.line === 2));
  assert.ok(!report.affected.includes("src/lib.ts"));
  assert.deepEqual(impact(graph, "unrelated.ts").affected, []);
});

test("deleted module retains prior consumers until the next snapshot", (t) => {
  const dir = fixture(t, { "lib.js": "export const f = () => 1;", "index.js": 'import {f} from "./lib"; f()' });
  const graph = buildGraph(dir);
  saveGraph(dir, graph);
  assert.equal(readGraph(dir).fingerprint, graph.fingerprint);
  rmSync(join(dir, "lib.js"));
  const result = runGraph(["impact", "lib.js", "--project", dir, "--json"]);
  assert.equal(result.deleted, true);
  assert.deepEqual(result.direct, ["index.js"]);
  assert.throws(() => impact(graph, "../outside"), /relative/);
});

test("Go AST locates package calls and receiver methods across files", (t) => {
  if (spawnSync("go", ["version"]).status !== 0) return t.skip("Go CLI unavailable");
  const dir = fixture(t, {
    "go.mod": "module example.org/shop\ngo 1.20\n",
    "model/item.go": "package model\ntype Order struct{}\nfunc (o Order) Label() string{return \"order\"}",
    "model/create.go": "package model\nfunc New() Order {return Order{}}",
    "app/main.go": 'package main\nimport alias "example.org/shop/model"\nfunc main(){v:=alias.New(); v.Label()}',
    "model/item_test.go": "package model\nfunc TestLabel(){v:=New();v.Label()}",
  });
  const graph = buildGraph(dir);
  assert.deepEqual(graph.warnings, []);
  assert.ok(graph.edges.some((e) => e.kind === "call" && e.from === "app/main.go" && e.symbol === "Label" && e.to === "model/item.go"));
  assert.deepEqual(impact(graph, "model/create.go").tests, ["model/item_test.go"]);
});

test("Python AST traces imports and aliases while respecting parameter shadowing", (t) => {
  if (spawnSync(process.platform === "win32" ? "python" : "python3", ["--version"]).status !== 0) return t.skip("Python unavailable");
  const dir = fixture(t, {
    "app/orders.py": "def number(): return 42\n",
    "app/labels.py": "from .orders import number as get_id\ndef render(): return get_id()\ndef shadow(get_id): return get_id()",
    "test_orders.py": "import app.labels as mod\nmod.render()",
  });
  const graph = buildGraph(dir);
  assert.deepEqual(graph.warnings, []);
  const report = impact(graph, "app/orders.py");
  assert.deepEqual(report.tests, ["test_orders.py"]);
  assert.deepEqual(report.callers.map((edge) => edge.caller), ["render"]);
});
