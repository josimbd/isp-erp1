const assert=require("node:assert/strict"),path=require("node:path"),{DatabaseSync}=require("node:sqlite");
const fixture={
 "auth.server":`export const getStaffSession=async e=>e.actor,hasPermission=(a,p)=>a.permissions.includes("*")||a.permissions.includes(p),isSameOrigin=r=>r.headers.get("Origin")===new URL(r.url).origin,verifyPassword=async()=>false;`,
 "installation-identity.server":`export const installationTenant=async e=>e.tenant;`,
 "master-settings-access.server":`export const tenantSettingsAdmin=async(e,a)=>!await e.DB.prepare("SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=? UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=?").bind(a.staffId,a.staffId,a.staffId).first();`,
 "cascade.server":`export const cascade=async e=>({pathLevel:()=>e.level??3,permission:p=>e.denied!==p});`,
 "list-layout.server":`export const listActionGranted=()=>true,listForStaff=async()=>{},readListLayout=async()=>({});`,
 "ui-table.server":`export const mergeTable=()=>({}),tableSettings=async()=>({});`,
 "sms-log.server":`export const projectSmsLog=async()=>{};`,
 "customer-retention.server":`export const retentionAccess=async()=>null,retentionPreview=async()=>null;`,
 "sms-vault.server":`export const sendSmsViaVault=async(...args)=>globalThis.__noticeGateway(...args),smsGatewayEnabled=async()=>true,smsGatewayConfigured=async()=>true; export const sealSmsRetry=()=>{},openSmsRetry=()=>{},retireCustomSmsGateway=()=>{},revealSmsGatewayCredentials=()=>{},setSmsGatewayEnabled=()=>{},updateSmsGatewayCredentials=()=>{},refreshSmsGatewayBalance=()=>{},checkKhudebartaDelivery=()=>{},probeBulk24Gateway=()=>{},saveSmsGatewayPortal=()=>{},setSmsGatewayService=()=>{},smsGatewayServiceEnabled=()=>true;`
};
(async()=>{
 const {outputFiles}=await require(process.cwd()+"/node_modules/esbuild").build({entryPoints:["app/routes/api.sms-send.tsx"],bundle:true,write:false,format:"cjs",platform:"node",logLevel:"silent",plugins:[{name:"fixture",setup(b){b.onResolve({filter:/^\.\.?\//},a=>{let key=path.basename(a.path);return fixture[key]?{path:key,namespace:"fake"}:undefined});b.onLoad({filter:/.*/,namespace:"fake"},a=>({contents:fixture[a.path]}));}}]});
 const module={exports:{}};new Function("exports","module","require",outputFiles[0].text)(module.exports,module,require);const route=module.exports;
 const db0=new DatabaseSync(":memory:");
 db0.exec(`CREATE TABLE settings(key PRIMARY KEY,value,updated_at);
 INSERT INTO settings VALUES('sms_module_enabled','1',''),('sms_vault_live_enabled','1','');
 CREATE TABLE system_logs(id INTEGER PRIMARY KEY,level,category,message,entity_type,entity_id,staff_id,created_at DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,name,client_code,phone,mobile_number,archived_at,status,billing_status,box_id,username,package_id,mikrotik_router_id);
 CREATE TABLE customer_notification_consent(customer_id,sms_opt_in,whatsapp_opt_in,opted_out_at);
 CREATE TABLE config_options(id,name,parent_id,category,status);
 CREATE TABLE customer_audit_logs(id INTEGER PRIMARY KEY,customer_id,action,changes_json);
 CREATE TABLE network_devices(id,name,branch_id,pop_id,device_type,type,status);
 CREATE TABLE reseller_wallet_installation(singleton,tenant_id);INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
 CREATE TABLE network_workspace_devices(device_id,tenant_id);
 CREATE TABLE nms_olt_onus(id,olt_device_id,pon_port_key,learned_mac);
 CREATE TABLE nms_onu_pppoe_mappings(onu_id,customer_id,pppoe_username,confidence,caller_id_mac);
 CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
 CREATE TABLE staff_direct_pop_scopes(staff_id,pop_id);
 CREATE TABLE enterprise_staff_scopes(staff_id,branch_id,pop_id);
 CREATE TABLE packages(id,mikrotik_router_id);
 CREATE TABLE erp_mikrotik_routers(id,is_active,branch_id,pop_id);
 CREATE TABLE customer_network_devices(customer_id,router_id,status);
 CREATE TABLE network_device_router_links(device_id,router_id,removed_at);
 CREATE TABLE network_ingest_device_map(device_id,router_id);
 CREATE TABLE network_ingest_routers(id,is_active,mikrotik_router_id);
 INSERT INTO config_options VALUES(1,'Fixture Zone',NULL,'zone','active'),(2,'Fixture Subzone',1,'sub-zone','active'),(3,'Fixture Box',2,'box','active'),(4,'Other Zone',NULL,'zone','active'),(5,'Other Subzone',4,'sub-zone','active'),(6,'Other Box',5,'box','active');
 INSERT INTO network_devices VALUES(10,'Fixture OLT',1,2,'olt',NULL,'active'),(11,'Foreign OLT',1,2,'olt',NULL,'active');
 INSERT INTO network_workspace_devices VALUES(11,'foreign');
 INSERT INTO erp_mikrotik_routers VALUES(9,1,1,2);
 INSERT INTO customers VALUES
  (1,'Fixture One','F1',printf('017%08d',1),NULL,NULL,'active','active',3,'ppp1',NULL,9),
  (2,'Fixture Two','F2',printf('017%08d',2),NULL,NULL,'active','active',NULL,'ppp2',NULL,9),
  (3,'Fixture No Consent','F3',printf('017%08d',3),NULL,NULL,'active','active',3,'ppp3',NULL,9),
  (4,'Fixture Inactive','F4',printf('017%08d',4),NULL,NULL,'inactive','pending',3,'ppp4',NULL,9),
  (5,'Fixture Foreign','F5',printf('017%08d',5),NULL,NULL,'active','active',6,'ppp5',NULL,9),
  (6,'Fixture Unverified','F6',printf('017%08d',6),NULL,NULL,'active','active',3,'ppp6',NULL,9),
  (7,'Fixture Bad Snapshot','F7',printf('017%08d',7),NULL,NULL,'active','active',NULL,'ppp7',NULL,9);
 INSERT INTO customer_notification_consent VALUES(1,1,1,NULL),(2,1,1,NULL),(3,0,0,CURRENT_TIMESTAMP),(4,1,1,NULL),(5,1,1,NULL),(6,1,1,NULL),(7,1,1,NULL);
 INSERT INTO customer_audit_logs VALUES(1,2,'customer_created','{"zone_id":1,"sub_zone_id":2}'),(2,7,'customer_created','{"zone_id":1,"sub_zone_id":2}'),(3,7,'location_updated','malformed');
 INSERT INTO nms_olt_onus VALUES(21,10,'P1','a'),(22,10,'P2','b'),(23,10,'P1','c'),(24,11,'P1','d'),(25,10,'P1','e');
 INSERT INTO nms_onu_pppoe_mappings VALUES(21,1,'ppp1','manual',NULL),(22,2,'ppp2','manual',NULL),(23,3,'ppp3','manual',NULL),(24,5,'ppp5','manual',NULL),(25,6,'ppp6','unlinked',NULL);
 `);
 const prep=(sql,args=[])=>({bind:(...v)=>prep(sql,v),first:async()=>db0.prepare(sql).get(...args)??null,all:async()=>({results:db0.prepare(sql).all(...args)}),run:async()=>{const row=db0.prepare(sql).run(...args);return {meta:{changes:row.changes,last_row_id:Number(row.lastInsertRowid)}}}});
 const db={prepare:prep,batch:async entries=>{db0.exec("BEGIN");try{const rows=[];for(const x of entries)rows.push(await x.run());db0.exec("COMMIT");return rows}catch(e){db0.exec("ROLLBACK");throw e;}}};
 const actor={role:"admin",staffId:8,permissions:["*"]},env={DB:db,actor,tenant:"owner_standalone",PAYMENT_POLICY_MODE:"owner_standalone",SMS_VAULT_ROOT_KEY:"a".repeat(64),SMS_VAULT_LIVE_ENABLED:"1"};
 let calls=[],unknown=false;
 globalThis.__noticeGateway=async(ctx,provider,phone,message,id)=>{calls.push({provider,phone,message,id});return unknown?{success:false,error:"Gateway request outcome unknown"}:{success:true};};
 const post=async(body,extra={})=>{const r=await route.action({context:{cloudflare:{env:{...env,...extra}}},request:new Request("https://fixture.invalid/api/sms-send",{method:"POST",headers:{Origin:"https://fixture.invalid","Content-Type":"application/json"},body:JSON.stringify(body)})});return {status:r.status,data:await r.json()};};
 const base={kind:"pon",id:10,pon:"P1",incident:"FIXTURE-001",phase:"outage",provider:"android_sim_gateway",template:"Disruption {{area}} for {{customer_name}} {{incident}}"};
 const review=async(spec=base)=>post({action:"outage-review",...spec});
 const send=(r,spec=base,patch={})=>post({action:"outage-send",...spec,customer_ids:r.customer_ids,review_token:r.token,consent_confirmed:true,...patch});
 assert.equal((await review()).status,404);
 assert.equal((await post({action:"outage-toggle",enabled:true},{actor:{...actor,role:"staff"}})).status,403);
 assert.equal((await post({action:"outage-toggle",enabled:true},{PAYMENT_POLICY_MODE:"central_managed"})).status,404);
 assert.equal((await post({action:"outage-toggle",enabled:true})).status,200);
 let r=(await review()).data;assert.equal(r.selected,2);assert.deepEqual(r.customer_ids,[1]);assert.equal(r.opted_out,1);assert.equal(calls.length,0);
 assert.equal(JSON.stringify(r).includes("017000"),false);
 assert.equal((await review({...base,id:11})).status,404);
 assert.equal((await review({...base,kind:"olt",pon:""})).data.eligible,2);
 const area=(await review({...base,kind:"sub-zone",id:2,pon:""})).data;
 assert.deepEqual(area.customer_ids,[1,2,6]);assert.equal(area.selected,4);
 assert.equal((await send(r,base,{customer_ids:[5]})).status,400);
 assert.equal((await send(r,base,{review_token:"fake"})).status,409);
 db0.exec("UPDATE customer_notification_consent SET sms_opt_in=0 WHERE customer_id=1");
 assert.equal((await send(r)).status,409);
 db0.exec("UPDATE customer_notification_consent SET sms_opt_in=1 WHERE customer_id=1");
 r=(await review()).data;
 assert.equal((await send(r)).data.success,true);assert.equal(calls.length,1);
 assert.equal((await send(r)).data.success,true);assert.equal(calls.length,1);
 const restored={...base,phase:"restored",template:"Restored {{area}}"};
 let end=(await review(restored)).data;assert.deepEqual(end.customer_ids,[1]);
 assert.equal((await send(end,restored)).status,409);
 assert.equal((await send(end,restored,{restoration_confirmed:true})).data.success,true);assert.equal(calls.length,2);
 const whatsapp={...base,provider:"whatsapp_qr_api",incident:"FIXTURE-002"};
 assert.equal((await review(whatsapp)).data.eligible,1);
 unknown=true;r=(await review(whatsapp)).data;
 assert.equal((await send(r,whatsapp)).data.success,false);assert.equal(calls.length,3);
 assert.equal((await send(r,whatsapp)).data.success,false);assert.equal(calls.length,3);
 const history=await route.loader({context:{cloudflare:{env}},request:new Request("https://fixture.invalid/api/sms-send?outage_history=1&incident=FIXTURE-001")});
 const logs=await history.json();assert.equal(logs.rows.length,2);assert.equal(JSON.stringify(logs).includes("017000"),false);
 assert.equal((await post({action:"outage-toggle",enabled:false})).status,200);
 assert.equal((await send(r,whatsapp)).status,404);assert.equal(calls.length,3);
 assert.equal(db0.prepare("SELECT count(*) n FROM system_logs WHERE category='sms'").get().n,3);
 const {outputFiles:uiFiles}=await require(process.cwd()+"/node_modules/esbuild").build({entryPoints:["app/components/OutageNoticePanel.tsx"],bundle:true,write:false,format:"cjs",platform:"node",jsx:"automatic",external:["react","react/jsx-runtime"],plugins:[{name:"UI fixture",setup(b){
  b.onResolve({filter:/react-router|use-ui-language/},a=>({path:a.path,namespace:"ui-fixture"}));
  b.onLoad({filter:/.*/,namespace:"ui-fixture"},a=>({contents:a.path==="react-router"?"export const useRevalidator=()=>({revalidate(){}});":"export const useUiLanguage=()=>({language:'en'});"}));
 }}]});
 const ui={exports:{}};new Function("exports","module","require",uiFiles[0].text)(ui.exports,ui,require);
 const react=require("react"),server=require("react-dom/server");
 const off=server.renderToStaticMarkup(react.createElement(ui.exports.OutageNoticePanel,{enabled:false,providers:[],live:false}));
 assert.match(off,/aria-checked="false"/);assert.doesNotMatch(off,/Outage &amp; service restored|Select target|Message template/);
 const on=server.renderToStaticMarkup(react.createElement(ui.exports.OutageNoticePanel,{enabled:true,providers:[],live:false}));
 assert.match(on,/Outage &amp; service restored/);
 console.log("PASS UI feature OFF hides all notice controls, ON exposes workspace entry.");
 console.log("PASS actual route + SQLite: default OFF, owner-only, reviewed PON/OLT/area, uncertain mapping/consent excluded, stale/forged review denied, restoration confirmation, mock transport, replay and unknown no retry; no real dispatch.");
})().catch(e=>{console.error(e);process.exitCode=1});
