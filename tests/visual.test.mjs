import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { findChrome } from "../scripts/visual/browser.mjs";
import { inspectVisual } from "../scripts/visual.mjs";

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), "devloop browser "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("visual checks reject untrusted destinations and traversal before browser launch", async (t) => {
  const root = workspace(t);
  const args = (url, name) => ["capture", "--project", root, "--url", url, "--name", name];
  for (const url of ["http://10.1.0.1/", "https://local.test/", "http://token@localhost/", "http://localhost/?token=private", "file:///tmp/x"]) {
    await assert.rejects(inspectVisual(args(url, "test")), /loopback/);
  }
  await assert.rejects(inspectVisual(args("http://localhost/", "../escaped")), /--name/);
  const outside = workspace(t);
  symlinkSync(outside, join(root, ".agents"), "junction");
  await assert.rejects(inspectVisual(args("http://localhost/", "valid")), /Unsafe visual/);
  assert.equal(existsSync(join(outside, "state")), false);
});

const requiresChrome = { skip: findChrome() ? false : "Chrome or Chromium unavailable" };

test("real Chrome replays light/dark and responsive interaction, compares pixels and measured layout", requiresChrome, async (t) => {
  const root = workspace(t);
  let gap = 12, error = false, dot = "red";
  const server = createServer((req, res) => {
    if (req.url === "/missing") return res.writeHead(404).end();
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(`<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,">
      <style>
        :root { color-scheme: light dark }
        #orders { display: flex; gap:${gap}px; width:240px; background:#eeffdd }
        #orders[hidden] { display:none }
        @media (prefers-color-scheme: dark) { #orders { background:#223344 } }
        @media (max-width:400px) { #orders { width:160px } }
        i { background:${dot}; width:4px; height:4px }
      </style>
      <button onclick="document.querySelector('#orders').hidden=false">Open</button>
      <div id="orders" hidden><i></i><b>refund</b></div>
      ${error ? '<img src="/missing"><script>console.error("no secrets in logs")</script>' : ''}`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const args = ["--project", root, "--name", "orders", "--url", "http://127.0.0.1:" + server.address().port,
    "--click", "button", "--wait", "#orders", "--selector", "#orders", "--viewport", "500x300", "--viewport", "340x300"];
  const capture = await inspectVisual(["capture", ...args]);
  assert.ok(capture.ok, JSON.stringify(capture.frames.map((f) => f.issues)));
  assert.equal(capture.frames.length, 4);
  for (const frame of capture.frames) {
    const orders = frame.measurements["#orders"];
    assert.equal(orders.rect.width, frame.viewport.width < 400 ? 160 : 240);
    assert.equal(orders.styles.backgroundColor, frame.theme === "dark" ? "rgb(34, 51, 68)" : "rgb(238, 255, 221)");
    assert.equal(frame.design.controls.buttons, 1);
    assert.ok(frame.design.styles.gap.some(({ value }) => value === "12px"));
    assert.ok(existsSync(join(root, frame.screenshot)));
  }
  const peer = [...args];
  peer[peer.indexOf("--url") + 1] += "/refunds";
  const same = await inspectVisual(["compare", ...peer, "--reference-url", capture.recipe.url]);
  assert.ok(same.ok);
  assert.ok(same.frames.every((item) => item.pixels.changed === 0));
  dot = "blue";
  const tolerant = await inspectVisual(["compare", ...args, "--tolerance", "0.01"]);
  assert.ok(tolerant.ok && tolerant.frames.every((f) => f.pixels.changed > 0));
  gap = 24;
  const changed = await inspectVisual(["compare", ...args]);
  assert.equal(changed.ok, false);
  for (const item of changed.frames) {
    assert.ok(item.changes.some((change) => change.property === "styles.gap" && change.after === "24px"));
    assert.ok(item.pixels.changed > 0);
    assert.ok(existsSync(join(root, item.diff)));
  }
  const path = join(root, ".agents/state/visual/orders/baseline.json");
  const original = readFileSync(path, "utf8");
  error = true;
  const bad = await inspectVisual(["capture", ...args, "--theme", "dark"]);
  assert.equal(bad.ok, false);
  assert.ok(bad.frames.every((f) => f.issues.includes("image HTTP 404") && f.issues.some((line) => line.startsWith("Console error"))));
  assert.equal(readFileSync(path, "utf8"), original);
  await assert.rejects(inspectVisual(["compare", ...args, "--theme", "dark"]), /does not match/);
});
