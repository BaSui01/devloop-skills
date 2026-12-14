/**
 * Heavy write/indexing/watch engine boundary.
 * Loaded lazily via `src/lazy-engine.ts` ONLY when sync, watcher, or drift-repair
 * is actually required, keeping CLI read queries and MCP handshake lightweight.
 */

export { syncWorkspace, type SyncWorkspaceOptions } from "./sync/sync-engine.js";
export { FileWatcher, type FileWatcherOptions } from "./sync/watcher.js";
export { refreshWorkspace, runWatch, type RefreshWorkspaceResult } from "./sync/workspace-refresh.js";
export { parseFilesBatch, type ParseTask } from "./extraction/parse-pool.js";
export { resolvePendingReferences, type ResolutionStats } from "./resolution/index.js";
export {
  enrichWorkspace,
  type EnrichWorkspaceOptions,
  type EnrichWorkspaceResult,
} from "./resolution/rust-enricher.js";
