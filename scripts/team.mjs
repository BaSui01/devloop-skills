import { fingerprint } from "./tasks-state.mjs";
import { saveData } from "./project-files.mjs";

const reader = new Set(["researcher", "architect", "designer", "browser-verifier", "reviewer"]);
const writer = new Set(["frontend-developer", "backend-developer", "implementer"]);
const hosts = new Set(["codex", "snow", "snow-cli", "snow-app", "antigravity"]);

export function routing(goal, scope, { team = "single", host, assign = [] }) {
  if (!["auto", "single"].includes(team)) throw new Error("Select --team auto or single");
  const overrides = new Map();
  for (const key of assign) {
    const [role, id, extra] = key.split("=");
    if (team !== "auto" || extra !== undefined || !(reader.has(role) || writer.has(role)) || !hosts.has(id)) {
      throw new Error("Use --team auto --assign role=host with a known role and host");
    }
    overrides.set(role, id);
  }
  const text = [goal, ...scope].join(" ");
  const ui = /前端|页面|界面|视觉|组件|布局|浏览器|全栈|前后端|frontend|full.?stack|\b(ui|css|react|layout|screen|button|design|view)\b|\.(tsx|jsx|vue|svelte|css)\b/i.test(text);
  const api = /后端|接口|数据库|权限|租户|鉴权|服务端|全栈|前后端|backend|full.?stack|\b(api|database|authorization|schema|tenant|server)\b|\.(go|java|py)\b/i.test(text);
  const critical = /跨模块|全栈|架构|迁移|权限|安全|并发|事务|合同|契约|architecture|cross.module|contract|migration|permission|security|schema|concurren/i.test(text);
  const names = ["researcher"];
  if (critical || (ui && api)) names.push("architect");
  if (ui) names.push("designer");
  if (api) names.push("backend-developer");
  if (ui) names.push("frontend-developer");
  if (!api && !ui) names.push("implementer");
  if (ui) names.push("browser-verifier");
  names.push("reviewer");
  return (team === "auto" ? names : ["implementer"]).map((role) => ({
    role, host: overrides.get(role) ?? host, readOnly: reader.has(role),
    stage: ["browser-verifier", "reviewer"].includes(role) ? "review" : "build",
  }));
}

export async function delegate({ plan, stage, session, run, root, id, attempt }) {
  const receipts = [];
  for (const member of plan.filter((m) => m.stage === stage)) {
    const before = member.readOnly && fingerprint(root);
    const response = await run(member, session.slice(-5));
    if (member.readOnly && before !== fingerprint(root)) {
      throw new Error(member.role + " changed the source during a read-only assignment");
    }
    receipts.push(response);
    session.push({ ...member, attempt, evidence: response.evidence.map((s) => s.slice(0, 800)) });
    if (plan.length > 1) saveData(root, ".agents/state/team.json", { id, session });
  }
  return receipts;
}
