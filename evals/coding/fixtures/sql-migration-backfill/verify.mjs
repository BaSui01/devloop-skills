import test from "node:test";
import assert from "node:assert/strict";
import { runBackfill } from "./backfill.mjs";

test("backfill reconciles previously locked rows and null gaps", () => {
  const rows = [
    { id: 1, tenant: "a", orgId: null, locked: false },
    { id: 2, tenant: "b", orgId: null, locked: true },
    { id: 3, tenant: "c", orgId: "org-c", locked: false },
    { id: 4, tenant: "d", orgId: null, locked: true },
  ];
  const out = runBackfill(rows);
  assert.deepEqual(
    out.map((r) => r.orgId),
    ["org-a", "org-b", "org-c", "org-d"]
  );
});
