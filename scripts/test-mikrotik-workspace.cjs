const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {DatabaseSync}=require("node:sqlite");
const ts=require("typescript");
require.extensions[".ts"]=(m,file)=>m._compile(ts.transpileModule(readFileSync(file,"utf8"),{
 compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,file);
const {orderedPaths,legacyPolicy,validPolicy}=require("../app/lib/mikrotik-workspace.ts");
const {workspacePolicy,saveWorkspacePolicy,workspaceRows,workspacePage,tenantForWorkspace,discoverRouter}=require("../app/lib/mikrotik-workspace.server.ts");
const {encryptRouterPassword}=require("../app/lib/mikrotik-credentials.server.ts");
const {dispatchPppoe}=require("../app/lib/mikrotik-cascade.server.ts");
const sql=new DatabaseSync(":memory:");
sql.exec(readFileSync("migrations/2026-12-22-worker-reliability.sql","utf8"));
const db={prepare(q){const stmt=sql.prepare(q);let args=[];return {bind(...a){args=a;return this},all(){return {results:stmt.all(...args)}},
 first(k){const row=stmt.get(...args);return k?row?.[k]??null:row??null},run(){return {meta:{changes:Number(stmt.run(...args).changes)}}}}},batch(statements){
 sql.exec("BEGIN");try{const results=statements.map(s=>s.run());sql.exec("COMMIT");return results}catch(e){sql.exec("ROLLBACK");throw e}}};
sql.exec(`CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name,host,port,username,password_ciphertext,connection_mode,is_active,branch_id,pop_id);
CREATE TABLE settings(key TEXT PRIMARY KEY,value);CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT UNIQUE);
CREATE TABLE mikrotik_router_agent_tokens(router_id PRIMARY KEY,is_active,last_seen_at,token_hash);
CREATE TABLE network_ingest_routers(id PRIMARY KEY,mikrotik_router_id,is_active);
CREATE TABLE router_maintenance_policies(router_id,tenant_id,paused,revision,outage_delay_minutes);
CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
CREATE TABLE packages(id INTEGER PRIMARY KEY,name,mikrotik_router_id,is_active);
CREATE TABLE client_import_results(tenant_id,job_id,customer_id,username,decision);
CREATE TABLE client_import_jobs(tenant_id,job_id,router_id,staff_id);
CREATE TABLE customers(id INTEGER PRIMARY KEY,username,protocol_type,mikrotik_router_id,package_id,archived_at,status,branch_id,pop_id);
CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY,router_id,customer_id,operation,status,requested_at,claimed_at,completed_at,attempt_count,last_error);
INSERT INTO erp_mikrotik_routers VALUES (1,'fixture','r.invalid',NULL,'ops','','router_agent',1,1,2);
INSERT INTO mikrotik_router_agent_tokens VALUES(1,1,NULL,'original');
INSERT INTO customers VALUES(1,'local','pppoe',1,NULL,NULL,'active',1,2),(2,'outside','pppoe',1,NULL,NULL,'active',2,9);
INSERT INTO mikrotik_agent_commands(id,router_id,customer_id,operation,status) VALUES(11,1,1,'sync','pending'),(12,1,2,'sync','failed');`);
sql.exec("ALTER TABLE erp_mikrotik_routers ADD COLUMN timeout_seconds INTEGER DEFAULT 10");
for(const f of ["0157_mikrotik_connection_mode_health.sql","2026-12-05-mikrotik-sync-workspace.sql","2026-12-05-mikrotik-sync-workspace.sql","2026-12-06-network-device-workspace.sql","2026-12-07-network-vendor-profiles.sql"])sql.exec(readFileSync("migrations/"+f,"utf8"));
const env={DB:db,PAYMENT_POLICY_MODE:"owner_standalone",NID_ENCRYPTION_KEY:"ab".repeat(32)};
(async()=>{
 const tenant=await tenantForWorkspace(env);
 const initial=await workspacePolicy(db,tenant,1);
 const p={...initial.policy,routes:["snmp","tunnel_rest","direct_rest","api","outbound_agent","api_ssl"].map(key=>({key,enabled:true})),interval:27,retries:2};
 assert(validPolicy(p));assert(!validPolicy({...p,routes:p.routes.map(()=>p.routes[0])}));
 assert.deepEqual(orderedPaths(p,["api_ssl","tunnel_rest","direct_rest","outbound_agent"]),["tunnel_rest","direct_rest","outbound_agent","api_ssl"]);
 await saveWorkspacePolicy(db,tenant,1,41,0,p);
 assert.deepEqual((await workspacePolicy(db,tenant,1)).policy,p);
 await assert.rejects(saveWorkspacePolicy(db,tenant,1,42,0,initial.policy),e=>e.status===409);
 assert.equal(sql.prepare("SELECT count(*) AS n FROM erp_audit_logs").get().n,1);
 assert.equal(sql.prepare("SELECT token_hash FROM mikrotik_router_agent_tokens").get().token_hash,"original");
 assert.equal(sql.prepare("SELECT count(*) AS n FROM erp_mikrotik_routers").get().n,1);
 assert.deepEqual((await workspaceRows(db,tenant,1,"queue",false)).map(r=>r.id),[11]);
 assert.deepEqual(await workspaceRows(db,"other",1,"queue",true),[]);
 const pass=await encryptRouterPassword("fixture",env.NID_ENCRYPTION_KEY);
 for(const [key,host] of [["direct_rest","direct.example.org"],["tunnel_rest","tunnel.example.org"]]){
   sql.prepare("UPDATE mikrotik_router_connection_modes SET endpoint_url=?,rest_username='ops',rest_ciphertext=? WHERE mode_key=?").run("https://"+host+"/rest",pass,key);
 }
 const {readNeighbors}=require("../app/lib/mikrotik-workspace.server.ts");
 let neighborReply=[{interface:"sfp1",identity:"edge","mac-address":"01:02:03:04:05:06","discovered-by":"lldp"},
 {interface:"sfp1",identity:"edge","mac-address":"01:02:03:04:05:06","discovered-by":["cdp","lldp"]},
 {interface:"sfp2",identity:"edge","mac-address":"01:02:03:04:05:06"}];
 let calls=[];global.fetch=async url=>{const u=new URL(url);calls.push(u.hostname+u.pathname);
   if(u.hostname==="tunnel.example.org")throw Error("unreachable");
   assert(!u.searchParams.get(".proplist").includes("password"));
   if(u.pathname.endsWith("/system/resource"))return Response.json([{version:"7.24.5","board-name":"CHR"}]);
   if(u.pathname.endsWith("/system/identity"))return Response.json([{name:"fixture"}]);
   if(u.pathname.endsWith("/system/routerboard"))return Response.json([]);
   if(u.pathname.endsWith("/system/license"))return Response.json([{ "system-id":"WORKSPACE-CHR" }]);
   if(u.pathname.endsWith("/ip/neighbor")) return neighborReply===null?new Response(null,{status:403}):Response.json(neighborReply);
   if(u.pathname.endsWith("/ppp/active"))return Response.json([{name:"unmapped-ppp",service:"pppoe"},{name:"unmapped-ppp",service:"pppoe"},{name:"radius",service:"pppoe"}]);
   const values=u.pathname.endsWith("/secret")?[{name:"unmapped-ppp",service:"pppoe",disabled:"false",profile:"Home"}]:
     u.pathname.endsWith("/user")?[{name:"guest",disabled:"true",profile:"Home"}]:[{name:"sample"}];return Response.json(values)};
 const result=await discoverRouter(env,tenant,1,p);assert.equal(result.transport,"direct_rest");assert.equal(result.count,6);
 assert.equal(sql.prepare("SELECT count(*) n FROM mikrotik_sync_objects WHERE kind='interface'").get().n,1,"API discovery includes interfaces without changing the frozen Agent kinds");
 assert.equal(calls[0],"tunnel.example.org/rest/ppp/secret");assert.deepEqual((await workspaceRows(db,tenant,1,"unmapped",true)).map(r=>r.name),["guest","unmapped-ppp"]);
 const discoveryRows=await workspaceRows(db,tenant,1,"discovery",true);
 assert.ok(discoveryRows.some(row=>row.kind==="hotspot_profile"&&row.name==="Home"),"Hotspot profile mapping comes from observed Hotspot users, never a guessed PPP profile");
 assert.ok(!discoveryRows.some(row=>row.kind==="hotspot_profile"&&row.name==="guest"));
 const counts=sql.prepare("SELECT total,online,offline,disabled FROM mikrotik_pppoe_card_samples WHERE tenant_id=? AND router_id=1").get(tenant);
 assert.deepEqual({...counts},{total:1,online:1,offline:0,disabled:0});
 const neighbors=()=>readNeighbors(db,tenant,1,0);
 assert.deepEqual((await neighbors()).rows.map(n=>n.protocols),[["CDP","LLDP"],[]]);
 assert.equal((await readNeighbors(db,"another",1,0)).rows.length,0);
 assert.equal((await readNeighbors(db,tenant,9,0)).rows.length,0);
 await discoverRouter(env,tenant,1,p);assert.equal((await neighbors()).rows.length,2);
 neighborReply=null;await discoverRouter(env,tenant,1,p);assert.equal((await neighbors()).state.available,0);assert.equal((await neighbors()).rows.length,2);
 neighborReply=[];await discoverRouter(env,tenant,1,p);assert.equal((await neighbors()).rows.length,0);assert.equal((await neighbors()).state.available,1);
 calls=[];await discoverRouter(env,tenant,1,{...p,neighbors:false});assert(!calls.some(x=>x.endsWith("/ip/neighbor")));
 const generation=sql.prepare("SELECT generation FROM mikrotik_sync_snapshots").get().generation;
 global.fetch=async()=>Response.json({}, {status:503});
 await assert.rejects(discoverRouter(env,tenant,1,{...p,routes:p.routes.filter(x=>x.key!=="api_ssl")}),e=>e.status===409);
 assert.equal(sql.prepare("SELECT generation FROM mikrotik_sync_snapshots").get().generation,generation);
 // The same bounded reader serves large completed generations. Pages never
 // aggregate incomplete ingest rows or combine two promoted generations.
 const largeGeneration=crypto.randomUUID(),largeNames=Array.from({length:5000},(_,i)=>"subscriber-"+String(i).padStart(5,"0"));
 const insertObject=sql.prepare("INSERT INTO mikrotik_sync_objects(tenant_id,router_id,generation,kind,name,profile,disabled) VALUES(?,1,?,'pppoe',?,'Home',0)");
 sql.exec("BEGIN");for(const name of largeNames)insertObject.run(tenant,largeGeneration,name);
 sql.prepare("UPDATE mikrotik_sync_snapshots SET generation=? WHERE tenant_id=? AND router_id=1").run(largeGeneration,tenant);sql.exec("COMMIT");
 const allNames=[];
 for(let page=0;page<20;page++){
  const result=await workspacePage(db,tenant,1,"discovery",true,page,true,page?largeGeneration:undefined);
  assert.equal(result.inventoryGeneration,largeGeneration);assert.equal(result.inventoryChanged,false);
  assert.equal(result.rows.length,page===19?250:251,"Only one bounded page plus its hasMore sentinel is read");
  allNames.push(...result.rows.slice(0,250).map(row=>row.name));
 }
 assert.deepEqual(allNames,largeNames);assert.equal(new Set(allNames).size,5000);
 assert.deepEqual((await workspacePage(db,tenant,1,"unmapped",true,19,false,largeGeneration)).rows.map(row=>row.name),largeNames.slice(4750));
 assert.deepEqual((await workspacePage(db,"another",1,"discovery",true,0,true)).rows,[]);
 await assert.rejects(workspacePage(db,tenant,1,"discovery",true,-1,true),e=>e.status===400);
 await assert.rejects(workspacePage(db,tenant,1,"discovery",true,0,true,"x".repeat(129)),e=>e.status===400);
 const nextGeneration=crypto.randomUUID();insertObject.run(tenant,nextGeneration,"newly-discovered");
 sql.prepare("UPDATE mikrotik_sync_snapshots SET generation=? WHERE tenant_id=? AND router_id=1").run(nextGeneration,tenant);
 const replaced=await workspacePage(db,tenant,1,"discovery",true,1,true,largeGeneration);
 assert.equal(replaced.inventoryChanged,true);assert.equal(replaced.inventoryGeneration,nextGeneration);assert.deepEqual(replaced.rows,[]);
 assert.deepEqual((await workspacePage(db,tenant,1,"discovery",true,0,true)).rows.map(row=>row.name),["newly-discovered"]);
 let raced=false;const racedGeneration=crypto.randomUUID(),racingDb={...db,prepare(query){
  const statement=db.prepare(query),first=statement.first;
  statement.first=function(key){const result=first.call(this,key);if(!raced&&query.startsWith("SELECT generation FROM mikrotik_sync_snapshots")){
    raced=true;sql.prepare("UPDATE mikrotik_sync_snapshots SET generation=? WHERE tenant_id=? AND router_id=1").run(racedGeneration,tenant);
  }return result;};return statement;
 }};
 const racedPage=await workspacePage(racingDb,tenant,1,"discovery",true,0,true,nextGeneration);
 assert.equal(racedPage.inventoryChanged,true);assert.deepEqual(racedPage.rows,[],"A promotion during the page read cannot be labeled as the old generation");
 const routes=sql.prepare("SELECT * FROM mikrotik_router_connection_modes").all();
 const router=sql.prepare("SELECT * FROM erp_mikrotik_routers").get();
 const {withRest}=require("../app/lib/mikrotik-cascade.server.ts");
 const {verifyTransportIdentity}=require("../app/lib/mikrotik-transport-identity.server.ts");
 global.fetch=async url=>{const path=new URL(url).pathname;
  return Response.json(path.endsWith("/system/resource")?[{version:"7.24.5","board-name":"CHR"}]:path.endsWith("/system/identity")?[{name:"fixture"}]:path.endsWith("/system/routerboard")?[]:[{"system-id":"WORKSPACE-CHR"}]);};
 await withRest(env,router,routes.find(r=>r.mode_key==="direct_rest"),call=>verifyTransportIdentity(env,tenant,1,"direct_rest",call,{enrollActorId:41}),tenant);
 calls=[];global.fetch=async(url,req)=>{calls.push(new URL(url).hostname);if(req.method==="PATCH")throw Error("response lost");
  const path=new URL(url).pathname;
  if(path.endsWith("/system/resource"))return Response.json([{version:"7.24.5","board-name":"CHR"}]);
  if(path.endsWith("/system/identity"))return Response.json([{name:"fixture"}]);
  if(path.endsWith("/system/routerboard"))return Response.json([]);
  if(path.endsWith("/system/license"))return Response.json([{ "system-id":"WORKSPACE-CHR" }]);
  return Response.json([{".id":"*12",name:"local",service:"pppoe",disabled:"true",profile:"Home"}])};
 assert.equal(await dispatchPppoe(env,router,routes,{customerId:1,username:"local",enabled:true,create:false},async()=>false,p),"failed");
 assert.match(sql.prepare("SELECT last_checked_at FROM mikrotik_router_connection_modes WHERE mode_key='tunnel_rest'").get().last_checked_at,/ \d{2}:\d{2}:\d{2}\.\d{3}$/,"Legacy REST health preserves SQL timestamp compatibility and millisecond ordering");
 assert.deepEqual(calls,Array(6).fill("tunnel.example.org"),"Initial record, four identity reads and one ambiguous mutation stay on the same route");
 calls=[];assert.equal(await dispatchPppoe(env,router,routes,{customerId:1,username:"local",enabled:true,create:false},async()=>false,{...p,push:false}),"failed");assert.equal(calls.length,0);
 await require("./router-connection-evidence-cases.cjs")(sql,db,env,tenant);
 sql.prepare("UPDATE reseller_wallet_installation SET tenant_id='different'").run();
 await assert.rejects(tenantForWorkspace(env),e=>e.status===403);
 assert(validPolicy(legacyPolicy([],false)));
 assert.deepEqual(legacyPolicy([],false).routes.at(-1),{key:"cf_direct",enabled:false});
 const backup={...p,routes:[...p.routes,{key:"cf_direct",enabled:true}]};
 assert(validPolicy(backup));
 assert.deepEqual(orderedPaths(backup,["cf_direct","api_ssl"]),["api_ssl","cf_direct"]);
 assert(!validPolicy({...backup,routes:backup.routes.slice(1)}));
 console.log("PASS six selectable transports, priority fallback, read-only capability filtering, revision conflicts, D1 migration replay, tenant and location boundaries, 5000-object pagination and generation replacement/race isolation, preserved tokens, snapshots and ambiguous write handling.");
})().catch(async e=>{console.error(e instanceof Response?await e.text():e);process.exitCode=1});
