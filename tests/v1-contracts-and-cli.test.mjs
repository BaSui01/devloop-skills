import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../dist/core/config.js";
import { CanaryReleaseManager } from "../dist/deployment/canary.js";
import { PromotionManager } from "../dist/deployment/manager.js";
import { bufferOfflineEvent, listEvents, replayBufferedEvents } from "../dist/events/bus.js";
import { KnowledgeLifecycleManager } from "../dist/learning/knowledge-lifecycle.js";
import { PersistentTaskQueue } from "../dist/runtime/queue.js";
import { openStorage, resolveProjectDbPath } from "../dist/storage/store.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const CLI = join(REPO_ROOT, "bin", "cli.mjs");

function makeTmp(t, prefix = "dl-v1-cli-") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const home = mkdtempSync(join(tmpdir(), prefix + "home-"));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });
  return { root, home };
}

function runCli(args, envExtra = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, ...envExtra },
  });
}

test("E31 & E32: replay-improving candidate stopped on live regression & complete traceability chain", (t) => {
  const { root, home } = makeTmp(t);
  mkdirSync(join(root, "skills", "ops"), { recursive: true });
  const before = "---\nname: ops\ndescription: \"Standard operational workflow skill with verification gates\"\n---\nInitial instructions\n";
  const after = "---\nname: ops\ndescription: \"Standard operational workflow skill with verification gates\"\n---\nUpdated replay winner\n";
  writeFileSync(join(root, "skills", "ops", "SKILL.md"), before);

  const storage = openStorage(root, { devloopHome: home });
  try {
    const promo = new PromotionManager().promote(storage, {
      objectType: "skill",
      targetId: "ops",
      versionTag: "replay-winner-1",
      sourceKind: "replay-experiment",
      promotionReason: "Passed offline historical replay",
      files: [{ relativePath: "skills/ops/SKILL.md", content: after }],
    });
    assert.equal(promo.promoted, true);

    const canaryMgr = new CanaryReleaseManager();
    const canary = canaryMgr.startCanary(storage, {
      versionId: promo.versionId,
      objectType: "skill",
      targetId: "ops",
      minSampleSize: 3,
    });

    // Control passes, treatment degrades in live tasks -> E31 stops rollout & rolls back
    canaryMgr.recordObservation(storage, { canaryId: canary.id, group: "control", success: true });
    canaryMgr.recordObservation(storage, { canaryId: canary.id, group: "control", success: true });
    canaryMgr.recordObservation(storage, { canaryId: canary.id, group: "treatment", success: false });
    const stopRes = canaryMgr.recordObservation(storage, { canaryId: canary.id, group: "treatment", success: false });
    assert.equal(stopRes.action, "rolled_back");
    assert.equal(stopRes.canary.status, "rolled_back");

    // E32: Complete traceability chain across version_lineage -> canary -> rollback_records -> diagnoses -> evolution_goals -> memories
    const versions = storage.db.prepare("SELECT * FROM version_lineage WHERE id = ?").all(promo.versionId);
    const rollbacks = storage.db.prepare("SELECT * FROM rollback_records WHERE version_id = ?").all(promo.versionId);
    const goals = storage.db.prepare("SELECT * FROM evolution_goals WHERE target_id = 'ops'").all();
    const memories = new KnowledgeLifecycleManager().queryMemories(storage, { includePending: true });
    assert.equal(versions.length, 1);
    assert.equal(rollbacks.length, 1);
    assert.ok(goals.length >= 1);
    assert.ok(memories.some((m) => m.content.includes("ops")));
  } finally {
    storage.close();
  }
});

test("B15 chaos: corrupted SQLite auto-recovery, out-of-order event replay, dead-letter queue, and config errors", (t) => {
  const { root, home } = makeTmp(t);

  // 1. Out-of-order offline buffered event replay restores chronological order and deduplicates
  bufferOfflineEvent(root, { type: "task.completed", timestamp: "2026-12-13T10:02:00Z", dedupKey: "ev-2", payload: { seq: 2 } });
  bufferOfflineEvent(root, { type: "task.started", timestamp: "2026-12-13T10:01:00Z", dedupKey: "ev-1", payload: { seq: 1 } });
  bufferOfflineEvent(root, { type: "task.started", timestamp: "2026-12-13T10:01:00Z", dedupKey: "ev-1", payload: { seq: 1 } });
  const rep = replayBufferedEvents(root);
  assert.equal(rep.replayed, 2);
  assert.equal(rep.deduplicated, 1);

  const s1 = openStorage(root, { devloopHome: home });
  const evs = listEvents(s1, { projectId: s1.projectId, order: "asc", limit: 10 });
  assert.equal(evs.items[0].dedupKey, "ev-1");
  assert.equal(evs.items[1].dedupKey, "ev-2");

  // 2. Dead-letter queue after max retries exhausted
  const q = new PersistentTaskQueue();
  const enq = q.enqueue(s1, { goal: "Failing job", maxRetries: 1, idempotencyKey: "dlq-job" });
  q.transitionStatus(s1, enq.taskId, "retrying", { reason: "Attempt 1 failed", retryDelayMs: 0 });
  q.transitionStatus(s1, enq.taskId, "retrying", { reason: "Attempt 2 failed", retryDelayMs: 0 });
  assert.equal(q.listDeadLetters(s1).total, 1);
  s1.close();

  // 3. Corrupted SQLite database file detection & automatic rebuild with backup
  writeFileSync(resolveProjectDbPath(root), "CORRUPTED_BINARY_JUNK_NOT_SQLITE");
  const recovered = openStorage(root, { devloopHome: home });
  assert.equal(recovered.integrityCheck().ok, true);
  assert.ok(recovered.migration.warnings.some((w) => w.includes("corrupted") || w.includes("failed")));
  recovered.close();

  // 4. Malformed config detection throws clear validation diagnostic
  mkdirSync(join(root, ".agents", "rules"), { recursive: true });
  writeFileSync(join(root, ".agents", "rules", "devloop.config.json"), "{ invalid json");
  assert.throws(() => loadConfig(root, { devloopHome: home }), /Invalid configuration JSON/);
});

test("CLI integration: init, status, health, daemon, queue, events, knowledge, research, self, generations, versions, budget, config, perf, soak", (t) => {
  const { root, home } = makeTmp(t);
  const env = { DEVLOOP_HOME: home };

  // Write a tiny source file so analyze/init works cleanly
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src", "app.ts"), "export const hello = (x: string) => x.trim();\n");

  assert.equal(runCli(["init", "--project", root, "--mode", "copy"], env).status, 0);
  assert.ok(existsSync(resolveProjectDbPath(root)));
  assert.ok(existsSync(join(root, ".agents", "rules", "devloop.config.json")));

  const commandsToVerify = [
    ["status", "--project", root, "--json"],
    ["health", "--project", root, "--json"],
    ["budget", "status", "--project", root, "--json"],
    ["config", "show", "--project", root, "--json"],
    ["config", "explain", "--project", root, "--json"],
    ["queue", "enqueue", "CLI verification goal", "--project", root, "--json"],
    ["queue", "list", "--project", root, "--json"],
    ["events", "list", "--project", root, "--json"],
    ["knowledge", "status", "--project", root, "--json"],
    ["knowledge", "verify", "--project", root, "--json"],
    ["research", "run", "--project", root, "--json"],
    ["self", "inspect", "--project", root, "--json"],
    ["self", "verify", "--project", root, "--json"],
    ["generations", "list", "--project", root, "--json"],
    ["versions", "list", "--project", root, "--json"],
    ["evolve", "status", "--project", root, "--json"],
    ["evolve", "history", "--project", root, "--json"],
    ["autonomy", "once", "--project", root],
    ["daemon", "status", "--project", root, "--json"],
    ["soak", "--cycles", "5", "--project", root, "--json"],
    ["soak", "--days", "7", "--project", root, "--json"],
    ["perf", "--json"],
  ];

  for (const args of commandsToVerify) {
    const r = runCli(args, env);
    assert.equal(r.status, 0, `Command "${args.join(" ")}" failed: ${r.stderr}`);
    const parsed = JSON.parse(r.stdout);
    assert.ok(parsed && typeof parsed === "object");
  }
});
