import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const WASM_GRAMMARS = [
  "tree-sitter-typescript.wasm",
  "tree-sitter-tsx.wasm",
  "tree-sitter-javascript.wasm",
  "tree-sitter-go.wasm",
  "tree-sitter-python.wasm",
  "tree-sitter-rust.wasm",
  "tree-sitter-java.wasm",
  "tree-sitter-c.wasm",
  "tree-sitter-cpp.wasm",
  "tree-sitter-c_sharp.wasm",
  "tree-sitter-php.wasm",
  "tree-sitter-ruby.wasm",
  "tree-sitter-kotlin.wasm",
  "tree-sitter-css.wasm",
  "tree-sitter-html.wasm",
  "tree-sitter-json.wasm",
  "tree-sitter-bash.wasm",
  "tree-sitter-solidity.wasm",
  "tree-sitter-swift.wasm",
  "tree-sitter-scala.wasm",
  "tree-sitter-lua.wasm",
];

function copyAsset(src, dest) {
  if (!existsSync(src)) {
    throw new Error(`Missing build asset: ${src}`);
  }
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
}

copyAsset(join(root, "src", "storage", "code-graph.sql"), join(root, "dist", "storage", "code-graph.sql"));
copyAsset(
  join(root, "node_modules", "web-tree-sitter", "tree-sitter.wasm"),
  join(root, "dist", "extraction", "wasm", "tree-sitter.wasm"),
);

for (const file of WASM_GRAMMARS) {
  copyAsset(
    join(root, "node_modules", "tree-sitter-wasms", "out", file),
    join(root, "dist", "extraction", "wasm", file),
  );
}
