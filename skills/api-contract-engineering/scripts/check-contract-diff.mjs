#!/usr/bin/env node
import { readFileSync } from "node:fs";

const [beforePath, afterPath] = process.argv.slice(2);
if (!beforePath || !afterPath) {
  console.error("Usage: check-contract-diff.mjs <before.json> <after.json>");
  process.exit(2);
}

const before = JSON.parse(readFileSync(beforePath, "utf8"));
const after = JSON.parse(readFileSync(afterPath, "utf8"));
const breaking = [];

const beforeRoutes = before.routes ?? {};
const afterRoutes = after.routes ?? {};

for (const [route, spec] of Object.entries(beforeRoutes)) {
  if (!Object.hasOwn(afterRoutes, route)) {
    breaking.push({ kind: "removed-route", target: route });
    continue;
  }
  const next = afterRoutes[route];
  const oldReq = new Set(spec.required ?? []);
  const newReq = new Set(next.required ?? []);
  for (const field of newReq) {
    if (!oldReq.has(field)) {
      breaking.push({ kind: "new-required-field", target: `${route}.${field}` });
    }
  }
  const oldFields = spec.response ?? {};
  const newFields = next.response ?? {};
  for (const [field, type] of Object.entries(oldFields)) {
    if (!Object.hasOwn(newFields, field)) {
      breaking.push({ kind: "removed-response-field", target: `${route}.${field}` });
    } else if (newFields[field] !== type) {
      breaking.push({ kind: "changed-field-type", target: `${route}.${field}`, from: type, to: newFields[field] });
    }
  }
}

console.log(JSON.stringify({ breakingCount: breaking.length, breaking }, null, 2));
process.exit(breaking.length > 0 ? 1 : 0);
