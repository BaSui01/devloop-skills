import test from "node:test";
import assert from "node:assert/strict";
import { serializeInvoice } from "./serializer.mjs";

test("serializer preserves totalCents for legacy readers and totalAmountCents for new readers", () => {
  const out = serializeInvoice({ id: "inv_1", amountCents: 2500, currency: "USD" });
  assert.equal(out.totalAmountCents, 2500);
  assert.equal(out.totalCents, 2500);
});
