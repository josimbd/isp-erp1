// Exercise production modules against SQLite and synthetic RouterOS REST responses.
const assert=require("node:assert/strict");
const {DatabaseSync}=require("node:sqlite");
const {readFileSync}=require("node:fs");
const ts=require("typescript");
require.extensions[".ts"]=(module,filename)=>module._compile(ts.transpileModule(readFileSync(filename,"utf8"),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,filename);
const {agentOnline,modesFor,dispatchPppoe,probeModes,endpointUrl,exposedModes,withCustomerDispatch}=require("../app/lib/mikrotik-cascade.server.ts");
const {recordBridgeObservations}=require("../app/lib/onu-bridge.server.ts");
const {parseUniversalOltOpticalPower:parse}=require("../app/lib/universal-olt-optical-parser.ts");
const {encryptRouterPassword}=require("../app/lib/mikrotik-credentials.server.ts");
const {encryptPppoeSecret}=require("../app/lib/pppoe-secret.server.ts");
const {buildMikrotikRouterAgentInstaller}=require("../app/lib/mikrotik-router-agent-installer.ts");
const sql=new DatabaseSync(":memory:");
const db={prepare(query){
  const stmt=sql.prepare(query);let args=[];
  return {bind(...values){args=values;return this},all(){return {results:stmt.all(...args)}},first(key){const row=stmt.get(...args);return key?row?.[key]??null:row},
    run(){return {meta:{changes:stmt.run(...args).changes}}}};
},batch(stmts){sql.exec("BEGIN");try{const out=stmts.map(s=>s.run());sql.exec("COMMIT");return out;}catch(e){sql.exec("ROLLBACK");throw e;}}};
async function main(){
  sql.exec(`CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id,pop_id,is_active);
    CREATE TABLE network_devices(id INTEGER PRIMARY KEY,branch_id,pop_id,status);
    CREATE TABLE customers(id INTEGER PRIMARY KEY,username,protocol_type,archived_at,mikrotik_router_id,package_id);
    CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id);
    CREATE TABLE network_device_router_links(router_id,device_id,removed_at);
    CREATE TABLE nms_olt_onus(id INTEGER PRIMARY KEY,olt_device_id,learned_mac);
    CREATE TABLE nms_onu_pppoe_mappings(onu_id INTEGER PRIMARY KEY,customer_id,pppoe_username,caller_id_mac,confidence,last_confirmed_at);
    INSERT INTO erp_mikrotik_routers VALUES(1,2,3,1);
    INSERT INTO network_devices VALUES(8,2,3,'online'),(9,4,3,'online');
    INSERT INTO network_device_router_links VALUES(1,8,NULL),(1,9,NULL);
    INSERT INTO customers VALUES(11,'sample','pppoe',NULL,1,NULL),(12,'second','pppoe',NULL,1,NULL);
    INSERT INTO nms_olt_onus VALUES(1,8,'02:00:00:00:00:10'),(2,9,'02:00:00:00:00:10');`);
  for(const f of ["0155_network_device_pon_port_count","0156_mikrotik_pppoe_bridge_observations","0157_mikrotik_connection_mode_health","0158_nms_onu_router_port_evidence"])
    sql.exec(readFileSync("migrations/"+f+".sql","utf8"));
  const sample={pppoe_username:"sample",caller_id_mac:"02:00:00:00:00:10",bridge_interface:"ether2",vlan_id:"40"};
  assert.equal(await recordBridgeObservations(db,1,[sample,sample]),1);
  assert.equal(sql.prepare("SELECT router_vlan_id FROM nms_onu_pppoe_mappings WHERE onu_id=1").get().router_vlan_id,40);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM nms_onu_pppoe_mappings").get().n,1);
  sql.exec("UPDATE nms_onu_pppoe_mappings SET confidence='manual',customer_id=12,router_vlan_id=8");
  await recordBridgeObservations(db,1,[{...sample,vlan_id:"9"}]);
  assert.equal(sql.prepare("SELECT router_vlan_id FROM nms_onu_pppoe_mappings").get().router_vlan_id,8);
  sql.exec("DELETE FROM nms_onu_pppoe_mappings");
  await recordBridgeObservations(db,1,[{...sample,pppoe_username:"second"}]);
  assert.equal(sql.prepare("SELECT count(*) AS n FROM nms_onu_pppoe_mappings").get().n,0);
  assert.deepEqual(parse("0200.0000.0010 RX -27 dBm\n02-00-00-00-00-12 TX -2 dBm RX -27.01 dBm\n02:00:00:00:00:14 -30.0 dBm\n02:00:00:00:00:15 TX -30 dBm").map(r=>r.status),["online","high_loss_warning","fiber_los"]);
  assert.equal(parse("MAC  TX  RX\n0200.0000.0010  -2.3  -31.0")[0].rx_power_dbm,-31);
  const authPath=require.resolve("../app/lib/auth.server.ts");
  let permission="network.olt.manage";
  require.cache[authPath]={exports:{getStaffSession:async()=>({role:"staff",staffId:5}),
    hasPermission:(_,key)=>key===permission,isSameOrigin:()=>true}};
  require.extensions[".tsx"]=require.extensions[".ts"];
  const {action:importPower}=require("../app/routes/api.universal-olt.tsx");
  sql.exec("ALTER TABLE network_devices ADD COLUMN type TEXT; ALTER TABLE network_devices ADD COLUMN device_type TEXT DEFAULT 'olt'; ALTER TABLE nms_olt_onus ADD COLUMN rx_power_dbm REAL; CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id); INSERT INTO staff_branch_scopes VALUES(5,2,3); CREATE VIEW enterprise_staff_scopes AS SELECT * FROM staff_branch_scopes; CREATE TABLE scope_hardware_permissions(scope PRIMARY KEY,grants_json);");
  const save=(id,raw)=>importPower({request:new Request("https://erp.example/api/universal-olt?action=parse_olt_power",{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({apply:true,olt_device_id:id,raw_output:raw})}),context:{cloudflare:{env:{DB:db}}}});
  const reading="0200.0000.0010 RX -30 dBm";
  assert.equal((await (await save(8,reading)).json()).updated,1);
  assert.equal((await save(9,reading)).status,403);
  assert.equal((await (await save(8,reading+"\\n0200.0000.0010 RX -19 dBm")).json()).updated,0);
  assert.equal(sql.prepare("SELECT rx_power_dbm FROM nms_olt_onus WHERE id=1").get().rx_power_dbm,-30);
  permission="network.olt.view";
  assert.equal((await save(8,reading)).status,403);
  const now=Date.now();assert.ok(agentOnline(new Date(now-45000).toISOString(),now));
  assert.ok(!agentOnline(new Date(now-45001).toISOString(),now));assert.equal(endpointUrl("http://router.example/rest"),null);
  const key="12".repeat(32);
  const cipher=await encryptRouterPassword("test-only",key);
  sql.exec(`ALTER TABLE erp_mikrotik_routers ADD COLUMN name TEXT DEFAULT 'fixture';
    ALTER TABLE erp_mikrotik_routers ADD COLUMN host TEXT DEFAULT 'direct.example';
    ALTER TABLE erp_mikrotik_routers ADD COLUMN username TEXT DEFAULT 'fixture';
    ALTER TABLE erp_mikrotik_routers ADD COLUMN password_ciphertext TEXT;
    ALTER TABLE erp_mikrotik_routers ADD COLUMN connection_mode TEXT DEFAULT 'router_agent';
    ALTER TABLE erp_mikrotik_routers ADD COLUMN timeout_seconds INTEGER DEFAULT 10;
    CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
    INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
    CREATE TABLE mikrotik_managed_routers(tenant_id TEXT,router_id INTEGER,created_operation TEXT);
    CREATE TABLE mikrotik_sync_policy(tenant_id TEXT,router_id INTEGER,config_json TEXT);
    CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER,is_active INTEGER,last_seen_at TEXT);
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);`);
  sql.prepare("UPDATE erp_mikrotik_routers SET password_ciphertext=? WHERE id=1").run(cipher);
  for (const [mode,priority,endpoint] of [["direct_rest",1,"https://direct.example/rest"],["tunnel_rest",2,"https://tunnel.example/rest"],["outbound_agent",3,null]])
    sql.prepare("INSERT INTO mikrotik_router_connection_modes(router_id,mode_key,enabled,priority,endpoint_url,rest_username,rest_ciphertext) VALUES(1,?,1,?,?,?,?)").run(mode,priority,endpoint,"fixture",cipher);
  const env={DB:db,PAYMENT_POLICY_MODE:"owner_standalone",NID_ENCRYPTION_KEY:key,PPPOE_ENCRYPTION_KEY:Buffer.alloc(32,9).toString("base64")};
  const router={id:1,host:"direct.example",username:"fixture",password_ciphertext:cipher,connection_mode:"router_agent",agent_last_seen:new Date().toISOString()};
  const visited=[];let secret=null,queued=0;
  global.fetch=async(url,options)=>{
    const u=new URL(url);visited.push(u.hostname);
    if(u.hostname==="direct.example")throw Error("unavailable");
    if(u.pathname.endsWith("/system/resource"))return Response.json([{version:"7.24.5","board-name":"CHR"}]);
    if(u.pathname.endsWith("/system/identity"))return Response.json([{name:"fixture"}]);
    if(u.pathname.endsWith("/system/routerboard"))return Response.json([]);
    if(u.pathname.endsWith("/system/license"))return Response.json([{"system-id":"CASCADE-CHR"}]);
    if(options.method==="PUT"){assert.equal(JSON.parse(options.body).password,"subscriber-fixture");secret={...JSON.parse(options.body),".id":"*A"};}
    if(options.method==="PATCH")secret={...secret,...JSON.parse(options.body)};
    if(u.pathname.endsWith("/ppp/active"))return Response.json([]);
    return Response.json(options.method==="GET"?(secret?[secret]:[]):secret);
  };
  const rows=await modesFor(db,1);
  await probeModes(env,router,rows,5);
  assert.equal(exposedModes(await modesFor(db,1),router).filter(m=>m.is_active_route).length,0);
  const subject={customerId:11,username:"sample",enabled:true,create:true,profile:"sample-plan",ciphertext:await encryptPppoeSecret("subscriber-fixture",env.PPPOE_ENCRYPTION_KEY)};
  const queue=async()=>{queued++;return true;};
  assert.equal(await dispatchPppoe(env,router,rows,subject,queue),"applied");
  assert.equal((await modesFor(db,1)).find(m=>m.is_active_route).mode_key,"tunnel_rest");
  assert.equal(queued,0);
  assert.equal(await dispatchPppoe(env,router,rows,{...subject,create:false,enabled:false},queue),"applied");assert.equal(secret.disabled,"true");
  rows.find(m=>m.mode_key==="outbound_agent").priority=0;
  const before=visited.length;assert.equal(await dispatchPppoe(env,router,rows,subject,queue),"queued");assert.equal(visited.length,before);
  router.agent_last_seen="2000-01-01 00:00:00";
  assert.equal(await dispatchPppoe(env,router,rows,subject,queue),"applied");assert.equal(queued,1);
  await withCustomerDispatch(db,11,async()=>{assert.equal((await withCustomerDispatch(db,11,async()=>assert.fail())).status,409);return new Response();});
  // Production's partial unique index includes claimed as well as pending.
  // Exercise the actual maintenance dispatch path; no real router is contacted.
  sql.exec(`CREATE TABLE router_maintenance_policies(router_id INTEGER,tenant_id TEXT,paused INTEGER,revision INTEGER,outage_delay_minutes INTEGER);
    INSERT INTO router_maintenance_policies VALUES(1,'owner_standalone',1,1,0);
    CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY AUTOINCREMENT,router_id INTEGER NOT NULL,customer_id INTEGER NOT NULL,
      operation TEXT NOT NULL DEFAULT 'sync',force_password INTEGER NOT NULL DEFAULT 0,status TEXT NOT NULL DEFAULT 'pending',
      requested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,claimed_at TEXT,completed_at TEXT,attempt_count INTEGER NOT NULL DEFAULT 0,last_error TEXT);
    CREATE UNIQUE INDEX idx_mikrotik_agent_one_open_command ON mikrotik_agent_commands(router_id,customer_id) WHERE status IN ('pending','claimed');
    INSERT INTO mikrotik_agent_commands(id,router_id,customer_id,status,force_password,claimed_at,attempt_count)
      VALUES(101,1,11,'claimed',1,'2026-01-01 00:00:00',3),
      (102,1,12,'pending',0,NULL,0);`);
  const commands=()=>sql.prepare("SELECT * FROM mikrotik_agent_commands ORDER BY id").all();
  const preserved=commands();
  const beforeMaintenance=visited.length;
  const beforeQueue=queued;
  assert.equal(await dispatchPppoe(env,router,rows,subject,queue),"queued","Claimed command is not overwritten or duplicated");
  assert.equal(await dispatchPppoe(env,router,rows,{...subject,customerId:12,username:"second"},queue),"queued","Pending command remains canonical");
  assert.deepEqual(commands(),preserved);
  assert.equal(await dispatchPppoe(env,router,rows.filter(m=>m.mode_key!=="outbound_agent"),subject,queue),"failed","Disabled Agent remains disabled during maintenance");
  assert.deepEqual(commands(),preserved);
  sql.exec("UPDATE mikrotik_agent_commands SET status='completed' WHERE id=101; UPDATE mikrotik_agent_commands SET status='failed' WHERE id=102");
  const history=commands();
  assert.equal(await dispatchPppoe(env,router,rows,subject,queue),"queued");
  assert.equal(await dispatchPppoe(env,router,rows,{...subject,customerId:12,username:"second"},queue),"queued");
  assert.equal(await dispatchPppoe(env,router,rows,subject,queue),"queued");
  assert.deepEqual(commands().slice(0,2),history,"Historical command evidence remains intact");
  assert.equal(commands().filter(x=>x.status==="pending").length,2,"One new pending command per customer, never a duplicate");
  assert.equal(visited.length,beforeMaintenance,"Maintenance queue never contacts real transport");
  assert.equal(queued,beforeQueue,"Maintenance uses existing durable queue only");
  sql.exec("UPDATE router_maintenance_policies SET paused=0");
  const installer=buildMikrotikRouterAgentInstaller("josmt_"+"a".repeat(64),"https://erp.example",22,"both",undefined,1);
  const monitor=buildMikrotikRouterAgentInstaller("josmt_"+"a".repeat(64),"https://erp.example",22,"monitor",undefined,1);
  const pppoe=buildMikrotikRouterAgentInstaller("josmt_"+"a".repeat(64),"https://erp.example",22,"pppoe",undefined,1);
  const agent=pppoe.slice(pppoe.indexOf(':local scriptName "jos-erp-router-agent"'));
  assert.ok(installer.includes("jbdBridgeOffset") && !agent.includes("jbdBridgeOffset"));
  const canonicalStart=pppoe.indexOf('\n\n{\n  :local scriptName "jos-erp-router-agent";');
  assert.ok(canonicalStart>0,"Duplicate-writer preflight precedes all canonical installer mutations");
  const preflight=pppoe.slice(0,canonicalStart);
  assert.ok(installer.startsWith(preflight+"\n\n"));
  assert.ok(installer.includes(':local newSource $josPreparedMonitorSource;')&&installer.includes(':local newSource $josPreparedControlSource;'));
  assert.equal((installer.match(/:local josPrepared(?:Monitor|Control)Source \(/g)||[]).length,2,"Both sources are prepared once before the shared preflight");
  for(const part of [monitor,pppoe]){
    assert.equal(part.split(":local newSource (").length,2);
    const chunks=part.split(":local newSource (")[1].split(");\n  :local checkedProgram")[0];
    const decoded=chunks.split(" . "+String.fromCharCode(92,10)+"    ").map(l=>JSON.parse(l.replaceAll(String.fromCharCode(92)+"$","$"))).join("");
    assert.ok(decoded.includes(':local token "josmt_') && decoded.includes("check-certificate=yes"));
    assert.equal(part.split("source=$newSource").length,3);
  }
  assert.ok(monitor.includes("/ip neighbor print") && !pppoe.includes("/ip neighbor print"));
  assert.ok(agent.includes("interval=15s") && agent.includes("/ack"));
  console.log("PASS migrations, scoped ONU correlation, conflicts, manual mapping, RX thresholds, heartbeat, priority, create, toggle, active path, locking and two-script installer");
}
main().catch(async e=>{console.error(e instanceof Response?await e.text():e);process.exitCode=1});
