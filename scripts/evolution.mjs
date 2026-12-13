import { strategy } from "./adaptive.mjs";
import { realpathSync } from "node:fs";
import { parseArgs } from "node:util";
import { z } from "zod";
import { readData } from "./project-files.mjs";
import { checkRelative, withTaskState } from "./tasks-state.mjs";
import { evolutionReport, tasks } from "./insights.mjs";
import { recall } from "./memory.mjs";
import { learn } from "../dist/knowledge/index.js";
import { rank, sensitive, terms } from "../dist/knowledge/rank.js";
import { experiment, research } from "./experiments.mjs";
import { openStorage } from "../dist/storage/store.js";
import { compute25Metrics } from "../dist/evaluation/metrics.js";
import { MetaEvolutionEngine } from "../dist/meta-evolution/engine.js";
import { PromotionManager } from "../dist/deployment/manager.js";

const help = `evolve status | analyze | report | history | trajectory [TASK] | feedback TASK --file feedback.json
evolve diagnose | patterns | prevent [GOAL] | memories | share MEMORY --lesson TEXT | import --file pack.json
evolve propose SKILL (--lesson TEXT | --file FILE | --memory ID | --auto)
evolve diff ID | evaluate ID [--repeat N] [--timeout SECONDS] -- PROGRAM ARGS...
evolve promote ID | rollback ID
evolve research MANIFEST --file CANDIDATE -- PROGRAM ARGS...
All commands support --project DIR and return JSON.`;

const label = z.string().regex(/^[\w.-]{1,80}$/).refine(s=>!sensitive(s));
const count = z.number().int().nonnegative().max(1e10);
const schema = z.object({
  tokens:count.optional(), questions:count.optional(), model:label.optional(),
  corrected:z.boolean().optional(), regression:z.boolean().optional(), falseCompletion:z.boolean().optional(),
  skills:z.array(label).max(50).optional(), relevant:z.array(z.string().max(300).transform(checkRelative)).max(100).optional(),
  memory:z.record(z.string().max(160),z.enum(["helpful","harmful","neutral"])).optional(),
  cause:label.optional(),
}).strict().refine(o=>Object.keys(o).length>0);

function feedback(root,id,file) {
  if (!file) throw new Error("Supply --file");
  const data = schema.parse(readData(root,file));
  return withTaskState(root,true,state=>{
    const task = [...state.history,state.current].find(t=>t?.id===id);
    if (!task || !["completed","cancelled"].includes(task.phase)) throw new Error("Expected a closed task ID");
    const retrieved = new Set(task.usage?.contexts?.flatMap(c=>c.memory)??[]);
    if (Object.keys(data.memory??{}).some(key=>!retrieved.has(key))) throw new Error("Memory was not retrieved");
    task.feedback = {...task.feedback,...data};
    return {id,feedback:task.feedback};
  });
}

function trajectory(task) {
  if (!task) throw new Error("No matching task");
  const {id, phase, version, scope, timeline, startedAt, endedAt, feedback, usage} = task;
  return {id,phase,version,scope,timeline,startedAt,endedAt,feedback,
    checks:task.checks.map(({digest,gate,ok,exitCode,at,fingerprint})=>({digest,gate,ok,exitCode,at,fingerprint})),
    criteria:task.criteria?.map((criterion,i)=>({criterion,evidence:task.evidence[i]??null})),
    artifacts:task.artifacts, contexts:usage?.contexts, calls:usage?.events};
}

export function patterns(rows) {
  const failures = new Map();
  const successes = new Map();
  for (const t of rows) {
    let index=0;
    for (const c of t.checks.filter(c=>!c.ok)) {
      const cause = t.feedback?.cause ?? t.diagnoses?.[index++];
      const reason = cause && !sensitive(cause) ? cause.slice(0,300) : null;
      const key = JSON.stringify([c.digest,c.exitCode,reason]);
      if (!failures.has(key)) failures.set(key,{digest:c.digest,exitCode:c.exitCode,reason,tasks:[]});
      failures.get(key).tasks.push(t.id);
    }
    if (t.phase!=="completed" || t.feedback?.regression || t.feedback?.falseCompletion) continue;
    const strategy = {scope:t.scope,roles:Object.keys(t.usage?.byRole??{}),skills:t.feedback?.skills??[],
      gates:[...new Set(t.checks.map(c=>c.gate).filter(Boolean))]};
    const key = JSON.stringify(strategy);
    if (!successes.has(key)) successes.set(key,{...strategy,tasks:[],firstPass:0});
    const item = successes.get(key);
    item.tasks.push(t.id);
    if (t.checks.every(c=>c.ok)) item.firstPass++;
  }
  return {failures:[...failures.values()],successes:[...successes.values()].sort((a,b)=>b.firstPass-a.firstPass)};
}

function memories(root,rows) {
  return recall(root,"",{history:true}).map(item=>{
    const stats={retrieved:0,helpful:0,harmful:0,neutral:0};
    for (const t of rows) {
      if (t.usage?.contexts?.some(c=>c.memory.includes(item.id))) stats.retrieved++;
      const vote=t.feedback?.memory?.[item.id];
      if (["helpful","harmful","neutral"].includes(vote)) stats[vote]++;
    }
    return {id:item.id,...stats,status:item.archivedAt?"archived":item.superseded?"retired":item.stale||stats.harmful>stats.helpful?"review":"active"};
  });
}

const pack = z.object({version:z.literal(1),lesson:z.string().trim().min(4).max(800)
  .refine(s=>!sensitive(s)&&!/[\\/]|https?:|@|[\r\n]/i.test(s),"Use a generalized lesson without paths or credentials")}).strict();
function decision(root,id) {
  const item=recall(root).find(e=>e.id===id&&!e.stale&&!e.superseded);
  if (!item) throw new Error("Select a current confirmed memory");
  return item;
}
export function evolve(root,action,id,opts={}) {
  const rows=tasks(root);
  switch(action) {
    case "research": return research(root,id,opts);
    case "analyze": return evolutionReport(root);
    case "status":
    case "report": {
      const s = openStorage(root);
      try {
        return {
          report: evolutionReport(root),
          metrics25: compute25Metrics(s),
          efficiency: new MetaEvolutionEngine().analyzeEfficiency(s),
          canaries: s.queryPaged("canary_results", { whereSql: "project_id = ?", params: [s.projectId], limit: 20 }).items,
        };
      } finally { s.close(); }
    }
    case "history": {
      const s = openStorage(root);
      try {
        return {
          versions: new PromotionManager().listVersions(s, 50),
          generations: new MetaEvolutionEngine().listGenerations(s, 50),
          rollbacks: s.queryPaged("rollback_records", { whereSql: "project_id = ?", params: [s.projectId], orderBy: "created_at DESC", limit: 30 }).items,
        };
      } finally { s.close(); }
    }
    case "trajectory": return trajectory(id?rows.find(t=>t.id===id):rows.at(-1));
    case "feedback": return feedback(root,id,opts.file);
    case "diagnose": return patterns(rows).failures;
    case "patterns": return patterns(rows);
    case "memories": return memories(root,rows);
    case "share": decision(root,id); return pack.parse({version:1,lesson:opts.lesson});
    case "import": return learn(root,"suggest",pack.parse(readData(root,opts.file)).lesson);
    case "prevent": {
      const query=new Set(terms(id??rows.at(-1)?.goal??""));
      const similar=rows.filter(t=>terms(t.goal??"").some(term=>query.has(term)));
      return {...patterns(similar),...strategy(root,id??rows.at(-1)?.goal??"",rows.at(-1)?.scope)};
    }
    case "propose":
      if (opts.auto) {
        if (opts.memory || opts.file || opts.lesson) throw new Error("Use --auto alone");
        const votes=memories(root,rows);
        const active=new Set(votes.filter(v=>v.status==="active").map(v=>v.id));
        const lessons=recall(root).filter(e=>active.has(e.id)&&e.sources&&!e.module);
        const choice=rank(lessons,id,e=>e.text)[0];
        if (!choice) throw new Error("No relevant confirmed project-wide lesson");
        opts={...opts,memory:choice.item.id};
      }
      if (opts.memory) opts={...opts,lesson:decision(root,opts.memory).text};
    case "evaluate": case "diff": case "promote": case "rollback": {
      const expRes = experiment(root,action,id,opts);
      if (["propose","evaluate","promote","rollback"].includes(action)) {
        const s = openStorage(root);
        try {
          const now = new Date().toISOString();
          s.transaction((db) => {
            db.prepare(
              "INSERT OR REPLACE INTO experiments(id, project_id, kind, target_id, key, state, baseline_digest, candidate_digest, workspace_path, summary_json, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)"
            ).run(expRes.id, s.projectId, "skill", expRes.skill, expRes.id, expRes.state, null, null, null, JSON.stringify(expRes), now, now);
            if (action === "promote") {
              db.prepare(
                "INSERT OR IGNORE INTO version_lineage(id, project_id, object_type, target_id, version_tag, parent_version_id, source_kind, content_digest, modified_files_json, task_id, experiment_id, promotion_reason, evaluation_summary_json, compatibility_json, rollback_plan_json, state, snapshot_path, created_at, activated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
              ).run(expRes.id, s.projectId, "skill", expRes.skill, `exp-${expRes.id.slice(0,8)}`, null, "cli-evolve", expRes.id, JSON.stringify([`skills/${expRes.skill}/SKILL.md`]), null, expRes.id, "CLI evolve promote", JSON.stringify(expRes.evaluation ?? null), "{}", "{}", "active", null, now, now);
            } else if (action === "rollback") {
              db.prepare("UPDATE version_lineage SET state = 'rolled_back' WHERE id = ?").run(expRes.id);
              db.prepare(
                "INSERT INTO rollback_records(id, project_id, version_id, restored_version_id, object_type, target_id, reason, verified, failed_pattern_digest, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)"
              ).run(expRes.id, s.projectId, expRes.id, null, "skill", expRes.skill, "CLI evolve rollback", 1, null, now);
            }
          });
        } finally { s.close(); }
      }
      return expRes;
    }
    default: throw new Error(help);
  }
}
export function runEvolution(args) {
  const sep=args.indexOf("--");
  const {values,positionals}=parseArgs({args:sep<0?args:args.slice(0,sep),allowPositionals:true,
    options:{...Object.fromEntries(["project","file","lesson","memory","repeat","timeout"].map(k=>[k,{type:"string"}])),
      auto:{type:"boolean"},json:{type:"boolean"},help:{type:"boolean",short:"h"}}});
  if (!positionals.length||values.help) return console.log(help);
  if (positionals.length>2 || (sep>=0&&!["research","evaluate"].includes(positionals[0]))) throw new Error(help);
  const result=evolve(realpathSync(values.project??"."),positionals[0],positionals[1],
    {...values,command:sep<0?[]:args.slice(sep+1)});
  console.log(JSON.stringify(result,null,2));
  if (result.ok===false || (["research","evaluate"].includes(positionals[0]) && !result.evaluation?.eligible)) process.exitCode=1;
}
