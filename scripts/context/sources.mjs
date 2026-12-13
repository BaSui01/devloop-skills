import { createHash } from "node:crypto";
import { closeSync, openSync, readFileSync, readSync, readdirSync } from "node:fs";
import { join } from "node:path";

const OMIT = /^(?:node_modules|vendor|dist|build|target|coverage|out|generated|__pycache__|venv|Pods|bin-debug|bower_components)$/i;
const PRIVATE = /(?:^|[-_.])(?:env|secrets?|credentials?|passwords?|private[-_]?keys?|service[-_]?accounts?|id_rsa|kubeconfig)(?:[-_.]|$)/i;
const CONFIG = /^(?:\.editorconfig|\.prettier(?:rc)?(?:\.\w+)?|\.eslintrc(?:\.\w+)?|\.gitignore|\.devloopignore|Makefile|Dockerfile|go\.(mod|work|sum)|Cargo\.lock|Gemfile|gradlew|mvnw|pnpm-lock\.yaml|yarn\.lock|bun\.lock)$/i;
const SOURCE = /\.(?:[cm]?[jt]sx?|html?|vue|svelte|astro|css|s[ac]ss|less|go|java|kt[s]?|gradle|scala|py|rs|php|rb|cs|csproj|swift|dart|sh|sql|graphql|gql|proto|xml|mdx?|json[c]?|ya?ml|toml|ini|properties)$/i;
const PREVIEW = 256 * 1024;

export function digest(data) {
  return createHash("sha256").update(data).digest("hex");
}

// Slashless ignore patterns apply to any basename in the subtree. Patterns
// containing slashes are relative to the directory containing the ignore file.
function ignoreRules(folder, contents) {
  const rules = [];
  for (let pattern of contents.split(/\r?\n/)) {
    pattern = pattern.trim();
    if (!pattern || pattern.startsWith("#")) continue;
    const negate = pattern.startsWith("!");
    if (negate) pattern = pattern.slice(1);
    const directory = pattern.endsWith("/");
    if (directory) pattern = pattern.slice(0, -1);
    const anchored = pattern.includes("/");
    const parts = pattern.replace(/^\//, "").split("/");
    rules.push({ folder, negate, directory, anchored, parts });
  }
  return rules;
}

// Match wildcards without compiling untrusted patterns as regular expressions.
function matches(pattern, name) {
  let i = 0, j = 0, lastStar = -1, retry = 0;
  while (j < name.length) {
    if (pattern[i] === "*") {
      lastStar = i++;
      retry = j;
    } else if (pattern[i] === "?" || pattern[i] === name[j]) {
      i++;
      j++;
    } else if (lastStar >= 0) {
      i = lastStar + 1;
      j = ++retry;
    } else return false;
  }
  while (pattern[i] === "*") i++;
  return i === pattern.length;
}

function matchesPath(pattern, parts) {
  let positions = new Set([0]);
  for (const part of pattern) {
    if (positions.size === 0) return false;
    if (part === "**") {
      for (let i = Math.min(...positions); i <= parts.length; i++) positions.add(i);
    } else {
      const next = new Set();
      for (const i of positions) {
        if (i < parts.length && matches(part, parts[i])) next.add(i + 1);
      }
      positions = next;
    }
  }
  return positions.has(parts.length);
}

export function ignored(rules, relative, entry) {
  let result = false;
  for (const rule of rules) {
    if (rule.directory && !entry.isDirectory()) continue;
    const match = rule.anchored
      ? matchesPath(rule.parts, relative.slice(rule.folder.length).split("/"))
      : matches(rule.parts[0], entry.name);
    if (match) result = !rule.negate;
  }
  return result;
}

export function directoryRules(root, folder, entries, inherited) {
  const rules = [...inherited];
  for (const file of [".gitignore", ".devloopignore"]) {
    if (!entries.some((e) => e.name === file && e.isFile())) continue;
    rules.push(...ignoreRules(folder, readFileSync(join(root, folder, file), "utf8")));
  }
  return rules;
}

function* walk(root, folder = "", inherited = []) {
  const entries = readdirSync(join(root, folder), { withFileTypes: true });
  const rules = directoryRules(root, folder, entries, inherited);
  for (const entry of entries) {
    const name = entry.name;
    const path = folder + name;
    // Re-exported, generated contracts can be the project's public API.
    const contracts = name === "generated" && entry.isDirectory() &&
      /(?:^|\/)(?:contracts|api|schemas)(?:\/src)?\/$/i.test(folder);
    if ((name.startsWith(".") && !CONFIG.test(name)) || PRIVATE.test(name) || (OMIT.test(name) && !contracts)) continue;
    if (/[\x00-\x1f]/.test(name) || ignored(rules, path, entry)) continue;
    if (entry.isDirectory()) {
      yield* walk(root, path + "/", rules);
    } else if (entry.isFile() && (SOURCE.test(name) || CONFIG.test(name))) {
      if (!/\.min\.[cm]?[jt]s$|\.min\.css$|^AGENTS\.md$/i.test(name)) yield path;
    }
  }
}

// Hash the complete file, retaining only a bounded prefix for static analysis.
function readSource(path, buffer) {
  const fd = openSync(path, "r");
  const hash = createHash("sha256");
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (!n) break;
      hash.update(buffer.subarray(0, n));
      if (size < PREVIEW) chunks.push(Buffer.from(buffer.subarray(0, Math.min(PREVIEW - size, n))));
      size += n;
    }
  } finally {
    closeSync(fd);
  }
  return { hash: hash.digest("hex"), preview: Buffer.concat(chunks), truncated: size > PREVIEW };
}

export function scan(root, previous, extract) {
  const files = Object.create(null);
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const paths = [...walk(root)].sort();
  const hash = createHash("sha256");
  for (const path of paths) {
    const { hash: contentHash, preview, truncated } = readSource(join(root, path), buffer);
    hash.update(JSON.stringify([path, contentHash]));
    const old = previous?.files[path];
    if (old?.hash === contentHash) {
      files[path] = old;
    } else {
      const text = preview.includes(0) ? "" : preview.toString("utf8");
      files[path] = { hash: contentHash, facts: extract(path, text, truncated) };
    }
  }
  const changed = [...new Set([...Object.keys(previous?.files ?? {}), ...paths])]
    .filter((path) => previous?.files[path]?.hash !== files[path]?.hash).sort();
  return { files, fingerprint: hash.digest("hex"), changed };
}
