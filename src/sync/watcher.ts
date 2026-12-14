import { EventEmitter } from "node:events";
import { type FSWatcher, existsSync, readdirSync, watch } from "node:fs";
import { join } from "node:path";
import { isPathIgnored } from "../extraction/scanner.js";
import type { SyncResult } from "../extraction/types.js";
import { syncWorkspace } from "./sync-engine.js";

const DEFAULT_DEBOUNCE_MS = 300;
const LARGE_REPO_DEBOUNCE_MS = 1500;
const LARGE_REPO_FILE_THRESHOLD = 3000;

export interface FileWatcherOptions {
  dbPath?: string;
  debounceMs?: number;
  initialSync?: boolean;
  onSync?: (result: SyncResult) => void;
  onError?: (err: Error) => void;
}

/**
 * Incremental workspace file watcher with adaptive debouncing that delegates
 * every batch of disk changes straight into `syncWorkspace(root, { paths })`.
 */
export class FileWatcher extends EventEmitter {
  private readonly watchers: FSWatcher[] = [];
  private readonly pendingPaths = new Set<string>();
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private syncing = false;
  private queuedResync = false;
  private closed = false;
  private readonly debounceMs: number;

  constructor(
    private readonly projectRoot: string,
    private readonly options: FileWatcherOptions = {},
  ) {
    super();
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  }

  async start(): Promise<void> {
    if (this.closed) return;

    let effectiveDebounce = this.debounceMs;
    if (this.options.initialSync !== false) {
      const initial = await syncWorkspace(this.projectRoot, { dbPath: this.options.dbPath });
      if (!this.options.debounceMs && initial.filesScanned >= LARGE_REPO_FILE_THRESHOLD) {
        effectiveDebounce = LARGE_REPO_DEBOUNCE_MS;
      }
      this.options.onSync?.(initial);
      this.emit("sync", initial);
    }

    const supportsRecursive = process.platform === "win32" || process.platform === "darwin";
    if (supportsRecursive) {
      const w = watch(this.projectRoot, { recursive: true }, (_event, filename) => {
        if (!filename) return;
        this.enqueueChange(String(filename), effectiveDebounce);
      });
      w.on("error", (err) => this.handleError(err));
      this.watchers.push(w);
    } else {
      this.attachDirWatchersRecursive(this.projectRoot, "", effectiveDebounce);
    }
  }

  private attachDirWatchersRecursive(absDir: string, relPrefix: string, debounceMs: number): void {
    if (this.closed || !existsSync(absDir)) return;
    const w = watch(absDir, (_event, filename) => {
      if (!filename) return;
      const rel = relPrefix ? `${relPrefix}/${String(filename)}` : String(filename);
      this.enqueueChange(rel, debounceMs);
    });
    w.on("error", (err) => this.handleError(err));
    this.watchers.push(w);

    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (entry.name.startsWith(".") && entry.name !== ".github") continue;
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (isPathIgnored(this.projectRoot, rel, true)) continue;
      this.attachDirWatchersRecursive(join(absDir, entry.name), rel, debounceMs);
    }
  }

  private enqueueChange(rawPath: string, debounceMs: number): void {
    if (this.closed) return;
    const norm = rawPath.replaceAll("\\", "/").replace(/^\.\//, "");
    if (!norm || norm.startsWith(".agents/") || norm.startsWith(".git/")) return;
    this.pendingPaths.add(norm);

    if (this.debounceTimer) clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.flushPending();
    }, debounceMs);
  }

  async flushPending(): Promise<SyncResult | null> {
    if (this.closed || this.pendingPaths.size === 0) return null;
    if (this.syncing) {
      this.queuedResync = true;
      return null;
    }

    this.syncing = true;
    const paths = [...this.pendingPaths];
    this.pendingPaths.clear();

    try {
      const result = await syncWorkspace(this.projectRoot, {
        dbPath: this.options.dbPath,
        paths,
      });
      this.options.onSync?.(result);
      this.emit("sync", result);
      return result;
    } catch (err) {
      this.handleError(err);
      return null;
    } finally {
      this.syncing = false;
      if (this.queuedResync || this.pendingPaths.size > 0) {
        this.queuedResync = false;
        void this.flushPending();
      }
    }
  }

  private handleError(err: unknown): void {
    const error = err instanceof Error ? err : new Error(String(err));
    this.options.onError?.(error);
    if (this.listenerCount("error") > 0) {
      this.emit("error", error);
    }
  }

  close(): void {
    this.closed = true;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    for (const w of this.watchers) {
      w.close();
    }
    this.watchers.length = 0;
  }
}
