import { cpus } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { loadGrammarsForLanguages, readGrammarWasmBytes } from "./grammars.js";
import { extractFromSource } from "./tree-sitter.js";
import type { ExtractionResult, SupportedLanguage } from "./types.js";

export interface ParseTask {
  filePath: string;
  content: string;
  language: SupportedLanguage;
}

interface PendingJob {
  id: number;
  task: ParseTask;
  resolve: (res: ExtractionResult) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

interface WorkerReply {
  type: "grammars-loaded" | "grammars-error" | "parse-result" | "shutdown-ack";
  id?: number;
  result?: ExtractionResult;
  message?: string;
}

export function resolveParsePoolSize(totalFiles: number): number {
  const envVal = process.env.DEVLOOP_PARSE_WORKERS;
  if (envVal && /^\d+$/.test(envVal)) {
    return Math.max(1, Math.min(16, Number(envVal)));
  }
  if (totalFiles <= 24) return 1;
  return Math.max(2, Math.min(8, Math.max(2, cpus().length - 1)));
}

const DEFAULT_RECYCLE_INTERVAL = 400;
const BASE_TIMEOUT_MS = 30_000;

export class ParseWorkerPool {
  private readonly workers = new Set<Worker>();
  private readonly idle: Worker[] = [];
  private readonly inflight = new Map<Worker, PendingJob>();
  private readonly parseCounts = new Map<Worker, number>();
  private readonly queue: PendingJob[] = [];
  private nextId = 1;
  private destroyed = false;
  private grammarBuffers: Record<string, Uint8Array> = {};
  private languages: SupportedLanguage[] = [];
  private readonly workerScript: string;

  constructor(private readonly maxWorkers: number) {
    this.workerScript = join(dirname(fileURLToPath(import.meta.url)), "parse-worker.js");
  }

  async init(languages: readonly SupportedLanguage[]): Promise<void> {
    this.languages = [...new Set(languages)];
    this.grammarBuffers = await readGrammarWasmBytes(this.languages);
    const initial = Math.min(2, this.maxWorkers);
    await Promise.all(Array.from({ length: initial }, () => this.spawnWorker()));
  }

  private spawnWorker(): Promise<Worker> {
    return new Promise((resolve, reject) => {
      if (this.destroyed) {
        reject(new Error("Parse pool destroyed"));
        return;
      }
      const worker = new Worker(this.workerScript);
      this.workers.add(worker);
      this.parseCounts.set(worker, 0);
      let ready = false;

      const onMsg = (msg: WorkerReply) => {
        if (!ready) {
          if (msg.type === "grammars-loaded") {
            ready = true;
            this.idle.push(worker);
            this.drain();
            resolve(worker);
            return;
          }
          if (msg.type === "grammars-error") {
            ready = true;
            reject(new Error(msg.message ?? "Failed to initialize worker grammars"));
            return;
          }
        }
        if (msg.type === "parse-result") {
          const job = this.inflight.get(worker);
          this.inflight.delete(worker);
          if (job?.timer) clearTimeout(job.timer);
          const count = (this.parseCounts.get(worker) ?? 0) + 1;
          this.parseCounts.set(worker, count);
          if (count >= DEFAULT_RECYCLE_INTERVAL && !this.destroyed) {
            this.recycleWorker(worker);
          } else if (!this.destroyed) {
            this.idle.push(worker);
          }
          if (job && msg.result) {
            job.resolve(msg.result);
          }
          this.drain();
        }
      };

      worker.on("message", onMsg);
      worker.on("error", (err) => {
        const job = this.inflight.get(worker);
        this.inflight.delete(worker);
        if (job?.timer) clearTimeout(job.timer);
        this.removeWorker(worker);
        if (!ready) reject(err);
        if (job) job.reject(err instanceof Error ? err : new Error(String(err)));
        if (!this.destroyed && this.workers.size < this.maxWorkers) {
          void this.spawnWorker().catch((spawnErr) => {
            void spawnErr;
          });
        }
      });
      worker.on("exit", (code) => {
        const job = this.inflight.get(worker);
        this.inflight.delete(worker);
        if (job?.timer) clearTimeout(job.timer);
        this.removeWorker(worker);
        if (job) {
          job.reject(new Error(`Parse worker exited unexpectedly with code ${code}`));
        }
        if (!ready) {
          reject(new Error(`Parse worker exited during startup with code ${code}`));
        }
      });

      worker.postMessage({
        type: "load-grammars",
        languages: this.languages,
        grammarBuffers: this.grammarBuffers,
      });
    });
  }

  private removeWorker(worker: Worker): void {
    this.workers.delete(worker);
    this.parseCounts.delete(worker);
    const idx = this.idle.indexOf(worker);
    if (idx >= 0) this.idle.splice(idx, 1);
  }

  private recycleWorker(worker: Worker): void {
    this.removeWorker(worker);
    void worker.terminate();
    if (!this.destroyed && this.workers.size < this.maxWorkers) {
      void this.spawnWorker().catch((err) => {
        void err;
      });
    }
  }

  parse(task: ParseTask): Promise<ExtractionResult> {
    if (this.destroyed) {
      return Promise.reject(new Error("Parse pool destroyed"));
    }
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.queue.push({ id, task, resolve, reject, timer: null });
      this.drain();
    });
  }

  private drain(): void {
    if (this.destroyed) return;
    if (
      this.queue.length > this.idle.length &&
      this.workers.size < this.maxWorkers
    ) {
      void this.spawnWorker().catch((err) => {
        void err;
      });
    }
    while (this.idle.length > 0 && this.queue.length > 0) {
      const worker = this.idle.pop()!;
      const job = this.queue.shift()!;
      this.inflight.set(worker, job);
      const timeoutMs = BASE_TIMEOUT_MS + Math.floor(job.task.content.length / 1024) * 50;
      job.timer = setTimeout(() => {
        this.inflight.delete(worker);
        this.removeWorker(worker);
        void worker.terminate();
        job.reject(new Error(`Parse timed out after ${timeoutMs}ms for ${job.task.filePath}`));
        if (!this.destroyed && this.workers.size < this.maxWorkers) {
          void this.spawnWorker().catch((err) => {
            void err;
          });
        }
      }, timeoutMs);
      job.timer.unref?.();
      worker.postMessage({
        type: "parse",
        id: job.id,
        filePath: job.task.filePath,
        content: job.task.content,
        language: job.task.language,
      });
    }
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    const allWorkers = [...this.workers];
    this.workers.clear();
    this.idle.length = 0;
    for (const job of [...this.inflight.values(), ...this.queue]) {
      if (job.timer) clearTimeout(job.timer);
      job.reject(new Error("Parse pool destroyed"));
    }
    this.inflight.clear();
    this.queue.length = 0;
    await Promise.all(allWorkers.map((w) => w.terminate()));
  }
}

export async function parseFilesBatch(
  tasks: readonly ParseTask[],
): Promise<Map<string, ExtractionResult>> {
  const results = new Map<string, ExtractionResult>();
  if (!tasks.length) return results;

  const languages = [...new Set(tasks.map((t) => t.language))];
  const poolSize = resolveParsePoolSize(tasks.length);

  if (poolSize <= 1 || tasks.length <= 24) {
    await loadGrammarsForLanguages(languages);
    for (const task of tasks) {
      results.set(task.filePath, extractFromSource(task.filePath, task.content, task.language));
    }
    return results;
  }

  const pool = new ParseWorkerPool(poolSize);
  try {
    await pool.init(languages);
    const settled = await Promise.all(
      tasks.map(async (task) => {
        try {
          const res = await pool.parse(task);
          return { filePath: task.filePath, res };
        } catch (err) {
          // Single-file fallback in main thread on worker crash/timeout
          await loadGrammarsForLanguages([task.language]);
          const fallback = extractFromSource(task.filePath, task.content, task.language);
          if (err instanceof Error) {
            fallback.errors.push({
              message: `Worker fallback (${err.message})`,
              filePath: task.filePath,
              severity: "warning",
              code: "worker_fallback",
            });
          }
          return { filePath: task.filePath, res: fallback };
        }
      }),
    );
    for (const { filePath, res } of settled) {
      results.set(filePath, res);
    }
  } finally {
    await pool.destroy();
  }
  return results;
}
