import type { GraphQueries } from "../storage/graph-queries.js";

export interface FileCycle {
  files: string[];
  cyclePath: string[];
  edgeCount: number;
}

export interface FileCyclesResult {
  cycles: FileCycle[];
  totalSccCount: number;
}

/**
 * Iterative Tarjan strongly-connected-components finder over file import/export edges.
 * Safe against call-stack overflow on large repositories.
 */
export function findFileCycles(
  queries: GraphQueries,
  opts: { limit?: number; includeGenerated?: boolean } = {},
): FileCyclesResult {
  const limit = Math.max(1, Math.min(opts.limit ?? 30, 200));
  const rawLinks = queries.getEdgesBetweenFiles(["imports", "exports"]);
  if (rawLinks.length === 0) return { cycles: [], totalSccCount: 0 };

  let generatedSet = new Set<string>();
  if (!opts.includeGenerated) {
    const allPaths = new Set<string>();
    for (const link of rawLinks) {
      allPaths.add(link.sourceFile);
      allPaths.add(link.targetFile);
    }
    generatedSet = queries.getGeneratedPathsAmong([...allPaths]);
  }

  const adj = new Map<string, string[]>();
  const edgeWeight = new Map<string, number>();
  const vertices = new Set<string>();

  for (const link of rawLinks) {
    if (!opts.includeGenerated && (generatedSet.has(link.sourceFile) || generatedSet.has(link.targetFile))) {
      continue;
    }
    vertices.add(link.sourceFile);
    vertices.add(link.targetFile);
    const list = adj.get(link.sourceFile) ?? [];
    if (!list.includes(link.targetFile)) list.push(link.targetFile);
    adj.set(link.sourceFile, list);
    const wk = `${link.sourceFile}\0${link.targetFile}`;
    edgeWeight.set(wk, (edgeWeight.get(wk) ?? 0) + link.count);
  }

  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  for (const root of vertices) {
    if (indices.has(root)) continue;
    const callStack: Array<{ node: string; neighbors: string[]; ni: number }> = [
      { node: root, neighbors: adj.get(root) ?? [], ni: 0 },
    ];
    indices.set(root, index);
    lowlink.set(root, index);
    index += 1;
    stack.push(root);
    onStack.add(root);

    while (callStack.length > 0) {
      const frame = callStack[callStack.length - 1]!;
      if (frame.ni < frame.neighbors.length) {
        const w = frame.neighbors[frame.ni++]!;
        if (!indices.has(w)) {
          indices.set(w, index);
          lowlink.set(w, index);
          index += 1;
          stack.push(w);
          onStack.add(w);
          callStack.push({ node: w, neighbors: adj.get(w) ?? [], ni: 0 });
        } else if (onStack.has(w)) {
          const curLow = lowlink.get(frame.node)!;
          const wIdx = indices.get(w)!;
          if (wIdx < curLow) lowlink.set(frame.node, wIdx);
        }
      } else {
        callStack.pop();
        const v = frame.node;
        if (callStack.length > 0) {
          const parent = callStack[callStack.length - 1]!.node;
          const pLow = lowlink.get(parent)!;
          const vLow = lowlink.get(v)!;
          if (vLow < pLow) lowlink.set(parent, vLow);
        }
        if (lowlink.get(v) === indices.get(v)) {
          const comp: string[] = [];
          while (true) {
            const w = stack.pop()!;
            onStack.delete(w);
            comp.push(w);
            if (w === v) break;
          }
          if (comp.length > 1) {
            comp.sort();
            sccs.push(comp);
          } else if (comp.length === 1 && (adj.get(comp[0]!) ?? []).includes(comp[0]!)) {
            sccs.push(comp);
          }
        }
      }
    }
  }

  sccs.sort((a, b) => a.length - b.length || a[0]!.localeCompare(b[0]!));

  const cycles: FileCycle[] = sccs.slice(0, limit).map((comp) => {
    const compSet = new Set(comp);
    let edgeCount = 0;
    for (const u of comp) {
      for (const v of adj.get(u) ?? []) {
        if (compSet.has(v)) edgeCount += edgeWeight.get(`${u}\0${v}`) ?? 1;
      }
    }
    const cyclePath = traceShortestCycle(comp, adj, compSet);
    return { files: comp, cyclePath, edgeCount };
  });

  return { cycles, totalSccCount: sccs.length };
}

function traceShortestCycle(
  comp: readonly string[],
  adj: ReadonlyMap<string, string[]>,
  compSet: ReadonlySet<string>,
): string[] {
  const start = comp[0]!;
  if (comp.length === 1) return [start, start];
  const parent = new Map<string, string>();
  const queue: string[] = [];
  for (const next of adj.get(start) ?? []) {
    if (!compSet.has(next)) continue;
    if (next === start) return [start, start];
    parent.set(next, start);
    queue.push(next);
  }
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++]!;
    for (const next of adj.get(cur) ?? []) {
      if (!compSet.has(next)) continue;
      if (next === start) {
        const path = [start];
        let step: string | undefined = cur;
        const rev: string[] = [];
        while (step && step !== start) {
          rev.push(step);
          step = parent.get(step);
        }
        return [...path, ...rev.reverse(), start];
      }
      if (!parent.has(next)) {
        parent.set(next, cur);
        queue.push(next);
      }
    }
  }
  return [...comp, start];
}
