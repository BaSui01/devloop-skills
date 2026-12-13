import { terms } from "../dist/knowledge/rank.js";
import { readAllTasksFromSqlite } from "../dist/storage/sync-bridge.js";
import { readData } from "./project-files.mjs";

export function tasks(root) {
  const state = readData(root, ".agents/state/current-task.json", {});
  const jsonRows = [...(state.history ?? []), ...(state.current ? [state.current] : [])];
  let sqliteRows = [];
  try {
    sqliteRows = readAllTasksFromSqlite(root);
  } catch (err) {
    throw new Error(`Failed reading SQLite tasks: ${err instanceof Error ? err.message : String(err)}`);
  }
  // Authoritative merge: SQLite records win over stale JSON mirrors; JSON-only fixtures supplement cleanly.
  const byId = new Map();
  for (const row of jsonRows) {
    if (row?.id) byId.set(row.id, row);
  }
  for (const row of sqliteRows) {
    if (row?.id) byId.set(row.id, row);
  }
  return [...byId.values()];
}
const ratio = (n,d) => d ? n/d : null;
const sum = (rows, field) => rows.reduce((n,t)=>n+field(t),0);
const mean = (rows,field) => ratio(sum(rows,field),rows.length);
const won = t => t.phase === "completed";
const failed = t => t.checks.some(c=>!c.ok);
const closed = t => won(t) || t.phase === "cancelled";
function summary(rows) {
  const successes = rows.filter(won);
  const assessed = rows.filter(t=>t.criteria?.length);
  const feedback = rows.filter(t=>t.feedback);
  const repeats = new Set();
  let repeated = 0;
  for (const t of rows.filter(failed)) {
    const keys = t.checks.filter(c=>!c.ok && c.digest).map(c=>c.digest+"/"+c.exitCode);
    if (keys.some(k=>repeats.has(k))) repeated++;
    keys.forEach(k=>repeats.add(k));
  }
  const flags = key => mean(feedback.filter(t=>typeof t.feedback[key]==="boolean"),t=>+t.feedback[key]);
  const perSuccess = get => rows.every(t=>Number.isFinite(get(t))) ? ratio(sum(rows,get),successes.length) : null;
  const matches = feedback.filter(t=>t.feedback.relevant && t.usage?.contexts?.length);
  const pairs = matches.map(t=>{
    const files = new Set(t.usage.contexts.flatMap(c=>c.files));
    const needed = new Set(t.feedback.relevant);
    return {hits:[...needed].filter(f=>files.has(f)).length, files:files.size, needed:needed.size};
  });
  const feedbackIds = feedback.flatMap(t=>Object.values(t.feedback.memory ?? {}));
  return {tasks:rows.length,metrics:{
    successRate:mean(rows,t=>+won(t)), firstPassRate:mean(rows,t=>+(won(t)&&!failed(t))),
    recoveryRate:mean(rows.filter(failed),t=>+won(t)),
    coverage:ratio(sum(assessed,t=>won(t)?Math.min(t.criteria.length,t.evidence.length):0),sum(assessed,t=>t.criteria.length)),
    repeatFailureRate:ratio(repeated,rows.filter(failed).length),
    correctionRate:flags("corrected"), regressionRate:flags("regression"), falseCompletionRate:flags("falseCompletion"),
    unnecessaryQuestions:mean(feedback.filter(t=>Number.isInteger(t.feedback.questions)),t=>t.feedback.questions),
    contextPrecision:ratio(sum(pairs,p=>p.hits),sum(pairs,p=>p.files)),
    contextRecall:ratio(sum(pairs,p=>p.hits),sum(pairs,p=>p.needed)),
    memoryEffectiveness:mean(feedbackIds,v=>+(v==="helpful")),
    tokensPerSuccess:perSuccess(t=>t.feedback?.tokens),
    secondsPerSuccess:perSuccess(t=>(Date.parse(t.endedAt)-Date.parse(t.startedAt))/1000),
    estimatedUsdPerSuccess:perSuccess(t=>t.usage?.estimatedUsd),
    callsPerSuccess:perSuccess(t=>t.usage?.calls),
  }};
}
export function evolutionReport(root) {
  const rows = tasks(root).filter(closed);
  function groups(key) {
    const map = new Map();
    for (const row of rows) for (const name of new Set(key(row))) {
      if (!map.has(name)) map.set(name,[]);
      map.get(name).push(row);
    }
    return [...map].map(([name,items])=>({name,...summary(items)}));
  }
  return {...summary(rows),versions:groups(t=>[t.version??"legacy"]).map(({name,...r})=>({version:name,...r})),
    hosts:groups(t=>t.usage?.events?.map(e=>e.host)??[]),
    models:groups(t=>[t.feedback?.model??t.usage?.requestedModel].filter(Boolean)),
    skills:groups(t=>t.feedback?.skills??[]),
    strategies:groups(t=>t.usage?.events?.length?[Object.keys(t.usage.byRole??{}).length>1?"team":"solo"]:[])};
}

export function guidance(root,scope,goal) {
  const rows = tasks(root).filter(t=>closed(t)&&t.scope?.some(s=>scope.includes(s)));
  const words=new Set(terms(goal??""));
  const weights = new Map();
  for (const t of rows) {
    if (!t.feedback?.relevant || (goal && !terms(t.goal??"").some(word=>words.has(word)))) continue;
    const relevant = new Set(t.feedback.relevant);
    const files = new Set(t.usage?.contexts?.flatMap(c=>c.files)??[]);
    for (const file of new Set([...files,...relevant])) {
      weights.set(file,(weights.get(file)??0)+(relevant.has(file)?1:-1));
    }
  }
  return weights;
}
