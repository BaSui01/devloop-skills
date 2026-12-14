#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { openCodeGraph } from "../dist/codegraph.js";
import { syncWorkspace } from "../dist/engine.js";
import { getParser, loadGrammarsForLanguages } from "../dist/extraction/grammars.js";
import { GraphQueries } from "../dist/storage/graph-queries.js";
import { openReadOnlyCodeDbIfReady } from "../dist/storage/store.js";

const KNOWN_HANDLED_NODES = {
  typescript: new Set([
    "program", "import_statement", "export_statement", "function_declaration",
    "generator_function_declaration", "class_declaration", "abstract_class_declaration",
    "interface_declaration", "type_alias_declaration", "enum_declaration",
    "lexical_declaration", "variable_declaration", "variable_declarator",
    "method_definition", "public_field_definition", "field_definition",
    "call_expression", "new_expression", "member_expression",
    "jsx_opening_element", "jsx_self_closing_element", "satisfies_expression",
    "as_expression", "type_annotation", "type_arguments", "arrow_function",
    "function_expression", "generator_function",
  ]),
  tsx: null, // shares typescript set
  go: new Set([
    "source_file", "package_clause", "import_declaration", "import_spec",
    "type_declaration", "type_spec", "type_alias", "struct_type", "interface_type",
    "method_spec", "method_elem", "function_declaration", "method_declaration",
    "var_declaration", "const_declaration", "var_spec", "short_var_declaration",
    "assignment_statement", "call_expression", "selector_expression",
    "type_identifier", "qualified_type", "composite_literal", "unary_expression",
    "func_literal", "range_clause", "keyed_element", "go_statement", "defer_statement",
  ]),
  python: new Set([
    "module", "import_statement", "import_from_statement", "decorated_definition",
    "class_definition", "function_definition", "expression_statement", "assignment",
    "call", "attribute", "typed_parameter", "typed_default_parameter",
    "default_parameter", "list_splat_pattern", "dictionary_splat_pattern",
  ]),
  rust: new Set([
    "source_file", "use_declaration", "mod_item", "struct_item", "enum_item",
    "trait_item", "type_item", "const_item", "static_item", "function_item",
    "function_signature_item", "impl_item", "declaration_list", "field_declaration",
    "let_declaration", "call_expression", "struct_expression", "macro_invocation",
    "closure_expression", "field_expression", "scoped_identifier", "for_expression",
  ]),
};
KNOWN_HANDLED_NODES.tsx = KNOWN_HANDLED_NODES.typescript;

const CANDIDATE_DECL_RE = /declaration|definition|statement|expression|literal|clause|specifier|item|spec$/;

async function auditGrammarCoverage(projectRoot, queries, maxPerLang) {
  const allFiles = queries.getAllFiles().filter((f) => !f.generated);
  const sampleByLang = new Map();
  for (const f of allFiles) {
    if (
      f.language !== "typescript" &&
      f.language !== "tsx" &&
      f.language !== "go" &&
      f.language !== "python" &&
      f.language !== "rust"
    ) {
      continue;
    }
    const list = sampleByLang.get(f.language) ?? [];
    if (list.length < maxPerLang) {
      list.push(f.path);
      sampleByLang.set(f.language, list);
    }
  }
  await loadGrammarsForLanguages([...sampleByLang.keys()]);

  const report = {};
  for (const [lang, files] of sampleByLang.entries()) {
    const parser = getParser(lang);
    if (!parser) continue;
    const known = KNOWN_HANDLED_NODES[lang];
    const unhandledCounts = new Map();
    let totalAstNodes = 0;
    let filesWithSyntaxError = 0;

    for (const rel of files) {
      let src = "";
      try {
        src = readFileSync(path.join(projectRoot, rel), "utf8");
      } catch {
        continue;
      }
      const tree = parser.parse(src);
      if (!tree) continue;
      if (tree.rootNode.hasError) filesWithSyntaxError += 1;
      const walk = (node) => {
        totalAstNodes += 1;
        if (known && !known.has(node.type) && CANDIDATE_DECL_RE.test(node.type)) {
          unhandledCounts.set(node.type, (unhandledCounts.get(node.type) ?? 0) + 1);
        }
        for (const c of node.namedChildren) walk(c);
      };
      walk(tree.rootNode);
      tree.delete();
    }

    report[lang] = {
      sampledFiles: files.length,
      totalAstNodes,
      filesWithSyntaxError,
      topUnhandledStructuralTypes: [...unhandledCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12)
        .map(([type, count]) => ({ type, count })),
    };
  }
  return report;
}

function findTsConfigDir(projectRoot) {
  for (const candidate of ["tsconfig.json", "frontend/tsconfig.json"]) {
    const abs = path.join(projectRoot, candidate);
    if (existsSync(abs)) return abs;
  }
  return null;
}

async function verifyTypeScriptOracle(projectRoot, queries, db) {
  let ts;
  try {
    ts = (await import("typescript")).default;
  } catch {
    return { skipped: "typescript compiler package not available" };
  }

  const tsConfigAbs = findTsConfigDir(projectRoot);
  if (!tsConfigAbs) return { skipped: "No tsconfig.json found" };

  const cfgRead = ts.readConfigFile(tsConfigAbs, ts.sys.readFile);
  if (cfgRead.error) return { skipped: "Unable to read tsconfig.json" };
  const parsed = ts.parseJsonConfigFileContent(cfgRead.config, ts.sys, path.dirname(tsConfigAbs));
  const compilerHost = ts.createCompilerHost(parsed.options);
  const program = ts.createProgram(parsed.fileNames, parsed.options, compilerHost);

  const fileVersion = "1";
  const lsHost = {
    getScriptFileNames: () => parsed.fileNames,
    getScriptVersion: () => fileVersion,
    getScriptSnapshot: (fileName) => {
      if (!existsSync(fileName)) return undefined;
      return ts.ScriptSnapshot.fromString(readFileSync(fileName, "utf8"));
    },
    getCurrentDirectory: () => path.dirname(tsConfigAbs),
    getCompilationSettings: () => parsed.options,
    getDefaultLibFileName: (opts) => ts.getDefaultLibFilePath(opts),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
  };
  const service = ts.createLanguageService(lsHost, ts.createDocumentRegistry());

  const candidateRows = db
    .prepare(
      `SELECT n.id, n.name, n.file_path, n.start_line, COUNT(e.id) AS callers
       FROM code_nodes n
       JOIN code_files f ON f.path = n.file_path
       LEFT JOIN code_edges e ON e.target = n.id AND e.kind IN ('calls','references','instantiates','extends','implements')
       WHERE f.generated = 0
         AND n.language IN ('typescript', 'tsx')
         AND n.kind IN ('function', 'class', 'interface', 'method')
         AND n.is_exported = 1
       GROUP BY n.id
       HAVING callers >= 1 AND callers <= 25
       ORDER BY callers DESC
       LIMIT 20`,
    )
    .all();

  let oracleRefsTotal = 0;
  let graphRefsTotal = 0;
  let truePositives = 0;
  let comparedSymbols = 0;
  const details = [];

  for (const row of candidateRows) {
    const absFile = path.resolve(projectRoot, String(row.file_path));
    const sf = program.getSourceFile(absFile);
    if (!sf) continue;
    const text = sf.getFullText();
    const lines = text.split(/\r?\n/);
    const lineIdx = Math.max(0, Number(row.start_line) - 1);
    const lineText = lines[lineIdx] ?? "";
    const colOffset = lineText.indexOf(String(row.name));
    if (colOffset < 0) continue;
    const pos = ts.getPositionOfLineAndCharacter(sf, lineIdx, colOffset);
    const refs = service.findReferences(absFile, pos) ?? [];

    const oracleFileSet = new Set();
    for (const grp of refs) {
      for (const r of grp.references) {
        if (r.isDefinition) continue;
        const rel = path.relative(projectRoot, r.fileName).replaceAll("\\", "/");
        if (!rel.startsWith("../") && rel !== String(row.file_path)) {
          oracleFileSet.add(rel);
        }
      }
    }

    const graphEdges = db
      .prepare(
        `SELECT DISTINCT s.file_path AS from_file
         FROM code_edges e
         JOIN code_nodes s ON s.id = e.source
         WHERE e.target = ? AND s.file_path != ?`,
      )
      .all(String(row.id), String(row.file_path));
    const graphFileSet = new Set(graphEdges.map((g) => String(g.from_file)));

    if (oracleFileSet.size === 0 && graphFileSet.size === 0) continue;
    comparedSymbols += 1;
    let tp = 0;
    const missed = [];
    for (const f of oracleFileSet) {
      if (graphFileSet.has(f)) tp += 1;
      else missed.push(f);
    }
    const extra = [...graphFileSet].filter((f) => !oracleFileSet.has(f));

    oracleRefsTotal += oracleFileSet.size;
    graphRefsTotal += graphFileSet.size;
    truePositives += tp;

    details.push({
      symbol: String(row.name),
      file: String(row.file_path),
      oracleFiles: oracleFileSet.size,
      graphFiles: graphFileSet.size,
      matched: tp,
      missedSample: missed.slice(0, 5),
      extraSample: extra.slice(0, 5),
    });
  }

  service.dispose();

  return {
    tsconfig: path.relative(projectRoot, tsConfigAbs).replaceAll("\\", "/"),
    comparedSymbols,
    oracleFileRefs: oracleRefsTotal,
    graphFileRefs: graphRefsTotal,
    matchedFileRefs: truePositives,
    precision: graphRefsTotal > 0 ? Number((truePositives / graphRefsTotal).toFixed(4)) : 1,
    recall: oracleRefsTotal > 0 ? Number((truePositives / oracleRefsTotal).toFixed(4)) : 1,
    sampleDetails: details.slice(0, 10),
  };
}

function findGoModuleDir(projectRoot) {
  for (const candidate of ["go.mod", "backend/go.mod"]) {
    const abs = path.join(projectRoot, candidate);
    if (existsSync(abs)) return path.dirname(abs);
  }
  return null;
}

function verifyGoNativeAstOracle(projectRoot, db) {
  const goModDir = findGoModuleDir(projectRoot);
  if (!goModDir) return { skipped: "No go.mod found" };
  try {
    execFileSync("go", ["version"], { stdio: "pipe" });
  } catch {
    return { skipped: "go toolchain not installed" };
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "devloop-go-oracle-"));
  try {
    const analyzerCode = [
      "package main",
      'import ("encoding/json"; "go/ast"; "go/parser"; "go/token"; "os"; "path/filepath"; "strings")',
      "type Out struct { Symbols []string `json:\"symbols\"`; Files int `json:\"files\"` }",
      "func main() {",
      "  root := os.Args[1]",
      "  files := os.Args[2:]",
      "  fset := token.NewFileSet()",
      "  syms := []string{}",
      "  for _, rel := range files {",
      "    abs := filepath.Join(root, rel)",
      "    f, err := parser.ParseFile(fset, abs, nil, 0)",
      "    if err != nil { continue }",
      "    for _, d := range f.Decls {",
      "      switch decl := d.(type) {",
      "      case *ast.FuncDecl:",
      "        if decl.Name != nil && decl.Name.Name != \"_\" {",
      "          if decl.Recv == nil { syms = append(syms, rel+\":\"+decl.Name.Name) } else { syms = append(syms, rel+\":\"+decl.Name.Name) }",
      "        }",
      "      case *ast.GenDecl:",
      "        if decl.Tok == token.TYPE {",
      "          for _, s := range decl.Specs {",
      "            if ts, ok := s.(*ast.TypeSpec); ok && ts.Name != nil {",
      "              syms = append(syms, rel+\":\"+ts.Name.Name)",
      "            }",
      "          }",
      "        }",
      "      }",
      "    }",
      "  }",
      "  _ = strings.Builder{}",
      "  _ = json.NewEncoder(os.Stdout).Encode(Out{Symbols: syms, Files: len(files)})",
      "}",
    ].join("\n");
    writeFileSync(path.join(tmpDir, "go.mod"), "module devloop.local/oracle\ngo 1.20\n");
    writeFileSync(path.join(tmpDir, "main.go"), analyzerCode);

    const sampleGoFiles = db
      .prepare("SELECT path FROM code_files WHERE language = 'go' AND generated = 0 LIMIT 120")
      .all()
      .map((r) => String(r.path));
    if (sampleGoFiles.length === 0) return { skipped: "No non-generated Go files" };

    const stdout = execFileSync("go", ["run", ".", projectRoot, ...sampleGoFiles], {
      cwd: tmpDir,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    const parsed = JSON.parse(stdout);
    const oracleSet = new Set(parsed.symbols);

    const placeholderSql = sampleGoFiles.map(() => "?").join(",");
    const graphRows = db
      .prepare(
        `SELECT file_path, name FROM code_nodes
         WHERE file_path IN (${placeholderSql}) AND kind IN ('function', 'method', 'struct', 'interface', 'type_alias')`,
      )
      .all(...sampleGoFiles);
    const graphSet = new Set(graphRows.map((r) => `${r.file_path}:${r.name}`));

    let matched = 0;
    const missed = [];
    for (const key of oracleSet) {
      if (graphSet.has(key)) matched += 1;
      else missed.push(key);
    }

    return {
      sampledGoFiles: sampleGoFiles.length,
      oracleTopSymbols: oracleSet.size,
      graphSymbolsMatched: matched,
      astSymbolRecall: oracleSet.size > 0 ? Number((matched / oracleSet.size).toFixed(4)) : 1,
      missedSample: missed.slice(0, 10),
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      project: { type: "string", short: "p", default: "." },
      readonly: { type: "boolean", default: false },
      "max-ast-files": { type: "string", default: "120" },
      json: { type: "boolean", default: false },
    },
    strict: false,
  });

  const projectRoot = path.resolve(String(values.project ?? "."));
  const maxAstFiles = Math.max(10, Number(values["max-ast-files"]) || 120);
  const tempDb = values.readonly
    ? path.join(os.tmpdir(), `devloop-accuracy-${process.pid}-${Date.now()}.sqlite`)
    : undefined;

  try {
    const syncResult = await syncWorkspace(projectRoot, { dbPath: tempDb });
    const reader = openCodeGraph(projectRoot, { dbPath: tempDb, autoSync: false });
    const auditRes = await reader.audit();

    const ro = openReadOnlyCodeDbIfReady(projectRoot, { dbPath: tempDb });
    if (!ro) throw new Error("Unable to open indexed SQLite DB");
    try {
      const queries = new GraphQueries(ro.db);
      const grammarCoverage = await auditGrammarCoverage(projectRoot, queries, maxAstFiles);
      const tsOracle = await verifyTypeScriptOracle(projectRoot, queries, ro.db);
      const goAstOracle = verifyGoNativeAstOracle(projectRoot, ro.db);

      const output = {
        projectRoot,
        readonlyTempDb: Boolean(tempDb),
        syncSummary: {
          filesScanned: syncResult.filesScanned,
          nodesCreated: syncResult.nodesCreated,
          edgesCreated: syncResult.edgesCreated,
          durationMs: syncResult.durationMs,
          resolutionDiagnostics: syncResult.resolutionDiagnostics,
        },
        audit: auditRes.audit,
        grammarCoverage,
        tsOracle,
        goAstOracle,
      };

      if (values.json) {
        console.log(JSON.stringify(output, null, 2));
      } else {
        console.log(auditRes.markdown);
        console.log("\nTS Oracle:", JSON.stringify(tsOracle));
        console.log("Go AST Oracle:", JSON.stringify(goAstOracle));
      }
      if (!auditRes.audit.ok) process.exitCode = 1;
    } finally {
      ro.close();
    }
  } finally {
    if (tempDb) {
      for (const s of ["", "-wal", "-shm"]) {
        try {
          if (existsSync(tempDb + s)) rmSync(tempDb + s, { force: true });
        } catch {
          // ignore temp cleanup
        }
      }
    }
  }
}

await main();
