# Node.js & TypeScript Runtime Patterns

## 1. ESM Specifiers under NodeNext

- **Buggy**: `import { loadConfig } from "../core/config";` or `"../core/config.ts"` -> fails at runtime under Node ESM.
- **Fixed**: `import { loadConfig } from "../core/config.js";` -> TypeScript resolves `.ts` at compile time and emits matching `.js` at runtime.

## 2. Subprocess Invocation (Cross-OS Safe)

- **Buggy**: `execSync(\`git log \${branch}\`)` -> command injection risk and quoting breakage on Windows paths with spaces.
- **Fixed**: `spawnSync("git", ["log", "--", branch], { cwd, encoding: "utf8", timeout: 15000, maxBuffer: 4 * 1024 * 1024, windowsHide: true })`.

## 3. SQLite Atomic Read-Modify-Write

- **Buggy**: Reading a row with `SELECT`, computing the next counter in JS, then running `UPDATE` outside a transaction -> lost updates under parallel workers.
- **Fixed**: Wrap both statements inside `storage.transaction((db) => { ... })` (`BEGIN IMMEDIATE` + `COMMIT`/`ROLLBACK`) and assert `changes > 0` on conditional updates.

## 4. Zod Edge Validation

- Parse CLI, HTTP, and MCP payloads with `zod` at the boundary (`safeParse`), returning actionable `400`/`422` diagnostics without leaking internal file paths or stack traces.
