#!/usr/bin/env node
// Actual invoice route, source grants, scoped SQL and transaction boundaries in
// isolated SQLite. Provider calls are stubbed; no live invoice/router is changed.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
if (!vm.SourceTextModule) {
  const child=spawnSync(process.execPath,['--experimental-vm-modules',fileURLToPath(import.meta.url),...process.argv.slice(2)],{stdio:'inherit'});
  process.exit(child.status??1);
}
let notifications=0;
const context=vm.createContext({Response,Request,URL,Headers,FormData,crypto,TextEncoder,TextDecoder,Date,console,setTimeout,clearTimeout});
const modules=new Map();
const mocks={
  // Only the Super Admin override of the price lock asks this; invoice edits never do.
  'package-network.server.ts':{headquarters:async()=>{throw new Error('Unexpected Head Office lookup');}},
  'sms.ts':{sendSms:async()=>{notifications++;return {success:true};}},
  'email.ts':{sendInvoiceEmail:async()=>{notifications++;return {success:true};}},
};
async function load(file){
  if(modules.has(file))return modules.get(file);
  const mock=mocks[path.basename(file)];
  if(mock){const module=new vm.SyntheticModule(Object.keys(mock),function(){for(const [key,value] of Object.entries(mock))this.setExport(key,value);},{context,identifier:file});modules.set(file,module);return module;}
  const source=stripTypeScriptTypes(readFileSync(file,'utf8'),{mode:'strip'});
  const module=new vm.SourceTextModule(source,{context,identifier:file});modules.set(file,module);
  await module.link(async(specifier,owner)=>{const base=path.resolve(path.dirname(owner.identifier),specifier);const target=[base,base+'.ts',base+'.tsx',base+'.mjs'].find(candidate=>existsSync(candidate));assert.ok(target,'Resolved '+specifier);return load(target);});
  return module;
}
async function namespace(file){const module=await load(path.resolve(file));if(module.status!=='evaluated')await module.evaluate();return module.namespace;}
const route=await namespace('app/routes/api.invoices.tsx');
const helper=await namespace('app/lib/invoice-editor.server.ts');
const layout=await namespace('app/lib/list-layout.ts');
const token='d'.repeat(64),permissionKeys=['customers.view','billing.view','billing.create_invoice','billing.update_invoice','customers.update','network.mikrotik.manage','*'];
const principal={staffId:100,name:'Editor',email:'editor@example.invalid',role:'manager',permissions:permissionKeys.slice(0,6)};
function fixture(){
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,client_code TEXT,username TEXT,phone TEXT,email TEXT,package_id INTEGER,monthly_bill REAL,status TEXT,billing_status TEXT,updated_at TEXT,protocol_type TEXT,mikrotik_router_id INTEGER,mikrotik_profile TEXT,expire_date TEXT,archived_at TEXT);
    CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,price REAL,mikrotik_router_id INTEGER,mikrotik_profile_name TEXT,is_active INTEGER DEFAULT 1);
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,branch_id INTEGER,pop_id INTEGER,connection_mode TEXT,is_active INTEGER);
    CREATE TABLE customer_network_devices(id INTEGER PRIMARY KEY,customer_id INTEGER,router_id INTEGER,status TEXT);
    CREATE TABLE mikrotik_router_agent_tokens(router_id INTEGER PRIMARY KEY,is_active INTEGER,last_seen_at TEXT);
    CREATE TABLE mikrotik_router_connection_modes(router_id INTEGER,mode_key TEXT,enabled INTEGER);
    CREATE TABLE mikrotik_ppp_profiles(router_id INTEGER,profile_name TEXT);
    CREATE TABLE mikrotik_agent_commands(id INTEGER PRIMARY KEY AUTOINCREMENT,router_id INTEGER,customer_id INTEGER,operation TEXT,status TEXT,last_error TEXT);
    CREATE UNIQUE INDEX pending_command ON mikrotik_agent_commands(router_id,customer_id) WHERE status IN ('pending','claimed');
    CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,role TEXT,is_active INTEGER);
    CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER,revoked_after_ms INTEGER);
    CREATE TABLE roles(id INTEGER PRIMARY KEY);
    CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT);
    CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER);
    CREATE TABLE staff_role_assignments(staff_id INTEGER,role_id INTEGER);
    CREATE TABLE hrm_staff_permission_overrides(staff_id INTEGER,permission_id INTEGER,allowed INTEGER);
    CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  ${process.getBuiltinModule('fs').readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8')}
    CREATE TABLE invoices(id INTEGER PRIMARY KEY AUTOINCREMENT,customer_id INTEGER,invoice_number TEXT UNIQUE,package_id INTEGER,amount REAL,notes TEXT,status TEXT,issue_date TEXT DEFAULT CURRENT_TIMESTAMP,due_date TEXT,paid_date TEXT,billing_period TEXT,billing_run_id TEXT,archived_at TEXT,access_token_hash TEXT,access_expires_at TEXT);
    CREATE UNIQUE INDEX invoice_period ON invoices(customer_id,billing_period) WHERE billing_period IS NOT NULL;
    CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,amount REAL,discount_amount REAL DEFAULT 0,advance_amount REAL DEFAULT 0,payment_status TEXT,approved_at TEXT,approved_by INTEGER,reference TEXT);
    CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY,reference_id INTEGER,amount REAL);
    CREATE TABLE payment_settlements(id INTEGER PRIMARY KEY,payment_id INTEGER,status TEXT,amount REAL);
    CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
    CREATE TABLE package_changes(id INTEGER PRIMARY KEY,customer_id INTEGER,old_package_id INTEGER,new_package_id INTEGER,old_package_name TEXT,new_package_name TEXT,change_type TEXT,old_price REAL,new_price REAL,price_difference REAL,requested_by TEXT,staff_id INTEGER,notes TEXT);
    CREATE TABLE invoice_notifications(id INTEGER PRIMARY KEY,invoice_id INTEGER,channel TEXT,recipient TEXT,status TEXT,detail TEXT);
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE erp_ui_publication(singleton INTEGER PRIMARY KEY,revision_id INTEGER);
    CREATE TABLE erp_ui_revisions(id INTEGER PRIMARY KEY,config_json TEXT);
    CREATE TABLE erp_ui_capabilities(resource_kind TEXT,resource_key TEXT,verb TEXT,permission_id INTEGER);
    INSERT INTO erp_ui_revisions VALUES(1,'{"tables":[{"key":"clients","columns":[]},{"key":"billing","columns":[]}],"forms":[]}');
    INSERT INTO erp_ui_publication VALUES(1,1);
    INSERT INTO erp_mikrotik_routers VALUES(10,'North Router',1,1,'router_agent',1),(20,'South Router',2,2,'router_agent',1);
    INSERT INTO packages VALUES(1,'Basic',500,10,'basic',1),(2,'Premium',900,10,'premium',1),(3,'Other Branch',750,20,'foreign',1),(4,'Unverified',700,10,'unknown',1);
    INSERT INTO mikrotik_ppp_profiles VALUES(10,'basic'),(10,'premium'),(20,'foreign');
    INSERT INTO mikrotik_router_agent_tokens VALUES(10,1,CURRENT_TIMESTAMP);
    INSERT INTO customers VALUES(1,'North Client','N-1','north','01700000001','north@example.invalid',1,500,'active','active','2026-01-01','pppoe',10,'basic','2027-12-31',NULL),
      (2,'Foreign Client','S-2','south','01700000002',NULL,3,750,'active','active','2026-01-01','pppoe',20,'foreign','2027-12-31',NULL);
    INSERT INTO staff VALUES(100,'Editor','editor@example.invalid','manager',1),(200,'Wildcard','wildcard@example.invalid','manager',1),(300,'Reader','reader@example.invalid','staff',1);
    INSERT INTO hrm_staff_account_controls VALUES(100,1,0),(200,1,0),(300,1,0);
    INSERT INTO roles VALUES(10),(20),(30);
    INSERT INTO staff_role_assignments VALUES(100,10),(200,20),(300,30);
    INSERT INTO staff_branch_scopes VALUES(100,1,1),(200,1,1),(300,1,1);
    INSERT INTO invoices(id,customer_id,invoice_number,package_id,amount,notes,status,issue_date,due_date,paid_date,billing_period) VALUES
      (1,1,'INV-UNPAID',1,1000,'Original','unpaid','2026-11-01','2099-01-01',NULL,'2026-11'),
      (2,1,'INV-PARTIAL',1,1000,'Part paid','partial','2026-10-01','2099-01-01',NULL,'2026-10'),
      (3,1,'INV-PAID',1,500,'Settled','paid','2026-09-01','2099-01-01','2026-09-10','2026-09'),
      (4,1,'INV-LEGACY',1,500,'Imported paid','paid','2026-08-01','2099-01-01','2026-08-10','2026-08'),
      (5,2,'INV-FOREIGN',3,750,'Private','unpaid','2026-11-01','2099-01-01',NULL,'2026-11');
    INSERT INTO payments VALUES(1,2,1,300,50,0,'completed','2026-10-02',100,'unchanged-1'),(2,2,1,200,25,0,'pending',NULL,NULL,'unchanged-2'),
      (3,3,1,450,50,100,'completed','2026-09-10',100,'unchanged-3'),(4,2,1,700,0,0,'rejected',NULL,NULL,'unchanged-4');
    INSERT INTO finance_ledger_entries VALUES(1,1,300),(2,3,550);
    INSERT INTO payment_settlements VALUES(1,1,'manual_settled',300),(2,3,'manual_settled',450);
  `);
  permissionKeys.forEach((key,index)=>sqlite.prepare('INSERT INTO permissions VALUES(?,?)').run(index+1,key));
  for(let permission=1;permission<=6;permission++)sqlite.prepare('INSERT INTO role_permissions VALUES(10,?,1)').run(permission);
  sqlite.exec('INSERT INTO role_permissions VALUES(20,7,1),(30,1,1),(30,2,1)');
  sqlite.exec(readFileSync('migrations/2026-11-29-role-active-status.sql', 'utf8'));
  sqlite.exec(readFileSync('migrations/0011_customer_audit_logs.sql','utf8'));
  sqlite.exec(readFileSync('migrations/2026-11-13_customer_connection_queue.sql','utf8'));
  sqlite.exec("INSERT INTO customer_connection_control(customer_id,desired_state,sync_state,version,requested_pppoe_username,requested_by_staff_id) VALUES(1,'on','synced',7,'north',100)");
  const state={staffId:100,beforeBatch:null,queries:[],executed:[],maxBindings:0};
  function statement(sql,args=[]){return{sql,args,bind(...values){assert.ok(values.length<=100,'D1 parameter limit: '+values.length);state.maxBindings=Math.max(state.maxBindings,values.length);return statement(sql,values);},async first(){state.queries.push(sql);return sqlite.prepare(sql).get(...args)||null;},async all(){state.queries.push(sql);return{results:sqlite.prepare(sql).all(...args)};},async run(){state.queries.push(sql);state.executed.push({sql,args});const saved=sqlite.prepare(sql).run(...args);return{success:true,meta:{changes:Number(saved.changes),last_row_id:Number(saved.lastInsertRowid)}};}};}
  const db={prepare:statement,async batch(statements){if(state.beforeBatch){const callback=state.beforeBatch;state.beforeBatch=null;callback(sqlite);}sqlite.exec('BEGIN');try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
  const env={DB:db,CACHE:{async get(key){return key==='auth:session:'+token?JSON.stringify({staffId:state.staffId,createdAt:Date.now()-60000}):null;},async delete(){},async put(){}}};
  return{sqlite,db,env,state};
}
const request=(method='GET',body=null,query='?view=profile&customer_id=1',headers={})=>new Request('https://erp.example.invalid/api/invoices'+query,{method,headers:{Authorization:'Bearer '+token,...(method!=='GET'?{Origin:'https://erp.example.invalid','Content-Type':'application/json'}:{}),...headers},...(body?{body:JSON.stringify(body)}:{})});
async function invoke(f,req){const response=await (req.method==='GET'?route.loader:route.action)({request:req,context:{cloudflare:{env:f.env}}});return{status:response.status,body:await response.json()};}
async function view(f){const response=await invoke(f,request());assert.equal(response.status,200,JSON.stringify(response.body));return response.body;}
async function editBody(f,id=1,changes={}){const data=await view(f),invoice=data.invoices.find(row=>row.id===id);return{customer_id:1,invoice_id:id,package_id:invoice.package_id,amount:invoice.amount,notes:invoice.notes,expected_snapshot:invoice.edit_snapshot,expected_customer_snapshot:data.customer.customer_snapshot,...changes};}
const row=(f,table,id)=>f.sqlite.prepare('SELECT * FROM '+table+' WHERE id=?').get(id);
const rows=(f,table)=>JSON.stringify(f.sqlite.prepare('SELECT * FROM '+table+' ORDER BY 1').all());
const preserved=f=>['payments','finance_ledger_entries','payment_settlements','customer_connection_control'].map(table=>rows(f,table));
const count=(f,table)=>Number(f.sqlite.prepare('SELECT count(*) AS n FROM '+table).get().n);
function fieldPolicy(f,list,id,changes){const items=layout.initialItems(list).map(item=>item.id===id?{...item,...changes}:item);f.sqlite.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run('staff_list_layout_v1:'+list,JSON.stringify({version:3,revision:1,rosterVersion:4,rosterOrder:'custom',items}));}

// The legacy Python lifecycle suite executes this exact prepared INSERT/audit,
// including its full dynamic authorization and source-policy predicates. It
// receives only isolated fixture support tables, never real workspace data.
if(process.argv.includes('--manual-create-sql')){
  const f=fixture(),result=await invoke(f,request('POST',{customer_id:1,amount:250,due_date:'2026-11-30',billing_period:'2027-06',notify:false}));
  assert.equal(result.status,201,JSON.stringify(result.body));
  const invoice=f.state.executed.find(statement=>/^\s*INSERT INTO invoices/.test(statement.sql));
  const audit=f.state.executed.find(statement=>/INSERT INTO erp_audit_logs/.test(statement.sql)&&statement.sql.includes('invoice.manual.create'));
  assert.ok(invoice&&audit);assert.equal(invoice.args[0],result.body.invoice_number);assert.equal(invoice.args[6],1);
  const names=['packages','erp_mikrotik_routers','customer_network_devices','staff','hrm_staff_account_controls','roles','permissions','role_permissions','staff_role_assignments','hrm_staff_permission_overrides','staff_branch_scopes','settings','erp_ui_publication','erp_ui_revisions','erp_ui_capabilities'];
  const tables=names.map(name=>({name,sql:f.sqlite.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?").get(name).sql,
    columns:f.sqlite.prepare('PRAGMA table_info('+name+')').all().map(column=>column.name),rows:f.sqlite.prepare('SELECT * FROM '+name).all().map(row=>Object.values(row))}));
  process.stdout.write(JSON.stringify({invoice,audit,tables}));process.exit(0);
}

// Actual authentication, customer binding, Branch/POP and source grant projection.
{
  const f=fixture();
  assert.equal((await invoke(f,new Request('https://erp.example.invalid/api/invoices?view=profile&customer_id=1'))).status,401);
  assert.equal((await invoke(f,request('GET',null,'?view=profile&customer_id=2'))).status,404);
  const data=await view(f);assert.deepEqual(data.invoices.map(invoice=>invoice.id),[4,3,2,1]);
  assert.deepEqual(data.packages.map(pkg=>pkg.id),[1,2,4]);assert.equal(data.customer.due,1650);
  assert.equal(data.canEdit,true);assert.equal(data.canUpdateCurrentPackage,true);assert.equal(data.packages.find(pkg=>pkg.id===4).can_update_current,false);
  assert.ok(data.invoices.every(invoice=>/^[a-f0-9]{64}$/.test(invoice.edit_snapshot)));
  assert.ok(!JSON.stringify(data).includes('unchanged-1'),'Do not expose payment references in financial allocation snapshot');
  f.state.staffId=300;const readOnly=await view(f);assert.equal(readOnly.canEdit,false);assert.equal(readOnly.canCreate,false);assert.equal(readOnly.canUpdateCurrentPackage,false);
  assert.equal((await invoke(f,request('PATCH',{customer_id:1}))).status,403);
}
for(const list of ['clients','billing']){
  const f=fixture(),id='c'+layout.columnNames[list].indexOf('Monthly Bill');
  fieldPolicy(f,list,id,{enabled:false});assert.equal((await invoke(f,request())).status,200,'Presentation visibility is not authorization');
  fieldPolicy(f,list,id,{permission:'private.billing'});assert.equal((await invoke(f,request())).status,403,'Denied source field remains denied in profile API');
  await assert.rejects(()=>helper.invoiceCustomerDue(f.db,principal,1),error=>error.status===403,'Exported customer balance helper also enforces source field grants');
}
{
  const f=fixture();f.sqlite.exec("INSERT INTO erp_ui_capabilities VALUES('column','billing.c11','view',999)");
  assert.equal((await invoke(f,request())).status,403,'Published field resource restrictions cannot be bypassed by deep link');
}

// Creation persists the selected month, never changes service, and optional
// notification suppression sends nothing. Existing callers retain their sends.
{
  const f=fixture(),before=preserved(f),customer=rows(f,'customers'),calls=notifications;
  const payload={customer_id:1,package_id:2,amount:725.50,due_date:'2027-02-01',billing_period:'2027-01',notes:'New month',notify:false};
  const created=await invoke(f,request('POST',payload));assert.equal(created.status,201,JSON.stringify(created.body));
  assert.equal(created.body.customer_id,1);assert.ok(created.body.invoice_id>5);assert.equal(created.body.notifications_requested,false);
  const invoice=row(f,'invoices',created.body.invoice_id);assert.equal(invoice.billing_period,'2027-01');assert.equal(invoice.package_id,2);assert.equal(invoice.amount,725.50);
  assert.equal(notifications,calls);assert.equal(count(f,'invoice_notifications'),0);assert.deepEqual(preserved(f),before);assert.equal(rows(f,'customers'),customer);
  assert.equal((await invoke(f,request('POST',payload))).status,409,'Same customer/month cannot be issued twice');
  assert.equal((await invoke(f,request('POST',{...payload,billing_period:'2027-13'}))).status,400);
  assert.equal((await invoke(f,request('POST',{...payload,billing_period:'2027-02',amount:1.001}))).status,400);
  const legacy=await invoke(f,request('POST',{customer_id:1,amount:100}));assert.equal(legacy.status,201);assert.equal(notifications,calls+2,'Unspecified notification flag preserves legacy behavior');
  f.sqlite.exec("INSERT INTO invoices(customer_id,invoice_number,package_id,amount,status,issue_date,billing_period) VALUES(1,'LEGACY-MONTH',1,500,'unpaid','2027-05-01',NULL)");
  assert.equal((await invoke(f,request('POST',{...payload,billing_period:'2027-05'}))).status,409,'Legacy issue-month invoice is not duplicated by new explicit-month creation');
}
for(const [name,change,explicit] of [
  ['Profile create source publication changed',db=>db.exec("UPDATE erp_ui_revisions SET config_json='{\"tables\":[]}' WHERE id=1"),true],
  ['Profile create permission revoked',db=>db.exec('INSERT INTO hrm_staff_permission_overrides VALUES(100,3,0)'),true],
  ['Legacy create permission revoked',db=>db.exec('INSERT INTO hrm_staff_permission_overrides VALUES(100,3,0)'),false],
  ['Selected package moved outside staff scope',db=>db.exec('UPDATE packages SET mikrotik_router_id=20 WHERE id=2'),true],
]){
  const f=fixture(),before=rows(f,'invoices'),calls=notifications;f.state.beforeBatch=change;
  const saved=await invoke(f,request('POST',{customer_id:1,package_id:2,amount:500,...(explicit?{billing_period:'2027-03'}:{}),notify:false}));
  assert.equal(saved.status,409,name+': '+JSON.stringify(saved.body));assert.equal(rows(f,'invoices'),before,name);assert.equal(count(f,'erp_audit_logs'),0);assert.equal(notifications,calls);
}

// Unpaid invoice edit is independent of the current service/monthly tariff.
{
  const f=fixture(),before=preserved(f),customer=rows(f,'customers');
  const body=await editBody(f,1,{package_id:2,amount:800,notes:'Agreed amount'});
  const saved=await invoke(f,request('PATCH',body));assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal(saved.body.customer_id,1);assert.equal(saved.body.invoice_id,1);assert.equal(saved.body.invoice.due,800);assert.equal(saved.body.invoice.status,'unpaid');
  assert.equal(saved.body.current_package_updated,false);assert.equal(saved.body.router_sync,'unchanged');
  assert.equal(row(f,'invoices',1).package_id,2);assert.equal(rows(f,'customers'),customer);assert.deepEqual(preserved(f),before);assert.equal(count(f,'mikrotik_agent_commands'),0);
  assert.equal((await invoke(f,request('PATCH',body))).status,409,'Stale revision cannot overwrite the saved bill');
  assert.equal((await invoke(f,request('PATCH',{...await editBody(f),invoice_id:5}))).status,404,'Exact customer/invoice binding');
  assert.equal((await invoke(f,request('PATCH',{...await editBody(f),package_id:3}))).status,404,'Foreign package is denied');
}

// Completed+pending allocations and discounts are reserved, while rejected cash
// and separate advance never silently count toward the invoice's liability.
{
  const f=fixture(),before=preserved(f),body=await editBody(f,2,{amount:574.99});
  assert.equal((await invoke(f,request('PATCH',body))).status,409);
  const saved=await invoke(f,request('PATCH',{...body,amount:575,notes:'Reduced to reserved floor'}));assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal(saved.body.invoice.minimum_amount,575);assert.equal(saved.body.invoice.due,225);assert.equal(saved.body.invoice.reserved_balance,0);assert.equal(saved.body.invoice.status,'partial');
  assert.deepEqual(preserved(f),before);
}
for(const [name,sql] of [
  ['cross-customer allocation',"INSERT INTO payments(id,invoice_id,customer_id,amount,payment_status) VALUES(10,1,2,500,'completed')"],
  ['negative allocation',"INSERT INTO payments(id,invoice_id,customer_id,amount,payment_status) VALUES(10,1,1,-100,'completed')"],
  ['fractional paisa allocation',"INSERT INTO payments(id,invoice_id,customer_id,amount,payment_status) VALUES(10,1,1,100.001,'pending')"],
]){
  const f=fixture();f.sqlite.exec(sql);const data=await view(f),invoice=data.invoices.find(item=>item.id===1);
  assert.equal(invoice.financial_editable,false,name);assert.equal(invoice.due,1000);assert.equal(data.customer.due,1650,'Inconsistent allocations never create a fictitious settled amount');
  const body=await editBody(f,1,{amount:1100});assert.equal((await invoke(f,request('PATCH',body))).status,409,name);
  const before=preserved(f),saved=await invoke(f,request('PATCH',{...body,amount:1000,notes:'Allocation needs review'}));assert.equal(saved.status,200,name);assert.deepEqual(preserved(f),before,name);
}
{
  const f=fixture(),before=preserved(f);const saved=await invoke(f,request('PATCH',await editBody(f,3,{amount:700,notes:'Approved service correction'})));
  assert.equal(saved.status,200,JSON.stringify(saved.body));assert.equal(saved.body.invoice.status,'partial');assert.equal(saved.body.invoice.due,200);assert.equal(saved.body.invoice.paid_date,null);
  assert.deepEqual(preserved(f),before,'Paid bill can reopen only by changing issued liability, never by rewriting settlement/receipt cash');
}
{
  const f=fixture(),before=preserved(f),body=await editBody(f,4);
  assert.equal((await invoke(f,request('PATCH',{...body,amount:600}))).status,409);
  assert.equal((await invoke(f,request('PATCH',{...body,package_id:2}))).status,409);
  const saved=await invoke(f,request('PATCH',{...body,notes:'Legacy receipt reviewed'}));assert.equal(saved.status,200);assert.equal(saved.body.invoice.status,'paid');assert.equal(saved.body.invoice.due,0);assert.equal(saved.body.invoice.financial_editable,false);
  assert.deepEqual(preserved(f),before);
}

// Same-statement ledger, actor, policy and scope guards close preflight races.
for(const [name,change] of [
  ['new pending collection',db=>db.exec("INSERT INTO payments(id,invoice_id,customer_id,amount,payment_status) VALUES(10,1,1,100,'pending')")],
  ['scope revoked',db=>db.exec('DELETE FROM staff_branch_scopes WHERE staff_id=100')],
  ['explicit role permission denied',db=>db.exec('INSERT INTO hrm_staff_permission_overrides VALUES(100,4,0)')],
  ['sessions revoked',db=>db.prepare('UPDATE hrm_staff_account_controls SET revoked_after_ms=? WHERE staff_id=100').run(Date.now()+1)],
  ['customer archived',db=>db.exec("UPDATE customers SET archived_at='2026-11-24' WHERE id=1")],
  ['published source policy changed',db=>db.exec("UPDATE erp_ui_revisions SET config_json='{\"tables\":[]}' WHERE id=1")],
]){
  const f=fixture(),body=await editBody(f,1,{amount:800,notes:name}),oldInvoice=JSON.stringify(row(f,'invoices',1));f.state.beforeBatch=change;
  const result=await invoke(f,request('PATCH',body));assert.equal(result.status,409,name+': '+JSON.stringify(result.body));assert.equal(JSON.stringify(row(f,'invoices',1)),oldInvoice,name);assert.equal(count(f,'erp_audit_logs'),0,name);
}
{
  const f=fixture();f.state.staffId=200;const body=await editBody(f,1,{amount:800,notes:'Wildcard cannot erase deny'});
  f.state.beforeBatch=db=>db.exec('INSERT INTO hrm_staff_permission_overrides VALUES(200,4,0)');
  assert.equal((await invoke(f,request('PATCH',body))).status,409,'Racing explicit HRM deny overrides assigned wildcard inside the mutation');assert.equal(row(f,'invoices',1).amount,1000);
}
{
  const f=fixture(),body=await editBody(f,2,{amount:900});f.state.beforeBatch=db=>db.exec("UPDATE payments SET payment_status='completed',approved_at='2026-11-24' WHERE id=2");
  assert.equal((await invoke(f,request('PATCH',body))).status,409,'Approval changes snapshot even when combined completed+pending sum is identical');
}
{
  const f=fixture(),body=await editBody(f,1,{amount:900});const req=request('PATCH',body),json=req.json.bind(req);
  req.json=async()=>{const data=await json();f.sqlite.prepare('UPDATE hrm_staff_account_controls SET revoked_after_ms=? WHERE staff_id=100').run(Date.now());return data;};
  assert.equal((await invoke(f,req)).status,409,'Revocation after authentication during body parsing cannot obtain a newer authorization timestamp');
}

// Optional service update uses verified same-router profile and target tariff,
// atomically queues work, and retains the exact desired Internet control.
{
  const f=fixture(),before=preserved(f),body=await editBody(f,1,{package_id:2,amount:725,notes:'Invoice plus explicit future service',update_current_package:true});
  const saved=await invoke(f,request('PATCH',body));assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal(saved.body.current_package_updated,true);assert.equal(saved.body.router_sync,'queued');assert.equal(saved.body.current_package.monthly_bill,900);
  const customer=row(f,'customers',1);assert.equal(customer.package_id,2);assert.equal(customer.monthly_bill,900,'Adjusted invoice amount is not the future tariff');assert.equal(customer.mikrotik_profile,'premium');assert.equal(customer.status,'active');assert.equal(customer.billing_status,'active');assert.equal(customer.expire_date,'2027-12-31');
  assert.equal(row(f,'mikrotik_agent_commands',1).status,'pending');assert.equal(row(f,'package_changes',1).staff_id,100);assert.deepEqual(preserved(f),before);
  assert.ok(f.state.maxBindings<=100,'Optional combined transaction stays below D1 bind limit');
}
for(const [name,change] of [
  ['newer desired ON/OFF version',db=>db.exec('UPDATE customer_connection_control SET version=8 WHERE customer_id=1')],
  ['target profile removed',db=>db.exec("DELETE FROM mikrotik_ppp_profiles WHERE router_id=10 AND profile_name='premium'")],
  ['target tariff changed',db=>db.exec('UPDATE packages SET price=950 WHERE id=2')],
  ['router command arrived',db=>db.exec("INSERT INTO mikrotik_agent_commands(router_id,customer_id,operation,status) VALUES(10,1,'sync','pending')")],
]){
  const f=fixture(),body=await editBody(f,1,{package_id:2,amount:725,update_current_package:true}),oldInvoice=JSON.stringify(row(f,'invoices',1)),oldCustomer=JSON.stringify(row(f,'customers',1));f.state.beforeBatch=change;
  const result=await invoke(f,request('PATCH',body));assert.equal(result.status,409,name+': '+JSON.stringify(result.body));assert.equal(JSON.stringify(row(f,'invoices',1)),oldInvoice);assert.equal(JSON.stringify(row(f,'customers',1)),oldCustomer);assert.equal(count(f,'package_changes'),0);
}
{
  const f=fixture(),before=preserved(f),body=await editBody(f,1,{package_id:2,amount:725,update_current_package:true}),invoices=rows(f,'invoices'),customers=rows(f,'customers');
  f.sqlite.exec("CREATE TRIGGER stop_invoice_audit BEFORE INSERT ON customer_audit_logs WHEN NEW.action='invoice-current-package-updated' BEGIN SELECT RAISE(ABORT,'fixture audit unavailable'); END");
  assert.equal((await invoke(f,request('PATCH',body))).status,503);
  assert.equal(rows(f,'invoices'),invoices);assert.equal(rows(f,'customers'),customers);assert.deepEqual(preserved(f),before);assert.equal(count(f,'mikrotik_agent_commands'),0);assert.equal(count(f,'package_changes'),0);assert.equal(count(f,'erp_audit_logs'),0);
}
{
  const f=fixture();for(let i=10;i<215;i++)f.sqlite.prepare("INSERT INTO invoices(id,customer_id,invoice_number,package_id,amount,status,issue_date) VALUES(?,1,?,1,1,'unpaid','2026-01-01')").run(i,'HISTORY-'+i);
  const data=await view(f);assert.equal(data.invoices.length,200);assert.equal(data.customer.due,1855,'Customer total is not truncated to the history page');
}
console.log('PASS issued invoice editor: scoped history/options and totals; explicit month/create notification behavior; exact invoice+ledger CAS; unpaid/partial/verified-paid amendments; legacy-paid remarks; immutable payments/receipts/finance; racing scope/resource/role/wildcard-deny/revocation guards; optional atomic tariff/profile/queue and rollback.');

function cancelFixture(){
  const f=fixture();
  f.sqlite.exec(`
    ALTER TABLE invoices ADD COLUMN paid_amount REAL DEFAULT 0;
    ALTER TABLE invoices ADD COLUMN due_amount REAL DEFAULT 0;
    ALTER TABLE invoices ADD COLUMN advance_applied REAL DEFAULT 0;
    ALTER TABLE invoices ADD COLUMN discount REAL DEFAULT 0;
    ALTER TABLE payment_settlements ADD COLUMN invoice_id INTEGER;
    CREATE TABLE invoice_tariff_settlements(invoice_id);
    CREATE TABLE branch_pop_ledger_entries(invoice_id);
    CREATE TABLE wallet_unused_returns(invoice_id);
    CREATE TABLE activation_invoice_coverage(invoice_id);
    CREATE TABLE activation_invoice_combined(invoice_id);
    CREATE TABLE payment_checkout_attempts(invoice_id);
    CREATE TABLE gateway_transactions(invoice_id);
    CREATE TABLE client_pgw_payments(invoice_id);
    CREATE TABLE unmatched_payments(assigned_invoice_id);
    CREATE TABLE payment_reassignment_requests(source_invoice_id,target_invoice_id);
    CREATE TABLE invoice_notification_queue(invoice_id,status);
    INSERT INTO permissions VALUES(18,'billing.delete_invoice');
    INSERT INTO role_permissions VALUES(10,18,1);`);
  return f;
}
{
  const f=cancelFixture(), profile=await view(f);
  assert.deepEqual(profile.invoices.filter(i=>i.can_cancel).map(i=>i.id),[1]);
  const body={...await editBody(f),reason:'Incorrect invoice'};
  assert.equal((await invoke(f,request('DELETE',{...body,reason:'   '}))).status,400);
  assert.equal((await invoke(f,request('DELETE',{...body,invoice_id:5,customer_id:2}))).status,404);
  for (const id of [2,3,4]) assert.equal((await invoke(f,request('DELETE',{...await editBody(f,id),reason:'duplicate'}))).status,409);
  const before=preserved(f),result=await invoke(f,request('DELETE',body));
  assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(row(f,'invoices',1).status,'cancelled');
  assert.equal(row(f,'invoices',1).notes,'Original');
  assert.equal(row(f,'invoices',1).amount,1000);
  const after=await view(f),cancelled=after.invoices.find(i=>i.id===1);
  assert.equal(cancelled.can_cancel,false);assert.equal(cancelled.due,0);assert.equal(cancelled.reserved_balance,0);
  assert.equal(profile.customer.due-after.customer.due,1000);
  assert.equal((await invoke(f,request('DELETE',body))).status,409);
  assert.equal((await invoke(f,request('PATCH',{...await editBody(f),notes:'replace'}))).status,409);
  assert.deepEqual(preserved(f),before);
  const audit=f.sqlite.prepare("SELECT * FROM erp_audit_logs WHERE action='invoice.issued.cancel'").all();
  assert.equal(audit.length,1);assert.equal(audit[0].actor_staff_id,100);assert.equal(JSON.parse(audit[0].after_json).reason,body.reason);
}
{
  const f=cancelFixture(), body={...await editBody(f),reason:'Duplicate'};
  f.sqlite.exec('DELETE FROM role_permissions WHERE permission_id=18');
  assert.equal((await invoke(f,request('DELETE',body))).status,403);
  assert.equal(row(f,'invoices',1).status,'unpaid');
}
for (const sql of [
  "INSERT INTO payments(id,invoice_id,customer_id,amount,payment_status) VALUES(17,1,1,10,'pending')",
  "UPDATE invoices SET advance_applied=20 WHERE id=1",
  "INSERT INTO payment_checkout_attempts VALUES(1)",
  "INSERT INTO invoice_notification_queue VALUES(1,'queued')",
  'DELETE FROM role_permissions WHERE permission_id=18',
  'DELETE FROM staff_branch_scopes WHERE staff_id=100',
  "CREATE TRIGGER no_cancel_log BEFORE INSERT ON erp_audit_logs BEGIN SELECT RAISE(ABORT,'no audit'); END"
]){
  const f=cancelFixture(),body={...await editBody(f),reason:'Incorrect invoice'};
  f.state.beforeBatch=db=>db.exec(sql);
  const result=await invoke(f,request('DELETE',body));
  assert.equal(result.status,sql.includes('no_cancel_log')?503:409,sql);
  assert.equal(row(f,'invoices',1).status,'unpaid');assert.equal(count(f,'erp_audit_logs'),0);
}
console.log('PASS retained cancellation, exact scope, mandatory reason, linked payment/advance/checkout locks, concurrency, role revocation and transactional audit');

// The exact manual POST path opts into recurring discounts only for an
// explicit month, applies the authorized amount once, and audits the final bill.
{
 const f=fixture();
 f.sqlite.exec("ALTER TABLE permissions ADD COLUMN module TEXT;ALTER TABLE permissions ADD COLUMN action TEXT;ALTER TABLE permissions ADD COLUMN description TEXT;CREATE TABLE package_configuration_details(package_id INTEGER PRIMARY KEY,vat_percent REAL);CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);INSERT INTO reseller_wallet_installation VALUES(1,'fixture');");
 f.sqlite.exec(readFileSync("migrations/2026-12-22-customer-staff-identity.sql","utf8"));
 f.sqlite.exec(readFileSync("migrations/2026-12-27-permanent-monthly-discount.sql","utf8"));
 f.sqlite.exec("INSERT INTO package_configuration_details VALUES(1,5);INSERT INTO customer_release_fields(customer_id,tenant_id,discount_type,discount_value,vat_enabled) VALUES(1,'fixture','fixed',100,1);");
 const original=row(f,'invoices',1),payload={customer_id:1,package_id:1,amount:300,billing_period:'2029-03',notify:false};
 const issued=await invoke(f,request('POST',payload));assert.equal(issued.status,201,JSON.stringify(issued.body));
 const actual=f.sqlite.prepare("SELECT base_amount,discount_amount,net_amount,vat_amount,amount,permanent_discount_pending FROM invoices WHERE id=?").get(issued.body.invoice_id);
 assert.deepEqual({...actual},{base_amount:300,discount_amount:100,net_amount:200,vat_amount:10,amount:210,permanent_discount_pending:0});
 assert.equal(JSON.parse(f.sqlite.prepare("SELECT after_json FROM erp_audit_logs WHERE action='invoice.manual.create' AND entity_id=?").get(String(issued.body.invoice_id)).after_json).amount,210);
 assert.equal((await invoke(f,request('POST',payload))).status,409);
 assert.equal((await invoke(f,request('POST',{...payload,customer_id:2,billing_period:'2029-04'}))).status,404);
 f.sqlite.exec("UPDATE customer_release_fields SET discount_value=200 WHERE customer_id=1");
 assert.deepEqual(row(f,'invoices',1),original);
 assert.equal(row(f,'invoices',issued.body.invoice_id).amount,210);
 const charge=await invoke(f,request('POST',{customer_id:1,package_id:1,amount:300,notify:false}));
 assert.equal(charge.status,201);assert.equal(row(f,'invoices',charge.body.invoice_id).amount,300);assert.equal(row(f,'invoices',charge.body.invoice_id).base_amount,null);
}
console.log('PASS permanent monthly manual invoice override, amount audit, scope and duplicate guards, history and nonrecurring fees');
