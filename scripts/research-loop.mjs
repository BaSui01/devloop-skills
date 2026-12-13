import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluate } from "./experiments.mjs";
import { projectPath, readData, saveData } from "./project-files.mjs";
import { hash } from "./evolution-store.mjs";
import { sensitive } from "../dist/knowledge/rank.js";

// Source research has a separate lineage. Do not load generated code into
// the scheduler, the verification process or a running user's checkout.
export function researchGeneration(root,store,o) {
  const target=o.source;
  if (!/^(?:scripts|src)\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:ts|mjs)$/.test(target))
    throw new Error("Select one scripts/*.mjs or src/*.ts file");
  const source=readFileSync(projectPath(root,target),"utf8");
  if (!source.trim() || Buffer.byteLength(source)>262144 || sensitive(source)) throw new Error("Invalid source input");
  const lineage=hash([target,hash(source),o.suite,hash(readFileSync(o.generator,"utf8"))]);
  const generations=store.jobs().filter(j=>j.lineage===lineage);
  const parent=generations.filter(j=>j.phase==="selected").at(-1);
  const generation=(parent?.generation??0)+1;
  const key=hash([lineage,generation]);
  const previous=generations.find(j=>j.key===key);
  if (generation>o.generations || previous?.phase==="rejected" || previous?.attempts>=3) return "finished";
  const before=parent ? readData(root,".agents/state/research/"+parent.key+".json").after : source;
  if (parent && hash(before)!==parent.digest) throw new Error("Research parent changed");
  if (!store.reserve(9,o.daily)) return "budget";
  const job={key,lineage,target,generation,parent:parent?.key,phase:"generating",attempts:(previous?.attempts??0)+1};
  store.save(job);
  const cwd=mkdtempSync(join(tmpdir(),"devloop-research-"));
  try {
    const evidence=store.report().events.filter(e=>e.kind==="regression-case").map(e=>e.data);
    const result=spawnSync(process.execPath,[o.generator],{cwd,encoding:"utf8",timeout:30000,killSignal:"SIGKILL",
      input:JSON.stringify({target,before,generation,evidence,prior:parent?.evaluations}),maxBuffer:262144});
    if (result.status!==0) throw new Error("Candidate generator failed");
    const after=result.stdout;
    job.digest=hash(after);
    if (!after.trim() || sensitive(after) || after.includes("\0") || after.includes("\uFFFD") ||
        after===source || generations.some(j=>j.digest===job.digest)) {
      job.phase="rejected";
      store.save(job);
      return job.phase;
    }
    job.evaluations=[];
    job.phase="selected";
    for (const judge of [o.judge,o.holdout]) {
      const e=evaluate({before,after},{command:[process.execPath,judge],repeat:2},target);
      job.evaluations.push(e);
      if (!e.eligible || e.pairs.some(p=>!p.tested || p.candidate<=p.baseline)) {
        job.phase="rejected";
        break;
      }
    }
    if (readFileSync(projectPath(root,target),"utf8")!==source) throw new Error("Source changed during research");
    saveData(root,".agents/state/research/"+key+".json",{...job,before,after});
    store.save(job);
    return job.phase;
  } finally { rmSync(cwd,{recursive:true,force:true}); }
}
