import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import ts from 'typescript';
import worker from '../apps/control-plane/worker.mjs';
import {grantSubscriptionAccess,accessPeriod,effectiveClientLimit} from '../apps/control-plane/subscription-access.mjs';

const load=(path,imports={})=>{
 const module={exports:{}};
 const js=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 new Function('exports','module','require',js)(module.exports,module,key=>{if(!Object.hasOwn(imports,key))throw Error('Unexpected import '+key+' from '+path);return imports[key]});
 return module.exports;
};
function wrap(sqlite){
 const statement=(sql,args=[])=>({bind:(...values)=>statement(sql,values),first:async()=>sqlite.prepare(sql).get(...args)||null,all:async()=>({results:sqlite.prepare(sql).all(...args)}),run:async()=>{const r=sqlite.prepare(sql).run(...args);return {meta:{changes:r.changes,last_row_id:Number(r.lastInsertRowid)}}}});
 return {prepare:sql=>statement(sql),batch:async statements=>{sqlite.exec('BEGIN');try{const result=[];for(const s of statements)result.push(await s.run());sqlite.exec('COMMIT');return result}catch(error){sqlite.exec('ROLLBACK');throw error}}};
}
const hash=async value=>Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))).toString('hex');

// Real isolated control-plane schema; there is no ERP/customer database binding.
const control=new DatabaseSync(':memory:');control.exec(readFileSync('apps/control-plane/schema.sql','utf8'));
control.exec(`
 INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES('issuer','Issuer','active'),('tenant-a','Alpha','active'),('tenant-b','Beta','active');
 INSERT INTO saas_limits VALUES('tenant-a','clients',25),('tenant-b','clients',0);
 INSERT INTO saas_services(tenant_id,service_id,name_en,name_bn,enabled) VALUES('issuer','free','Free service','Free service',1),('issuer','premium','Premium','Premium',1);
 INSERT INTO saas_service_plans(tenant_id,service_id,plan_id,name_en,name_bn,billing_cycle,currency,price_minor,client_limit,trial_days,enabled)
 VALUES('issuer','free','basic','Basic','Basic','monthly','BDT',0,100,0,1),('issuer','premium','pro','Pro','Pro','monthly','BDT',10000,50,10,1);
 INSERT INTO saas_client_memberships(tenant_id,email,enabled) VALUES('tenant-a','a@example.test',1),('tenant-b','b@example.test',1);
 INSERT INTO saas_client_businesses(tenant_id,business_id,display_name,slug) VALUES('tenant-a','a-one','Private Alpha','a-one'),('tenant-a','a-two','Second Alpha','a-two'),('tenant-b','b-one','Private Beta','b-one');
 INSERT INTO saas_subscriptions(tenant_id,subscription_id,business_id,catalog_tenant_id,service_id,plan_id) VALUES('tenant-a','legacy-free','a-one','issuer','free','basic');
 INSERT INTO saas_invoices(tenant_id,invoice_id,subscription_id,amount_minor,currency,billing_cycle,period_start_ms,period_end_ms,due_at_ms) VALUES('tenant-a','legacy-zero','legacy-free',0,'BDT','monthly',1,1000,1);
`);
const db=wrap(control),now=Date.UTC(2026,0,31,12),free={tenant:'tenant-a',email:'a@example.test',business:'a-one',issuer:'issuer',service:'free',plan:'basic',revision:1,kind:'free',now};
assert.equal(accessPeriod({price_minor:0,billing_cycle:'monthly'},'free',now),Date.UTC(2026,1,28,12));
assert.equal(effectiveClientLimit(null,0),0);assert.equal(effectiveClientLimit(100,25),25);
await grantSubscriptionAccess(db,free);
const expiry=control.prepare("SELECT valid_until_ms FROM saas_subscriptions WHERE subscription_id='legacy-free'").get().valid_until_ms;
assert.equal(control.prepare("SELECT status FROM saas_invoices WHERE invoice_id='legacy-zero'").get().status,'void','Old zero invoice is voided, never marked paid');
assert.equal(control.prepare("SELECT client_limit FROM saas_subscription_access WHERE kind='free'").get().client_limit,25);
await grantSubscriptionAccess(db,{...free,now:now+1000});
assert.equal(control.prepare("SELECT valid_until_ms FROM saas_subscriptions WHERE subscription_id='legacy-free'").get().valid_until_ms,expiry,'Free retries cannot extend access');
assert.equal(control.prepare('SELECT count(*) n FROM saas_payment_receipts').get().n,0);
assert.equal(control.prepare("SELECT max_count FROM saas_limits WHERE tenant_id='tenant-a' AND resource_key='clients'").get().max_count,25);
const trial={...free,service:'premium',plan:'pro',kind:'trial'};
await grantSubscriptionAccess(db,trial);
assert.equal(control.prepare("SELECT valid_until_ms-issued_at_ms duration FROM saas_subscription_access WHERE kind='trial'").get().duration,10*86400000);
await assert.rejects(grantSubscriptionAccess(db,{...trial,business:'a-two'}),'A second business cannot restart the tenant/service trial');
assert.equal(control.prepare("SELECT count(*) n FROM saas_subscriptions WHERE business_id='a-two'").get().n,0,'Rejected grant rolls back subscription creation');
await assert.rejects(grantSubscriptionAccess(db,{...free,tenant:'tenant-b',email:'b@example.test',business:'a-two'}),'Cross-tenant business fails foreign-key ownership');
await assert.rejects(grantSubscriptionAccess(db,{...free,business:'a-two',revision:99}));
assert.throws(()=>control.exec("UPDATE saas_subscription_access SET client_limit=1000"),/immutable/);
assert.throws(()=>control.exec('DELETE FROM saas_subscription_access'),/immutable/);

const master='https://master.example.test',client='https://client.example.test',demo='https://demo.example.test';
const env={CONTROL_DB:db,MASTER_ORIGIN:master,MASTER_ACCESS_AUD:'master-aud',MASTER_EMAIL_ALLOWLIST:'admin@example.test',SAAS_CLIENT_ORIGIN:client,SAAS_CLIENT_ACCESS_AUD:'client-aud',SAAS_DEMO_ORIGIN:demo,PLATFORM_CATALOG_TENANT_ID:'issuer'};
Object.defineProperty(env,'DB',{get(){throw Error('Demo must never access an ERP database')}});
const masterCtx={access:{aud:'master-aud',getIdentity:async()=>({email:'admin@example.test'})}};
const post=(origin,path,entries,ctx=masterCtx)=>worker.fetch(new Request(origin+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(entries)}),env,ctx);
assert.equal((await post(client,'/client',{intent:'subscribe',business_id:'b-one',service_id:'free',plan_id:'basic',revision:'1'},{access:{aud:'client-aud',getIdentity:async()=>({email:'b@example.test'})}})).status,303,'Marketplace zero-price action reaches no-charge activation');
assert.equal(control.prepare("SELECT client_limit FROM saas_subscription_access WHERE tenant_id='tenant-b'").get().client_limit,0,'Zero tenant limit survives free activation');
assert.equal((await worker.fetch(new Request(master+'/tenants/demo-links?tenant_id=tenant-a'),env,{})).status,403);
const config=[['tenant_id','tenant-a'],['op','configure'],['revision','0'],['enabled','1'],['display_name','Alpha & Demo'],['max_hours','2'],['view','network'],['view','billing']];
assert.equal((await post(master,'/tenants/demo-links',config)).status,303);
const created=await post(master,'/tenants/demo-links',{tenant_id:'tenant-a',op:'create',hours:'1',label:'Prospect'});
assert.equal(created.status,200);
const link=(await created.text()).match(/https:\/\/demo\.example\.test\/demo\/[a-f0-9]{64}/)?.[0];assert.ok(link,'Token link is shown once');
const token=link.split('/').at(-1),saved=control.prepare("SELECT * FROM saas_demo_links WHERE tenant_id='tenant-a'").get();
assert.equal(saved.token_hash,await hash(token));assert.ok(!JSON.stringify(saved).includes(token));
const publicPage=await worker.fetch(new Request(link),env,{});assert.equal(publicPage.status,200,'First allowed view is used without requiring clients view');
const body=await publicPage.text();assert.match(body,/SYNTHETIC DATA/);assert.match(body,/Alpha &amp; Demo/);assert.ok(!body.includes('Private Alpha')&&!body.includes('Private Beta'));
assert.equal(publicPage.headers.get('Cache-Control'),'private, no-store');assert.equal(publicPage.headers.get('Referrer-Policy'),'no-referrer');
assert.equal((await worker.fetch(new Request(link+'?view=clients'),env,{})).status,404,'Disabled demo section stays hidden');
assert.equal((await worker.fetch(new Request(link,{method:'POST'}),env,{})).status,405);
assert.equal((await post(master,'/tenants/demo-links',{tenant_id:'tenant-b',op:'revoke',link_id:saved.link_id})).status,303);
assert.equal((await worker.fetch(new Request(link),env,{})).status,200,'Another tenant cannot revoke the link');
assert.equal((await post(master,'/tenants/demo-links',{tenant_id:'tenant-a',op:'revoke',link_id:saved.link_id})).status,303);
assert.equal((await worker.fetch(new Request(link),env,{})).status,404);
assert.equal((await post(master,'/tenants/demo-links',{tenant_id:'tenant-a',op:'revoke',link_id:saved.link_id})).status,303,'Revoke retry is harmless');
assert.throws(()=>control.prepare('UPDATE saas_demo_links SET revoked_at_ms=NULL WHERE link_id=?').run(saved.link_id),/revoked once/);
const expired='f'.repeat(64),old=Date.now()-7200000;
control.prepare('INSERT INTO saas_demo_links(link_id,tenant_id,token_hash,label,created_by,created_at_ms,expires_at_ms) VALUES(?,?,?,?,?,?,?)').run(crypto.randomUUID(),'tenant-a',await hash(expired),'Expired','fixture',old,old+3600000);
assert.equal((await worker.fetch(new Request(demo+'/demo/'+expired),env,{})).status,404);
assert.equal((await post(master,'/tenants/demo-links',{tenant_id:'tenant-a',op:'create',hours:'3',label:'Too long'})).status,409);
console.log('PASS: free/trial periods, legacy zero invoices, tenant limits and isolated expiring/revocable demos');

// Real retention SQL with isolated customer records and a verified-optical fixture.
const sqlite=new DatabaseSync(':memory:');sqlite.exec(`
 PRAGMA foreign_keys=ON;
 CREATE TABLE customers(id INTEGER PRIMARY KEY,name,client_code,status,expire_date,updated_at,archived_at,package_id,mikrotik_router_id,phone,mobile_number);
 CREATE TABLE staff(id INTEGER PRIMARY KEY,is_active);CREATE TABLE packages(id,mikrotik_router_id);
 CREATE TABLE erp_mikrotik_routers(id,is_active,branch_id,pop_id);CREATE TABLE customer_network_devices(customer_id,router_id,status);
 CREATE TABLE enterprise_staff_scopes(staff_id,branch_id,pop_id);CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);CREATE TABLE staff_direct_pop_scopes(staff_id,pop_id);
 CREATE TABLE customer_connection_state(customer_id,connection_status,offline_since,last_checked_at);
 CREATE TABLE customer_notification_consent(customer_id INTEGER PRIMARY KEY,sms_opt_in,whatsapp_opt_in,opted_in_at,opted_out_at,updated_at);
 CREATE TABLE tickets(id INTEGER PRIMARY KEY,ticket_number,customer_id,subject,description,priority,status,created_at DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE fixture_optical(customer_id,rx_power_dbm,last_seen_at DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key UNIQUE,module,action,description);CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key);CREATE TABLE role_permissions(role_id,permission_id,allowed);
 CREATE TABLE settings(key PRIMARY KEY,value);CREATE TABLE system_logs(id INTEGER PRIMARY KEY,level,category,message,entity_type,entity_id,staff_id,created_at DEFAULT CURRENT_TIMESTAMP);
 INSERT INTO staff VALUES(7,1);INSERT INTO roles VALUES(1,'admin');
 INSERT INTO customers VALUES(1,'First customer','A1','inactive','2020-01-01','v1',NULL,NULL,11,'01712345678',NULL),(2,'Other branch','B2','inactive','2020-01-01','v1',NULL,NULL,12,'01812345678',NULL);
 INSERT INTO erp_mikrotik_routers VALUES(11,1,10,1),(12,1,20,2);
 INSERT INTO enterprise_staff_scopes VALUES(7,10,1);INSERT INTO customer_notification_consent VALUES(1,1,1,NULL,NULL,NULL);
 INSERT INTO settings VALUES('sms_module_enabled','1');
`);
sqlite.exec(readFileSync('migrations/2026-11-30-phase2-customer-retention.sql','utf8'));
const businessDb=wrap(sqlite),businessEnv={DB:businessDb},actor={staffId:7,role:'admin',permissions:['*']};let enabled=true,readable=true,dispatches=0;
const auth={getStaffSession:async()=>actor,hasPermission:(a,p)=>a.permissions.includes('*')||a.permissions.includes(p),digestHex:hash,isSameOrigin:r=>r.headers.get('Origin')===new URL(r.url).origin,verifyPassword:async()=>false};
const scope=load('app/lib/customer-branch-scope.server.ts'),logic=load('app/lib/customer-retention.ts');
const layouts={readListLayout:async()=>({items:[]}),listFieldsGranted:()=>readable,listActionGranted:()=>true,listForStaff:async()=>({})};
const tables={mergeTable:async()=>({items:[]}),tableSettings:async()=>({})};
const sms={smsManualLiveAllowed:load('app/lib/sms.ts').smsManualLiveAllowed,isSmsModuleEnabled:async()=>sqlite.prepare("SELECT value FROM settings WHERE key='sms_module_enabled'").get().value==='1',getSmsConfig:async()=>({apiUrl:'https://sms.example.test'}),sendSms:async()=>{dispatches++;return {success:true}},SMS_GATEWAY_PRESETS:{},renderSmsTemplate:()=>{throw Error('Unexpected template')}};
const retention=load('app/lib/customer-retention.server.ts',{'./auth.server':auth,'./installation-identity.server':{installationTenant:async()=> 'tenant-a'},'./enterprise-controls.server':{featureEnabled:async()=>enabled},'./customer-branch-scope.server':scope,'./list-layout.server':layouts,'./ui-table.server':tables,'./smart-noc.server':{verifiedOpticalSource:'FROM customers c LEFT JOIN fixture_optical o ON o.customer_id=c.id WHERE ?=1 AND ?=0'},'./sms':sms,'./customer-retention':logic});
const request=new Request('https://erp.example.test/customer-retention');
enabled=false;await assert.rejects(retention.retentionAccess(businessEnv,request),e=>e.status===404);enabled=true;
readable=false;await assert.rejects(retention.retentionAccess(businessEnv,request),e=>e.status===403);readable=true;
const access=await retention.retentionAccess(businessEnv,request);
assert.match(access.scope,/enterprise_staff_scopes/,'Scoped admin receives no global bypass');
assert.deepEqual((await retention.retentionQueue(businessEnv,access,0)).rows.map(r=>r.id),[1]);
await assert.rejects(retention.retentionPreview(businessEnv,access,2),e=>e.status===404);
let review=await retention.retentionPreview(businessEnv,access,1);assert.equal(review.segment,'win_back');
const action={requestId:crypto.randomUUID(),snapshot:review.snapshot,kind:'ticket',outcome:'follow_up',note:'Customer requested a service review'};
await retention.recordRetentionAction(businessEnv,access,review,action);await retention.recordRetentionAction(businessEnv,access,review,action);
assert.equal(sqlite.prepare('SELECT count(*) n FROM tickets').get().n,1);
await assert.rejects(retention.recordRetentionAction(businessEnv,access,review,{...action,note:'Changed payload'}),e=>e.status===409);
assert.throws(()=>sqlite.exec("UPDATE customer_retention_actions SET score=0"),/immutable/);
await retention.recordRetentionAction(businessEnv,access,review,{...action,requestId:crypto.randomUUID(),kind:'outcome',outcome:'do_not_contact',note:'Customer requested no messages'});
assert.equal(sqlite.prepare('SELECT sms_opt_in FROM customer_notification_consent WHERE customer_id=1').get().sms_opt_in,0);
assert.deepEqual({...sqlite.prepare('SELECT status,expire_date FROM customers WHERE id=1').get()},{status:'inactive',expire_date:'2020-01-01'});

const api=load('app/routes/api.sms-send.tsx',{'../lib/auth.server':auth,'../lib/customer-branch-scope.server':scope,'../lib/list-layout.server':layouts,'../lib/ui-table.server':tables,'../lib/sms':sms,'../lib/sms-log.server':load('app/lib/sms-log.server.ts'),'../lib/sms-vault.server':{revealSmsGatewayCredentials:async()=>{throw Error('Unexpected credential disclosure')},sendSmsViaVault:async()=>{throw Error('Unexpected encrypted gateway dispatch')},smsGatewayConfigured:async()=>false,smsGatewayEnabled:async()=>false,setSmsGatewayEnabled:async()=>{throw Error('Unexpected gateway state change')},updateSmsGatewayCredentials:async()=>{throw Error('Unexpected gateway credential update')}},'../lib/customer-retention.server':retention});
const submit=async(id,snapshot)=>api.action({request:new Request('https://erp.example.test/api/sms-send',{method:'POST',headers:{Origin:'https://erp.example.test','Content-Type':'application/json'},body:JSON.stringify({customer_id:1,request_id:id,message:'Please contact support if you would like help.',purpose:'retention',retention_snapshot:snapshot})}),context:{cloudflare:{env:businessEnv}},params:{}});
review=await retention.retentionPreview(businessEnv,access,1);
assert.equal((await submit(crypto.randomUUID(),review.snapshot)).status,409);assert.equal(dispatches,0,'No consent means no dispatch');
sqlite.exec('UPDATE customer_notification_consent SET sms_opt_in=1,opted_out_at=NULL WHERE customer_id=1');review=await retention.retentionPreview(businessEnv,access,1);
sqlite.exec("UPDATE settings SET value='0' WHERE key='sms_module_enabled'");assert.equal((await submit(crypto.randomUUID(),review.snapshot)).status,403);assert.equal(dispatches,0,'Master OFF means no dispatch');
sqlite.exec("UPDATE settings SET value='1' WHERE key='sms_module_enabled'");
// Exercise the actual form adapter too. An extensionless import selects the obsolete .ts placeholder.
const formAdapter=load('app/routes/customer-retention.tsx',{
 '../components/StudioTable':{},'react-router':{},'react/jsx-runtime':{},'../lib/auth.server':auth,
 '../lib/customer-retention.server':retention,'./api.sms-send.tsx':api,'./customer-retention.css':{}
});
const fromForm=async(requestId)=>formAdapter.action({context:{cloudflare:{env:businessEnv}},params:{},request:new Request('https://erp.example.test/customer-retention',{method:'POST',headers:{Origin:'https://erp.example.test'},body:new URLSearchParams({customer_id:'1',request_id:requestId,op:'send_sms',snapshot:review.snapshot,note:'Please contact support if you would like help.'})})});
businessEnv.SMS_VAULT_LIVE_ENABLED="0";
assert.match((await fromForm(crypto.randomUUID())).message,/disabled/i);
assert.equal(dispatches,0);
delete businessEnv.SMS_VAULT_LIVE_ENABLED;
const sendId=crypto.randomUUID();assert.equal((await submit(sendId,review.snapshot)).status,200);
assert.match((await fromForm(sendId)).message,/confirmed|submitted/i);
assert.equal(dispatches,1,"Form retry must resolve the same accepted claim");assert.equal(dispatches,1);
assert.equal((await submit(sendId,review.snapshot)).status,200);assert.equal(dispatches,1,'Retry cannot submit twice');
assert.equal((await submit(crypto.randomUUID(),review.snapshot)).status,409);assert.equal(dispatches,1,'Retention has a 24-hour recipient cooldown');
const neutral={status:'active',expire_date:null,open_tickets:0,recent_tickets:0,connection_status:'offline',offline_since:'2020-01-01 00:00:00',last_checked_at:'2020-01-02 00:00:00',rx_power_dbm:null};
assert.equal(logic.retentionPriority(neutral,Date.UTC(2026,0,1)).score,0,'Old telemetry cannot create a current offline risk');
assert.equal(logic.retentionPriority({...neutral,expire_date:'2026-02-31'},Date.UTC(2026,5,1)).score,0,'Invalid dates cannot create expiry evidence');
assert.equal(logic.retentionPriority({...neutral,status:'terminated',open_tickets:10,rx_power_dbm:-30}).score,0,'Terminated customers are not marketing targets');
console.log('PASS: retention feature/field/scope gates, immutable actions, support deduplication, consent, master OFF and SMS cooldown');

const mobile=load('app/routes/settings.mobile-presentation.tsx',{'react-router':{},react:{},'react/jsx-runtime':{},'../lib/auth.server':auth,'../lib/mobile-presentation.server':{readMobileProfile:async()=>({profile:{},revision:'',menus:[]}),normalizeMobile:x=>x,mobileMenus:[]},'../components/expired-portal.css':{}});
await assert.rejects(mobile.loader({context:{cloudflare:{env:businessEnv}},request}),e=>e.status===403,'Enterprise-scoped admin cannot edit installation branding');
sqlite.exec('DELETE FROM enterprise_staff_scopes');assert.ok(await mobile.loader({context:{cloudflare:{env:businessEnv}},request}));
console.log('PASS: mobile branding rejects scoped administrators');

// Staff and customer entry points resolve the same tenant release as the Worker download.
const {androidDownloadLink,serveAndroidDownload}=load('app/lib/android-download.server.ts',{
 './installation-identity.server':{installationTenant:async env=>env.PAYMENT_POLICY_TENANT_ID||'owner_standalone'},
 './expired-portal':{httpsUrl:load('app/lib/expired-portal.ts',{'./expiry-design':load('app/lib/expiry-design.ts')}).httpsUrl}
});
const appRequest=new Request('https://example.test/mobile-app/android.apk');
const apkState={DB:wrap(sqlite),PAYMENT_POLICY_MODE:'central_managed',PAYMENT_POLICY_TENANT_ID:'tenant-a'};
assert.equal(await androidDownloadLink(apkState,appRequest),null);
sqlite.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run("mobile.presentation.tenant-a",JSON.stringify({android:"https://release.example.test/a.apk"}));
assert.equal(await androidDownloadLink(apkState,appRequest),"https://release.example.test/a.apk");
assert.equal((await serveAndroidDownload(apkState,appRequest)).headers.get("Location"),"https://release.example.test/a.apk");
assert.equal((await serveAndroidDownload({...apkState,PAYMENT_POLICY_TENANT_ID:"tenant-b"},appRequest)).status,404);
const legacy={DB:wrap(sqlite),MOBILE_APP_DOWNLOADS:{head:async()=>({size:3,httpEtag:'"abc"'}),get:async()=>({size:3,httpEtag:'"abc"',body:'apk'})}};
assert.equal(await androidDownloadLink(legacy,appRequest),"/mobile-app/android.apk");
assert.equal(await (await serveAndroidDownload(legacy,appRequest)).text(),"apk");
assert.equal(await (await serveAndroidDownload(legacy,new Request(appRequest,{method:"HEAD"}))).text(),"");
assert.equal(await androidDownloadLink({...legacy,MOBILE_APP_DOWNLOADS:{head:async()=>null}},appRequest),null);
console.log("PASS tenant Android release, missing artifact visibility, legacy APK GET and HEAD");

// Old installations can render the base settings cards before optional scope migrations.
const masterSettingsAccess=load("app/lib/master-settings-access.server.ts",{
 "./payment-tenant-policy.server":load("app/lib/payment-tenant-policy.server.ts"),
 "./enterprise-controls.server":{centralControls:async()=>{throw Error("Restricted staff must not load the registry")}},
 "./master-settings-groups":load("app/lib/master-settings-groups.ts"),
});
const unexpectedSettingsUi=()=>{throw Error("The restricted loader must not invoke settings form controls")};
const masterSettings=load("app/routes/settings.master.tsx",{
 "../components/LoadingSubmitButton":{LoadingSubmitButton:unexpectedSettingsUi,useSubmissionGuard:unexpectedSettingsUi},
 "../lib/ui-loading":{matchesSubmission:unexpectedSettingsUi},
 "../lib/module-access.server":(await import("./fixtures/cascade-route-fixture.cjs")).default.moduleAccess,
 "../lib/master-settings-access.server":masterSettingsAccess,
 "../lib/master-settings-groups":load("app/lib/master-settings-groups.ts"),
 "../lib/billing-vat.server":load("app/lib/billing-vat.server.ts",{
  "./billing-discount":load("app/lib/billing-discount.ts"),
  "./auth.server":auth,
  "./installation-identity.server":{installationTenant:async()=>{throw Error("Restricted staff must not resolve VAT tenant")}},
  "./master-settings-access.server":masterSettingsAccess,
  "./customer-release-fields":load("app/lib/customer-release-fields.ts"),
 }),
 "../../src/core/cacheLayer":{committedSummaryChange:()=>{throw Error("Restricted settings loader must not publish a mutation")}},
 "../lib/commercial-license-registry.server":{canManageLicenses:async()=>{throw Error("Restricted staff must not load the registry")}},
 "../lib/login-location.server":{loginLocationRequired:async()=>{throw Error("Do not read global settings for restricted staff")}},
 "react":{},"react/jsx-runtime":{},"react-router":{},
 "../lib/payment-settings-access.server":{settingsTabAccess:async()=>({payments:false,mfs:false,roles:false,settlements:false})},
 "../lib/invoice-presentation":{invoiceBrandPermission:"settings.invoice_brand.manage"},
 "../lib/export-guard.server":{},"../lib/enterprise-controls.server":{featureEnabled:async()=>false,canManageFeatures:async()=>false},
 "../lib/enterprise-inventory.server":{inventorySetupAccess:async()=>{throw Error("Restricted staff must not read inventory setup")},readInventorySetup:async()=>{throw Error("Restricted staff must not read inventory setup")}},
 "../lib/auth.server":{...auth,getStaffSession:async()=>({staffId:2,role:"manager",permissions:["settings.view","finance.journal.manage","ui.publish"]})},
 "../lib/use-ui-language":{},"../components/UnifiedSearchBar":{},"../components/SettingsWorkspaceNav":{}
});
const oldDb=new DatabaseSync(":memory:");
try {
 const result=await masterSettings.loader({request,context:{cloudflare:{env:{DB:wrap(oldDb)}}}});
 // 472c31da moved the three payment destinations out of the general card list.
 const visible=result.sections.map(x=>[x.to,x.show]);
 assert.deepEqual(visible,[["/modules/settings",true],["/staff-permissions",false],["/settings/customizer",false],["/settings/invoice-brand",false],["/settings/ai-constitution",false],["/settings/security-audit-monitor",false],["/storage-governance",false]]);
 const payments=["/settings/payments","/settings/payments?tab=mfs","/billing/payment-settlements"];
 const groups=load("app/lib/master-settings-groups.ts").masterGroupTargets;
 assert.deepEqual(groups.billing.filter(href=>payments.includes(href)),payments);
 assert.equal(new Set([...visible.map(([href])=>href),...payments]).size,10);
 const paths=readFileSync("app/routes.ts","utf8");
 for(const path of ["settings/payments","payments","billing/payment-settlements"])assert.ok(paths.includes('route("'+path+'"'));
 assert.match(readFileSync("app/routes/settings-payments.tsx","utf8"),/activeTab==="mfs"&&data\.canManageMfs/);
 assert.equal(Object.hasOwn(result,"canConfigureWallets"),false,"POP wallets live in Branch & POPs, not Master Settings");
 assert.equal(result.vatPreset,null);
 assert.equal(result.canPostJournal,false);
 assert.equal(result.loginLocationRequired,null);assert.equal(Object.hasOwn(result,"canManageLicenses"),false,"Ordinary ISP Settings no longer carries a License Manager capability; retained only in authorized System Hub");
 assert.equal(result.showInventorySetup,false);
 assert.equal(result.sections.find(x=>x.to==="/settings/customizer").show,false);
 assert.equal(result.sections.find(x=>x.to==="/settings/ai-constitution").show,false);
 assert.equal(result.sections.find(x=>x.to==="/settings/security-audit-monitor").show,false);
 assert.equal(result.sections.find(x=>x.to==="/modules/settings").show,true);
} finally {oldDb.close();}
console.log("PASS Master Settings legacy schema and destination permissions");
