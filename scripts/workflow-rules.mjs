import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { assertDestination } from "./managed-files.mjs";

// Old releases wrote identical workflow blocks at every scope. Only migrate
// exact originals; an edited block may contain project-specific instructions.
const originals = new Set([
  "ea45fc8115352489af845a49c6689bf42a5d71a4fc400fabecf50c1cfdf93eaa", // 0.3.0
  "9639a05bc53ffbf110d23c0964f93b3f699fa31c0c230678f3055ee6f2ac1ad6", // 0.4.0
  "6634c5add2dac4761d3658ce681968025dd77ef2e6d863b71a68feea165ce396", // 0.4.1
  "49bb8b661bf56fc431c70555c53f55508e1996f15e714baf91f70e2ba48c78de", // 0.4.2
  // Split global, project and reference blocks from the local scope fix.
  "91747e20c991412c13d2c9393fc8d12830e84c2c8da590f37575c37a020d1781",
  "d270fdcaea4f09260e6335e063654a08a858a15998dcfcb097bb588cdd158cda",
  "8077f71eb8bcb4393819f467e85dff19e342715cacb11d3088b391e27b699d5f",
]);
const marker = /<!-- devloop-skills:(workflow|project):(start|end) -->/g;
const previousBlock = /<!-- ([\w-]+):(workflow|project):start -->[\s\S]*?<!-- \1:\2:end -->/g;
const normalize = (s) => s.replace(/\r\n/g, "\n");
const digest = (s) => createHash("sha256").update(normalize(s)).digest("hex");

function merge(before, template, known) {
  const eol = before.includes("\r\n") ? "\r\n" : "\n";
  const replacement = template.replace(/\n/g, eol);
  // Only exact archived blocks belong to us. Don't rewrite another tool's comments.
  const text = before.replace(previousBlock, (block) => originals.has(digest(block)) ? replacement : block);
  const markers = [...text.matchAll(marker)];
  if (!markers.length) {
    if (!template && before !== text) return { status: "legacy copy", next: text.trim() ? text : null };
    if (!template) return { status: "absent" };
    const gap = text && !text.endsWith(eol + eol) ? (text.endsWith(eol) ? eol : eol + eol) : "";
    return { status: "missing", next: text + gap + replacement + eol };
  }
  let pos = 0, next = "";
  for (let i = 0; i < markers.length; i += 2) {
    const start = markers[i], end = markers[i + 1];
    if (start[2] !== "start" || end?.[2] !== "end" || end[1] !== start[1]) {
      return { status: "malformed markers, preserved", conflict: true };
    }
    const stop = end.index + end[0].length;
    const current = text.slice(start.index, stop);
    if (!known.has(digest(current))) return { status: "customized block, preserved", conflict: true };
    next += text.slice(pos, start.index);
    if (i === 0) next += replacement;
    pos = stop;
  }
  next += text.slice(pos);
  if (next === before) return { status: "current" };
  if (!template) return { status: "legacy copy", next: next.trim() ? next : null };
  return { status: markers.length > 2 ? "duplicate blocks" : "outdated block", next };
}

export function inspectRules(repoRoot, entries, scope, projectDir) {
  const templates = { global: "GLOBAL_RULES.md", project: "PROJECT_RULES.md", reference: "PROJECT_WORKFLOW.md" };
  const blocks = { legacy: "" };
  const known = new Set(originals);
  for (const [kind, name] of Object.entries(templates)) {
    const body = normalize(readFileSync(join(repoRoot, "templates", name), "utf8")).trim();
    const key = kind === "project" ? "project" : "workflow";
    if (!body.startsWith("<!-- devloop-skills:" + key + ":start -->") ||
        !body.endsWith("<!-- devloop-skills:" + key + ":end -->") || [...body.matchAll(marker)].length !== 2) {
      throw new Error("Invalid DevLoop markers in " + name);
    }
    blocks[kind] = body;
    known.add(digest(body));
  }
  return entries.map((entry) => {
    assertDestination({ scope, projectDir }, entry.file);
    const before = existsSync(entry.file) ? readFileSync(entry.file, "utf8") : "";
    const kind = entry.kind ?? scope;
    return { ...entry, kind, before, ...merge(before, blocks[kind], known) };
  });
}

export function applyRules(plans, scope, projectDir, dryRun) {
  console.log("\n[rules]");
  for (const plan of plans) {
    const { file, kind, before, next, status, conflict } = plan;
    if (conflict) {
      console.warn("  " + status + ": " + file);
      continue;
    }
    if (next === undefined) continue;
    console.log("  " + (dryRun ? "would " : "") + (next === null ? "remove" : "update") + " (" + kind + ", " + status + "): " + file);
    if (dryRun) continue;
    assertDestination({ scope, projectDir }, file);
    const haveFile = existsSync(file);
    if ((haveFile ? readFileSync(file, "utf8") : "") !== before) throw new Error("Rules changed during sync: " + file);
    if (next === null) {
      rmSync(file);
      continue;
    }
    mkdirSync(dirname(file), { recursive: true });
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      writeFileSync(temp, next, { flag: "wx", mode: haveFile ? statSync(file).mode & 0o777 : 0o644 });
      renameSync(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
  }
}
