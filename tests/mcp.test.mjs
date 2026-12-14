import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, realpathSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { repoRoot } from "../scripts/sync-skills.mjs";

function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),"DevLoop 工作区 "));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const path = file=>join(root,file);
  const cli = (...args)=>{
    const res=spawnSync(process.execPath,[join(repoRoot,"bin","cli.mjs"),...args],{cwd:root,encoding:"utf8"});
    assert.equal(res.status,0,res.stderr);
    return res.stdout;
  };
  return {root,path,cli,json:file=>JSON.parse(readFileSync(path(file),"utf8"))};
}

async function connect(t,spec) {
  const client = new Client({name:"devloop-test",version:"1.0.0"});
  await client.connect(new StdioClientTransport({command:spec.command,args:spec.args}));
  t.after(()=>client.close());
  return {
    names:(await client.listTools()).tools.map(x=>x.name),
    call:async(name,params={})=> {
      const r=await client.callTool({name,arguments:params});
      return r.isError ? {error:r.content[0].text} : JSON.parse(r.content[0].text);
    },
  };
}

test("Snow App plugin serves its bound project through real MCP, without activating the CLI", async t=>{
  const {cli,root,path}=fixture(t);
  writeFileSync(path("ROLE.md"),"My role\n");
  writeFileSync(path("order.js"),"export const formatId = n => String(n);");
  cli("init","--target","snow-app","--mode","copy");
  assert.ok(existsSync(path(".snow/skills/project-understanding/SKILL.md")));
  assert.ok(!existsSync(path(".snow/agents/architect.md")));
  assert.ok(readFileSync(path("ROLE.md"),"utf8").startsWith("My role"));
  const [item] = JSON.parse(cli("snow-app","plugin"));
  const manifest=JSON.parse(readFileSync(join(item.path,"plugin.json"),"utf8"));
  assert.equal(manifest.kind,"tool");
  assert.ok(existsSync(join(item.path,manifest.entry)));
  assert.ok(existsSync(join(item.path,manifest.skills[0],"SKILL.md")));
  const {call,names}=await connect(t,manifest.mcpServers.devloop);
  assert.ok(names.includes("business_trace") && names.includes("project_context") && names.includes("graph_explore") && names.includes("graph_impact"));
  assert.ok(!names.includes("memory_record") && !names.includes("design_compare"));
  assert.equal((await call("project_analyze")).root,realpathSync(root));
  assert.equal(Object.keys((await call("snow_app_setup")).subAgents).length,8);
  assert.match((await call("memory_record",{text:"Unauthorised"})).error,/not found/i);
  const pending=cli("run","Update order formatting","--host","snow-app","--scope","order.js","--","node","-v");
  assert.match(pending,/Awaiting Snow App/);
  assert.throws(()=>cli("task","check","--","node","--help"),/original check command/);
  assert.equal((await call("task_resume")).task.goal,"Update order formatting");
  assert.match((await call("task_dispatch",{role:"reviewer"})).brief,/order.js/);
});

test("Snow CLI uses different native settings, role files and hooks, with safe shared uninstall",t=>{
  const {cli,path,json}=fixture(t);
  cli("init","--target","snow-cli","--mode","copy");
  assert.ok(existsSync(path(".snow/agents/architect.md")));
  assert.ok(existsSync(path(".snow/hooks/onUserMessage.json")));
  assert.ok(!existsSync(path(".snow/devloop-app/setup.json")));
  writeFileSync(path(".snow/settings.json"),'{"mcpServers":{"existing":{"command":"custom"}}}');
  cli("mcp","install","--target","snow-cli");
  const servers=json(".snow/settings.json").mcpServers;
  assert.equal(servers.existing.command,"custom");
  assert.ok(servers.devloop.args.includes("serve"));
  cli("init","--target","snow-app","--mode","copy");
  cli("uninstall","--target","snow");
  assert.ok(existsSync(path(".snow/skills/grilling/SKILL.md")));
  assert.ok(existsSync(path(".snow/devloop-app/setup.json")));
  assert.ok(!existsSync(path(".snow/agents/architect.md")));
});

test("write access and a named check require server-side configuration",async t=>{
  const {root}=fixture(t);
  const {call}=await connect(t,{command:process.execPath,args:[join(repoRoot,"bin","cli.mjs"),"mcp","serve","--project",root,
    "--allow-write","--gate","version="+JSON.stringify([process.execPath,"-v"])]});
  const started=await call("task_create",{goal:"Validate runtime",scope:["src"],criteria:["Node runtime"]});
  assert.equal(started.task.phase,"working");
  assert.match((await call("verification_run",{gate:"not-configured"})).error,/not configured/);
  assert.equal((await call("verification_run",{gate:"version"})).receipt.exitCode,0);
  assert.equal((await call("task_complete",{evidence:["node -v returned the configured Node version"]})).task.phase,"completed");
});
