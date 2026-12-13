import { cpSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function resolveSnowHome() {
  return process.env.SNOW_HOME ? resolve(process.env.SNOW_HOME) : join(homedir(), ".snow");
}

export const snowAdapter = {
  id: "snow",
  displayName: "Snow App",

  skillsDir(scope, projectDir) {
    return scope === "global"
      ? join(resolveSnowHome(), "skills")
      : join(projectDir, ".snow", "skills");
  },

  ruleFiles(scope, projectDir) {
    const file =
      scope === "global"
        ? join(resolveSnowHome(), "ROLE.md")
        : join(projectDir, ".snow", "ROLE.md");
    return [{ name: "snow", file }];
  },

  syncExtras({ scope, projectDir, withHooks, withAgents, dryRun, repoRoot }) {
    const baseDir = scope === "global" ? resolveSnowHome() : join(projectDir, ".snow");

    if (withHooks) {
      const srcHook = join(repoRoot, "scripts", "snow-workflow-hook.mjs");
      const destDir = join(baseDir, "hooks");
      const destFile = join(destDir, "snow-workflow-hook.mjs");
      if (existsSync(srcHook)) {
        console.log("\n[snow:hooks]");
        if (dryRun) {
          console.log(`  would install: ${destFile}`);
        } else {
          mkdirSync(destDir, { recursive: true });
          cpSync(srcHook, destFile);
          console.log(`  installed: ${destFile}`);
        }
      }
    }

    if (withAgents) {
      const srcAgents = join(repoRoot, "templates", "snow-agents", "subagents.json");
      const destAgents = join(baseDir, "subagents.recommended.json");
      if (existsSync(srcAgents)) {
        console.log("\n[snow:subagents-template]");
        if (dryRun) {
          console.log(`  would install: ${destAgents}`);
        } else {
          mkdirSync(baseDir, { recursive: true });
          cpSync(srcAgents, destAgents);
          console.log(`  installed: ${destAgents} (import via Snow config-manage scope=subAgents)`);
        }
      }
    }
  },

  inspect({ scope, projectDir }) {
    const baseDir = scope === "global" ? resolveSnowHome() : join(projectDir, ".snow");
    const hookPath = join(baseDir, "hooks", "snow-workflow-hook.mjs");
    const subagentsTpl = join(baseDir, "subagents.recommended.json");
    return [
      `Snow workflow hook : ${existsSync(hookPath) ? `installed (${hookPath})` : "not installed (run install --with-hooks)"}`,
      `Snow subagents cfg : ${existsSync(subagentsTpl) ? `ready (${subagentsTpl})` : "not installed (run install --with-agents)"}`,
    ];
  },
};
