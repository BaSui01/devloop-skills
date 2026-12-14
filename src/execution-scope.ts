import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readlinkSync, readdirSync, renameSync, rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { directoryRules, ignored, type IgnoreRule } from "./extraction/scanner.js";
import { checkRelative } from "../scripts/tasks-state.mjs";
import { projectPath } from "../scripts/project-files.mjs";

type Snapshot = Map<string, string>;
const excluded = /^(\.git|\.hg|\.svn|node_modules|vendor|build|dist|target|coverage|__pycache__|\.next|\.cache|\.venv|out)$/;
const privateFile = /^(\.env(?:\.|$)|\.npmrc$)|\.(pem|p12|key|log|tsbuildinfo)$/i;
const alwaysProtected = /(^|\/)(?:\.git|\.codex|\.snow|\.agents|\.github|tests?|__tests__|spec|e2e|AGENTS\.md|GEMINI\.md|ROLE\.md|\.gitignore|\.devloopignore)(\/|$)|(?:\.spec|\.test|_test|Test)\.[\w]+$/i;
const isWithin = (file: string, scope: string) => scope === "." || file === scope || file.startsWith(scope + "/");
const digest = (file: string) => {
  const stat = lstatSync(file);
  if (stat.isSymbolicLink()) return "link:" + readlinkSync(file);
  if (!stat.isFile()) throw new Error("Unsupported file in workspace: " + file);
  return String(stat.mode & 0o777) + ":" + createHash("sha256").update(readFileSync(file)).digest("hex");
};

function walk(root: string, destination?: string): Snapshot {
  const snapshot: Snapshot = new Map();
  function visit(prefix: string, parent: readonly IgnoreRule[]) {
    const entries = readdirSync(join(root, prefix), { withFileTypes: true });
    const rules = directoryRules(root, prefix, entries, parent);
    for (const entry of entries) {
      const file = prefix + entry.name;
      // Snow CLI creates this file on first use. It can contain per-machine MCP secrets.
      // Neither copy user credentials to the scratch checkout nor promote its generated settings.
      if (file === ".snow/settings.json") continue;
      if (excluded.test(entry.name) || privateFile.test(entry.name) || ignored(rules, file, entry)) continue;
      if (/^\.agents\/state(?:\/|$)/.test(file) || /^\.snow\/(?:history|logs|sessions|team-worktree)(?:\/|$)/.test(file)) continue;
      if (entry.isDirectory()) {
        visit(file + "/", rules);
        continue;
      }
      const from = join(root, file);
      if (entry.isSymbolicLink() && destination) continue;
      snapshot.set(file, digest(from));
      if (destination) {
        const to = join(destination, file);
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(from, to, constants.COPYFILE_EXCL);
      }
    }
  }
  visit("", []);
  return snapshot;
}

function pending(root: string) {
  const git = spawnSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1",
    "-z", "--untracked-files=all", "--no-renames", "--", "."],
    { cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 15000 });
  if (git.status !== 0) {
    if (lstatSync(join(root, ".git"), { throwIfNoEntry: false })) throw new Error("Cannot inspect pending Git changes");
    return new Set<string>();
  }
  return new Set(git.stdout.split("\0").filter(Boolean).map((line) => line.slice(3)));
}

// Give reviewers a local baseline. The copy has no link to the user's Git history or remotes.
function baseline(root: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  for (const command of [["init", "-q"], ["add", "."], ["commit", "--allow-empty", "-qm", "DevLoop source baseline"]]) {
    const result = spawnSync("git", ["-c", "user.name=DevLoop", "-c", "user.email=workspace@example.invalid",
      "-c", "core.hooksPath=.git/no-hooks", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...command],
      { cwd: root, env, timeout: 30000, windowsHide: true });
    if (result.status !== 0) throw new Error("Could not prepare isolated Git baseline");
  }
}

function changes(before: Snapshot, after: Snapshot) {
  return [...new Set([...before.keys(), ...after.keys()])].filter((file) => before.get(file) !== after.get(file));
}

type Ownership = { scope: string[]; protectedFiles: string[]; changes: Record<string, string | null> };

export function workspace(root: string, owner: Ownership, isolated: boolean) {
  const scope = owner.scope.map((p) => posix.normalize(checkRelative(p)).replace(/\/$/, ""));
  const dirty = pending(root);
  const scratch = isolated ? mkdtempSync(join(tmpdir(), "devloop-run-")) : null;
  const project = scratch ?? root;
  const close = () => { if (scratch) rmSync(scratch, { recursive: true, force: true }); };
  try {
    const original = walk(root, scratch ?? undefined);
    if (scratch) baseline(scratch);
    let last = original;
    function validate(readOnly: boolean) {
      const after = walk(project);
      const changed = changes(last, after);
      if (readOnly && changed.length) throw new Error("Source changed in read-only assignment: " + changed.join(", "));
      for (const file of changed) {
        if (!scope.some((path) => isWithin(file, path))) throw new Error("Out-of-scope edit: " + file);
        if (alwaysProtected.test(file) || owner.protectedFiles.some((p) => isWithin(file, posix.normalize(p).replace(/\/$/, "")))) {
          throw new Error("Protected file changed: " + file);
        }
        if (dirty.has(file) && owner.changes[file] !== (original.get(file) ?? null)) {
          throw new Error("Pending Git changes protected: " + file);
        }
        if (after.get(file)?.startsWith("link:") || last.get(file)?.startsWith("link:")) throw new Error("Symlink edit rejected: " + file);
        if (!after.has(file) && !scope.includes(file)) throw new Error("Deletion requires an explicit file scope: " + file);
      }
      last = after;
    }

    function integrate() {
      const changed = changes(original, last);
      const check = (file: string) => {
        const target = projectPath(root, file);
        const actual = lstatSync(target, { throwIfNoEntry: false });
        if ((actual && digest(target)) !== original.get(file)) throw new Error("Workspace conflict: " + file);
        if (actual && actual.nlink > 1) throw new Error("Hardlinked target refused: " + file);
        return target;
      };
      if (scratch) {
        // Preflight the whole patch first. Recheck each target immediately before promotion.
        changed.forEach(check);
        for (const file of changed) {
          const target = check(file);
          if (!last.has(file)) rmSync(target);
          else {
            mkdirSync(dirname(target), { recursive: true });
            const temp = target + ".devloop-" + randomUUID();
            try {
              copyFileSync(projectPath(scratch, file), temp, constants.COPYFILE_EXCL);
              if (digest(temp) !== last.get(file)) throw new Error("Source changed during integration: " + file);
              check(file);
              renameSync(temp, target);
            } finally {
              rmSync(temp, { force: true });
            }
          }
        }
      }
      for (const file of changed) {
        Object.defineProperty(owner.changes, file, { value: last.get(file) ?? null, enumerable: true, configurable: true });
      }
      return changed;
    }
    return { project, validate, integrate, close };
  } catch (error) {
    close();
    throw error;
  }
}
