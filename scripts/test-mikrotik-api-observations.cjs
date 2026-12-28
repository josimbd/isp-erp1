// Actual production observation code and SQLite UPSERTs. Device I/O is a bounded
// fake so the test verifies timer evidence, read failover and mapping races.
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const {DatabaseSync}=require("node:sqlite"),ts=require("typescript");
const transpile=path=>ts.transpileModule(fs.readFileSync(path,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const policy={pull:true,routes:[{key:"api",enabled:true},{key:"api_ssl",enabled:true},{key:"direct_rest",enabled:false}]};
let modes=[],fail=true,activeRows=[{name:"fixture"}],afterRead=()=>{},agentSeen=null,failedModes=new Set();
const durationSource=fs.readFileSync("app/lib/mikrotik-direct-operations.server.ts","utf8");
const parserSource=durationSource.slice(durationSource.indexOf("export function directSessionUptime("),durationSource.indexOf("async function proofKey("));
const parserModule={exports:{}};vm.runInNewContext(ts.transpileModule(parserSource,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:parserModule.exports,Number,Math});
const moduleUnderTest={exports:{}};
vm.runInNewContext(transpile("app/lib/mikrotik-api-observations.server.ts"),{
 exports:moduleUnderTest.exports,Date,Map,Error,Number,TextEncoder,
 require(name){
  if(name==="../../src/core/circuitBreaker"){
    const events={};vm.runInNewContext(transpile("src/core/eventBus.ts"),{exports:events,console});
    const out={};vm.runInNewContext(transpile("src/core/circuitBreaker.ts"),{exports:out,crypto,AbortController,setTimeout,clearTimeout,require:n=>{assert.equal(n,"./eventBus");return events;}});
    return out;
  }
  if(name.endsWith("mikrotik-cascade.server"))return {routerTransportTenant:async(_,__,tenant)=>{assert(!tenant||tenant==="tenant-one");return "tenant-one";},routerFor:async()=>({agent_last_seen:agentSeen}),agentOnline:seen=>!!seen};
  if(name.endsWith("mikrotik-direct-operations.server"))return {directSessionUptime:parserModule.exports.directSessionUptime,withDirectTransport:async(_,tenant,id,mode,work)=>{assert.equal(tenant,"tenant-one");assert.equal(id,7);modes.push(mode);if(fail&&mode==="api"||failedModes.has(mode))throw Error("unreachable");return work(async()=>{afterRead();return activeRows;});}};
  if(name.endsWith("mikrotik-workspace.server"))return {workspacePolicy:async()=>({policy})};
  if(name.endsWith("mikrotik-workspace"))return {validPolicy:p=>!!p&&Array.isArray(p.routes),orderedPaths:(p,supported)=>p.routes.filter(r=>r.enabled&&supported.includes(r.key)).map(r=>r.key)};
  if(name.endsWith("router-connection-evidence.server"))return {routerEvidenceColumns:async()=>({configTime:"r.updated_at"})};
  if(name.endsWith("mikrotik-collection.server"))return {effectiveInventoryCollectionSql:"(SELECT value FROM settings WHERE key='collection')",parseCollection:raw=>raw===null?{monitoring:true}:JSON.parse(raw)};
  throw Error(name);
 }
});
const {apiSessionObservations,readRouterApi,syncScheduledApiSessions}=moduleUnderTest.exports;
// Load the actual Worker write adapter and scheduler wiring without starting a Worker.
const worker=fs.readFileSync("workers/app.ts","utf8");
const ast=ts.createSourceFile("workers/app.ts",worker,ts.ScriptTarget.Latest,true);
const adapterCode=["apiSessionStatement","saveApiSessionObservation","runDueDiscovery"].map(name=>{
 const fn=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name);
 assert.ok(fn,`Missing Worker function ${name}`);return fn.getText(ast);
}).join("\n");
const adapters=vm.runInNewContext(ts.transpileModule(adapterCode,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+
 "\n({saveApiSessionObservation,runDueDiscovery})",{
 TextEncoder,syncScheduledApiSessions,runWorkspaceDiscovery:(env,observe,router)=>{
  assert.equal(router,7);return observe(env,"tenant-one",router,"lease");
 }
});
const {saveApiSessionObservation}=adapters;
const sql=new DatabaseSync(":memory:");
sql.exec(fs.readFileSync("migrations/2026-12-22-worker-reliability.sql","utf8"));
sql.exec(`CREATE TABLE customers(id INTEGER PRIMARY KEY,username TEXT,protocol_type TEXT,archived_at TEXT,mikrotik_router_id INTEGER,package_id INTEGER);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER);
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
 CREATE TABLE mikrotik_managed_routers(tenant_id TEXT,router_id INTEGER);
 CREATE TABLE customer_connection_state(customer_id INTEGER PRIMARY KEY,connection_status TEXT,status_source TEXT,offline_since TEXT,last_online_at TEXT,last_checked_at TEXT,last_session_id TEXT,updated_at TEXT,online_since TEXT);
 INSERT INTO customers VALUES(1,'fixture','pppoe',NULL,7,1);
 INSERT INTO packages VALUES(1,9);
 INSERT INTO erp_mikrotik_routers VALUES(7,1),(9,1);
 INSERT INTO reseller_wallet_installation VALUES(1,'tenant-one');
 INSERT INTO mikrotik_managed_routers VALUES('tenant-one',7);`);
const db={prepare(query){const statement=sql.prepare(query);return {bind(...args){return {
 run:()=>{const result=statement.run(...args);return {...result,meta:{changes:Number(result.changes)}};},
 first:()=>statement.get(...args)??null,all:()=>({results:statement.all(...args)})
 }}}},async batch(statements){sql.exec("BEGIN");try{const results=statements.map(statement=>statement.run());sql.exec("COMMIT");return results;}catch(error){sql.exec("ROLLBACK");throw error;}}};
const now=Date.parse("2026-12-03T02:00:00.000Z");
const observation=(rows,offset=0)=>apiSessionObservations(rows,now+offset)("fixture");
const row=()=>sql.prepare("SELECT * FROM customer_connection_state WHERE customer_id=1").get();
const save=(value,tenant="tenant-one",router=7)=>saveApiSessionObservation(db,tenant,router,1,"fixture",value).run();
const online=uptime=>[{name:"fixture",service:"pppoe","session-id":"SESSION",uptime}];

(async()=>{
 const result=await readRouterApi({DB:db},7,call=>call("/ppp/active"));
 assert.equal(result.transport,"api_ssl");assert.deepEqual(modes,["api","api_ssl"]);
 modes=[];fail=false;await readRouterApi({DB:db},7,call=>call("/ppp/active"));assert.deepEqual(modes,["api"]);
 policy.pull=false;modes=[];await assert.rejects(readRouterApi({DB:db},7,()=>{}),/sync is off/);assert.deepEqual(modes,[]);policy.pull=true;
 save(observation([]));assert.equal(row().connection_status,"offline");assert.equal(row().offline_since,null);assert.equal(row().last_online_at,null,"No prior connection is fabricated by first offline observation");
 save(observation(online("2d14h35m10s"),1000));
 assert.equal(row().online_since,new Date(now+1000-225310000).toISOString(),"Current uptime comes from active session, not status-check time");
 assert.equal(row().last_online_at,new Date(now+1000).toISOString());
 save(observation(online(undefined),2000));assert.equal(row().online_since,null,"Missing uptime must use Online fallback, never an old/now timestamp");
 save(observation([...online("30s"),...online("50s")],3000));assert.equal(row().connection_status,"online");assert.equal(row().online_since,null,"Ambiguous sessions do not invent a start time");assert.equal(row().last_session_id,null);
 save(observation([],4000));const ended=row().offline_since;assert.equal(ended,new Date(now+4000).toISOString());
 save(observation([],6000));assert.equal(row().offline_since,ended,"Repeated offline observation does not reset downtime");
 assert.equal(save(observation(online("10s"),5000)).changes,0,"An older in-flight API result cannot overwrite a newer observation");
 save(observation(online("3s"),7000));assert.equal(row().online_since,new Date(now+4000).toISOString());assert.equal(row().offline_since,null);
 sql.prepare("UPDATE customer_connection_state SET last_online_at=NULL WHERE customer_id=1").run();
 save(observation([],7500));assert.equal(row().offline_since,new Date(now+7500).toISOString(),"Verified current session start remains positive connection evidence");
 assert.equal(save(observation([],8000),"foreign").changes,0);
 assert.equal(save(observation([],8000),"tenant-one",9).changes,0,"Explicit client router overrides package router");
 sql.prepare("UPDATE customers SET mikrotik_router_id=9 WHERE id=1").run();assert.equal(save(observation([],8000)).changes,0,"Mapping change fences in-flight API result");
 sql.prepare("UPDATE customers SET mikrotik_router_id=7 WHERE id=1").run();sql.prepare("UPDATE mikrotik_managed_routers SET tenant_id='foreign'").run();assert.equal(save(observation([],8000)).changes,0);
 sql.prepare("UPDATE mikrotik_managed_routers SET tenant_id='tenant-one'").run();sql.prepare("UPDATE erp_mikrotik_routers SET is_active=0 WHERE id=7").run();assert.equal(save(observation([],8000)).changes,0);
 for(const invalid of [null,{},[{name:"fixture"}],Array(50001).fill({})])assert.throws(()=>observation(invalid));
 for(const invalid of ["unknown","-1s","999999999999999s"]){const parsed=observation(online(invalid));assert.equal(parsed.online,true);assert.equal(parsed.onlineSince,null);}
 const workspace=fs.readFileSync("app/lib/mikrotik-workspace.server.ts","utf8");
 const scheduledSource=workspace.slice(workspace.indexOf("export async function runDueDiscovery("));
 assert(scheduledSource.includes("await observeSessions(env,tenant,id,lease)"));
 const handler=worker.slice(worker.indexOf("async function handleMikrotikSelectedClientSync("),worker.indexOf("async function handleMikrotikInterfaceStatus("));
 assert(handler.includes("apiSessionObservations(activeRows,Date.now())"));assert(handler.includes("saveApiSessionObservation(env.DB,tenant,"));assert(!handler.includes("online_since=CASE"));
 console.log("PASS API observation failover, MikroTik uptime, missing/ambiguous fallback, offline history, tenant/mapping and stale-response guards.");

 // Exercise the actual scheduled function against a real SQLite fixture and
 // fake only device I/O. Manual sync above retains its original assertions.
 sql.exec(`ALTER TABLE customers ADD COLUMN updated_at TEXT;
 ALTER TABLE erp_mikrotik_routers ADD COLUMN branch_id INTEGER;
 ALTER TABLE erp_mikrotik_routers ADD COLUMN pop_id INTEGER;
 ALTER TABLE erp_mikrotik_routers ADD COLUMN host TEXT;
 ALTER TABLE erp_mikrotik_routers ADD COLUMN port INTEGER;
 ALTER TABLE erp_mikrotik_routers ADD COLUMN username TEXT;
 ALTER TABLE erp_mikrotik_routers ADD COLUMN connection_mode TEXT;
 ALTER TABLE erp_mikrotik_routers ADD COLUMN updated_at TEXT;
 ALTER TABLE mikrotik_managed_routers ADD COLUMN revision INTEGER;
 CREATE TABLE mikrotik_sync_policy(tenant_id TEXT,router_id INTEGER,config_json TEXT,revision INTEGER);
 CREATE TABLE mikrotik_sync_schedule(tenant_id TEXT,router_id INTEGER,next_due INTEGER,lease_token TEXT);
 CREATE TABLE router_maintenance_policies(tenant_id TEXT,router_id INTEGER,paused INTEGER,revision INTEGER);
 CREATE TABLE mikrotik_router_connection_modes(router_id INTEGER,mode_key TEXT,enabled INTEGER,priority INTEGER,endpoint_url TEXT,updated_at TEXT);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 UPDATE erp_mikrotik_routers SET is_active=1 WHERE id=7;
 DELETE FROM customer_connection_state;
 INSERT INTO customers(id,username,protocol_type,mikrotik_router_id,package_id) VALUES(2,'never','pppoe',7,1),(3,'foreign-router','pppoe',9,1),(4,'hotspot','hotspot',7,1);
 INSERT INTO mikrotik_sync_schedule VALUES('tenant-one',7,unixepoch()+300,'lease');
 INSERT INTO router_maintenance_policies VALUES('tenant-one',7,0,1);
 INSERT INTO mikrotik_router_connection_modes VALUES(7,'api',1,1,NULL,'initial');`);
 policy.interval=30;
 sql.prepare("INSERT INTO mikrotik_sync_policy VALUES('tenant-one',7,?,1)").run(JSON.stringify(policy));
 const schedule=()=>adapters.runDueDiscovery({DB:db},7);
 const all=()=>sql.prepare("SELECT * FROM customer_connection_state ORDER BY customer_id").all();
 activeRows=online("30s");fail=false;
 let scheduled=await schedule();
 assert.equal(scheduled.written,2);
 assert.equal(all()[0].connection_status,"online");assert(all()[0].online_since);
 assert.equal(all()[1].connection_status,"offline");assert.equal(all()[1].last_online_at,null);
 assert.equal(all().length,2,"Other router and non-PPPoE clients must remain untouched");
 await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal((await schedule()).written,0,"Unchanged observations must be throttled");
 activeRows=[{name:"fixture"}];
 await assert.rejects(schedule(),/No enabled API route/);
 assert.equal(all()[0].connection_status,"online","Malformed snapshot cannot disconnect a client");
 activeRows=[];
 await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal((await schedule()).written,1);
 assert.equal(all()[0].connection_status,"offline");assert(all()[0].offline_since);
 const unchanged=JSON.stringify(all());
 sql.exec("UPDATE router_maintenance_policies SET paused=1");
 assert.equal((await schedule()).written,0);assert.equal(JSON.stringify(all()),unchanged);
 sql.exec("UPDATE router_maintenance_policies SET paused=0");
 sql.exec("INSERT INTO settings VALUES('collection','{\"monitoring\":false}')");
 assert.equal((await schedule()).written,0);
 sql.exec("DELETE FROM settings");
 activeRows=online("1m");
 afterRead=()=>sql.exec("INSERT INTO settings VALUES('collection','{\"monitoring\":false}')");
 assert.equal((await schedule()).written,0,"Collection disabled during read");
 sql.exec("DELETE FROM settings");
 afterRead=()=>sql.exec("UPDATE router_maintenance_policies SET paused=1,revision=revision+1");
 assert.equal((await schedule()).written,0,"Maintenance enabled during read");
 sql.exec("UPDATE router_maintenance_policies SET paused=0");
 afterRead=()=>sql.exec("UPDATE customers SET updated_at='revised' WHERE id=1");
 assert.equal((await schedule()).written,0,"Customer revision changed during read");
 afterRead=()=>{};
 const originalRoutes=policy.routes;
 policy.routes=[{key:"outbound_agent",enabled:true},...originalRoutes];agentSeen=new Date().toISOString();
 sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?,revision=revision+1").run(JSON.stringify(policy));
 modes=[];assert.equal((await schedule()).written,0);assert.deepEqual(modes,[],"Preferred fresh Agent owns observation");
 policy.routes=[{key:"api",enabled:true},{key:"api_ssl",enabled:true},{key:"direct_rest",enabled:true},{key:"tunnel_rest",enabled:true}];agentSeen=null;
 sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?,revision=revision+1").run(JSON.stringify(policy));
 failedModes=new Set(["api","api_ssl","direct_rest"]);modes=[];
 await new Promise(resolve=>setTimeout(resolve,10));
 assert.equal((await schedule()).written,1,"Verified Tunnel REST fallback may update presence");
 assert.deepEqual(modes,["api","api_ssl","direct_rest","tunnel_rest"]);
 activeRows=[];failedModes=new Set();await new Promise(resolve=>setTimeout(resolve,10));await schedule();
 activeRows=online("1m");policy.routes=originalRoutes;
 sql.prepare("UPDATE mikrotik_sync_policy SET config_json=?,revision=revision+1").run(JSON.stringify(policy));
 afterRead=()=>sql.exec("UPDATE mikrotik_sync_policy SET revision=revision+1");
 assert.equal((await schedule()).written,0,"Policy revision race");
 afterRead=()=>sql.exec("UPDATE erp_mikrotik_routers SET updated_at='changed' WHERE id=7");
 assert.equal((await schedule()).written,0,"Router configuration race");
 afterRead=()=>sql.exec("UPDATE mikrotik_router_connection_modes SET updated_at='changed'");
 assert.equal((await schedule()).written,0,"Route configuration race");
 afterRead=()=>sql.exec("UPDATE customers SET mikrotik_router_id=9 WHERE id=1");
 assert.equal((await schedule()).written,0,"Customer remapping race");
 sql.exec("UPDATE customers SET mikrotik_router_id=7 WHERE id=1");
 afterRead=()=>sql.exec("UPDATE mikrotik_sync_schedule SET lease_token='other'");
 assert.equal((await schedule()).written,0,"Lost lease");
 afterRead=()=>{};
 sql.exec("UPDATE mikrotik_sync_schedule SET lease_token='lease'");
 sql.exec("UPDATE customer_connection_state SET last_checked_at=datetime('now','+1 minute') WHERE customer_id=1");
 assert.equal((await schedule()).written,0,"Newer evidence must win");
 sql.exec("DELETE FROM customer_connection_state");
 sql.exec("WITH RECURSIVE n(x) AS (SELECT 100 UNION ALL SELECT x+1 FROM n WHERE x<2699) INSERT INTO customers(id,username,protocol_type,mikrotik_router_id) SELECT x,'u'||x,'pppoe',7 FROM n");
 activeRows=[];
 scheduled=await schedule();
 assert.equal(scheduled.written,2500);assert.equal(scheduled.deferred,true);
 assert.equal((await schedule()).written,102,"Oldest unchecked rows rotate through the bounded page");
 // A selected-client sync and a scheduled sync must continue the same downtime.
 sql.prepare("DELETE FROM customer_connection_state WHERE customer_id=1").run();
 const at=Date.now()-5000;
 assert.equal(save(apiSessionObservations(online("30s"),at)("fixture")).changes,1);
 assert.equal(row().online_since,new Date(at-30000).toISOString());
 assert.equal((await schedule()).written,1);
 const down=row().offline_since;assert.ok(Date.parse(down)>=at);assert.equal(row().online_since,null);
 const after=Date.parse(row().last_checked_at)+1000;
 assert.equal(save(apiSessionObservations([],after)("fixture")).changes,1);
 assert.equal(row().offline_since,down,"Manual and scheduled sync share the first disconnect time");
 assert.equal(save(apiSessionObservations(online("1s"),at)("fixture")).changes,0,"Late selected-client read cannot undo scheduled disconnect");
 assert.equal(save(apiSessionObservations(online("1s"),after+2000)("fixture")).changes,1);
 assert.equal(row().offline_since,null);assert.equal(row().online_since,new Date(after+1000).toISOString());
 console.log("PASS scheduled API observation, no invented history, throttling, pause/policy/config/mapping/lease/stale guards and 2602-client bounded rotation.");

 // Reproduce the exact production legacy CHECK without changing the schema.
 sql.exec(fs.readFileSync("migrations/0008_customer_bulk_audit.sql","utf8"));
 sql.exec("ALTER TABLE erp_mikrotik_routers ADD COLUMN name TEXT; UPDATE erp_mikrotik_routers SET name='Fixture Router' WHERE id=7; CREATE TABLE customer_audit_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,customer_id INTEGER NOT NULL,actor_staff_id INTEGER,action TEXT NOT NULL,changes_json TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT(datetime('now')))");
 assert.throws(()=>sql.prepare("INSERT INTO customer_bulk_audit(actor_staff_id,actor_name,actor_email,action,summary,target_ids_json,affected_count) VALUES(1,'Fixture','fixture@example.invalid','mikrotik-status-sync','fixture','[1]',1)").run(),/CHECK constraint failed/);
 const manualCode=["fetchRouterActivePppSessions","networkIsAdmin","handleMikrotikSelectedClientSync"].map(name=>ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name).getText(ast)).join("\n");
 let permitted=true, routerAllowed=true;
 const manual=vm.runInNewContext(ts.transpileModule(manualCode,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+"\nhandleMikrotikSelectedClientSync",{
  Response,Date,Map,Number,Set,JSON,Promise,console,apiSessionObservations,readRouterApi,saveApiSessionObservation,
  requireLicensedAction:async()=>null,isSameOrigin:r=>r.headers.get("Origin")===new URL(r.url).origin,
  URL,hasPermission:()=>permitted,tenantForWorkspace:async()=>"tenant-one",
  networkBranchPopAllowed:async()=>routerAllowed,routerTransportTenant:async()=> "tenant-one"
 });
 const session={staffId:42,role:"staff",name:"Fixture",email:"fixture@example.invalid"};
 const sync=(ids,origin="https://fixture.invalid",actor=session,dbOverride=db)=>manual(new Request("https://fixture.invalid/api/mikrotik/sync-selected-clients",{method:"POST",headers:{"Content-Type":"application/json",Origin:origin},body:JSON.stringify({ids})}),{DB:dbOverride},actor);
 const audited=()=>sql.prepare("SELECT customer_id,actor_staff_id,action,changes_json FROM customer_audit_logs ORDER BY customer_id").all();
 sql.exec("DELETE FROM customer_connection_state WHERE customer_id IN (1,2)");
 activeRows=online("20s");
 let reply=await sync([1,2]),body=await reply.json();
 assert.equal(reply.status,200);assert.equal(body.success,true);assert.equal(body.synced,2);assert.equal(body.online,1);assert.equal(body.offline,1);
 assert.deepEqual(audited().map(a=>[a.customer_id,a.actor_staff_id,a.action,JSON.parse(a.changes_json).connection_status.to]),[[1,42,"mikrotik-status-sync","online"],[2,42,"mikrotik-status-sync","offline"]]);
 assert.equal(sql.prepare("SELECT count(*) n FROM customer_bulk_audit").get().n,0,"Legacy bulk edit history is untouched");
 permitted=false;assert.equal((await sync([1])).status,403);permitted=true;
 assert.equal((await sync([1],"https://other.invalid")).status,403);
 routerAllowed=false;assert.equal((await sync([1])).status,502);routerAllowed=true;
 assert.equal(audited().length,2,"Denied sync never produces an observation audit");
 const before=JSON.stringify(row());
 sql.exec("CREATE TRIGGER fixture_deny_sync_audit BEFORE INSERT ON customer_audit_logs BEGIN SELECT RAISE(ABORT,'fixture storage failure'); END");
 activeRows=[];
 reply=await sync([1]);body=await reply.json();
 assert.equal(reply.status,503);assert.equal(body.success,false);assert.equal(body.synced,0);assert.match(reply.headers.get("content-type"),/application\/json/);
 assert.equal(JSON.stringify(row()),before,"An observation with failed audit rolls back atomically");
 assert.equal(audited().length,2);
 sql.exec("DROP TRIGGER fixture_deny_sync_audit; UPDATE customer_connection_state SET last_checked_at=datetime('now','+2 minute') WHERE customer_id=1");
 reply=await sync([1]);body=await reply.json();assert.equal(body.synced,0);assert.equal(audited().length,2,"A stale response cannot add an audit for an unwritten status");
 sql.exec("DELETE FROM customer_connection_state WHERE customer_id BETWEEN 100 AND 150");
 let batches=0;
 const failSecond={...db,batch:async statements=>{if(++batches===2)throw Error("fixture second batch failed");return db.batch(statements);}};
 reply=await sync(Array.from({length:51},(_,i)=>100+i),undefined,session,failSecond);body=await reply.json();
 assert.equal(reply.status,503);assert.equal(body.synced,50);assert.equal(audited().length,52,"Each earlier committed update has exactly one audit; failed chunk does not");
 console.log("PASS actual selected-client sync on legacy audit CHECK schema: JSON success, scope/origin guards, atomic audit rollback, stale evidence and accurate partial failure.");


})().catch(error=>{console.error(error);process.exitCode=1;});
