#!/usr/bin/env node
// A line restored by payment renewal must follow the next due cycle again.
// In-memory SQLite only; never connects to a live ERP, D1 or router.
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {stripTypeScriptTypes} from 'node:module';
const repo=path.resolve('.');
const ctx=vm.createContext({Date,Intl,console,Number,String,Boolean,Object,JSON,Error});
const mods=new Map();
async function load(file){
 if(mods.has(file))return mods.get(file);
 if(path.basename(file)==='customer-connection.server.ts'){
  const src=readFileSync(file,'utf8');const start=src.indexOf('export async function linkedCustomerRouter');const end=src.indexOf('export async function customerConnectionRead');
  const code=stripTypeScriptTypes('type RouterLink=any;\n'+src.slice(start,end),{mode:'strip'});
  const m=new vm.SourceTextModule(code,{context:ctx,identifier:file});mods.set(file,m);await m.link(()=>{throw Error('no import')});return m;
 }
 const m=new vm.SourceTextModule(stripTypeScriptTypes(readFileSync(file,'utf8'),{mode:'strip'}),{context:ctx,identifier:file});mods.set(file,m);
 await m.link(async(spec,owner)=>{const b=path.resolve(path.dirname(owner.identifier),spec);return load([b,b+'.ts'].find(existsSync));});return m;
}
const mod=await load(path.join(repo,'app/lib/scheduled-auto-off.server.ts'));await mod.evaluate();
const {runScheduledAutoOff}=mod.namespace;
function fixture(portal){
 const sql=new DatabaseSync(':memory:');
 sql.exec(`CREATE TABLE customers(id INTEGER PRIMARY KEY,username TEXT,package_id INTEGER,mikrotik_router_id INTEGER,expire_date TEXT,is_vip INTEGER DEFAULT 0,archived_at TEXT,status TEXT DEFAULT 'active',billing_status TEXT DEFAULT 'active',protocol_type TEXT DEFAULT 'pppoe');
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER,connection_mode TEXT);
 CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER,is_active INTEGER);
 CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
 CREATE TABLE customer_mikrotik_service_desired(customer_id INTEGER PRIMARY KEY,manual_override INTEGER,desired_enabled INTEGER);
 CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT,archived_at TEXT,due_date TEXT);
 CREATE TABLE payments(id INTEGER PRIMARY KEY,customer_id INTEGER,invoice_id INTEGER,amount REAL,discount_amount REAL DEFAULT 0,payment_status TEXT);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
 CREATE TABLE system_logs(level TEXT,category TEXT,message TEXT,entity_type TEXT);
 INSERT INTO packages VALUES(1,10); INSERT INTO erp_mikrotik_routers VALUES(10,1,1,1,'router_agent'); INSERT INTO mikrotik_router_agent_tokens VALUES(10,1);
 INSERT INTO customers(id,username,package_id,mikrotik_router_id,expire_date) VALUES(1,'selected',1,10,'2026-02-01');
 INSERT INTO settings VALUES('auto_off_enabled','true'),('auto_off_time_dhaka','00:05'),('auto_off_grace_days','0');`);
 sql.exec(readFileSync(path.join(repo,'migrations/2026-11-13_customer_connection_queue.sql'),'utf8'));
 if(portal)sql.exec("CREATE TABLE expired_portal_requests(tenant_id TEXT,customer_id INTEGER,invoice_id INTEGER,kind TEXT,state TEXT,expires_at INTEGER,connection_version INTEGER)");
 const st=(q,a=[])=>({bind:(...v)=>st(q,v),first:async()=>sql.prepare(q).get(...a)||null,all:async()=>({results:sql.prepare(q).all(...a)}),run:async()=>{const r=sql.prepare(q).run(...a);return {meta:{changes:Number(r.changes)}};}});
 return {sql,db:{prepare:st}};
}
// Previous cycle: auto OFF (v1), payment renewal ON acknowledged (v2), invoice paid, expiry extended.
function renewed(f,{actor=null,sync='synced'}={}){
 f.sql.prepare("INSERT INTO customer_connection_control(customer_id,desired_state,sync_state,version,requested_pppoe_username,requested_by_staff_id,last_synced_state) VALUES(1,'off','synced',1,'selected',NULL,'off')").run();
 f.sql.prepare("UPDATE customer_connection_control SET desired_state='on',sync_state=?,version=2,requested_by_staff_id=?,last_synced_state=? WHERE customer_id=1").run(sync,actor,sync==='synced'?'on':'off');
 f.sql.exec("INSERT INTO invoices VALUES(1,1,500,'paid',NULL,'2026-01-01'); INSERT INTO payments VALUES(1,1,1,500,0,'completed');");
 // Next cycle unpaid and the paid month has run out.
 f.sql.exec("INSERT INTO invoices VALUES(2,1,500,'unpaid',NULL,'2026-02-01')");
}
const when=new Date('2026-02-02T18:05:00Z'); // 00:05 Dhaka, 3 Feb
async function run(f){const q=[];const r=await runScheduledAutoOff(f.db,when,async(_d,router,id)=>{q.push([router,id]);});return {r,q,ctrl:f.sql.prepare('SELECT * FROM customer_connection_control WHERE customer_id=1').get()};}
const cases=[
 ['first cycle',f=>f.sql.exec("INSERT INTO invoices VALUES(2,1,500,'unpaid',NULL,'2026-02-01')"),1],
 ['after payment renewal',f=>renewed(f),1],
 ['staff ON wins',f=>renewed(f,{actor:100}),0],
 ['renewal ON not yet acknowledged',f=>renewed(f,{sync:'pending'}),0],
 ['renewal ON failed at router',f=>renewed(f,{sync:'failed'}),0],
 ['active portal promise',f=>{renewed(f);f.sql.exec("INSERT INTO expired_portal_requests VALUES('t',1,2,'grace','active',0,2)");},0,true],
 ['closed portal promise',f=>{renewed(f);f.sql.exec("INSERT INTO expired_portal_requests VALUES('t',1,2,'grace','closed',0,2)");},1,true],
 ['active portal promise despite old Branch/POP ON mark',f=>{renewed(f);f.sql.exec("INSERT INTO expired_portal_requests VALUES('t',1,2,'grace','active',0,2); INSERT INTO customer_connection_control_audit(customer_id,version,actor_staff_id,desired_state,action,detail) VALUES(1,1,9,'on','requested','branch switch synthetic')");},0,true],
 ['closed portal promise after old Branch/POP ON mark',f=>{renewed(f);f.sql.exec("INSERT INTO expired_portal_requests VALUES('t',1,2,'grace','closed',0,2); INSERT INTO customer_connection_control_audit(customer_id,version,actor_staff_id,desired_state,action,detail) VALUES(1,1,9,'on','requested','branch switch synthetic')");},1,true],
 ['another customer promise does not protect selected line',f=>{renewed(f);f.sql.exec("INSERT INTO expired_portal_requests VALUES('t',2,2,'grace','active',0,2)");},1,true],
 ['renewal and paid again',f=>{renewed(f);f.sql.exec("UPDATE invoices SET status='paid' WHERE id=2; INSERT INTO payments VALUES(2,1,2,500,0,'completed')");},0],
 ['renewal then VIP',f=>{renewed(f);f.sql.exec("UPDATE customers SET is_vip=1");},0],
];
for(const [name,setup,expect,portal] of cases){
 const f=fixture(Boolean(portal));setup(f);const {r,q,ctrl}=await run(f);
 assert.equal(q.length,expect,name);assert.equal(r.queued,expect,name);
 if(expect){assert.equal(ctrl.desired_state,'off',name);assert.equal(ctrl.requested_by_staff_id,null,name);assert.equal(ctrl.requested_pppoe_username,'selected',name);assert.equal(ctrl.sync_state,'pending',name);
  const audit=f.sql.prepare("SELECT actor_staff_id,desired_state,previous_desired_state FROM customer_connection_control_audit WHERE customer_id=1 AND action='requested' ORDER BY id DESC LIMIT 1").get();
  assert.equal(audit.actor_staff_id,null);assert.equal(audit.desired_state,'off');}
 console.log('ok',name,'queued',q.length);
}
// Promise can be accepted after the read but before the reserved OFF write.
{const f=fixture(true);renewed(f);f.sql.exec("INSERT INTO customer_connection_control_audit(customer_id,version,actor_staff_id,desired_state,action,detail) VALUES(1,1,9,'on','requested','branch switch synthetic')");
 const original=f.db.prepare;
 f.db.prepare=q=>{if(q.includes("INSERT OR IGNORE INTO customer_connection_control"))f.sql.exec("INSERT INTO expired_portal_requests VALUES('t',1,2,'grace','active',0,2)");return original(q);};
 const {r,q,ctrl}=await run(f);assert.equal(r.eligible,1);assert.equal(r.skipped,1);assert.equal(q.length,0);assert.equal(ctrl.desired_state,'on');assert.equal(ctrl.version,2);console.log('ok concurrent promise protects branch-restored customer');}
 // A second tick in the same window must not queue the same line again.
{const f=fixture(false);renewed(f);await run(f);const {q}=await run(f);assert.equal(q.length,0,'idempotent');console.log('ok second tick queues nothing');}
console.log('PASS: automatic ON re-arms auto-OFF; staff ON, pending/failed ON, portal promise, payment and VIP still protect');
