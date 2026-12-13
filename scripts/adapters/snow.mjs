import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function resolveSnowHome() {
  return process.env.SNOW_HOME ? resolve(process.env.SNOW_HOME) : join(homedir(), ".snow");
}

export const snowAdapter = {
  id: "snow-cli",
  displayName: "Snow CLI",

  skillsDir(scope, projectDir) {
    return scope === "global"
      ? join(resolveSnowHome(), "skills")
      : join(projectDir, ".snow", "skills");
  },

  ruleFiles(scope, projectDir) {
    const globalFile = join(resolveSnowHome(), "ROLE.md");
    if (scope === "global") return [{ name: "snow-cli", file: globalFile }];
    const entries = [{ name: "snow-cli", file: join(projectDir, "ROLE.md") }];
    const legacyFile = join(projectDir, ".snow", "ROLE.md");
    if (resolve(legacyFile) !== resolve(globalFile)) {
      entries.push({ name: "snow-cli-legacy", kind: "legacy", file: legacyFile });
    }
    return entries;
  },

  extraFiles({ scope, projectDir, withHooks, withAgents, repoRoot }) {
    const base = scope === "global" ? resolveSnowHome() : join(projectDir, ".snow");
    const files = [];
    if (withHooks) {
      files.push({
        src: join(repoRoot, "scripts", "snow-workflow-hook.mjs"),
        dest: join(base, "hooks", "snow-workflow-hook.mjs"),
      }, {
        src: join(repoRoot, "skills", "decision-notes", "scripts", "verify-notes.mjs"),
        dest: join(base, "hooks", "verify-notes.mjs"),
      });
    }
    if (withAgents) {
      files.push({
        src: join(repoRoot, "templates", "snow-agents", "subagents.json"),
        dest: join(base, "subagents.recommended.json"),
      });
    }
    return files;
  },

  inspect({ scope, projectDir }) {
    const baseDir = scope === "global" ? resolveSnowHome() : join(projectDir, ".snow");
    const hookPath = join(baseDir, "hooks", "snow-workflow-hook.mjs");
    const subagentsTpl = join(baseDir, "subagents.recommended.json");
    return [
      `Snow CLI workflow hook : ${existsSync(hookPath) && existsSync(join(baseDir, "hooks", "verify-notes.mjs")) ? "files installed, activation unverified" : "missing or incomplete (install --with-hooks)"}`,
      `Snow CLI subagents cfg : ${existsSync(subagentsTpl) ? "role source installed" : "not installed (install --with-agents)"}`,
    ];
  },
};
