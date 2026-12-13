import { evolutionReport } from "../scripts/insights.mjs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { buildGraph, impact } from "../scripts/graph.mjs";
import { inspectContext } from "../scripts/context.mjs";
import { executeTask } from "../scripts/tasks.mjs";
import { addMemory, recall } from "../scripts/memory.mjs";
import { inspectVisual } from "../scripts/visual.mjs";
import { designCatalog } from "./design.js";
import { buildContext, contracts, domain, trace } from "./knowledge/index.js";
import { testPlan } from "./testing.js";
import { reviewChanges, health } from "./health.js";
import { argumentsFor, display, listed, type Graph } from "./common.js";
import { installMcp, appSetup } from "./host-config.js";

const message = (data:unknown) => {
  const raw = JSON.stringify(data);
  const text = raw.length <= 100000 ? raw : JSON.stringify({ truncated:true, preview:raw.slice(0,90000) });
  return { content:[{type:"text" as const, text}] };
};

export function createMcp(root:string, writable=false, browser=false, gates=new Map<string,string[]>()) {
  const server = new McpServer({name:"devloop-skills",version:"0.6.0"});
  server.registerTool("evolution_report",{description:"Read local completion, retrieval and recovery metrics by version."},async()=>message(evolutionReport(root)));
  const input = z.string().trim().min(1).max(4000);
  const paths = z.array(input).max(50);
  const positive = z.number().int().nonnegative();
  const task = (action:string,...args:string[])=> executeTask([action,"--project",root,...args]);
  const guarded = () => { if (!writable) throw new Error("Read-only server. Start with --allow-write for this operation."); };
  const role = z.enum(["researcher","architect","designer","implementer","backend-developer","frontend-developer","browser-verifier","reviewer"]);
  const strings = (name:string, values:string[]) => values.flatMap((item) => [name,item]);
  server.registerTool("project_analyze",{description:"Read the current project and check index freshness."},async()=>{
    const {ok,files,changed,stack,commands,fingerprint,issues}=inspectContext(root);
    return message({root,ok,files,changed:changed.slice(0,100),stack,commands,fingerprint,issues,writable,browser,gates:[...gates.keys()]});
  });
  server.registerTool("project_context",{description:"Rank relevant project sources, peers, decisions and tests.",inputSchema:{
    goal:input,scope:paths.optional(),maxTokens:z.number().int().min(256).max(50000).optional(),
  }},async({goal,...opts})=>message(buildContext(root,goal,opts)));
  server.registerTool("project_graph",{description:"Read a page of dependency and symbol edges.",inputSchema:{
    file:input.optional(), offset:positive.default(0),limit:positive.min(1).max(200).default(50),
  }},async({file,offset,limit})=>{
    const graph:Graph = buildGraph(root);
    const links = graph.edges.filter(e=>!file||e.from===file||e.to===file);
    return message({fingerprint:graph.fingerprint,total:links.length,edges:links.slice(offset,offset+limit),
      symbols:graph.symbols.filter(s=>!file||s.file===file).slice(offset,offset+limit),warnings:graph.warnings});
  });
  server.registerTool("project_impact",{description:"Find consumers and tests for a relative path.",inputSchema:{path:input}},
    async({path})=>message(impact(buildGraph(root),path)));
  server.registerTool("business_trace",{description:"Trace route or domain evidence.",inputSchema:{query:input}},
    async({query})=>message(trace(root,query)));
  server.registerTool("project_contracts",{description:"Match source API registrations and clients."},async()=>message(contracts(root)));
  server.registerTool("project_domain",{description:"Find business entities and process evidence."},async()=>message(domain(root)));
  server.registerTool("design_inspect",{description:"Inventory components, references and design tokens."},async()=>message(designCatalog(root)));
  server.registerTool("design_compare",{description:"Compare a local browser view with a named baseline. Requires --allow-browser.",inputSchema:{
    url:input,name:input,selectors:paths.optional(),
  }},async({url,name,selectors})=>{
    if (!browser) throw new Error("Requires --allow-browser at server startup");
    const result=await inspectVisual(["compare","--project",root,"--name",name,"--url",url,...strings("--selector",selectors??[])]);
    return message({ok:result.ok,report:result.report,frames:result.frames.map((f:{id:string,issues:string[]})=>({id:f.id,issues:f.issues}))});
  });
  server.registerTool("memory_search",{description:"Find active decisions and recheck stale sources.",inputSchema:{query:input}},async({query})=>message(recall(root,query)));
  server.registerTool("memory_record",{description:"Save a confirmed decision with source evidence.",inputSchema:{
    text:input,source:paths.default([]),kind:z.enum(["decision","rule","pitfall"]).default("decision"),
  }},async({text,...values})=>{guarded();return message(addMemory(root,text,values));});
  server.registerTool("task_create",{description:"Start an authorized project task.",inputSchema:{goal:input,scope:paths,criteria:paths.min(1)}},
    async({goal,scope,criteria})=>{guarded();return message(task("start",goal,...strings("--scope",scope),...strings("--accept",criteria)));});
  server.registerTool("task_resume",{description:"Read the current task, pending checks and handoff."},async()=>message(task("status")));
  server.registerTool("task_dispatch",{description:"Prepare a scoped assignment for a host role. The calling host delegates it.",inputSchema:{role}},
    async({role})=>message({role,brief:task("brief",role).brief}));
  server.registerTool("verification_run",{description:"Run a named, operator-supplied command on the active task.",inputSchema:{gate:input}},
    async({gate})=>{guarded();const command=gates.get(gate);if(!command)throw new Error("Gate not configured");
      return message(task("check","--gate",gate,"--",...command));});
  server.registerTool("task_complete",{description:"Complete a verified task with evidence per criterion.",inputSchema:{evidence:paths.min(1)}},
    async({evidence})=>{guarded();return message(task("complete",...strings("--evidence",evidence)));});
  server.registerTool("review_changes",{description:"Review Git changes and related static findings."},async()=>message(reviewChanges(root)));
  server.registerTool("audit_project",{description:"Audit source and project policy.",inputSchema:{deep:z.boolean().default(false)}},async({deep})=>message(health(root,{deep})));
  server.registerTool("test_plan",{description:"Recommend regression tests for changes.",inputSchema:{files:paths.optional()}},async({files})=>message(testPlan(root,files)));
  server.registerTool("snow_app_setup",{description:"Read native Snow App role and hook settings for config-manage."},async()=>message(appSetup(root)));
  return server;
}

export async function runMcp(argv:string[]) {
  const {root,items,flags} = argumentsFor(argv,{target:{type:"string"},"allow-write":{type:"boolean"},"allow-browser":{type:"boolean"},
    "dry-run":{type:"boolean"},gate:{type:"string",multiple:true}});
  if(flags.help||!items.length) return console.log('mcp serve [--project DIR] [--allow-write] [--allow-browser] [--gate name=JSON-argv]\\nmcp install --target all|snow-cli|snow-app|codex|antigravity|json [--dry-run] [--allow-write]'.replace("\\n","\n"));
  if(items.length!==1)throw new Error("Choose mcp serve or install");
  if(items[0]==="install")return display(installMcp(root,String(flags.target??"json"),!!flags["allow-write"],!!flags["dry-run"]));
  if(items[0]!=="serve")throw new Error("Choose mcp serve or install");
  const gates=new Map<string,string[]>();
  for(const spec of listed(flags.gate)) {
    const i=spec.indexOf("=");
    const key=spec.slice(0,i);
    const cmd=JSON.parse(spec.slice(i+1));
    if(i<=0||!/^[\w.-]+$/.test(key)||!Array.isArray(cmd)||!cmd.length||!cmd.every(s=>typeof s==="string")||gates.has(key)) throw new Error("Invalid gate specification");
    gates.set(key,cmd);
  }
  await createMcp(root,!!flags["allow-write"],!!flags["allow-browser"],gates).connect(new StdioServerTransport());
}
