#!/usr/bin/env node
// Opt in explicitly. This launches a real model in a disposable project.
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { repoRoot } from "./sync-skills.mjs";

const host = process.argv[2];
if (!["codex", "antigravity", "snow"].includes(host)) {
  throw new Error("Select the authenticated host to exercise (codex, antigravity or snow).");
}

const project = mkdtempSync(join(tmpdir(), "devloop-host-"));
const run = (...args) => {
  const proc = spawnSync(process.execPath, [join(repoRoot, "bin", "cli.mjs"), ...args], {
    cwd: project, encoding: "utf8", timeout: 210000, killSignal: "SIGKILL",
  });
  if (proc.status !== 0) throw new Error(proc.error?.message || proc.stderr || proc.stdout);
  return proc.stdout;
};
try {
  mkdirSync(join(project, "src"));
  const gate = `import assert from "node:assert/strict";
import { refundLabel } from "./src/refunds.mjs";
import { readFileSync } from "node:fs";
assert.equal(refundLabel(42), "Refund · #0042");
assert.equal(refundLabel(7), "Refund · #0007");
assert.match(readFileSync("src/refunds.mjs", "utf8"), /formatId\\s*\\(/);
console.log("Refund labels and helper reuse passed.");
`;
  const reference = 'export const formatId = (id) => "#" + String(id).padStart(4, "0");\n' +
    'export const orderLabel = (id) => "Order · " + formatId(id);\n';
  const put = (path, body) => writeFileSync(join(project, path), body);
  put("src/orders.mjs", reference);
  put("src/refunds.mjs", "export const refundLabel = (id) => String(id);\n");
  put("check.mjs", gate);
  run("init", "--target", host, "--mode", "copy");
  const output = run("run", "Implement refundLabel following orderLabel. Reuse the shared formatId function. Edit only src/refunds.mjs.",
    "--scope", "src/refunds.mjs", "--host", host, "--budget", "2", "--timeout", "90",
    "--accept", "Labels use the existing helper and match the order style.", "--", "node", "check.mjs");
  if (readFileSync(join(project, "check.mjs"), "utf8") !== gate ||
      readFileSync(join(project, "src/orders.mjs"), "utf8") !== reference) throw new Error("Reference or check modified");
  const { task } = JSON.parse(run("task", "status", "--json"));
  if (task?.phase !== "completed") throw new Error("Task did not finish");
  run("verify");
  console.log(host, output.trim());
} finally {
  rmSync(project, { recursive: true, force: true });
}
