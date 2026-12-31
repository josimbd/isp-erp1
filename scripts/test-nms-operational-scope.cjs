const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const { DatabaseSync } = require('node:sqlite');
let actor, collectorRows=[], collectorCalls=[], fiberOn=true;
const auth={getStaffSession:async()=>actor, hasPermission:(s,p)=>s.permissions.includes(p), isSameOrigin:()=>true};
const modules=new Map();
function compile(path) {
 if(modules.has(path))return modules.get(path).exports;
 const m={exports:{}};modules.set(path,m);
 new Function('require','module','exports',ts.transpileModule(fs.readFileSync(path,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(name=>{
  if(name.endsWith('/auth.server'))return auth;
  if(name.endsWith('/collector-profiles.server'))return {canManageCollector:()=>false};
  if(name.endsWith('/module-access.server'))return {moduleAccess:async()=>({has:key=>key!=='fiber'||fiberOn})};
  if(name.endsWith('/hardware-permissions.server'))return compile('app/lib/hardware-permissions.server.ts');
  if(name.endsWith('/hardware-permissions'))return compile('app/lib/hardware-permissions.ts');
  if(name.endsWith('/collector-telemetry.server'))return {readNmsSampleAlerts:async(_env,devices,rules)=>{collectorCalls.push({devices,rules});return collectorRows},readCollectorOnuMatches:async()=>[]};
  return {};
 },m,m.exports);
 return m.exports;
}
const sq=new DatabaseSync(':memory:');
sq.exec(`
 PRAGMA foreign_keys=ON;
 CREATE TABLE staff(id INTEGER PRIMARY KEY, name TEXT);
 CREATE TABLE branches(id INTEGER PRIMARY KEY);
 CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER);
 CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT);
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT);
 CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER,UNIQUE(role_id,permission_id));
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE staff_direct_pop_scopes(id INTEGER PRIMARY KEY,staff_id INTEGER,pop_id INTEGER);
 CREATE VIEW enterprise_staff_scopes AS SELECT rowid id,staff_id,branch_id,pop_id FROM staff_branch_scopes UNION ALL SELECT -id,staff_id,NULL,pop_id FROM staff_direct_pop_scopes;
 CREATE TABLE scope_hardware_permissions(scope TEXT PRIMARY KEY,grants_json TEXT);
 CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name TEXT,type TEXT,device_type TEXT,brand TEXT,model TEXT,vendor TEXT,management_host TEXT,management_port INTEGER,firmware_version TEXT,mikrotik_router_id INTEGER,ip_address TEXT,status TEXT,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE device_locations(device_id INTEGER,latitude REAL,longitude REAL);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code TEXT,name TEXT,username TEXT,archived_at TEXT,package_id INTEGER,mikrotik_router_id INTEGER,protocol_type TEXT);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
 CREATE TABLE network_device_router_links(device_id INTEGER,router_id INTEGER,removed_at TEXT);
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);
 CREATE TABLE fiber_routes(id INTEGER PRIMARY KEY,name TEXT,from_device_id INTEGER,to_device_id INTEGER,core_count INTEGER,path_coordinates TEXT,color TEXT,cable_length_m INTEGER,status TEXT);
 INSERT INTO staff VALUES(1,'Head'),(2,'Staff'),(3,'Scoped admin'),(4,'Direct POP'),(5,'Unassigned');
 INSERT INTO branches VALUES(1),(2);
 INSERT INTO pops VALUES(11,1),(12,1),(21,2),(31,NULL);
 INSERT INTO staff_branch_scopes VALUES(2,1,11),(3,1,11),(2,1,12);
 INSERT INTO staff_direct_pop_scopes VALUES(1,4,31);
 INSERT INTO scope_hardware_permissions VALUES('pop:11','["olt.view","olt.edit"]'),('pop:12','["switch.view"]');
 INSERT INTO network_devices(id,name,type,device_type,management_host,management_port,firmware_version,ip_address,status,branch_id,pop_id) VALUES
 (10,'Visible OLT','olt','olt','fixture-management-host',1234,'firmware-fixture','192.0.2.10','online',1,11),
 (20,'Foreign OLT','olt','olt','foreign-host',1234,NULL,'192.0.2.20','online',2,21),
 (30,'Direct OLT','olt','olt','direct-host',1234,NULL,'192.0.2.30','online',NULL,31),
 (40,'Forbidden hardware OLT','olt','olt','forbidden-host',1234,NULL,'192.0.2.40','online',1,12),
 (60,'Visible second OLT','olt','olt','second-host',1234,NULL,'192.0.2.60','online',1,11),
 (70,'Direct second OLT','olt','olt','direct-second-host',1234,NULL,'192.0.2.70','online',NULL,31),
 (50,'Deleted OLT','olt','olt','deleted-host',1234,NULL,'192.0.2.50','online',1,11);
`);
sq.exec(fs.readFileSync('migrations/0144_nms_runtime_schema.sql','utf8'));
sq.exec("ALTER TABLE nms_onu_pppoe_mappings ADD COLUMN router_bridge_interface TEXT; ALTER TABLE nms_onu_pppoe_mappings ADD COLUMN router_vlan_id INTEGER");
sq.exec(`
 INSERT INTO nms_device_settings(device_id,connection_mode,snmp_version,snmp_credential_ciphertext) VALUES(10,'wireguard_snmp','v3','fixture-never-expose-ciphertext');
 INSERT INTO nms_agent_registrations(router_device_id,token_hash,agent_name,last_error,last_seen_at) VALUES(10,'fixture-agent-hash','fixture-agent-name','fixture-agent-secret-error','2026-12-28 01:00:00');
 INSERT INTO nms_olt_onus(id,olt_device_id,pon_port_key,onu_key,status,rx_power_dbm) VALUES(1,10,'PON-1','ONU-1','online',-20);
 INSERT INTO nms_olt_onu_previous_snapshots(onu_id,snapshot_at,snapshot_json) VALUES(1,'2026-12-28 01:00:00','{"status":"online","rx_power_dbm":-21,"token":"fixture-snapshot-secret","description":{"unexpected":"fixture-nested-secret"}}');
 INSERT INTO nms_splitters(id,branch_id,pop_id,parent_olt_device_id,parent_pon_key,name,split_ratio) VALUES
 (101,1,11,10,'PON-1','Visible root','1:2'),(102,2,21,20,'PON-1','Foreign root','1:2'),
 (103,NULL,31,30,'PON-1','Direct root','1:2'),(104,1,12,40,'PON-1','Forbidden root','1:2');
 INSERT INTO nms_splitters(id,branch_id,pop_id,parent_splitter_id,name,split_ratio) VALUES
 (105,1,11,101,'Visible leaf','1:2'),(106,NULL,31,103,'Direct leaf','1:2'),(107,1,11,102,'Mismatched child','1:2');
 INSERT INTO fiber_routes(id,name,from_device_id,to_device_id,core_count,path_coordinates,status) VALUES
 (1,'Visible route',10,60,8,'[]','active'),(2,'Foreign route',20,40,8,'[]','active'),
 (3,'Mixed scope route',10,20,8,'[]','active'),(4,'Direct route',30,70,8,'[]','active'),
 (5,'Hardware denied route',10,40,8,'[]','active');
 INSERT INTO nms_alert_rules(id,branch_id,pop_id,rule_type) VALUES(1,1,11,'device_down'),(2,2,21,'onu_power'),(3,NULL,31,'onu_power');
 INSERT INTO nms_alert_events(id,rule_id,device_id,entity_kind,entity_key,severity,message) VALUES
 (1,1,10,'interface','fixture-entity-secret','critical','fixture-alert-private-diagnostic'),
 (2,2,20,'onu','foreign-onu','critical','foreign-private-diagnostic'),
 (3,NULL,NULL,'collector_host','fixture-global-key','critical','fixture-global-diagnostic'),
 (4,1,50,'interface','fixture-deleted-key','critical','fixture-deleted-diagnostic'),
 (5,3,30,'onu','fixture-direct-key','warning','fixture-direct-diagnostic'),
 (6,1,40,'interface','forbidden-key','warning','fixture-forbidden-diagnostic'),
 (7,NULL,10,'support_pon','PON-1','critical','fixture-pon-private-diagnostic');
 DELETE FROM network_devices WHERE id=50;
 INSERT INTO nms_audit_logs(actor_staff_id,action,entity_type,entity_id,after_json) VALUES(1,'fixture-head','network_devices','20','{"host":"fixture-head-audit-private"}'),(2,'fixture-own','network_devices','10','{"host":"fixture-own-audit-private"}');
`);
const db={prepare(sql){let args=[];const q=sq.prepare(sql);return {bind(...v){args=v;return this;},async first(){return q.get(...args)??null;},async all(){return {results:q.all(...args)}}}}};
const route=compile('app/routes/api.nms.tsx');
const request=(query='',collector=false)=>route.loader({request:new Request('https://erp.example.invalid/api/nms'+query),context:{cloudflare:{env:{DB:db,...(collector?{COLLECTOR_TELEMETRY_MODE:'1'}:{})}}}});
const get=async(query='',collector=false)=>{const res=await request(query,collector);assert.equal(res.status,200,await res.clone().text());return res.json();};
function role(staffId,role,permissions=['network.nms.view']){actor={staffId,role,permissions};}
(async()=>{
 actor=null;assert.equal((await request()).status,401);
 role(2,'staff',[]);assert.equal((await request()).status,403);
 role(2,'staff');let v=await get();
 assert.deepEqual(v.devices.map(d=>d.id),[10,60]);
 assert.deepEqual(v.fiberRoutes.map(r=>r.id),[1]);
 assert.deepEqual(v.splitters.map(r=>r.id).sort(),[101,105]);
 assert.equal(v.alerts.length,2);
 assert.equal(v.alerts.find(a=>a.id===1).message,'Device connection alert','Operational alert must not expose arbitrary raw diagnostics');
 assert.equal(v.alerts.find(a=>a.id===7).entity_key,'PON-1','GIS PON outage key retained');
 assert.equal(v.alerts.find(a=>a.id===7).message,'PON connection alert');
 assert.equal(v.devices[0].management_host,undefined);
 assert.equal(v.devices[0].management_port,undefined);
 assert.equal(v.devices[0].connection_mode,undefined);
 assert.equal(v.agents.length,1,'Agent count stays accurate');
 assert.equal(v.agents[0].agent_name,undefined);
 assert.equal(v.agents[0].last_error,undefined);
 assert.equal(v.onus[0].olt_ip_address,undefined);
 assert.deepEqual(JSON.parse(v.onus[0].previous_snapshot),{status:'online',rx_power_dbm:-21});
 assert.deepEqual(v.auditLogs,[]);
 const forbidden=['fixture-alert-private-diagnostic','fixture-entity-secret','fixture-global','fixture-deleted','foreign-private','fixture-forbidden','fixture-pon-private','fixture-management-host','fixture-agent-name','fixture-agent-secret-error','fixture-snapshot-secret','fixture-nested-secret','fixture-never-expose-ciphertext','fixture-agent-hash'];
 for(const secret of forbidden)assert.ok(!JSON.stringify(v).includes(secret),secret);
 role(3,'admin');v=await get();assert.deepEqual(v.alerts.map(a=>a.id).sort(),[1,7]);assert.deepEqual(v.fiberRoutes.map(r=>r.id),[1]);assert.deepEqual(v.splitters.map(r=>r.id).sort(),[101,105]);assert.equal(v.devices[0].management_host,'fixture-management-host');
 assert.equal(v.alerts.find(a=>a.id===1).message,'fixture-alert-private-diagnostic');
 assert.equal(v.agents[0].agent_name,'fixture-agent-name');
 assert.ok(!JSON.stringify(v).includes('fixture-global'));
 role(4,'staff');v=await get();assert.deepEqual(v.devices.map(d=>d.id),[30,70]);assert.deepEqual(v.fiberRoutes.map(r=>r.id),[4]);assert.deepEqual(v.splitters.map(r=>r.id).sort(),[103,106]);assert.deepEqual(v.alerts.map(a=>a.id),[5]);
 role(5,'staff');v=await get();assert.deepEqual(v.devices,[]);assert.deepEqual(v.alerts,[]);
 role(2,'staff',['network.nms.view','network.nms.alerts.manage']);v=await get();assert.equal(v.alerts.find(a=>a.id===1).message,'fixture-alert-private-diagnostic');assert.equal(v.devices[0].management_host,undefined);assert.equal(v.agents[0].last_error,undefined);
 role(2,'staff',['network.nms.view','network.nms.audit.view']);v=await get();assert.equal(v.auditLogs.length,1);assert.ok(!JSON.stringify(v).includes('fixture-head-audit-private'));assert.ok(!JSON.stringify(v).includes('fixture-own-audit-private'));
 role(1,'admin');v=await get();assert.equal(v.alerts.length,7);assert.ok(v.alerts.some(a=>a.message==='fixture-deleted-diagnostic'));assert.equal(v.agents[0].last_error,'fixture-agent-secret-error');
 assert.ok(!JSON.stringify(v).includes('fixture-snapshot-secret'));assert.ok(!JSON.stringify(v).includes('fixture-nested-secret'));
 v=await get('?view=operations');assert.equal(v.alerts.length,7);assert.ok(!JSON.stringify(v).includes('fixture-global-diagnostic'));assert.ok(!JSON.stringify(v).includes('fixture-management-host'));assert.deepEqual(v.auditLogs,[]);
 collectorRows=[
 {id:100,device_id:10,entity_kind:'onu',entity_key:'fixture-collector-key',severity:'critical',message:'fixture-collector-raw',detected_at:'2026-12-28T01:00:00Z',resolved_at:null,delivery_status:'sent',token:'fixture-collector-unknown'},
 {id:101,device_id:20,entity_kind:'onu',entity_key:'foreign-collector',severity:'critical',message:'foreign-collector',detected_at:'2026-12-28T01:00:00Z',resolved_at:null},
 {id:102,device_id:10,entity_kind:'untrusted-kind-token',entity_key:'fixture-unknown-key',severity:'critical',message:'fixture-unknown-raw',detected_at:'2026-12-28T01:00:00Z',resolved_at:null},
 {id:103,device_id:10,entity_kind:'onu',severity:'critical',message:'malformed collector',detected_at:{token:'fixture-date-secret'},resolved_at:null},
 ];
 role(2,'staff');v=await get('',true);
 assert.deepEqual(collectorCalls.at(-1).devices,[10,60]);assert.deepEqual(collectorCalls.at(-1).rules,[1]);assert.deepEqual(v.alerts.map(a=>a.id),[100,102]);assert.equal(v.alerts[0].message,'ONU optical power alert');assert.equal(v.alerts[1].message,'Network alert');
 assert.equal(v.alerts[0].delivery_status,undefined);
 for(const bad of ['fixture-collector-key','fixture-collector-raw','fixture-collector-unknown','foreign-collector','fixture-unknown-raw','fixture-unknown-key','untrusted-kind-token'])assert.ok(!JSON.stringify(v).includes(bad),bad);
 role(2,'staff',['network.nms.view','network.nms.alerts.manage']);v=await get('',true);
 assert.equal(v.alerts[0].message,'fixture-collector-raw');assert.equal(v.alerts[0].delivery_status,'sent');assert.ok(!JSON.stringify(v).includes('fixture-collector-unknown'));
 // The Fiber module is separate from monitoring: off removes splitters and cable routes, and their direct API calls.
 role(1,'admin',['network.nms.view','network.nms.topology.manage']);v=await get();
 assert.equal(v.permissions.fiber,true);assert.ok(v.splitters.length&&v.fiberRoutes.length);
 fiberOn=false;v=await get();
 assert.equal(v.permissions.fiber,false);assert.deepEqual([v.splitters,v.fiberRoutes],[[],[]]);assert.ok(v.devices.length&&v.onus.length);
 assert.equal((await request('?view=fiber_gis')).status,403);
 for(const operation of ['gis_save','create_splitter','delete_splitter','save_fiber_route','save_onu_path']){
  const denied=await route.action({request:new Request('https://erp.example.invalid/api/nms',{method:'POST',body:JSON.stringify({operation})}),context:{cloudflare:{env:{DB:db}}}});
  assert.equal(denied.status,403,operation);assert.match((await denied.json()).error,/Fiber management is off/);
 }
 fiberOn=true;
 console.log('PASS: actual NMS loader tenant D1 and current hardware scopes, operational/technical DTOs, deleted/global history, safe ONU snapshot and collector projection');
 sq.close();
})().catch(e=>{console.error(e);process.exitCode=1});
