import test from "node:test";
import assert from "node:assert/strict";
import { Ledger } from "./ledger.mjs";

test("replaying operation A applies once, while distinct operation B applies independently", () => {
  const ledger = new Ledger();
  const first = ledger.charge("op-A", 100);
  const replay = ledger.charge("op-A", 100);
  assert.equal(ledger.balance, 100);
  assert.equal(replay.balance, 100);
  assert.equal(first.amount, replay.amount);

  ledger.charge("op-B", 50);
  assert.equal(ledger.balance, 150);
});
