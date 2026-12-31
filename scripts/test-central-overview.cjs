const assert=require("node:assert/strict"),Module=require("node:module"),{DatabaseSync}=require("node:sqlite");
const React=require("react"),{renderToStaticMarkup}=require("react-dom/server"),{MemoryRouter}=require("react-router");
const files=["app/lib/central-overview.server","app/lib/overview-failures.server","app/lib/package-tariff.server","app/components/CentralOverview"];
const built=require("esbuild").buildSync({stdin:{contents:files.map(x=>'export * from "./'+x+'"').join("\n"),resolveDir:process.cwd()},bundle:true,write:false,platform:"node",packages:"external",format:"cjs",jsx:"automatic"});
const mod=new Module(__filename,module);mod.filename=__filename;mod.paths=module.paths;mod._compile(built.outputFiles[0].text,__filename);
const {readCentralOverview:read,noteOverviewFailure:note,savePackageAdministration:save,CentralOverview}=mod.exports;
function db(){
 const s=new DatabaseSync(":memory:"),seen=[];
 const DB={prepare(q){seen.push(q);let a=[];return {bind(...x){a=x;return this},async first(){return s.prepare(q).get(...a)??null},async all(){return {results:s.prepare(q).all(...a)}},async run(){return {meta:s.prepare(q).run(...a)}}}},async batch(rows){s.exec("BEGIN");try{let r=[];for(const row of rows)r.push(await row.run());s.exec("COMMIT");return r}catch(e){s.exec("ROLLBACK");throw e}}};
 return {s,DB,seen};
}
const central=db();central.s.exec("CREATE TABLE saas_tenants(tenant_id,state);CREATE TABLE saas_licenses(tenant_id,starts_at_ms,expires_at_ms);CREATE TABLE saas_enterprise_controls(tenant_id,control_key,policy);INSERT INTO saas_tenants VALUES('alpha','active'),('beta','active'); INSERT INTO saas_licenses VALUES('alpha',0,NULL),('beta',0,NULL)");
function tenant(name){
 const d=db(),s=d.s;
 s.exec(`CREATE TABLE tenant_installation_state(tenant_id);CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE staff_branch_scopes(staff_id);CREATE TABLE staff_direct_pop_scopes(staff_id);CREATE TABLE enterprise_staff_scopes(staff_id,branch_id,pop_id);CREATE TABLE scope_hardware_permissions(scope,grants_json);
 CREATE TABLE customers(id,status,archived_at,expire_date);CREATE TABLE invoices(customer_id,amount,status,archived_at,id);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id,customer_id,amount,advance_amount,discount_amount,payment_status,payment_date);
 CREATE TABLE payment_settlements(payment_id,invoice_id,customer_id,verification_source,verified_at);
 CREATE TABLE network_workspace_visibility(tenant_id,role,disabled_json);CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name,device_type,type,status,last_seen,branch_id,pop_id);
 CREATE TABLE network_workspace_devices(device_id,tenant_id,config_json);CREATE TABLE network_monitoring(id INTEGER PRIMARY KEY,device_id,status,checked_at);
 CREATE TABLE nms_alert_rules(rule_type,is_enabled,branch_id,pop_id,threshold);CREATE TABLE olt_connector_configs(device_id,connection_status,last_success_at,last_attempt_at);
 CREATE TABLE switch_snmp_ports_latest(device_id,source_timestamp);CREATE TABLE nms_metric_samples(id INTEGER PRIMARY KEY,device_id,agent_id,source_timestamp);
 CREATE TABLE network_olt_switches(tenant_id,id,name,device_category,branch_id,pop_id,last_sample,polling_interval_sec,oper_status,rx_warning_dbm,snmp_ro_enabled,archived_at);
 CREATE TABLE collector_hosts(tenant_id,enabled,token_hash,last_seen_at);CREATE TABLE nms_alert_events(device_id,entity_key,entity_kind,resolved_at);
 CREATE TABLE support_pon_incidents(tenant_id,olt_id,pon_key);CREATE TABLE erp_mikrotik_routers(id,name,is_active,updated_at);
 CREATE TABLE reseller_wallet_installation(singleton,tenant_id);CREATE TABLE mikrotik_router_connection_modes(router_id,mode_key,enabled,priority,health_status,last_checked_at,updated_at);
 CREATE TABLE packages(id);CREATE TABLE package_tariff_rates(package_id,scope,use_global,monthly_minor,buy_minor,sell_minor);CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
 CREATE TABLE branches(id); INSERT INTO branches VALUES(1);
 INSERT INTO erp_mikrotik_routers VALUES(1,'router',1,NULL); INSERT INTO mikrotik_router_connection_modes VALUES(1,'tunnel_rest',1,1,'connected',datetime('now'),NULL);
 INSERT INTO packages VALUES(1),(2);INSERT INTO package_tariff_rates VALUES(1,'global',0,100,80,130),(1,'branch:1',0,200,160,260),(2,'branch:1',0,300,240,390);
 INSERT INTO customers VALUES(1,'active',NULL,'2099-01-01'),(2,'expired',NULL,'2020-01-01'),(3,'active','archived','2020-01-01');INSERT INTO invoices VALUES(1,100,'partial',NULL,1);
 INSERT INTO payments VALUES(1,1,1,40,3,10,'completed',datetime('now')),(2,1,1,300,0,0,'pending',datetime('now'));
 INSERT INTO network_devices VALUES(1,'OLT A','olt','olt','online',datetime('now'),NULL,NULL),(2,'OLT B','olt','olt','online',datetime('now','-2 hours'),NULL,NULL),(3,'OLT C','olt','olt','online',NULL,NULL,NULL);
 INSERT INTO network_monitoring(device_id,status,checked_at) VALUES(1,'online',datetime('now')),(2,'online',datetime('now','-2 hours'));
 INSERT INTO collector_hosts VALUES('alpha',1,'token',datetime('now','-1 hour')),('beta',1,'token',datetime('now')),('alpha',0,NULL,NULL);
 INSERT INTO support_pon_incidents VALUES('alpha',1,'A'),('beta',2,'B');INSERT INTO nms_alert_events VALUES(1,'A','support_pon',NULL),(2,'B','support_pon',NULL);
 `);
 s.prepare("INSERT INTO tenant_installation_state VALUES(?)").run(name);
 s.prepare("INSERT INTO reseller_wallet_installation VALUES(1,?)").run(name);
 return {...d,env:{DB:d.DB,PAYMENT_POLICY_DB:central.DB,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:name}};
}
(async()=>{
 const a=tenant("alpha"),b=tenant("beta"),admin={staffId:7,role:"admin",permissions:["*"]};
 assert.equal(await read(a.env,admin),null);assert(!a.seen.some(x=>x.includes("FROM invoices")));await note(a.env,"paybill");
 assert.equal(a.s.prepare("SELECT count(*) n FROM settings").get().n,0);
 for(const [d,name] of [[a,"alpha"],[b,"beta"]])d.s.prepare("INSERT INTO settings VALUES(?,'on')").run("enterprise."+name+".central_overview");
 b.s.exec("DELETE FROM customers");
 let v=await read(a.env,admin);
 assert.deepEqual({...v.customers},{total:2,active:1,expired:1});assert.equal(v.cash.today,43);assert.equal(v.cash.month,43);assert.equal(v.debt.amount,50);
 // Real cash and outstanding balances use the same evidence-backed fence
 // in this optional global summary. Do not hide real money by client name.
 a.s.exec("BEGIN");
 try{
  a.s.exec(`INSERT INTO payments VALUES(3,1,1,50,0,0,'completed',datetime('now')),(4,1,1,50,0,0,'completed',datetime('now'));
    INSERT INTO payment_settlements VALUES(3,1,1,'provider-server-verify:bkash-v2-erp-test',datetime('now'));
    INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) VALUES(NULL,'payment.upay_sandbox.auto_settled','payments','payment','4');
    UPDATE invoices SET status='paid' WHERE id=1;`);
  const mixed=await read(a.env,admin);
  assert.equal(mixed.cash.today,43);
  assert.equal(mixed.cash.month,43);
  assert.equal(mixed.debt.amount,50);
  assert.equal((await read(b.env,admin)).cash.month,43,"Sandbox proof is isolated by installation D1");
 }finally{a.s.exec("ROLLBACK");}

 assert.equal(v.olt.online,1);assert.equal(v.olt.stale,1);assert.equal(v.olt.unknown,1);assert.equal(v.collector.offline,1);assert.equal(v.collector.online,0);assert.equal(v.spikes.total,1);
 assert.equal(v.routers.online,1);assert.equal(v.tunnels.online,1);
 a.s.exec("UPDATE mikrotik_router_connection_modes SET last_checked_at=datetime('now','-1 hour')");
 assert.equal((await read(a.env,admin)).tunnels.stale,1);
 assert.equal((await read(b.env,admin)).customers.total,0);assert.equal((await read(b.env,admin)).collector.online,1);
 await note(a.env,"paybill");await note(a.env,"daily-preflight");assert((await read(a.env,admin)).paybill.stamp>0);assert.equal((await read(b.env,admin)).paybill.stamp,null);
 await note(a.env,"paybill");assert.equal(a.s.prepare("SELECT count(*) n FROM settings WHERE key LIKE '%last_failure.paybill'").get().n,1);
 a.s.exec("INSERT INTO network_workspace_visibility VALUES('alpha','*','[\"family.collector\",\"mode.tunnel_rest\"]')");
 v=await read(a.env,admin);assert.equal(v.tunnels,undefined);assert.equal(v.collector,undefined);
 const limited=await read(a.env,{...admin,permissions:["dashboard.view","customers.view"]});
 assert(limited.customers);assert.equal(limited.debt,undefined);assert.equal(limited.routers,undefined);assert.equal(limited.paybill,undefined);
 const html=renderToStaticMarkup(React.createElement(MemoryRouter,null,React.createElement(CentralOverview,{initial:limited,bn:true})));
 assert(html.includes("মোট গ্রাহক"));assert(!html.includes("VPN")&&!html.includes("কালেকশন")&&!html.includes("করণীয় সতর্কতা"));
 // One cash-month value, distinct advance, debt, expiry and alerts retained.
 const sample={...v,cash:{today:123,month:98765,advance:17},debt:{amount:21}};
 const render=(coveredPresence,bn=false)=>renderToStaticMarkup(React.createElement(MemoryRouter,null,React.createElement(CentralOverview,{initial:sample,bn,presence:{available:true,online:42,offline:9},coveredPresence})));
 const both=render({online:true,offline:true});assert.equal((both.match(/98,765/g)||[]).length,1);assert(!both.includes("Revenue this month"));assert(both.includes("Advance")&&both.includes("Actionable alerts")&&both.includes("Expired accounts")&&both.includes("Collected today"));
 assert(!both.includes("<small>Online</small>")&&!both.includes("<small>Offline</small>"));
 const half=render({online:true,offline:false});assert(!half.includes("<small>Online</small>")&&half.includes("<small>Offline</small>"));
 const standalone=render(undefined);assert(standalone.includes("<small>Online</small>")&&standalone.includes("<small>Offline</small>"));
 const bangla=render({online:true,offline:true},true);assert.equal((bangla.match(/৯৮,৭৬৫/g)||[]).length,1);assert(!bangla.includes("চলতি মাসের আয়"));assert(bangla.includes("করণীয় সতর্কতা"));
 console.log("PASS Central Overview deduplication, independent finance cohorts, authorized fallback and warning SSR EN/BN");

 assert.equal(await read(a.env,{...admin,permissions:["dashboard.view"]}),null);
 assert.equal(await read(a.env,{...admin,role:"staff"}),null);a.s.exec("INSERT INTO enterprise_staff_scopes(staff_id) VALUES(7)");assert.equal(await read(a.env,admin),null);a.s.exec("DELETE FROM enterprise_staff_scopes");
 central.s.exec("INSERT INTO saas_enterprise_controls VALUES('alpha','feature.central_overview','locked')");assert.equal(await read(a.env,admin),null);central.s.exec("DELETE FROM saas_enterprise_controls");
 await assert.rejects(()=>read({...a.env,PAYMENT_POLICY_TENANT_ID:"beta"},admin));
 a.s.exec("DROP TABLE network_devices");assert.equal((await read(a.env,admin)).olt,null);
 const input=(scope,confirm,count="1")=>{const f=new FormData();for(const [k,v] of Object.entries({intent:"tariff-default-all",package_id:"1",scope,preview_count:count,saved_rates:"100/80/130",...(confirm?{confirm_default_all:"on"}:{})}))f.set(k,v);return f};
 await assert.rejects(()=>save(a.DB,admin,input("branch:1",true)));await assert.rejects(()=>save(a.DB,admin,input("global",false)));
 await assert.rejects(()=>save(a.DB,admin,input("global",true,"2")));assert.equal(a.s.prepare("SELECT count(*) n FROM erp_audit_logs").get().n,0);
 await save(a.DB,admin,input("global",true));assert(a.s.prepare("SELECT 1 FROM package_tariff_rates WHERE package_id=2 AND scope='branch:1'").get());assert.deepEqual({...a.s.prepare("SELECT monthly_minor,use_global FROM package_tariff_rates WHERE package_id=1 AND scope='branch:1'").get()},{monthly_minor:200,use_global:1});
 console.log("PASS central overview: opt-in/locked/scoped roles, two isolated tenants, finance, router/tunnel freshness, OLT, collector, PON incidents, redaction, failure recording, missing data and tariff confirmation");
})().catch(e=>{console.error(e);process.exitCode=1});
