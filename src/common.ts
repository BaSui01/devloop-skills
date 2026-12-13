import { realpathSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { git, projectPath } from "../scripts/project-files.mjs";

export interface Edge { from:string; to:string; line:number; kind:string; symbol?:string; caller?:string }
export interface Graph {
  nodes:{path:string;hash:string;test:boolean}[];
  symbols:{name:string;file:string;kind:string;line:number;exported:boolean}[];
  edges:Edge[];
  warnings:string[];
  fingerprint:string;
}
export function argumentsFor(args:string[], options:NonNullable<ParseArgsConfig["options"]> = {}) {
  const parsed = parseArgs({args, allowPositionals:true, options:{
    project:{type:"string"}, json:{type:"boolean"}, help:{type:"boolean", short:"h"}, ...options,
  }});
  return { flags: parsed.values as Record<string, string | boolean | string[] | undefined>,
    items:parsed.positionals, root:realpathSync(resolve(String(parsed.values.project ?? "."))) };
}

export function source(root:string, path:string, limit = 512 * 1024) {
  const file = projectPath(root,path);
  const stat = statSync(file, {throwIfNoEntry:false});
  return stat?.isFile() && stat.size <= limit ? readFileSync(file,"utf8") : "";
}

export function changedFiles(root:string):string[] {
  const lines = (args:string[]) => (git(root,...args) ?? "").split("\0").filter(Boolean);
  return [...new Set([...lines(["diff","--no-ext-diff","--name-only","-z","HEAD","--"]),
    ...lines(["ls-files","--others","--exclude-standard","-z"])])]
    .filter(f=> !/^(?:\.agents|\.snow|\.codex|\.git|node_modules|dist|coverage)\//.test(f)).sort();
}
export function listed(value: string | string[] | boolean | undefined): string[] {
  if (Array.isArray(value)) return value;
  return typeof value === "string" ? [value] : [];
}
export function display(value:unknown) {
  console.log(JSON.stringify(value,null,2));
}
