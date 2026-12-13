import { posix } from "node:path";
import ts from "typescript";

// Expose a virtual filesystem containing only files allowed by the project
// scanner. No compiler plugins, package scripts or system typings are loaded.
export function analyzeTypeScript(files, graph) {
  const scripts = Object.keys(files).filter((p) => /\.[cm]?[jt]sx?$/i.test(p));
  if (!scripts.length) return;
  const options = {
    allowJs: true, checkJs: true, noEmit: true, noLib: true, types: [],
    moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext,
    jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.Latest, resolveJsonModule: true,
  };
  const configs = new Map();
  const packages = new Map();
  for (const [file, text] of Object.entries(files)) {
    if (!/(^|\/)(?:[jt]sconfig\.json|package\.json)$/.test(file)) continue;
    const { config, error } = ts.parseConfigFileTextToJson(file, text);
    if (!config || error) continue;
    const dir = posix.dirname("/" + file);
    if (file.endsWith("package.json")) {
      if (typeof config.name === "string") packages.set(config.name, { dir, config });
    } else {
      const { paths, baseUrl } = config.compilerOptions ?? {};
      if (typeof baseUrl === "string" || paths) {
        const aliases = Object.fromEntries(Object.entries(paths ?? {}).filter(([key, list]) =>
          (key.match(/\*/g)?.length ?? 0) <= 1 && Array.isArray(list) && list.every((x) => typeof x === "string")));
        configs.set(dir, { ...options, baseUrl: posix.resolve(dir, typeof baseUrl === "string" ? baseUrl : "."), paths: aliases });
      }
    }
  }

  const readFile = (file) => files[posix.normalize(file).slice(1)];
  const host = {
    getSourceFile(file, target) {
      const text = readFile(file);
      return text === undefined ? undefined : ts.createSourceFile(file, text, target, true);
    },
    fileExists: (file) => readFile(file) !== undefined,
    getCurrentDirectory: () => "/", getDirectories: () => [], getCanonicalFileName: (file) => file,
    getDefaultLibFileName: () => "/lib.d.ts", getNewLine: () => "\n",
    useCaseSensitiveFileNames: () => true, readFile,
  };
  const resolved = new Map();
  function resolve(spec, file) {
    const key = file + "\0" + spec;
    if (resolved.has(key)) return resolved.get(key);
    let dir = posix.dirname(file);
    while (!configs.has(dir) && dir !== "/") dir = posix.dirname(dir);
    const lookup = (name) => ts.resolveModuleName(name, file, configs.get(dir) ?? options, host).resolvedModule;
    let result = lookup(spec);
    if (!result && !spec.startsWith(".")) {
      const name = spec.split("/").slice(0, spec.startsWith("@") ? 2 : 1).join("/");
      const pkg = packages.get(name);
      if (pkg) {
        const sub = spec.slice(name.length);
        const exp = pkg.config.exports;
        const target = exp?.["." + sub] ?? (!sub ? exp : undefined);
        const mapped = typeof target === "string" ? target : target?.types ?? target?.import ?? target?.default;
        const paths = [mapped, ...(sub ? [sub, "src" + sub] :
          [pkg.config.types, pkg.config.module, pkg.config.main, "src/index", "index"])];
        for (const path of paths) {
          if (typeof path === "string" && (result = lookup(posix.join(pkg.dir, path)))) break;
        }
      }
    }
    resolved.set(key, result);
    return result;
  }
  host.resolveModuleNames = (names, file) => names.map((name) => resolve(name, file));
  const program = ts.createProgram(scripts.map((s) => "/" + s), options, host);
  const checker = program.getTypeChecker();
  for (const source of program.getSourceFiles()) {
    const file = source.fileName.slice(1);
    const line = (node) => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    if (program.getSyntacticDiagnostics(source).length) graph.warnings.push(file + ": partial TypeScript parse");
    const exports = new Set(source.symbol ? checker.getExportsOfModule(source.symbol) : []);
    const walk = (node, caller) => {
      let kind;
      if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) kind = "function";
      if (ts.isClassDeclaration(node)) kind = "class";
      if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isEnumDeclaration(node)) kind = "type";
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) &&
          (ts.isSourceFile(node.parent.parent.parent) || ts.isFunctionLike(node.initializer ?? node))) {
        kind = node.initializer && ts.isFunctionLike(node.initializer) ? "function" : "variable";
      }
      if (kind && node.name && ts.isIdentifier(node.name)) {
        const name = node.name.text;
        graph.symbols.push({ file, name, kind, line: line(node), exported: exports.has(checker.getSymbolAtLocation(node.name)) });
        if (kind === "function") caller = name;
      }
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isCallExpression(node)) {
        const spec = ts.isCallExpression(node)
          ? (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.text === "require") && node.arguments[0]
          : node.moduleSpecifier;
        if (spec && ts.isStringLiteral(spec)) {
          const target = resolve(spec.text, source.fileName);
          const clause = node.importClause;
          const named = clause?.namedBindings;
          const typesOnly = node.isTypeOnly || clause?.isTypeOnly || (!clause?.name && named &&
            ts.isNamedImports(named) && named.elements.length && named.elements.every((e) => e.isTypeOnly));
          if (target) graph.edges.push({ from: file, to: target.resolvedFileName.slice(1), kind: typesOnly ? "type" : ts.isExportDeclaration(node) ? "export" : "import", line: line(node) });
          else if (spec.text.startsWith(".") && !/\.(css|svg|png|webp|woff2?)$/.test(spec.text)) {
            graph.warnings.push(file + ":" + line(node) + " relative module unresolved in this index");
          }
        }
      }
      if (ts.isIdentifier(node) && !ts.isImportSpecifier(node.parent) && !ts.isImportClause(node.parent) &&
          !ts.isNamespaceImport(node.parent)) {
        const symbol = checker.getSymbolAtLocation(node);
        if (symbol) {
          const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
          const declaration = target.valueDeclaration ?? target.declarations?.[0];
          const dest = declaration?.getSourceFile().fileName.slice(1);
          const expr = ts.isPropertyAccessExpression(node.parent) && node.parent.name === node ? node.parent : node;
          const parent = expr.parent;
          const call = ((ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === expr)
            || ((ts.isJsxOpeningElement(parent) || ts.isJsxSelfClosingElement(parent)) && parent.tagName === expr);
          if (dest && (file !== dest || call)) {
            graph.edges.push({ from: file, to: dest, kind: call ? "call" : "reference",
              symbol: declaration.name?.text ?? target.getName(), line: line(node), caller });
          }
        }
      }
      ts.forEachChild(node, (child) => walk(child, caller));
    };
    walk(source);
  }
}
