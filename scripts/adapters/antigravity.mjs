import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function resolveGeminiHomes() {
  const home = homedir();
  const geminiConfigHome = process.env.GEMINI_CONFIG_DIR
    ? resolve(process.env.GEMINI_CONFIG_DIR)
    : join(home, ".gemini", "config");
  const geminiHome = process.env.GEMINI_HOME ? resolve(process.env.GEMINI_HOME) : join(home, ".gemini");
  return { geminiConfigHome, geminiHome };
}

function findChromeDevToolsActivePort() {
  const home = homedir();
  const candidates =
    process.platform === "win32"
      ? [
          join(
            process.env.LOCALAPPDATA || join(home, "AppData", "Local"),
            "Google",
            "Chrome",
            "User Data",
            "DevToolsActivePort",
          ),
        ]
      : process.platform === "darwin"
        ? [join(home, "Library", "Application Support", "Google", "Chrome", "DevToolsActivePort")]
        : [
            join(home, ".config", "google-chrome", "DevToolsActivePort"),
            join(home, ".config", "chromium", "DevToolsActivePort"),
          ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

export const antigravityAdapter = {
  id: "antigravity",
  displayName: "Antigravity",

  skillsDir(scope, projectDir) {
    return scope === "global"
      ? join(resolveGeminiHomes().geminiConfigHome, "skills")
      : join(projectDir, ".agents", "skills");
  },

  ruleFiles(scope, projectDir) {
    if (scope === "global") {
      return [{ name: "antigravity", file: join(resolveGeminiHomes().geminiHome, "GEMINI.md") }];
    }
    return [
      { name: "antigravity+codex", file: join(projectDir, "AGENTS.md") },
      { name: "antigravity-rule", file: join(projectDir, ".agents", "rules", "devloop-workflow.md") },
    ];
  },

  extraFiles({ scope, projectDir, withAgents, repoRoot }) {
    if (!withAgents) return [];
    const root = scope === "project" ? join(projectDir, ".agents") : resolveGeminiHomes().geminiConfigHome;
    const src = join(repoRoot, "templates", "subagents");
    return readdirSync(src).filter((f) => f.endsWith(".md")).sort().map((f) => ({
      src: join(src, f), dest: join(root, "devloop-roles", f),
    }));
  },

  inspect({ scope, projectDir }) {
    const { geminiConfigHome } = resolveGeminiHomes();
    const roles = join(scope === "project" ? join(projectDir, ".agents") : geminiConfigHome, "devloop-roles");
    const mcpConfigPath = join(geminiConfigHome, "mcp_config.json");
    const hasChromeMcp =
      existsSync(mcpConfigPath) && readFileSync(mcpConfigPath, "utf8").includes("chrome-devtools");
    const activePort = findChromeDevToolsActivePort();
    return [
      `Antigravity roles  : ${existsSync(join(roles, "researcher.md")) ? "briefs installed, host registration unverified" : "briefs missing"}`,
      `Antigravity MCP    : ${hasChromeMcp ? "chrome-devtools configured" : "chrome-devtools not found in mcp_config.json (see templates/mcp_config.recommended.json)"}`,
      `Chrome DevTools    : ${activePort ? `DevToolsActivePort active (${activePort})` : "not detected (enable chrome://inspect/#remote-debugging for --autoConnect)"}`,
    ];
  },
};
