import test from "node:test";
import assert from "node:assert/strict";
import { getPrefs, setTheme } from "./cache.mjs";

test("tenant preference updates do not leak across tenants", () => {
  setTheme("tenant-1", "dark");
  const t2 = getPrefs("tenant-2");
  assert.equal(t2.theme, "light");
  t2.flags.push("beta");
  assert.deepEqual(getPrefs("tenant-1").flags, []);
});
