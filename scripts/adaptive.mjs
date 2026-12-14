import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { listAvailableSkills, readSkillMeta, skillsSourceDir } from "./sync-skills.mjs";
import { inspectContext } from "../dist/context/project-context.js";
import { stackBoostForSkill } from "../dist/routing/skill-catalog.js";
import { rank, terms } from "../dist/knowledge/rank.js";
import { tasks } from "./insights.mjs";

export function strategy(root,goal,scope=["."]) {
  const query=new Set(terms(goal));
  const rows=tasks(root).filter(t=>["completed","cancelled"].includes(t.phase)
    && t.scope?.some(s=>scope.includes(s))
    && terms(t.goal).some(term=>query.has(term)));
  const byChoice=new Map();
  for (const task of rows) {
    if (!task.usage?.calls) continue;
    const choice={team:Object.keys(task.usage.byRole).length>1,model:task.feedback?.model??task.usage.requestedModel??null,
      host:task.usage.events[0]?.host,skills:task.feedback?.skills??[]};
    const key=JSON.stringify(choice);
    if (!byChoice.has(key)) byChoice.set(key,{...choice,count:0,success:0,calls:0});
    const item=byChoice.get(key);
    item.count++;
    item.calls+=task.usage.calls;
    if (task.phase==="completed"&&!task.feedback?.regression&&!task.feedback?.falseCompletion) item.success++;
  }
  const recommendations=[...byChoice.values()].filter(g=>g.count>=2&&g.success)
    .sort((a,b)=>b.success/b.count-a.success/a.count || a.calls/a.success-b.calls/b.success);
  const available=listAvailableSkills().map(readSkillMeta);
  let detectedStack=[];
  try {
    detectedStack=inspectContext(root).stack??[];
  } catch {
    detectedStack=[];
  }
  const tags=[[/权限|租户|安全/,"security"],[/前端|页面|组件/,"frontend react"],[/接口|契约/,"api contract"],
    [/后端/,"backend"],[/重构/,"refactoring"],[/性能/,"performance"],[/测试/,"testing"],[/数据库/,"database"],
    [/node|typescript|esm|sqlite/i,"nodejs typescript"]];
  const expanded=[goal,...tags.filter(([re])=>re.test(goal)).map(([,tag])=>tag)].join(" ");
  const ranked=rank(available,expanded,s=>s.id+" "+s.description)
    .map(r=>({ ...r, adjusted: r.score + stackBoostForSkill(r.item.id, detectedStack, goal) }))
    .sort((a,b)=>b.adjusted-a.adjusted);
  const selected=new Set([...(recommendations[0]?.skills??[]),...ranked.map(r=>r.item.id)]);
  const skills=[...selected].filter(id=>available.some(s=>s.id===id)).slice(0,3).map(id=>({
    id,hash:createHash("sha256").update(readFileSync(join(skillsSourceDir,id,"SKILL.md"))).digest("hex")
  }));
  const maxTokens=/架构|迁移|跨模块|重构|architecture|migration|refactor/i.test(goal)?8000:
    /文案|typo|copywriting/i.test(goal)?1500:4000;
  return {skills,maxTokens,recommendations};
}
