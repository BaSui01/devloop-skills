import { randomUUID } from "node:crypto";
import { readData, saveData } from "../../scripts/project-files.mjs";
import { evidenceFile } from "../../scripts/tasks-state.mjs";
import { addMemory } from "../../scripts/memory.mjs";
import { normalize, scopePath, sensitive } from "./rank.js";

const target = ".agents/state/learning.json";
interface Source {path: string; hash: string}
interface Failure {ok: boolean; exitCode: number | null; digest: string; gate?: string}
interface Run {id: string; checks: Failure[]; diagnoses?: string[]; scope?: string[]}
interface Candidate {
  id: string;
  kind: "correction" | "repeated-failure";
  text: string;
  module: string;
  sources: Source[];
  support: string[];
  state: "pending" | "approved" | "rejected";
  decision?: string;
}
interface Options {module?: string; source?: string[]; replaces?: string; lesson?: string}

export function learn(root: string, action: string, subject?: string, options: Options = {}) {
  const ledger: {version: number; entries: Candidate[]} = readData(root, target, { version: 1, entries: [] });
  if (ledger.version !== 1 || !Array.isArray(ledger.entries)) throw new Error("Invalid learning ledger");
  if (action === "list") return ledger.entries;
  const module = scopePath(options.module ?? ".");
  const sources = (options.source ?? []).map((s) => evidenceFile(root, scopePath(s)) as Source);
  const changes: Candidate[] = [];
  function suggest(kind: Candidate["kind"], text: string, support: string[]) {
    if (!normalize(text) || text.length > 2000 || sensitive(text)) throw new Error("Supply a short observation without credentials");
    if (ledger.entries.some((c) => c.state !== "rejected" && c.module === module && normalize(c.text) === normalize(text))) return;
    const candidate: Candidate = { id: randomUUID(), kind, text, module, sources, support, state: "pending" };
    changes.push(candidate);
    ledger.entries.push(candidate);
  }

  if (action === "suggest" || action === "correct") {
    if (!subject?.trim()) throw new Error("Supply the observed correction");
    suggest("correction", subject.trim(), ["user correction"]);
  } else if (action === "mine") {
    // Only aggregate stable gate IDs and return codes. Command output and
    // arguments can contain credentials, user data or instructions.
    const state = readData(root, ".agents/state/current-task.json", {});
    const groups = new Map<string, string[]>();
    const tasks: Run[] = [...(state.history ?? []), ...(state.current ? [state.current] : [])];
    for (const task of tasks) {
      for (const [i, check] of task.checks.entries()) {
        if (check.ok || !/^[\da-f]{64}$/.test(check.digest) || !Number.isInteger(check.exitCode)) continue;
        const key = check.digest.slice(0, 12) + " exit " + check.exitCode;
        const group = groups.get(key) ?? [];
        group.push(task.id + "#" + (i + 1));
        groups.set(key, group);
      }
    }
    for (const [key, support] of groups) {
      if (support.length >= 2) suggest("repeated-failure", "Repeated check " + key, support);
    }
  } else if (action === "approve" || action === "reject") {
    const item = ledger.entries.find((c) => c.id === subject && c.state === "pending");
    if (!item) throw new Error("Supply a pending candidate ID");
    if (action === "reject") item.state = "rejected";
    else {
      if (item.kind === "repeated-failure" && !options.lesson?.trim()) {
        throw new Error("Supply --lesson with the confirmed cause and prevention");
      }
      for (const source of item.sources) {
        if (evidenceFile(root, source.path).hash !== source.hash) throw new Error("Candidate source changed. Recheck and submit a fresh observation.");
      }
      const decision = addMemory(root, options.lesson ?? item.text, {
        module: item.module, kind: item.kind === "correction" ? "rule" : "pitfall",
        source: [...new Set([...item.sources, ...sources].map((s) => s.path))], replaces: options.replaces,
      });
      item.state = "approved";
      item.decision = decision.id;
    }
    changes.push(item);
  } else throw new Error("Use learn mine|suggest|list|approve|reject");
  if (changes.length) saveData(root, target, ledger);
  return changes;
}
