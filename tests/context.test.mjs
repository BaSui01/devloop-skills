import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyzeProject, inspectContext } from "../dist/context/project-context.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "devloop-context-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return {
    root,
    read: (name) => readFileSync(join(root, ".agents", name), "utf8"),
    put(name, text) {
      const path = join(root, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    },
  };
}

test("React references use the current workspace, exact token sources and existing commands", (t) => {
  const { root, put, read } = fixture(t);
  put("pnpm-lock.yaml", "");
  put("apps/web/package.json", JSON.stringify({
    dependencies: { react: "19", vite: "^6" },
    scripts: { "check-ui": "do-not-copy-this-command" },
  }));
  put("apps/web/src/theme.css", ":root { --panel-gap: 12px; --brand: #143124; }");
  put("apps/web/src/pages/Orders.tsx", 'import { Panel } from "@shared/ui";\nexport const Orders = () => <Panel disabled />;');
  put("apps/web/src/legacy/Orders.tsx", "export const OldOrders = () => <LegacyPanel />;");
  put("apps/web/src/client.ts", "export function useOrdersClient() {}");
  put(".editorconfig", "indent_style = space\nindent_size = 2\n");
  const preview = analyzeProject(root, { dryRun: true, designOnly: true });
  assert.equal(existsSync(join(root, ".agents")), false);
  assert.ok(preview.design.references.includes("apps/web/src/pages/Orders.tsx"));
  assert.ok(!preview.design.references.some((path) => path.includes("legacy")));
  const first = analyzeProject(root);
  assert.equal(first.fingerprint, preview.fingerprint);
  assert.match(read("rules/project-guide.md"), /React/);
  assert.match(read("rules/project-guide.md"), /pnpm run check-ui/);
  assert.match(read("rules/design-system.md"), /--panel-gap: 12px/);
  assert.match(read("rules/design-system.md"), /Orders\.tsx.*Panel.*L2/);
  assert.match(read("rules/coding-conventions.md"), /indent_size=2/);
  assert.match(read("rules/coding-conventions.md"), /useOrdersClient/);
  assert.match(read("rules/architecture.md"), /@shared\/ui/);
  assert.doesNotMatch(read("state/context-index.json"), /do-not-copy-this-command/);
  assert.deepEqual(analyzeProject(root).written, []);
  assert.equal(inspectContext(root).ok, true);
});

test("Go and Spring projects retain distinct contracts and permission evidence", (t) => {
  const go = fixture(t);
  go.put("go.mod", "module service\n\ngo 1.22\n");
  go.put("Makefile", "check-scope:\n\tgo test ./...\n");
  go.put("routes.go", 'func Register() { r.GET("/orders/:id", RequireScope("admin"), GetOrder) }');
  const java = fixture(t);
  java.put("pom.xml", "<artifactId>spring-boot-starter-web</artifactId>");
  java.put("src/main/java/OrderController.java", 'class OrderController {\n@GetMapping("/v1/orders")\n@PreAuthorize("hasRole")\nvoid list() {}\n}');
  const result = analyzeProject(go.root);
  assert.notEqual(analyzeProject(java.root).fingerprint, result.fingerprint);
  assert.match(go.read("rules/project-guide.md"), /make check-scope/);
  assert.match(go.read("knowledge/business-domain.md"), /RequireScope/);
  assert.match(go.read("knowledge/api-contracts.md"), /GET \/orders\/:id/);
  assert.match(java.read("rules/project-guide.md"), /Spring Boot/);
  assert.match(java.read("knowledge/api-contracts.md"), /GET \/v1\/orders/);
  assert.match(java.read("knowledge/business-domain.md"), /PreAuthorize/);
  assert.match(java.read("knowledge/glossary.md"), /OrderController/);
});

test("refresh invalidates changed, added and deleted sources, preserves notes and detects broken outputs", (t) => {
  const { root, read, put } = fixture(t);
  put("src/client.ts", "export function useOldClient() {}");
  put("theme.css", ":root { --gap: 1px; }");
  put(".agents/rules/project-guide.md", "# Handwritten\r\n");
  put(".agents/rules/architecture.md", "My notes\n");
  const first = analyzeProject(root);
  const system = read("rules/design-system.md");
  put(".agents/rules/design-system.md", system + "\nKeep this manual line.\n");
  assert.equal(inspectContext(root).ok, true);
  put("theme.css", ":root { --gap: 2px; }");
  put("src/new.ts", "export function useNewClient() {}");
  rmSync(join(root, "src/client.ts"));
  const stale = inspectContext(root);
  assert.equal(stale.ok, false);
  assert.notEqual(stale.fingerprint, first.fingerprint);
  assert.deepEqual(stale.changed, ["src/client.ts", "src/new.ts", "theme.css"]);
  assert.match(read("rules/design-system.md"), /1px/);
  const updated = analyzeProject(root, { designOnly: true });
  assert.equal(updated.fingerprint, stale.fingerprint);
  assert.equal(read("rules/project-guide.md"), "# Handwritten\r\n");
  assert.match(read("rules/architecture.md"), /^My notes/);
  assert.match(read("rules/design-system.md"), /2px[\s\S]*Keep this manual line/);
  assert.doesNotMatch(read("knowledge/api-contracts.md"), /useOldClient/);
  assert.match(read("knowledge/api-contracts.md"), /useNewClient/);
  assert.equal(inspectContext(root).ok, true);
  rmSync(join(root, ".agents/knowledge/glossary.md"));
  put(".agents/state/context-index.json", "{}");
  assert.match(inspectContext(root).issues.join("\n"), /Invalid context index[\s\S]*glossary/);
  analyzeProject(root);
  assert.equal(inspectContext(root).ok, true);
  put(".agents/rules/design-system.md", system.replace("<!-- devloop:context:end -->", ""));
  assert.equal(inspectContext(root).ok, false);
  assert.throws(() => analyzeProject(root), /Malformed project context markers/);
});

test("excluded directories, credentials and nested ignore patterns never feed project context", (t) => {
  const { root, put, read } = fixture(t);
  put(".gitignore", "src/**/ignored.ts\ncache/\n*.local.ts\n");
  put("src/.gitignore", "ignored-dir/\n!allow.local.ts\n");
  put(".devloopignore", "/samples/\n");
  put("src/allow.local.ts", "export class Visible {}");
  for (const path of ["src/ignored.ts", "src/nested/ignored.ts", "src/ignored-dir/main.ts", "samples/Orders.tsx",
    "src/cache/index.ts", "src/local.local.ts", ".env.local", "secrets.json", "credentials.yaml",
    "node_modules/react/index.js", ".agents/skills/a/SKILL.md", ".snow/ROLE.md", ".codex/agents/dev.toml"]) {
    put(path, "export class HiddenEvidence {}");
  }
  analyzeProject(root);
  const index = read("state/context-index.json");
  assert.match(index, /Visible/);
  assert.doesNotMatch(index, /HiddenEvidence|secrets\.json|credentials\.yaml/);
  put("src/ignored.ts", "changed");
  assert.equal(inspectContext(root).ok, true);
});

test("source directory links are skipped and output directory links cannot redirect writes", (t) => {
  const { root, put, read } = fixture(t);
  const outside = fixture(t);
  outside.put("outside.ts", "export class Outside {}");
  symlinkSync(outside.root, join(root, "linked"), "junction");
  put("src/app.ts", "export class App {}");
  analyzeProject(root);
  assert.doesNotMatch(read("state/context-index.json"), /Outside/);
  const path = join(root, ".agents/rules");
  rmSync(path, { recursive: true });
  symlinkSync(outside.root, path, "junction");
  assert.equal(inspectContext(root).ok, false);
  assert.throws(() => analyzeProject(root), /Refusing symlink/);
  assert.equal(existsSync(join(outside.root, "project-guide.md")), false);
});
