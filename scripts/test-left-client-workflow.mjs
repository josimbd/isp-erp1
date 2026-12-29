// Real SQLite execution of the actual server-side workflow helper. Only
// synthetic fixtures, no network, no customer records, no device operations.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {leftGlobalAccess,leftEmployees,mutateLeftWorkflow,leftPageTotals,safeLeftExportCell} from '../app/lib/left-client-workflow.server.ts';

function fixture(tenant){
 const sql=new DatabaseSync(':memory:');sql.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
 INSERT INTO reseller_wallet_installation VALUES(1,'${tenant}');
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,role TEXT,department TEXT,is_active INTEGER);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE pops(id INTEGER PRIMARY KEY); INSERT INTO pops VALUES(11),(12),(22);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
 CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,status TEXT,billing_status TEXT,archived_at TEXT,package_id INTEGER,mikrotik_router_id INTEGER,created_at TEXT,updated_at TEXT,assigned_to TEXT,monthly_bill REAL,balance REAL);
 INSERT INTO staff VALUES(1,'Administrator','test-admin@example.test','admin','Management',1),(2,'Scoped Actor','actor@example.test','staff','Field',1),(3,'Tech A','tech-a@example.test','staff','Field',1),(4,'Other POP','other@example.test','staff','Field',1),(5,'Inactive Staff','inactive@example.test','staff','Field',0),(6,'Unscoped Staff','unscoped@example.test','staff','Field',1),(7,'Tech B','tech-b@example.test','staff','Field',1),(8,'Scoped Admin','sa@example.test','admin','Management',1);
 INSERT INTO staff_branch_scopes VALUES(2,1,11),(3,1,11),(4,2,22),(5,1,11),(7,1,11),(8,2,22);
 INSERT INTO erp_mikrotik_routers VALUES(1,1,1,11),(2,1,2,22),(3,1,1,12);
 INSERT INTO packages VALUES(1,1),(2,2);
 INSERT INTO customers VALUES
 (1,'left','Left',NULL,1,1,'2030-01-01','2030-01-02',NULL,100,-25),
 (2,'left','Left',NULL,1,1,'2030-01-01','2030-01-02',NULL,200,100),
 (3,'left','Left',NULL,2,2,'2030-01-01','2030-01-02',NULL,300,120),
 (4,'left','Left','2030-01-03',1,1,'2030-01-01','2030-01-02',NULL,400,40),
 (5,'left','Left',NULL,1,1,'2030-01-01','2030-01-02',NULL,500,50);
 INSERT INTO customer_network_devices VALUES(5,3,'active');`);
 for(const name of ['0008_customer_bulk_audit.sql','0011_customer_audit_logs.sql','0060_customer_left_history.sql','2026-12-02-direct-pop-scopes.sql','2026-12-22-left-client-recovery-workflow.sql'])sql.exec(readFileSync(new URL('../migrations/'+name,import.meta.url),'utf8'));
 // An additive replay may not modify or backfill existing data.
 sql.exec(readFileSync(new URL('../migrations/2026-12-22-left-client-recovery-workflow.sql',import.meta.url),'utf8'));
 const db={prepare(query){return {async all(){return {results:sql.prepare(query).all()};},bind(...args){return {query,args,async first(){return sql.prepare(query).get(...args)??null;},async all(){return {results:sql.prepare(query).all(...args)}}};}};},async batch(statements){
  sql.exec('BEGIN');try{const result=statements.map(s=>({meta:{changes:Number(sql.prepare(s.query).run(...s.args).changes)}}));sql.exec('COMMIT');return result;}catch(e){sql.exec('ROLLBACK');throw e;}
 }};
 const actor=id=>({staffId:id,name:'Test actor',email:'test@example.test',role:id===1||id===8?'admin':'staff',permissions:['customers.view','customers.update']});
 const access=async id=>({actor:actor(id),tenant,unrestricted:await leftGlobalAccess(db,actor(id))});
 const assign=async (who,ids,staff,department='Field')=>{const f=new FormData();f.set('intent','assign');f.set('department',department);ids.forEach(id=>f.append('history_ids',String(id)));staff.forEach(id=>f.append('assigned_staff_id',String(id)));return mutateLeftWorkflow(db,await access(who),f);};
 const act=async (who,intent,id)=>{const f=new FormData();f.set('intent',intent);f.set('history_id',String(id));return mutateLeftWorkflow(db,await access(who),f);};
 const snap=()=>JSON.stringify({customers:sql.prepare('SELECT * FROM customers ORDER BY id').all(),history:sql.prepare('SELECT * FROM customer_left_history ORDER BY id').all(),events:sql.prepare('SELECT * FROM customer_left_workflow_events ORDER BY id').all(),audit:sql.prepare('SELECT * FROM customer_audit_logs ORDER BY id').all(),bulk:sql.prepare('SELECT * FROM customer_bulk_audit ORDER BY id').all()});
 return {sql,db,assign,act,access,snap};
}
const a=fixture('tenant-a'),b=fixture('tenant-b'),beforeB=b.snap();
assert.equal((await a.access(1)).unrestricted,true);
assert.equal((await a.access(8)).unrestricted,false,'explicitly scoped administrator stays scoped');
const eligible=await leftEmployees(a.db,await a.access(2));
assert.deepEqual(eligible.filter(x=>x.can_assign).map(x=>x.id).sort((x,y)=>x-y),[1,2,3,7]);
assert.ok(!eligible.some(x=>x.id===4),'other POP staff not enumerated');
let before=a.snap();
for(const [who,ids,staff,department] of [
 [2,[1,3],[3],'Field'],[1,[1,3],[3],'Field'],[2,[1],[4],'Field'],
 [2,[1],[6],'Field'],[2,[1],[5],'Field'],[2,[1],[3],'Management'],
 [2,[1,4],[3],'Field'],[2,[1,5],[3],'Field'],[8,[1],[3],'Field'],
 [2,[99],[3],'Field'],[2,[1],Array.from({length:11},(_,i)=>i+1),'Field']
]){const failure=await a.assign(who,ids,staff,department);assert.ok(failure instanceof Response&&failure.status>=400);assert.equal(a.snap(),before,'invalid batch must have zero write/audit side effects');}
assert.equal(await a.assign(2,[1,2],[3,7]),null);
assert.equal(a.sql.prepare('SELECT assigned_to FROM customers WHERE id=1').get().assigned_to,'Tech A; Tech B');
assert.equal(a.sql.prepare('SELECT assigned_staff_id FROM customer_left_history WHERE id=2').get().assigned_staff_id,3);
assert.deepEqual(JSON.parse(a.sql.prepare('SELECT staff_ids_json FROM customer_left_workflow_events WHERE history_id=1').get().staff_ids_json),[3,7]);
assert.equal(a.sql.prepare("SELECT count(*) n FROM customer_left_workflow_events WHERE tenant_id='tenant-a' AND intent='assign'").get().n,2);
assert.equal(a.sql.prepare('SELECT affected_count FROM customer_bulk_audit').get().affected_count,2);
assert.equal(b.snap(),beforeB,'identical fixture IDs in other isolated tenant untouched');
before=a.snap();assert.equal((await a.act(2,'reconnect',1)).status,409,'not recovered yet');assert.equal(a.snap(),before);
assert.equal(await a.act(2,'recover',1),null);
assert.deepEqual({...a.sql.prepare('SELECT status,billing_status,balance FROM customers WHERE id=1').get()},{status:'left',billing_status:'Left',balance:-25});
assert.equal(a.sql.prepare('SELECT recovery_status FROM customer_left_history WHERE id=1').get().recovery_status,'recovered');
before=a.snap();assert.equal((await a.act(2,'recover',1)).status,409);assert.equal(a.snap(),before,'repeat recovery is rejected with no duplicate audit');
assert.equal((await a.assign(2,[1,2],[7])).status,409);assert.equal(a.snap(),before,'mixed stale/open batch must not partially assign');
assert.equal(await a.act(2,'reconnect',1),null);
assert.deepEqual({...a.sql.prepare('SELECT status,billing_status,balance FROM customers WHERE id=1').get()},{status:'active',billing_status:'Left',balance:-25});
before=a.snap();assert.equal((await a.act(2,'reconnect',1)).status,409);assert.equal(a.snap(),before);
// Repeated disconnection creates a newer history. The old recovered event must
// not reactivate the currently left customer's status.
a.sql.exec("UPDATE customers SET status='left' WHERE id=1; INSERT INTO customer_left_history(customer_id,left_at) VALUES(1,'2030-02-01');");
const newest=a.sql.prepare('SELECT MAX(id) id FROM customer_left_history WHERE customer_id=1').get().id;
before=a.snap();assert.equal((await a.act(2,'reconnect',1)).status,409);assert.equal(a.snap(),before);
assert.equal(await a.act(2,'recover',newest),null);
assert.equal(a.sql.prepare('SELECT count(*) n FROM customer_left_history WHERE customer_id=1').get().n,2);
assert.equal(b.snap(),beforeB);
assert.deepEqual(leftPageTotals([{customer_id:1,monthly_bill:100,balance:-25},{customer_id:1,monthly_bill:100,balance:-25},{customer_id:2,monthly_bill:200,balance:100}]),{customers:2,monthly:300,due:75});
assert.equal(safeLeftExportCell('  =SUM(A1)'),"'  =SUM(A1)");assert.equal(safeLeftExportCell('-123'),"'-123");assert.equal(safeLeftExportCell('\tText'),"'\tText");assert.equal(safeLeftExportCell(-25),-25);
console.log('PASS: actual SQLite atomic scoped assignment, independent recovery/restore, replay/stale denial, audit and historical preservation, isolated tenants, negative totals and formula sanitization.');

const c=fixture('tenant-c');
const schema=readFileSync(new URL('../migrations/2026-12-22-customer-staff-identity.sql',import.meta.url),'utf8');
c.sql.exec("CREATE TABLE customer_release_fields(customer_id INTEGER PRIMARY KEY,connected_by_staff_ids TEXT)");
let beforePartial=c.snap();assert.equal((await c.assign(2,[1],[3])).status,409);assert.equal(c.snap(),beforePartial);
c.sql.exec("DROP TABLE customer_release_fields; UPDATE staff SET name='Tech A' WHERE id=7");
c.sql.exec(schema);
assert.equal(await c.assign(2,[1,2],[3,7]),null);
assert.equal(c.sql.prepare("SELECT assigned_to_staff_ids FROM customer_release_fields WHERE customer_id=1").get().assigned_to_staff_ids,'[3,7]');
assert.equal(c.sql.prepare("SELECT assigned_to FROM customers WHERE id=1").get().assigned_to,'Tech A; Tech A');
assert.deepEqual(JSON.parse(c.sql.prepare("SELECT staff_ids_json FROM customer_left_workflow_events WHERE history_id=1").get().staff_ids_json),[3,7]);
assert.equal(c.sql.prepare("SELECT (SELECT assigned_to_staff_ids FROM customer_release_fields WHERE customer_id=3) AS assigned_to_staff_ids").get().assigned_to_staff_ids,null);
const d=fixture('tenant-d');d.sql.exec(schema);
assert.equal(await d.assign(2,[1],[3]),null);
assert.equal(d.sql.prepare("SELECT assigned_to_staff_ids FROM customer_release_fields WHERE customer_id=1").get().assigned_to_staff_ids,'[3]');
assert.equal(b.snap(),beforeB);
c.sql.close();d.sql.close();
console.log('PASS migrated left-client assignments preserve stable identities, duplicate display names, partial schema guard and tenant isolation.');
