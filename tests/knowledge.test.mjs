import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { buildContext, contracts, learn, trace } from "../dist/knowledge/index.js";
import { addMemory, memoryBrief, recall } from "../scripts/memory.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "devloop-knowledge-"));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  return { dir, put(path, text) {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  } };
}

test("zero-match memory stays out of prompts and conflicting rules require supersession", t => {
  const { dir, put } = fixture(t);
  put("src/cart.js", "export const item = 2;");
  const item = addMemory(dir, "Always use the cart formatter", { source: ["src/cart.js"] });
  assert.equal(addMemory(dir, item.text, { source: ["src/cart.js"] }).id, item.id);
  assert.deepEqual(memoryBrief(dir, "渲染按钮", ["."]), []);
  assert.throws(() => addMemory(dir, "Never use the cart formatter"), /Conflicting/);
  put("src/cart.js", "export const item = 4;");
  assert.match(memoryBrief(dir, "cart", ["."])[0].text, /Recheck/);
  assert.ok(!JSON.stringify(memoryBrief(dir, "cart", ["."])).includes(item.text));
  addMemory(dir, "Never use the cart formatter", { replaces: item.id });
  assert.equal(recall(dir).length, 1);
  assert.equal(recall(dir, "", { history: true }).length, 2);
});

test("learning quarantines corrections, deduplicates repeated failures and keeps commands private", t => {
  const { dir, put } = fixture(t);
  const [candidate] = learn(dir, "suggest", "人物关系图需要核对角色权限", { module: "creator" });
  assert.equal(recall(dir).length, 0);
  learn(dir, "approve", candidate.id);
  assert.equal(memoryBrief(dir, "角色权限", ["admin"]).length, 0);
  assert.equal(memoryBrief(dir, "角色权限", ["creator/pages"]).length, 1);
  const check = { ok:false, digest:"a".repeat(64), exitCode:3, output:"private data" };
  put(".agents/state/current-task.json", JSON.stringify({ current:{id:"a",checks:[check,check]} }));
  const [failure] = learn(dir, "mine");
  assert.deepEqual(learn(dir, "mine"), []);
  assert.ok(!JSON.stringify(failure).includes(check.output));
  assert.throws(() => learn(dir, "approve", failure.id), /lesson/);
  learn(dir, "approve", failure.id, { lesson:"Rebuild the cached API types" });
  assert.equal(recall(dir, "cached API").length, 1);
});

test("ranking includes JS call sites and retained references with a bounded payload", async t => {
  const { dir, put } = fixture(t);
  put("src/orders.js", "export function submitRefund() { /* internal-marker-private */ }");
  put("src/pages/View.jsx", "import {submitRefund} from '../orders.js'; export const View = () => <Button onClick={submitRefund} />;");
  put("src/orders.test.js", "import {submitRefund} from './orders.js'; submitRefund();");
  put("unrelated/submitRefund.ts", "export function submitRefund() {}");
  const data = await buildContext(dir, "submitRefund", { maxTokens:1000, scope:["src"] });
  assert.ok(data.files.some((item) => item.path === "src/orders.js"));
  assert.deepEqual(data.peers, ["src/pages/View.jsx"]);
  assert.deepEqual(data.tests, ["src/orders.test.js"]);
  assert.ok(data.estimatedTokens <= 1000 && data.estimatedTokens >= Buffer.byteLength(JSON.stringify(data)));
  assert.doesNotMatch(JSON.stringify(data), /unrelated|internal-marker-private/);
  await assert.rejects(() => buildContext(dir, "refund", { scope:["../"] }));
});

test("contracts connect Go, Python, JS routes to typed clients, and report unmatched methods", async t => {
  const { dir, put } = fixture(t);
  put("routes.go", 'package service\nfunc accept() {r.POST("/api/books/:id", handleBook)}');
  put("server.py", 'app.router.add_get("/api/tags/{id}", get_tags)\n');
  put("app.ts", 'app.get("/api/health", check);');
  put("browser.ts", [
    'client.request<Response>({ method:"POST", path:"/api/books/{id}" })',
    'fetch(`/api/tags/${id}`)',
    'fetch("/api/health", { method:"DELETE" })',
    'fetch("/api/secret?token=private")',
  ].join("\n"));
  const c = contracts(dir);
  assert.ok(c.links.some((e) => e.path === "/api/books/{}" && e.clients.length && e.routes.length));
  assert.ok(c.gaps.some((e) => e.method === "DELETE" && e.missing.includes("server")));
  assert.doesNotMatch(JSON.stringify(c), /token=private/);
  const [tags] = (await trace(dir, "GET /api/tags/:id")).matches;
  assert.equal(tags.clients[0].file, "browser.ts");
  assert.equal(tags.routes[0].handler, "get_tags");
});
