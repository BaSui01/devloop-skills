import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, basename, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { projectPath, readData, saveData } from "../scripts/project-files.mjs";
import { argumentsFor, display } from "./common.js";

const base = fileURLToPath(new URL("../", import.meta.url));
const pkg = JSON.parse(readFileSync(join(base, "package.json"), "utf8"));
const template = (file:string) => readFileSync(join(base,"templates",file),"utf8");
const hash = (s:string) => createHash("sha256").update(s).digest("hex");

function writeConfig(dest:string,body:string) {
  mkdirSync(dirname(dest),{recursive:true});
  const temp=dest+"."+randomUUID()+".tmp";
  try {
    writeFileSync(temp,body,{mode:0o600,flag:"wx"});
    renameSync(temp,dest);
  } finally { rmSync(temp,{force:true}); }
}

export function appSetup(root:string) {
  const setup = JSON.parse(template("snow-app-roles.json"));
  const hooks:Record<string,unknown> = {};
  for (const [key,mode] of Object.entries({onUserMessage:"classify",beforeToolCall:"guard",onSubAgentComplete:"evidence",afterToolCall:"verify"})) {
    if (mode==="verify" && !existsSync(join(root,".agents/notes"))) continue;
    hooks[key]={rules:[{description:"DevLoop " + mode, hooks:[{type:"command", enabled:true, timeout:5000,
      command:"node .snow/devloop-app/hook.mjs " + mode}]}]};
  }
  return { host:"snow-app", root, tool:"config-manage", subAgents:setup.agents, hooks,
    instructions:"In Snow App use list/get for this project, merge only missing rules, set and read back. Keep custom and disabled actions. Enable the tool plugin in this project." };
}

function connection(root:string, writable:boolean) {
  const local = !base.split(/[/\\]/).includes("_npx");
  const args = local ? [join(base,"bin","cli.mjs")] : ["--yes","devloop-skills@" + pkg.version];
  args.push("mcp","serve","--project",root);
  if (writable) args.push("--allow-write");
  return { command:local ? process.execPath : "npx", args };
}

export function installMcp(root:string, target:string, writable=false, dry=false) {
  if (target==="snow") target="snow-cli";
  const ids=target==="all"?["snow-cli","snow-app","codex","antigravity"]:[target];
  const spec=connection(root,writable);
  const changes:{host:string;path:string;status:string}[]=[];
  for (const host of ids) {
    let file:string;
    if (host==="snow-app") {
      // The App globally identifies a plugin by id. Bind each plugin to a
      // single workspace so a later import cannot silently change its root.
      const id=hash(root).slice(0,12);
      const dir=".snow/devloop-app/import-"+id;
      file=dir+"/plugin.json";
      const manifest=JSON.parse(template("snow-app/plugin.json"));
      manifest.id += ".p"+id;
      manifest.name = { default:"DevLoop · "+basename(root) };
      manifest.mcpServers.devloop={type:"stdio",...spec};
      const content = new Map([
        [file,JSON.stringify(manifest,null,2)+"\n"],
        [dir+"/index.js",template("snow-app/index.js")],
        [dir+"/skills/devloop-app/SKILL.md",template("snow-app/skills/devloop-app/SKILL.md")],
        [dir+"/config-manage.json",JSON.stringify(appSetup(root),null,2)+"\n"],
      ]);
      const receipt=dir+"/.devloop-install.json";
      const checksums=readData(root,receipt,{});
      for (const [path,body] of content) {
        const dest=projectPath(root,path);
        if (!existsSync(dest)) continue;
        const existing=readFileSync(dest,"utf8");
        if (existing!==body && checksums[path]!==hash(existing)) throw new Error("Preserved modified plugin file "+path);
      }
      if (!dry) {
        for (const [path,body] of content) {
          const dest=projectPath(root,path);
          writeConfig(dest,body);
        }
        saveData(root,receipt,Object.fromEntries([...content].map(([path,body])=>[path,hash(body)])));
      }
      changes.push({host,path:join(root,dir),status:dry?"preview":"import-and-enable-in-app"});
      continue;
    }
    if (host==="codex") {
      file=".codex/config.toml";
      const dest=projectPath(root,file);
      const body=existsSync(dest)?readFileSync(dest,"utf8"):"";
      const section="[mcp_servers.devloop]\ncommand = "+JSON.stringify(spec.command)+"\nargs = "+JSON.stringify(spec.args);
      if (!body.includes(section)) {
        if (/^\s*\[mcp_servers\.(?:["']?devloop["']?)(?:\.|\])/m.test(body)) throw new Error("Preserved existing Codex devloop server. Review "+file);
        if (!dry) {
          writeConfig(dest,body.trimEnd()+"\n\n"+section+"\n");
        }
      }
    } else {
      if (!["snow-cli","antigravity","json"].includes(host)) throw new Error("Unknown MCP target "+host);
      file=host==="snow-cli"?".snow/settings.json":host==="antigravity"?".agents/devloop-antigravity-mcp.json":".mcp.json";
      const data=readData<{ mcpServers?: Record<string, unknown> }>(root,file,{});
      if (!data || typeof data!=="object" || Array.isArray(data)) throw new Error("Invalid "+file);
      data.mcpServers ??= {};
      if (typeof data.mcpServers!=="object" || Array.isArray(data.mcpServers)) throw new Error("Invalid servers in "+file);
      const previous=data.mcpServers.devloop;
      if (previous && JSON.stringify(previous)!==JSON.stringify(spec)) throw new Error("Preserved existing server in "+file);
      data.mcpServers.devloop=spec;
      if (!dry && !previous) saveData(root,file,data);
    }
    changes.push({host,path:join(root,file),status:dry?"preview":host==="antigravity"?"import-in-host":"configured"});
  }
  return changes;
}

export function runSnowApp(args:string[]) {
  const {items,root,flags}=argumentsFor(args,{"allow-write":{type:"boolean"},"dry-run":{type:"boolean"}});
  if (flags.help) return console.log("snow-app setup|plugin [--project DIR] [--allow-write] [--dry-run]");
  if (items[0]==="setup") return display(appSetup(root));
  if (items[0]!=="plugin") throw new Error("Use snow-app plugin or snow-app setup");
  return display(installMcp(root,"snow-app",!!flags["allow-write"],!!flags["dry-run"]));
}
