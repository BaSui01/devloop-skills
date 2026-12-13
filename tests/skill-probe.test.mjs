import assert from "node:assert/strict";
import test from "node:test";
import { findChrome, launchChrome } from "../scripts/visual/browser.mjs";
import { measureTarget } from "../skills/ui-verification/scripts/measure.mjs";

test("UI probe separates a blocked action, local scrolling and page overflow", {
  skip: !findChrome() && "Chrome unavailable",
}, async (t) => {
  const browser = await launchChrome();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 600 } });
  const html = `<!doctype html>
    <style>
      body { margin:0 }
      #save, #cover { position:fixed; inset:80px auto auto 8px; width:100px; height:44px }
      #save span { display:block; height:100% }
      #table { width:300px; overflow:auto }
      #table div { width:500px; height:32px }
    </style>
    <div id="table"><div>private fixture</div></div>
    <button id="save" autofocus><span>Save</span></button><div id="cover"></div>`;
  await page.goto("data:text/html," + encodeURIComponent(html));
  const measure = selector => page.evaluate(measureTarget, selector);
  assert.deepEqual(await measure("#missing"), { matches: 0 });
  assert.deepEqual(await measure("div"), { matches: 3 });
  const table = await measure("#table");
  assert.equal(table.pageOverflowX, 0);
  assert.equal(table.contentOverflowX, 200);
  assert.doesNotMatch(JSON.stringify(table), /private fixture/);
  assert.equal((await measure("#save")).centerHit, false);

  await page.evaluate(() => {
    document.querySelector("#cover").remove();
    document.querySelector("#table").style.width = "500px";
    document.querySelector("#save").focus();
  });
  const save = await measure("#save");
  assert.equal(save.centerHit, true);
  assert.equal(save.focusWithin, true);
  assert.equal(save.pageOverflowX, 110);
});
