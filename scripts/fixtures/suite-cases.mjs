import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { buildContext, contracts, domain, learn, trace } from "../../dist/knowledge/index.js";
import { designCatalog } from "../../dist/design.js";
import { analyzeProject, inspectContext } from "../../dist/context/project-context.js";
import { openCodeGraph } from "../../dist/codegraph.js";
import { GraphQueries } from "../../dist/storage/graph-queries.js";
import { openReadOnlyCodeDbIfReady } from "../../dist/storage/store.js";
import { audit } from "../audit.mjs";
import { measurementDiff } from "../visual/diff.mjs";
import { routing } from "../team.mjs";
import { addMemory, memoryBrief, recall } from "../memory.mjs";

// Each row gets a fresh project. Checks exercise production analyzers and
// receipt validation, without requiring a hosted model or running user code.
export const cases = [];
function group(category) {
  return (id, files, verify) => cases.push({ id: category + "/" + id, category, files, verify });
}

const understand = group("understanding");
const refund = "export function requestRefund() {}";
const library = { "src/lib.ts": refund };
const usage = { ...library, "order.ts": 'import {requestRefund} from "./src/lib"; requestRefund();' };
const context = (root, options) => buildContext(root, "requestRefund", options);
understand("active-peer", { ...library, "legacy/lib.ts": refund }, async ({ root }) =>
  assert.equal((await context(root)).files[0].path, "src/lib.ts"));
understand("symbol-location", library, async ({ root }) =>
  assert.equal((await context(root)).files[0].reason, "symbol"));
understand("scoped-ranking", usage, async ({ root }) =>
  assert.deepEqual((await context(root, { scope:["src"] })).files.map(f => f.path), ["src/lib.ts"]));
understand("test-discovery", { ...library, "refund.test.ts": usage["order.ts"] }, async ({ root }) =>
  assert.deepEqual((await context(root)).tests, ["refund.test.ts"]));
understand("bounded-response", usage, async ({ root }) => {
  const result = await context(root, { maxTokens: 256 });
  assert.ok(result.truncated && result.estimatedTokens <= 256);
});
understand("ignore-file", { ...usage, ".devloopignore": "order.ts" }, async ({ root }) => {
  await openCodeGraph(root).sync();
  const ro = openReadOnlyCodeDbIfReady(root);
  try {
    const tsFiles = new GraphQueries(ro.db).getAllFiles().map((f) => f.path).filter((p) => p.endsWith(".ts"));
    assert.deepEqual(tsFiles, ["src/lib.ts"]);
  } finally {
    ro.close();
  }
});
understand("manual-policy", { ...library, ".agents/rules/project-guide.md": "Keep team conventions" }, ({ root }) => {
  analyzeProject(root);
  assert.equal(readFileSync(join(root, ".agents/rules/project-guide.md"), "utf8"), "Keep team conventions");
});
understand("dry-preview", library, ({ root }) => {
  assert.ok(analyzeProject(root, { dryRun: true }).planned.length);
  assert.equal(inspectContext(root).ok, false);
});
understand("detect-deletion", library, ({ root }) => {
  analyzeProject(root);
  rmSync(join(root, "src/lib.ts"));
  assert.equal(inspectContext(root).ok, false);
});
understand("unchanged-refresh", usage, ({ root }) => {
  analyzeProject(root);
  assert.deepEqual(analyzeProject(root).written, []);
});

const backend = group("backend");
for (const [id, file, code, method, path, handler] of [
  ["go-prefix", "api.go", 'v := r.Group("/v2")\nv.POST("/orders", Create)', "POST", "/v2/orders", "Create"],
  ["go-handler", "api.go", 'mux.HandleFunc("/status", Health)', "*", "/status", "Health"],
  ["python-decorator", "api.py", '@app.get("/user/<id>")\ndef show(): pass', "GET", "/user/{}", "show"],
  ["python-methods", "api.py", '@app.route("/logout", methods=["DELETE"])\ndef logout(): pass', "DELETE", "/logout", "logout"],
  ["async-router", "api.py", 'app.router.add_get("/jobs", listJobs)', "GET", "/jobs", "listJobs"],
  ["express-param", "api.ts", 'router.patch("/orders/:id", change)', "PATCH", "/orders/{}", "change"],
  ["normalize-slash", "api.js", 'fastify.put("/items/", update)', "PUT", "/items", "update"],
]) backend(id, { [file]: code }, ({ root }) => {
  assert.deepEqual(domain(root).routes.map(r => [r.method, r.path, r.handler]), [[method, path, handler]]);
});
for (const [id, file, code, kind, expected] of [
  ["migration", "db.sql", "CREATE TABLE IF NOT EXISTS invoices (id int);", "schemas", "invoices"],
  ["interface", "dto.ts", "export interface ChargeRequest {}", "schemas", "ChargeRequest"],
  ["state-transition", "flow.ts", 'if (status === "pending") process();', "states", "pending"],
  ["enum-state", "worker.py", "if result == STATUS_DONE: return", "states", "STATUS_DONE"],
  ["transaction", "db.go", "tx.Rollback()", "effects", "Rollback"],
  ["event-publish", "queue.ts", "bus.publishEvent(order)", "effects", "publishEvent"],
  ["idempotency", "charge.ts", "checkIdempotency(request)", "effects", "checkIdempotency"],
]) backend(id, { [file]: code }, ({ root }) =>
  assert.ok(domain(root)[kind].some(c => c.name === expected && c.file === file && c.line === 1)));
backend("exclude-test-routes", { "api.test.ts": 'server.get("/fake", fake)' }, ({ root }) =>
  assert.deepEqual(domain(root).routes, []));

const front = group("frontend");
const component = "export const Panel = () => <section />;";
const page = { "Panel.tsx": component, "pages/View.tsx": 'export const View = () => <Panel title="private-value"/>' };
front("component-owner", page, ({ root }) =>
  assert.equal(designCatalog(root).components[0].definitions[0].file, "Panel.tsx"));
front("prop-privacy", page, ({ root }) => {
  const catalog = designCatalog(root);
  assert.deepEqual(catalog.components[0].usages[0].props, ["title"]);
  assert.doesNotMatch(JSON.stringify(catalog), /private-value/);
});
front("reuse-frequency", { ...page, "Other.jsx": "<><Panel/><Banner/></>" }, ({ root }) =>
  assert.equal(designCatalog(root).components[0].count, 2));
front("legacy-exclusion", { ...page, "legacy/View.tsx": "<OldView/>" }, ({ root }) =>
  assert.deepEqual(designCatalog(root).references, ["pages/View.tsx"]));
for (const [id, jsx, issue] of [
  ["image-description", "<img/>", "image-alt"],
  ["keyboard-action", "<span onClick={activate}/>", "keyboard-activation"],
  ["form-label", "<select/>", "check-accessible-name"],
  ["labelled-textarea", '<textarea aria-labelledby="title"/>'],
  ["accessible-action", '<div role="button" tabIndex={0} onClick={f} onKeyDown={f}/>'],
  ["unknown-props", "<input {...props}/>"],
]) front(id, { "View.tsx": jsx }, ({ root }) =>
  assert.deepEqual(designCatalog(root).accessibility.map(a => a.rule), issue ? [issue] : []));
front("theme-token", { "theme.css": ":root{ --brand: #abceff; }" }, ({ root }) =>
  assert.equal(designCatalog(root).tokens[0].value, "--brand: #abceff"));
front("grid-layout", { "main.css": ".content { display:grid; }" }, ({ root }) =>
  assert.ok(designCatalog(root).layout.some(f => f.value === "display:grid")));
for (const [id, updates, property] of [
  ["mobile-overflow", { overflowX: true }, "overflowX"],
  ["theme-drift", { styles: { color: "red" } }, "styles.color"],
  ["layout-shift", { rect: { x: 25 } }, "rect.x"],
]) front(id, {}, () => {
  const panel = { rect: { x: 5 }, styles: { color: "black" }, overflowX: false };
  assert.deepEqual(measurementDiff({ panel }, { panel: { ...panel, ...updates } }).map(d => d.property), [property]);
});

const full = group("fullstack");
const endpoint = { "api.ts": 'router.get("/orders/:id", readOrder)' };
const client = { "client.ts": 'fetch(`/orders/${id}`)' };
const linked = { ...endpoint, ...client };
const spec = { "openapi.yaml": "paths:\n  /orders/{key}:\n    get:\n      description: Read" };
full("path-parameters", linked, ({ root }) => {
  const result = contracts(root);
  assert.equal(result.links[0].path, "/orders/{}");
  assert.deepEqual(result.gaps, []);
});
full("missing-consumer", endpoint, ({ root }) =>
  assert.deepEqual(contracts(root).gaps[0].missing, ["client"]));
full("missing-provider", client, ({ root }) =>
  assert.deepEqual(contracts(root).gaps[0].missing, ["server"]));
full("wrong-method", { ...endpoint, "client.js": 'fetch("/orders/{key}", {method: "DELETE"})' }, ({ root }) =>
  assert.equal(contracts(root).gaps.length, 2));
full("openapi", { ...linked, ...spec }, ({ root }) =>
  assert.equal(contracts(root).links[0].declarations[0].file, "openapi.yaml"));
full("undocumented-route", { ...linked, ...spec, "extra.ts": 'app.get("/tax", tax)' }, ({ root }) =>
  assert.deepEqual(contracts(root).gaps[0].missing, ["client", "declaration"]));
full("go-sdk", { "api.go": 'r.POST("/charge", handler)', "sdk.ts": 'client.request<Charge>({path:"/charge", method:"POST"})' }, ({ root }) =>
  assert.ok(contracts(root).links.some(link => link.routes.length && link.clients.length)));
full("python-consumer", { ...endpoint, "sdk.py": 'httpx.get("/orders/{oid}")' }, ({ root }) =>
  assert.equal(contracts(root).links[0].clients[0].file, "sdk.py"));
full("trace-handler", linked, async ({ root }) =>
  assert.equal((await trace(root, "GET /orders/{id}")).matches[0].routes[0].handler, "readOrder"));
full("trace-filter", linked, async ({ root }) =>
  assert.deepEqual((await trace(root, "POST /orders/:id")).matches, []));

const debug = group("debugging");
const ok = ["check", "--", process.execPath, "-e", "process.exit(0)"];
const bad = ["check", "--", process.execPath, "-e", "process.exit(7)"];
const failed = (task) => {
  task("start", "Repair", "--budget", "1");
  assert.equal(task(...bad).receipt.exitCode, 7);
};
debug("diagnose-persisted", {}, ({ task }) => {
  failed(task);
  assert.equal(task("resume").task.phase, "diagnose");
});
debug("reason-required", {}, ({ task }) => {
  failed(task);
  assert.throws(() => task("retry"), /reason/);
});
debug("bounded-retries", {}, ({ task }) => {
  failed(task);
  task("retry", "--reason", "Missing type");
  assert.throws(() => task(...bad), /budget exhausted/);
});
debug("repair-rerun", { "verify.cjs": "process.exit(1)" }, ({ task, put }) => {
  const run = () => task("check", "--", process.execPath, "verify.cjs");
  task("start", "Correct response");
  assert.equal(run().ok, false);
  task("retry", "--reason", "Faulty status");
  put("verify.cjs", "process.exit(0)");
  assert.equal(run().task.phase, "verified");
  assert.equal(task("complete").task.phase, "completed");
});
debug("immutable-gate", {}, ({ task }) => {
  task("start", "Regression");
  task("check", "--gate", "old", ...ok.slice(1));
  assert.throws(() => task("check", "--gate", "old", ...bad.slice(1)), /different command/);
});
debug("invalidate-on-drift", library, ({ task, put }) => {
  task("start", "Repair");
  task(...ok);
  put("src/lib.ts", "export {}");
  assert.equal(task("resume").task.phase, "working");
});
debug("criteria-evidence", {}, ({ task }) => {
  task("start", "Repair", "--accept", "No stale rows");
  task(...ok);
  assert.throws(() => task("complete"), /observation/);
});
debug("missing-artifact", {}, ({ task }) => {
  task("start", "Repair", "--require", "report");
  task(...ok);
  assert.throws(() => task("complete"), /artifact/);
});
debug("stale-secondary", {}, ({ task, put }) => {
  task("start", "Repair");
  task("check", "--gate", "integration", ...ok.slice(1));
  put("handler.ts", "export {}");
  assert.deepEqual(task("check", "--gate", "compile", ...ok.slice(1)).stale, ["integration"]);
});
debug("reject-self-modifying-check", {}, ({ task }) => {
  task("start", "Repair");
  const result = task("check", "--", process.execPath, "-e", 'require("fs").writeFileSync("model.js", "changed")');
  assert.ok(!result.ok && result.receipt.exitCode === 0);
});

const arch = group("architecture");
const graph = async (root, target = "src/lib.ts") => (await openCodeGraph(root).impact(target)).report;
arch("consumer", usage, async ({ root }) => assert.deepEqual((await graph(root)).directFiles, ["order.ts"]));
arch("alias", { ...library, "index.ts": 'import {requestRefund as ask} from "./src/lib"; function order(){ ask(); }' }, async ({ root }) =>
  assert.equal((await graph(root)).callers[0].name, "order"));
arch("reexport", { ...library, "index.ts": 'export * from "./src/lib"' }, async ({ root }) => {
  await openCodeGraph(root).sync();
  const ro = openReadOnlyCodeDbIfReady(root);
  try {
    assert.ok(new GraphQueries(ro.db).getCrossFileEdgeRecords(["exports"]).some((e) => e.to === "src/lib.ts"));
  } finally {
    ro.close();
  }
});
arch("reverse-tests", { ...usage, "app.test.ts": 'import "./order";' }, async ({ root }) =>
  assert.deepEqual((await graph(root)).tests, ["app.test.ts"]));
arch("homonym", { ...usage, "copy.ts": refund }, async ({ root }) =>
  assert.deepEqual((await graph(root, "copy.ts")).affectedFiles, []));
arch("type-reference", { "id.ts": "export type ID = string", "dto.ts": 'import type {ID} from "./id"; type Key = ID' }, async ({ root }) => {
  await openCodeGraph(root).sync();
  const ro = openReadOnlyCodeDbIfReady(root);
  try {
    assert.ok(new GraphQueries(ro.db).getCrossFileEdgeRecords(["references"]).some((e) => e.symbol === "ID"));
  } finally {
    ro.close();
  }
});
for (const [id, files, rules] of [
  ["import-cycle", { "a.ts": 'import "./b"', "b.ts": 'import "./a"' }, {}],
  ["module-boundary", usage, { forbiddenImports: [{ from: "order.ts", to: "src" }] }],
  ["dependency-count", { ...usage, "app.ts": 'import "./order"; import "./src/lib"' }, { maxDependencies: 1 }],
  ["legacy-import", { "app.ts": 'import "./legacy/old"', "legacy/old.ts": refund }, {}],
]) arch(id, { ...files, ".agents/rules/audit.json": JSON.stringify(rules) }, async ({ root }) => {
  analyzeProject(root);
  assert.ok((await audit(root)).findings.some(item => item.rule === id));
});

const security = group("security");
security("tenant-evidence", { "auth.ts": "requireTenant(session)" }, ({ root }) =>
  assert.equal(domain(root).permissions[0].name, "requireTenant"));
security("trace-guard", { "api.ts": endpoint["api.ts"] + "\nfunction readOrder(){ checkPermission() }", "other.ts": "otherGuard()" }, async ({ root }) =>
  assert.deepEqual((await trace(root, "/orders/:id")).permissions.map(c => c.name), ["checkPermission"]));
security("ignore-comments", { "api.ts": "// checkPermission()" }, ({ root }) =>
  assert.deepEqual(domain(root).permissions, []));
security("strip-query", { "api.ts": 'fetch("/api/view?token=private")' }, ({ root }) =>
  assert.equal(contracts(root).links[0].path, "/api/view"));
security("no-source-leak", { "src/lib.ts": refund + "/* secret-marker */" }, async ({ root }) =>
  assert.doesNotMatch(JSON.stringify(await context(root)), /secret-marker/));
security("scope-traversal", {}, ({ task }) =>
  assert.throws(() => task("start", "Change", "--scope", "../outside"), /relative/));
security("manual-approval", {}, ({ task }) => {
  task("start", "Change", "--mode", "manual");
  assert.throws(() => task(...ok), /approval/);
});
security("final-review", {}, ({ task }) => {
  task("start", "Change", "--mode", "manual");
  task("approve");
  task(...ok);
  assert.throws(() => task("complete"), /final approval/);
});
security("unverified-completion", {}, ({ task }) => {
  task("start", "Change");
  assert.throws(() => task("complete"), /passing checks/);
});
security("cross-module-replace", {}, ({ root }) => {
  const { id } = addMemory(root, "Use invoice labels", { module: "billing" });
  assert.throws(() => addMemory(root, "Use compact labels", { module: "ui", replaces: id }), /module/);
});

const memory = group("memory");
const rule = "Always use the invoice formatter";
memory("deduplicate", {}, ({ root }) =>
  assert.equal(addMemory(root, rule).id, addMemory(root, rule).id));
memory("conflict", {}, ({ root }) => {
  addMemory(root, rule);
  assert.throws(() => addMemory(root, "Never use the invoice formatter"), /Conflicting/);
});
memory("supersede", {}, ({ root }) => {
  const old = addMemory(root, rule);
  const next = addMemory(root, "Never use the invoice formatter", { replaces: old.id });
  assert.deepEqual(recall(root).map(e => e.id), [next.id]);
  assert.equal(recall(root, "", { history:true }).length, 2);
});
memory("recheck-drift", library, ({ root, put }) => {
  addMemory(root, rule, { source:["src/lib.ts"] });
  put("src/lib.ts", "export {}");
  assert.match(memoryBrief(root, "invoice", ["."])[0].text, /Recheck/);
});
memory("module-isolation", {}, ({ root }) => {
  addMemory(root, rule, { module:"sales" });
  assert.deepEqual(memoryBrief(root, "invoice", ["salesforce"]), []);
});
memory("recall-chinese", {}, ({ root }) => {
  addMemory(root, "人物关系图需要核对角色权限");
  assert.equal(memoryBrief(root, "角色权限", ["."]).length, 1);
});
memory("irrelevant-exclusion", {}, ({ root }) => {
  addMemory(root, rule);
  assert.deepEqual(memoryBrief(root, "pagination", ["."]), []);
});
memory("implemented-only", {
  ".agents/notes/implemented/api/active.md": "# Client\nStatus: implemented\n## Decision\nUse SDK",
  ".agents/notes/implemented/api/draft.md": "# Draft\nStatus: proposed",
}, ({ root }) => assert.deepEqual(recall(root).map(e => e.text), ["Client — Use SDK"]));

const team = group("orchestration");
const auto = { team:"auto", host:"codex" };
team("opt-in", {}, () =>
  assert.deepEqual(routing("fullstack", [], { host:"codex" }).map(r => r.role), ["implementer"]));
team("fullstack-writers", {}, () =>
  assert.deepEqual(routing("全栈", [], auto).filter(r => !r.readOnly).map(r => r.role), ["backend-developer","frontend-developer"]));
team("review-stage", {}, () =>
  assert.ok(routing("layout", [], auto).some(r => r.role === "browser-verifier" && r.readOnly && r.stage === "review")));
team("critical-architecture", {}, () =>
  assert.ok(routing("迁移", [], auto).some(r => r.role === "architect")));
team("host-override", {}, () =>
  assert.equal(routing("API", [], { ...auto, assign:["reviewer=snow-app"] }).find(r => r.role === "reviewer").host, "snow-app"));
team("scope-brief", {}, ({ task }) => {
  task("start", "Edit panel", "--scope", "ui/Panel.tsx");
  assert.match(task("brief", "designer").brief, /ui\/Panel.tsx/);
});
team("queue-approval", {}, ({ task }) => {
  task("start", "First", "--mode", "continuous", "--budget", "2");
  task("add", "Second", "--mode", "assisted");
  task(...ok);
  assert.equal(task("complete").task.phase, "awaiting-approval");
});

const evolve = group("evolution");
evolve("quarantine", {}, ({ root }) => {
  const [candidate] = learn(root, "suggest", rule);
  assert.equal(candidate.state, "pending");
  assert.deepEqual(recall(root), []);
});
evolve("approval", {}, ({ root }) => {
  const [candidate] = learn(root, "suggest", rule);
  learn(root, "approve", candidate.id);
  assert.equal(recall(root)[0].text, rule);
});
evolve("reject-stale", library, ({ root, put }) => {
  const [candidate] = learn(root, "suggest", rule, { source:["src/lib.ts"] });
  put("src/lib.ts", "export {}");
  assert.throws(() => learn(root, "approve", candidate.id), /source changed/);
});
evolve("reject-final", {}, ({ root }) => {
  const [candidate] = learn(root, "suggest", rule);
  learn(root, "reject", candidate.id);
  assert.throws(() => learn(root, "approve", candidate.id), /pending/);
});
evolve("mine-private", {}, ({ root, put }) => {
  const failure = { ok:false, digest:"a".repeat(64), exitCode:1, output:"private text" };
  put(".agents/state/current-task.json", JSON.stringify({ current:{ id:"x", checks:[failure, failure] } }));
  const [candidate] = learn(root, "mine");
  assert.equal(candidate.kind, "repeated-failure");
  assert.doesNotMatch(JSON.stringify(candidate), /private text/);
  assert.throws(() => learn(root, "approve", candidate.id), /lesson/);
});
