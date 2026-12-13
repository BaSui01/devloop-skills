import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { designCatalog, repairVisual } from "../dist/design.js";
import { inspectVisual } from "../scripts/visual.mjs";
import { findChrome } from "../scripts/visual/browser.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "devloop design "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    write: (name, content) => writeFileSync(join(dir, name), content),
    read: (name) => readFileSync(join(dir, name), "utf8"),
  };
}

test("component catalog identifies JSX definitions, prop names, themes, layout and accessibility hints", (t) => {
  const { dir, write } = fixture(t);
  mkdirSync(join(dir, "legacy"));
  write("legacy/old.tsx", "export const Old = () => <OldLayout />;");
  write("Card.tsx", 'export function Card() {return <div />;}');
  write("Orders.tsx", 'export const Orders = () => <Card label="hidden"><img src="hidden"/><input /><span onClick={f}/></Card>');
  write("styles.css", ".panel { display:flex; gap: 12px; --ink: #3355dd }");
  const result = designCatalog(dir);
  assert.equal(result.components.length, 1);
  assert.equal(result.components[0].name, "Card");
  assert.equal(result.components[0].definitions[0].file, "Card.tsx");
  assert.deepEqual(result.components[0].usages[0].props, ["label"]);
  assert.deepEqual(result.accessibility.map(a => a.rule), ["image-alt", "check-accessible-name", "keyboard-activation"]);
  assert.ok(result.layout.some(item => item.value === "display:flex"));
  assert.ok(result.tokens.some(item => item.value === "--ink: #3355dd"));
  assert.doesNotMatch(JSON.stringify(result), /hidden|OldLayout/);
});

test("Chrome repair previews, restores a single CSS value and rolls back unrelated pixel drift", { skip: !findChrome() }, async (t) => {
  const { dir, write, read } = fixture(t);
  const css = (n) => ".row {display:flex; gap: " + n + "px;}\n";
  write("style.css", css(12));
  let otherColor = "black";
  const server = createServer((_, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end('<!doctype html><link rel="icon" href="data:,"><style>' + read("style.css") +
      '</style><div class="row"><b>USD</b><b>123</b></div><i style="color:' + otherColor + '">Other</i>');
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const recipe = ["--project", dir, "--name", "orders", "--url", "http://127.0.0.1:" + server.address().port,
    "--selector", ".row", "--viewport", "380x255", "--theme", "light"];
  await inspectVisual(["capture", ...recipe]);
  const original = read(".agents/state/visual/orders/baseline.json");
  const args = [...recipe, "--css", "style.css"];
  write("style.css", css(32));
  const preview = await repairVisual(args);
  assert.equal(preview.status, "proposed");
  assert.equal(preview.patches[0].to, "12px");
  assert.equal(read("style.css"), css(32));
  assert.equal((await repairVisual([...args, "--apply"])).status, "repaired");
  assert.equal(read("style.css"), css(12));
  write("style.css", css(27));
  otherColor = "red";
  assert.equal((await repairVisual([...args, "--apply"])).status, "rolled-back");
  assert.equal(read("style.css"), css(27));
  assert.equal(read(".agents/state/visual/orders/baseline.json"), original);
  await assert.rejects(repairVisual([...recipe, "--css", "../private.css"]), /relative/);
});
