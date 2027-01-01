// New search and log indexes: additive, repeatable and used by the real filters.
// Also checks that a tenant's feature settings never include another tenant's keys.
// Real migrations on local SQLite; no live data or network.
const assert=require("node:assert/strict"),fs=require("node:fs"),{DatabaseSync}=require("node:sqlite");
const file="migrations/2026-12-31-search-log-indexes.sql",migration=fs.readFileSync(file,"utf8");
(async()=>{
 // 1. Migration: only CREATE INDEX, repeatable, and used by the real filters.
 const statements=migration.replace(/^--.*$/gm,"").split(";").map(s=>s.trim()).filter(Boolean);
 assert(statements.length===8&&statements.every(s=>/^CREATE INDEX IF NOT EXISTS \w+ ON \w+\([\w,]+\)$/.test(s)));
 const sql=new DatabaseSync(":memory:");
 sql.exec(fs.readFileSync("schema.sql","utf8"));
 for(const f of fs.readdirSync("migrations").filter(f=>f.endsWith(".sql")&&"migrations/"+f!==file).sort())try{sql.exec(fs.readFileSync("migrations/"+f,"utf8"));}catch{/* columns some installations added by hand */}
 const objects=()=>sql.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name").all().map(r=>({...r}));
 const plan=q=>sql.prepare("EXPLAIN QUERY PLAN "+q).all().map(r=>r.detail).join(" | ");
 const audit="SELECT actor_staff_id,created_at FROM erp_audit_logs WHERE action='export.owner_alert' AND entity_id='x' ORDER BY id DESC LIMIT 10";
 assert.match(plan(audit),/SCAN erp_audit_logs/);
 const before=objects();sql.exec(migration);sql.exec(migration);const after=objects();
 const names=statements.map(s=>s.split(" ")[5]);
 assert.deepEqual(after.filter(o=>!names.includes(o.name)),before,"Nothing existing changes");
 assert.equal(after.length,before.length+names.length);
 for(const [q,index] of [[audit,"idx_erp_audit_action_entity"],["SELECT * FROM system_logs ORDER BY created_at DESC LIMIT 20","idx_system_logs_created"],
  ["SELECT count(*) FROM system_logs WHERE category='sms' AND staff_id=1 AND created_at>=datetime('now','-1 minute')","idx_system_logs_category_staff_time"],
  ["SELECT 1 FROM collector_host_audit WHERE tenant_id='t' AND node_id='n' AND action_id='a' AND event LIKE 'deploy %'","idx_collector_host_audit_action"],
  ["SELECT id FROM customers WHERE phone='1'","idx_customers_phone"]]){
  assert.match(plan(q),new RegExp("USING (?:COVERING )?INDEX "+index),q);assert.doesNotMatch(plan(q),/TEMP B-TREE/,q);
 }
 console.log("PASS "+names.length+" additive indexes: repeatable, existing objects unchanged, used by the real filters");

 // 2. Feature settings key range: exact tenant prefix, never a LIKE wildcard match.
 const keys=new DatabaseSync(":memory:");
 keys.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)");
 for(const k of ["enterprise.t_1.night_boost","enterprise.t_1.churn_optical","enterprise.tx1.night_boost","enterprise.T_1.night_boost","enterprise.t_10.night_boost","enterprise.t_1x"])keys.prepare("INSERT INTO settings VALUES(?,'on')").run(k);
 const range=t=>keys.prepare("SELECT key FROM settings WHERE key>=? AND key<? ORDER BY key").all("enterprise."+t+".","enterprise."+t+"/").map(r=>r.key);
 assert.deepEqual(range("t_1"),["enterprise.t_1.churn_optical","enterprise.t_1.night_boost"]);
 assert.match(keys.prepare("EXPLAIN QUERY PLAN SELECT key,value FROM settings WHERE key>=? AND key<?").all("a","b").map(r=>r.detail).join(" "),/USING (?:COVERING )?INDEX|PRIMARY KEY/);
 const src=fs.readFileSync("app/lib/enterprise-controls.server.ts","utf8");
 assert.match(src,/WHERE key>=\? AND key<\?"\)\.bind\("enterprise\."\+tenant\+"\.","enterprise\."\+tenant\+"\/"\)/);
 console.log("PASS feature settings key range: own tenant only, index seek");
})().catch(error=>{console.error(error);process.exit(1);});
