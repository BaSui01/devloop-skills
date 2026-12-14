import { parseArgs } from "node:util";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { learn } from "../dist/knowledge/index.js";
import { rank } from "../dist/knowledge/rank.js";
import { recall } from "./memory.mjs";
import { evolve } from "./evolution.mjs";
import { experiment } from "./experiments.mjs";
import { researchGeneration } from "./research-loop.mjs";
import { priority, updatePolicy } from "./evolution-policy.mjs";
import { runAgent } from "./run.mjs";
import { tasks } from "./insights.mjs";
import { projectPath } from "./project-files.mjs";
import { hash, withStore } from "./evolution-store.mjs";
import { openStorage } from "../dist/storage/store.js";
import { AutonomyCoordinator } from "../dist/autonomy/coordinator.js";
import { loadConfig } from "../dist/core/config.js";
import { DevLoopRuntime } from "../dist/runtime/daemon.js";
import { createQueueTaskExecutor } from "../dist/runtime/task-executor.js";
import { runAgent as runHostAgent } from "./run.mjs";

const help = `autonomy once|daemon|status [--project DIR] [--interval 60]
  [--host HOST -- CHECK ARGS...]
  [--skill ID ... --judge /absolute/judge.mjs --holdout /absolute/holdout.mjs
   --daily 24 --observe 3 --apply]
  [--source scripts/name.mjs --generator /absolute/generator.mjs --generations 2 --judge FILE --holdout FILE]
By default collect and mine only. Budgets count evaluator processes per UTC day.`;

function collect(root, store, rows) {
  for (const t of rows) {
    const checks = t.checks.map(({digest,ok,exitCode})=>({digest,ok,exitCode}));
    const data = {id:t.id,phase:t.phase,checks,feedback:t.feedback,
      hosts:[...new Set(t.usage?.events?.map(e=>e.host))]};
    store.event("task", data, hash(data));
    for (const failure of checks.filter(c=>!c.ok)) {
      const example = {task:t.id,digest:failure.digest,exit:failure.exitCode,
        recovered:checks.slice(checks.indexOf(failure)+1).some(c=>c.ok && c.digest===failure.digest)};
      store.event("regression-case", example, hash(example));
    }
  }
  for (const item of learn(root,"mine")) {
    store.event("lesson",{id:item.id,kind:item.kind,support:item.support},item.id);
  }
}

// Never copy command output or agent prose into automatically generated rules.
function generated(root, rows, skill) {
  const candidates=[];
  for (const item of learn(root,"list")) {
    if (item.module!=="." || item.state!=="pending" || item.kind!=="repeated-failure") continue;
    const digest=/^Repeated check ([a-f0-9]{12}) exit /.exec(item.text)?.[1];
    if (!digest) continue;
    const evidence=rows.filter(t=>t.phase==="completed" && t.feedback?.skills?.includes(skill) &&
      item.support.some(ref=>ref.startsWith(t.id+"#")) && t.checks.some((c,i)=>
        !c.ok && c.digest.startsWith(digest) && t.checks.slice(i+1).some(r=>r.ok&&r.digest===c.digest)));
    if (new Set(evidence.map(t=>t.id)).size<2) continue;
    candidates.push({id:item.id,generated:true,
      text:"During "+skill+" work, check "+digest+" failed repeatedly. Run that gate early when available and verify the same gate after repairs."});
  }
  return candidates;
}

function advance(root, store, job, rows, observe) {
  const change = action => {
    const {state,skill} = experiment(root,"diff",job.id,{});
    if (skill!==job.skill) throw new Error("Unexpected experiment target");
    if (state !== (action==="promote" ? "promoted" : "rolled-back")) {
      experiment(root,action,job.id,{recover:true});
    }
  };
  if (job.phase==="promoting") {
    change("promote");
    job.deployed=hash(readFileSync(projectPath(root,"skills/"+job.skill+"/SKILL.md"),"utf8"));
    job.phase="observing";
    store.save(job);
  }
  if (job.phase==="observing") {
    const source=readFileSync(projectPath(root,"skills/"+job.skill+"/SKILL.md"),"utf8");
    if (hash(source)!==job.deployed) {
      job.phase="conflict";
      store.save(job);
      return job.phase;
    }
    const sample = rows.filter(t=>!job.prior.includes(t.id) && t.feedback?.skills?.includes(job.skill));
    const bad = sample.find(({feedback:f})=>f.regression || f.falseCompletion || f.corrected);
    if (bad) {
      job.failure=bad.id;
      job.phase="reverting";
      store.save(job);
    } else {
      const good = sample.filter(t=>t.phase==="completed" && t.checks.length && t.checks.every(c=>c.ok));
      if (good.length >= (job.observe ?? observe)) {
        if (job.generated && learn(root,"list").some(m=>m.id===job.memory && m.state==="pending")) {
          learn(root,"approve",job.memory,{lesson:job.lesson});
        }
        job.phase="stable";
        job.evidence=good.map(t=>t.id);
        store.save(job);
      }
    }
  }
  if (job.phase==="reverting") {
    change("rollback");
    job.phase="rolled-back";
    store.save(job);
  }
  return job.phase;
}

function compare(root,store,job,lesson,opts) {
  // Two placements, two evaluators, two paired runs each. Reserve before starting.
  if (!store.reserve(16,opts.daily)) return "budget";
  job.phase="testing";
  job.attempts=(job.attempts??0)+1;
  store.save(job);
  job.trials=[];
  for (const leading of [false,true]) {
    const {id} = experiment(root,"propose",job.skill,{lesson,leading});
    const trial={id,leading,gain:Infinity,results:[]};
    for (const file of [opts.judge,opts.holdout]) {
      const {evaluation:e}=experiment(root,"evaluate",id,{command:[process.execPath,file],repeat:2});
      trial.results.push(e);
      if (!e.eligible || e.pairs.some(p=>!p.tested || p.candidate<=p.baseline)) {
        trial.gain=0;
        break;
      }
      trial.gain=Math.min(trial.gain,e.candidate-e.baseline);
    }
    job.trials.push(trial);
  }
  const best=job.trials.sort((a,b)=>b.gain-a.gain)[0];
  job.id=best.id;
  job.gain=best.gain;
  job.phase=best.gain>0?"promoting":"rejected";
  store.save(job);
  return job.phase;
}

function cycle(root,store,opts) {
  const rows=tasks(root).filter(t=>["completed","cancelled"].includes(t.phase));
  collect(root,store,rows);
  if (opts.source) return researchGeneration(root,store,opts);
  if (!opts.apply) return "collected";
  const jobs=store.jobs();
  const pending=jobs.filter(j=>opts.skill.includes(j.skill) &&
    ["promoting","observing","reverting"].includes(j.phase));
  for (const job of pending) advance(root,store,job,rows,opts.observe);

  const active=new Set(evolve(root,"memories").filter(m=>m.status==="active").map(m=>m.id));
  const lessons=recall(root).filter(m=>active.has(m.id)&&m.sources&&!m.module);
  const policy=updatePolicy(store,jobs);
  const goals=[];
  for (const skill of opts.skill) {
    if (pending.some(j=>j.skill===skill)) continue;
    const source=readFileSync(projectPath(root,"skills/"+skill+"/SKILL.md"),"utf8");
    const options=[...generated(root,rows,skill),...rank(lessons,skill,m=>m.text).map(r=>r.item)];
    for (const item of options) {
      if (source.includes(item.text)) continue;
      const key=hash([skill,item.id,item.text,opts.suite]);
      const old=jobs.find(j=>j.key===key);
      if (old && (old.phase!=="testing" || old.attempts>=3)) continue;
      const history=jobs.filter(j=>j.skill===skill && ["stable","rolled-back","rejected"].includes(j.phase));
      const yieldRate=(1+history.filter(j=>j.phase==="stable").length)/(2+history.length);
      const failures=rows.filter(t=>t.feedback?.skills?.includes(skill) &&
        (t.feedback.regression || t.checks.some(c=>!c.ok))).length;
      const features={failures,yieldRate,retries:old?.attempts??0};
      const job=old??{key,skill,memory:item.id,generated:item.generated,lesson:item.generated?item.text:undefined};
      goals.push({item,priority:priority(features,policy),job:{...job,features}});
    }
  }
  const goal=goals.sort((a,b)=>b.priority-a.priority)[0];
  if (!goal) return pending.at(-1)?.phase ?? "idle";
  const {job,item}=goal;
  job.prior=rows.map(t=>t.id);
  job.observe=opts.observe;
  const result=compare(root,store,job,item.text,opts);
  return result==="promoting" ? advance(root,store,job,rows,opts.observe) : result;
}

export async function runAutonomy(args) {
  if (!args.length || args.includes("--help")) return console.log(help);
  const string={type:"string"};
  const divider=args.indexOf("--");
  const check=divider<0?[]:args.slice(divider+1);
  const {values:o,positionals:[action,...rest]}=parseArgs({args:divider<0?args:args.slice(0,divider),allowPositionals:true,options:{
    source:string,generator:string,generations:string,host:string,project:string,skill:{...string,multiple:true,default:[]},judge:string,holdout:string,
    daily:string,observe:string,interval:string,apply:{type:"boolean"}
  }});
  if (rest.length || !["daemon","once","status"].includes(action)) throw new Error(help);
  if (Boolean(o.host)!==Boolean(check.length) || (action==="status" && o.host)) throw new Error(help);
  const root=realpathSync(o.project??".");
  for (const [key,value] of Object.entries({generations:2,daily:24,observe:3,interval:60})) {
    o[key]=Number(o[key]??value);
    if (!Number.isInteger(o[key])||o[key]<1||o[key]>86400) throw new Error(help);
  }
  if (o.source && (o.apply || !o.generator || !isAbsolute(o.generator))) throw new Error(help);
  if (o.apply && (!o.skill.length || o.skill.some(s=>!/^[a-z0-9][a-z0-9-]{0,63}$/.test(s)))) throw new Error(help);
    if (o.apply && o.judge && o.holdout) {
      if (![o.judge,o.holdout].every(f=>f && isAbsolute(f))) throw new Error(help);
      o.suite=[o.judge,o.holdout].map(f=>hash(readFileSync(f,"utf8")));
      if (o.suite[0]===o.suite[1]) throw new Error("Use distinct evaluators");
    } else if (o.source) {
      if (![o.judge,o.holdout].every(f=>f && isAbsolute(f))) throw new Error(help);
      o.suite=[o.judge,o.holdout].map(f=>hash(readFileSync(f,"utf8")));
      if (o.suite[0]===o.suite[1]) throw new Error("Use distinct evaluators");
    } else if (o.apply) {
      o.builtin=true;
    }
  if (action === "daemon" && !o.judge && !o.holdout && !o.source) {
    const runtime = new DevLoopRuntime(root);
    const coordinator = new AutonomyCoordinator();
    const cfg = loadConfig(root).config;
    const onExecuteTask =
      o.host || (cfg.verification?.gates?.length ?? 0) > 0
        ? createQueueTaskExecutor({
            projectDir: root,
            host: o.host,
            check: check.length ? check : undefined,
            team: "adaptive",
          })
        : undefined;
    await runtime.startDaemon({
      intervalSeconds: o.interval,
      hooks: {
        onExecuteTask,
        onIdleEvolution: async (storage) => {
          const coord = coordinator.runCycle(storage, {
            applySkills: Boolean(o.apply),
            targetSkills: o.skill,
            canaryMinSamples: o.observe,
          });
          if (o.host) {
            const active = tasks(root).at(-1);
            if (active?.mode === "continuous" && ["working", "diagnose"].includes(active.phase)) {
              runHostAgent(["--project", root, "--resume", "--queue", "1", "--host", o.host, "--team", "adaptive", "--", ...check]);
            }
          }
          return { didWork: !coord.idleSleep, phase: coord.phase };
        },
      },
    });
    return;
  }

  let failures=0,previous;
  do {
    try {
      if (o.suite?.some((digest,i)=>digest!==hash(readFileSync([o.judge,o.holdout][i],"utf8"))))
        throw new Error("Evaluator changed. Restart to use the new suite.");
      let runCoord = false;
      const result=await withStore(root,store=>{
        if (action==="status") return store.report();
        if (o.builtin) {
          runCoord = true;
          return { pendingBuiltin: true, calls: store.report().calls };
        }
        const state=cycle(root,store,o);
        if (!o.apply && !o.source) runCoord = true;
        if (o.host) {
          const active=tasks(root).at(-1);
          if (active?.mode==="continuous" && ["working","diagnose"].includes(active.phase)) {
            runHostAgent(["--project",root,"--resume","--queue","1","--host",o.host,"--team","adaptive","--",...check]);
          }
        }
        return {state,calls:store.report().calls};
      });
      if (runCoord) {
        const s = openStorage(root);
        try {
          const coord = new AutonomyCoordinator().runCycle(s, {
            applySkills: Boolean(o.builtin),
            targetSkills: o.skill,
            canaryMinSamples: o.observe,
          });
          if (o.builtin) {
            result.state = coord.phase;
            result.coordinator = coord;
            delete result.pendingBuiltin;
          }
        } finally {
          s.close();
        }
      }
      const output=JSON.stringify(result);
      if (output!==previous) console.log(output);
      previous=output;
      failures=0;
    } catch (error) {
      if (action!=="daemon") throw error;
      if (!failures) console.error(error.message);
      failures=Math.min(5,failures+1);
    }
    if (action!=="daemon") return;
    await sleep(Math.min(86400,o.interval*2**failures)*1000);
  } while (true);
}
