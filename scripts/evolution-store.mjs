import { mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { projectPath } from "./project-files.mjs";

export const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const day = () => new Date().toISOString().slice(0,10);

// Separate lock connection: the OS releases the writer lock on death while
// budget reservations and phase transitions remain independently durable.
export async function withStore(root, work) {
  const { DatabaseSync } = await import("node:sqlite").catch(() => {
    throw new Error("autonomy requires node:sqlite (Node 22.13+ or 24+)");
  });
  mkdirSync(projectPath(root, ".agents/state"), {recursive:true});
  function open(name) {
    const file = ".agents/state/" + name + ".sqlite";
    for (const suffix of ["-wal","-shm","-journal"]) projectPath(root,file+suffix);
    return new DatabaseSync(projectPath(root,file));
  }
  const lock = open("scheduler");
  let db;
  try {
    lock.exec("BEGIN IMMEDIATE");
    db = open("evolution");
    db.exec(`CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY, key TEXT UNIQUE, kind TEXT, data TEXT, at TEXT DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE IF NOT EXISTS jobs (key TEXT PRIMARY KEY, data TEXT);
      CREATE TABLE IF NOT EXISTS budget (day TEXT PRIMARY KEY, calls INTEGER);`);
    const event = (kind, data, key = null) => db.prepare(
      "INSERT OR IGNORE INTO events(key,kind,data) VALUES(?,?,?)"
    ).run(key,kind,JSON.stringify(data)).changes;
    const jobs = () => db.prepare("SELECT data FROM jobs ORDER BY rowid").all().map(r=>JSON.parse(r.data));
    const spent = () => db.prepare("SELECT calls FROM budget WHERE day=?").get(day())?.calls ?? 0;
    return work({
      event, jobs,
      reserve(n,limit) {
        if (spent()+n > limit) return false;
        db.prepare("INSERT INTO budget VALUES(?,?) ON CONFLICT(day) DO UPDATE SET calls=calls+excluded.calls").run(day(),n);
        return true;
      },
      save(job) {
        db.exec("BEGIN");
        db.prepare("INSERT OR REPLACE INTO jobs VALUES(?,?)").run(job.key,JSON.stringify(job));
        event(job.phase,{key:job.key,skill:job.skill,id:job.id,gain:job.gain});
        db.exec("COMMIT");
      },
      report() {
        const events = db.prepare("SELECT * FROM events ORDER BY seq DESC LIMIT 30").all()
          .map(row=>({...row,data:JSON.parse(row.data)}));
        return {day:day(),calls:spent(),jobs:jobs().slice(-30),events};
      }
    });
  } finally { db?.close(); lock.close(); }
}
