import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

// Follow no links in a project, including dangling ones. A skill itself may be
// a link, in which case only its link target string is compared or removed.
export function assertDestination({ scope, projectDir }, path, allowLeaf = false) {
  const root = scope === "project" ? resolve(projectDir) : dirname(dirname(path));
  let cursor = resolve(path);
  if (scope === "project" && !cursor.startsWith(root.endsWith(sep) ? root : root + sep)) {
    throw new Error("Destination outside project: " + path);
  }
  if (allowLeaf) cursor = dirname(cursor);
  while (cursor !== root) {
    const stat = lstatSync(cursor, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) throw new Error("Refusing symlink destination: " + cursor);
    if (cursor === resolve(path) && stat && (!stat.isFile() || stat.nlink !== 1)) {
      throw new Error("Expected an unlinked regular file: " + cursor);
    }
    cursor = dirname(cursor);
  }
}

function sha(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function fingerprint(path, normalize = false) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  if (stat.isSymbolicLink()) return "link:" + sha(readlinkSync(path));
  if (stat.isFile()) {
    const bytes = readFileSync(path);
    return sha(normalize ? bytes.toString("utf8").replace(/\r\n/g, "\n") : bytes);
  }
  if (!stat.isDirectory()) return "special";
  return sha(JSON.stringify(readdirSync(path).sort().map((name) =>
    [name, fingerprint(join(path, name), normalize)])));
}

// The 0.3.0 lock recorded selection but no hashes. Only adopt exact originals
// from tag v0.3.0, with CRLF normalized for Git checkouts on Windows.
const ORIGINALS = {
  "skills/backend-engineering": "ef7b8b5520caa91569398d108f334d393780fa60b6f903f6b9200a1f610232c6",
  "skills/browser-devtools-debugging": "00b2fb202ad75b334bfee818e67968431677b63951d9fd6a01eeb769bc5e2e09",
  "skills/decision-notes": "c70255c9979b938ca71671828bc1d0a9e6efab974e100202fbdd77c234ff7b3f",
  "skills/diagnosing-bugs": "eb8b891756859f43d656a56212b1dedd83cd76a31910bf12f349ef386844a1a5",
  "skills/grilling": "67802d1393ddcc98cf4e28a4ac07ed81a555d87b08a707e56483fc77073f820a",
  "skills/handoff": "022f374e1571fb5fd1598459e616f2985d21d6a4cb49139c764d99c3987c6774",
  "skills/modern-web-guidance": "822e5b260a6af8fc7b48e9ba68a9f3aeae944e9a4c6f3063af19cbabcf43f098",
  "skills/plan-execute": "841d40c03fbd85276e288de742fb58bc592245a0796e2ef6ea4dd3cc261112d4",
  "skills/react-typescript-engineering": "0f03868eac662cdc42d11b5d8bd97098127ad258c8362eb9935cf72cc580be7e",
  "skills/retro": "5a2bfe1eed24dd1fc1fbfb8097306f2cd23756e13a6581021a64ad830ed907ba",
  "skills/skill-install": "40db30258697af2f984114d6361d705b7bf767f6b8cda3acd046c32c0f449f7e",
  "skills/subagent-orchestration": "367797e56686eea20fee46de6c8509035f2ff79ca39c0ec13aaa90a2f0ae8b63",
  "skills/ui-verification": "ad613ef5d09bac9a38c2e5d56f31613c93f9c53216d3d4da7b018e8fcc8c532e",
  "templates/codex-agents/browser-verifier.toml": "25c1b695fa015e602480a02c0df4224c03f779d7997ab96a95f952fe255c023c",
  "templates/codex-agents/implementer.toml": "4e30077396721472e52751ee6fe2081e6af9139bb4512dd21fdbe127d3a7838d",
  "templates/codex-agents/researcher.toml": "b1b90901fd94905bf83d1bce0346be60ab4bf1f199a595e55c0c8d8010e298f5",
  "templates/codex-agents/reviewer.toml": "b3f7d4f2f32610d268c5688a5fed9e8e5ce48b7832c1e5137d5227df5068656b",
  "templates/snow-agents/subagents.json": "98cbca902debf7ce943bdb8957bada215639f8cf368d04bb2e7c8842544f4b2f",
  "scripts/snow-workflow-hook.mjs": "10a7585b1eda808497aa0c26fd5e0b4b571ee1d0912c402bea9a0ab5732a6d91"
};

function keyFor(opts, dest) {
  return opts.scope === "project" ? relative(opts.projectDir, dest).split(sep).join("/") : resolve(dest);
}

export function readOwnership(opts, path, legacyItems) {
  assertDestination(opts, path);
  if (!lstatSync(path, { throwIfNoEntry: false })) return { managed: {} };
  const lock = JSON.parse(readFileSync(path, "utf8"));
  if (lock?.package !== "devloop-skills" || lock.scope !== opts.scope) {
    throw new Error("Unrecognized DevLoop lock: " + path);
  }
  if (lock.managed && typeof lock.managed === "object" && !Array.isArray(lock.managed)) {
    for (const record of Object.values(lock.managed)) {
      if (Array.isArray(record?.owners)) record.owners = record.owners.map((id) => id === "snow" ? "snow-cli" : id);
      if (!/^(?:link:)?[a-f0-9]{64}$/.test(record?.digest) || !Array.isArray(record.owners) ||
          !record.owners.length || !record.owners.every((id) => ["codex", "antigravity", "snow-cli", "snow-app"].includes(id))) {
        throw new Error("Invalid DevLoop ownership record: " + path);
      }
    }
    return lock;
  }
  if (lock.version !== "0.3.0" || !Array.isArray(lock.skills)) {
    throw new Error("Invalid DevLoop ownership records: " + path);
  }
  lock.managed = {};
  for (const { src, dest, owners } of legacyItems(lock)) {
    assertDestination(opts, dest, true);
    const original = ORIGINALS[relative(opts.repoRoot, src).split(sep).join("/")];
    if (!original) continue;
    const live = fingerprint(dest);
    const linked = live?.startsWith("link:") && resolve(dirname(dest), readlinkSync(dest)) === resolve(src);
    if (linked || live === original || (live && fingerprint(dest, true) === original)) {
      lock.managed[keyFor(opts, dest)] = { digest: live, owners };
    }
  }
  return lock;
}

export function writeLock(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + "." + randomUUID();
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function reconcile(opts, items, managed, apply) {
  // Paths come exclusively from the adapters and bundled skills. A lock is not
  // an instruction to remove any arbitrary path named in a repository.
  for (const { dest } of items) assertDestination(opts, dest, true);
  for (const { src, dest, owners, mode } of items) {
    const key = keyFor(opts, dest);
    const record = managed[key];
    if (!record && lstatSync(dest, { throwIfNoEntry: false })) {
      console.warn("  preserved unmanaged item: " + dest);
      continue;
    }
    const digest = fingerprint(dest);
    if (digest !== null && record.digest !== digest) {
      console.warn("  preserved changed item: " + dest);
      if (!apply) delete managed[key];
      continue;
    }
    if (!apply) {
      if (!record) continue;
      const remaining = record.owners.filter((owner) => !owners.includes(owner));
      if (remaining.length) {
        record.owners = remaining;
        continue;
      }
      if (digest !== null) {
        if (!opts.dryRun) rmSync(dest, { recursive: true, force: true });
        console.log("  " + (opts.dryRun ? "would remove: " : "removed: ") + dest);
      }
      delete managed[key];
      continue;
    }
    if (opts.dryRun) {
      console.log("  would " + mode + ": " + dest);
      continue;
    }
    mkdirSync(dirname(dest), { recursive: true });
    const nextOwners = [...new Set([...(record?.owners ?? []), ...owners])].sort();
    if (mode === "copy" && digest !== null && digest === fingerprint(src)) {
      managed[key] = { digest, owners: nextOwners };
      continue;
    }
    const temp = dest + ".devloop-" + randomUUID();
    try {
      const applied = apply(src, temp, mode);
      const staged = fingerprint(temp);
      if (digest !== null) rmSync(dest, { recursive: true, force: true });
      renameSync(temp, dest);
      managed[key] = { digest: staged, owners: nextOwners };
      console.log("  synced (" + applied + "): " + dest);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }
}
