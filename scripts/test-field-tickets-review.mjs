import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {stripTypeScriptTypes} from 'node:module';
import {resolve,dirname} from 'node:path';
import {createHash} from 'node:crypto';

const db=new DatabaseSync(':memory:');
db.exec(`PRAGMA foreign_keys=ON;
CREATE TABLE staff(id INTEGER PRIMARY KEY,name,role,is_active);
CREATE TABLE customers(id INTEGER PRIMARY KEY,name,phone,mobile_number,address,present_address,latitude,longitude,username,package_id,mikrotik_router_id,archived_at);
CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id);
CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id,pop_id,is_active);
CREATE TABLE customer_network_devices(customer_id,router_id,status);
CREATE TABLE staff_branch_scopes(staff_id,branch_id,pop_id);
CREATE TABLE staff_direct_pop_scopes(staff_id,pop_id);
CREATE VIEW enterprise_staff_scopes AS SELECT staff_id,branch_id,pop_id FROM staff_branch_scopes UNION ALL SELECT staff_id,NULL,pop_id FROM staff_direct_pop_scopes;
CREATE TABLE tickets(id INTEGER PRIMARY KEY,customer_id,ticket_number,subject,description,priority,status,assigned_to,updated_at,resolved_at);
CREATE TABLE field_dispatch_tasks(tenant_id,ticket_id,completed_at);
CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json);
CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name,branch_id,pop_id,status);
CREATE TABLE network_workspace_devices(device_id,tenant_id);
CREATE TABLE nms_olt_onus(id INTEGER PRIMARY KEY,olt_device_id,learned_mac,pon_port_key);
CREATE TABLE nms_onu_pppoe_mappings(onu_id INTEGER PRIMARY KEY,customer_id,pppoe_username,confidence,caller_id_mac);
CREATE TABLE network_device_router_links(device_id,router_id,removed_at);
CREATE TABLE network_ingest_device_map(device_id,router_id);
CREATE TABLE network_ingest_routers(id,mikrotik_router_id,is_active);
INSERT INTO staff VALUES(1,'Owner','admin',1),(2,'Worker','staff',1),(3,'Outside','staff',1),(4,'Scoped manager','admin',1),(5,'No scope','staff',1);
INSERT INTO staff_branch_scopes VALUES(2,10,100),(3,20,200),(4,20,200);
INSERT INTO erp_mikrotik_routers VALUES(1,10,100,1),(2,20,200,1);
INSERT INTO customers VALUES
  (1,'Fixture one','+12025550101',NULL,'Address one',NULL,23,90,'one',NULL,1,NULL),
  (2,'Fixture two','javascript:bad',NULL,'Address two',NULL,NULL,NULL,'two',NULL,1,NULL),
  (3,'Outside','+12025550102',NULL,'Outside',NULL,91,90,'three',NULL,2,NULL),
  (4,'Archived','+12025550103',NULL,'Archived',NULL,23,90,'four',NULL,1,'archived');
INSERT INTO tickets VALUES
  (1,1,'T1','Support','Test one','medium','pending',2,'stamp1',NULL),
  (2,2,'T2','Support','Test two','high','in_progress',2,'stamp2',NULL),
  (3,3,'T3','Outside','Outside','high','pending',2,'stamp3',NULL),
  (4,1,'T4','Other tech','Other','medium','pending',3,'stamp4',NULL),
  (5,4,'T5','Archived','','medium','pending',2,'stamp5',NULL),
  (6,1,'T6','Resolved','','medium','resolved',2,'stamp6','resolved'),
  (7,1,'T7','OTP visit','Needs customer approval','low','open',2,'stamp7',NULL);
INSERT INTO field_dispatch_tasks VALUES('fixture',7,NULL);
INSERT INTO network_devices VALUES(100,'OLT one',10,100,'online');
INSERT INTO nms_olt_onus VALUES(11,100,'AA:BB:CC:DD:EE:FF','1/1');
INSERT INTO nms_onu_pppoe_mappings VALUES(11,1,'one','manual',NULL);`);
const migration=readFileSync('migrations/2026-12-29-field-ticket-resolution-review.sql','utf8');db.exec(migration);db.exec(migration);
let beforeBatch=null;
const DB={prepare(sql){const st=db.prepare(sql);const wrap=(...params)=>({
 first:async()=>st.get(...params)??null,
 all:async()=>({results:st.all(...params),meta:{changes:db.prepare('SELECT changes() n').get().n},success:true}),
 run:async()=>({meta:st.run(...params),success:true})});return {...wrap(),bind:wrap}},
 async batch(ops){beforeBatch?.();beforeBatch=null;db.exec('BEGIN');try{const rows=[];for(const op of ops)rows.push(await op.all());db.exec('COMMIT');return rows}catch(e){db.exec('ROLLBACK');throw e}}};
let actor=2,feature=true,tenant='fixture',level=3,moduleOn=true,scopeOn=true,network=true,work=true;
const sha=v=>createHash('sha256').update(v).digest('hex');
globalThis.fixtureDeps={
 './auth.server':{getStaffSession:async()=>actor===0?null:{staffId:actor,role:db.prepare('SELECT role FROM staff WHERE id=?').get(actor).role},hasPermission:(u,p)=>p==='field.dispatch.manage'?[1,4].includes(u.staffId):p==='field.dispatch.work'?work:p==='network.nms.view'?network:p==='customers.view',isSameOrigin:r=>r.headers.get('origin')==='https://fixture.invalid',digestHex:async v=>sha(v)},
 './installation-identity.server':{installationTenant:async()=>tenant},
 './enterprise-controls.server':{featureEnabled:async()=>feature},
 './module-access.server':{moduleAccess:async()=>({has:()=>moduleOn,pathAllowed:()=>moduleOn})},
 './cascade.server':{cascade:async()=>({permission:()=>scopeOn,pathLevel:()=>level})},
};
const resolved=new Map(),url=s=>'data:text/javascript;base64,'+Buffer.from(s).toString('base64');
function source(path){
 if(resolved.has(path))return resolved.get(path);
 let code=stripTypeScriptTypes(readFileSync(path,'utf8'),{mode:'transform'});
 code=code.replace(/from\s+["'](\.[^"']+)["']/g,(_,key)=>{
  const dep=globalThis.fixtureDeps[key];
  return 'from '+JSON.stringify(dep?url(Object.keys(dep).map(n=>'export const '+n+'=globalThis.fixtureDeps['+JSON.stringify(key)+']['+JSON.stringify(n)+'];').join('\n')):source(resolve(dirname(path),key+'.ts')));
 });
 const target=url(code);resolved.set(path,target);return target;
}
const {fieldTicketBoard,resolveFieldTicket,readFieldTicketPhoto,fieldTicketMenuVisible}=await import(source(resolve('app/lib/field-tickets.server.ts')));
const objects=new Map();
const CUSTOMER_DOCUMENTS={async put(key,bytes,meta){assert.ok(key.startsWith('field/ticket/'));assert.equal(meta.onlyIf.etagDoesNotMatch,'*');if(objects.has(key))return null;objects.set(key,{body:bytes,...meta});return{}},async get(key){return objects.get(key)??null}};
const env={DB,CUSTOMER_DOCUMENTS};
const req=()=>new Request('https://fixture.invalid/field/tasks?view=tickets');
function post(id,stamp,status,note='Fixed',file,origin='https://fixture.invalid'){
 const form=new FormData();form.set('ticket_id',String(id));form.set('updated_at',stamp);form.set('expected_status',status);form.set('note',note);if(file)form.set('photo',file);
 return new Request(req().url,{method:'POST',headers:{origin},body:form});
}
const reject=(promise,status)=>assert.rejects(promise,e=>e instanceof Response&&e.status===status);
const readPhoto=id=>readFieldTicketPhoto(env,new Request('https://fixture.invalid/api/field-tasks?ticket_photo='+id));
const png=new File([new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0])],'fixture.png',{type:'image/png'});
let board=await fieldTicketBoard(env,req());
assert.deepEqual(board.rows.map(r=>r.id),[2,1,7]);
assert.equal(board.rows.find(r=>r.id===2).callHref,null);
assert.equal(board.rows.find(r=>r.id===2).mapsHref,null);
assert.match(board.rows.find(r=>r.id===1).mapsHref,/google\.com\/maps\/dir/);
assert.equal(board.rows.find(r=>r.id===1).callHref,'tel:+12025550101');
assert.equal(board.rows.find(r=>r.id===1).onu.mac,'AA:BB:CC:DD:EE:FF');
assert.equal(board.rows.find(r=>r.id===7).visit_blocked,1);
network=false;assert.equal((await fieldTicketBoard(env,req())).rows.find(r=>r.id===1).onu,null);network=true;
db.exec("INSERT INTO network_workspace_devices VALUES(100,'foreign')");
assert.equal((await fieldTicketBoard(env,req())).rows.find(r=>r.id===1).onu,null);
db.exec('DELETE FROM network_workspace_devices');
feature=false;await reject(fieldTicketBoard(env,req()),404);await reject(resolveFieldTicket(env,post(1,'stamp1','pending')),404);
assert.equal(await fieldTicketMenuVisible(env,{staffId:2,role:'staff'}),false);feature=true;
actor=0;await reject(fieldTicketBoard(env,req()),401);actor=2;
work=false;await reject(fieldTicketBoard(env,req()),403);work=true;
scopeOn=false;await reject(fieldTicketBoard(env,req()),403);scopeOn=true;
moduleOn=false;await reject(fieldTicketBoard(env,req()),403);moduleOn=true;
level=1;assert.equal((await fieldTicketBoard(env,req())).canResolve,false);await reject(resolveFieldTicket(env,post(1,'stamp1','pending')),403);level=3;
await reject(resolveFieldTicket(env,post(3,'stamp3','pending','Outside',png)),409);assert.equal(objects.size,0);
await reject(resolveFieldTicket(env,post(4,'stamp4','pending')),409);
await reject(resolveFieldTicket(env,post(7,'stamp7','open')),409);
await reject(resolveFieldTicket(env,post(1,'bad-stamp','pending')),409);
await reject(resolveFieldTicket(env,post(1,'stamp1','pending','',undefined)),400);
await reject(resolveFieldTicket(env,post(1,'stamp1','pending','Note',undefined,'https://other.invalid')),403);
await reject(resolveFieldTicket(env,post(1,'stamp1','pending','Note',new File(['bad'],'bad.png',{type:'image/png'}))),415);
beforeBatch=()=>db.exec('UPDATE tickets SET assigned_to=3 WHERE id=1');
await reject(resolveFieldTicket(env,post(1,'stamp1','pending')),409);
assert.equal(db.prepare('SELECT count(*) n FROM field_ticket_resolutions').get().n,0);
db.exec('UPDATE tickets SET assigned_to=2 WHERE id=1');
beforeBatch=()=>db.exec("INSERT INTO field_dispatch_tasks VALUES('fixture',1,NULL)");
await reject(resolveFieldTicket(env,post(1,'stamp1','pending')),409);
db.exec("UPDATE field_dispatch_tasks SET completed_at='confirmed' WHERE ticket_id IN (1,7)");
await resolveFieldTicket(env,post(1,'stamp1','pending','',png));
assert.equal(db.prepare('SELECT status FROM tickets WHERE id=1').get().status,'resolved');
assert.equal(db.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='field.ticket.resolved'").get().n,1);
const photo=db.prepare('SELECT id,note,photo_key FROM field_ticket_resolutions').get();assert.equal(photo.note,'');assert.ok(photo.photo_key);
await reject(resolveFieldTicket(env,post(1,'stamp1','pending')),409);
assert.equal((await fieldTicketBoard(env,req())).rows.some(r=>r.id===1),false);
await reject(fieldTicketBoard(env,req(),true),403);await reject(readPhoto(photo.id),403);
actor=4;assert.equal((await fieldTicketBoard(env,req(),true)).rows.length,0);await reject(readPhoto(photo.id),404);
actor=1;assert.equal((await fieldTicketBoard(env,req(),true)).rows.length,1);
const result=await readPhoto(photo.id);assert.equal(result.status,200);assert.equal(result.headers.get('Cache-Control'),'private, no-store');assert.equal(result.headers.get('X-Content-Type-Options'),'nosniff');
tenant='other';assert.equal((await fieldTicketBoard(env,req(),true)).rows.length,0);await reject(readPhoto(photo.id),404);tenant='fixture';
feature=false;await reject(readPhoto(photo.id),404);feature=true;
actor=2;db.exec('DELETE FROM staff_branch_scopes WHERE staff_id=2');assert.equal((await fieldTicketBoard(env,req())).rows.length,0);await reject(resolveFieldTicket(env,post(2,'stamp2','in_progress')),409);
db.exec('INSERT INTO staff_branch_scopes VALUES(2,10,100)');
db.exec("CREATE TRIGGER ignore_audit BEFORE INSERT ON erp_audit_logs BEGIN SELECT RAISE(IGNORE); END");
await reject(resolveFieldTicket(env,post(2,'stamp2','in_progress','Restored')),409);
assert.equal(db.prepare('SELECT status FROM tickets WHERE id=2').get().status,'in_progress');
assert.equal(db.prepare('SELECT count(*) n FROM field_ticket_resolutions WHERE ticket_id=2').get().n,0);
db.exec('DROP TRIGGER ignore_audit');
await resolveFieldTicket(env,post(2,'stamp2','in_progress','Restored'));
assert.equal(db.prepare("SELECT count(*) n FROM field_ticket_resolutions WHERE ticket_id=2 AND note='Restored'").get().n,1);
for(let i=100;i<152;i++)db.prepare("INSERT INTO tickets(id,customer_id,ticket_number,subject,description,priority,status,assigned_to,updated_at) VALUES(?,1,?,'Test','','medium','pending',2,'stamp')").run(i,"T"+i);
const firstPage=await fieldTicketBoard(env,req());
const secondPage=await fieldTicketBoard(env,new Request(req().url+"&page=2"));
assert.equal(firstPage.rows.length,50);assert.equal(firstPage.hasMore,true);assert.ok(secondPage.rows.length>0);assert.equal(secondPage.hasMore,false);
assert.equal(firstPage.rows.some(a=>secondPage.rows.some(b=>a.id===b.id)),false);
console.log('PASS field ticket review: assignment, tenant history, customer scope, OFF/RBAC, verified ONU, safe links, stale/racing assignments and OTP, note/photo resolution, private media and replay');
