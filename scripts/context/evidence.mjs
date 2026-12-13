import { posix } from "node:path";

const FRAMEWORKS = new Map(Object.entries({
  react: "React", vue: "Vue", svelte: "Svelte", vite: "Vite", next: "Next.js",
  typescript: "TypeScript", express: "Express", fastify: "Fastify", nuxt: "Nuxt",
  "@angular/core": "Angular", "@nestjs/core": "NestJS", "react-native": "React Native",
  tailwindcss: "Tailwind CSS", "@mui/material": "MUI", antd: "Ant Design",
  "@tanstack/react-query": "TanStack Query", prisma: "Prisma", zod: "Zod",
  pg: "PostgreSQL", mysql2: "MySQL", mongodb: "MongoDB", mongoose: "Mongoose",
  redis: "Redis", ioredis: "Redis", sqlite3: "SQLite", axios: "Axios", i18next: "i18next",
  jest: "Jest", vitest: "Vitest", "@playwright/test": "Playwright",
}));

function nodePackage(text, add) {
  add("stack", "Node.js");
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch {
    add("warnings", "package.json could not be parsed");
    return;
  }
  if (!pkg || typeof pkg !== "object") return;
  const packages = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
  for (const [name, label] of FRAMEWORKS) {
    if (Object.hasOwn(packages, name)) add("stack", label);
  }
  const manager = /^(npm|pnpm|yarn|bun)@/.exec(pkg.packageManager)?.[1];
  if (manager) add("manager", manager);
  for (const name of Object.keys(pkg.scripts ?? {})) {
    if (/^[a-zA-Z][\w:.-]{0,63}$/.test(name)) add("scripts", name);
  }
  const bins = typeof pkg.bin === "string" ? [pkg.bin] : Object.values(pkg.bin ?? {});
  for (const entry of [pkg.main, pkg.module, ...bins]) {
    if (typeof entry === "string" && /^[\w./-]{1,100}$/.test(entry)) add("entry", entry);
  }
  if (pkg.workspaces) add("structure", "workspaces");
}

function manifest(name, text, add) {
  if (name === "package.json") nodePackage(text, add);
  if (name === "go.mod") {
    add("stack", "Go");
    for (const framework of ["gin-gonic/gin", "gofiber/fiber", "go-chi/chi", "gorm.io/gorm"]) {
      if (text.includes(framework)) add("stack", framework);
    }
    add("commands", "go test ./...");
  }
  if (/^(pom\.xml|build\.gradle(?:\.kts)?)$/.test(name)) {
    add("stack", name === "pom.xml" ? "Maven" : "Gradle");
    if (/spring[-.]boot/.test(text)) add("stack", "Spring Boot");
    add("commands", name === "pom.xml" ? "mvn test" : "gradle test");
  }
  if (/^(go\.mod|pom\.xml|build\.gradle(?:\.kts)?)$/.test(name)) {
    for (const driver of ["postgresql", "postgres", "mysql", "sqlite", "mongodb", "redis", "kafka", "rabbitmq"]) {
      if (text.toLowerCase().includes(driver)) add("stack", driver);
    }
  }
  if (name === "Makefile") {
    for (const [, target] of text.matchAll(/^([A-Za-z][\w.-]{0,62})\s*:(?!=)/gm)) add("commands", "make " + target);
  }
  if (name === "Cargo.toml") {
    add("stack", "Rust");
    add("commands", "cargo test");
  }
  if (name === "pyproject.toml") {
    add("stack", "Python");
    if (/\bpytest\b/.test(text)) add("commands", "pytest");
  }
  if (/^(?:\.editorconfig|\.prettier|\.eslint|prettier\.config|eslint\.config|biome\.json|tsconfig)/.test(name)) {
    add("tools", name);
    for (const [, key, value] of text.matchAll(/\b(indent_style|indent_size|tabWidth|useTabs|singleQuote|semi|strict)["']?\s*[:=]\s*(true|false|tab|space|\d+)\b/g)) {
      add("tools", key + "=" + value);
    }
  }
}

// Store identifiers, literal paths and known style values. Never cache source
// text, environment values, arbitrary comments or script bodies.
export function extract(path, text, truncated) {
  const facts = {};
  const add = (group, value, number) => {
    if (!value || value.length > 150 || /(?:^|[-_.])(?:secret|password|access[-_]?token|api[-_]?key)(?:[-_.]|$)/i.test(value)) return;
    const list = facts[group] ??= [];
    if (list.length < 32 && !list.some(([item]) => item === value)) list.push([value, number ?? 0]);
  };
  const name = posix.basename(path);
  if (truncated) add("warnings", "Evidence limited to the first 256 KiB");
  manifest(name, text, add);
  if (/lock(?:\.json|\.yaml)?$|\.sum$/.test(name)) return facts;

  const language = { ts: "TypeScript", tsx: "TypeScript", js: "JavaScript", jsx: "JavaScript",
    mjs: "JavaScript", cjs: "JavaScript", py: "Python", go: "Go", java: "Java", kt: "Kotlin",
    vue: "Vue", svelte: "Svelte", rs: "Rust", php: "PHP", rb: "Ruby", cs: "C#", swift: "Swift" };
  const ext = posix.extname(name).slice(1);
  const code = Object.hasOwn(language, ext);
  if (code) add("stack", language[ext]);
  const ui = /^(?:[cm]?[jt]sx?|html?|vue|svelte|astro|css|s[ac]ss|less)$/.test(ext);
  const styles = /\.(?:[sc]ss|sass|less|css|vue|svelte|astro)$/.test(name);
  if (styles || /(?:^|\/)(?:styles?|themes?|tokens?|design-system|tailwind\.config)[./]/i.test(path)) add("styles", name);
  if (/(^|\/)(deprecated|legacy|obsolete|old|archive)([./_-]|$)/i.test(path) ||
      /^\s*(?:\/\*+|\*+|\/\/|#)\s*@deprecated\b/im.test(text)) add("legacy", name);
  if (code && /^(?:index|main|app|server|router|routes?|.*Application)\./i.test(name)) add("entry", name);
  if (code && /(?:^|\/)(?:components?|ui|pages?|views?|screens?|layouts?)\//i.test(path)) add("pages", name);
  if (/(?:^|\/)(?:tests?|__tests__|spec|e2e)\/|(?:\.test|\.spec|_test|Test)\./.test(path)) add("tests", name);
  if (/(?:^|\/)(?:api|controllers?|services?|clients?|models?|repositories|schemas?|domain|migrations|store|persistence)\//i.test(path)) add("structure", name);
  if (/(?:openapi|swagger|schema|dto|client|contract|controller|router|routes?)\.|\.proto$|\.graphql$/i.test(path)) add("api", name);

  let tabs = 0, spaces = 0, single = 0, double = 0;
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.slice(0, 1500);
    const at = (group, value) => add(group, value, index + 1);
    if (code && !/^\s*(?:\/\/|\/\*|\*|#)/.test(line)) {
      if (/^\t\S/.test(line)) tabs++;
      if (/^ {2,4}\S/.test(line)) spaces++;
      if (/\b(?:import|from|require)\s*['"]/.test(line)) {
        if (line.includes("'")) single++;
        else double++;
      }
      const identifiers = line.replace(/(["'\x60])(?:\\.|(?!\1)[^\\])*\1/g, "").replace(/\/\/.*$/, "");
      const symbol = /\b(?:class|interface|struct|enum|type|function|def|func(?:\s+\([^)]+\))?|export\s+(?:const|let))\s+([A-Za-z_]\w*)/.exec(identifiers)?.[1];
      if (symbol) {
        at("symbols", symbol);
        if (/^[A-Z]/.test(symbol)) at("terms", symbol);
      }
      for (const [, source] of line.matchAll(/\b(?:from\s*|import\s*|require\(\s*)["']([@.\w/-]+)["']/g)) at("imports", source);
      for (const [value] of identifiers.matchAll(/\b\w*(?:[Tt]enant|[Aa]uth|[Pp]ermission|[Ss]cope|[Pp]olicy|[Rr]ole|[Ii]dempoten|[Tt]ransaction|[Gg]uard)\w*\b/g)) at("guards", value);
      for (const [value] of identifiers.matchAll(/\b(?:[A-Z]\w*(?:Status|State|Event|Error|Exception|Service|Repository|Handler|Controller|Workflow)|[A-Z]{2,}(?:_[A-Z]+)+)\b/g)) at("domain", value);
      for (const [value] of identifiers.matchAll(/\b(?:\w*(?:[Cc]lient|[Ff]etcher|[Rr]equest|[Rr]esponse|DTO|[Mm]arshal|[Ii]18n)|use[A-Z]\w*)\b/g)) at("wrappers", value);
      for (const [, verb, route] of line.matchAll(/(?:\.|@)(Get|Post|Put|Patch|Delete|Request|HandleFunc|Route)(?:Mapping)?\s*\(\s*(?:(?:value|path)\s*=\s*)?["'](\/[\w/{}:.-]*)["']/gi)) {
        at("routes", verb.toUpperCase() + " " + route);
      }
    }
    if (/\.(?:ya?ml|json)$/.test(name)) {
      const route = /^\s*["']?(\/[\w/{}:.-]+)["']?\s*:/.exec(line)?.[1];
      if (route) at("routes", route);
    }
    if (ui) {
      for (const [, component] of line.matchAll(/<([A-Z][\w.]*)\b/g)) at("components", component);
      for (const [state] of line.matchAll(/\b(?:loading|isLoading|empty|error|disabled|pending|skeleton|retry|aria-live|aria-busy|isError|isPending|dark|light|useTranslation)\b/gi)) at("states", state);
      for (const [, variable] of line.matchAll(/var\((--[\w-]+)/g)) at("uses", variable);
    }
    if (styles) {
      for (const [, token, input] of line.matchAll(/(--[\w-]+|\$[\w-]+|font-(?:family|size|weight)|line-height|(?:row-|column-)?gap|padding|margin|border-radius|box-shadow|transition|animation|(?:min|max)-width|background(?:-color)?|color)\s*:\s*([^;}\n]+)/g)) {
        const value = input.trim();
        const safe = /^[\w#%., ()/'"-]{1,85}$/.test(value) && !/url\s*\(|content|password|secret|token|api-key/i.test(value + token);
        at("tokens", safe ? token + ": " + value : token);
      }
      for (const [, condition] of line.matchAll(/@media\s*([-\w\s:(),.]{1,100})/g)) at("media", condition.trim());
    }
  }
  if (tabs || spaces) add("style", tabs > spaces ? "tabs" : "spaces");
  if (single || double) add("style", single > double ? "single-quoted imports" : "double-quoted imports");
  return facts;
}
