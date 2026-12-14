type CodeGraphEngineModule = typeof import("./engine.js");

let enginePromise: Promise<CodeGraphEngineModule> | null = null;

/**
 * Lazily import the heavy parsing, resolution, and watcher engine on first demand.
 */
export function loadCodeGraphEngine(): Promise<CodeGraphEngineModule> {
  if (!enginePromise) {
    enginePromise = import("./engine.js").catch((err) => {
      enginePromise = null;
      throw err;
    });
  }
  return enginePromise;
}
