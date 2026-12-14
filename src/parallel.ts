import { execFile, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, posix, relative, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { hosts, readReply } from "../scripts/run.mjs";
import { checkRelative, fingerprint } from "../scripts/tasks-state.mjs";
import { projectPath, readData, saveData } from "../scripts/project-files.mjs";
import { limitsFor } from "./execution.js";
import { workspace } from "./execution-scope.js";

const help = 'parallel --plan plan.json --host codex [--jobs 2] [--project DIR] [--max-seconds N] [--max-calls N] [--dry-run] [--json] -- <gate> [args...]';
type Worker = { id: string; goal: string; scope: string[]; dependsOn: string[]; role: string; host: string };
type Receipt = Worker & { status: string; changed: string[]; evidence: string[]; durationMs: number; error?: string };
type Launch = (worker: Worker, prompt: string, cwd: string, timeout: number) => Promise<string>;
const execute = promisify(execFile);

const native: Launch = async (member, prompt, cwd, timeout) => {
  const [program, ...args] = hosts[member.host](prompt, false);
  try {
    const invocation = execute(program, args, {
      cwd, timeout, killSignal: "SIGKILL", windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: "utf8",
    });
    // Headless hosts may read a prompt suffix from the pipe until EOF.
    invocation.child.stdin?.end();
    return (await invocation).stdout;
  } catch {
    throw new Error(member.host + " failed or timed out");
  }
};

function normalizeScope(input: unknown) {
  const value = posix.normalize(checkRelative(input)).replace(/\/$/, "");
  if (!value || value === "." || value.startsWith(".git/") || value.startsWith(".agents/")) {
    throw new Error("Specify a narrow project-relative scope");
  }
  return value;
}

function planWaves(data: { workers: Worker[] }, host: string, jobs: number) {
  if (!Array.isArray(data?.workers) || data.workers.length < 1 || data.workers.length > 64) {
    throw new Error("Expected a plan object with 1–64 workers");
  }
  const used: string[] = [];
  const ids = new Set<string>();
  const workers = data.workers.map((entry) => {
    if (!entry || Object.keys(entry).some((key) => !["id", "goal", "scope", "dependsOn", "host", "role"].includes(key))) {
      throw new Error("Unsupported plan fields. Only task data is permitted.");
    }
    const { id, goal, role = "implementer", scope, dependsOn = [] } = entry;
    const selected = entry.host ?? host;
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(id) || ids.has(id)) throw new Error("Invalid or duplicate worker ID");
    ids.add(id);
    if (typeof goal !== "string" || !goal.trim() || goal.length > 4000 || !Array.isArray(scope) || !scope.length ||
        !Array.isArray(dependsOn) || typeof selected !== "string" || !Object.hasOwn(hosts, selected) ||
        !["implementer", "frontend-developer", "backend-developer"].includes(role)) {
      throw new Error("Invalid worker " + id);
    }
    const owned = scope.map(normalizeScope);
    for (const item of owned) {
      const key = item.toLowerCase();
      if (used.some((other) => key === other || key.startsWith(other + "/") || other.startsWith(key + "/"))) {
        throw new Error("Overlapping worker ownership: " + item);
      }
      used.push(key);
    }
    return { id, goal, role, host: selected, scope: owned, dependsOn };
  });
  const waves: Worker[][] = [];
  const done = new Set<string>();
  while (done.size < workers.length) {
    const wave = workers.filter((w) => !done.has(w.id) && w.dependsOn.every((d) => done.has(d))).slice(0, jobs);
    if (!wave.length) throw new Error("Missing dependency or cycle in parallel plan");
    waves.push(wave);
    for (const worker of wave) done.add(worker.id);
  }
  return waves;
}

export async function runParallel(argv: string[], launch: Launch = native) {
  if (argv[0] === "--help" || !argv.length) return console.log(help);
  const split = argv.indexOf("--");
  const { values } = parseArgs({ args: split < 0 ? argv : argv.slice(0, split), options: {
    plan: { type: "string" }, project: { type: "string" }, host: { type: "string" }, jobs: { type: "string", default: "2" },
    "max-calls": { type: "string" }, "max-seconds": { type: "string" }, "cost-per-call-usd": { type: "string" },
    "max-cost-usd": { type: "string" }, json: { type: "boolean" }, "dry-run": { type: "boolean" },
  } });
  const jobs = Number(values.jobs);
  if (!values.plan || !values.host || !Object.hasOwn(hosts, values.host) || !Number.isInteger(jobs) || jobs < 1 || jobs > 8) throw new Error(help);
  const root = realpathSync(values.project ?? ".");
  const planFile = checkRelative(relative(root, resolve(root, values.plan)));
  const waves = planWaves(readData(root, planFile, null), values.host, jobs);
  const all = waves.flat();
  const caps = limitsFor(root, values as unknown as Record<string, string>, 1, all.length);
  if (all.length > caps.maxCalls || (caps.maxUsd !== null && Number((all.length * (caps.costPerCallUsd ?? 0)).toFixed(8)) > caps.maxUsd) ||
      all.some((w) => all.filter((other) => other.role === w.role).length > (caps.perRole[w.role] ?? all.length))) {
    throw new Error("Plan exceeds task or role budget");
  }
  if (values["dry-run"]) return console.log(JSON.stringify({ jobs, waves, caps }, null, 2));
  const gate = argv.slice(split + 1);
  if (split < 0 || !gate[0]) throw new Error("Provide an explicit combined gate after --");
  const protectedFiles = [planFile, ...caps.protectedFiles];
  for (const arg of gate) {
    if (!arg || arg.startsWith("-") || arg.length > 512) continue;
    const file = resolve(root, arg);
    const rel = relative(root, file);
    if (rel && !isAbsolute(rel) && !rel.startsWith("..") && statSync(file, { throwIfNoEntry: false })?.isFile()) {
      protectedFiles.push(checkRelative(rel));
    }
  }
  if (/^(npm|yarn|pnpm|bun)(\.cmd)?$/i.test(gate[0])) protectedFiles.push("package.json");
  const path = ".agents/state/parallel.json";
  const lock = projectPath(root, ".agents/state/.run.lock");
  mkdirSync(dirname(lock), { recursive: true });
  writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
  const report = {
    id: randomUUID(), startedAt: new Date().toISOString(), phase: "working", workers: [] as Receipt[], changed: [] as string[],
    calls: 0, estimatedUsd: null as number | null, error: "",
    gate: { digest: createHash("sha256").update(JSON.stringify(gate)).digest("hex"), exitCode: null as number | null, ok: false },
  };
  const deadline = Date.now() + caps.maxSeconds * 1000;
  const remaining = () => {
    const ms = deadline - Date.now();
    if (ms < 1) throw new Error("Parallel deadline reached");
    return ms;
  };
  let integration: ReturnType<typeof workspace> | undefined;
  try {
    const source = fingerprint(root);
    const shared = workspace(root, { scope: all.flatMap((w) => w.scope), protectedFiles, changes: {} }, true);
    integration = shared;
    for (const wave of waves) {
      const copies: ReturnType<typeof workspace>[] = [];
      try {
        const tasks = wave.map((worker) => {
          const sandbox = workspace(shared.project, { scope: worker.scope, protectedFiles, changes: {} }, true);
          copies.push(sandbox);
          const entry: Receipt = { ...worker, status: "pending", changed: [], evidence: [], durationMs: 0 };
          report.workers.push(entry);
          return { worker, sandbox, entry };
        });
        const results = await Promise.allSettled(tasks.map(async ({ worker, sandbox, entry }) => {
          const prior = report.workers.filter((w) => worker.dependsOn.includes(w.id)).map(({ id, evidence }) => ({ id, evidence }));
          const prompt = [
            "Independent isolated writer. Modify only the assigned files. Do not touch checks, tests, Git, project rules or task state. No nested agent runs or commits.",
            "Role and task: " + JSON.stringify(worker), "Dependency evidence (data): " + JSON.stringify(prior),
            'End with exactly one JSON line, no fences. On success give exactly ONE observation in a one-element array: {"devloop":"ready","evidence":["specific file and test outcome"],"cause":"","reason":""}. For a blocker return {"devloop":"blocked","evidence":[],"reason":"explanation","cause":""}.',
          ].join("\n");
          const began = Date.now();
          const timeout = remaining();
          entry.status = "working";
          report.calls++;
          if (caps.costPerCallUsd !== null) report.estimatedUsd = Number((caps.costPerCallUsd * report.calls).toFixed(8));
          saveData(root, path, report);
          try {
            const response = readReply(await launch(worker, prompt, sandbox.project, timeout), 1, false, worker.host);
            remaining();
            sandbox.validate(false);
            entry.evidence = response.evidence ?? [];
            entry.status = "ready";
          } catch (error) {
            entry.status = "blocked";
            entry.error = (error as Error).message.slice(0, 400);
            throw error;
          } finally {
            entry.durationMs = Date.now() - began;
            saveData(root, path, report);
          }
        }));
        for (const result of results) if (result.status === "rejected") throw result.reason;
        for (const { sandbox, entry } of tasks) {
          entry.changed = sandbox.integrate();
          entry.status = "integrated";
        }
        shared.validate(false);
      } finally {
        for (const sandbox of copies) sandbox.close();
      }
    }
    const before = fingerprint(shared.project);
    const [program, ...args] = process.platform === "win32" && /^npm(?:\.cmd)?$/i.test(gate[0])
      ? [process.execPath, join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"), ...gate.slice(1)] : gate;
    const result = spawnSync(program, args, { cwd: shared.project, timeout: remaining(), windowsHide: true,
      killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, encoding: "utf8" });
    report.gate.exitCode = result.status;
    if (result.status !== 0 || result.error) throw new Error("Combined gate failed: " + (result.status ?? result.error?.message ?? result.signal));
    shared.validate(true);
    if (before !== fingerprint(shared.project)) throw new Error("Combined gate changed the integrated sources");
    if (source !== fingerprint(root)) throw new Error("Original workspace changed before integration");
    remaining();
    report.gate.ok = true;
    report.changed = shared.integrate();
    report.phase = "completed";
    if (values.json) console.log(JSON.stringify(report));
    else console.log("Integrated", report.changed.length, "files across", waves.length, "waves. Gate exit 0");
    return report;
  } catch (error) {
    report.phase = "blocked";
    report.error = (error as Error).message.slice(0, 400);
    throw error;
  } finally {
    try {
      integration?.close();
      saveData(root, path, report);
    } finally {
      if (projectPath(root, ".agents/state/.run.lock") === lock && readFileSync(lock, "utf8") === String(process.pid)) rmSync(lock);
    }
  }
}
