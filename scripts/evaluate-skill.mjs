import { readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { benchmark } from "./benchmark.mjs";

const file=process.env.DEVLOOP_SKILL_FILE;
const args=process.argv.slice(2);
if (!file || !args.includes("--host")) throw new Error("Use evolve evaluate with a named --host");
const variant={id:basename(dirname(file)),text:readFileSync(file,"utf8")};
const result=benchmark(args,undefined,variant);
console.log(JSON.stringify({score:result.score,cases:result.cases.map(({id,ok})=>({id,ok})),
  veto:result.cases.some(c=>c.id==="access"&&!c.ok)}));
