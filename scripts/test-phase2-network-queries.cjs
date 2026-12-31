// Execute the actual query helpers and Worker handlers against isolated SQLite.
// Protocol/tenant/RBAC functions are production code; no live network or writes.
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),ts=require("typescript"),{DatabaseSync}=require("node:sqlite");
require.extensions[".ts"]=(module,file)=>module._compile(ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,file);
global.fetch=()=>{throw Error("Network query regression cannot contact routers or providers");};
const {readRouterLiveReadings,routerCollection,parseCollection}=require("../app/lib/mikrotik-collection.server.ts"),{collectionPreset}=require("../app/lib/mikrotik-collection.ts");
const {legacyPolicy,validPolicy}=require("../app/lib/mikrotik-workspace.ts"),{hardwareAccess}=require("../app/lib/hardware-permissions.server.ts"),{hardwareAllowed}=require("../app/lib/hardware-permissions.ts");
const {tenantForWorkspace}=require("../app/lib/mikrotik-workspace.server.ts"),{hasPermission}=require("../app/lib/auth.server.ts");
const sql=new DatabaseSync(":memory:"),queries=[],queryStats=[],tenant="owner_standalone";
const DB={prepare(query){const args=[];queries.push(query);return {bind(...values){assert(values.length<=100,"D1 parameter limit");args.splice(0,args.length,...values);return this;},async all(){const results=sql.prepare(query).all(...args);queryStats.push({query,args:[...args],rows:results.length});return {results};},async first(key){const row=sql.prepare(query).get(...args);queryStats.push({query,args:[...args],rows:row?1:0});return key?row?.[key]??null:row??null;},run(){throw Error("Read route attempted a write: "+query);}};},batch(){throw Error("Read route attempted a batch write");}};
sql.exec(`CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT); INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
 CREATE TABLE tenant_installation_state(tenant_id TEXT); INSERT INTO tenant_installation_state VALUES('owner_standalone');
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,host TEXT,port INTEGER,routeros_version TEXT,board_name TEXT,last_test_status TEXT,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE enterprise_staff_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE scope_hardware_permissions(scope TEXT PRIMARY KEY,grants_json TEXT);
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,name TEXT,mikrotik_router_id INTEGER,is_active INTEGER,last_seen_at TEXT);
 CREATE TABLE network_ingest_credentials(router_id INTEGER,last_seen_at TEXT);
 INSERT INTO erp_mikrotik_routers VALUES(7,'Fixture A','a.fixture.invalid',NULL,'7.24.5','CHR',NULL,1,10,100),(8,'Fixture B','b.fixture.invalid',NULL,'6.49','CHR',NULL,1,20,200),(9,'Other POP','c.fixture.invalid',NULL,'7.24.5','CHR',NULL,1,10,101),(70,'Distinct inventory 70','d.fixture.invalid',NULL,'7.24.5','CHR',NULL,1,10,100),(11,'Foreign tenant','e.fixture.invalid',NULL,'7.24.5','CHR',NULL,1,10,100),(12,'Not enrolled','f.fixture.invalid',NULL,'7.24.5','CHR',NULL,1,10,100),(13,'Archived','g.fixture.invalid',NULL,'7.24.5','CHR',NULL,0,10,100),(15,'Direct POP','h.fixture.invalid',NULL,'7.24.5','CHR',NULL,1,NULL,300);
 INSERT INTO mikrotik_managed_routers VALUES(7,'owner_standalone'),(8,'owner_standalone'),(9,'owner_standalone'),(70,'owner_standalone'),(11,'foreign-tenant');
 INSERT INTO network_ingest_routers VALUES(70,'Source A',7,1,datetime('now')),(80,'Source B',8,1,datetime('now')),(90,'Source C',9,1,datetime('now')),(700,'Source D',70,1,datetime('now')),(110,'Foreign source',11,1,datetime('now')),(130,'Archived source',13,0,datetime('now')),(150,'Direct POP source',15,1,datetime('now')),(50,'Standalone source',NULL,1,datetime('now'));
 INSERT INTO enterprise_staff_scopes VALUES(41,10,100),(42,10,NULL),(43,NULL,300);
 INSERT INTO scope_hardware_permissions VALUES('pop:100','["mikrotik.view"]'),('pop:300','["mikrotik.view"]');
`);
for(const file of ["0039_mikrotik_live_telemetry.sql","0041_ping_telemetry_raw_payload.sql","0062_packet_loss_sites.sql"])sql.exec(fs.readFileSync("migrations/"+file,"utf8"));
// Relax only the rate check in this in-memory fixture to test malformed legacy evidence.
sql.exec(`CREATE TABLE network_traffic_samples(id INTEGER PRIMARY KEY,router_id INTEGER,interface_name TEXT,rx_bps REAL,tx_bps REAL,source_timestamp TEXT,received_at TEXT);
 CREATE INDEX idx_network_traffic_samples_router_time ON network_traffic_samples(router_id,source_timestamp DESC);
 CREATE INDEX idx_network_traffic_samples_graph_history ON network_traffic_samples(router_id,interface_name,source_timestamp DESC);
 CREATE TABLE network_ingest_device_map(router_id INTEGER,device_id INTEGER);
 CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name TEXT,type TEXT,device_type TEXT,ip_address TEXT,status TEXT,branch_id INTEGER,pop_id INTEGER);
 INSERT INTO network_devices VALUES(1,'Visible OLT','olt','olt','192.0.2.11','online',10,100),
 (2,'Foreign OLT','olt','olt','192.0.2.12','online',10,100),(3,'Other POP OLT','olt','olt','192.0.2.13','offline',10,101),
 (4,'Visible switch','switch','switch','192.0.2.14','online',10,100);
`);
sql.exec(fs.readFileSync("migrations/2026-12-06-network-device-workspace.sql","utf8"));
sql.exec("INSERT INTO network_workspace_devices VALUES('foreign-tenant',2,'ecom_olt','olt','{}',1,'fixture')");

const now=Date.now()-2000,stamp=(seconds=0)=>new Date(now+seconds*1000).toISOString(),keys={enabled:"custom_"+"a".repeat(24),missing:"custom_"+"b".repeat(24),disabled:"custom_"+"c".repeat(24),changed:"custom_"+"d".repeat(24)};
const setPolicy=(id,policy)=>sql.prepare("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run("network.mikrotik.collection.inventory."+id,JSON.stringify(policy));
for(const id of [7,8,9,70,11,12,15])setPolicy(id,collectionPreset(true));
const target=sql.prepare("INSERT INTO network_ping_targets(name,address,target_key,is_enabled,updated_at) VALUES(?,?,?,?,?)");
target.run("Configured fixture cache","cache.fixture.invalid",keys.enabled,1,stamp(-3600));target.run("Waiting fixture target","waiting.fixture.invalid",keys.missing,1,stamp(-3600));target.run("Disabled fixture target","disabled.fixture.invalid",keys.disabled,0,stamp(-3600));target.run("Edited fixture target","current.fixture.invalid",keys.changed,1,stamp(-30));
let sampleId=0;
function ping(router,key,loss,latency=10,seconds=0,address="192.0.2.100"){
 const table=key.startsWith("custom_")?"network_custom_ping_samples":"network_router_ping_samples";
 sql.prepare("INSERT INTO "+table+"(router_id,event_id,target_key,target_label,target_address,status,latency_ms,packet_loss,source_timestamp,received_at,source_ip,destination_ip,wan_interface,gateway_ip) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
  .run(router,"fixture-"+(++sampleId),key,key.startsWith("custom_")?"Historical target label":"Fixture Internet",address,loss===100?"offline":"online",latency,loss,stamp(seconds),stamp(),"192.0.2.1","192.0.2.100","fixture-wan","192.0.2.254");
}
ping(70,"google",10,12,-10);ping(70,"google",0,8,-70);ping(80,"google",90,100,-10);ping(90,"google",50,50,-10);ping(700,"google",75,75,-10);ping(110,"google",99,99,-10);ping(150,"google",15,15,-10);ping(50,"google",20,20,-10);
ping(70,keys.enabled,2,3,-10,"cache.fixture.invalid");ping(70,keys.disabled,100,null,-10,"disabled.fixture.invalid");ping(70,keys.changed,20,8,-60,"old.fixture.invalid");
const addTraffic=sql.prepare("INSERT INTO network_traffic_samples(router_id,interface_name,rx_bps,tx_bps,source_timestamp,received_at) VALUES(?,?,?,?,?,?)");
for(let i=0;i<75;i++)addTraffic.run(70,"aggregate",i*1000,i*500,stamp(-2400+i*30),stamp());
addTraffic.run(70,"aggregate",0,0,stamp(),stamp()); // A real measured zero remains valid.
addTraffic.run(80,"aggregate",999999,888888,stamp(),stamp());
addTraffic.run(70,"fixture-interface",123456,123456,stamp(),stamp());
addTraffic.run(70,"aggregate",123456,123456,stamp(600),stamp());
addTraffic.run(70,"aggregate",123456,123456,stamp(-3700),stamp());
addTraffic.run(70,"aggregate",-5,0,stamp(-5),stamp());

const source=fs.readFileSync("workers/app.ts","utf8"),tree=ts.createSourceFile("workers/app.ts",source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const functions=["handleNetworkIngestStatus","handlePacketLossHistory","networkIsAdmin"].map(name=>{const node=tree.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);assert(node,"Actual Worker function exists: "+name);return node.getText(tree);}).join("\n");
const summary=require("../app/lib/dashboard-network-telemetry.server.ts"),{deviceRight}=require("../app/lib/hardware-permissions.ts"),{forbidden}=require("../app/lib/access-levels.ts");
require.extensions[".tsx"]=(module,file)=>module._compile(ts.transpileModule(fs.readFileSync(file,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,file);
const {dashboardDevices}=require("../app/components/DashboardMetrics.tsx");
const runtime={};vm.runInNewContext(ts.transpileModule(functions+"\nexport {handleNetworkIngestStatus,handlePacketLossHistory};",{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:runtime,Request,Response,URL,Date,Number,Map,Set,console,tenantForWorkspace,hardwareAccess,hardwareAllowed,hasPermission,routerCollection,parseCollection,deviceRight,forbidden,require(id){assert.equal(id,"../app/lib/dashboard-network-telemetry.server");return summary;}});
const env={DB,PAYMENT_POLICY_MODE:"owner_standalone"},staff={staffId:41,role:"staff",permissions:["network.mikrotik.view"]},admin={staffId:1,role:"super_admin",permissions:["*"]};
const rights={permission:()=>true,pathLevel:()=>3};
async function call(kind,params="",actor=staff,environment=env,grants=rights){
 const path=kind==="live"?"status?view=ping&":kind==="dashboard"?"status?view=dashboard&":kind==="full"?"status?":"packet-loss?";
 try{const response=await runtime[kind==="history"?"handlePacketLossHistory":"handleNetworkIngestStatus"](new Request("https://erp.fixture.invalid/api/network-ingest/"+path+params),environment,actor,kind==="dashboard"?grants:undefined);return {status:response.status,body:await response.json(),cache:response.headers.get("Cache-Control")};}
 catch(error){if(error instanceof Response)return {status:error.status,body:await error.json()};throw error;}
}
(async()=>{
 const defaults=legacyPolicy([],false);assert(validPolicy(defaults));assert.deepEqual(defaults.routes.map(r=>r.key),["api","api_ssl","direct_rest","outbound_agent","snmp","tunnel_rest","cf_direct"]);assert(defaults.routes.slice(0,6).every(route=>route.enabled),"Six existing absent modes default open");assert.equal(defaults.routes.at(-1).enabled,false,"Existing opt-in Cloudflare Direct remains OFF");
 const selected=legacyPolicy([{mode_key:"api",enabled:0,priority:1},{mode_key:"api_ssl",enabled:1,priority:2}],"api_ssl");assert.equal(selected.routes[0].key,"api");assert.equal(selected.routes[0].enabled,false);assert(selected.routes.slice(1,-1).every(route=>route.enabled),"Explicit OFF survives while the six legacy modes stay open");assert.equal(selected.routes.at(-1).enabled,false);
 const readings=await readRouterLiveReadings(DB,7,collectionPreset(true),tenant);
 assert.deepEqual({...readings.traffic},{rx_bps:0,tx_bps:0,observed_at:stamp()},"Real zero and exact source timestamp survive");assert.equal(readings.history.length,60,"The graph history is bounded");
 assert(readings.history.every(row=>row.rx_bps>=0&&Date.parse(row.observed_at)<=Date.now()&&Date.parse(row.observed_at)>=Date.now()-3600000));assert.equal(readings.history.at(-1).observed_at,stamp());assert(!readings.history.some(row=>row.rx_bps===999999||row.rx_bps===123456));
 const configured=readings.pings.find(row=>row.target_key===keys.enabled);assert.equal(configured.target_label,"Configured fixture cache");assert.equal(configured.latency_ms,3);assert.equal(configured.observed_at,stamp(-10));
 for(const key of [keys.missing,keys.changed]){const missing=readings.pings.find(row=>row.target_key===key);assert(missing);assert.equal(missing.status,"unknown");assert.equal(missing.latency_ms,null);assert.equal(missing.packet_loss,null);assert.equal(missing.observed_at,null);}
 assert(!readings.pings.some(row=>row.target_key===keys.disabled));
 const foreign=await readRouterLiveReadings(DB,7,collectionPreset(true),"foreign-tenant");assert.equal(foreign.traffic,null);assert.equal(foreign.history.length,0);assert.equal(foreign.pings.length,0);
 const foreignRouter=await readRouterLiveReadings(DB,11,collectionPreset(true),tenant);assert.equal(foreignRouter.traffic,null);assert.equal(foreignRouter.pings.length,0);
 const before=queries.length;assert.deepEqual(await readRouterLiveReadings(DB,7,collectionPreset(false),tenant),{});assert.equal(queries.length,before,"OFF collection does not even query hidden measurements");
 const live=await call("live","router_id=7");assert.equal(live.status,200);assert.equal(live.body.selectedRouterId,7);assert.deepEqual(live.body.routers.map(row=>row.id),[70]);assert(live.body.pingSamples.length>0);assert(live.body.pingSamples.every(row=>row.router_id===70&&row.mikrotik_router_id===7));assert(!live.body.pingSamples.some(row=>[keys.disabled,keys.changed].includes(row.target_key)),"Disabled or superseded target evidence is omitted");assert(live.body.erpRouters.some(row=>row.id===70));assert(!live.body.erpRouters.some(row=>[8,9,11,15].includes(row.id)));
 const pingQuery=queries.findLast(query=>query.includes("WITH RECURSIVE targets(router_id,target_key)")&&query.includes("network_custom_ping_samples"));assert(pingQuery);
 const plan=sql.prepare("EXPLAIN QUERY PLAN "+pingQuery).all(70,70).map(row=>row.detail);
 for(const table of ["router","custom"])assert(plan.some(detail=>detail.includes("SEARCH s USING COVERING INDEX idx_network_"+table+"_ping_")&&detail.includes("router_id=? AND target_key=?")),"Each "+table+" target seeks its indexed latest sample: "+JSON.stringify(plan));
 assert(!plan.some(detail=>/^SCAN [ps](?: |$)/.test(detail)),"Latest-sample reads cannot scan retained history: "+JSON.stringify(plan));
 assert(plan.filter(detail=>/SEARCH p USING INTEGER PRIMARY KEY/.test(detail)).length>=2,"Both branches fetch only the chosen sample IDs");
 const collision=await call("live","router_id=70");assert.deepEqual(collision.body.routers.map(row=>row.id),[700]);assert(collision.body.pingSamples.every(row=>row.router_id===700),"An inventory ID equal to another router's telemetry ID cannot cross-bind");
 for(const kind of ["live","history"]){
  for(const invalid of ["0","-1","7x","1.5","9007199254740993",""]){assert.equal((await call(kind,"router_id="+encodeURIComponent(invalid))).status,400,kind+" invalid selection "+invalid);}
  for(const denied of [8,9,11,13,999])assert.equal((await call(kind,"router_id="+denied)).status,403,kind+" Branch/POP/tenant denial "+denied);
  assert.equal((await call(kind,"router_id=15",{...staff,staffId:43})).status,200,"Direct POP grants use the same scope resolver");
  assert.equal((await call(kind,"router_id=7",{...staff,staffId:43})).status,403);
  assert.equal((await call(kind,"router_id=11",admin)).status,403,"Head access never overrides foreign tenant ownership");
  assert.equal((await call(kind,"router_id=7",admin,{...env,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_DB:{},PAYMENT_POLICY_TENANT_ID:"foreign-tenant"})).status,403,"Installation tenant mismatch fails closed");
 }
 const history=await call("history","router_id=7&target=google");assert.equal(history.status,200);assert.equal(history.body.total,1);assert.deepEqual(history.body.rows.map(row=>row.router_id),[70]);assert.equal(history.body.summary[0].average_loss,10);assert.equal(history.body.metadata.records,1);assert.equal(history.body.hourly.reduce((sum,row)=>sum+row.samples,0),2,"Hourly includes the same router's real zero-loss sample");assert.equal(history.body.hourly.reduce((sum,row)=>sum+row.loss_events,0),1);
 const legacy=await call("history","router=70&target=google");assert.equal(legacy.body.total,1,"The existing telemetry-ID filter retains its meaning");
 const historicalCollision=await call("history","router_id=70&target=google");assert.deepEqual(historicalCollision.body.rows.map(row=>row.router_id),[700]);assert.equal(historicalCollision.body.summary[0].maximum_loss,75);assert.equal(historicalCollision.body.hourly.reduce((sum,row)=>sum+row.samples,0),1);assert.equal(historicalCollision.body.metadata.records,1);
 assert.equal((await call("history","router_id=7&router=700")).status,403,"Conflicting inventory and telemetry filters cannot broaden the query");
 const all=await call("history","target=google");assert.deepEqual(new Set(all.body.rows.map(row=>row.router_id)),new Set([70,700]));assert.equal(all.body.total,2);assert.equal(all.body.hourly.reduce((sum,row)=>sum+row.samples,0),3);
 const empty=await call("history","router_id=12");assert.equal(empty.status,200);assert.equal(empty.body.total,0);assert.deepEqual(empty.body.rows,[]);assert.deepEqual(empty.body.summary,[]);assert.deepEqual(empty.body.hourly,[]);
 // Large retained histories must not add per-poll rows to the live query plan.
 for(const table of ["network_router_ping_samples","network_custom_ping_samples"]){const key=table.includes("custom")?keys.enabled:"google";sql.prepare(`WITH RECURSIVE sequence(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sequence WHERE n<20000)
  INSERT INTO ${table}(router_id,event_id,target_key,target_label,target_address,status,latency_ms,packet_loss,source_timestamp)
  SELECT 70,'retained-'||n,?,'Historical fixture','cache.fixture.invalid','online',99,99,'2020-01-01T00:00:00Z' FROM sequence`).run(key);}
 const retained=await call("live","router_id=7");assert.deepEqual(retained.body.pingSamples,live.body.pingSamples,"40,000 retained samples do not replace or duplicate latest evidence");
 assert.deepEqual(sql.prepare("EXPLAIN QUERY PLAN "+pingQuery).all(70,70).map(row=>row.detail),plan,"Large histories retain target-index seeks rather than per-history scans");
 setPolicy(7,{...collectionPreset(true),ping:false});assert.deepEqual((await call("live","router_id=7")).body.pingSamples,[]);const pingOff=await readRouterLiveReadings(DB,7,await routerCollection(DB,"inventory",7),tenant);assert(!Object.hasOwn(pingOff,"pings"));assert(Object.hasOwn(pingOff,"traffic"));
 sql.prepare("INSERT INTO settings VALUES(?,?)").run("network.collector.control.v1",JSON.stringify({enabled:false,primary_node_id:null,backup_node_id:null,failover_enabled:false,offline_after_seconds:180}));
 assert.deepEqual(await readRouterLiveReadings(DB,7,await routerCollection(DB,"inventory",7),tenant),{});assert.deepEqual((await call("live","router_id=70")).body.pingSamples,[]);
 // Dashboard summary is a separate authenticated read projection of the same
 // source, not a changed response for NetworkWorkspace/traffic analytics.
 sql.exec("DELETE FROM settings WHERE key='network.collector.control.v1'");
 setPolicy(7,collectionPreset(true));
 sql.prepare("UPDATE scope_hardware_permissions SET grants_json=? WHERE scope='pop:100'").run(JSON.stringify(["mikrotik.view","olt.view","switch.view"]));
 const dashboardStaff={...staff,permissions:["dashboard.view","network.mikrotik.view","network.olt.view","network.switch.view"]};
 const dashboardActor={...admin,permissions:["*"]};
 const dashboardOnlyRights={permission:key=>key!=="network.olt.view"&&key!=="network.switch.view",pathLevel:()=>3};
 const noDashboard={...dashboardStaff,permissions:["network.mikrotik.view"]};
 assert.equal((await call("dashboard","",noDashboard)).status,403);
 assert.equal((await call("dashboard","",dashboardStaff,env,{permission:()=>true,pathLevel:path=>path==="/network"?0:3})).status,403);
 assert.equal((await call("dashboard","router_id=8",dashboardStaff)).status,403);
 assert.equal((await call("dashboard","router_id=11",dashboardActor)).status,403);
 assert.equal((await call("dashboard","router_id=15",dashboardStaff)).status,403);
 assert.equal((await call("dashboard","router_id=0",dashboardActor)).status,400);
 const crossInstallation={...env,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_DB:{},PAYMENT_POLICY_TENANT_ID:"foreign-tenant"};
 assert.equal((await call("dashboard","",dashboardActor,crossInstallation)).status,403);
 const noOwner=sql.prepare("DELETE FROM reseller_wallet_installation");noOwner.run();
 assert.equal((await call("dashboard","",dashboardActor)).status,403,"Dashboard read does not bootstrap a missing installation");
 sql.exec("INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone')");
 const emptyDashboard=await call("dashboard","router_id=12",dashboardStaff);
 assert.equal(emptyDashboard.status,200);assert.deepEqual(emptyDashboard.body.routers,[]);
 assert.deepEqual(emptyDashboard.body.trafficSamples,[]);assert.deepEqual(emptyDashboard.body.pingSamples,[]);
 // Real Worker dispatch on the actual URL, with only the authenticated
 // session and unused platform/provider boundaries doubled. Use real
 // cascade access, tenant and hardware policy, and assert unauthenticated
 // or wrong-scope callers cannot reach the observation SQL.
 const accessLevels=require("../app/lib/access-levels.ts"),realCascade=require("../app/lib/cascade.server.ts");
 sql.exec("CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,role TEXT,is_active INTEGER); INSERT INTO staff VALUES(41,'Fixture','staff',1),(1,'Fixture admin','super_admin',1); CREATE TABLE staff_role_assignments(staff_id INTEGER,role_id INTEGER); CREATE TABLE roles(id INTEGER PRIMARY KEY,is_active INTEGER)");
 let actor=null;
 const workerModules={};
 for(const node of tree.statements)if(ts.isImportDeclaration(node)){
  const name=node.moduleSpecifier.text;
  workerModules[name]=new Proxy({},{get(_object,key){return ()=>{throw Error("Unexpected Worker dependency "+name+":"+String(key));};}});
 }
 Object.assign(workerModules,{
  "../app/lib/commercial-license.server":{commercialGate:async()=>null},
  "../app/lib/installation-guard.server":{installationGate:async()=>null},
  "../app/lib/module-access.server":require("../app/lib/module-access.server.ts"),
  "../app/lib/transfer-access.server":{transferRequest:async()=>null},
  "../app/lib/pop-view.server":{popView:async()=>null},
  "../app/lib/access-levels":accessLevels,
  "../app/lib/cascade.server":realCascade,
  "../app/lib/auth.server":{...require("../app/lib/auth.server.ts"),getStaffSession:async()=>actor,beginStaffVerification(){}},
  "../app/lib/master-settings-groups":require("../app/lib/master-settings-groups.ts"),
  "../app/lib/hardware-permissions":require("../app/lib/hardware-permissions.ts"),
  "../app/lib/hardware-permissions.server":require("../app/lib/hardware-permissions.server.ts"),
  "../app/lib/mikrotik-workspace.server":{tenantForWorkspace},
  "../app/lib/mikrotik-collection.server":{routerCollection,parseCollection},
  "../app/lib/dashboard-network-telemetry.server":summary,
  "../app/lib/inventory-public-path":require("../app/lib/inventory-public-path.ts"),
  "react-router":{createRequestHandler(){return async()=>{throw Error("Dashboard status must never fall through to the page dispatcher");};}}
 });
 const workerRuntime={};
 vm.runInNewContext(ts.transpileModule(source.replaceAll("import.meta.env",'({MODE:"test",VITE_JUPITERBD_RELEASE_SHA:""})'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
  {exports:workerRuntime,require(id){assert(Object.hasOwn(workerModules,id),"Unexpected Worker import "+id);return workerModules[id];},Request,Response,Headers,URL,Date,Number,Map,Set,console,crypto:global.crypto,TextEncoder,TextDecoder});
 const throughWorker=async(params="",method="GET")=>workerRuntime.default.fetch(new Request("https://erp.fixture.invalid/api/network-ingest/status?view=dashboard&"+params,{method,headers:{Origin:"https://erp.fixture.invalid"}}),env,{});
 const beforeDenied=queryStats.length;
 assert.equal((await throughWorker()).status,401);
 assert.equal(queryStats.length,beforeDenied);
 actor=noDashboard;assert.equal((await throughWorker()).status,403);
 actor=dashboardStaff;const response=await throughWorker("router_id=7");
 assert.equal(response.status,200);assert.equal(response.headers.get("Cache-Control"),"no-store");
 assert.deepEqual((await response.json()).routers.map(r=>r.id),[70]);
 assert.equal((await throughWorker("router_id=8")).status,403);
 assert.equal((await throughWorker("","POST")).status,405);
 actor=null;
 const offCategory=await call("dashboard","",dashboardStaff,env,dashboardOnlyRights);
 assert.equal(offCategory.status,200);assert.deepEqual(offCategory.body.devices,[]);
 sql.exec("INSERT INTO network_workspace_visibility VALUES('owner_standalone','staff','[\"family.mikrotik\"]',1)");
 const familyOff=await call("dashboard","",dashboardStaff);
 assert.equal(familyOff.status,200);assert.deepEqual(familyOff.body.routers,[]);assert.deepEqual(familyOff.body.trafficSamples,[]);
 sql.exec("DELETE FROM network_workspace_visibility");
 sql.exec("INSERT INTO settings VALUES('enterprise.owner_standalone.mikrotik_workspace','off')");
 assert.deepEqual((await call("dashboard","",dashboardStaff)).body.routers,[]);
 sql.exec("DELETE FROM settings WHERE key='enterprise.owner_standalone.mikrotik_workspace'");
 const freshRouter=row=>Boolean(row.last_seen_at)&&Date.now()-Date.parse(row.last_seen_at.replace(" ","T")+(row.last_seen_at.endsWith("Z")?"":"Z"))<=180000;
 const stale=sample=>!sample.received_at||!Number.isFinite(Date.parse(sample.received_at))||Date.parse(sample.received_at)>Date.now()||Date.now()-Date.parse(sample.received_at)>180000;
 const pick=data=>{
  const routers=data.routers.filter(r=>Number(r.is_active)===1),latestPings=["gateway","google","facebook","youtube","whatsapp","imo","cloudflare"].map(key=>{
   const p=data.pingSamples.filter(p=>String(p.target_key).toLowerCase()===key).sort((a,b)=>String(b.source_timestamp).localeCompare(String(a.source_timestamp))||b.id-a.id)[0];
   return p?{id:p.id,target_key:p.target_key,received_at:p.received_at,latency_ms:p.latency_ms,packet_loss:p.packet_loss}:null;
  });
  return {routers:routers.map(({id,name,is_active,last_seen_at})=>({id,name,is_active,last_seen_at})),online:routers.filter(freshRouter).length,
   traffic:data.trafficSamples.slice(0,30).map(({id,router_id,interface_name,rx_bps,tx_bps,source_timestamp,received_at})=>({id,router_id,interface_name,rx_bps,tx_bps,source_timestamp,received_at})),
   pings:latestPings,devices:dashboardDevices({...data,devices:data.devices.filter(d=>d.id!==2)},routers,freshRouter,stale,String,true)};
 };
 const addRouter=sql.prepare("INSERT INTO erp_mikrotik_routers VALUES(?,?,?,NULL,'7.24','CHR',NULL,1,10,100)");
 const addSource=sql.prepare("INSERT INTO network_ingest_routers VALUES(?,?,?,1,?)");
 const addSnapshot=sql.prepare("INSERT INTO network_router_telemetry(router_id,event_id,uptime,source_timestamp,received_at) VALUES(?,?,?,?,?)");
 const seedRouter=(id,samples)=>{
  const sourceId=id+2000;
  addRouter.run(id,"Fixture "+id,"router.fixture.invalid");
  addSource.run(sourceId,"Source "+id,id,stamp(id%3===0?-500:0));
  setPolicy(id,collectionPreset(true)); addSnapshot.run(sourceId,"snap-"+id,"12d",stamp(),stamp());
  for(let i=0;i<samples;i++)for(const iface of ["aggregate","ether1"])
    addTraffic.run(sourceId,iface,i+id,i,stamp(-samples+i),stamp());
  ping(sourceId,"gateway",0,0,-id);ping(sourceId,"google",10,id,-id);
 };
 sql.exec("BEGIN");for(let id=200;id<212;id++)seedRouter(id,180);sql.exec("COMMIT");
 // Source timestamp ties, malformed rates and stale receipts remain exactly
 // as observed; rank eligibility must not fall through a 2,881-row cap.
 sql.exec("BEGIN");
 for(let i=0;i<2882;i++)addTraffic.run(2200,"malformed",-1,1,stamp(-3000+i),stamp(-400));
 addTraffic.run(2200,"malformed",999,1,stamp(-3100),stamp()); // outside legacy rank cap
 addTraffic.run(2200,"ether1",0,0,stamp(),stamp());
 addTraffic.run(2200,"aggregate",123,456,stamp(-1),stamp(-400));
 addTraffic.run(2200,"ether1",111,222,stamp(-86410),stamp()); // predecessor, not chart data
 sql.exec("COMMIT");
 const fullStart=queryStats.length,fullTime=performance.now(),full=await call("full","",dashboardStaff),legacyMs=performance.now()-fullTime,fullStats=queryStats.slice(fullStart);
 assert.equal(full.status,200);
 const summaryStart=queryStats.length,summaryTime=performance.now(),projected=await call("dashboard","",dashboardStaff),summaryMs=performance.now()-summaryTime,summaryStats=queryStats.slice(summaryStart);
 assert.equal(projected.status,200);assert.equal(projected.cache,"private, no-store");
 assert.deepEqual(pick(projected.body),pick(full.body),"Bounded view yields the same dashboard-visible observations, tie/zero/stale semantics and device rows");
 assert.deepEqual(projected.body.devices.map(d=>d.id),[1],"Foreign overlay and different POP never cross dashboard scope");
 assert.deepEqual(Object.keys(projected.body).sort(),["success","routers","devices","trafficSamples","pingSamples","telemetry"].sort());
 assert(projected.body.trafficSamples.length<=projected.body.routers.length*24+30);
 assert(projected.body.pingSamples.length<=7);
 assert(!summaryStats.some(x=>/network_ingest_device_map|network_router_link_state|network_router_link_events|LIMIT 100\)/.test(x.query)),"Unrendered map/event/history queries truly absent");
 const legacyBytes=Buffer.byteLength(JSON.stringify(full.body)),summaryBytes=Buffer.byteLength(JSON.stringify(projected.body));
 assert(summaryBytes<legacyBytes/10,"Payload saves more than 90% on this synthetic retained history");
 console.log("Dashboard bounded projection synthetic comparison",JSON.stringify({legacyBytes,summaryBytes,legacyQueries:fullStats.length,summaryQueries:summaryStats.length,legacyRows:fullStats.reduce((sum,x)=>sum+x.rows,0),summaryRows:summaryStats.reduce((sum,x)=>sum+x.rows,0),legacyMs,summaryMs}));
 // Large authorized scope over 25/50 must not repeat four sets of IDs or
 // silently truncate another router. The unchanged legacy response is not used.
 sql.exec("BEGIN");for(let id=212;id<256;id++)seedRouter(id,60);sql.exec("COMMIT");
 const manyStart=queryStats.length,many=await call("dashboard","",dashboardStaff),manyStats=queryStats.slice(manyStart);
 assert.equal(many.status,200);assert.equal(many.body.routers.length,58); // two old scoped +56 new
 assert(many.body.trafficSamples.some(s=>s.router_id===2255));
 assert(many.body.trafficSamples.length<=many.body.routers.length*24+30);
 assert(many.body.pingSamples.every(p=>p.router_id!==110&&p.router_id!==80));
 const boundedQueries=manyStats.filter(x=>x.query.includes("WITH scope AS MATERIALIZED")||x.query.includes("WITH targets(target_key)")||x.query.includes("SELECT router_id,uptime"));
 assert.equal(boundedQueries.length,6,"Two chunks each for three measured families");
 assert(boundedQueries.every(q=>q.args.length===1&&JSON.parse(q.args[0]).length<=50),"Maximum one bind, at most 50 router IDs in every observation query");
 const trafficPlan=sql.prepare("EXPLAIN QUERY PLAN "+boundedQueries.find(q=>q.query.includes("WITH scope AS MATERIALIZED")).query).all(...boundedQueries.find(q=>q.query.includes("WITH scope AS MATERIALIZED")).args).map(row=>row.detail);
 assert(trafficPlan.some(p=>p.includes("idx_network_traffic_samples_router_time")&&p.includes("router_id=?")));
 assert(trafficPlan.some(p=>p.includes("idx_network_traffic_samples_graph_history")&&p.includes("router_id=? AND interface_name=? AND source_timestamp>?")),"Rank lookup seeks only newer indexed timestamps");
 assert(trafficPlan.some(p=>p.includes("SEARCH a USING INTEGER PRIMARY KEY")));
 assert(!trafficPlan.some(p=>/^SCAN [axtnp](?: |$)/.test(p)),"No outer retained traffic history scan: "+JSON.stringify(trafficPlan));
 console.log("Dashboard synthetic large scope",JSON.stringify({routers:many.body.routers.length,queries:manyStats.length,rows:manyStats.reduce((sum,x)=>sum+x.rows,0),payload:Buffer.byteLength(JSON.stringify(many.body)),maxBind:Math.max(...manyStats.map(x=>x.args.length)),observationChunks:boundedQueries.length,trafficPlan}));
 // The receiver path uses existing authenticated read-only snapshot family,
 // at most 50 IDs per request, and discards a receiver row outside that chunk.
 const receiverEnv={...env,COLLECTOR_TELEMETRY_MODE:"receiver-v1",COLLECTOR_TELEMETRY_TENANT:tenant,COLLECTOR_TELEMETRY_ORIGIN:"https://receiver.fixture.invalid",COLLECTOR_TELEMETRY_READ_TOKEN:"r".repeat(32)};
 const receiverCalls=[],savedFetch=global.fetch;
 try{
  global.fetch=async(url,options)=>{
   const target=new URL(url),ids=target.searchParams.get("ids").split(",").map(Number);
   assert.equal(target.origin,"https://receiver.fixture.invalid");assert.equal(target.pathname,"/device-snapshots");assert.equal(target.searchParams.get("family"),"router_snapshot");
   assert.equal(options.headers.Authorization,"Bearer "+"r".repeat(32));assert(ids.length<=50);receiverCalls.push(ids);
   return Response.json({rows:[...ids.map(id=>({router_id:id,uptime:"2d",received_at:stamp(),identity:"not a dashboard field"})),{router_id:110,uptime:"foreign",received_at:stamp()}]});
  };
  const receiver=await call("dashboard","",dashboardStaff,receiverEnv);
  assert.equal(receiver.status,200);assert.equal(receiverCalls.length,2);
  assert.equal(receiver.body.telemetry.length,58);assert(receiver.body.telemetry.every(row=>row.uptime==="2d"&&!Object.hasOwn(row,"identity")&&row.router_id!==110));
 }finally{global.fetch=savedFetch;}
 const overBudget=Array.from({length:501},(_,i)=>({id:i+1,name:"Scope fixture",is_active:1,last_seen_at:stamp()}));
 const budgetStart=queryStats.length;
 await assert.rejects(summary.readDashboardNetworkProjection(env,overBudget,[],new Map()),error=>error instanceof Response&&error.status===503);
 assert.equal(queryStats.length,budgetStart,"Unsupported oversized scope fails closed, never returns a truncated count or starts observation queries");
 // Effective collector master/device OFF must suppress queries, not just hide
 // rendered data. Preserve observed heartbeat inventory independent of samples.
 sql.exec("INSERT INTO settings VALUES('network.collector.device.inventory.200','0')");
 const deviceOff=await call("dashboard","router_id=200",dashboardStaff);
 assert.deepEqual(deviceOff.body.trafficSamples,[]);assert.deepEqual(deviceOff.body.pingSamples,[]);assert.deepEqual(deviceOff.body.telemetry,[]);
 sql.exec("DELETE FROM settings WHERE key='network.collector.device.inventory.200'");
 sql.exec("INSERT INTO settings VALUES('network.collector.control.v1','{\"enabled\":false,\"primary_node_id\":null,\"backup_node_id\":null,\"failover_enabled\":false,\"offline_after_seconds\":180}')");
 const offStart=queryStats.length,masterOff=await call("dashboard","",dashboardStaff),offStats=queryStats.slice(offStart);
 assert.equal(masterOff.body.routers.length,58);
 for(const key of ["trafficSamples","pingSamples","telemetry"])assert.deepEqual(masterOff.body[key],[]);
 assert(!offStats.some(q=>/network_(traffic_samples|router_ping_samples|router_telemetry)/.test(q.query)),"OFF does not read the measured data at all");
 sql.exec("DELETE FROM settings WHERE key='network.collector.control.v1'");
 sql.exec("INSERT INTO settings VALUES('enterprise.owner_standalone.network_device_workspace','off')");
 assert.equal((await call("dashboard","",dashboardStaff)).status,403);
 sql.exec("DELETE FROM settings WHERE key='enterprise.owner_standalone.network_device_workspace'");
 console.log("PASS Phase2 network queries: actual SQLite/Worker live/history/summary/hourly scoping, inventory-vs-telemetry ID collision, tenant and Branch/POP denial, invalid selections, configured/disabled/edited ping evidence, indexed per-target latest reads across 40,000 retained samples, bounded measured history/zero rates, collection OFF, six open defaults and preserved explicit OFF.");
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>sql.close());
