const assert=require('node:assert/strict'), fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{DatabaseSync}=require('node:sqlite');
const mocks={
"auth.server":`export const getStaffSession=async e=>e.actor, hasPermission=(a,p)=>a.permissions.includes(p), isSameOrigin=req=>req.headers.get("Origin")===new URL(req.url).origin,digestHex=async v=>[...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(v)))].map(x=>x.toString(16).padStart(2,"0")).join(""),currentStaffPermissions=()=>[];`,
"installation-identity.server":`export const installationTenant=async e=>e.tenant`,
"module-access.server":`export const moduleAccess=async e=>({has:k=>k==="olt_onu"&&!e.moduleOff,pathAllowed:p=>p==="/network/ftth-gis"&&!e.moduleOff})`,
"cascade.server":`export const cascade=async e=>({pathLevel:()=>e.level??3,permission:p=>e.deniedPermission!==p})`,
"hardware-permissions.server":`export const hardwareAccess=async (_,a)=>a.hw`,
"master-settings-access.server":`export const tenantSettingsAdmin=async()=>true`
};
const main=async()=>{
 const {outputFiles}=await require(process.cwd()+'/node_modules/esbuild').build({stdin:{contents:['identity','tree','outage','discovery'].map(k=>`export * from "./app/lib/optical/optical-${k}.server";`).join('\n'),resolveDir:process.cwd()},bundle:true,write:false,format:'cjs',platform:'node',plugins:[{name:'fixture-policy',setup(b){b.onResolve({filter:/^\.\.\//},a=>{let k=path.basename(a.path);return mocks[k]?{path:k,namespace:'fixture'}:undefined});b.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:mocks[a.path]}));}}]});
 const exports={},mod={exports}; new Function('exports','module','require',outputFiles[0].text)(exports,mod,require); const q=mod.exports;
 const d=new DatabaseSync(':memory:');d.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE network_devices(id,name,branch_id,pop_id,device_type,type,status);
 CREATE TABLE reseller_wallet_installation(singleton,tenant_id);INSERT INTO reseller_wallet_installation VALUES(1,'a');
 CREATE TABLE network_workspace_devices(device_id,tenant_id);
 CREATE TABLE network_olt_switches(id,name,branch_id,pop_id,device_category,archived_at,tenant_id);
 CREATE TABLE network_olt_ports(device_id,port_key,last_sample,kind,tenant_id);
 CREATE TABLE network_olt_onus(onu_key,serial,mac_address,oper_status,rx_power_dbm,tx_power_dbm,last_sample,tenant_id,device_id,pon_key);
 CREATE TABLE nms_olt_onus(id,onu_key,serial_number,learned_mac,status,rx_power_dbm,tx_power_dbm,distance_m,last_seen_at,olt_device_id,pon_port_key);
 CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id,access_level);
 CREATE TABLE staff_direct_pop_scopes(staff_id,pop_id);
 CREATE TABLE customers(id,name,phone,username,archived_at,package_id,mikrotik_router_id);
 CREATE TABLE packages(id,mikrotik_router_id);
 CREATE TABLE erp_mikrotik_routers(id,is_active,branch_id,pop_id);
 CREATE TABLE nms_onu_pppoe_mappings(onu_id,customer_id,pppoe_username,confidence,caller_id_mac);
 CREATE TABLE customer_network_devices(customer_id,status,router_id);
 CREATE TABLE network_device_router_links(device_id,router_id,removed_at);
 CREATE TABLE network_ingest_device_map(device_id,router_id);
 CREATE TABLE network_ingest_routers(id,is_active,mikrotik_router_id);
 CREATE TABLE enterprise_staff_scopes(staff_id,branch_id,pop_id);
 INSERT INTO network_devices VALUES(1,'one',1,10,'olt',NULL,'active'),(2,'two',2,20,'olt',NULL,'active');
 INSERT INTO erp_mikrotik_routers VALUES(1,1,1,10);
 INSERT INTO customers VALUES(5,'fixture','fixture-phone','fixture-login',NULL,NULL,1);
 INSERT INTO nms_olt_onus VALUES(12,'onu-12','TEST0001','001122334455','ONLINE',-21,1,200,datetime('now'),1,'1'),(13,'onu-13','UNKNOWN',NULL,'bad',NULL,NULL,0,datetime('now'),1,'1');
 INSERT INTO nms_onu_pppoe_mappings VALUES(12,5,'fixture-login','manual',NULL);`);
 d.exec(fs.readFileSync('migrations/2026-12-27-optical-distribution-proposed.sql','utf8'));
 const prep=(sql,vals=[])=>({bind:(...values)=>prep(sql,values),first:async column=>{const row=d.prepare(sql).get(...vals);return column?row?.[column]??null:row??null},all:async()=>({success:true,results:d.prepare(sql).all(...vals)}),run:async()=>({success:true,meta:d.prepare(sql).run(...vals)})});
 const db={prepare:prep,batch:async list=>{d.exec('BEGIN');try{const out=[];for(const p of list)out.push(await p.run());d.exec('COMMIT');return out}catch(e){d.exec('ROLLBACK');console.error('SQL error:',e.message);throw e;}}};
 const permissions=['network.nms.view','network.nms.topology.manage','customers.view'];
 const actor={staffId:10,hw:{head:true,grants:[]},permissions};
 const env={DB:db,tenant:'a',actor}; const scope=(e=env,m='read')=>q.opticalScopeForActor(e,e.actor,m);
 await assert.rejects(scope(),e=>e.status===404);
 d.exec("INSERT INTO optical_workspace_settings VALUES('a',1,1,CURRENT_TIMESTAMP)");
 await assert.rejects(scope({...env,level:1},'write'),e=>e.status===403);
 const s=await scope(env,'write'); const request_id=()=>crypto.randomUUID();
 await assert.rejects(scope({...env,moduleOff:true}),e=>e.status===404);
 await assert.rejects(scope({...env,actor:{...actor,permissions:['customers.view']}},'read'),e=>e.status===404);
 await assert.rejects(scope({...env,deniedPermission:'network.nms.topology.manage'},'write'),e=>e.status===403);
 const req=new Request('https://fixture.invalid/optical',{method:'POST',headers:{Origin:'https://foreign.invalid','Content-Type':'application/json'},body:'{}'});
 await assert.rejects(q.opticalBody(req),e=>e.status===403);
 assert.deepEqual(await q.opticalBody(new Request('https://fixture.invalid/optical',{method:'POST',headers:{Origin:'https://fixture.invalid','Content-Type':'application/json'},body:'{"ok":true}'})),{ok:true});

 const apply=b=>q.treeMutation(s,{request_id:request_id(),...b});
 const port=(await apply({operation:'pon_config',olt_id:'legacy:1',pon_port:'1',max_splitter_outputs:8,max_onus:8,capacity_evidence:'synthetic fixture'})).entity_id;
 const sync={request_id:request_id(),port_id:port};
 assert.equal((await q.syncOptical(s,sync)).staged,1);
 assert.equal((await q.syncOptical(s,sync)).replayed,true);
 const onu=d.prepare('SELECT * FROM optical_unassigned_pool').get();assert.equal(onu.matched_client_id,'5');
 const splitter=(await apply({operation:'splitter_create',parent_type:'PON_PORT',parent_id:port,name:'fixture',split_ratio:'1:2',total_outputs:2})).entity_id;
 const [a,b]=d.prepare('SELECT id FROM optical_splitter_outputs ORDER BY output_port_no').all().map(x=>x.id);
 const map={operation:'map',request_id:request_id(),output_id:a,onu_pool_id:onu.id};
 await q.treeMutation(s,map);assert.equal((await q.treeMutation(s,map)).replayed,true);
 await q.treeView(s,port);
 await assert.rejects(q.treeMutation(s,{...map,output_id:b}),e=>e.status===409);
 assert.equal((await q.outageImpact(s,'splitter',splitter)).affected[0].name,'fixture');
 await apply({operation:'move_onu',from_output_id:a,output_id:b,onu_pool_id:onu.id});
 await assert.rejects(apply({operation:'unmap',output_id:a,onu_pool_id:onu.id}),e=>e.status===409);
 await assert.rejects(apply({operation:'move_onu',from_output_id:a,output_id:b,onu_pool_id:onu.id}),e=>e.status===409);
 d.exec("UPDATE nms_onu_pppoe_mappings SET confidence='untrusted'");
 assert.equal((await q.outageImpact(s,'output',b)).affected[0].phone,null);
 await apply({operation:'unmap',output_id:b,onu_pool_id:onu.id});
 d.exec("INSERT INTO nms_olt_onus VALUES(14,'onu-14','TEST0002','001122334466','bad',NULL,NULL,0,datetime('now'),1,'1')");
 await q.syncOptical(s,{...sync,request_id:request_id()});
 const second=d.prepare("SELECT id,onu_status FROM optical_unassigned_pool WHERE source_record_id='14'").get();
 assert.equal(second.onu_status,"UNKNOWN");
 await apply({operation:'mark_fault',entity_type:'output',entity_id:b,status:'FAULT'});
 await assert.rejects(apply({operation:'bulk_map',assignments:[{output_id:a,onu_pool_id:onu.id},{output_id:b,onu_pool_id:second.id}]}),e=>e.status===409);
 assert.equal(d.prepare('SELECT allocation_type FROM optical_splitter_outputs WHERE id=?').get(a).allocation_type,'FREE');

 await assert.rejects(q.opticalDevice({...s,tenant:'b'},'legacy:1'),e=>e.status===404);
 await assert.rejects(q.opticalDevice({...s,access:{head:false,grants:[{branch_id:2,pop_id:20,grants_json:'["olt.view","olt.edit"]'}]}},'legacy:1'),e=>e.status===404);
 await assert.rejects(q.opticalDevice({...s,access:{head:false,grants:[{branch_id:1,pop_id:10,grants_json:'["olt.view","olt.edit"]'}]}},'legacy:1',true),e=>e.status===403);
 // Modern OLT and switch observations are scoped and never claim a customer or proven uplink.
 d.exec(`INSERT INTO network_olt_switches VALUES('modern','fixture modern',1,10,'OLT',NULL,'a'),('switch','fixture switch',1,10,'SWITCH',NULL,'a'),('foreign-switch','fixture foreign',1,10,'SWITCH',NULL,'b');
 INSERT INTO network_olt_ports VALUES('modern','p2',unixepoch(),'pon','a'),('switch','uplink-1',unixepoch(),'uplink','a'),('foreign-switch','x',unixepoch(),'uplink','b');
 INSERT INTO network_olt_onus VALUES('modern-onu','TEST0003','001122334477','up',-24,0,unixepoch(),'a','modern','p2');`);
 const modern=(await apply({operation:'pon_config',olt_id:'inventory:modern',pon_port:'p2',max_splitter_outputs:8,max_onus:8,capacity_evidence:'synthetic fixture'})).entity_id;
 assert.equal((await q.syncOptical(s,{request_id:request_id(),port_id:modern})).staged,1);
 const modernRow=d.prepare("SELECT identity_verified,match_confidence,matched_client_id FROM optical_unassigned_pool WHERE source_namespace='network_olt_onus'").get();
 assert.equal(modernRow.identity_verified,1);assert.equal(modernRow.match_confidence,'UNVERIFIED');assert.equal(modernRow.matched_client_id,null);
 const links=d.prepare('SELECT switch_id,evidence_status,olt_id FROM optical_switch_uplinks').all();
 assert.equal(links.length,1);assert.equal(links[0].switch_id,'inventory:switch');assert.equal(links[0].evidence_status,'UNVERIFIED');assert.equal(links[0].olt_id,null);
 console.log('PASS feature OFF/RBAC/cross-origin, legacy and modern projection, unverified switch links, atomic map/move/unmap and bulk rollback, replay, outage revalidation, tenant/branch denial');
};main().catch(e=>{console.error(e instanceof Response?e.status+': response':e);process.exitCode=1});
