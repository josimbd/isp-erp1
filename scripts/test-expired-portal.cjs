// Exercise the shipping resolver, editor, customer projection and SSR against isolated tenant databases.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const Module=require("node:module");
const {DatabaseSync}=require("node:sqlite");
const esbuild=require("esbuild");
const React=require("react");
const {renderToStaticMarkup}=require("react-dom/server");
function loadPortal(){
  const exports=["app/lib/expiry-design","app/lib/expiry-test.server","app/lib/expired-portal","app/lib/expired-portal-view.server","app/lib/expired-portal-admin.server","app/lib/billing-portal.server","app/lib/expired-portal-actions.server","app/components/ExpiredPortal"];
  const {outputFiles}=esbuild.buildSync({stdin:{contents:exports.map(p=>'export * from "./'+p+'"').join("\n"),resolveDir:process.cwd()},bundle:true,write:false,platform:"node",packages:"external",format:"cjs",jsx:"automatic"});
  const m=new Module(__filename,module);m.filename=__filename;m.paths=module.paths;m._compile(outputFiles[0].text,__filename);return m.exports;
}
function database(){
  const sql=new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys=ON");
  sql.exec(
    "CREATE TABLE staff(id INTEGER PRIMARY KEY,is_active,role); INSERT INTO staff VALUES(1,1,'admin'); CREATE TABLE staff_branch_scopes(staff_id);"+
    "CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id,name,status,archived_at); INSERT INTO pops VALUES(3,1,'POP A','active',NULL),(4,1,'POP B','active',NULL);"+
    "CREATE TABLE bw_resellers(id INTEGER PRIMARY KEY,name,status); INSERT INTO bw_resellers VALUES(5,'Reseller','active');"+
    "CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id,pop_id,is_active); INSERT INTO erp_mikrotik_routers VALUES(1,1,NULL,1),(2,1,3,1);"+
    "CREATE TABLE settings(key,value); INSERT INTO settings VALUES('organization_name','Fixture ISP'); CREATE TABLE customers(id INTEGER PRIMARY KEY,mikrotik_router_id,package_id,archived_at,mobile_number,phone,username,client_code,expire_date,name,status,billing_status,protocol_type,is_vip);"+
    "INSERT INTO customers VALUES(1,1,1,NULL,'01800000001',NULL,'private-main','C1','2020-01-01','Main','active','active','pppoe',0),(2,2,1,NULL,'01800000002',NULL,'private-pop','C2','2020-01-01','POP','active','active','pppoe',0);"+
    "CREATE TABLE customer_portal_auth(customer_id,is_enabled);INSERT INTO customer_portal_auth VALUES(2,1); CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id,name); INSERT INTO packages VALUES(1,NULL,'Fiber');"+
    "CREATE TABLE customer_network_devices(customer_id,router_id,status); CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id,amount REAL,status,archived_at,due_date,paid_date); INSERT INTO invoices VALUES(1,1,100,'unpaid',NULL,'2020-01-01',NULL),(2,2,200,'unpaid',NULL,'2020-01-01',NULL);"+
    "CREATE TABLE payments(id INTEGER PRIMARY KEY,customer_id,invoice_id,payment_status,amount,discount_amount); CREATE TABLE payment_checkout_attempts(invoice_id,status);"+
    "CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,provider,branch_id,pop_id,environment,status,activation_at_ms INTEGER,expiry_at_ms INTEGER); INSERT INTO payment_merchant_accounts VALUES(1,'SSLCOMMERZ',1,NULL,'live','verified',1,NULL),(2,'BKASH_PAYBILL',1,3,'live','verified',1,NULL);"+
    "CREATE TABLE payment_gateway_scopes(provider,branch_id,pop_id,portal,enabled); INSERT INTO payment_gateway_scopes VALUES('SSLCOMMERZ',1,NULL,'customer',1),('BKASH_PAYBILL',1,3,'customer',1),('manual_send_money',1,3,'customer',1);"+
    "CREATE TABLE payment_gateway_extended_scopes(merchant_account_id,tenant_id,portal_type,pop_id,reseller_id,is_enabled); INSERT INTO payment_gateway_extended_scopes VALUES(2,'owner_standalone','pop_client_portal',3,NULL,1);"+
    "CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);CREATE TABLE erp_ui_publication(singleton,revision_id);"
  );
  sql.exec("CREATE TABLE customer_connection_control(customer_id INTEGER PRIMARY KEY,desired_state,sync_state,version INTEGER,requested_pppoe_username,requested_by_staff_id,requested_at,last_error,next_retry_at,retry_count); CREATE TABLE customer_mikrotik_service_desired(customer_id,manual_override);");
  const migration=fs.readFileSync("migrations/2026-11-30_public_billing_portal.sql","utf8");sql.exec(migration);sql.exec(migration);
  sql.exec("INSERT INTO billing_hosted_links VALUES('owner_standalone',1,'https://main.example.invalid/pay','https://main.example.invalid'),('owner_standalone',2,'https://pop.example.invalid/pay','https://pop.example.invalid'); INSERT INTO billing_portal_preferences VALUES('owner_standalone',1,1)");
  const DB={prepare(q){const stmt=sql.prepare(q);let args=[];return{bind(...v){args=v;return this},async first(){return stmt.get(...args)||null},async all(){return {results:stmt.all(...args)}},async run(){return {meta:stmt.run(...args)}}}},async batch(rows){sql.exec("BEGIN");try{const results=[];for(const row of rows)results.push(await row.run());sql.exec("COMMIT");return results}catch(e){sql.exec("ROLLBACK");throw e}}};
  const CACHE={get:async k=>k.startsWith("client-auth:session:")?'{"customerId":2}':null};
  return {env:{DB,CACHE,PAYMENT_POLICY_MODE:"owner_standalone"},sql};
}
(async()=>{
  const p=loadPortal(),{env,sql}=database(),request=new Request("https://portal.example.invalid/settings/expired-access");
  for(const phone of ["01712345678","+8801712345678","008801712345678"]) assert.equal(p.maskedPhone(phone),"017****5678");
  async function save(scope,t,rev=0){const f=new FormData();Object.entries({op:"template",scope,template:JSON.stringify(t),revision:String(rev)}).forEach(([k,v])=>f.set(k,v));return p.editorWrite(env,request,f,1)}
  const project=id=>p.projectPortal(env,id,false);
  const system=await project(2);
  assert.equal(system.identity.name,"Fixture ISP");assert.deepEqual(system.blocks.find(b=>b.kind==="info").items,[{label:"Total due amount",value:"200"}]);
  assert.match(JSON.stringify(system),/pop\.example/);assert.doesNotMatch(JSON.stringify(system),/main\.example|private-pop|018000/);
  const t=p.defaultTemplate();t.overrides=true;t.identity.name="Main custom";t.identity.helplines="09000000001";t.blocks.push(p.newBlock("links","links"));
  t.links=[{id:"private",label:"Tenant private",url:"https://main.example.invalid/help",enabled:true,shared:false},{id:"help",label:"Published guide",url:"https://shared.example.invalid/guide",enabled:true,shared:true}];
  await save("tenant",t);
  let v=await project(2);assert.equal(v.identity.name,"Main custom");assert.match(JSON.stringify(v),/Published guide/);assert.doesNotMatch(JSON.stringify(v),/Tenant private|09000000001|main\.example/);
  assert.match(JSON.stringify(await project(1)),/Tenant private/);assert.doesNotMatch(JSON.stringify(await project(null)),/private-main|Tenant private|09000000001/);
  const local=p.defaultTemplate();local.enabled=true;local.branding=true;local.identity.name="My POP";local.identity.helplines="09000000002";
  local.blocks=[{...p.newBlock("manual","manual"),value:"09000000003"},p.newBlock("trx","evidence"),{...p.newBlock("info","fields"),fields:["mobile"]},{...p.newBlock("notice","hidden"),en:"Removed notice",enabled:false}];
  await save("pop:3",local);v=await project(2);const html=renderToStaticMarkup(React.createElement(p.ExpiredPortal,{portal:v,preview:true}));assert.match(html,/My POP/);assert.match(html,/018\*+0002/);assert.match(html,/09000000003/);assert.doesNotMatch(html,/Removed notice|Total due|Transaction ID|private-pop|01800000002/);
  const other={...local,identity:{...local.identity,name:"Other POP"}};await save("pop:4",other);assert.doesNotMatch(JSON.stringify(await project(2)),/Other POP/);
  const res={...local,identity:{...local.identity,name:"My reseller"}};await save("reseller:5",res);
  sql.exec("INSERT INTO expired_portal_reseller_customers VALUES('owner_standalone',2,5)");assert.equal((await project(2)).identity.name,"My reseller");
  res.branding=false;await save("reseller:5",res,1);v=await project(2);assert.equal(v.identity.name,"My POP");assert.doesNotMatch(JSON.stringify(v),/09000000003|09000000002/);
  sql.exec("DELETE FROM expired_portal_reseller_customers");const f=new URLSearchParams({code:"C2",mobile:"01800000002"});
  sql.prepare("INSERT INTO billing_lookup_limits(tenant_id,window_id,digest,hits) VALUES(?,?,?,1)").run("another-tenant",0,"fixture");
  const lookup=()=>p.publicBillLookup(env,new Request("https://portal.example.invalid/billing/lookup",{method:"POST",headers:{Origin:"https://portal.example.invalid"},body:f}));
  for(const phone of ["01800000002","+880 1800 000002","008801800000002"]){
    f.set("mobile",phone);
    const response=await lookup();assert.equal(response.status,200);
    const body=await response.text();assert.match(body,/My POP/);assert.match(body,/018\*+0002/);
    assert.doesNotMatch(body,/01800000002|8801800000002/);
  }
  f.set("mobile","01800000009");assert.equal((await lookup()).status,404);
  for(let i=4;i<10;i++)await lookup();assert.equal((await lookup()).status,429);
  async function action(block,value){return p.submitPortalAction(env,new Request("https://portal.example.invalid/api/client/expired-portal",{method:"POST",headers:{Origin:"https://portal.example.invalid",Authorization:"Bearer "+"0".repeat(64)},body:new URLSearchParams({block,value})}))}
  assert.equal((await action("evidence","Ref1234")).status,201);assert.equal((await action("evidence","Ref1234")).status,409);assert.equal(sql.prepare("SELECT count(*) n FROM payments").get().n,0);
  local.blocks=[{...p.newBlock("voucher","promo"),enabled:true,provider:"SAVE10",value:"10"}];await save("pop:3",local,1);
  assert.equal((await action("promo","SAVE10")).status,200);assert.equal((await action("promo","SAVE10")).status,409);assert.equal(sql.prepare("SELECT amount FROM invoices WHERE id=2").get().amount,190);
  local.blocks=[{...p.newBlock("grace","promise"),enabled:true,hours:2}];await save("pop:3",local,2);
  sql.exec("INSERT INTO customer_connection_control(customer_id,desired_state,sync_state,version,requested_pppoe_username) VALUES(2,'off','synced',1,'private-pop')");
  assert.equal((await action("promise","")).status,200);assert.equal(await p.dueForPortal(env,2),false);
  sql.exec("UPDATE expired_portal_requests SET expires_at=0 WHERE kind='grace'");await p.expirePortalPromises(env);
  assert.equal(sql.prepare("SELECT desired_state FROM customer_connection_control WHERE customer_id=2").get().desired_state,"off");assert.equal((await action("promise","")).status,409);
  local.blocks=[];await save("pop:3",local,3);assert.deepEqual((await project(2)).blocks,[]);assert.equal((await action("promo","SAVE10")).status,404);
  await assert.rejects(save("pop:3",local,3),e=>e.status===409);
  t.overrides=false;await save("tenant",t,1);assert.equal((await project(2)).identity.name,"Main custom");await assert.rejects(save("pop:3",local,3),e=>e.status===409);
  assert.throws(()=>p.parseTemplate({...t,links:[{...t.links[0],url:"file:///tmp/local"}]}));
  assert.equal((await p.projectPortal(database().env,2,false)).identity.name,"Fixture ISP");
  await assert.rejects(p.projectPortal({...env,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"other",PAYMENT_POLICY_DB:env.DB},2,false));
  assert.equal(sql.prepare("SELECT hits FROM billing_lookup_limits WHERE tenant_id='another-tenant'").get().hits,1);
  // Verify new JSON through the real save/read path without changing the legacy template fixtures.
  sql.exec("ALTER TABLE customers ADD COLUMN monthly_bill REAL; UPDATE customers SET monthly_bill=500; ALTER TABLE invoices ADD COLUMN invoice_number TEXT; UPDATE invoices SET invoice_number='INV-TEST'; ALTER TABLE payments ADD COLUMN payment_date TEXT;");
  sql.exec("INSERT INTO payments VALUES(10,1,1,'completed',25,0,'2026-12-01')");
  const skin=p.newDesign();
  Object.assign(skin,{theme:"Dark",title:"{name} / {customer_code}",message:"{package} {username} {monthly_bill} {due} {expiry_date}",showNotice:true,notice:"Call {phone}",footer:"{company}",phone:"01234567890",showPackage:false});
  const tenantDesign={...t,design:skin,blocks:[{...p.newBlock("info","client"),fields:["due","client","package","expiry"]}]};
  await save("tenant",tenantDesign,2);
  const full=await p.projectPortal(env,1,true);
  assert.equal(full.design.title,"Main / C1");
  assert.equal(full.design.message,"— — 500 75 2020-01-01");
  assert.equal(full.design.lastPaid,"2026-12-01");
  assert.equal(full.design.invoices[0].amount,"75.00");
  assert.equal(full.design.footer,"Main custom");
  assert.doesNotMatch(JSON.stringify(full),/private-main|Fiber|\{username\}/);
  assert.doesNotMatch(JSON.stringify(await project(null)),/Main \/ C1|01234567890|INV-TEST|private-main/);
  assert.doesNotMatch(JSON.stringify(await project(1)),/Main \/ C1|2026-12-01|INV-TEST/);
  assert.doesNotMatch(JSON.stringify(await project(2)),/01234567890/);
  for(const invalid of [{color:"url(x)"},{theme:"constructor"},{title:"<script>"},{message:"{password}"},{invoices:"yes"}]){
    assert.throws(()=>p.parseTemplate({...tenantDesign,design:{...skin,...invalid}}));
  }
  const search=new FormData();search.set("query","C1");
  const matches=await (await p.testCustomer(env,{role:"super_admin"},search)).json();
  assert.equal(matches.customers.length,1);
  assert.equal(matches.customers[0].mobile,"018****0001");
  const preview=renderToStaticMarkup(React.createElement(p.ExpiredPortal,{portal:full,preview:true}));
  assert.match(preview,/Main \/ C1/);assert.doesNotMatch(preview,/href=|<form/);
  skin.auto=false;skin.invoices=false;skin.lastPaid=false;
  await save("tenant",tenantDesign,3);
  assert.doesNotMatch(JSON.stringify(await p.projectPortal(env,1,true,true)),/C1|INV-TEST|01234567890/);
  assert.doesNotMatch(JSON.stringify(await p.projectPortal(env,1,true)),/INV-TEST|2026-12-01/);
  console.log("PASS expiry designs, tags, hidden fields, authenticated invoices, preview, masked search, auto recognition OFF.");
  console.log("PASS expired portal resolution, separate tenant databases, explicit merchant and manual scope, public proof and throttling, SSR field hiding, revisions, TrxID and voucher replay.");
})().catch(e=>{console.error(e);process.exitCode=1});
