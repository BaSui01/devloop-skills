import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { benchmark } from "./benchmark.mjs";

export function compareHosts(reports) {
  if (reports.length<2 || new Set(reports.map(r=>r.host)).size!==reports.length) throw new Error("Choose at least two distinct hosts");
  const ids=reports[0].cases.map(c=>c.id);
  if (!ids.length || reports.some(r=>r.team!==reports[0].team || r.cases.length!==ids.length ||
    ids.some(id=>r.cases.filter(c=>c.id===id && typeof c.ok==="boolean").length!==1)))
    throw new Error("Compare matching cases and team settings");
  const rows=ids.map(id=>{
    const results=reports.map(r=>{
      const {ok,durationMs,attempts}=r.cases.find(c=>c.id===id);
      return {host:r.host,ok,durationMs,attempts};
    });
    return {id,results,consistent:results.every(c=>c.ok===results[0].ok)};
  });
  return {ok:rows.every(r=>r.results.every(c=>c.ok)),team:reports[0].team,rows};
}
export function runMatrix(args) {
  const {values,positionals}=parseArgs({args,allowPositionals:true,options:{
    host:{type:"string",multiple:true},team:{type:"boolean"},json:{type:"boolean"},help:{type:"boolean",short:"h"}
  }});
  if (values.help) return console.log("matrix REPORT.json REPORT.json ... | matrix --host HOST --host HOST [--team]");
  const hosts=values.host??[];
  if (hosts.length && (positionals.length || hosts.length<2 || new Set(hosts).size!==hosts.length ||
      hosts.some(h=>!["codex","snow-cli","snow-app","antigravity"].includes(h)))) throw new Error("Choose distinct supported hosts or report files");
  const report=compareHosts(hosts.length?hosts.map(h=>benchmark(["--host",h,...(values.team?["--team"]:[])])):
    positionals.map(file=>JSON.parse(readFileSync(file,"utf8"))));
  console.log(JSON.stringify(report,null,2));
  if (!report.ok) process.exitCode=1;
}
