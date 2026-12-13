import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { launchChrome, sample } from "./visual/browser.mjs";
import { pixelDiff, measurementDiff } from "./visual/diff.mjs";

export const visualHelp = `Usage: devloop-skills visual capture|compare --url http://localhost:3000 --name orders [options]
  --project DIR          Project directory (default cwd)
  --reference-url URL    Compare to another captured path on the same origin
  --selector CSS         Measure a unique visible element (repeatable, default body)
  --viewport WIDTHxHEIGHT  Repeat to test more widths (defaults 1280x800 and 390x844)
  --theme light|dark     Repeat for both (default both)
  --click CSS            Click a unique element, in argument order
  --wait CSS             Wait for a visible element, in argument order
  --timeout MS           Time limit for each browser step (default 10000)
  --tolerance RATIO      Allowed fraction of changed pixels, 0 to 1 (default 0)
  --json                 Print structured observations and artifact paths

Provide the same URL, viewports, themes, selectors and actions on comparison.
Only loopback HTTP(S) targets are supported. Use DEVLOOP_CHROME to select Chrome.
Computed style or geometry changes, console errors and network failures fail even
within pixel tolerance. Each successful capture selects a new baseline.`;

function parse(argv) {
  const [mode, ...args] = argv;
  if (!["capture", "compare"].includes(mode)) throw new Error("Choose visual capture or compare");
  const values = { project: process.cwd(), timeout: 10000, tolerance: 0 };
  const selectors = new Set(), viewports = new Set(), themes = new Set(), actions = [];
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === "--json") continue;
    const value = args[++i];
    if (!value?.trim() || value.startsWith("--")) throw new Error("Missing value for " + flag);
    switch (flag) {
      case "--selector": selectors.add(value); break;
      case "--theme":
        if (!["light", "dark"].includes(value)) throw new Error("Choose light or dark");
        themes.add(value);
        break;
      case "--viewport": {
        const size = value.split("x").map(Number);
        if (!/^\d+x\d+$/.test(value) || !size.every((n) => n >= 100 && n <= 2560)) {
          throw new Error("Expected WIDTHxHEIGHT with dimensions from 100 to 2560");
        }
        viewports.add(size.join("x"));
        break;
      }
      case "--click": case "--wait": actions.push({ type: flag.slice(2), selector: value }); break;
      case "--name": case "--url": case "--project": case "--timeout": case "--tolerance": case "--reference-url":
        values[flag.slice(2)] = value;
        break;
      default: throw new Error("Unknown visual option " + flag);
    }
  }
  const { name, project } = values;
  if (!name || !/^[a-zA-Z0-9][\w-]{0,63}$/.test(name)) throw new Error("Use a short alphanumeric --name");
  const timeout = Number(values.timeout), tolerance = Number(values.tolerance);
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 120000) throw new Error("Expected timeout from 1 to 120000 ms");
  if (!(tolerance >= 0 && tolerance <= 1)) throw new Error("Expected pixel tolerance between 0 and 1");
  const url = new URL(values.url);
  if (!["http:", "https:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error("Expected loopback HTTP(S) URL without credentials, query or fragment");
  }
  const reference = new URL(values["reference-url"] ?? url.href);
  if ((mode !== "compare" && values["reference-url"]) || reference.origin !== url.origin ||
      reference.username || reference.password || reference.search || reference.hash) {
    throw new Error("Use --reference-url only to compare another path on the same origin");
  }
  if (!selectors.size) selectors.add("body");
  if (!themes.size) themes.add("light").add("dark");
  if (!viewports.size) viewports.add("1280x800").add("390x844");
  const frames = [];
  for (const item of [...viewports].sort()) {
    const [width, height] = item.split("x").map(Number);
    for (const theme of [...themes].sort()) frames.push({ id: item + "-" + theme, theme, viewport: { width, height } });
  }
  if (frames.length > 12 || selectors.size > 32 || actions.length > 32) throw new Error("Visual matrix exceeds 12 frames, 32 selectors or 32 actions");
  const recipe = { url: url.href, selectors: [...selectors].sort(), actions, frames };
  return { mode, root: realpathSync(project), name, recipe, reference: reference.href, timeout, tolerance };
}

function directory(root, ...parts) {
  let path = root;
  for (const part of parts) {
    path = join(path, part);
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (entry && !entry.isDirectory()) throw new Error("Unsafe visual directory " + path);
    if (!entry) mkdirSync(path, { mode: 0o700 });
  }
  return path;
}

function read(path, maxSize) {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry?.isFile() || entry.size > maxSize) throw new Error("Missing or unsafe visual baseline " + path);
  return readFileSync(path);
}

function write(path, data) {
  const temp = path + "." + randomUUID();
  try {
    writeFileSync(temp, data, { flag: "wx", mode: 0o600 });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function loadBaseline(dir, recipe) {
  const record = JSON.parse(read(join(dir, "baseline.json"), 4 * 1024 * 1024));
  if (!record.ok || record.mode !== "capture" || !/^capture-[\da-f-]{36}$/.test(record.id) ||
      JSON.stringify(record.recipe) !== JSON.stringify(recipe)) {
    throw new Error("Visual baseline does not match this URL, viewport, theme, selectors or actions");
  }
  if (!lstatSync(join(dir, record.id)).isDirectory()) throw new Error("Unsafe visual baseline directory");
  return record;
}

export async function inspectVisual(argv) {
  const { mode, name, root, recipe, reference, timeout, tolerance } = parse(argv);
  const visual = directory(root, ".agents", "state", "visual");
  if (!lstatSync(join(visual, ".gitignore"), { throwIfNoEntry: false })) write(join(visual, ".gitignore"), "*\n");
  const dir = directory(visual, name);
  const baseline = mode === "compare" ? loadBaseline(dir, { ...recipe, url: reference }) : null;
  const id = mode + "-" + randomUUID();
  const run = directory(dir, id);
  const local = (path) => relative(root, path).split(sep).join("/");
  const browser = await launchChrome();
  const report = { mode, id, name, recipe, reference, tolerance, browser: browser.version(), frames: [], report: local(join(run, "report.json")) };
  try {
    for (const frame of recipe.frames) {
      const { png, ...data } = await sample(browser, { ...recipe, ...frame, url: new URL(recipe.url), timeout });
      const file = frame.id + ".png";
      write(join(run, file), png);
      const result = { ...frame, ...data, screenshot: local(join(run, file)) };
      if (baseline) {
        const imagePath = join(dir, baseline.id, file);
        const expected = read(imagePath, 32 * 1024 * 1024);
        const { png: diffImage, ...pixels } = pixelDiff(expected, png, frame.viewport);
        const diffPath = join(run, frame.id + "-diff.png");
        write(diffPath, diffImage);
        const previous = baseline.frames.find((entry) => entry.id === frame.id);
        const changes = measurementDiff(previous.measurements, data.measurements);
        Object.assign(result, { pixels, changes, baseline: local(imagePath), diff: local(diffPath) });
        if (pixels.ratio > tolerance) result.issues.push("Pixel change exceeds tolerance");
        if (changes.length) result.issues.push("Style or geometry changed");
      }
      report.frames.push(result);
    }
  } finally {
    await browser.close();
  }
  report.ok = report.frames.every((frame) => !frame.issues.length);
  const json = JSON.stringify(report, null, 2) + "\n";
  write(join(run, "report.json"), json);
  if (mode === "capture" && report.ok) write(join(dir, "baseline.json"), json);
  return report;
}

export async function runVisual(argv) {
  if (!argv.length || argv.some((arg) => ["--help", "-h"].includes(arg))) return console.log(visualHelp);
  const report = await inspectVisual(argv);
  if (argv.includes("--json")) console.log(JSON.stringify(report));
  else {
    for (const frame of report.frames) {
      console.log(frame.id, frame.issues.length ? frame.issues.join(", ") : "passed", frame.screenshot);
      for (const change of frame.changes ?? []) console.log(change.selector, change.property, change.before, "->", change.after);
      if (frame.diff) console.log(frame.pixels.changed, "pixels changed.", frame.diff);
    }
    console.log(report.report);
  }
  if (!report.ok) process.exitCode = 1;
  return report;
}
