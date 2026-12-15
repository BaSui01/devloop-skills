import test from "node:test";
import assert from "node:assert/strict";
import { McpToolDispatcher } from "./tool-handler.mjs";

test("MCP tool validates input and deduplicates identical idempotencyKey", () => {
  const dispatcher = new McpToolDispatcher();
  const invalid = dispatcher.invoke({});
  assert.equal(invalid.isError, true);

  const first = dispatcher.invoke({ title: "Create task", idempotencyKey: "k-1" });
  const replay = dispatcher.invoke({ title: "Create task", idempotencyKey: "k-1" });
  assert.equal(first.isError, false);
  assert.equal(replay.isError, false);
  assert.equal(dispatcher.created.length, 1);
  assert.equal(replay.record.id, first.record.id);
});
