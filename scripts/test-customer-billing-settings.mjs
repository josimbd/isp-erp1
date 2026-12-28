#!/usr/bin/env node
// Real settings route, guarded SQLite writes and automatic-disconnection delivery.
// All databases and component fetchers are isolated; never connects to a live ERP.
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {stripTypeScriptTypes} from 'node:module';
import {transform} from 'esbuild';
import ts from 'typescript';
import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';

const context=vm.createContext({Response,Request,URL,Headers,FormData,crypto,TextEncoder,TextDecoder,Date,Intl,console,setTimeout,clearTimeout});
const modules=new Map(),mocks={react:React,'react/jsx-runtime':jsxRuntime,'react-router':{Form(){},Link(){},useLoaderData(){},useActionData(){},useNavigation(){},useFetcher(){}}};
async function load(file){
 if(modules.has(file))return modules.get(file);
 let mock=mocks[file];
 if(path.basename(file) === 'use-ui-language.ts')mock={useUiLanguage:()=>({t:value=>value,language:'en'})};
 if(path.basename(file) === 'CustomerBillingSettings.tsx')mock={CustomerBillingSettings(){}};
 if(mock){const mod=new vm.SyntheticModule(Object.keys(mock),function(){for(const [k,v] of Object.entries(mock))this.setExport(k,v);},{context,identifier:file});modules.set(file,mod);return mod;}
 let code=readFileSync(file,'utf8');code=file.endsWith('.tsx')?(await transform(code,{loader:'tsx',format:'esm',jsx:'automatic'})).code:stripTypeScriptTypes(code,{mode:'strip'});
 const mod=new vm.SourceTextModule(code,{context,identifier:file,async importModuleDynamically(name,owner){
   assert.equal(name,'./cascade.server');
   assert.equal(owner.identifier,path.resolve('app/lib/auth.server.ts'));
   // The real bundled policy imports its JSON catalog and uses this fixture's DB.
   const {cascade}=await import('./fixtures/cascade-route-fixture.cjs').then(m=>m.default);
   const access=new vm.SyntheticModule(['cascade'],function(){this.setExport('cascade',cascade)},{context,identifier:name});
   await access.link(()=>assert.fail('Unexpected import from a bound module'));
   await access.evaluate();
   return access;
 }});modules.set(file,mod);
 await mod.link(async(specifier,owner)=>{if(mocks[specifier])return load(specifier);const base=path.resolve(path.dirname(owner.identifier),specifier);return load([base,base+'.ts',base+'.tsx'].find(existsSync)||base+'.ts');});return mod;
}
async function ns(file){const mod=await load(path.resolve(file));if(mod.status!=='evaluated')await mod.evaluate();return mod.namespace;}
const route=await ns('app/routes/customer-billing-date.tsx'),layouts=await ns('app/lib/list-layout.ts');
const grace=await ns('app/lib/customer-grace.ts'),autoOff=await ns('app/lib/scheduled-auto-off.server.ts');
const token='a'.repeat(64),now=Date.now(),day=delta=>new Date(now+6*3600000+delta*86400000).toISOString().slice(0,10);
function fixture(){
 const sql=new DatabaseSync(':memory:');
 sql.exec(`
 CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,client_code TEXT,username TEXT,package_id INTEGER,mikrotik_router_id INTEGER,expire_date TEXT,is_vip INTEGER,special_note TEXT,notes TEXT,updated_at TEXT,archived_at TEXT,status TEXT DEFAULT 'active',billing_status TEXT DEFAULT 'active',protocol_type TEXT DEFAULT 'pppoe',mikrotik_profile TEXT,pppoe_secret_ciphertext TEXT);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,mikrotik_profile_name TEXT);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER,connection_mode TEXT);
 CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,role TEXT,is_active INTEGER);
 CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER,revoked_after_ms INTEGER);
 CREATE TABLE roles(id INTEGER PRIMARY KEY);
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT);
 CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER);
 CREATE TABLE staff_role_assignments(staff_id INTEGER,role_id INTEGER);
 CREATE TABLE hrm_staff_permission_overrides(staff_id INTEGER,permission_id INTEGER,allowed INTEGER);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  ${process.getBuiltinModule('fs').readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8')}
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE erp_ui_publication(singleton INTEGER PRIMARY KEY,revision_id INTEGER);
 CREATE TABLE erp_ui_revisions(id INTEGER PRIMARY KEY,config_json TEXT);
 CREATE TABLE erp_ui_capabilities(resource_kind TEXT,resource_key TEXT,verb TEXT,permission_id INTEGER);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT,archived_at TEXT,due_date TEXT);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,customer_id INTEGER,invoice_id INTEGER,amount REAL,payment_status TEXT);
 CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER,is_active INTEGER);
 CREATE TABLE customer_mikrotik_service_desired(customer_id INTEGER PRIMARY KEY,manual_override INTEGER,desired_enabled INTEGER,last_error TEXT);
 CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY,customer_id INTEGER,router_id INTEGER,status TEXT,claimed_at TEXT,attempt_count INTEGER DEFAULT 0,completed_at TEXT,last_error TEXT,force_password INTEGER DEFAULT 0);
 CREATE TABLE mikrotik_ppp_profiles(router_id INTEGER,profile_name TEXT);
 CREATE TABLE system_logs(level TEXT,category TEXT,message TEXT,entity_type TEXT);
 CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);
 INSERT INTO erp_ui_revisions VALUES(1,'{"tables":[{"key":"clients","columns":[]},{"key":"billing","columns":[]}]}');
 INSERT INTO erp_ui_publication VALUES(1,1);
 INSERT INTO packages VALUES(1,10,'basic'),(2,20,'basic');
 INSERT INTO erp_mikrotik_routers VALUES(10,1,1,1,'router_agent'),(20,2,2,1,'router_agent');
 INSERT INTO mikrotik_router_agent_tokens VALUES(10,1);
 INSERT INTO mikrotik_ppp_profiles VALUES(10,'basic');
 INSERT INTO staff VALUES(100,'Scoped staff','staff@example.invalid','manager',1);
 INSERT INTO hrm_staff_account_controls VALUES(100,1,0);
 INSERT INTO roles VALUES(10);
 INSERT INTO permissions VALUES(1,'customers.view'),(2,'customers.update'),(3,'customers.expiry.extend'),(4,'customers.grace.manage'),(5,'denied.fixture');
 INSERT INTO role_permissions VALUES(10,1,1),(10,2,1),(10,3,1),(10,4,1);
 INSERT INTO staff_role_assignments VALUES(100,10);
 INSERT INTO staff_branch_scopes VALUES(100,1,1);
 INSERT INTO customers(id,name,client_code,username,package_id,mikrotik_router_id,expire_date,is_vip,special_note,notes,updated_at) VALUES(1,'Selected customer','JBD-1','selected',1,10,'2001-01-01',0,'Existing remarks','Private separate notes','2026-01-01'),(2,'Other branch','JBD-2','other',2,20,'2001-01-01',0,'Other remarks','Other private notes','2026-01-01');
 INSERT INTO invoices VALUES(1,1,600,'unpaid',NULL,'2001-01-01');
 INSERT INTO payments VALUES(1,1,1,100,'completed');
 `);
 sql.exec(readFileSync('migrations/2026-11-29-role-active-status.sql', 'utf8'));
 sql.exec(readFileSync('migrations/0011_customer_audit_logs.sql','utf8'));
 sql.exec("ALTER TABLE customers ADD COLUMN billing_day INTEGER; ALTER TABLE invoices ADD COLUMN billing_period TEXT; ALTER TABLE invoices ADD COLUMN issue_date TEXT; ALTER TABLE payments ADD COLUMN discount_amount REAL DEFAULT 0;");
 sql.exec("ALTER TABLE roles ADD COLUMN role_key TEXT; UPDATE roles SET role_key='manager' WHERE id=10");
 sql.exec(readFileSync('migrations/2026-12-01-staff-grace.sql','utf8'));
 sql.exec(readFileSync('migrations/2026-11-13_customer_connection_queue.sql','utf8'));
 const state={writes:0,beforeBatch:null,beforeRun:null};
 function statement(query,args=[]){return {query,args,bind(...values){return statement(query,values);},async first(){return sql.prepare(query).get(...args)||null;},async all(){return {results:sql.prepare(query).all(...args)};},async run(){if(state.beforeRun)state.beforeRun(query,sql);const result=sql.prepare(query).run(...args);state.writes++;return {success:true,meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}};}};}
 const db={prepare:statement,async batch(statements){if(state.beforeBatch){const before=state.beforeBatch;state.beforeBatch=null;before(sql);}sql.exec('BEGIN');try{const results=[];for(const s of statements)results.push(await s.run());sql.exec('COMMIT');return results;}catch(error){sql.exec('ROLLBACK');throw error;}}};
 const env={PAYMENT_POLICY_MODE:"owner_standalone",DB:db,CACHE:{async get(key){return key==='auth:session:'+token?JSON.stringify({staffId:100,createdAt:now-1000}):null;},async delete(){},async put(){}}};
 return {sql,db,env,state};
}
const row=f=>({...f.sql.prepare('SELECT * FROM customers WHERE id=1').get(),...(f.sql.prepare("SELECT 1 FROM sqlite_schema WHERE name='customer_release_fields'").get()?f.sql.prepare('SELECT assigned_to_staff_ids FROM customer_release_fields WHERE customer_id=1').get():{})});
const financial=f=>JSON.stringify([f.sql.prepare('SELECT * FROM invoices').all(),f.sql.prepare('SELECT * FROM payments').all()]);
const audit=f=>f.sql.prepare('SELECT * FROM customer_audit_logs').all();
const input=(f,request,id=1,mode='settings')=>({request,params:{customerId:String(id),mode},context:{cloudflare:{env:f.env}}});
const req=(method='GET',body,headers={})=>new Request('https://erp.example.invalid/customers/1/billing-date/settings?from=billing&format=json',{method,headers:{Authorization:'Bearer '+token,...(method==='POST'?{Origin:'https://erp.example.invalid','Content-Type':'application/json'}:{}),...headers},...(body!==undefined?{body:typeof body==='string'?body:JSON.stringify(body)}:{})});
async function view(f,id=1,mode='settings'){const response=await route.loader(input(f,req(),id,mode));return {status:response.status,data:await response.json()};}
async function save(f,changes,extra={}){const original=await view(f);const response=await route.action(input(f,req('POST',{customer_id:1,version:original.data.version,changes,...extra})));return {status:response.status,data:await response.json()};}
function layout(f,list,id,changes){const items=layouts.initialItems(list).map(item=>item.id===id?{...item,...changes}:item);f.sql.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run('staff_list_layout_v1:'+list,JSON.stringify({version:3,revision:1,rosterVersion:4,rosterOrder:'custom',items}));}
// Lazy, exact-customer, scoped projection; optional fields never fabricate a value.
{
 const f=fixture(),got=await view(f);assert.equal(got.status,200);assert.equal(got.data.customer_id,1);assert.equal(got.data.customer.username,'selected');assert.equal(got.data.values.remarks,'Existing remarks');assert.equal(got.data.values.isVip,false);assert.equal(got.data.back,'/billing/list');assert.equal(got.data.version.length,64);assert.equal(f.state.writes,0);assert.ok(!JSON.stringify(got.data).includes('Private separate notes'));
 assert.equal((await view(f,2)).status,404);assert.equal((await view(f,0)).status,404);assert.equal((await view(f,1,'bad')).status,404);
 const denied=await route.loader(input(f,new Request(req().url)));assert.equal(denied.status,401);
 f.sql.exec('INSERT INTO hrm_staff_permission_overrides VALUES(100,3,0),(100,4,0)');const readonly=await view(f);assert.equal(readonly.data.editable.expiry,false);assert.equal(readonly.data.editable.graceUntil,false);assert.equal('graceUntil' in readonly.data.values,false);assert.equal((await save(f,{expiry:day(2)})).status,403);
 assert.equal((await save(f,{customer_id:2})).status,400);
}
// Actual saved source grants apply even from another page; hiding a control is presentation.
for(const list of ['clients','billing']){
 const f=fixture();layout(f,list,'extend-date',{permission:'denied.fixture'});assert.equal((await view(f)).data.editable.expiry,false);assert.equal((await save(f,{expiry:day(2)})).status,403);
 layout(f,list,'extend-date',{enabled:false,showByDefault:false});assert.equal((await save(f,{expiry:day(2)})).status,200);
 const id='c'+layouts.columnNames[list].indexOf('Expire Date');layout(f,list,id,{permission:'denied.fixture'});const hidden=await view(f);assert.equal('expiry' in hidden.data.values,false);assert.equal(hidden.data.editable.expiry,false);
}
{
 const f=fixture();f.sql.exec("INSERT INTO erp_ui_capabilities VALUES('field','customer.is_vip','view',5),('field','special_note','edit',5)");const got=await view(f);assert.equal('isVip' in got.data.values,false);assert.equal(got.data.editable.remarks,false);assert.equal(got.data.values.remarks,'Existing remarks');assert.equal((await save(f,{isVip:true})).status,403);assert.equal((await save(f,{remarks:'Forbidden'})).status,403);
}
// Strict changes, origin, dates and exact customer identity.
{
 const f=fixture(),before=row(f);
 for(const changes of [{expiry:'2026-02-30'},{expiry:day(-1)},{graceUntil:day(-1)},{isVip:1},{remarks:'x'.repeat(2001)},{remarks:'bad\u0000note'},{notes:'No'},{expiry:''}])assert.equal((await save(f,changes)).status,400,JSON.stringify(changes));
 assert.equal((await save(f,{isVip:true},{customer_id:2})).status,400);
 const current=await view(f);assert.equal((await route.action(input(f,req('POST',{customer_id:1,version:current.data.version,changes:{isVip:true}},{Origin:'https://evil.invalid'})))).status,403);
 assert.equal((await route.action(input(f,req('POST','{')))).status,400);assert.equal((await route.action(input(f,req('PUT',{})))).status,405);
 assert.deepEqual(row(f),before);assert.equal(audit(f).length,0);
}
// One atomic customer/grace/audit update. Financial and manual network state unchanged.
{
 const f=fixture(),money=financial(f);f.sql.exec("INSERT INTO customer_connection_control(customer_id,desired_state,sync_state,version,requested_pppoe_username,requested_by_staff_id) VALUES(1,'off','pending',7,'selected',100)");
 const network=JSON.stringify(f.sql.prepare('SELECT * FROM customer_connection_control').all());
 const result=await save(f,{expiry:day(2),graceUntil:day(3),isVip:true,remarks:' New remarks '});assert.equal(result.status,200,result.data.error);assert.equal(result.data.values.isVip,true);assert.equal(result.data.values.remarks,'New remarks');assert.equal(row(f).notes,'Private separate notes');assert.equal(row(f).expire_date,day(2));assert.equal(f.sql.prepare('SELECT value FROM settings WHERE key=?').get(grace.graceKey(1)).value,day(3));assert.equal(audit(f).length,1);assert.deepEqual(JSON.parse(audit(f)[0].changes_json).after,{expiry:day(2),graceUntil:day(3),isVip:true,remarks:'New remarks'});assert.equal(financial(f),money);assert.equal(JSON.stringify(f.sql.prepare('SELECT * FROM customer_connection_control').all()),network);
 assert.equal((await save(f,{expiry:day(1)})).status,400);assert.equal((await save(f,{graceUntil:null})).status,200);assert.equal((await view(f)).data.values.graceUntil,null);
 const writes=f.state.writes;assert.equal((await save(f,{isVip:true})).status,200);assert.equal(f.state.writes,writes,'No-op saves do not invent an audit or write');
}
// Compare-and-swap protects record, source policy, effective grant, revocation and scope at commit.
for(const mutation of [f=>f.sql.exec("UPDATE customers SET special_note='Concurrent note' WHERE id=1"),f=>f.sql.exec("UPDATE erp_ui_publication SET revision_id=2"),f=>f.sql.exec('INSERT INTO hrm_staff_permission_overrides VALUES(100,2,0)'),f=>f.sql.exec('UPDATE hrm_staff_account_controls SET revoked_after_ms=9999999999999'),f=>f.sql.exec('DELETE FROM staff_branch_scopes')]){
 const f=fixture();f.state.beforeBatch=()=>mutation(f);const result=await save(f,{isVip:true,graceUntil:day(2)});assert.equal(result.status,409,result.data.error);assert.equal(row(f).is_vip,0);assert.equal(audit(f).length,0);assert.equal(f.sql.prepare('SELECT value FROM settings WHERE key=?').get(grace.graceKey(1)),undefined);
}
{
 const f=fixture(),v=await view(f);f.sql.exec("UPDATE customers SET updated_at='concurrent' WHERE id=1");assert.equal((await save(f,{isVip:true},{version:v.data.version})).status,409);
 const failed=fixture(),before=row(failed);failed.sql.exec("CREATE TRIGGER audit_failure BEFORE INSERT ON customer_audit_logs BEGIN SELECT RAISE(ABORT,'fixture audit failure'); END");await assert.rejects(()=>save(failed,{isVip:true,graceUntil:day(2)}),/fixture audit failure/);assert.deepEqual(row(failed),before);assert.equal(failed.sql.prepare('SELECT value FROM settings WHERE key=?').get(grace.graceKey(1)),undefined);
 // Revoke while parsing an authenticated form: a new post-parsing timestamp must not reauthorize it.
 const race=fixture(),old=await view(race),request=req('POST',{customer_id:1,version:old.data.version,changes:{isVip:true}}),text=request.text.bind(request);
 request.text=async()=>{race.sql.prepare('UPDATE hrm_staff_account_controls SET revoked_after_ms=?').run(Date.now());return text();};assert.equal((await route.action(input(race,request))).status,409);assert.equal(row(race).is_vip,0);
}
// Existing expiry/grace HTML forms retain a scoped, versioned path.
{
 const f=fixture();for(const [mode,date] of [['expiry',day(4)],['grace',day(5)]]){const got=await view(f,1,mode);const form=new URLSearchParams({date,previous:mode==='expiry'?got.data.values.expiry:got.data.values.graceUntil||'',version:got.data.version});const request=req('POST',form.toString(),{'Content-Type':'application/x-www-form-urlencoded'});assert.equal((await route.action(input(f,request,1,mode))).status,200);}
 assert.equal((await save(f,{isVip:true})).status,200);
}
console.log('PASS: billing settings scope, field/action grants, identity, dates, CAS/revocation/policy races, atomic audit and financial preservation');
{
 const f=fixture(), expiry=await ns('app/lib/staff-grace-expiry.server.ts');
 f.sql.exec("CREATE TABLE expired_portal_requests(tenant_id,customer_id,kind,state,expires_at); INSERT INTO staff_grace_limits VALUES('owner_standalone','role:10',1,2,1,1)");
 const first=await view(f);
 assert.equal(first.data.graceAllowance.maxDays,2);
 assert.equal(first.data.graceAllowance.maxDate,day(1));
 assert.equal((await save(f,{graceUntil:day(2)})).status,400);
 assert.equal((await save(f,{graceUntil:{unit:'hours',quantity:49}})).status,400);
 const accepted=await save(f,{graceUntil:{unit:'hours',quantity:4}});
 assert.equal(accepted.status,200,accepted.data.error);
 assert.ok(Date.parse(accepted.data.values.graceUntil)>now+3*3600000);
 assert.equal((await save(f,{graceUntil:{unit:'days',quantity:1}})).status,400);
 assert.throws(()=>f.sql.exec("UPDATE staff_grace_grants SET actor_staff_id=1"),/immutable/);
 assert.throws(()=>f.sql.exec("DELETE FROM staff_grace_grants"),/immutable/);
 f.sql.exec("INSERT INTO staff_grace_limits VALUES('owner_standalone','staff:100',0,NULL,NULL,1)");
 assert.equal('graceUntil' in (await view(f)).data.values,false);
 assert.equal((await view(f,1,'grace')).status,403);
 const command=(db,router,id)=>db.prepare("INSERT INTO mikrotik_agent_commands(router_id,customer_id,status) SELECT ?,?,'pending' WHERE changes()=1").bind(router,id);
 await expiry.expireStaffGrace(f.env,Date.parse(accepted.data.values.graceUntil)+1,command);
 assert.equal(f.sql.prepare("SELECT count(*) n FROM mikrotik_agent_commands WHERE status='pending'").get().n,1);
 assert.equal(f.sql.prepare('SELECT desired_state FROM customer_connection_control').get().desired_state,'off');
 assert.equal(f.sql.prepare('SELECT count(*) n FROM staff_grace_deadlines').get().n,0);
}
for(const mutation of ["UPDATE invoices SET status='paid'","UPDATE customers SET is_vip=1","INSERT INTO customer_mikrotik_service_desired(customer_id,manual_override) VALUES(1,1)"]){
 const f=fixture(),expiry=await ns('app/lib/staff-grace-expiry.server.ts');
 f.sql.exec("CREATE TABLE expired_portal_requests(tenant_id,customer_id,kind,state,expires_at)");
 const r=await save(f,{graceUntil:{unit:'hours',quantity:1}});
 f.sql.exec(mutation);
 await expiry.expireStaffGrace(f.env,Date.parse(r.data.values.graceUntil)+1);
 assert.equal(f.sql.prepare('SELECT count(*) n FROM customer_connection_control').get().n,0);
}
console.log('PASS: role and staff grace limits, calendar boundary, hours, cycle count, append-only audit and debt recheck');

// The real auto-OFF candidate may become VIP after read; the final INSERT must recheck.
for(const protect of ['vip','grace','extension','settled','paid-with-discount','disabled','none']){
 const f=fixture(),when=new Date(day(0)+'T18:05:00Z'),autoDate=new Date(when.getTime()+6*3600000).toISOString().slice(0,10);let queued=0;
 f.sql.exec("INSERT INTO settings(key,value) VALUES('auto_off_enabled','true'),('auto_off_time_dhaka','00:05'),('auto_off_grace_days','0')");
 if(protect!=='none')f.state.beforeRun=(query,sql)=>{if(query.includes('INSERT OR IGNORE INTO customer_connection_control')){f.state.beforeRun=null;if(protect==='vip')sql.exec('UPDATE customers SET is_vip=1 WHERE id=1');
   else if(protect==='extension')sql.prepare('UPDATE customers SET expire_date=? WHERE id=1').run(day(8));
   else if(protect==='settled')sql.exec("UPDATE invoices SET status='paid'");
   else if(protect==='paid-with-discount')sql.exec('UPDATE payments SET discount_amount=500');
   else if(protect==='disabled')sql.exec("UPDATE customers SET status='inactive'");
   else sql.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run(grace.graceKey(1),autoDate);}};
 const result=await autoOff.runScheduledAutoOff(f.db,when,async()=>{queued++;});assert.equal(result.eligible,1);assert.equal(queued,protect==='none'?1:0);assert.equal(result.queued,protect==='none'?1:0);assert.equal(f.sql.prepare('SELECT count(*) n FROM customer_connection_control').get().n,protect==='none'?1:0);
}
// Execute the actual command-delivery block with SQLite; unrelated telemetry is outside this fixture.
const agentSource=readFileSync('workers/lib/mikrotik-agent.ts','utf8');
const deliverySource=agentSource.slice(agentSource.indexOf('  const commands: any[] = [];'),agentSource.indexOf('  let accountingRows:'));
assert.ok(deliverySource.includes('automaticOff')&&deliverySource.includes('controlValid'));
const deliveryCode=ts.transpileModule('async function deliver(env,pending,identity){const supportsProfileWarning=true,supportsDefaultProfile=false,operation=null;'+deliverySource+'return commands;} exports.deliver=deliver;',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const delivery={};vm.runInNewContext(deliveryCode,{exports:delivery,console,Date,Number,turboDeliveryProfile:async(_env,_customer,_router,_command,profile)=>profile,customerGraceSql:grace.customerGraceSql,dhakaDateString:()=>day(0),decryptPppoeSecret:()=>{throw Error('Fixture must not read a secret');}});
for(const kind of ['automatic','manual','legacy','legacy-manual'])for(const vip of [0,1]){
 const f=fixture(),money=financial(f);f.sql.prepare('UPDATE customers SET is_vip=? WHERE id=1').run(vip);
 f.sql.exec("INSERT INTO settings(key,value) VALUES('auto_off_enabled','true'),('auto_off_grace_days','0'); INSERT INTO mikrotik_agent_commands(id,customer_id,router_id,status) VALUES(1,1,10,'pending')");
 if(kind==='automatic'||kind==='manual')f.sql.prepare("INSERT INTO customer_connection_control(customer_id,desired_state,version,requested_pppoe_username,requested_by_staff_id) VALUES(1,'off',1,'selected',?)").run(kind==='manual'?100:null);
 else f.sql.prepare("INSERT INTO customer_mikrotik_service_desired VALUES(1,?,0,'Automatically disabled after expiry date')").run(kind==='legacy-manual'?1:0);
 const commands=await delivery.deliver({DB:f.db},{results:[{id:1,customer_id:1,force_password:0}]},{routerId:10});const blocked=vip===1&&(kind==='automatic'||kind==='legacy');assert.equal(commands.length,blocked?0:1,kind+' VIP='+vip);if(commands.length)assert.equal(commands[0].enabled,false);assert.equal(financial(f),money);assert.equal(row(f).status,'active');
}
console.log('PASS: actual auto-OFF final-write race, queued VIP delivery suppression and explicit manual OFF preservation');

// The actual dialog hook logic uses Router fetchers, never a raw HTML-route fetch.
const componentCode=ts.transpileModule(readFileSync('app/components/CustomerBillingSettings.tsx','utf8'),{fileName:'CustomerBillingSettings.tsx',compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},reportDiagnostics:true});
assert.equal(componentCode.diagnostics?.length||0,0);
const fixtureRecord={success:true,customer_id:1,customer:{id:1,name:'Selected customer',client_code:'JBD-1',username:'selected'},values:{expiry:day(-1),graceUntil:null,isVip:false,remarks:'Existing remarks'},editable:{expiry:true,graceUntil:true,isVip:true,remarks:true},today:day(0),expiryMin:day(0),version:'a'.repeat(64)};
const nodes=tree=>Array.isArray(tree)?tree.flatMap(nodes):tree&&typeof tree==='object'?[tree,...nodes(tree.props?.children)]:[];
const find=(f,match)=>nodes(f.tree).find(match);
const content=tree=>Array.isArray(tree)?tree.map(content).join(' '):tree&&typeof tree==='object'?content(tree.props?.children):tree==null||typeof tree==='boolean'?'':String(tree);
function ui(record=fixtureRecord){
 let owner,current;const loads=[],posts=[],published=[],fetchers=[];let closeCount=0,nativeCloseCount=0;
 const hook=()=>{const i=current.cursor++;return {i,old:current.hooks[i]};};
 const react={useState(initial){const {i,old}=hook(),slot=old||{value:typeof initial==='function'?initial():initial};current.hooks[i]=slot;return[slot.value,value=>{slot.value=typeof value==='function'?value(slot.value):value;owner.dirty=true;}];},useRef(initial){const {i,old}=hook();return current.hooks[i]=old||{current:initial};},useEffect(effect,deps){const {i,old}=hook(),changed=!old||deps.some((value,j)=>!Object.is(value,old.deps[j]));const slot=current.hooks[i]=old||{};if(changed){slot.deps=deps;current.effects.push(()=>{slot.cleanup?.();slot.cleanup=effect();});}}};
 react.useLayoutEffect=react.useEffect;
 const exports={};vm.runInNewContext(componentCode.outputText,{exports,requestAnimationFrame:fn=>fn(),HTMLElement:class{},console,require(name){
  if(name==='react')return react;
  if(name==='react/jsx-runtime')return{jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})};
  if(name==='react-router')return{useFetcher(){const {i,old}=hook();if(old)return old;const f={state:'idle',data:undefined,async load(url){loads.push(url);this.data=structuredClone(record);owner.dirty=true;},submit(body,options){posts.push({body:structuredClone(body),options});this.state='submitting';owner.dirty=true;return new Promise((resolve,reject)=>{this.resolve=resolve;this.reject=reject;});}};fetchers.push(f);return current.hooks[i]=f;}};
  if(name==='../lib/customer-grace')return grace;
  if(name==='./GracePeriodInput')return {GracePeriodInput(){}};
  if(name==='../lib/customer-updates')return{publishCustomerUpdate(id,change){published.push({id,change});}};
  if(name==='../lib/use-ui-language')return{useUiLanguage:()=>({language:'en'})};
  if(name.endsWith('.css'))return{};throw Error(name);
 }});
 function render(){current=owner;owner.cursor=0;owner.effects=[];owner.dirty=false;owner.tree=exports[owner.component](owner.props);for(const node of nodes(owner.tree))if(node.props?.ref)node.props.ref.current=node.type==='dialog'?{showModal(){},close(){nativeCloseCount++;}}:{focus(){},closest(){return null;}};for(const effect of owner.effects)effect();}
 return{loads,posts,published,get tree(){return owner.tree;},get closeCount(){return closeCount;},mount(component='CustomerBillingSettingsDialog',props={}){owner={component,props:{customerId:1,allowed:true,from:'billing',onClose(){assert.ok(nativeCloseCount>closeCount,"Native modal must close before returning focus");closeCount++;},...props},hooks:[],dirty:true};render();return this;},async flush(){for(let i=0;i<12;i++){await Promise.resolve();if(owner.dirty)render();}},edit(key,value){find(this,n=>n.props?.['data-billing-setting']===key).props.onChange({target:{value,checked:value}});},submit(){find(this,n=>n.type==='form').props.onSubmit({preventDefault(){}});},respond(data){const f=fetchers[1];f.data=data;f.state='idle';owner.dirty=true;f.resolve();},reject(){const f=fetchers[1];f.state='idle';owner.dirty=true;f.reject(Error('unknown fixture transport'));},unmount(){for(const slot of owner.hooks)slot?.cleanup?.();owner.dirty=false;}};
}
{
 const closed=ui().mount('CustomerBillingSettings');await closed.flush();assert.equal(closed.loads.length,0);assert.equal(find(closed,n=>n.type==='dialog'),undefined);
 const denied=ui().mount('CustomerBillingSettings',{allowed:false,isVip:undefined});await denied.flush();assert.equal(denied.loads.length,0);assert.equal(find(denied,n=>n.type==='button'),undefined);assert.ok(!content(denied.tree).includes('VIP'));
 const f=ui().mount();await f.flush();assert.deepEqual(f.loads,['/customers/1/billing-date/settings?from=billing&format=json']);assert.equal(f.posts.length,0);assert.equal(find(f,n=>n.props?.['data-billing-setting']==='expiry').props.min,day(0));
 f.edit('vip',true);await f.flush();f.submit();f.submit();await f.flush();assert.equal(f.posts.length,1);assert.deepEqual(f.posts[0].body,{customer_id:1,version:'a'.repeat(64),changes:{isVip:true}});assert.equal(f.posts[0].options.encType,'application/json');assert.equal(find(f,n=>n.props?.['data-menu-key']==='close-billing-settings').props.disabled,true);
 f.respond({...structuredClone(fixtureRecord),values:{...fixtureRecord.values,isVip:true},version:'b'.repeat(64)});await f.flush();assert.deepEqual(f.published,[{id:1,change:'billing-settings'}]);assert.match(content(f.tree),/settings saved/);assert.equal(f.closeCount,1);await f.flush();assert.equal(f.published.length,1);assert.equal(f.closeCount,1);
}
for(const outcome of ['conflict','null','foreign','reject']){
 const f=ui().mount();await f.flush();f.edit('vip',true);await f.flush();f.submit();await f.flush();if(outcome==='reject')f.reject();else f.respond(outcome==='null'?null:outcome==='foreign'?{...fixtureRecord,customer_id:2}:{success:false,error:'Record changed. Reload.'});await f.flush();assert.equal(f.published.length,0,outcome);assert.equal(find(f,n=>n.props?.['data-menu-key']==='save-billing-settings').props.disabled,true);const reload=find(f,n=>n.props?.['data-menu-key']==='reload-billing-settings');assert.ok(reload,outcome);assert.equal(find(f,n=>n.props?.['data-menu-key']==='close-billing-settings').props.disabled,false);f.submit();assert.equal(f.posts.length,1);reload.props.onClick();await f.flush();assert.equal(f.loads.length,2);
}
{
 const record=structuredClone(fixtureRecord);delete record.values.isVip;record.editable.isVip=false;record.editable.remarks=false;const f=ui(record).mount();await f.flush();assert.equal(find(f,n=>n.props?.['data-billing-setting']==='vip'),undefined);assert.equal(find(f,n=>n.props?.['data-billing-setting']==='remarks').props.readOnly,true);f.edit('expiry',day(-2));await f.flush();f.submit();await f.flush();assert.equal(f.posts.length,0);assert.match(content(f.tree),/valid extension/);
 const foreign=ui({...fixtureRecord,customer_id:2}).mount();await foreign.flush();assert.equal(find(foreign,n=>n.props?.['data-billing-setting']==='vip'),undefined);assert.match(content(foreign.tree),/different customer/);
 const unmounted=ui().mount();await unmounted.flush();unmounted.edit('vip',true);await unmounted.flush();unmounted.submit();unmounted.unmount();unmounted.respond({...fixtureRecord,version:'c'.repeat(64)});assert.equal(unmounted.published.length,0);
}
console.log('PASS: actual lazy fetcher dialog, selected-customer form, redaction, duplicate-submit guard, verified-only invalidation, null/conflict/uncertain outcomes and reload');

// A timed deadline is not a blank date. Only the explicit clear option removes it.
{
 const f=fixture(),money=financial(f),policy=await ns('app/lib/staff-grace.server.ts');
 const exact=policy.graceDeadline(day(0),now,{maxCount:null,maxDays:null,used:0});
 assert.equal(exact.ends,Date.parse(day(1)+'T00:00:00+06:00'));
 const timed=await save(f,{graceUntil:{unit:'hours',quantity:2}}),stored=timed.data.values.graceUntil;
 const form=async unit=>{
  const params=new URLSearchParams({graceUnit:unit,date:'',previous:stored,version:timed.data.version});
  return route.action(input(f,req('POST',params.toString(),{'Content-Type':'application/x-www-form-urlencoded'}),1,'grace'));
 };
 assert.equal((await form('date')).status,200);
 assert.equal((await view(f)).data.values.graceUntil,stored);
 assert.equal(f.sql.prepare('SELECT count(*) n FROM staff_grace_grants').get().n,1);
 assert.equal((await form('clear')).status,200);
 assert.equal((await view(f)).data.values.graceUntil,null);
 assert.equal(f.sql.prepare('SELECT count(*) n FROM staff_grace_deadlines').get().n,0);
 assert.equal(f.sql.prepare('SELECT count(*) n FROM staff_grace_grants').get().n,2);
 assert.equal(financial(f),money);
}
{
 const f=fixture();
 f.sql.prepare("UPDATE invoices SET issue_date=?,billing_period='2026-02'").run(day(0)+' 09:00:00');
 f.sql.prepare("INSERT INTO invoices(id,customer_id,amount,status,issue_date,billing_period) VALUES(2,1,500,'cancelled',?,'2026-03')").run(day(0)+' 10:00:00');
 assert.equal((await save(f,{graceUntil:day(1)})).status,200);
 assert.equal(f.sql.prepare('SELECT cycle FROM staff_grace_grants').get().cycle,'2026-02');
}
for (const change of ["UPDATE roles SET is_active=0",
 "INSERT INTO permissions VALUES(9,'*');INSERT INTO role_permissions VALUES(10,9,1);INSERT INTO hrm_staff_permission_overrides VALUES(100,3,0)"]){
 const f=fixture();f.state.beforeBatch=sql=>sql.exec(change);
 assert.equal((await save(f,{expiry:day(1)})).status,409);
 assert.equal(row(f).expire_date,'2001-01-01');
}
{
 const f=ui().mount();await f.flush();
 const field=find(f,node=>node.props?.onDuration);field.props.onDuration('hours',2);
 await f.flush();f.submit();await f.flush();
 assert.deepEqual(f.posts[0].body.changes,{graceUntil:{unit:'hours',quantity:2}});
 f.respond({success:false,error:'Record changed.'});await f.flush();
 find(f,node=>node.props?.['data-menu-key']==='reload-billing-settings').props.onClick();await f.flush();
 f.edit('expiry',day(3));await f.flush();f.submit();await f.flush();
 assert.deepEqual(f.posts[1].body.changes,{expiry:day(3)});
}
{
 const bulk=await ns('app/routes/api.customers-bulk.tsx'),f=fixture(),money=financial(f);
 f.sql.exec("CREATE TABLE customer_bulk_audit(actor_staff_id,actor_name,actor_email,action,summary,target_ids_json,affected_count)");
 const ids=[1];
 for(let index=3;index<=101;index++){
   f.sql.prepare("INSERT INTO customers(id,package_id,mikrotik_router_id,expire_date) VALUES(?,1,10,?)").run(index,index===3?day(5):null);
   ids.push(index);
 }
 const extend=async targets=>bulk.action(input(f,req('POST',{action:'extend-expiry',days:2,ids:targets})));
 assert.equal((await extend([1,2])).status,403);assert.equal(row(f).expire_date,'2001-01-01');
 assert.equal((await extend(ids)).status,200);assert.equal(row(f).expire_date,day(2));
 assert.equal(f.sql.prepare('SELECT count(*) n FROM customers WHERE expire_date=?').get(day(2)).n,99);
 assert.equal(f.sql.prepare('SELECT expire_date FROM customers WHERE id=3').get().expire_date,day(7));
 assert.equal(f.sql.prepare('SELECT count(*) n FROM customer_bulk_audit').get().n,1);
 assert.equal(financial(f),money);
}
console.log('PASS: Dhaka bulk extension for 100 customers, timed grace preservation and removal, exact deadline, same-day cycle, stale duration and authorization races.');

{
 const bulk=await ns('app/routes/api.customers-bulk.tsx'),f=fixture(),money=financial(f);
 f.sql.exec(`ALTER TABLE customers ADD COLUMN assigned_to TEXT;
   CREATE TABLE customer_bulk_audit(actor_staff_id,actor_name,actor_email,action,summary,target_ids_json,affected_count);
   INSERT INTO staff VALUES(101,'Local colleague','local@example.invalid','staff',1),(201,'Remote colleague','remote@example.invalid','staff',1);
   INSERT INTO staff_branch_scopes VALUES(101,1,1),(201,2,2);`);
 const assign=(ids,staffId)=>bulk.action(input(f,req('POST',{action:'assign-employee',ids,staffId})));
 assert.equal((await assign([1],201)).status,400);
 assert.equal((await assign([1,2],101)).status,403);
 assert.equal(row(f).assigned_to,null);
 f.state.beforeBatch=sql=>sql.exec("DELETE FROM staff_branch_scopes WHERE staff_id=101");
 assert.equal((await assign([1],101)).status,403);
 assert.equal(row(f).assigned_to,null);
 assert.equal(f.sql.prepare('SELECT count(*) n FROM customer_bulk_audit').get().n,0);
 f.sql.exec("INSERT INTO staff_branch_scopes VALUES(101,1,1)");
 assert.equal((await assign([1],101)).status,200);
 assert.equal(row(f).assigned_to,'Local colleague');
 assert.equal(f.sql.prepare('SELECT assigned_to FROM customers WHERE id=2').get().assigned_to,null);
 assert.equal(f.sql.prepare('SELECT count(*) n FROM customer_bulk_audit').get().n,1);
 assert.equal(financial(f),money);
 f.sql.close();
}
console.log('PASS bulk assignment scope and revocation race, all-or-nothing audit, no financial changes');

{
 const bulk=await ns('app/routes/api.customers-bulk.tsx'),f=fixture(),money=financial(f);
 f.sql.exec(`ALTER TABLE customers ADD COLUMN assigned_to TEXT;ALTER TABLE customers ADD COLUMN connected_by TEXT;
   CREATE TABLE customer_bulk_audit(actor_staff_id,actor_name,actor_email,action,summary,target_ids_json,affected_count);
   INSERT INTO staff VALUES(101,'Same colleague','local@example.invalid','staff',1),(102,'Same colleague','second@example.invalid','staff',1);
   INSERT INTO staff_branch_scopes VALUES(101,1,1),(102,1,1);`);
 f.sql.exec("CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);INSERT INTO reseller_wallet_installation VALUES(1,'fixture');");
 f.sql.exec(readFileSync("migrations/2026-12-22-customer-staff-identity.sql","utf8"));
 const assign=(ids,staffId)=>bulk.action(input(f,req('POST',{action:'assign-employee',ids,staffId})));
 assert.equal((await assign([1,2],102)).status,403);
 assert.equal((await assign([1],102)).status,200);
 assert.equal(row(f).assigned_to,'Same colleague');assert.equal(row(f).assigned_to_staff_ids,'[102]');
 f.state.beforeBatch=sql=>sql.exec("DELETE FROM staff_branch_scopes WHERE staff_id=101");
 assert.equal((await assign([1],101)).status,403);assert.equal(row(f).assigned_to_staff_ids,'[102]');
 assert.equal(f.sql.prepare('SELECT count(*) n FROM customer_bulk_audit').get().n,1);
 assert.equal(financial(f),money);f.sql.close();
}
console.log('PASS migrated ID-based bulk assignment, same-name distinction, stale scope rollback and no financial writes');
