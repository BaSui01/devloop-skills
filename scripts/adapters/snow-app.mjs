import { existsSync } from "node:fs";
import { join } from "node:path";
import { resolveSnowHome } from "./snow.mjs";

// The desktop app discovers the shared skill roots and ROLE.md, but stores
// enabled MCP servers, agents and event handlers in its own application DB.
export const snowAppAdapter = {
  id: "snow-app",
  displayName: "Snow App",
  skillsDir(scope, projectDir) {
    return join(scope === "global" ? resolveSnowHome() : join(projectDir, ".snow"), "skills");
  },
  ruleFiles(scope, projectDir) {
    return [{ name: "snow-app", file: join(scope === "global" ? resolveSnowHome() : projectDir, "ROLE.md") }];
  },
  extraFiles({ scope, projectDir, withHooks, withAgents, repoRoot }) {
    const base = join(scope === "global" ? resolveSnowHome() : join(projectDir, ".snow"), "devloop-app");
    const file = (src, name) => ({ src: join(repoRoot, src), dest: join(base, name) });
    const files = [file("templates/snow-app", "plugin")];
    if (withAgents) files.push(file("templates/snow-app-roles.json", "setup.json"));
    if (withHooks) files.push(file("scripts/snow-workflow-hook.mjs", "hook.mjs"),
      file("skills/decision-notes/scripts/verify-notes.mjs", "verify-notes.mjs"));
    return files;
  },
  inspect({scope, projectDir}) {
    const dir = join(scope === "global" ? resolveSnowHome() : join(projectDir,".snow"), "devloop-app");
    return ["Snow App desktop  : " + (existsSync(join(dir,"plugin","plugin.json"))
      ? "plugin ready at " + join(dir,"plugin") + " (confirm project enablement in the app)"
      : "plugin missing")];
  },
};
