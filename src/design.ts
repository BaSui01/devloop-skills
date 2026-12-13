import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import ts from "typescript";
import { scan } from "../scripts/context/sources.mjs";
import { extract } from "../scripts/context/evidence.mjs";
import { projectPath } from "../scripts/project-files.mjs";
import { inspectVisual } from "../scripts/visual.mjs";

type Ref = { file: string; line: number };
type Component = { name: string; count: number; usages: (Ref & { props: string[] })[]; definitions: Ref[] };
type Signal = Ref & { rule: string };

export function designCatalog(root: string) {
  const components = new Map<string, Component>();
  const tokens: (Ref & { value: string })[] = [], layout: (Ref & { value: string })[] = [];
  const accessibility: Signal[] = [], warnings: string[] = [];
  const references = new Set<string>();
  const entry = (name: string) => {
    let item = components.get(name);
    if (!item) {
      item = { name, count: 0, usages: [], definitions: [] };
      components.set(name, item);
    }
    return item;
  };

  const { fingerprint } = scan(root, null, (file: string, text: string, partial: boolean) => {
    if (!/\.(?:[jt]sx?|css|scss|less|vue|svelte|html|astro)$/i.test(file)) return {};
    const facts = extract(file, text, partial);
    if (facts.legacy || facts.tests) return {};
    if (partial) warnings.push(file + ": truncated at 256 KiB");
    if (facts.styles || facts.pages) references.add(file);
    for (const [value, line] of facts.tokens ?? []) tokens.push({ file, line, value });
    for (const [value, line] of facts.media ?? []) layout.push({ file, line, value });
    if (facts.styles) {
      for (const [i, line] of text.split(/\r?\n/).entries()) {
        for (const [value] of line.matchAll(/\b(?:display:\s*(?:inline-)?(?:flex|grid)|flex-direction:\s*(?:row|column)(?:-reverse)?|grid-template-columns:\s*[\w.,%()\s-]{1,90})/g)) {
          layout.push({ file, line: i + 1, value });
        }
      }
    }
    if (!/\.[jt]sx?$/.test(file)) {
      for (const [name, line] of facts.components ?? []) {
        const item = entry(name);
        item.count++;
        item.usages.push({ file, line, props: [] });
      }
      return {};
    }
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const at = (node: ts.Node) => ({ file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });
    function walk(node: ts.Node) {
      if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isVariableDeclaration(node)) &&
        node.name && ts.isIdentifier(node.name) && /^[A-Z]/.test(node.name.text)) {
        entry(node.name.text).definitions.push(at(node));
      }
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const name = node.tagName.getText(source);
        const props = node.attributes.properties.filter(ts.isJsxAttribute).map(attr => attr.name.getText(source));
        if (/^[A-Z]/.test(name)) {
          const item = entry(name);
          item.count++;
          if (item.usages.length < 100) item.usages.push({ ...at(node), props: props.slice(0, 50) });
          references.add(file);
        }
        const has = (attribute: string) => props.includes(attribute);
        const warn = (rule: string) => accessibility.push({ ...at(node), rule });
        if (!node.attributes.properties.some(ts.isJsxSpreadAttribute)) {
          if (name === "img" && !has("alt")) warn("image-alt");
          if (["div", "span"].includes(name) && has("onClick") && (!has("role") || !has("tabIndex") || !has("onKeyDown"))) warn("keyboard-activation");
          if (["textarea", "input", "select"].includes(name) && !["aria-label", "aria-labelledby", "id"].some(has)) warn("check-accessible-name");
        }
      }
      ts.forEachChild(node, walk);
    }
    walk(source);
    return {};
  });
  return { fingerprint, components: [...components.values()].filter(item => item.count).sort((a, b) => b.count - a.count),
    references: [...references].sort(), tokens, layout, accessibility, warnings };
}

type Change = { selector: string; property: string; before: unknown; after: unknown };
type Frame = { changes: Change[]; issues: string[] };
type Patch = { selector: string; property: string; from: string; to: string; start: number };

function candidates(css: string, frames: Frame[]) {
  const patches: Patch[] = [];
  // Match a unique flat rule and a literal declaration. Skip nested, conditional,
  // grouped or dynamic declarations rather than guessing at the cascade.
  const flat = css.replace(/\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, value => " ".repeat(value.length));
  if (!frames.length || frames.some(frame => frame.issues.some(message =>
    !["Pixel change exceeds tolerance", "Style or geometry changed"].includes(message)))) return [];
  for (const c of frames[0].changes) {
    const { selector, property, before, after } = c;
    if (!/^[#.]?[a-zA-Z_][\w-]*$/.test(selector) ||
        !/^styles\.(?:gap|padding|margin|borderRadius|fontSize|lineHeight|letterSpacing)$/.test(property) ||
        typeof before !== "string" || typeof after !== "string" ||
        ![before, after].every(value => /^\d{1,3}(?:\.\d{1,3})?px$/.test(value))) continue;
    if (!frames.every(frame => frame.changes.some(change => change.selector === selector && change.property === property &&
      change.before === before && change.after === after))) continue;
    const name = property.slice(7).replace(/[A-Z]/g, s => "-" + s.toLowerCase());
    const rules = [...flat.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(match => match[1].trim() === selector);
    if (rules.length !== 1) continue;
    const rule = rules[0];
    const offset = rule.index! + rule[1].length + 1;
    const prior = flat.slice(0, rule.index);
    if ((prior.match(/{/g) ?? []).length !== (prior.match(/}/g) ?? []).length) continue;
    const decl = [...rule[2].matchAll(/(?:^|;)\s*([\w-]+)\s*:\s*([^;]+)(?=;|$)/g)].filter(match => match[1] === name);
    if (decl.length !== 1 || decl[0][2].trim() !== after) continue;
    const start = offset + decl[0].index! + decl[0][0].lastIndexOf(after);
    if (css.slice(start, start + after.length) === after) patches.push({ selector, property: name, from: after, to: before, start });
  }
  return patches;
}

function cssSource(root: string, relative: string) {
  if (!relative.endsWith(".css") || relative.split(/[\\/]/).some(part => part.startsWith(".") || part === "node_modules")) {
    throw new Error("Use one project-relative source CSS file");
  }
  const path = projectPath(root, relative);
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 512 * 1024) throw new Error("Expected a standalone CSS file up to 512 KiB");
  const bytes = readFileSync(path);
  const text = bytes.toString("utf8");
  if (!Buffer.from(text).equals(bytes)) throw new Error("Expected UTF-8 CSS");
  return { text, mode: stat.mode, path };
}

function replace(root: string, relative: string, before: string, after: string) {
  const { path, mode } = cssSource(root, relative);
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, after, { mode, flag: "wx" });
    if (cssSource(root, relative).text !== before) throw new Error("CSS changed concurrently; review local changes");
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

export async function repairVisual(args: string[]) {
  const compare = ["compare"];
  let root = process.cwd(), css = "", apply = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--apply") apply = true;
    else if (args[i] === "--css") css = args[++i] ?? "";
    else {
      if (args[i] === "--project") root = args[i + 1];
      compare.push(args[i]);
    }
  }
  root = realpathSync(root);
  const { text } = cssSource(root, css);
  const before = await inspectVisual(compare);
  const patches = candidates(text, before.frames);
  const details = { css, patches, before: before.report, after: null as string | null };
  if (before.ok || patches.length !== 1 || !apply) {
    const status = before.ok ? "matched" : patches.length === 1 ? "proposed" : "manual-review";
    return { ...details, ok: before.ok, status };
  }
  const { start, from, to } = patches[0];
  const candidate = text.slice(0, start) + to + text.slice(start + from.length);
  replace(root, css, text, candidate);
  let ok = false;
  try {
    const after = await inspectVisual(compare);
    if (cssSource(root, css).text !== candidate) throw new Error("CSS changed during verification");
    details.after = after.report;
    ok = after.ok;
  } finally {
    if (!ok) replace(root, css, candidate, text);
  }
  return { ...details, ok, status: ok ? "repaired" : "rolled-back" };
}

export async function runDesign(argv: string[]) {
  const [action, ...args] = argv;
  if (args.includes("--help") || args.includes("-h")) {
    return console.log("components [--project DIR] [--json]\nvisual repair --css relative.css --name ID --url URL [--apply] [visual compare options]");
  }
  if (action === "components") {
    const { values } = parseArgs({ args, options: { project: { type: "string" }, json: { type: "boolean" } } });
    const data = designCatalog(realpathSync(values.project ?? "."));
    if (values.json) console.log(JSON.stringify(data));
    else {
      console.log(data.components.length, "components,", data.tokens.length, "style values,", data.layout.length, "layout observations");
      for (const c of data.components) console.log(c.name, c.count, "uses;", c.usages[0].file + ":" + c.usages[0].line);
      for (const item of data.accessibility) console.log("Review", item.rule, item.file + ":" + item.line);
      for (const warning of data.warnings) console.warn(warning);
    }
    return data;
  }
  if (action !== "repair") throw new Error("Expected components or repair");
  const result = await repairVisual(args);
  console.log(JSON.stringify(result, null, args.includes("--json") ? undefined : 2));
  if (!result.ok && result.status !== "proposed") process.exitCode = 1;
  return result;
}
