import test from "node:test";
import assert from "node:assert/strict";
import { SearchController } from "./search-controller.mjs";

test("newer fast response is not overwritten by slower stale response", async () => {
  const resolvers = new Map();
  const ctrl = new SearchController(
    (q) => new Promise((resolve) => resolvers.set(q, resolve))
  );
  const pSlow = ctrl.search("old");
  const pFast = ctrl.search("new");

  resolvers.get("new")(["new-item"]);
  await pFast;
  resolvers.get("old")(["old-item"]);
  await pSlow;

  assert.deepEqual(ctrl.state, { query: "new", items: ["new-item"] });
});
