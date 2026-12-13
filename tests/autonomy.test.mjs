import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { addMemory } from "../scripts/memory.mjs";
import { saveData } from "../scripts/project-files.mjs";

const supported=await import("node:sqlite").then(()=>true,()=>false);
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),"dl-auto-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,"skills","review");
  mkdirSync(dir,{recursive:true});
  const file=join(dir,"SKILL.md");
  const original="---\nname: review\ndescription: Check changes\n---\nReview files.\n";
  writeFileSync(file,original);
  addMemory(root,"During review verify imports.");
  const judge=join(root,"judge.mjs"),holdout=join(root,"holdout.mjs");
  for (const [i,path] of [judge,holdout].entries()) writeFileSync(path,`
    import {readFileSync} from "node:fs";
    const better=readFileSync(process.env.DEVLOOP_INPUT_FILE,"utf8").includes("verify imports");
    console.log(JSON.stringify({score:better?90:40,cases:[{id:"check${i}",ok:true}]}));`);
  function cli(...args) {
    const r=spawnSync(process.execPath,["bin/cli.mjs","autonomy",...args,"--project",root],{encoding:"utf8"});
    assert.equal(r.status,0,r.stderr);
    return JSON.parse(r.stdout);
  }
  const once=(...args)=>cli("once","--apply","--skill","review","--judge",judge,"--holdout",holdout,...args);
  return {root,once,cli,file,original,holdout};
}
test("daily reservations persist and a later regression restores exact bytes", {skip:!supported},t=>{
  const {root,once,cli,file,original}=fixture(t);
  assert.equal(once("--daily","15").state,"budget");
  assert.equal(once().state,"observing");
  assert.match(readFileSync(file,"utf8"),/verify imports/);
  assert.equal(once().calls,16);
  saveData(root,".agents/state/current-task.json",{history:[{id:"later",phase:"completed",
    feedback:{skills:["review"],regression:true},checks:[{ok:true}]}]});
  assert.equal(once().state,"rolled-back");
  assert.equal(readFileSync(file,"utf8"),original);
  assert.equal(once().state,"idle");
  const status=cli("status");
  assert.equal(status.jobs.length,1);
  assert.equal(status.events.filter(e=>e.kind==="task").length,1);
});
test("holdout veto blocks both variants", {skip:!supported},t=>{
  const {once,file,original,holdout}=fixture(t);
  writeFileSync(holdout,'console.log(JSON.stringify({score:100,veto:true,cases:[{id:"critical",ok:false}]}))');
  assert.equal(once().state,"rejected");
  assert.equal(readFileSync(file,"utf8"),original);
  assert.equal(once().state,"idle");
});

test("independent repairs yield a rule only after observed success", {skip:!supported},t=>{
  const {root,once,holdout,file}=fixture(t);
  rmSync(join(root,".agents/knowledge/memory.json"));
  for (const path of [holdout,join(root,"judge.mjs")]) {
    writeFileSync(path,readFileSync(path,"utf8").replace("verify imports","failed repeatedly"));
  }
  const digest="a".repeat(64);
  const history=["first","second"].map(id=>({id,phase:"completed",feedback:{skills:["review"]},
    checks:[{ok:false,digest,exitCode:1},{ok:true,digest,exitCode:0}]}));
  const save=()=>saveData(root,".agents/state/current-task.json",{history});
  save();
  assert.equal(once("--observe","1").state,"observing");
  assert.match(readFileSync(file,"utf8"),/failed repeatedly/);
  const state=()=>JSON.parse(readFileSync(join(root,".agents/state/learning.json"))).entries[0].state;
  assert.equal(state(),"pending");
  history.push({id:"next",phase:"completed",feedback:{skills:["review"]},checks:[{ok:true,digest}]});
  save();
  assert.equal(once().state,"stable");
  assert.equal(state(),"approved");
});

test("source research carries the winning generation across restarts", {skip:!supported},t=>{
  const {root,cli,holdout}=fixture(t);
  mkdirSync(join(root,"scripts"));
  const path="scripts/choice.mjs";
  writeFileSync(join(root,path),"export default 1");
  const generator=join(root,"generate.mjs");
  writeFileSync(generator,`import {readFileSync} from "node:fs";
    const {before}=JSON.parse(readFileSync(0,"utf8"));
    process.stdout.write(before.replace(/\\d+$/,x=>String(Number(x)+1)))`);
  const judge=join(root,"judge.mjs");
  for (const [i,file] of [judge,holdout].entries()) writeFileSync(file,`
    import {readFileSync} from "node:fs";
    const score=Number(readFileSync(process.env.DEVLOOP_INPUT_FILE,"utf8").split(" ").pop());
    console.log(JSON.stringify({score,cases:[{id:"case${i}",ok:true}]}))`);
  const next=()=>cli("once","--source",path,"--generator",generator,"--judge",judge,"--holdout",holdout);
  assert.equal(next().state,"selected");
  assert.equal(next().state,"selected");
  assert.equal(next().state,"finished");
  const [first,second]=cli("status").jobs;
  assert.equal(second.parent,first.key);
  assert.equal(second.evaluations[0].baseline,2);
  assert.equal(readFileSync(join(root,path),"utf8"),"export default 1");
});

test("a local edit during observation suspends rollback", {skip:!supported},t=>{
  const {root,once,file}=fixture(t);
  assert.equal(once().state,"observing");
  writeFileSync(file,"user edits");
  saveData(root,".agents/state/current-task.json",{history:[{id:"bad",phase:"completed",
    feedback:{skills:["review"],regression:true},checks:[]}]});
  assert.equal(once().state,"conflict");
  assert.equal(readFileSync(file,"utf8"),"user edits");
});

test("interrupted evaluation is charged before restart and resumes once", {skip:!supported},t=>{
  const {root,once,cli,file,original,holdout}=fixture(t);
  const flag=join(root,"interrupted");
  writeFileSync(holdout,`import {existsSync,writeFileSync} from "node:fs";
    if (!existsSync(${JSON.stringify(flag)})) {
      writeFileSync(${JSON.stringify(flag)},"1");
      process.exit(1);
    }
    `+readFileSync(holdout,"utf8"));
  assert.throws(()=>once(),/Evaluator failed/);
  assert.equal(readFileSync(file,"utf8"),original);
  assert.equal(once().state,"budget");
  assert.equal(once("--daily","32").state,"observing");
  const {jobs,calls}=cli("status");
  assert.equal(jobs.length,1);
  assert.equal(jobs[0].attempts,2);
  assert.equal(calls,32);
});

import { updatePolicy } from "../scripts/evolution-policy.mjs";
test("policy requires improvement on fresh holdout and retains the prior weights otherwise",()=>{
  const jobs=[];
  const store={save:row=>jobs.push(row)};
  function batch(reverse=false) {
    for (let i=0;i<4;i++) {
      const difficult=i%2===0;
      jobs.push({key:String(jobs.length),features:{retries:0,failures:difficult?2:0,yieldRate:difficult?0.25:0.8},
        phase:difficult===reverse?"stable":"rolled-back"});
    }
  }
  batch();
  batch(true);
  assert.equal(updatePolicy(store,jobs).failureWeight,1);
  assert.equal(jobs.at(-1).phase,"policy-retained");
  jobs.splice(4);
  batch();
  assert.equal(updatePolicy(store,jobs).failureWeight,0.5);
  assert.equal(jobs.at(-1).phase,"policy-updated");
  updatePolicy(store,jobs);
  assert.equal(jobs.length,9);
});
