// New indexes, bounded router readings and the revision-checked shell item cache.
// Real migrations and production helpers on local SQLite; no live data or network.
const assert=require("node:assert/strict"),fs=require("node:fs"),ts=require("typescript"),{DatabaseSync}=require("node:sqlite");
require.extensions[".tsx"]=require.extensions[".ts"]=(module,file)=>module._compile(ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,file);
const file="migrations/2026-12-31-search-log-indexes.sql",migration=fs.readFileSync(file,"utf8");
const wrap=(sql,seen=[])=>({
 prepare(query){let args=[];return {bind(...v){args=v;return this;},async all(){seen.push(query);return {results:sql.prepare(query).all(...args)};},async first(key){seen.push(query);const row=sql.prepare(query).get(...args)??null;return row&&key?row[key]:row;}};},
 async batch(items){return Promise.all(items.map(i=>i.all()));}
});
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

 // 2. Live router readings: same rows as the exact checks alone, without reading history.
 const {readRouterLiveReadings}=require("../app/lib/mikrotik-collection.server.ts");
 const net=new DatabaseSync(":memory:");
 net.exec(`CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);INSERT INTO reseller_wallet_installation VALUES(1,'t');
  CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER);INSERT INTO erp_mikrotik_routers VALUES(7,1);
  CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
  CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);INSERT INTO network_ingest_routers VALUES(70,7,1);
  CREATE TABLE network_ping_targets(target_key TEXT PRIMARY KEY,name TEXT,address TEXT,is_enabled INTEGER,updated_at TEXT);INSERT INTO network_ping_targets VALUES('custom_a','Custom','x.invalid',1,'2020-01-01');
  CREATE TABLE network_traffic_samples(id INTEGER PRIMARY KEY,router_id INTEGER,interface_name TEXT,rx_bps REAL,tx_bps REAL,source_timestamp TEXT,received_at TEXT);
  CREATE INDEX idx_network_traffic_samples_graph_history ON network_traffic_samples(router_id,interface_name,source_timestamp DESC);
  CREATE INDEX collector_traffic_ingest ON network_traffic_samples(router_id,received_at DESC);`);
 for(const t of ["router","custom"])net.exec(`CREATE TABLE network_${t}_ping_samples(id INTEGER PRIMARY KEY,router_id INTEGER,target_key TEXT,target_label TEXT,target_address TEXT,status TEXT,latency_ms REAL,packet_loss REAL,source_timestamp TEXT,received_at TEXT);
  CREATE INDEX idx_network_${t}_ping_latest ON network_${t}_ping_samples(router_id,target_key,source_timestamp DESC);`);
 net.exec("CREATE INDEX collector_ping_ingest ON network_router_ping_samples(router_id,received_at DESC)");
 const iso=s=>new Date(Date.now()+s*1000).toISOString(),plain=s=>iso(s).slice(0,19).replace("T"," ");
 let n=0;
 // Around every limit, both received_at formats; the sample is wrong only if a limit moved.
 for(const age of [-86400*3,-3700,-3500,-600,-230,-190,-170,-20,-3,300])for(const receipt of [plain,iso])for(const got of [age,-5]){
  n++;for(const [t,key] of [["router",n%2?"google":"imo"],["custom","custom_a"]])net.prepare(`INSERT INTO network_${t}_ping_samples VALUES(?,70,?,'Label','x.invalid','online',?,0,?,?)`).run(n,key,n,iso(age),receipt(got));
  net.prepare("INSERT INTO network_traffic_samples VALUES(?,70,'aggregate',?,?,?,?)").run(n,n,n,iso(age),receipt(got));
 }
 const run=async strip=>{const seen=[],db=wrap(net,seen),real=db.prepare;
  if(strip)db.prepare=q=>real(q.replace(/(?:p\.)?(?:received_at>=datetime|source_timestamp>=strftime)\((?:'%Y-%m-%dT%H:%M:%S',)?'now','-\d+ minutes'\) AND /g,"").replace(/ AND source_timestamp>=strftime\([^)]*\)/g,""));
  return {seen,out:JSON.parse(JSON.stringify(await readRouterLiveReadings(db,7,{ping:true,graph:true},"t")))};};
 const exact=await run(true),bounded=await run(false);
 assert(exact.seen.every(q=>!q.includes("minutes')  ")&&!/received_at>=datetime|source_timestamp>=strftime/.test(q)),"Comparison really runs without the bounds");
 assert.deepEqual(bounded.out,exact.out);assert(bounded.out.pings.length>=2&&bounded.out.traffic&&bounded.out.history.length>4);
 for(const q of bounded.seen){const details=net.prepare("EXPLAIN QUERY PLAN "+q).all(...(q.match(/\?/g).map((_,i)=>i?7:"t"))).map(r=>r.detail).filter(d=>/_samples|SEARCH p /.test(d));
  assert(details.length&&details.every(d=>/received_at>\?|source_timestamp>\?/.test(d)),"Time index seek: "+details);}
 console.log("PASS router readings: identical results, every sample read seeks its time index");

 // 3. Shell items: the database revision decides; tenants never share an entry.
 const shell=new DatabaseSync(":memory:");
 shell.exec(fs.readFileSync("migrations/0102_zero_code_master_studio.sql","utf8")+";CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);");
 for(const t of ["a","b"]){shell.prepare("INSERT INTO studio_tenant(tenant_id) VALUES(?)").run(t);shell.prepare("INSERT INTO studio_item(tenant_id,kind,id,en,bn) VALUES(?,'text','w',?,'')").run(t,"Word "+t);
  shell.prepare("INSERT INTO studio_item(tenant_id,kind,id,en,bn,spec) VALUES(?,'theme','theme','T','','{\"primary\":\"#000000\"}')").run(t);}
 const {studioState}=require("../app/services/zeroCodeEngine.server.ts"),seen=[],db=wrap(shell,seen),site="https://erp.fixture.invalid",held=new Map();let mode="ok";
 globalThis.caches={open:async()=>({match:async r=>{if(mode==="down")throw Error("down");if(mode==="hang")return new Promise(()=>{});return held.get(r.url)?.clone();},put:async(r,v)=>{if(mode==="down")throw Error("down");if(mode==="hang")return new Promise(()=>{});held.set(r.url,v);}})};
 const load=(tenant="a",origin=site,look=null)=>studioState({db,tenant},true,"presentation",look,origin),fresh=(tenant="a",look=null)=>studioState({db,tenant},true,"presentation",look),items=()=>seen.filter(q=>q.includes("FROM studio_item")).length;
 const first=await load();assert.deepEqual(first,await fresh());
 let count=items();assert.deepEqual(await load(),first);assert.equal(items(),count,"A hit reads only the revision");
 const look={revision:"r",studio:{primary:"#112233",accent:"#445566",text:"font"}};
 assert.deepEqual(await load("a",site,look),await fresh("a",look),"Appearance is applied to cached rows as to live rows");
 assert.deepEqual(await load(),first,"Applying an appearance never edits the stored rows");
 assert.equal((await load("b")).items.find(i=>i.id==="w").en,"Word b");assert.equal(held.size,2);
 const [urlA,urlB]=[...held.keys()];held.set(urlB,held.get(urlA).clone());assert.equal((await load("b")).items.find(i=>i.id==="w").en,"Word b","Another tenant's entry is refused");
 shell.prepare("INSERT INTO studio_change(tenant_id,revision,actor_id,operation,item_kind,item_id) VALUES('a',1,1,'save','text','w')").run();
 shell.prepare("UPDATE studio_item SET en='Changed',revision=1 WHERE tenant_id='a' AND id='w'").run();
 assert.equal((await load()).items.find(i=>i.id==="w").en,"Changed","A save shows on the next load");
 count=items();await studioState({db,tenant:"a"},true,"all",null,site);await studioState({db,tenant:"a"},false,"presentation",null,site);assert.equal(items(),count+2,"Editor and partial views stay live");
 for(mode of ["down","hang"])assert.deepEqual(await load(),await fresh(),"Cache "+mode);
 mode="ok";held.set(urlA,new Response("not json"));assert.deepEqual(await load(),await fresh());
 delete globalThis.caches;assert.deepEqual(await load(),await fresh());
 console.log("PASS shell item cache: live revision check, tenant separation, instant update, safe on cache failure");
})().catch(error=>{console.error(error);process.exit(1);});
