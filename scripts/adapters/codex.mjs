import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function resolveCodexHome() {
  return process.env.CODEX_HOME ? resolve(process.env.CODEX_HOME) : join(homedir(), ".codex");
}

const CODEX_AGENT_FILES = [
  "browser-verifier.toml",
  "implementer.toml",
  "researcher.toml",
  "reviewer.toml",
];

export const codexAdapter = {
  id: "codex",
  displayName: "Codex",

  skillsDir(scope, projectDir) {
    return scope === "global"
      ? join(resolveCodexHome(), "skills")
      : join(projectDir, ".agents", "skills");
  },

  ruleFiles(scope, projectDir) {
    const file =
      scope === "global" ? join(resolveCodexHome(), "AGENTS.md") : join(projectDir, "AGENTS.md");
    return [{ name: "codex", file }];
  },

  syncExtras({ scope, projectDir, withAgents, dryRun, repoRoot }) {
    if (!withAgents) return;
    const srcDir = join(repoRoot, "templates", "codex-agents");
    if (!existsSync(srcDir)) return;
    const destDir =
      scope === "global" ? join(resolveCodexHome(), "agents") : join(projectDir, ".codex", "agents");
    const files = readdirSync(srcDir).filter((f) => f.endsWith(".toml")).sort();
    console.log(`\n[codex:agents] -> ${destDir}`);
    if (!dryRun) {
      mkdirSync(destDir, { recursive: true });
    }
    for (const file of files) {
      const dest = join(destDir, file);
      if (dryRun) {
        console.log(`  would install: ${file}`);
        continue;
      }
      cpSync(join(srcDir, file), dest);
      console.log(`  installed: ${file}`);
    }
  },

  inspect({ scope, projectDir }) {
    const destDir =
      scope === "global" ? join(resolveCodexHome(), "agents") : join(projectDir, ".codex", "agents");
    const count = CODEX_AGENT_FILES.filter((f) => existsSync(join(destDir, f))).length;
    return [`Codex .toml agents : ${count}/${CODEX_AGENT_FILES.length} (${destDir})`];
  },
};
