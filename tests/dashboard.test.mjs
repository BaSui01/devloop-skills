import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDashboard } from "../dist/dashboard.js";
import { openCodeGraph } from "../dist/codegraph.js";
import { findChrome, launchChrome } from "../scripts/visual/browser.mjs";

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "devloop-view-"));
  const server = await startDashboard(root);
  const url = "http://127.0.0.1:" + server.address().port;
  t.after(() => {
    server.close();
    server.closeAllConnections();
    rmSync(root, { recursive: true, force: true });
  });
  const state = join(root, ".agents/state");
  const put = (name, data) => writeFileSync(join(state, name + ".json"), JSON.stringify(data));
  mkdirSync(state, { recursive: true });
  return { url, put, root };
}

test("dashboard exposes only selected report fields to same-origin read requests", async (t) => {
  const { url, put, root } = await fixture(t);
  const headers = { "X-DevLoop-View": "1" };
  const api = url + "/api/project";
  assert.equal((await fetch(api)).status, 403);
  assert.equal((await fetch(api, { headers: { ...headers, Origin: "https://other.test" } })).status, 403);
  assert.equal((await fetch(api, { headers, method: "POST" })).status, 405);
  assert.equal((await fetch(url + "/.agents/state/current-task.json")).status, 404);
  assert.equal((await fetch(url + "/api/project?file=.env")).status, 404);
  assert.equal((await (await fetch(api, { headers })).json()).current, null);
  writeFileSync(join(root, ".env"), "PRIVATE_RAW");
  put("current-task", { current: { goal: "Order API", acceptance: [{criterion: "scope", status: "PASSED"}],
    checks: [{ gate: "unit", exitCode: 0, ok: true, output: "PRIVATE_RAW", command: "PRIVATE_RAW" }],
    usage: { calls: 3, maxCalls: 7, estimatedCostUsd: 0.15 } } });
  const body = await (await fetch(api, { headers })).text();
  assert.ok(!body.includes("PRIVATE_RAW"));
  const data = JSON.parse(body);
  assert.equal(data.current.usage.calls, 3);
  assert.equal(data.current.checks[0].gate, "unit");
  assert.equal(data.current.acceptance[0].status, "PASSED");
});

test("dashboard supports graph navigation, filtering and narrow screens without console errors", { skip: !findChrome() }, async (t) => {
  const { url, put, root } = await fixture(t);
  writeFileSync(join(root, "contract.ts"), "export const contractId = 1;\n");
  writeFileSync(join(root, "client.ts"), 'import { contractId } from "./contract.js";\nexport function callClient() { return contractId; }\n');
  writeFileSync(join(root, "app.ts"), 'import { callClient } from "./client.js";\nexport function runApp() { return callClient(); }\n');
  await openCodeGraph(root).sync();
  put("current-task", { current: { goal: "Validate <script>test</script>", attempts: 1, budget: 4, phase: "working" } });
  const browser = await launchChrome();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const failures = [];
  page.on("pageerror", err => failures.push(err.message));
  page.on("console", msg => { if (msg.type() === "error") failures.push(msg.text()); });
  page.on("response", response => { if (response.status() >= 400) failures.push(response.url()); });
  page.setDefaultTimeout(15000);
  await page.goto(url);
  await page.locator(".map").waitFor();
  assert.equal(await page.locator(".focus b").textContent(), "client.ts");
  assert.equal(await page.locator(".summary h3").textContent(), "Validate <script>test</script>");
  await page.locator('a[href="#graph"]').first().click();
  await page.getByRole("searchbox").fill("contract");
  await page.locator("#items button").click();
  assert.equal(await page.locator(".focus b").textContent(), "contract.ts");
  await page.locator("[data-graph-back]").click();
  assert.equal(await page.locator(".focus b").textContent(), "client.ts");
  await page.locator("#theme-toggle").click();
  assert.ok(["light", "dark"].includes(await page.evaluate(() => document.documentElement.dataset.theme ?? "")));
  await page.locator("#lang-toggle").click();
  assert.equal(await page.evaluate(() => document.documentElement.lang), "en");
  await page.locator("#lang-toggle").click();
  assert.equal(await page.evaluate(() => document.documentElement.lang), "zh-CN");
  await page.locator("#auto-refresh").click();
  assert.equal(await page.locator("#auto-refresh").getAttribute("aria-pressed"), "true");
  await page.locator("#auto-refresh").click();
  assert.equal(await page.locator("#auto-refresh").getAttribute("aria-pressed"), "false");
  await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/project")),
    page.getByRole("button", {name: "刷新数据"}).click()]);
  assert.equal(await page.getByRole("searchbox").inputValue(), "contract");
  await page.setViewportSize({ width: 390, height: 844 });
  for (const tab of await page.locator("nav a").all()) {
    const href = await tab.getAttribute("href");
    await tab.click();
    await page.locator('nav a[aria-current][href="' + href + '"]').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  }
  assert.deepEqual(failures, []);
});
