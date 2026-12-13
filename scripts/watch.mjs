import { realpathSync } from "node:fs";
import { parseArgs } from "node:util";
import { setTimeout as pause } from "node:timers/promises";
import { analyzeProject } from "./context.mjs";
import { buildGraph, readGraph, saveGraph } from "./graph.mjs";
import { git, readData, revision, saveData } from "./project-files.mjs";
import { recall } from "./memory.mjs";

// Combine old and new reverse edges so deleting or moving a module still
// identifies the callers that lost it. Visit a node only once across all seeds.
function consumers(changed, graphs) {
  const reverse = new Map();
  for (const graph of graphs) {
    for (const { from, to } of graph?.edges ?? []) {
      if (!reverse.has(to)) reverse.set(to, new Set());
      reverse.get(to).add(from);
    }
  }
  const seen = new Set(changed);
  for (const file of seen) {
    for (const parent of reverse.get(file) ?? []) seen.add(parent);
  }
  for (const file of changed) seen.delete(file);
  return [...seen].sort();
}

export function refreshWorkspace(root, { force = false } = {}) {
  const snapshot = ".agents/state/watch.json";
  const last = readData(root, snapshot, {});
  const ref = revision(root);
  const project = analyzeProject(root);
  const headChanged = last.head !== ref.head || last.branch !== ref.branch;
  const previous = readGraph(root);
  const rebuild = force || previous?.fingerprint !== project.fingerprint;
  const graph = rebuild ? buildGraph(root) : previous;
  if (rebuild) {
    if (graph.fingerprint !== project.fingerprint) throw new Error("Sources changed during graph refresh. Retry with stable inputs.");
    saveGraph(root, graph);
  }
  const affected = new Set(project.changed);
  if (previous && rebuild) {
    const old = new Map(previous.nodes.map(({ path, hash }) => [path, hash]));
    for (const node of graph.nodes) {
      if (old.get(node.path) !== node.hash) affected.add(node.path);
      old.delete(node.path);
    }
    for (const file of old.keys()) affected.add(file);
  }
  const sources = new Set([...graph.nodes, ...(previous?.nodes ?? [])].map((node) => node.path));
  const gitFiles = (args) => (git(root, ...args) ?? "").split("\0").filter((path) => sources.has(path));
  const staged = ref.head ? gitFiles(["diff", "--no-ext-diff", "--cached", "--name-only", "-z"]) : [];
  const tracked = ref.head ? gitFiles(["diff", "--no-ext-diff", "HEAD", "--name-only", "-z"]) : [];
  const staleMemory = recall(root).filter((e) => e.stale).map((e) => e.id);
  const state = { ...ref, fingerprint: project.fingerprint, staged, tracked, staleMemory };
  const update = rebuild || headChanged || project.planned.length > 0 || JSON.stringify(last) !== JSON.stringify(state);
  if (update) saveData(root, snapshot, state);
  const changed = [...affected].sort();
  return { ...state, update, headChanged, changed, impacted: consumers(changed, [graph, previous]), reports: project.planned, warnings: graph.warnings };
}

export async function runWatch(args) {
  const { values } = parseArgs({ args, options: {
    once: { type: "boolean" }, project: { type: "string" }, interval: { type: "string", default: "3000" },
    json: { type: "boolean" }, help: { type: "boolean" },
  } });
  if (values.help) return console.log("watch [--once] [--interval 3000] [--project DIR] [--json]");
  if (!/^\d+$/.test(values.interval) || +values.interval < 500 || +values.interval > 3600000) throw new Error("Use 500–3600000 ms");
  const root = realpathSync(values.project ?? ".");
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    let first = true;
    do {
      try {
        const info = refreshWorkspace(root);
        if (first || info.update) {
          if (values.json) console.log(JSON.stringify(info));
          else console.log(info.branch ?? info.head ?? "Local", info.changed.length, "changes,", info.impacted.length, "consumers,", info.staleMemory.length, "stale decisions");
        }
        first = false;
      } catch (error) {
        if (values.once) throw error;
        console.error("Refresh failed:", error.message);
      }
      if (values.once) break;
      await pause(+values.interval, undefined, { signal: controller.signal });
    } while (!controller.signal.aborted);
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
