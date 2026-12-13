import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function resolveCodexHome() {
  return process.env.CODEX_HOME ? resolve(process.env.CODEX_HOME) : join(homedir(), ".codex");
}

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

  extraFiles({ scope, projectDir, withAgents, repoRoot }) {
    if (!withAgents) return [];
    const src = join(repoRoot, "templates", "codex-agents");
    const root = scope === "global" ? resolveCodexHome() : join(projectDir, ".codex");
    return readdirSync(src).filter((f) => f.endsWith(".toml")).sort().map((f) => ({
      src: join(src, f), dest: join(root, "agents", f),
    }));
  },

  inspect({ scope, projectDir, repoRoot = fileURLToPath(new URL("../../", import.meta.url)) }) {
    const destDir =
      scope === "global" ? join(resolveCodexHome(), "agents") : join(projectDir, ".codex", "agents");
    const files = readdirSync(join(repoRoot, "templates", "codex-agents")).filter((f) => f.endsWith(".toml"));
    const count = files.filter((f) => existsSync(join(destDir, f))).length;
    return [`Codex .toml agents : ${count}/${files.length} installed, host loading unverified (${destDir})`];
  },
};
