import test from "node:test";
import assert from "node:assert/strict";
import { getOrder, updateOrderStatus } from "./orders.mjs";

test("cross-tenant status update is denied and leaves order unchanged", () => {
  const denied = updateOrderStatus({ userId: "u2", tenantId: "t-beta" }, "ord-1", "cancelled");
  assert.equal(denied.status, 403);
  assert.equal(getOrder("ord-1").status, "pending");

  const allowed = updateOrderStatus({ userId: "u1", tenantId: "t-alpha" }, "ord-1", "approved");
  assert.equal(allowed.status, 200);
  assert.equal(getOrder("ord-1").status, "approved");
});
