import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { executeTask } from "../scripts/tasks.mjs";
import { saveData } from "../scripts/project-files.mjs";
import { evolve } from "../scripts/evolution.mjs";
import { guidance } from "../scripts/insights.mjs";
import { addMemory, recall } from "../scripts/memory.mjs";

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"dl-feedback-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
test("preserve recovery, evidence and opt-in feedback after advancing", t=>{
  const dir=fixture(t);
  const task=(...args)=>executeTask(["--project",dir,...args]).task;
  const {id}=task("start","repair imports","--accept","compiles");
  const check=()=>task("check","--",process.execPath,"-e","if(!require('fs').existsSync('fixed.json'))process.exit(2)");
  check();
  task("retry","--reason","missing generated types");
  saveData(dir,"fixed.json",{});
  check();
  task("complete","--evidence","compiler exited with status zero");
  task("start","next task");
  const trail=evolve(dir,"trajectory",id);
  assert.equal(trail.criteria[0].evidence,"compiler exited with status zero");
  assert.ok(trail.timeline.some(e=>e.phase==="diagnose"));
  assert.equal(evolve(dir,"diagnose")[0].reason,"missing generated types");
  const report=()=>evolve(dir,"analyze").metrics;
  assert.equal(report().firstPassRate,0);
  assert.equal(report().recoveryRate,1);
  assert.equal(report().tokensPerSuccess,null);
  saveData(dir,"feedback.json",{tokens:700,corrected:false,relevant:["api.ts"]});
  evolve(dir,"feedback",id,{file:"feedback.json"});
  assert.equal(report().tokensPerSuccess,700);
  assert.equal(report().correctionRate,0);
  assert.equal(guidance(dir,["."]).get("api.ts"),1);
  assert.equal(guidance(dir,["src"]).size,0);
  saveData(dir,"feedback.json",{memory:{unknown:"helpful"}});
  assert.throws(()=>evolve(dir,"feedback",id,{file:"feedback.json"}),/not retrieved/);
});
test("shared knowledge is generalized and quarantined on arrival", t=>{
  const a=fixture(t), b=fixture(t);
  const memory=addMemory(a,"Private widget convention");
  const pack=evolve(a,"share",memory.id,{lesson:"Prefer an active shared widget"});
  assert.ok(!JSON.stringify(pack).includes("Private"));
  saveData(b,"lesson.json",pack);
  assert.equal(evolve(b,"import",undefined,{file:"lesson.json"})[0].state,"pending");
  assert.equal(recall(b).length,0);
  assert.throws(()=>evolve(a,"share",memory.id,{lesson:"See /private/project"}));
});

import { learn } from "../dist/knowledge/index.js";
import { runMemory } from "../scripts/memory.mjs";
import { compareHosts } from "../scripts/matrix.mjs";
import { strategy } from "../scripts/adaptive.mjs";

test("strategy mining needs independent wins and an explicit lesson, and archive is reversible",t=>{
  const root=fixture(t);
  const task={goal:"review permissions",phase:"completed",scope:["api"],feedback:{skills:["code-review"]},
    usage:{calls:1,events:[{host:"codex"}],byRole:{implementer:1}},checks:[{ok:true}]};
  saveData(root,".agents/state/current-task.json",{history:[{...task,id:"first"},{...task,id:"second"}]});
  assert.equal(strategy(root,"review permissions",["api"]).recommendations[0].count,2);
  assert.equal(strategy(root,"review permissions",["ui"]).recommendations.length,0);
  const [item]=learn(root,"mine",undefined,{module:"api"});
  assert.equal(item.kind,"successful-strategy");
  assert.throws(()=>learn(root,"approve",item.id),/lesson/);
  learn(root,"approve",item.id,{lesson:"Review caller permissions before changing API access"});
  const [{id}]=recall(root);
  runMemory(["archive",id,"--project",root,"--json"]);
  assert.equal(recall(root).length,0);
  runMemory(["restore",id,"--project",root,"--json"]);
  assert.equal(recall(root)[0].id,id);
});
test("matrix distinguishes consistent failure from success and rejects mismatched inputs",()=>{
  const a={host:"codex",team:false,cases:[{id:"access",ok:false}]};
  const b={...a,host:"snow-cli"};
  assert.equal(compareHosts([a,b]).ok,false);
  assert.equal(compareHosts([a,b]).rows[0].consistent,true);
  assert.throws(()=>compareHosts([a,{...b,team:true}]),/matching/);
});

import { runAgent } from "../scripts/run.mjs";

test("adaptive team needs comparable successful samples from the selected host",t=>{
  const root=fixture(t);
  const dry=()=>JSON.parse(capture(()=>runAgent(["repair imports","--project",root,"--host","codex","--team","adaptive","--model","default","--model","fast","--dry-run","--","node","-v"])));
  function capture(fn) {
    const log=console.log;
    let report;
    try {console.log=value=>{report=value};fn();return report} finally { console.log=log; }
  }
  assert.equal(dry().plan.length,1);
  assert.equal(dry().selectedModel,"default");
  const run=(team,phase)=>({goal:"repair imports",scope:["."],phase,feedback:{model:team?"fast":"default"},usage:{
    calls:team?3:1,byRole:team?{implementer:1,reviewer:1,researcher:1}:{implementer:1},events:[{host:"codex"}]}});
  saveData(root,".agents/state/current-task.json",{history:[
    run(false,"completed"),run(false,"cancelled"),run(true,"completed"),run(true,"completed")
  ]});
  assert.equal(dry().selectedModel,"fast");
  assert.ok(dry().plan.some(p=>p.role==="reviewer"));
});

test("compare supplied dependency manifests without replacing production configuration",t=>{
  const root=fixture(t);
  saveData(root,"package.json",{dependencies:{example:"1"}});
  saveData(root,"candidate.json",{dependencies:{example:"2"}});
  const result=evolve(root,"research","package.json",{file:"candidate.json",repeat:1,command:[
    process.execPath,"-e",'const p=require(process.env.DEVLOOP_INPUT_FILE); console.log(p.dependencies.example==="2"?100:50)'
  ]});
  assert.equal(result.evaluation.eligible,true);
  assert.notEqual(result.baseline,result.candidate);
  assert.throws(()=>evolve(root,"research","../package.json",{file:"candidate.json"}),/traversal/);
});
