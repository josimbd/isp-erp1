const assert=require('node:assert/strict');
const fs=require('node:fs');
const {DatabaseSync}=require('node:sqlite');
const ts=require('typescript');
const Module=require('node:module'),path=require('node:path'),loadModule=Module._load;
Module._load=function(name,parent,isMain){
 if(name.endsWith('.py?raw')||name.endsWith('.ps1?raw'))return fs.readFileSync(path.resolve(path.dirname(parent.filename),name.slice(0,-4)),'utf8');
 return loadModule.call(this,name,parent,isMain);
};
require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText,f);
const {mutate}=require('../app/lib/olt-switch-commands.server.ts');
const {collector}=require('../app/lib/olt-switch-collector.server.ts');
const {snmpTestWaitSeconds,probeDefaults,snmpAccessKey}=require('../app/lib/olt-switch.ts');
const {collectorControlKey,collectorControlDefaults,collectorDevicePrefix,collectorPolicyRevisionKey,collectionDeviceSql,readCollectorControl,collectionKinds}=require('../app/lib/collector-policy.server.ts');
const {ownDevice,inspect}=require('../app/lib/olt-switch-inventory.server.ts');
function fixture(){
const raw=new DatabaseSync(':memory:');
raw.exec(fs.readFileSync('migrations/2026-12-22-worker-reliability.sql','utf8'));
const db={prepare(q){const st=raw.prepare(q);let params=[];return {bind(...p){params=p;return this},first(k){const r=st.get(...params);return k?r?.[k]??null:r??null},all(){return {results:st.all(...params)}},run(){return {meta:{changes:Number(st.run(...params).changes)}}},batchRun(){if(st.columns().length)return {success:true,...this.all(),meta:{changes:0}};return {success:true,...this.run(),results:[]}}}},async batch(items){raw.exec('BEGIN');try{const out=items.map(i=>i.batchRun());raw.exec('COMMIT');return out}catch(e){raw.exec('ROLLBACK');throw e}}};
raw.exec("CREATE TABLE reseller_wallet_installation(singleton,tenant_id);INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');CREATE TABLE erp_mikrotik_routers(id,name,host);INSERT INTO erp_mikrotik_routers VALUES(12,'protected','protected.invalid');CREATE TABLE customers(id,name,pppoe_username,username,mac_address,branch_id,pop_id);INSERT INTO customers VALUES(1,'permitted','user',NULL,NULL,NULL,NULL),(2,'outside','user',NULL,NULL,8,9);");
const migrate=fs.readFileSync('migrations/0035_olt_switch_management.sql','utf8');
raw.exec(migrate);raw.exec(migrate);raw.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)");
const env={DB:db,PAYMENT_POLICY_MODE:'owner_standalone',NID_ENCRYPTION_KEY:'bc'.repeat(32)},s={tenant:'owner_standalone',access:{head:true},grant:()=>true,disabled:[],actor:{staffId:1,role:'admin',permissions:['*']}};
return {raw,db,env,s};
}
const {raw,db,env,s}=fixture();
const profile={'health.description':{oid:'1.3.6.1.2.1.1.1.0'},'health.uptime':{oid:'1.3.6.1.2.1.1.3.0'},'onu.admin':{oid:'1.3.6.1.4.1.99.2',values:{1:'up',2:'down'}}};
const input={name:'Fixture',host:'fixture.invalid',device_category:'OLT',snmp_version:'2c',snmp_port:5161,polling_interval_sec:40,snmp_ro_enabled:true,snmp_rw_enabled:false,ro_credential:'fixture-read',profile};
const status=n=>e=>e instanceof Response&&e.status===n;
async function testOracleIntegration(){
 const {raw,db,env,s}=fixture();
 try{
 const {id}=await mutate(env,s,undefined,'save',input);
 // The permanent Oracle host reuses the saved read credential. All targets here are synthetic.
 raw.exec("CREATE TABLE network_devices(id,status,branch_id,pop_id); CREATE TABLE network_workspace_devices(device_id,tenant_id,config_json); CREATE TABLE nms_audit_logs(actor_staff_id,action,entity_type,entity_id,after_json)");
 const {configureInspector,inspectorStatus,activeInspectorCount}=require("../app/lib/oracle-inspector.server.ts");
 const {oracleRouterMachine,oracleSyncAdmin,collectorBootstrap}=require("../app/lib/nms-snmp-secret.server.ts");
 const {canOperateCollector}=require("../app/lib/collector-profiles.server.ts");
 const isp={...env,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"fixture-isp",PAYMENT_POLICY_DB:{}};
 raw.exec("CREATE TABLE tenant_installation_state(tenant_id); INSERT INTO tenant_installation_state VALUES('fixture-isp')");
 assert.equal(await canOperateCollector(isp,{role:"super_admin"}),true);
 assert.equal(await canOperateCollector(isp,{role:"admin"}),false);
 assert.equal(await canOperateCollector({...isp,PAYMENT_POLICY_TENANT_ID:"other"},{role:"super_admin"}),false);
 const origin="https://isp.example",boot=await (await oracleSyncAdmin(isp,1,{operation:"oracle_sync_bootstrap",origin,private_networks:["10.29.0.0/24"]})).json();
 assert.equal(boot.success,true);assert.equal(boot.tenant,"fixture-isp");
 const redeem=(token,location=origin,installation=isp)=>collectorBootstrap(new Request(location+"/api/nms/agent-config?collector=bootstrap",{method:"POST",headers:{Authorization:"Bearer "+token}}),installation);
 assert.equal((await redeem("b".repeat(64))).status,403);
 assert.equal((await redeem(boot.ticket,"https://elsewhere.example")).status,403);
 assert.equal((await redeem(boot.ticket,origin,env)).status,403);
 const first=await redeem(boot.ticket);assert.equal(first.status,200);const install=await first.text();
 assert.equal(require("node:crypto").createHash("sha256").update(install).digest("hex"),boot.sha);
 assert.equal((await redeem(boot.ticket)).status,403);
 raw.prepare("DELETE FROM settings WHERE key=?").run("nms.oracle.sync.registration.v1");
 const {digestHex}=require("../app/lib/auth.server.ts"),hostToken="b".repeat(64);
 const reg=JSON.stringify({generation:"a".repeat(64),token_hash:await digestHex(hostToken)}),regKey="nms.oracle.sync.registration.v1";
 raw.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run(regKey,reg);
 const device=await ownDevice(db,s,id);
 const enable={enabled:true,revision:1,host:"10.123.45.67",port:5161,sysName:"fixture",sysObject:"1.3.6.1.4.1.99"};
 const setup=b=>configureInspector(env,s.tenant,1,device,b);
 const machine=(b,token)=>oracleRouterMachine(new Request("https://erp.example/api/nms/agent-config?collector=oracle-router&inspector_snmp=1",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+token},body:JSON.stringify(b)}),env);
 const host=async b=>(await machine(b,hostToken)).json();
 assert.equal((await machine({op:"poll"},"c".repeat(64))).status,401);
 await assert.rejects(setup({...enable,host:"198.51.100.1"}),status(400));await setup(enable);
 assert.equal((await inspectorStatus(env,s.tenant,device)).active,true);
 const requestId=crypto.randomUUID();
 assert.equal((await setup({revision:1,test:true,request_id:requestId})).id,requestId);
 assert.equal((await setup({revision:1,test:true,request_id:crypto.randomUUID()})).id,requestId);
 assert.deepEqual({...await activeInspectorCount(db,s.tenant,"a".repeat(64))},{assigned:1,active:0});
 const {collectorControlKey,collectorControlDefaults,collectorDevicePrefix}=require("../app/lib/collector-policy.server.ts");
 raw.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run(collectorControlKey,JSON.stringify({...collectorControlDefaults(),enabled:false}));
 assert.equal((await host({op:"poll"})).task,null);
 assert.deepEqual({...await activeInspectorCount(db,s.tenant,"a".repeat(64))},{assigned:0,active:0});
 raw.prepare("UPDATE settings SET value=? WHERE key=?").run(JSON.stringify(collectorControlDefaults()),collectorControlKey);
 raw.prepare("INSERT INTO settings(key,value) VALUES(?,?)").run(collectorDevicePrefix+"inspector."+id,"0");
 assert.equal((await host({op:"poll"})).task,null);
 raw.prepare("UPDATE settings SET value='1' WHERE key=?").run(collectorDevicePrefix+"inspector."+id);
 const claim=(await host({op:"poll"})).task;assert.equal(claim.community,"fixture-read");assert.equal(claim.sysName,enable.sysName);
 assert.equal((await host({op:"poll"})).task,null);
 const ack={op:"ack",device:id,lease:claim.lease,result:"read",sysName:"fixture",sysObject:enable.sysObject,ticks:32100};
 await assert.rejects(host({...ack,sysName:"another device"}),status(400));
 // The unassigned legacy Oracle path must honor the same pause at ACK time.
 const legacyGrantKey="nms.oracle.inspector."+s.tenant+"."+id;
 const legacySnapshot=()=>JSON.stringify([
   raw.prepare("SELECT value FROM settings WHERE key=?").get(legacyGrantKey),
   raw.prepare("SELECT last_sample,uptime_text,oper_status FROM network_olt_switches WHERE id=?").get(id)
 ]);
 const beforeLegacyAck=legacySnapshot(),legacyDeviceKey=collectorDevicePrefix+"inspector."+id;
 const setLegacyMaster=value=>raw.prepare("UPDATE settings SET value=? WHERE key=?").run(JSON.stringify(value),collectorControlKey);
 const setLegacyDevice=value=>raw.prepare("UPDATE settings SET value=? WHERE key=?").run(value,legacyDeviceKey);
 try{
   setLegacyMaster({...collectorControlDefaults(),enabled:false});
   await assert.rejects(host(ack),status(409));assert.equal(legacySnapshot(),beforeLegacyAck);
 }finally{setLegacyMaster(collectorControlDefaults())}
 try{
   setLegacyDevice("0");
   await assert.rejects(host(ack),status(409));assert.equal(legacySnapshot(),beforeLegacyAck);
 }finally{setLegacyDevice("1")}
 // A policy change between claim and ACK must be rejected even when collection
 // remains enabled and the legacy host is still the selected path.
 try{
   setLegacyMaster({...collectorControlDefaults(),offline_after_seconds:240});
   await assert.rejects(host(ack),status(409));assert.equal(legacySnapshot(),beforeLegacyAck);
 }finally{setLegacyMaster(collectorControlDefaults())}
 // A missing policy binding from a pre-upgrade lease cannot authorize a new ACK.
 const originalLegacyGrant=raw.prepare("SELECT value FROM settings WHERE key=?").get(legacyGrantKey).value;
 try{
   raw.prepare("UPDATE settings SET value=json_remove(value,\'$.collectorPolicy\') WHERE key=?").run(legacyGrantKey);
   const unbound=legacySnapshot();
   await assert.rejects(host(ack),status(409));assert.equal(legacySnapshot(),unbound);
 }finally{raw.prepare("UPDATE settings SET value=? WHERE key=?").run(originalLegacyGrant,legacyGrantKey)}
 // A policy revision after the request reads control must also fence the batch.
 const legacyBatch=db.batch;
 try{
   db.batch=async items=>{setLegacyMaster({...collectorControlDefaults(),offline_after_seconds:240});return legacyBatch.call(db,items)};
   await assert.rejects(host(ack),status(409));assert.equal(legacySnapshot(),beforeLegacyAck);
 }finally{db.batch=legacyBatch;setLegacyMaster(collectorControlDefaults())}
 await host(ack);
 assert.equal(raw.prepare("SELECT uptime_text FROM network_olt_switches WHERE id=?").get(id).uptime_text,"321 s");
 const completed=(await inspectorStatus(env,s.tenant,device)).probe;
 assert.equal(completed.id,requestId);assert.equal(completed.result,"read");assert.equal(completed.ticks,32100);
 assert.deepEqual({...await activeInspectorCount(db,s.tenant,"a".repeat(64))},{assigned:1,active:1});
 assert.deepEqual({...await activeInspectorCount(db,"other","a".repeat(64))},{assigned:0,active:0});
 // An exact lost-response retry is a read-only receipt lookup; no sample or grant
 // is refreshed. Changed payloads, expired receipts and paused collection fail.
 const savedLegacyReceipt=legacySnapshot();
 assert.deepEqual(await host(ack),{accepted:true});
 assert.equal(legacySnapshot(),savedLegacyReceipt);
 await assert.rejects(host({...ack,ticks:32101}),status(409));
 await assert.rejects(host({...ack,result:"timeout"}),status(409));
 try{
   setLegacyDevice("0");await assert.rejects(host(ack),status(409));
   assert.equal(legacySnapshot(),savedLegacyReceipt);
 }finally{setLegacyDevice("1")}
 try{
   setLegacyMaster({...collectorControlDefaults(),offline_after_seconds:240});
   await assert.rejects(host(ack),status(409));assert.equal(legacySnapshot(),savedLegacyReceipt);
 }finally{setLegacyMaster(collectorControlDefaults())}
 const receiptGrant=raw.prepare("SELECT value FROM settings WHERE key=?").get(legacyGrantKey).value;
 raw.prepare("UPDATE settings SET value=json_set(value,'$.due',0) WHERE key=?").run(legacyGrantKey);
 await assert.rejects(host(ack),status(409));
 raw.prepare("UPDATE settings SET value=? WHERE key=?").run(receiptGrant,legacyGrantKey);
 await setup({revision:1,enabled:false});
 await assert.rejects(host(ack),status(409));assert.equal((await host({op:"poll"})).task,null);
 const usm={user:"fixture",auth:"fixture-auth",priv:"fixture-private",authProtocol:"SHA-256",privProtocol:"AES"};
 const v3=await mutate(env,s,undefined,"save",{...input,name:"USM switch",host:"switch.invalid",device_category:"SWITCH",snmp_version:"3",snmp_port:18161,snmp_rw_enabled:false,rw_credential:undefined,ro_credential:usm});
 const v3device=await ownDevice(db,s,v3.id);
 await configureInspector(env,s.tenant,1,v3device,{...enable,port:18161});
 const v3task=(await host({op:"poll"})).task;
 assert.equal(v3task.port,18161);assert.equal(v3task.version,"3");assert.deepEqual(v3task.usm,usm);
 assert.ok(!JSON.stringify(await inspectorStatus(env,s.tenant,v3device)).includes("fixture-private"));
 await host({op:"ack",device:v3.id,lease:v3task.lease,result:"authentication"});
 assert.equal((await inspectorStatus(env,s.tenant,v3device)).lastResult,"authentication");
 await configureInspector(env,s.tenant,1,v3device,{enabled:false,revision:1});
 const pub={...input,name:"Public SNMP switch",host:"11.12.13.14",device_category:"SWITCH",snmp_access:"dst_nat",snmp_version:"3",snmp_port:18161,snmp_rw_enabled:false,rw_credential:undefined,ro_credential:{...usm,authProtocol:"MD5",privProtocol:"DES"}};
 for(const invalid of [{snmp_version:"2c"},{host:"127.0.0.1"},{host:"10.0.0.1"},{snmp_rw_enabled:true},{snmp_port:0}]){
   await assert.rejects(mutate(env,s,undefined,"save",{...pub,...invalid}),status(400));
 }
 const nat=await mutate(env,s,undefined,"save",pub),publicDevice=await ownDevice(db,s,nat.id);
 assert.equal(publicDevice.snmp_access,"dst_nat");
 const natGrant={...enable,access:"dst_nat",host:pub.host,port:pub.snmp_port};
 for(const invalid of [{port:161},{host:"11.12.13.15"},{access:"private"}]){
   await assert.rejects(configureInspector(env,s.tenant,1,publicDevice,{...natGrant,...invalid}),status(400));
 }
 await configureInspector(env,s.tenant,1,publicDevice,natGrant);
 const natTask=(await host({op:"poll"})).task;
 assert.equal(natTask.access,"dst_nat");assert.equal(natTask.host,pub.host);assert.equal(natTask.port,18161);
 assert.equal(natTask.usm.privProtocol,"DES");assert.equal(natTask.usm.authProtocol,"MD5");assert.equal(natTask.community,undefined);
 await host({op:"ack",device:nat.id,lease:natTask.lease,result:"timeout"});
 assert.equal((await inspectorStatus(env,s.tenant,publicDevice)).lastResult,"timeout");
 await configureInspector(env,s.tenant,1,publicDevice,{enabled:false,revision:1});
 // The enrolled host protocol takes over only its POP's approved read grants.
 // Execute real route auth, selection and final SQL fences against SQLite.
 const {hostMachine}=require("../app/lib/collector-operations.server.ts");
 const {collectorNodeSelection,collectorPolicyRevisionKey}=require("../app/lib/collector-policy.server.ts");
 raw.exec("CREATE TABLE collector_hosts(tenant_id TEXT,id TEXT,pop_id INTEGER,enabled INTEGER,token_hash TEXT,last_seen_at TEXT,capabilities TEXT,PRIMARY KEY(tenant_id,id))");
 const primary=crypto.randomUUID(),backup=crypto.randomUUID(),foreign=crypto.randomUUID();
 const primaryKey="5".repeat(64),backupKey="6".repeat(64),foreignKey="7".repeat(64),caps=JSON.stringify(["inspector-snmp-read"]);
 for(const [owner,node,pop,key] of [[s.tenant,primary,1,primaryKey],[s.tenant,backup,1,backupKey],["other",foreign,1,foreignKey]])
   raw.prepare("INSERT INTO collector_hosts VALUES(?,?,?,1,?,CURRENT_TIMESTAMP,?)").run(owner,node,pop,await digestHex(key),caps);
 const managed={...collectorControlDefaults(),primary_node_id:primary,backup_node_id:backup,failover_enabled:true};
 const saveManaged=value=>raw.prepare("UPDATE settings SET value=? WHERE key=?").run(JSON.stringify(value),collectorControlKey);
 const nodeCall=(node,key,b,installation=env)=>hostMachine(new Request("https://erp.example/api/collector/node",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+key},body:JSON.stringify({node,...b})}),installation);
 const from=async(node,key,b)=>(await nodeCall(node,key,b)).json();
 const primaryPoll=()=>from(primary,primaryKey,{op:"inspector-poll"}),backupPoll=()=>from(backup,backupKey,{op:"inspector-poll"});
 const grantKey="nms.oracle.inspector."+s.tenant+"."+id;
 const due=()=>raw.prepare("UPDATE settings SET value=json_set(value,'$.due',0) WHERE key=?").run(grantKey);
 const readAck=task=>({op:"inspector-ack",device:task.device,lease:task.lease,result:"read",sysName:task.sysName,sysObject:task.sysObject,ticks:43210});
 raw.prepare("UPDATE network_olt_switches SET pop_id=1 WHERE id=?").run(id);
 await configureInspector(env,s.tenant,1,await ownDevice(db,s,id),enable);
 saveManaged(managed);
 await assert.rejects(nodeCall(primary,backupKey,{op:"inspector-poll"}),status(401));
 await assert.rejects(nodeCall(foreign,foreignKey,{op:"inspector-poll"}),status(401));
 assert.equal((await backupPoll()).task,null);
 assert.equal((await host({op:"poll"})).task,null);
 const primaryTask=(await primaryPoll()).task;
 assert.equal(primaryTask.device,id);assert.equal(primaryTask.community,"fixture-read");
 assert.ok(!JSON.stringify(primaryTask).includes("fixture-write"));assert.ok(primaryTask.expires_ms>Date.now());
 assert.equal((await primaryPoll()).task,null);
 raw.prepare("UPDATE collector_hosts SET last_seen_at=datetime('now','-4 minutes') WHERE id=?").run(primary);
 assert.equal((await backupPoll()).task,null); // an unknown active lease is never replayed
 await assert.rejects(from(primary,primaryKey,readAck(primaryTask)),status(409));
 due();
 const backupTask=(await backupPoll()).task;assert.equal(backupTask.device,id);
 await assert.rejects(from(primary,primaryKey,readAck(primaryTask)),status(409));
 assert.equal((await from(backup,backupKey,readAck(backupTask))).accepted,true);
 const acceptedBackupGrant=raw.prepare("SELECT value FROM settings WHERE key=?").get(grantKey).value;
 const acceptedBackupSample=raw.prepare("SELECT last_sample,uptime_text FROM network_olt_switches WHERE id=?").get(id);
 assert.deepEqual(await from(backup,backupKey,readAck(backupTask)),{accepted:true});
 assert.equal(raw.prepare("SELECT value FROM settings WHERE key=?").get(grantKey).value,acceptedBackupGrant);
 assert.deepEqual(raw.prepare("SELECT last_sample,uptime_text FROM network_olt_switches WHERE id=?").get(id),acceptedBackupSample);
 await assert.rejects(from(backup,backupKey,{...readAck(backupTask),ticks:43211}),status(409));
 raw.prepare("UPDATE collector_hosts SET last_seen_at=CURRENT_TIMESTAMP WHERE id=?").run(primary);
 try{await assert.rejects(from(backup,backupKey,readAck(backupTask)),status(409))}
 finally{raw.prepare("UPDATE collector_hosts SET last_seen_at=datetime('now','-4 minutes') WHERE id=?").run(primary)}
 // A recovered primary fences an outstanding backup receipt and wins the next due read.
 due();const returningTask=(await backupPoll()).task;
 raw.prepare("UPDATE collector_hosts SET last_seen_at=CURRENT_TIMESTAMP WHERE id=?").run(primary);
 await assert.rejects(from(backup,backupKey,readAck(returningTask)),status(409));
 assert.equal((await primaryPoll()).task,null);
 due();const recoveredTask=(await primaryPoll()).task;assert.equal(recoveredTask.device,id);
 assert.equal((await from(primary,primaryKey,readAck(recoveredTask))).accepted,true);
 // Stopping only the polling service removes its capability, not its enrollment.
 raw.prepare("UPDATE collector_hosts SET capabilities='[]' WHERE id=?").run(primary);
 const stopped=await collectorNodeSelection(db,s.tenant,managed);
 assert.equal(stopped.selected_node_id,backup);assert.equal(stopped.automatic_handover_available,true);
 due();const stoppedTask=(await backupPoll()).task;assert.equal(stoppedTask.device,id);
 assert.equal((await from(backup,backupKey,readAck(stoppedTask))).accepted,true);
 raw.prepare("UPDATE collector_hosts SET capabilities=? WHERE id=?").run(caps,primary);
 assert.equal((await collectorNodeSelection(db,s.tenant,managed)).selected_node_id,primary);
 // Master and device OFF prevent both new grants and a late managed-node ACK.
 due();const pausedTask=(await primaryPoll()).task;
 raw.prepare("UPDATE settings SET value='0' WHERE key=?").run(collectorDevicePrefix+"inspector."+id);
 await assert.rejects(from(primary,primaryKey,readAck(pausedTask)),status(409));
 assert.equal((await primaryPoll()).task,null);
 raw.prepare("UPDATE settings SET value='1' WHERE key=?").run(collectorDevicePrefix+"inspector."+id);
 saveManaged({...managed,enabled:false});assert.equal((await primaryPoll()).task,null);
 await assert.rejects(from(primary,primaryKey,readAck(pausedTask)),status(409));saveManaged(managed);
 // A return to the same master/device values must not resurrect an old read or receipt.
 // Simulate the canonical admin transaction's revision rotation using isolated fixture rows.
 const rotatePolicy=(key)=>raw.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(collectorPolicyRevisionKey(key),crypto.randomUUID());
 due();const masterAba=(await primaryPoll()).task;
 saveManaged({...managed,enabled:false});rotatePolicy(collectorControlKey);saveManaged(managed);rotatePolicy(collectorControlKey);
 await assert.rejects(from(primary,primaryKey,readAck(masterAba)),status(409));
 due();const deviceAba=(await primaryPoll()).task;const inspectorKey=collectorDevicePrefix+"inspector."+id;
 raw.prepare("UPDATE settings SET value='0' WHERE key=?").run(inspectorKey);rotatePolicy(inspectorKey);
 raw.prepare("UPDATE settings SET value='1' WHERE key=?").run(inspectorKey);rotatePolicy(inspectorKey);
 await assert.rejects(from(primary,primaryKey,readAck(deviceAba)),status(409));
 due();const afterAba=(await primaryPoll()).task;
 assert.deepEqual(await from(primary,primaryKey,readAck(afterAba)),{accepted:true});
 rotatePolicy(inspectorKey);await assert.rejects(from(primary,primaryKey,readAck(afterAba)),status(409));
 // The final SQL fence also rejects revision rotation after the snapshot.
 const rotatingDb={...db,prepare(query){
   const statement=db.prepare(query);
   if(query.startsWith("SELECT (SELECT value FROM settings WHERE key=?) AS master,")){
     const first=statement.first.bind(statement);
     statement.first=(key)=>{const row=first(key);rotatePolicy(inspectorKey);return row};
   }
   return statement;
 }};
 due();const beforeRevisionRace=raw.prepare("SELECT value FROM settings WHERE key=?").get(grantKey).value;
 assert.equal((await (await nodeCall(primary,primaryKey,{op:"inspector-poll"},{...env,DB:rotatingDb})).json()).task,null);
 assert.equal(raw.prepare("SELECT value FROM settings WHERE key=?").get(grantKey).value,beforeRevisionRace);
 const revisionRaceTask=(await primaryPoll()).task;
 const beforeRevisionAck=raw.prepare("SELECT value FROM settings WHERE key=?").get(grantKey).value;
 await assert.rejects(nodeCall(primary,primaryKey,readAck(revisionRaceTask),{...env,DB:rotatingDb}),status(409));
 assert.equal(raw.prepare("SELECT value FROM settings WHERE key=?").get(grantKey).value,beforeRevisionAck);
 // Neither a different POP nor a different installation can become the backup.
 raw.prepare("UPDATE collector_hosts SET last_seen_at=datetime('now','-4 minutes') WHERE id=?").run(primary);
 raw.prepare("UPDATE collector_hosts SET pop_id=2 WHERE id=?").run(backup);
 assert.equal((await collectorNodeSelection(db,s.tenant,managed)).selected_node_id,null);assert.equal((await backupPoll()).task,null);
 raw.prepare("UPDATE collector_hosts SET pop_id=1 WHERE id=?").run(backup);
 saveManaged({...managed,backup_node_id:foreign});assert.equal((await backupPoll()).task,null);saveManaged(managed);
 // Simulate the primary recovering after selection but before the atomic claim/ACK.
 const recoveringDb={...db,prepare(query){
   const statement=db.prepare(query);
   if(query.startsWith("SELECT id,pop_id,enabled,token_hash IS NOT NULL AS enrolled")){
     const all=statement.all.bind(statement);
     statement.all=()=>{const result=all();raw.prepare("UPDATE collector_hosts SET last_seen_at=CURRENT_TIMESTAMP WHERE id=?").run(primary);return result};
   }
   return statement;
 }};
 due();const beforeRace=raw.prepare("SELECT value FROM settings WHERE key=?").get(grantKey).value;
 assert.equal((await (await nodeCall(backup,backupKey,{op:"inspector-poll"},{...env,DB:recoveringDb})).json()).task,null);
 assert.equal(raw.prepare("SELECT value FROM settings WHERE key=?").get(grantKey).value,beforeRace);
 raw.prepare("UPDATE collector_hosts SET last_seen_at=datetime('now','-4 minutes') WHERE id=?").run(primary);
 const raceAck=(await backupPoll()).task;
 const beforeAckRace=raw.prepare("SELECT value FROM settings WHERE key=?").get(grantKey).value;
 await assert.rejects(nodeCall(backup,backupKey,readAck(raceAck),{...env,DB:recoveringDb}),status(409));
 assert.equal(raw.prepare("SELECT value FROM settings WHERE key=?").get(grantKey).value,beforeAckRace);
 raw.prepare("UPDATE collector_hosts SET last_seen_at=CURRENT_TIMESTAMP WHERE id=?").run(primary);
 // Selection and the final SQL fence must agree on the capability JSON type.
 // A scalar or object containing the magic string is not an enrolled capability list.
 for(const malformed of [JSON.stringify({fake:"inspector-snmp-read"}),JSON.stringify("inspector-snmp-read")]){
   const malformedDb={...db,prepare(query){
     const statement=db.prepare(query);
     if(query.startsWith("SELECT id,pop_id,enabled,token_hash IS NOT NULL AS enrolled")){
       const all=statement.all.bind(statement);
       statement.all=()=>{const result=all();raw.prepare("UPDATE collector_hosts SET capabilities=? WHERE id=?").run(malformed,primary);return result};
     }
     return statement;
   }};
   due();const beforeMalformedPoll=raw.prepare("SELECT value FROM settings WHERE key=?").get(grantKey).value;
   try{
     assert.equal((await (await nodeCall(primary,primaryKey,{op:"inspector-poll"},{...env,DB:malformedDb})).json()).task,null);
     assert.equal(raw.prepare("SELECT value FROM settings WHERE key=?").get(grantKey).value,beforeMalformedPoll);
   }finally{raw.prepare("UPDATE collector_hosts SET capabilities=? WHERE id=?").run(caps,primary)}
   const malformedAckTask=(await primaryPoll()).task;assert.equal(malformedAckTask.device,id);
   const beforeMalformedAck=raw.prepare("SELECT value FROM settings WHERE key=?").get(grantKey).value;
   try{
     await assert.rejects(nodeCall(primary,primaryKey,readAck(malformedAckTask),{...env,DB:malformedDb}),status(409));
     assert.equal(raw.prepare("SELECT value FROM settings WHERE key=?").get(grantKey).value,beforeMalformedAck);
   }finally{raw.prepare("UPDATE collector_hosts SET capabilities=? WHERE id=?").run(caps,primary)}
   assert.equal((await from(primary,primaryKey,readAck(malformedAckTask))).accepted,true);
 }
 // Other POPs keep their existing Oracle path; public DST NAT keeps v3 + pinned identity.
 await configureInspector(env,s.tenant,1,await ownDevice(db,s,id),{enabled:false,revision:1});
 await configureInspector(env,s.tenant,1,publicDevice,natGrant);
 const otherPopTask=(await host({op:"poll"})).task;assert.equal(otherPopTask.device,nat.id);
 await host({op:"ack",device:nat.id,lease:otherPopTask.lease,result:"timeout"});
 raw.prepare("UPDATE network_olt_switches SET pop_id=1 WHERE id=?").run(nat.id);
 await configureInspector(env,s.tenant,1,await ownDevice(db,s,nat.id),natGrant);
 const managedNat=(await primaryPoll()).task;
 assert.equal(managedNat.device,nat.id);assert.equal(managedNat.access,"dst_nat");assert.equal(managedNat.port,18161);
 assert.equal(managedNat.version,"3");assert.equal(managedNat.usm.privProtocol,"DES");assert.equal(managedNat.community,undefined);
 assert.equal((await from(primary,primaryKey,{...readAck(managedNat),result:"timeout"})).accepted,true);
 await configureInspector(env,s.tenant,1,await ownDevice(db,s,nat.id),{enabled:false,revision:1});
 saveManaged(collectorControlDefaults());
 raw.prepare("UPDATE network_olt_switches SET pop_id=NULL WHERE id=?").run(id);
 // Inventory overlays depend on both the inspector policy and the underlying
 // workspace device policy. Pause/resume must invalidate leases and receipts.
 const linked=await mutate(env,s,undefined,"save",{...input,name:"Linked inventory fixture",host:"linked.invalid"});
 const linkedId="inventory:901",workspaceKey=collectorDevicePrefix+"device.901";
 const {encryptNmsSnmpCredential}=require("../app/lib/nms-snmp-secret.server.ts");
 const linkedCipher=await encryptNmsSnmpCredential({tenant:s.tenant,device:linkedId,mode:"ro",value:"fixture-read"},env.NID_ENCRYPTION_KEY);
 raw.prepare("UPDATE network_olt_switches SET id=?,snmp_ro_community_enc=?,pop_id=1 WHERE id=?").run(linkedId,linkedCipher,linked.id);
 raw.prepare("INSERT INTO network_devices(id,status,branch_id,pop_id) VALUES(901,'active',NULL,1)").run();
 const linkedDevice=await ownDevice(db,s,linkedId);
 await configureInspector(env,s.tenant,1,linkedDevice,enable);
 saveManaged(managed);
 const linkedGrantKey="nms.oracle.inspector."+s.tenant+"."+linkedId;
 const linkedDue=()=>raw.prepare("UPDATE settings SET value=json_set(value,'$.due',0) WHERE key=?").run(linkedGrantKey);
 const linkedSnapshot=()=>raw.prepare("SELECT value FROM settings WHERE key=?").get(linkedGrantKey).value;
 const workspacePolicy=value=>{
   raw.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(workspaceKey,value);
   rotatePolicy(workspaceKey);
 };
 const linkedTask=(await primaryPoll()).task;assert.equal(linkedTask.device,linkedId);
 workspacePolicy("0");workspacePolicy("1");
 const beforeLinkedAck=linkedSnapshot();
 await assert.rejects(from(primary,primaryKey,readAck(linkedTask)),status(409));
 assert.equal(linkedSnapshot(),beforeLinkedAck);
 linkedDue();const nextLinked=(await primaryPoll()).task;
 assert.equal(nextLinked.device,linkedId);
 assert.deepEqual(await from(primary,primaryKey,readAck(nextLinked)),{accepted:true});
 workspacePolicy("0");workspacePolicy("1");
 await assert.rejects(from(primary,primaryKey,readAck(nextLinked)),status(409));
 // The workspace revision can also change after the snapshot but before SQL.
 const linkedRaceDb={...db,prepare(query){
   const statement=db.prepare(query);
   if(query.startsWith("SELECT (SELECT value FROM settings WHERE key=?) AS master,")){
     const first=statement.first.bind(statement);
     statement.first=key=>{const row=first(key);rotatePolicy(workspaceKey);return row};
   }
   return statement;
 }};
 linkedDue();const beforeLinkedRace=linkedSnapshot();
 assert.equal((await (await nodeCall(primary,primaryKey,{op:"inspector-poll"},{...env,DB:linkedRaceDb})).json()).task,null);
 assert.equal(linkedSnapshot(),beforeLinkedRace);
 const linkedRaceTask=(await primaryPoll()).task;
 const beforeLinkedRaceAck=linkedSnapshot();
 await assert.rejects(nodeCall(primary,primaryKey,readAck(linkedRaceTask),{...env,DB:linkedRaceDb}),status(409));
 assert.equal(linkedSnapshot(),beforeLinkedRaceAck);
 // The legacy, unassigned host uses the same fence, not a second permission path.
 saveManaged(collectorControlDefaults());linkedDue();
 const legacyLinked=(await host({op:"poll"})).task;assert.equal(legacyLinked.device,linkedId);
 workspacePolicy("0");workspacePolicy("1");
 await assert.rejects(host({...readAck(legacyLinked),op:"ack"}),status(409));
 await configureInspector(env,s.tenant,1,linkedDevice,{enabled:false,revision:1});
 }finally{raw.close()}
}
(async()=>{
 await testOracleIntegration();
 await assert.rejects(mutate(env,s,undefined,'save',{...input,host:'protected.invalid'}),status(409));
 await assert.rejects(mutate(env,s,undefined,'save',{...input,snmp_rw_enabled:true,rw_credential:'fixture-write'}),status(403));
 const {id}=await mutate(env,s,undefined,'save',input);
 // Historical configuration remains inert and untouched in this isolated fixture.
 raw.prepare("UPDATE network_olt_switches SET snmp_rw_enabled=1,snmp_rw_community_enc=? WHERE id=?").run("legacy-cipher-fixture",id);
 const stored=raw.prepare('SELECT * FROM network_olt_switches WHERE id=?').get(id);
 assert.match(stored.snmp_ro_community_enc,/^nms1\./);assert.ok(!JSON.stringify(stored).includes('fixture-write'));
 assert.ok(!JSON.stringify(await ownDevice(db,s,id)).includes('nms1.'));
 await assert.rejects(ownDevice(db,{...s,tenant:'unrelated'},id),status(404));
 await assert.rejects(ownDevice(db,{...s,grant:()=>false},id),status(404));
 await assert.rejects(mutate(env,s,'router:12','delete',{revision:1}),status(403));
 const {token}=await mutate(env,s,id,'enroll',{revision:1}),request=new Request('https://erp.example/api/collector/olt-telemetry',{headers:{authorization:'Bearer '+token}});
 const agent=(op,extra={})=>collector(env,request,{device_id:id,revision:2,op,...extra});
 await assert.rejects(collector(env,new Request(request.url),{device_id:id,op:'poll'}),status(401));
 const config=await agent('poll');assert.equal(config.port,5161);assert.equal(Object.hasOwn(config,'probe_profile'),false);assert.ok(!JSON.stringify(config).includes('fixture-read'));
 const rawKey=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('olt-collector/v1:'+token));
 const key=await crypto.subtle.importKey('raw',rawKey,'AES-GCM',false,['decrypt']);
 const decoded=await crypto.subtle.decrypt({name:'AES-GCM',iv:Buffer.from(config.envelope.iv,'hex'),additionalData:Buffer.from(id)},key,Buffer.from(config.envelope.cipher,'hex'));
 assert.deepEqual(JSON.parse(Buffer.from(decoded)),{ro:'fixture-read',rw:null});
 const at=Math.floor(Date.now()/1000);
 await agent('telemetry',{sampled_at:at,health:{oper_status:'online',cpu_usage_pct:22},ports:[{key:'1',kind:'pon',oper_status:'up'}],onus:[{key:'1.2',pppoe_username:'user',oper_status:'los',admin_status:'down',rx_power_dbm:-29}]});
 // Same-timestamp divergent values must never overwrite an accepted observation.
 const equalSample={sampled_at:at,health:{oper_status:'online',cpu_usage_pct:22},ports:[{key:'1',kind:'pon',oper_status:'up'}],onus:[{key:'1.2',pppoe_username:'user',oper_status:'los',admin_status:'down',rx_power_dbm:-29}]};
 assert.deepEqual(await agent('telemetry',equalSample),{accepted:true});
 const beforeEqual=()=>JSON.stringify(['network_olt_switches','network_olt_ports','network_olt_onus'].map(table=>raw.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()));
 for(const conflicting of [{health:{oper_status:'offline'}},{ports:[{key:'1',kind:'pon',oper_status:'down'}]},{onus:[{...equalSample.onus[0],rx_power_dbm:-30}]},{health:equalSample.health,ports:[{key:'2',kind:'pon'}],onus:[{...equalSample.onus[0],rx_power_dbm:-30},{key:'1.3',oper_status:'online'}]}]){
  const snapshot=beforeEqual();
  await assert.rejects(agent('telemetry',{sampled_at:at,...conflicting}),status(409));
  assert.equal(beforeEqual(),snapshot);
 }
 // An HTTP success must not acknowledge an empty, stale, or superseded observation.
 await assert.rejects(agent('telemetry',{sampled_at:at}),status(400));
 await assert.rejects(agent('telemetry',{sampled_at:at-1,health:{oper_status:'offline'}}),status(409));
 await assert.rejects(agent('telemetry',{sampled_at:at-1,onus:[{key:'1.2',oper_status:'offline'}]}),status(409));
 assert.equal(raw.prepare('SELECT last_sample FROM network_olt_onus WHERE device_id=? AND onu_key=?').get(id,'1.2').last_sample,at);
 // A newer ONU in an otherwise fresh mixed batch must prevent ALL writes.
 await agent('telemetry',{sampled_at:at+1,onus:[{key:'1.2',pppoe_username:'user',oper_status:'los',admin_status:'down',rx_power_dbm:-29}]});
 const beforeMixed=raw.prepare('SELECT * FROM network_olt_switches WHERE id=?').get(id);
 await assert.rejects(agent('telemetry',{sampled_at:at,health:{oper_status:'offline'},ports:[{key:'1',kind:'pon',oper_status:'down'}],onus:[{key:'1.2',oper_status:'offline'},{key:'1.3',oper_status:'online'}]}),status(409));
 assert.deepEqual(raw.prepare('SELECT * FROM network_olt_switches WHERE id=?').get(id),beforeMixed);
 assert.equal(raw.prepare('SELECT oper_status FROM network_olt_ports WHERE device_id=? AND port_key=?').get(id,'1').oper_status,'up');
 assert.equal(raw.prepare('SELECT count(*) n FROM network_olt_onus WHERE device_id=? AND onu_key=?').get(id,'1.3').n,0);
 await assert.rejects(agent('telemetry',{sampled_at:at,onus:[{key:'1.3',oper_status:'online'},{key:'1.3',oper_status:'offline'}]}),status(400));
 assert.equal(raw.prepare('SELECT count(*) n FROM network_olt_onus WHERE device_id=? AND onu_key=?').get(id,'1.3').n,0);
 // Preserve the earlier complete fixture for the remaining existing assertions.
 raw.prepare('UPDATE network_olt_onus SET last_sample=? WHERE device_id=? AND onu_key=?').run(at,id,'1.2');
 const originalBatch=db.batch;
 try {
  db.batch=async items=>{raw.prepare('UPDATE network_olt_switches SET revision=3 WHERE id=?').run(id);return originalBatch.call(db,items)};
  await assert.rejects(agent('telemetry',{sampled_at:at,health:{oper_status:'offline'}}),status(409));
 } finally {db.batch=originalBatch;raw.prepare('UPDATE network_olt_switches SET revision=2 WHERE id=?').run(id)}
 assert.equal(raw.prepare('SELECT oper_status FROM network_olt_switches WHERE id=?').get(id).oper_status,'online');
 const readings=await inspect(env,s,id);assert.equal(readings.connected_onus[0].customer_name,'permitted');assert.equal(readings.pon_ports.length,1);
 // Revocation/edit between the authenticated lookup and poll batch must not
 // cancel, expire or lease any probe, or release the cached credential.
 const raceInsert=raw.prepare("INSERT INTO network_olt_operations(tenant_id,device_id,id,actor_id,revision,operation,status,requested_at,lease_until) VALUES(?,?,?,?,?,'probe',?,?,?)");
 raceInsert.run(s.tenant,id,'race-pending',s.actor.staffId,3,'pending',at,null);
 raceInsert.run(s.tenant,id,'race-expired',s.actor.staffId,2,'running',at,at-1);
 raceInsert.run(s.tenant,id,'race-overdue',s.actor.staffId,2,'pending',at-snmpTestWaitSeconds-10,null);
 const raceSnapshot=()=>raw.prepare("SELECT * FROM network_olt_operations WHERE tenant_id=? AND device_id=? ORDER BY id").all(s.tenant,id);
 const beforeRace=raceSnapshot();
 // Collection pause is checked again within every mutating SQL statement,
 // not only before the authenticated device lookup.
 const pausedPolicies=[
  [collectorControlKey,JSON.stringify({...collectorControlDefaults(),enabled:false})],
  [collectorControlKey,"malformed-policy"],
  [collectorControlKey,null],
  [collectorDevicePrefix+"inspector."+id,"0"],
  [collectorDevicePrefix+"inspector."+id,null],
 ];
 const pausePut=raw.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
 const pauseRemove=raw.prepare("DELETE FROM settings WHERE key=?");
 const beforePause=beforeEqual();
 for(const [policyKey,policyValue] of pausedPolicies){
  try{
   pausePut.run(policyKey,policyValue);
   await assert.rejects(agent('poll'),status(409));
   await assert.rejects(agent('telemetry',{sampled_at:at+2,health:{oper_status:'offline'}}),status(409));
   pauseRemove.run(policyKey);
   for(const op of ['poll','telemetry']){
    db.batch=async items=>{pausePut.run(policyKey,policyValue);return originalBatch.call(db,items)};
    await assert.rejects(agent(op,op==='telemetry'?{sampled_at:at+2,health:{oper_status:'offline'},ports:[{key:'3',kind:'pon'}]}:{}),status(409));
    assert.deepEqual(raceSnapshot(),beforeRace);
    assert.equal(beforeEqual(),beforePause);
    pauseRemove.run(policyKey);
   }
  }finally{db.batch=originalBatch;pauseRemove.run(policyKey)}
 }
 // Missing and explicitly invalid SQL NULL policies must not be conflated.
 try{
  assert.equal((await readCollectorControl(db)).valid,true);
  pausePut.run(collectorControlKey,null);
  const invalidControl=await readCollectorControl(db);
  assert.equal(invalidControl.enabled,false);assert.equal(invalidControl.valid,false);
 }finally{pauseRemove.run(collectorControlKey)}
 for(const kind of collectionKinds){
  const fixtureId=kind==="inspector"?"null-fixture":44444;
  const key=collectorDevicePrefix+kind+"."+fixtureId;
  const check=()=>raw.prepare("SELECT "+collectionDeviceSql(kind,"?")+" AS allowed").get(fixtureId).allowed;
  try{
   assert.equal(check(),1);
   for(const [value,allowed] of [[null,0],["0",0],["1",1],["invalid",0],["",0]]){
    pausePut.run(key,value);assert.equal(check(),allowed);
   }
  }finally{pauseRemove.run(key)}
 }
 // An inventory-backed inspector also honors its canonical device switch.
 const deviceKey=collectorDevicePrefix+"device.44";
 try{
  pausePut.run(deviceKey,"0");
  assert.equal(raw.prepare("SELECT "+collectionDeviceSql("device","?")+" AS allowed").get(44).allowed,0);
  assert.equal(raw.prepare("SELECT "+collectionDeviceSql("device","?")+" AS allowed").get(45).allowed,1);
 }finally{pauseRemove.run(deviceKey)}
 for(const [column,value] of [['revision',3],['collector_hash','revoked-fixture'],['archived_at',at],['snmp_ro_enabled',0]]){
  const original=raw.prepare('SELECT '+column+' AS v FROM network_olt_switches WHERE id=?').get(id).v;
  try {
   db.batch=async items=>{raw.prepare('UPDATE network_olt_switches SET '+column+'=? WHERE id=?').run(value,id);return originalBatch.call(db,items)};
   await assert.rejects(agent('poll'),status(409));
   assert.deepEqual(raceSnapshot(),beforeRace);
  } finally {db.batch=originalBatch;raw.prepare('UPDATE network_olt_switches SET '+column+'=? WHERE id=?').run(original,id)}
 }
 const savedCredential=raw.prepare('SELECT snmp_ro_community_enc AS v FROM network_olt_switches WHERE id=?').get(id).v;
 try {
  raw.prepare('UPDATE network_olt_switches SET snmp_ro_community_enc=NULL WHERE id=?').run(id);
  await assert.rejects(agent('poll'),status(409));
  assert.deepEqual(raceSnapshot(),beforeRace);
 } finally {raw.prepare('UPDATE network_olt_switches SET snmp_ro_community_enc=? WHERE id=?').run(savedCredential,id)}
 raw.prepare("DELETE FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id IN ('race-pending','race-expired','race-overdue')").run(s.tenant,id);
 // A pending probe expires at the canonical deadline, before a lease or device poll.
 // Freeze the synthetic clock to exercise the exact boundary without timing flakes.
 const originalNow=Date.now;
 try {
  Date.now=()=>at*1000;
  raceInsert.run(s.tenant,id,'probe-overdue',s.actor.staffId,2,'pending',at-snmpTestWaitSeconds-1,null);
  raceInsert.run(s.tenant,id,'probe-boundary',s.actor.staffId,2,'pending',at-snmpTestWaitSeconds,null);
  raceInsert.run(s.tenant,id,'probe-fresh',s.actor.staffId,2,'pending',at-snmpTestWaitSeconds+1,null);
  const deadlinePoll=await agent('poll');
  assert.equal(deadlinePoll.job.id,'probe-fresh');
  for(const expiredId of ['probe-overdue','probe-boundary']){
   const row=raw.prepare('SELECT status,lease,lease_until,result_text FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id=?').get(s.tenant,id,expiredId);
   assert.equal(row.status,'cancelled');assert.equal(row.lease,null);assert.equal(row.lease_until,null);
   assert.equal(row.result_text,'Device collector did not pick up the test before its deadline');
  }
  assert.deepEqual(await agent('ack',{id:deadlinePoll.job.id,lease:deadlinePoll.job.lease,status:'verified',result:'Fixture'}),{accepted:true});
 } finally {
  Date.now=originalNow;
  raw.prepare("DELETE FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id IN ('probe-overdue','probe-boundary','probe-fresh')").run(s.tenant,id);
 }
 const spec={revision:2,request_id:'unique-00112233',kind:'onu',key:'1.2',operation:'admin',value:'up'};
 await assert.rejects(mutate(env,s,id,'snmp-write',spec),status(403));
 assert.equal(raw.prepare('SELECT count(*) n FROM network_olt_operations').get().n,0);
 // Simulate pre-policy legacy jobs only in the isolated SQLite fixture.
 raw.prepare("INSERT INTO network_olt_operations(tenant_id,device_id,id,actor_id,revision,operation,target_kind,target_key,desired,requested_at) VALUES(?,?,?,?,?,'admin','onu','1.2','up',?)").run(s.tenant,id,spec.request_id,s.actor.staffId,2,at);
 const pending=await agent('poll');assert.equal(pending.job,null);
 const noWrite=await crypto.subtle.decrypt({name:'AES-GCM',iv:Buffer.from(pending.envelope.iv,'hex'),additionalData:Buffer.from(id)},key,Buffer.from(pending.envelope.cipher,'hex'));
 assert.deepEqual(JSON.parse(Buffer.from(noWrite)),{ro:'fixture-read',rw:null});
 assert.equal(raw.prepare('SELECT status FROM network_olt_operations WHERE id=?').get(spec.request_id).status,'pending');
 raw.prepare("UPDATE network_olt_operations SET status='running',lease='legacy-lease',lease_until=? WHERE id=?").run(at+40,spec.request_id);
 await assert.rejects(agent('authorize',{id:spec.request_id,lease:'legacy-lease'}),status(403));
 await assert.rejects(agent('ack',{id:spec.request_id,lease:'legacy-lease',status:'verified',readback:'up'}),status(403));
 assert.equal((await inspect(env,s,id)).connected_onus[0].admin_status,'down');
 // Expired historical write lease is not altered by read-only polling.
 raw.prepare("UPDATE network_olt_operations SET lease_until=? WHERE id=?").run(at-1,spec.request_id);
 // Explicit connectivity probes may use standard OIDs without changing the saved polling profile.
 const savedProfile=raw.prepare('SELECT oid_profile FROM network_olt_switches WHERE id=?').get(id).oid_profile;
 let probe;
 try {
  raw.prepare('UPDATE network_olt_switches SET oid_profile=? WHERE id=?').run('{}',id);
  await mutate(env,s,id,'test-snmp',{revision:2,request_id:'probe-00112233'});
  const probePolicy=await agent('poll');
  assert.deepEqual(probePolicy.profile,probeDefaults); // Installed collectors still read this field.
  assert.deepEqual(probePolicy.probe_profile,probeDefaults);
  assert.deepEqual(probePolicy.telemetry_profile,{});
  probe=probePolicy.job;
  assert.equal(probe.operation,'probe');
  assert.equal(raw.prepare('SELECT oid_profile FROM network_olt_switches WHERE id=?').get(id).oid_profile,'{}');
 } finally {raw.prepare('UPDATE network_olt_switches SET oid_profile=? WHERE id=?').run(savedProfile,id)}
 const probeAck={id:probe.id,lease:probe.lease,status:'verified',result:'Fixture · 12 days'};
 assert.deepEqual(await agent('ack',probeAck),{accepted:true});
 const probeRow=()=>raw.prepare("SELECT * FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id=?").get(s.tenant,id,probe.id);
 const firstReceipt=probeRow();
 // A repeated request is idempotent only within the exact device revision.
 assert.deepEqual(await mutate(env,s,id,'test-snmp',{revision:2,request_id:probe.id}),{id:probe.id,status:'verified',queued:false});
 try {
  raw.prepare('UPDATE network_olt_switches SET revision=3 WHERE id=?').run(id);
  await assert.rejects(mutate(env,s,id,'test-snmp',{revision:3,request_id:probe.id}),status(409));
  assert.deepEqual(probeRow(),firstReceipt);
 } finally {raw.prepare('UPDATE network_olt_switches SET revision=2 WHERE id=?').run(id)}
 // A concurrent revision change after enqueue must not return a stale success.
 const originalPrepare=db.prepare;
 const raceRequest='probe-revision-race';
 try {
  db.prepare=function(q){
   const statement=originalPrepare.call(db,q);
   if(q.includes('INSERT INTO network_olt_operations')){
    const run=statement.run;
    statement.run=function(){const out=run.call(this);raw.prepare('UPDATE network_olt_switches SET revision=3 WHERE id=?').run(id);return out};
   }
   return statement;
  };
  await assert.rejects(mutate(env,s,id,'test-snmp',{revision:2,request_id:raceRequest}),status(409));
 } finally {
  db.prepare=originalPrepare;
  raw.prepare('UPDATE network_olt_switches SET revision=2 WHERE id=?').run(id);
  raw.prepare('DELETE FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id=?').run(s.tenant,id,raceRequest);
 }
 assert.deepEqual(await agent('ack',probeAck),{accepted:true});
 assert.deepEqual(probeRow(),firstReceipt);
 raw.prepare("UPDATE network_olt_operations SET lease_until=? WHERE tenant_id=? AND device_id=? AND id=?").run(at-1,s.tenant,id,probe.id);
 const expiredReceipt=probeRow();
 assert.deepEqual(await agent('ack',probeAck),{accepted:true});
 for(const change of [{result:'different'},{status:'failed'},{lease:'wrong-lease'}]){
  await assert.rejects(agent('ack',{...probeAck,...change}),status(409));
  assert.deepEqual(probeRow(),expiredReceipt);
 }
 await assert.rejects(agent('ack',{...probeAck,status:['verified']}),status(400));
 try {
  db.batch=async items=>{raw.prepare('UPDATE network_olt_switches SET revision=3 WHERE id=?').run(id);return originalBatch.call(db,items)};
  await assert.rejects(agent('ack',probeAck),status(409));
 } finally {db.batch=originalBatch;raw.prepare('UPDATE network_olt_switches SET revision=2 WHERE id=?').run(id)}
 assert.deepEqual(probeRow(),expiredReceipt);
 assert.equal(raw.prepare("SELECT status FROM network_olt_operations WHERE id=?").get(spec.request_id).status,"running");
 // Preserve the main branch's safe connectivity diagnostics without accepting
 // raw credential/transport details, or rewriting an immutable terminal ACK.
 for(const [request_id,result,expected] of [
  ['probe-failure-01','SNMP authentication failed','SNMP authentication failed'],
  ['probe-failure-02','raw fixture-secret','Collector could not verify operation'],
  ['probe-failure-03',['SNMP timeout'],'Collector could not verify operation'],
 ]) {
  await mutate(env,s,id,'test-snmp',{revision:2,request_id});
  const failure=(await agent('poll')).job;
  assert.equal(failure.id,request_id);
  const receipt={id:failure.id,lease:failure.lease,status:'failed',result};
  assert.deepEqual(await agent('ack',receipt),{accepted:true});
  const row=()=>raw.prepare('SELECT * FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id=?').get(s.tenant,id,request_id);
  const stored=row();
  assert.equal(stored.result_text,expected);
  assert.deepEqual(await agent('ack',receipt),{accepted:true});
  await assert.rejects(agent('ack',{...receipt,result:'Device denied SNMP access'}),status(409));
  assert.deepEqual(row(),stored);
 }
 await assert.rejects(agent('poll'),status(503));
 assert.equal(raw.prepare("UPDATE erp_reliability_state SET expires_ms=0 WHERE tenant_id=? AND kind='olt' AND event_key=? AND failures=3 AND expires_ms>?").run(s.tenant,String(id),Date.now()).changes,1);
 const probeRecovery="probe-recovery-01";
 await mutate(env,s,id,"test-snmp",{revision:2,request_id:probeRecovery});
 const recovered=(await agent("poll")).job;
 assert.equal(recovered.id,probeRecovery);
 await assert.rejects(agent("poll"),status(503));
 assert.deepEqual(await agent("ack",{id:recovered.id,lease:recovered.lease,status:"verified",result:"Recovered"}),{accepted:true});
 assert.equal(raw.prepare("SELECT failures FROM erp_reliability_state WHERE tenant_id=? AND kind='olt' AND event_key=?").get(s.tenant,String(id)).failures,0);
 // Standalone read probes bind the same policy revisions as the Oracle inspector.
 // Pause/resume, a stale terminal receipt and a revision race must not revive a lease.
 for(const [suffix,policyKey,offValue] of [
  ['master',collectorControlKey,JSON.stringify({...collectorControlDefaults(),enabled:false})],
  ['device',collectorDevicePrefix+"inspector."+id,"0"],
 ]){
  const revisionKey=collectorPolicyRevisionKey(policyKey);
  const rotate=()=>pausePut.run(revisionKey,crypto.randomUUID());
  const request_id='probe-policy-'+suffix;
  await mutate(env,s,id,'test-snmp',{revision:2,request_id});
  const job=(await agent('poll')).job;
  assert.equal(job.id,request_id);
  const ack={id:job.id,lease:job.lease,status:'verified',result:'Fixture policy'};
  const readJob=()=>raw.prepare('SELECT * FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id=?').get(s.tenant,id,job.id);
  const before=readJob();
  try{
   pausePut.run(policyKey,offValue);rotate();
   await assert.rejects(agent('ack',ack),status(409));assert.deepEqual(readJob(),before);
   pauseRemove.run(policyKey);rotate();
   await assert.rejects(agent('ack',ack),status(409));assert.deepEqual(readJob(),before);
  }finally{pauseRemove.run(policyKey)}
  raw.prepare('UPDATE network_olt_operations SET lease_until=? WHERE tenant_id=? AND device_id=? AND id=?').run(at-1,s.tenant,id,job.id);
  const nextId=request_id+'-fresh';
  await mutate(env,s,id,'test-snmp',{revision:2,request_id:nextId});
  const fresh=(await agent('poll')).job;
  assert.equal(fresh.id,nextId);
  const freshAck={...ack,id:fresh.id,lease:fresh.lease};
  assert.deepEqual(await agent('ack',freshAck),{accepted:true});
  assert.deepEqual(await agent('ack',freshAck),{accepted:true});
  const terminal=raw.prepare('SELECT * FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id=?').get(s.tenant,id,fresh.id);
  try{
   db.batch=async items=>{rotate();return originalBatch.call(db,items)};
   await assert.rejects(agent('ack',freshAck),status(409));
  }finally{db.batch=originalBatch}
  assert.deepEqual(raw.prepare('SELECT * FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id=?').get(s.tenant,id,fresh.id),terminal);
  await assert.rejects(agent('ack',freshAck),status(409));
 }
 const fullBatch={sampled_at:at+2,onus:Array.from({length:100},(_,i)=>({key:'9.'+i,rx_power_dbm:-20}))};
 assert.deepEqual(await agent('telemetry',fullBatch),{accepted:true});
 const beforeReplay=beforeEqual();
 assert.deepEqual(await agent('telemetry',fullBatch),{accepted:true});
 assert.equal(beforeEqual(),beforeReplay);
 assert.equal(raw.prepare("SELECT count(*) n FROM network_olt_onus WHERE device_id=? AND onu_key LIKE '9.%'").get(id).n,100);
 await mutate(env,s,id,'save',{...input,snmp_rw_enabled:false,revision:2});
 const historical=raw.prepare("SELECT snmp_rw_enabled,snmp_rw_community_enc FROM network_olt_switches WHERE id=?").get(id);
 assert.equal(historical.snmp_rw_enabled,1);assert.equal(historical.snmp_rw_community_enc,"legacy-cipher-fixture");
 await assert.rejects(mutate(env,s,id,'snmp-write',{...spec,revision:3}),status(403));
 await assert.rejects(mutate(env,s,id,'delete',{revision:2}),status(409));await mutate(env,s,id,'delete',{revision:3});
 await assert.rejects(agent('poll'),status(403));
 assert.equal(raw.prepare('SELECT name FROM erp_mikrotik_routers WHERE id=12').get().name,'protected');

 // Reconcile main's private / public DST NAT path and audited collector release
 // without restoring legacy SNMP write authorization or modifying its history.
 raw.exec("CREATE TABLE nms_audit_logs(actor_staff_id,action,entity_type,entity_id,after_json)");
 const usm={user:"fixture",auth:"fixture-auth",priv:"fixture-priv",authProtocol:"MD5",privProtocol:"DES"};
 const pub={...input,name:"Synthetic public path",host:"11.12.13.14",device_category:"SWITCH",snmp_access:"dst_nat",snmp_version:"3",snmp_port:18161,ro_credential:usm};
 const nat=await mutate(env,s,undefined,"save",pub);
 assert.equal((await ownDevice(db,s,nat.id)).snmp_access,"dst_nat");
 await assert.rejects(mutate(env,s,nat.id,"enroll",{revision:1}),status(400));
 await assert.rejects(mutate(env,s,nat.id,"snmp-write",{...spec,revision:1}),status(403));
 await assert.rejects(mutate(env,s,undefined,"save",{...pub,host:"10.1.2.3"}),status(400));
 await assert.rejects(mutate(env,s,undefined,"save",{...pub,host:"11.12.13.15",snmp_version:"2c",ro_credential:"fixture"}),status(400));
 const local=await mutate(env,s,undefined,"save",{...input,name:"Release fixture",host:"release.invalid"});
 const localEnrollment=await mutate(env,s,local.id,"enroll",{revision:1});
 const localRequest=new Request(request.url,{headers:{authorization:"Bearer "+localEnrollment.token}});
 await mutate(env,s,local.id,"test-snmp",{revision:2,request_id:"probe-release-001"});
 // Simulate a path-policy change independently of the old collector revision.
 // Neither an existing token nor an old queued request may authorize public polling.
 const pathKey=snmpAccessKey(s.tenant,local.id);
 for(const path of ["dst_nat","invalid",null]){
  raw.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(pathKey,path);
  await assert.rejects(collector(env,localRequest,{device_id:local.id,revision:2,op:"poll"}),status(409));
  await assert.rejects(collector(env,localRequest,{device_id:local.id,revision:2,op:"telemetry",sampled_at:at,health:{oper_status:"online"}}),status(409));
  await assert.rejects(mutate(env,s,local.id,"test-snmp",{revision:2,request_id:"probe-release-001"}),status(409));
  assert.equal(raw.prepare("SELECT status FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id=?").get(s.tenant,local.id,"probe-release-001").status,"pending");
 }
 raw.prepare("DELETE FROM settings WHERE key=?").run(pathKey);
 raw.prepare("INSERT INTO network_olt_operations(tenant_id,device_id,id,actor_id,revision,operation,status,requested_at) VALUES(?,?,?,?,?,'admin','running',?)").run(s.tenant,local.id,"legacy-uncertain",s.actor.staffId,2,at);
 await assert.rejects(mutate(env,s,local.id,"release-collector",{revision:2,confirm:true}),status(409));
 assert.equal((await ownDevice(db,s,local.id)).enrolled,true);
 raw.prepare("UPDATE network_olt_operations SET status='failed' WHERE tenant_id=? AND device_id=? AND id=?").run(s.tenant,local.id,"legacy-uncertain");
 await assert.rejects(mutate(env,s,local.id,"release-collector",{revision:2}),status(400));
 await mutate(env,s,local.id,"release-collector",{revision:2,confirm:true});
 assert.equal((await ownDevice(db,s,local.id)).enrolled,false);
 assert.equal(raw.prepare("SELECT status FROM network_olt_operations WHERE tenant_id=? AND device_id=? AND id=?").get(s.tenant,local.id,"probe-release-001").status,"cancelled");
 assert.equal(raw.prepare("SELECT count(*) n FROM nms_audit_logs WHERE entity_id=?").get(local.id).n,1);
 await assert.rejects(collector(env,localRequest,{device_id:local.id,revision:2,op:"poll"}),status(403));
 await assert.rejects(mutate(env,s,local.id,"release-collector",{revision:2,confirm:true}),status(409));
 console.log('PASS additive migration replay, scoped CRUD, immutable ERP router, encrypted credentials, collector enrollment and stale leases, legacy write denial, read-only probe and fail-closed SNMP mode');
})().catch(e=>{console.error(e);process.exitCode=1});
