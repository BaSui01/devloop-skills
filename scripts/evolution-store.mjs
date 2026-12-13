import { createHash } from "node:crypto";
import { withUnifiedEvolutionStore } from "../dist/storage/sync-bridge.js";

export const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export async function withStore(root, work) {
  return withUnifiedEvolutionStore(root, work);
}
