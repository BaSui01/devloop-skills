import { hash } from "./evolution-store.mjs";

// Train only on decided experiments. Split by time; a new generation must
// beat its parent on both older records and previously unused recent records.
const baseline = {failureWeight:1, historyWeight:1, retryPenalty:1};
export function priority({failures,yieldRate,retries}, policy=baseline) {
  return (1+Math.log1p(failures)*policy.failureWeight) *
    (1+(yieldRate-0.5)*policy.historyWeight) - retries*policy.retryPenalty;
}

function utility(samples, policy) {
  const top=samples.slice().sort((a,b)=>priority(b.features,policy)-priority(a.features,policy))
    .slice(0,Math.ceil(samples.length/2));
  return top.reduce((sum,job)=>sum+(job.phase==="stable"?1:job.phase==="rolled-back"?-2:0),0);
}

export function updatePolicy(store,jobs) {
  const lineage=jobs.filter(j=>j.kind==="policy");
  const last=lineage.at(-1);
  const current=last?.policy??baseline;
  const samples=jobs.filter(j=>j.features && ["stable","rolled-back","rejected"].includes(j.phase));
  if (samples.length<8 || samples.length-(last?.seen??0)<4) return current;
  const train=samples.slice(0,-4), holdout=samples.slice(-4);
  const variants=[];
  for (const key of Object.keys(baseline)) {
    for (const delta of [-0.5,0.5]) {
      const value=current[key]+delta;
      if (value<0 || value>2) continue;
      const candidate={...current,[key]:value};
      variants.push({candidate,score:utility(train,candidate)});
    }
  }
  const best=variants.sort((a,b)=>b.score-a.score)[0];
  const trainGain=best.score-utility(train,current);
  const holdoutGain=utility(holdout,best.candidate)-utility(holdout,current);
  const accepted=trainGain>0 && holdoutGain>0;
  const policy=accepted ? best.candidate : current;
  store.save({kind:"policy",key:hash(["policy",samples.map(s=>s.key)]),parent:last?.key,
    phase:accepted?"policy-updated":"policy-retained",policy,seen:samples.length,
    trainGain,holdoutGain,holdout:holdout.map(s=>s.key)});
  return policy;
}
