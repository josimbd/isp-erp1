#!/usr/bin/env node
// Actual route/helper SQL against isolated SQLite; authentication is a controlled
// boundary stub. This is not live D1, session verification, or Android testing.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

let principal = null;
let notificationCalls = 0;
let smsGatewayReady = false;
let smsVaultConfigured = false,smsVaultEnabled=false;
let smsVaultEnabledReads = 0;
let smsOutcome = {success:true};
const sentMessages = [];
const root = process.cwd();
const context = vm.createContext({ Response, Request, URL, Headers, crypto, console, TextEncoder, TextDecoder, Date, setTimeout, clearTimeout });
const modules = new Map();
const auth = {
  getStaffSession: async () => principal,
  hasPermission: (actor, key) => !!actor && (actor.permissions.includes('*') || actor.permissions.includes(key)),
  isSameOrigin: request => request.headers.get('Origin') === new URL(request.url).origin,
  currentStaffPermissions: async () => principal?.permissions || [],
  verifyPassword: async () => {throw new Error('Unexpected SMS password re-authentication in legacy staff scope fixture');},
  digestHex: async value => Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))).toString('hex'),
};
// Load the actual pure SMS contract so new exported presets/settings cannot
// make this isolated staff-scope harness fail at VM module-link time. Keep
// notification I/O, credential access and mutation strictly stubbed.
const smsShared=new vm.SourceTextModule(stripTypeScriptTypes(fs.readFileSync(path.resolve(root,'app/lib/sms.ts'),'utf8'),{mode:'transform'}),{context,identifier:'fixture:sms-shared'});
await smsShared.link(()=>{throw Error('Unexpected SMS shared import in staff fixture');});
await smsShared.evaluate();
const smsContract=Object.fromEntries(Object.keys(smsShared.namespace).map(key=>[key,smsShared.namespace[key]]));
const mocks = {
  'auth.server.ts': auth,
  'commercial-license.server.ts': {requireLicensedAction:async()=>null},
  'pppoe-secret.server.ts': {encryptPppoeSecret: async () => {throw new Error('Unexpected credential write');}},
  'nid-encryption.server.ts': {encryptNid: async () => {throw new Error('Unexpected NID write');}},
  'sms.ts': {...smsContract,renderSmsTemplate: () => {throw new Error('Unexpected template rendering in legacy staff scope fixture');},sendSms: async (_db,phone,message) => {notificationCalls++; sentMessages.push({phone,message}); return smsOutcome;},getSmsConfig: async () => ({apiUrl:smsGatewayReady?'https://gateway.example.invalid/send':null})},
  'customer-retention.server.ts': {retentionAccess:async()=>{throw Error('Unexpected retention action in legacy SMS fixture')},retentionPreview:async()=>{throw Error('Unexpected retention preview in legacy SMS fixture')}},
  'sms-vault.server.ts': {openSmsRetry:async()=>{throw Error('Unexpected SMS retry payload disclosure');},sealSmsRetry:async()=>{throw Error('Unexpected SMS retry payload write');},retireCustomSmsGateway:async()=>{throw Error('Unexpected SMS gateway retirement');},revealSmsGatewayCredentials: async () => {throw new Error('Unexpected credential disclosure');},sendSmsViaVault: async () => {throw new Error('Unexpected encrypted gateway dispatch');},smsGatewayConfigured: async () => smsVaultConfigured,smsGatewayEnabled: async () => {smsVaultEnabledReads++;return smsVaultEnabled;},setSmsGatewayEnabled: async () => {throw new Error('Unexpected gateway state change');},updateSmsGatewayCredentials: async () => {throw new Error('Unexpected gateway credential update');},refreshSmsGatewayBalance:async()=>{throw Error('Unexpected live balance request');},checkKhudebartaDelivery:async()=>{throw Error('Unexpected DLR request');},probeBulk24Gateway:async()=>{throw Error('Unexpected connection probe');},saveSmsGatewayPortal:async()=>{throw Error('Unexpected portal update');},setSmsGatewayService:async()=>{throw Error('Unexpected service change');},smsGatewayServiceEnabled:async()=>{throw Error('Unexpected service selection');}},
  'email.ts': {sendInvoiceEmail: async () => {notificationCalls++; return {success:true};},invoiceEmailReady: async env => Boolean(env.RESEND_API_KEY?.trim() && env.INVOICE_FROM_EMAIL?.trim())},
};
function loaderDeclaration(original,name="loader") {
  // The React Router entry is exported; the shared server helper must stay private.
  const visibility = name === "loader" ? "export\\s+" : "";
  const pattern=new RegExp("^"+visibility+"async\\s+function\\s+"+name+"\\s*\\(","m");
  const start = pattern.exec(original)?.index;
  assert.notEqual(start,undefined,'Customer page loader must remain discoverable');
  // The security job uses Node alone. Let its TypeScript parser find the first
  // complete declaration instead of counting braces inside SQL/templates or
  // including unrelated JSX helpers before the page's default export.
  let lastError;
  for (let end=original.indexOf('}',start);end!==-1;end=original.indexOf('}',end+1)) {
    const candidate=original.slice(start,end+1);
    try {
      const stripped=stripTypeScriptTypes(candidate,{mode:'strip'});
      // A type-only overload signature is not the executable loader.
      if (pattern.test(stripped.trim())) return candidate;
    } catch(error) {
      if(error.code!=='ERR_INVALID_TYPESCRIPT_SYNTAX')throw error;
      lastError=error;
    }
  }
  throw new Error('Customer page loader must be a complete executable declaration',{cause:lastError});
}
async function load(filename,dependency=false) {
  const absolute = path.resolve(root,filename);
  if (modules.has(absolute)) return modules.get(absolute);
  const mock = mocks[path.basename(absolute)];
  if (mock) {
    const module = new vm.SyntheticModule(Object.keys(mock), function(){for(const [key,value] of Object.entries(mock)) this.setExport(key,value);},{context,identifier:absolute});
    modules.set(absolute,module); return module;
  }
  let original = fs.readFileSync(absolute,'utf8');
  if (path.extname(absolute) === '.json') {
    const data = JSON.parse(original);
    const module = new vm.SyntheticModule(['default'], function(){ this.setExport('default', data); }, {context, identifier:absolute});
    modules.set(absolute, module);
    return module;
  }
  if (path.basename(absolute) === 'customers._index.tsx') {
    // Evaluate the actual page loader and data imports without rendering JSX.
    const imports=original.split('\n').filter(line=>/^import .* from "\.\.\/lib\/(permanent-discount.server|cascade.server|pending-collections.server|ledger-network|ledger-network.server|configuration-options|billing-status|db|customer-presence-summary|customer-branch-scope.server|online-client-monitoring.server|auth.server|sms|email|list-layout|list-layout.server|ui-table.server)";/.test(line));
    assert.equal(imports.length,17,'Load the page data dependencies from source');
    original=imports.join('\n')+'\n'+loaderDeclaration(original)+'\n'+loaderDeclaration(original,'loadCustomerDirectory')+'\nexport default null;';
  }
  const source = stripTypeScriptTypes(original,{mode:'strip'});
  const module = new vm.SourceTextModule(source,{context,identifier:absolute});
  modules.set(absolute,module);
  if(dependency)return module;
  // Node links the dependency graph recursively. Linking each child again
  // races when two modules import the same tenant policy.
  if(module.status==="unlinked")await module.link(async(specifier,owner)=>{
    const base=path.resolve(path.dirname(owner.identifier),specifier);
    const target=[base,base+'.ts',base+'.tsx'].find(candidate=>fs.existsSync(candidate));
    if(!target)throw new Error('Unexpected import: '+specifier);
    return load(target,true);
  });
  return module;
}
async function route(name) {
  const module=await load('app/routes/'+name);
  if(module.status!=='evaluated')await module.evaluate();
  return module.namespace;
}
const sqlite = new DatabaseSync(':memory:');
const textColumns = 'customer_photo_key name phone email address present_address permanent_address status billing_status client_type client_profile mikrotik_profile connection_type device_serial connection_date expire_date client_code username server_name created_at updated_at archived_at mobile_number district upazila fiber_code registration_form_no nid_number protocol_type reference_by assigned_to';
sqlite.exec(`
  CREATE TABLE customers(id INTEGER PRIMARY KEY, package_id INTEGER,box_id INTEGER,mikrotik_router_id INTEGER,monthly_bill REAL DEFAULT 1000,balance REAL DEFAULT 0,is_vip INTEGER DEFAULT 0, ${textColumns.split(' ').map(c=>c+' TEXT').join(',')});
  CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,price REAL DEFAULT 1000,speed_mbps INTEGER DEFAULT 20,duration_days INTEGER DEFAULT 30,mikrotik_router_id INTEGER,is_active INTEGER DEFAULT 1);
  CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER DEFAULT 1);
  CREATE TABLE staff_branch_scopes(id INTEGER PRIMARY KEY,staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  ${process.getBuiltinModule('fs').readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8')}
  CREATE TABLE customer_network_devices(id INTEGER PRIMARY KEY,customer_id INTEGER,router_id INTEGER,status TEXT);
  CREATE TABLE config_options(id INTEGER PRIMARY KEY,name TEXT,parent_id INTEGER,category TEXT,status TEXT,code TEXT,description TEXT);
  CREATE TABLE customer_connection_state(customer_id INTEGER,connection_status TEXT,last_checked_at TEXT,last_online_at TEXT,offline_since TEXT,online_since TEXT);
  CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,role TEXT,is_active INTEGER DEFAULT 1);
  CREATE TABLE invoices(id INTEGER PRIMARY KEY,invoice_number TEXT UNIQUE,customer_id INTEGER,package_id INTEGER,amount REAL,status TEXT,issue_date TEXT,due_date TEXT,paid_date TEXT,payment_method TEXT,billing_period TEXT,archived_at TEXT,notes TEXT,created_at TEXT,access_token_hash TEXT,access_expires_at TEXT);
  CREATE TABLE payments(advance_amount REAL NOT NULL DEFAULT 0,id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,amount REAL,discount_amount REAL DEFAULT 0,payment_method TEXT,transaction_id TEXT,reference TEXT,payment_date TEXT,payment_status TEXT,notes TEXT,created_at TEXT,entry_by INTEGER,received_by INTEGER,approved_by INTEGER);
  CREATE TABLE tickets(id INTEGER PRIMARY KEY,ticket_number TEXT,customer_id INTEGER,subject TEXT,description TEXT,priority TEXT,status TEXT,assigned_to INTEGER,created_at TEXT,updated_at TEXT,resolved_at TEXT);
  CREATE TABLE package_changes(id INTEGER,customer_id INTEGER,old_package_name TEXT,new_package_name TEXT,change_type TEXT,old_price REAL,new_price REAL,price_difference REAL,requested_by TEXT,created_at TEXT);
  CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,before_json TEXT,after_json TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
  CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
  CREATE TABLE roles(id INTEGER PRIMARY KEY,is_active INTEGER);
  CREATE TABLE staff_role_assignments(staff_id INTEGER,role_id INTEGER);
  CREATE TABLE payment_change_history(id INTEGER PRIMARY KEY,payment_id INTEGER,field_name TEXT,old_value TEXT,new_value TEXT,changed_by INTEGER);
  INSERT INTO erp_mikrotik_routers VALUES(1,10,1,1),(2,10,2,1),(3,20,3,1),(4,10,1,0);
  INSERT INTO packages(id,name,mikrotik_router_id) VALUES(1,'North A',1),(2,'North B',2),(3,'South',3),(4,'Inactive',4),(5,'Unmapped',NULL);
  INSERT INTO staff(id,name,role) VALUES(100,'North A','manager'),(101,'North branch','manager'),(200,'South','manager'),(900,'No scope','staff'),(1,'Admin','admin');
  INSERT INTO staff_branch_scopes(staff_id,branch_id,pop_id) VALUES(100,10,1),(101,10,NULL),(200,20,3);
  ALTER TABLE erp_mikrotik_routers ADD COLUMN name TEXT;
  UPDATE erp_mikrotik_routers SET name='Fixture router '||id;
  CREATE TABLE branches(id INTEGER PRIMARY KEY,name TEXT);
  CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER,name TEXT);
  INSERT INTO branches VALUES(10,'North branch'),(20,'South branch');
  INSERT INTO pops VALUES(1,10,'North A POP'),(2,10,'North B POP'),(3,20,'South POP');
  CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
  INSERT INTO reseller_wallet_installation VALUES(1,'fixture_tenant');
  CREATE TABLE mikrotik_managed_routers(tenant_id TEXT,router_id INTEGER);
`);
const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Dhaka'}).format(new Date());
const customerInsert=sqlite.prepare("INSERT INTO customers(id,name,phone,package_id,mikrotik_router_id,status,billing_status,client_code,created_at,updated_at,archived_at) VALUES(?,?,?, ?,?,'active','active',?,?,?,?)");
for(const [id,pkg,router,archived] of [[1,1,1,null],[2,2,2,null],[3,3,3,null],[4,5,null,null],[5,1,1,null],[6,1,1,'2026-01-01'],[7,1,null,null],[8,4,4,null],[9,5,null,null]]) {
  customerInsert.run(id,'Customer '+id,'0170000000'+id,pkg,router,'C'+id,today,today,archived);
  sqlite.prepare("INSERT INTO invoices(id,invoice_number,customer_id,package_id,amount,status,issue_date,due_date,created_at) VALUES(?,?,?,?,1000,'unpaid',?,?,?)").run(id,'INV-'+id,id,pkg,today,today,today);
  sqlite.prepare("INSERT INTO payments(id,invoice_id,customer_id,amount,payment_method,payment_date,payment_status,entry_by) VALUES(?,?,?,?,'cash',?,'completed',100)").run(id,id,id,id*10,today);
  sqlite.prepare("INSERT INTO tickets(id,ticket_number,customer_id,subject,description,priority,status,created_at) VALUES(?,?,?,'Test','Fixture','medium','open',?)").run(id,'TKT-'+id,id,today);
  sqlite.prepare("INSERT INTO package_changes(id,customer_id,created_at) VALUES(?,?,?)").run(id,id,today);
}
sqlite.exec("INSERT INTO customer_network_devices VALUES(1,5,2,'active'),(2,9,1,'active')");
sqlite.exec(`
  INSERT INTO config_options(id,name,parent_id,category,status) VALUES
    (10,'North zone',NULL,'zone','active'),(20,'South zone',NULL,'zone','active'),
    (11,'North A subzone',10,'sub-zone','active'),(12,'North B subzone',10,'sub-zone','active'),(21,'South subzone',20,'sub-zone','active'),
    (101,'North A box',11,'box','active'),(102,'North B box',12,'box','active'),(201,'South box',21,'box','active');
  UPDATE customers SET box_id=CASE WHEN id IN (1,6,7,9) THEN 101 WHEN id IN (2,5) THEN 102 ELSE 201 END,
    server_name='router-'||id,protocol_type='protocol-'||id,mikrotik_profile='profile-'||id,
    client_type='type-'||id,connection_type='connection-'||id;
`);
for(const {id} of sqlite.prepare("SELECT id FROM customers").all())for(const [category,prefix] of [['protocol-type','protocol'],['connection-type','connection'],['client-type','type']])sqlite.prepare("INSERT INTO config_options(name,category,status) VALUES(?,?,'active')").run(prefix+'-'+id,category);
let writes=0,afterSmsClaim=null;
function statement(sql,args=[]) {
  return { sql,args, bind(...values){return statement(sql,values);},
    async first(){return sqlite.prepare(sql).get(...args) ?? null;},
    async all(){return {results:sqlite.prepare(sql).all(...args)};},
    async run(){const result=sqlite.prepare(sql).run(...args);writes++;if(afterSmsClaim&&result.changes&&sql.includes("INSERT INTO system_logs")&&sql.includes("SELECT 'info','sms'")){const hook=afterSmsClaim;afterSmsClaim=null;hook();}return {success:true,meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}};}
  };
}
const db={prepare:statement,async batch(statements){sqlite.exec('BEGIN');try{const results=[];for(const s of statements)results.push(await s.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
// customers.type.view is granted wherever customers.view was (2027-01-01-staff-finance-scope.sql).
const permissions=['customers.view','customers.type.view','billing.view','payments.view','billing.create_invoice','payments.create','payments.remarks.edit','customers.create'];
const actor=(id=100,role='manager',grants=permissions)=>({staffId:id,role,name:'Fixture',email:'fixture@example.invalid',permissions:grants});
const args=(url,method='GET',body,origin='https://erp.example.invalid')=>({request:new Request('https://erp.example.invalid'+url,{method,headers:{Origin:origin,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})}),context:{cloudflare:{env:{DB:db,PAYMENT_POLICY_MODE:'owner_standalone'}}}});
// Pre-link shared authority once; concurrent VM import paths otherwise
// attempt to link the same unlinked SourceTextModule.
await load("app/lib/installation-identity.server.ts");
await load("src/core/cacheLayer.ts");
await load("src/core/idempotency.ts");
const customerApi=await route('api.customers.tsx');
const invoiceApi=await route('api.invoices.tsx');
const paymentApi=await route('api.payments.tsx');
const ticketApi=await route('api.tickets.tsx');
const ticketUpdate=await route('api.tickets-update.tsx');
const ticketCreate=await route('api.tickets-new.tsx');
const reportApi=await route('api.reports.tsx');
const customerPage=await route('customers._index.tsx');
const ids=rows=>Array.from(rows,row=>Number(row.id)).sort((a,b)=>a-b);
sqlite.exec("UPDATE customers SET customer_photo_key='customers/fixture/portrait-private' WHERE id IN (1,3); UPDATE customers SET customer_photo_key='invalid-portrait-private' WHERE id=7");
for(const [api,url] of [[customerApi,'/api/customers'],[invoiceApi,'/api/invoices'],[paymentApi,'/api/payments'],[ticketApi,'/api/tickets'],[reportApi,'/api/reports?report=customers']]) {
  principal=null;assert.equal((await api.loader(args(url))).status,401);
  principal=actor(100,'manager',[]);assert.equal((await api.loader(args(url))).status,403);
}
for(const [staff,expected] of [[100,[1,7,9]],[101,[1,2,7,9]],[200,[3]],[900,[]]]) {
  principal=actor(staff);
  const directory=await customerPage.loader(args('/customers?limit=50'));
  assert.deepEqual(ids(directory.data),expected,'HTML directory loader must share API row scope');
  assert.deepEqual(ids(directory.data.filter(row=>Number(row.has_profile_photo)===1)),expected.filter(id=>id===1||id===3),'Only valid visible photo pointers project a flag');
  assert.ok(!JSON.stringify(directory.data).includes('portrait-private'),'Photo storage keys remain server-side');
  assert.equal(directory.total,expected.length,'HTML directory total scope');
  for(const counter of ['active','due','newThisMonth'])assert.equal(directory.stats[counter],expected.length,'HTML directory '+counter+' KPI scope');
  assert.equal(directory.stats.presence.total,expected.length,'HTML directory presence scope');
  assert.equal(directory.stats.disabled,0,'Disabled account KPI uses scoped account states');
  assert.equal(directory.stats.expiredDue,expected.length,'Expired/Due counts the same visible unpaid clients');
  for(const [key,prefix] of [['servers','router-'],['protocols','protocol-'],['profiles','profile-'],['clientTypes','type-'],['connectionTypes','connection-']]) {
    assert.deepEqual(Array.from(directory.filterOptions[key],item=>item.value).sort(),expected.map(id=>prefix+id).sort(),'HTML directory '+key+' options scope');
  }
  const expectedBoxes=[...new Set(expected.map(id=>id===2?102:id===3?201:101))].sort((a,b)=>a-b);
  assert.deepEqual(ids(directory.filterOptions.boxes),expectedBoxes,'Box filter cannot expose other branches');
  assert.deepEqual(ids(directory.boxes),expectedBoxes,'Legacy box field shares scope');
  assert.deepEqual(ids(directory.filterOptions.zones),[...new Set(expectedBoxes.map(id=>id===201?20:10))],'Zone filter scope');
  assert.deepEqual(ids(directory.filterOptions.subZones),expectedBoxes.map(id=>id===201?21:id===102?12:11),'Subzone filter scope');
  assert.deepEqual(ids(directory.filterOptions.packages),[...new Set(expected.map(id=>id===2?2:id===3?3:id===9?5:1))].sort((a,b)=>a-b),'Package filter scope');
  assert.deepEqual(ids(directory.filterOptions.routers),[...new Set(expected.map(id=>id===2?2:id===3?3:1))].sort((a,b)=>a-b),'Router selector uses only unambiguous visible customer mappings');
  assert.deepEqual(ids(directory.filterOptions.branches),expected.length?[staff===200?20:10]:[],'Branch selector cannot enumerate another branch');
  assert.deepEqual(ids(directory.filterOptions.pops),[...new Set(expected.map(id=>id===2?2:id===3?3:1))].sort((a,b)=>a-b),'POP selector shares customer scope');
  assert.deepEqual(ids(directory.staff),staff===100?[100]:staff===101?[100,101]:staff===200?[200]:[],'Staff filter scope');
  const customers=await (await customerApi.loader(args('/api/customers?limit=50'))).json();
  assert.deepEqual(ids(customers.data),expected,'Customer scope');assert.equal(customers.pagination.total,expected.length);
  assert.deepEqual(ids((await (await invoiceApi.loader(args('/api/invoices'))).json()).data),expected,'Invoice scope');
  const payments=await (await paymentApi.loader(args('/api/payments'))).json();
  assert.deepEqual(ids(payments.payments),expected,'Payment scope');assert.equal(payments.total,expected.length);
  assert.equal(payments.summary.collected,expected.reduce((sum,id)=>sum+id*10,0),'Summary shares row scope');
  assert.deepEqual(ids(payments.invoices),expected,'Invoice options share row scope');
  assert.deepEqual(ids((await (await ticketApi.loader(args('/api/tickets'))).json()).data),expected,'Ticket scope');
  for(const report of ['customers','newCustomers','disconnected','packages','packageChanges','invoices','payments','due','tickets']) {
    const response=await reportApi.loader(args('/api/reports?report='+report));assert.equal(response.status,200,report);
    const result=await response.json();
    for(const row of result.rows)if(row['Customer ID']!==undefined)assert.ok(expected.includes(Number(row['Customer ID'])),report+' leaked scope');
    if(report==='packages')assert.equal(result.rows.reduce((sum,row)=>sum+row.Customers,0),expected.length,'Package totals scope');
  }
}
// A pending badge must come from the same client, invoice and branch as its row.
sqlite.exec("SAVEPOINT pending_directory");
try{
 sqlite.exec(`INSERT INTO payments(id,invoice_id,customer_id,amount,payment_status)
   VALUES(1001,1,1,30,'pending'),(1002,1,1,35,'pending'),(1003,3,3,1,'pending'),
    (1004,7,7,1,'rejected'),(1005,3,1,1,'pending')`);
 for(const [id,counts] of [[100,{1:2,7:0,9:0}],[200,{3:1}],[900,{}]]){
   principal=actor(id);
   const list=await customerPage.loader(args('/customers?limit=50'));
   assert.deepEqual(Object.fromEntries(list.data.map(row=>[row.id,row.pending_collection_count])),counts);
 }
 principal=actor(100,'manager',permissions.filter(p=>p!=='payments.view'));
 const restricted=await customerPage.loader(args('/customers?limit=50'));
 assert.ok(restricted.data.every(row=>!('pending_collection_count' in row)));
}finally{sqlite.exec("ROLLBACK TO pending_directory; RELEASE pending_directory");}
principal=actor();
// All ordinary Billing Status views use the existing scoped Client loader.
// Test matching foreign customers, other statuses and the exclusive Left view.
{
 sqlite.exec("SAVEPOINT customer_status_filters");
 const statusKeys=["billing_status","status","customer_status","client_view"];
 const set=sqlite.prepare("UPDATE customers SET billing_status=? WHERE id=?");
 try{
  principal=actor();
  for(const value of ["pending","active","free","personal","inactive"]){
   set.run(" "+value.toUpperCase()+" ",1);set.run(value,3);set.run(value==="active"?"pending":"active",7);set.run("left",9);
   for(const key of statusKeys){
    const view=await customerPage.loader(args("/customers?"+key+"="+value+"&limit=50"));
    assert.deepEqual(ids(view.data),[1],key+"="+value+" filter must not reveal another Branch/POP or Left client");
    assert.equal(view.total,1,value+" count shares the scoped filter");
    assert.equal(view.filters.billingStatus,value);
    assert.equal(view.status,"","Old links must not also filter the operational account status");
    assert.equal(view.stats.active,1,"The Active card counts only the saved Active billing status");
   }
  }
  const clients=query=>customerPage.loader(args("/customers?"+query));
  for(const key of statusKeys)assert.equal((await clients(key+"=left")).total,0,"Left stays on its exclusive history route");
  assert.deepEqual(ids((await clients("client_view=all")).data),[1,7],"All ordinary statuses exclude Left");
  assert.deepEqual(ids((await clients("status=active&billing_status=inactive")).data),[1],"The explicit billing filter wins over an old bookmark");
  set.run(null,7);
  assert.equal((await clients("status=active")).total,0,"An active service with missing billing status must not be inferred as billed Active");
  set.run("active",7);
  await assert.rejects(clients("client_view=invalid"),error=>error.status===400);
  sqlite.exec(`INSERT INTO config_options(name,category,status,code) VALUES
    ('On hold','billing-status','active','on-hold'),('Left','billing-status','active','LEFT'),
    ('Expired option','billing-status','inactive','expired');
    UPDATE customers SET billing_status='On-Hold' WHERE id=1;
    UPDATE customers SET status=' Left ' WHERE id=7;`);
  const custom=await clients("billing_status=ON-HOLD");
  assert.deepEqual(ids(custom.data),[1]);
  assert.deepEqual(Array.from(custom.filterOptions.billingStatuses,o=>o.value),["on-hold"]);
  assert.equal(custom.stats.active,0,"A Left account cannot count toward Active even when billing_status is active");
  for(const legacy of ["blocked","deactivated","waiver"]){
   sqlite.prepare("UPDATE customers SET status=? WHERE id=1").run(legacy);
   assert.deepEqual(ids((await clients("status="+legacy+"&billing_status=on-hold")).data),[1]);
   assert.equal((await clients("status="+legacy+"&billing_status=free")).total,0);
  }
 }finally{sqlite.exec("ROLLBACK TO customer_status_filters; RELEASE customer_status_filters");}
}
// The dedicated destination never widens to All when filters or search change.
{
 const module=await load('app/routes/customers.inactive-pending.tsx');
 if(module.status!=='evaluated')await module.evaluate();
 const directory=query=>module.namespace.loader(args('/customers/inactive-pending'+query));
 const orderedIds=rows=>Array.from(rows,row=>Number(row.id));
 sqlite.exec("SAVEPOINT inactive_pending_menu");
 try{
  sqlite.exec("UPDATE customers SET billing_status=CASE id WHEN 1 THEN ' InAcTiVe ' WHEN 7 THEN ' Pending ' WHEN 3 THEN 'inactive' WHEN 9 THEN 'pending' ELSE 'free' END; UPDATE customers SET status=' Left ' WHERE id=9");
  const scoped=await directory('');
  assert.deepEqual(orderedIds(scoped.data),[7,1], 'Pending precedes Inactive before pagination');
  assert.equal(scoped.total,2);
  assert.equal(scoped.stats.presence.total,2,'Dedicated total uses both the fixed status and the staff scope');
  assert.deepEqual(ids((await directory('?billing_status=PENDING&limit=10&sort=name')).data),[7]);
  assert.deepEqual(orderedIds((await directory('?client_view=all')).data),[7,1]);
  for(const direction of ['asc','desc'])assert.deepEqual(orderedIds((await directory('?sort=name&dir='+direction)).data),[7,1], 'Sort changes order within each group only');
  assert.deepEqual(ids((await directory('?billing_status=inactive')).data),[1]);
  assert.equal((await directory('?billing_status=active&inactivePendingOnly=0&client_view=all')).total,0);
  assert.deepEqual(ids((await directory('?billing_status=pending&billing_status=active')).data),[7],'Repeated status parameters cannot remove the fixed status pair');
  assert.equal((await directory('?q=Customer%203')).total,0);
  assert.equal((await directory('?billing_status=left')).total,0);
  for(let id=20;id<=29;id++){
   customerInsert.run(id,'Z pending '+id,'017001000'+id,1,1,'PN'+id,today,today,null);
   sqlite.prepare("UPDATE customers SET billing_status='pending' WHERE id=?").run(id);
  }
  for(const dir of ['asc','desc']){
   const first=await directory('?limit=10&page=1&sort=name&dir='+dir);
   const second=await directory('?limit=10&page=2&sort=name&dir='+dir);
   assert.equal(first.total,12);
   assert.equal(first.data.length,10);
   assert.ok(orderedIds(first.data).every(id=>id!==1), 'Inactive cannot appear before Pending across pages');
   assert.equal(orderedIds(second.data).at(-1),1);
  }
  principal=null;
  await assert.rejects(directory(''),error=>error.status===401);
  principal={...actor(),permissions:[]};
  await assert.rejects(directory(''),error=>error.status===403);
 }finally{sqlite.exec("ROLLBACK TO inactive_pending_menu; RELEASE inactive_pending_menu");principal=actor();}
}
console.log("PASS Pending & Inactive destination: fixed normalized statuses, scoped counts, URL tampering, Left exclusion, and direct-route roles");
console.log("PASS all Billing Status views retain Client List data scope and exclusive Left classification");
assert.equal((await customerPage.loader(args('/customers?q=Customer%203'))).total,0,'HTML directory search cannot bypass scope');
assert.deepEqual(ids((await customerPage.loader(args('/customers?router=1&branch=10&pop=1&zone=10&sub_zone=11&package=1'))).data),[1,7],'Primary filters compose before pagination');
for(const query of ['router=3','branch=20','pop=3'])assert.equal((await customerPage.loader(args('/customers?'+query))).total,0,'Exact network filter cannot bypass staff scope');
for(const query of ['router=-1','router=1%20OR%201=1','branch=0','pop=9007199254740992','attention=anything'])
  await assert.rejects(customerPage.loader(args('/customers?'+query)),error=>error.status===400,'Reject invalid URL filter '+query);
sqlite.exec("UPDATE customers SET status='blocked' WHERE id=1; UPDATE customers SET status='deactivated' WHERE id=3");
const disabledDirectory=await customerPage.loader(args('/customers?attention=disabled'));
assert.deepEqual(ids(disabledDirectory.data),[1]);assert.equal(disabledDirectory.stats.disabled,1,'Disabled card and filter exclude foreign staff scope');
assert.deepEqual(ids((await customerPage.loader(args('/customers?attention=expired_due'))).data),[1,7,9]);
sqlite.exec("UPDATE customers SET status='active' WHERE id IN (1,3)");
const directoryModule=await load('app/lib/db.ts');if(directoryModule.status!=='evaluated')await directoryModule.evaluate();
const verifiedMatches=await directoryModule.namespace.getCustomersPaginated(db,'198.51.100.70',1,50,'',{verifiedSessionIds:[1,3,1]},'default','desc',principal);
assert.deepEqual(ids(verifiedMatches.data),[1],'Server-resolved IP/MAC matches still pass the outer Branch/POP fence');
const constrainedMatches=await directoryModule.namespace.getCustomersPaginated(db,'198.51.100.70',1,50,'',{verifiedSessionIds:[1,3],routerId:'3'},'default','desc',principal);
assert.equal(constrainedMatches.pagination.total,0,'Verified session match never bypasses exact network filters');
assert.equal((await customerPage.loader(args('/customers?q=198.51.100.70&verifiedSessionIds=1'))).total,0,'Raw URLs cannot inject server-resolved session match IDs');
sqlite.exec("INSERT INTO mikrotik_managed_routers VALUES('foreign_tenant',1)");
assert.equal((await customerPage.loader(args('/customers?router=1'))).total,0,'Foreign managed ownership cannot be selected through a local router ID');
assert.equal((await customerPage.loader(args('/customers'))).filterOptions.routers.length,0,'Foreign management ownership is absent from network options');
sqlite.exec("DELETE FROM mikrotik_managed_routers");
// A hidden financial/network source field must not leak through counters,
// option inventories, or blind filters on the same directory.
const clientLayoutModule=await load('app/lib/list-layout.ts');
if(clientLayoutModule.status!=='evaluated')await clientLayoutModule.evaluate();
const setDeniedClientColumn=id=>sqlite.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run('staff_list_layout_v1:clients',JSON.stringify({version:2,revision:1,items:clientLayoutModule.namespace.initialItems('clients').map(item=>item.id===id?{...item,permission:'settings.private'}:item)}));
setDeniedClientColumn('c2');
assert.ok((await customerPage.loader(args('/customers'))).data.every(row=>!row.has_profile_photo),'Denied identity does not expose photo availability');
for(const id of ['c13','c15']){
  setDeniedClientColumn(id);
  const denied=await customerPage.loader(args('/customers'));
  assert.equal(denied.filterPayments,false);assert.equal(denied.stats.due,undefined);
  assert.equal(denied.canFilterAttention,false);assert.equal(denied.stats.expiredDue,undefined);
  assert.ok(denied.data.every(row=>!('list_payment_status' in row)));
  await assert.rejects(customerPage.loader(args('/customers?payment_status=paid')),error=>error.status===403);
  await assert.rejects(customerPage.loader(args('/customers?attention=expired_due')),error=>error.status===403);
  if(id==='c15')await assert.rejects(customerPage.loader(args('/customers?sort=due')),error=>error.status===403);
}
setDeniedClientColumn('c22');
{
 const module=await load('app/routes/customers.inactive-pending.tsx');
 await assert.rejects(module.namespace.loader(args('/customers/inactive-pending')),error=>error.status===403,'Dedicated filtering must not bypass a hidden Billing Status field');
}
const deniedBilling=await customerPage.loader(args('/customers'));
assert.equal(deniedBilling.stats.active,undefined);
assert.equal(deniedBilling.filterOptions.billingStatuses.length,0);
assert.ok(deniedBilling.data.every(row=>!('billing_status' in row)));
for(const key of ['billing_status','client_view','status','customer_status'])await assert.rejects(customerPage.loader(args('/customers?'+key+'=active')),error=>error.status===403);
setDeniedClientColumn('c18');
const deniedServer=await customerPage.loader(args('/customers'));
assert.equal(deniedServer.canFilterServer,false);assert.equal(deniedServer.filterOptions.servers.length,0);
assert.ok(deniedServer.data.every(row=>!('server_name' in row)));
assert.equal(deniedServer.filterOptions.routers.length,0);assert.equal(deniedServer.filterOptions.branches.length,0);assert.equal(deniedServer.filterOptions.pops.length,0);
assert.ok(deniedServer.data.every(row=>!('directory_router_name' in row)&&!('branch_name' in row)&&!('pop_name' in row)),'Denied router field carries no derived metadata');
await assert.rejects(customerPage.loader(args('/customers?server=router-1')),error=>error.status===403);
for(const query of ['router=1','branch=10','pop=1'])await assert.rejects(customerPage.loader(args('/customers?'+query)),error=>error.status===403);
for(const id of ['c19','c20']){
  setDeniedClientColumn(id);
  const denied=await customerPage.loader(args('/customers'));
  assert.equal(denied.canFilterConnection,false);
  for(const state of ['online','offline','unknown']){
    assert.equal(denied.stats.presence[state],undefined);
    await assert.rejects(customerPage.loader(args('/customers?connection_status='+state)),error=>error.status===403);
  }
  assert.ok(denied.data.every(row=>!('connection_status' in row)));
  if(id==='c19'){
    assert.ok(denied.data.every(row=>!('last_online_at' in row)&&!('connection_history' in row)), 'Last Seen redaction includes derived historical evidence');
    const layoutServer=await load('app/lib/list-layout.server.ts');
    if(layoutServer.status!=='evaluated')await layoutServer.evaluate();
    const populated=[{id:1,last_online_at:'2026-12-01 00:00:00',connection_history:{state:'connected',lastConnectedAt:'2026-12-01 00:00:00',lastDisconnectedAt:null}}];
    await layoutServer.namespace.listForStaff(db,principal,'clients',populated);
    assert.ok(!('last_online_at' in populated[0])&&!('connection_history' in populated[0]),'Actual shared redactor removes already-populated history, not just the UI');
  }
}
sqlite.prepare('DELETE FROM settings WHERE key=?').run('staff_list_layout_v1:clients');
assert.equal((await customerPage.loader(args('/customers'))).filterPayments,true,'Restoring source permission restores the authorized status action');
console.log('PASS customer field permissions: financial status/counters, server options, presence counters, and blind filters follow their source permissions');
principal=null;await assert.rejects(customerPage.loader(args('/customers')),error=>error.status===401);
principal=actor(100,'manager',[]);await assert.rejects(customerPage.loader(args('/customers')),error=>error.status===403);
principal=actor();
assert.equal((await (await customerApi.loader(args('/api/customers?q=Customer%203'))).json()).pagination.total,0,'Search cannot bypass scope');
assert.equal((await (await ticketApi.loader(args('/api/tickets?customer_id=3'))).json()).data.length,0,'Customer filter cannot bypass scope');
assert.equal((await ticketApi.loader(args('/api/tickets?customer_id=bad'))).status,400);
assert.equal((await reportApi.loader(args('/api/reports?report=security'))).status,403);
principal=actor(100,'admin',['*']);
assert.equal((await reportApi.loader(args('/api/reports?report=security'))).status,403,'Scoped administrators cannot view company audit');
const scopedAdminReport=await (await reportApi.loader(args('/api/reports?report=customers'))).json();
assert.deepEqual(scopedAdminReport.rows.map(row=>row['Customer ID']).sort((a,b)=>a-b),[1,7,9]);
principal=actor();

const csv=await (await reportApi.loader(args('/api/reports?report=customers&format=csv'))).text();
assert.ok(csv.includes('Customer 1'));assert.ok(!csv.includes('Customer 3'),'CSV bypass');
// Completed discounts reduce report debt; pending funds never do.
sqlite.exec("UPDATE payments SET discount_amount=50 WHERE id=1");
const dueRows=(await (await reportApi.loader(args('/api/reports?report=due'))).json()).rows;
assert.equal(dueRows.find(row=>Number(row['Customer ID'])===1).Due,940);
sqlite.exec("UPDATE payments SET discount_amount=NULL WHERE id=1");
const legacyDue=(await (await reportApi.loader(args('/api/reports?report=due'))).json()).rows;
assert.equal(legacyDue.find(row=>Number(row['Customer ID'])===1).Due,990);
const before=writes;
assert.equal((await invoiceApi.action(args('/api/invoices','POST',{customer_id:3,amount:100}))).status,404);
assert.equal((await invoiceApi.action(args('/api/invoices','POST',{customer_id:1,package_id:3,amount:100}))).status,404,'Cannot select an invoice package from another branch');
principal=actor(100,'manager',[...permissions,'payments.assign_receiver']);
for(const receiverId of [200,999]) {
  assert.equal((await paymentApi.action(args('/api/payments','POST',{customer_code:'C1',invoice_id:1,amount:100,payment_method:'cash',received_by:receiverId}))).status,404,'Payment entry rejects receiving staff outside scope or absent');
  assert.equal((await paymentApi.action(args('/api/payments','POST',{intent:'update',payment_id:1,received_by:receiverId}))).status,404,'Payment receiver update rejects staff outside scope or absent');
}
principal=actor();
assert.equal((await paymentApi.action(args('/api/payments','POST',{intent:'update',payment_id:3,notes:'wrong branch'}))).status,404);
assert.equal((await customerApi.action(args('/api/customers','POST',{name:'Wrong branch',phone:'01700000000',package_id:3}))).status,403);
assert.equal((await ticketUpdate.action(args('/api/tickets-update','POST',{ticket_id:1,status:'closed'}))).status,403);
assert.equal((await ticketCreate.action(args('/api/tickets-new','POST',{customer_id:1,subject:'test',description:'test'}))).status,403);
assert.equal(writes,before,'Denied requests must not write');assert.equal(notificationCalls,0);
// A direct-POP receiver must pass both the directory and write checks even
// when viewing a customer through a separate branch assignment.
principal=actor(100,'manager',[...permissions,'payments.assign_receiver']);
sqlite.exec(`INSERT INTO staff(id,name,role) VALUES(320,'Direct POP colleague','staff');
  INSERT INTO staff_direct_pop_scopes(staff_id,pop_id) VALUES(100,3),(320,3);`);
assert.ok((await (await paymentApi.loader(args('/api/payments'))).json()).staff.some(member=>member.id===320));
const editPayment=fields=>paymentApi.action(args('/api/payments','POST',{intent:'update',payment_id:1,...fields}));
assert.equal((await editPayment({received_by:'320'})).status,200);
sqlite.exec("UPDATE staff SET is_active=0 WHERE id=320");
assert.equal((await editPayment({notes:'Keep original receiver'})).status,200);
for(const malformed of [false,[],{},'5e1',' 320 '])
  assert.equal((await editPayment({received_by:malformed})).status,400);
assert.equal(sqlite.prepare('SELECT received_by FROM payments WHERE id=1').get().received_by,320);
assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM payment_change_history WHERE payment_id=1 AND field_name='received_by'").get().n,1);
assert.equal((await editPayment({received_by:''})).status,200,'A permitted explicit clear remains available');
sqlite.exec('DELETE FROM staff_direct_pop_scopes WHERE staff_id IN (100,320)');
principal=actor();
principal=actor(1,'admin',['*']);
for(const report of ['__proto__','constructor','toString','unknown'])assert.equal((await reportApi.loader(args('/api/reports?report='+report))).status,400,'Unknown report keys must fail closed');
assert.equal((await (await customerApi.loader(args('/api/customers?limit=50'))).json()).data.length,8,'Admin directory preserved');
const adminDirectory=await customerPage.loader(args('/customers?limit=50'));
assert.equal(adminDirectory.data.length,8,'Administrator HTML directory preserved');
assert.equal(adminDirectory.filterOptions.packages.length,5,'Administrator retains unassigned package options');
assert.equal(adminDirectory.filterOptions.boxes.length,3,'Administrator retains full geography options');
assert.equal((await ticketUpdate.action(args('/api/tickets-update','POST',{ticket_id:1,status:'closed'},'https://other.example.invalid'))).status,403);
assert.equal((await ticketUpdate.action(args('/api/tickets-update','POST',{ticket_id:1,status:'closed'}))).status,200);
assert.equal(sqlite.prepare('SELECT status FROM tickets WHERE id=1').get().status,'closed');
assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM erp_audit_logs WHERE action='support.ticket.update'").get().n,1);
// A cashier with create/view rights cannot edit an existing payment reference.
principal=actor(100,'manager',['payments.view','payments.create']);
let authorizedAudits=0;
const referenceChange={intent:'update',payment_id:1,reference:'DEMO-REVIEW'};
const auditedReferenceArgs=()=>{const requestArgs=args('/api/payments','POST',referenceChange),before=writes;
 Object.assign(requestArgs.context,{verificationRequest:requestArgs.request,paymentAuthorizationAudit:async staffId=>{
   assert.equal(staffId,100);assert.equal(writes,before,'Audit must precede the business mutation');authorizedAudits++;
 }});return requestArgs;};
assert.equal((await paymentApi.action(auditedReferenceArgs())).status,403);
assert.equal(authorizedAudits,0,'Denied payment edit must not record authorization');
principal=actor(100,'manager',['payments.view','payments.entry.edit']);
const noAudit=auditedReferenceArgs();delete noAudit.context.paymentAuthorizationAudit;
await assert.rejects(paymentApi.action(noAudit),error=>error.status===503);
assert.equal(authorizedAudits,0,'Missing Worker audit callback fails closed');
assert.equal((await paymentApi.action(auditedReferenceArgs())).status,200);
assert.equal(authorizedAudits,1,'Allowed edit requires exactly one authorization audit');
assert.equal(sqlite.prepare("SELECT reference FROM payments WHERE id=1").get().reference,'DEMO-REVIEW');
assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM payment_change_history WHERE payment_id=1 AND field_name='reference'").get().n,1);
principal=actor();sqlite.exec('DELETE FROM staff_branch_scopes WHERE staff_id=100');
assert.equal((await (await customerApi.loader(args('/api/customers'))).json()).data.length,0,'Revoked scope must take effect');
const mobileAuth=fs.readFileSync('apps/mobile/src/auth/auth-context.tsx','utf8');
assert.ok(mobileAuth.includes('Number(position.timestamp)')&&mobileAuth.includes('captured_at: capturedAt'),'Do not restamp old GPS fixes');


console.log('PASS: actual staff APIs isolate Branch/POP rows, aggregates, search, report exports and denied writes; admin ticket audit preserved');

// Reference row actions read only the clicked, scoped client and send only
// through an explicit authorized, idempotent action. All SMS calls are stubs.
sqlite.exec("INSERT INTO staff_branch_scopes(staff_id,branch_id,pop_id) VALUES(100,10,1); CREATE TABLE system_logs(id INTEGER PRIMARY KEY,level TEXT,category TEXT,message TEXT,entity_type TEXT,entity_id INTEGER,staff_id INTEGER,created_at TEXT DEFAULT CURRENT_TIMESTAMP)");
principal=actor();
for(const id of [2,3,4,5,6,8])assert.equal((await customerApi.loader(args('/api/customers?view=profile&customer_id='+id))).status,404,'Profile drawer rejects foreign, conflicting, archived or unmapped clients');
let profile=(await (await customerApi.loader(args('/api/customers?view=profile&customer_id=1'))).json());
assert.equal(profile.customer.phone,undefined,"Customer access alone does not grant phone disclosure");
assert.equal(profile.customer_id,1);assert.equal(profile.customer.name,'Customer 1');assert.ok(!('pppoe_secret' in profile.customer));
setDeniedClientColumn('c3');
profile=(await (await customerApi.loader(args('/api/customers?view=profile&customer_id=1'))).json());
assert.equal(profile.customer.phone,undefined,'Profile drawer keeps field denial');
const smsApi=await route('api.sms-send.tsx');
const consentSchema=fs.readFileSync("migrations/0025_whatsapp_support_offline_notifications.sql","utf8").match(/CREATE TABLE IF NOT EXISTS customer_notification_consent \([\s\S]*?\);/)[0];
sqlite.exec(consentSchema);
let composer;
const message=(overrides={})=>({customer_id:1,message:'Fixture message',request_id:crypto.randomUUID(),...overrides});
const callsBefore=notificationCalls;
assert.equal((await smsApi.loader(args('/api/sms-send?customer_id=1'))).status,403,'Master OFF denies composer');
assert.equal((await smsApi.action(args('/api/sms-send','POST',message()))).status,403,'Master OFF denies send');
assert.equal(notificationCalls,callsBefore);
sqlite.prepare("INSERT INTO settings VALUES('sms_module_enabled','1')").run();
// A configured but OFF encrypted gateway must never send, and legacy staff
// scope must never mutate gateway settings. All vault functions remain stubs.
const suiteArgs=body=>{
  const input=args('/api/sms-send','POST',{provider:'custom_bd_http',...body});
  Object.assign(input.context.cloudflare.env,{PAYMENT_POLICY_MODE:'owner_standalone',SMS_VAULT_ROOT_KEY:'00'.repeat(32),SMS_APPROVED_ENDPOINTS_JSON:'{}',SMS_VAULT_LIVE_ENABLED:'1'});
  return input;
};
const beforeSuiteWrites=writes;
assert.equal((await smsApi.action(suiteArgs({action:'profile-toggle',enabled:true,password:'fixture'}))).status,403);
assert.equal((await smsApi.action(suiteArgs({action:'live-toggle',enabled:true,password:'fixture'}))).status,403,'Staff cannot turn on encrypted Live SMS');
assert.equal((await smsApi.action(suiteArgs({action:'profile-save',credentials:{apiKey:'fixture'},endpoint:'https://fixture.invalid'}))).status,403);
principal=actor(100,'admin',['*']);
smsVaultConfigured=true;
assert.equal((await smsApi.action(suiteArgs({action:'profile-delete'}))).status,403,'Scoped admin cannot manage installation-wide credentials');
principal=actor(1,'admin',['*']);
assert.equal((await smsApi.action(suiteArgs({action:'test',...message()}))).status,503,'Configured but disabled vault gateway must not dispatch');
assert.equal(smsVaultEnabledReads,1,'Gateway ON/OFF must be evaluated after configuration');
assert.equal((await smsApi.action(suiteArgs({action:'profile-delete'}))).status,400,'Gateway deletions require current password');
assert.equal((await smsApi.action(suiteArgs({action:'reveal'}))).status,400,'Secret disclosures require current password');
smsVaultConfigured=false;
principal=actor();
assert.equal(notificationCalls,callsBefore);
assert.equal(writes,beforeSuiteWrites,'Denied gateway operations do not mutate fixture DB');
composer=await (await smsApi.loader(args('/api/sms-send?customer_id=1'))).json();
assert.equal(composer.phone,null,'Message composer cannot recover a denied phone');
for(const list of ['clients','billing']){
  const key='staff_list_layout_v1:'+list;
  const original=sqlite.prepare('SELECT value FROM settings WHERE key=?').get(key);
  const actionLayout=action=>({version:2,revision:3,items:clientLayoutModule.namespace.initialItems(list).map(item=>item.id===action?{...item,permission:'private.action'}:item)});
  sqlite.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(key,JSON.stringify(actionLayout('message')));
  assert.equal((await smsApi.loader(args('/api/sms-send?customer_id=1'))).status,403,'Both saved action grants protect the composer');
  assert.equal((await smsApi.action(args('/api/sms-send','POST',message()))).status,403,'Both saved action grants protect sending');
  sqlite.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(key,JSON.stringify(actionLayout('profile')));
  assert.equal((await customerApi.loader(args('/api/customers?view=profile&customer_id=1'))).status,403,'Profile action grant is enforced at the API');
  if(original)sqlite.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)').run(key,original.value);else sqlite.prepare('DELETE FROM settings WHERE key=?').run(key);
}
assert.equal(notificationCalls,callsBefore);
assert.equal((await smsApi.action(args('/api/sms-send','POST',message()))).status,400);
sqlite.prepare('DELETE FROM settings WHERE key=?').run('staff_list_layout_v1:clients');
composer=await (await smsApi.loader(args('/api/sms-send?customer_id=1'))).json();
assert.equal(composer.customer_id,1);assert.equal(composer.phone,'8801700000001');assert.equal(composer.gateway_ready,false);
assert.equal(notificationCalls,callsBefore,'Opening composer does not send');
assert.equal((await smsApi.action(args('/api/sms-send','POST',message()))).status,503);
smsGatewayReady=true;
assert.equal((await smsApi.action(args('/api/sms-send','POST',message(),'https://foreign.example.invalid'))).status,403);
assert.equal((await smsApi.action(args('/api/sms-send','POST',message({customer_id:3})))).status,404);
assert.equal((await smsApi.action(args('/api/sms-send','POST',message({message:'x'.repeat(641)})))).status,400);
principal=actor(100,'manager',['customers.view']);
assert.equal((await smsApi.action(args('/api/sms-send','POST',message()))).status,403);
composer=await (await smsApi.loader(args('/api/sms-send?customer_id=1'))).json();assert.equal(composer.can_send,false);assert.equal(composer.phone,'8801700000001');
principal=actor();
// Provider omission cannot override a trusted deployment veto or an explicit Live OFF.
for (const config of [{SMS_VAULT_LIVE_ENABLED:"0"},{SMS_VAULT_LIVE_ENABLED:"invalid"},{SMS_VAULT_ROOT_KEY:"0".repeat(64)}]){
 const blocked=args('/api/sms-send','POST',message());
 Object.assign(blocked.context.cloudflare.env,config);
 assert.equal((await smsApi.action(blocked)).status,403);
}
sqlite.prepare("INSERT INTO settings VALUES('sms_vault_live_enabled','0')").run();
const blocked=args('/api/sms-send','POST',message({SMS_VAULT_LIVE_ENABLED:'1',manual:false}));
blocked.context.cloudflare.env.SMS_VAULT_LIVE_ENABLED="1";
assert.equal((await smsApi.action(blocked)).status,403);
const batch=args('/api/sms-send','POST',{action:"bulk",customer_ids:[1],message:"fixture",consent_confirmed:true,request_id:crypto.randomUUID()});
batch.context.cloudflare.env.PAYMENT_POLICY_MODE="owner_standalone";
const deniedBatch=await (await smsApi.action(batch)).json();
assert.equal(deniedBatch.success,false);
assert.equal(deniedBatch.results[0].status,403);
assert.equal(notificationCalls,callsBefore);
sqlite.prepare("DELETE FROM settings WHERE key='sms_vault_live_enabled'").run(); // In-memory fixture only.
// Recorded opt-out must apply even for a legacy/manual send and reviewed bulk.
sqlite.exec("INSERT INTO customer_notification_consent(customer_id,sms_opt_in) VALUES(1,0)");
const opted=await (await smsApi.loader(args('/api/sms-send?customer_id=1'))).json();
assert.equal(opted.can_send,false);assert.equal(opted.sms_opted_out,true);
assert.equal((await smsApi.action(args('/api/sms-send','POST',message()))).status,403);
const optedReview=await smsApi.action(args('/api/sms-send','POST',{action:'review-bulk',customer_ids:[1],message:'Fixture'}));
assert.equal(optedReview.status,200);assert.equal((await optedReview.json()).opted_out,1);
const optedBulk=args('/api/sms-send','POST',{action:'bulk',customer_ids:[1],message:'Fixture',consent_confirmed:true,request_id:crypto.randomUUID()});
assert.equal((await smsApi.action(optedBulk)).status,403);
assert.equal(notificationCalls,callsBefore);
sqlite.exec("UPDATE customer_notification_consent SET sms_opt_in=1,opted_out_at=NULL WHERE customer_id=1");
afterSmsClaim=()=>sqlite.exec("UPDATE customer_notification_consent SET opted_out_at=CURRENT_TIMESTAMP WHERE customer_id=1");
assert.equal((await smsApi.action(args('/api/sms-send','POST',message()))).status,403);
assert.equal(notificationCalls,callsBefore,'Revocation after claim prevents provider I/O');
sqlite.exec("UPDATE customer_notification_consent SET opted_out_at=NULL WHERE customer_id=1");
principal=actor(100,'admin',['*']);
assert.equal((await smsApi.loader(args('/api/sms-send?customer_id=3'))).status,404,'Scoped admin cannot access another branch');
principal=actor();
const valid=message();
const submitted=await smsApi.action(args('/api/sms-send','POST',valid));assert.equal(submitted.status,200);assert.equal((await submitted.json()).status,'accepted');
assert.equal(notificationCalls,callsBefore+1);assert.deepEqual(sentMessages.at(-1),{phone:'8801700000001',message:'Fixture message'});
assert.equal((await smsApi.action(args('/api/sms-send','POST',valid))).status,200);assert.equal(notificationCalls,callsBefore+1,'Duplicate request must not send again');
assert.equal((await smsApi.action(args('/api/sms-send','POST',{...valid,message:'Different message'}))).status,409);
smsOutcome={success:false,error:'Network timeout'};
const uncertain=message();assert.equal((await smsApi.action(args('/api/sms-send','POST',uncertain))).status,502);
assert.equal((await smsApi.action(args('/api/sms-send','POST',uncertain))).status,409);assert.equal(notificationCalls,callsBefore+2,'Uncertain provider delivery must not auto-retry');
// The newer route also audits authorized invalid-contact attempts. Match the
// accepted audit to the exact request rather than mistaking an earlier
// validation outcome for the successful submission.
const audit=sqlite.prepare("SELECT message FROM system_logs WHERE category='sms' AND json_valid(message) AND json_extract(message,'$.request_id')=? LIMIT 1").get(valid.request_id);
assert.equal(JSON.parse(audit.message).status,'accepted');assert.ok(!audit.message.includes('Fixture message'));assert.ok(!audit.message.includes('8801700000001'));
const deniedAudit=sqlite.prepare("SELECT message FROM system_logs WHERE category='sms' AND json_valid(message) AND json_extract(message,'$.status')='invalid' LIMIT 1").get();
assert.ok(deniedAudit,'Authorized invalid-contact attempts are reported without dispatch');
assert.ok(!deniedAudit.message.includes('Fixture message')&&!deniedAudit.message.includes('8801700000001'));
const remaining=30-sqlite.prepare("SELECT COUNT(*) n FROM system_logs WHERE category='sms' AND staff_id=100").get().n;
for(let i=0;i<remaining;i++)sqlite.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms','{}',100)").run();
assert.equal((await smsApi.action(args('/api/sms-send','POST',message()))).status,409);assert.equal(notificationCalls,callsBefore+2,'Sending cap is enforced before gateway call');
console.log('PASS scoped profile/message actions: source grants, clicked-client identity, no send on read, permission/origin/size gates, duplicate and uncertain-delivery protection, masked audit, rate cap');

const notificationsApi=await route('api.billing-notifications.tsx');
const writesBeforeNotice=writes;
assert.equal((await notificationsApi.action(args('/api/billing-notifications','POST',{ids:[3],channel:'sms'}))).status,404);
assert.equal(writes,writesBeforeNotice,'Out-of-scope notification must not queue or audit another client');
assert.equal(notificationCalls,callsBefore+2);
// Review 200 explicit IDs without provider, gateway config, log writes or a live send.
const reviewIds=[1];
for(let i=1000;i<1199;i++){
  sqlite.prepare("INSERT INTO customers(id,name,phone,package_id,mikrotik_router_id,status,billing_status,client_code) VALUES(?,?,?,1,1,'active','active',?)").run(i,'Synthetic '+i,'01'+'7'.repeat(9),'DEMO-'+i);
  reviewIds.push(i);
}
const reviewBody={action:'review-bulk',customer_ids:reviewIds,message:'Fixture'};
const beforeReviewWrites=writes,beforeReviewCalls=notificationCalls;
const reviewResp=await smsApi.action(args('/api/sms-send','POST',reviewBody));
assert.equal(reviewResp.status,200);
const reviewData=await reviewResp.json();
assert.equal(reviewData.simulation,true);assert.equal(reviewData.selected,200);assert.equal(reviewData.eligible,200);assert.equal(reviewData.estimated_units,200);assert.equal(reviewData.live_batch_limit,5);
assert.ok(!JSON.stringify(reviewData).includes('Synthetic'));
assert.equal((await smsApi.action(args('/api/sms-send','POST',{...reviewBody,customer_ids:[...reviewIds,3]}))).status,400);
assert.equal((await smsApi.action(args('/api/sms-send','POST',{...reviewBody,customer_ids:[1,3]}))).status,404);
assert.equal((await smsApi.action(args('/api/sms-send','POST',{...reviewBody,customer_ids:[1,1]}))).status,400);
assert.equal(writes,beforeReviewWrites);assert.equal(notificationCalls,beforeReviewCalls);
console.log('PASS 200-ID simulation, scoped rejection, opt-out and post-claim revocation, zero external calls');
// A direct custom-number entry cannot bypass a customer's explicit opt-out.
principal=actor(1,'admin',['*']);smsVaultConfigured=true;smsVaultEnabled=true;
sqlite.exec("UPDATE customer_notification_consent SET sms_opt_in=0 WHERE customer_id=1");
const rawPhone=sqlite.prepare("SELECT phone FROM customers WHERE id=1").get().phone;
const beforeCustomWrites=writes;
const custom=await smsApi.action(suiteArgs({action:'custom',mobile_numbers:['+88 ('+rawPhone.slice(0,3)+') '+rawPhone.slice(3)],message:'Fixture',request_id:crypto.randomUUID(),consent_confirmed:true}));
assert.equal(custom.status,200);assert.equal((await custom.json()).results[0].status,'opted_out');assert.equal(writes,beforeCustomWrites);
principal=actor(100,'admin',['*']);
assert.equal((await smsApi.action(suiteArgs({action:'custom',mobile_numbers:[rawPhone],message:'Fixture',request_id:crypto.randomUUID(),consent_confirmed:true}))).status,403);
assert.equal(notificationCalls,beforeReviewCalls);smsVaultConfigured=false;smsVaultEnabled=false;
console.log('PASS custom formatted number cannot bypass opted-out customer; scoped admin cannot send arbitrary recipients');
// GPS is evidence from approved attendance punches, not live staff tracking.
sqlite.exec(`ALTER TABLE staff ADD COLUMN department TEXT; ALTER TABLE staff ADD COLUMN email TEXT;
 CREATE TABLE hrm_attendance_events(id INTEGER PRIMARY KEY,staff_id INTEGER,occurred_at TEXT,punch_type TEXT,source TEXT,processing_status TEXT,latitude REAL,longitude REAL,location_accuracy REAL,selfie_r2_key TEXT,raw_payload_json TEXT);
 CREATE TABLE employee_attendance(staff_id INTEGER,date TEXT,check_in TEXT,check_out TEXT,work_hours REAL,break_minutes INTEGER,status TEXT);
 INSERT INTO pops VALUES(4,NULL,'Direct demo POP');
 INSERT INTO staff(id,name,role) VALUES(401,'Direct staff demo','staff'),(402,'Direct manager demo','manager');
 INSERT INTO staff_direct_pop_scopes(staff_id,pop_id) VALUES(401,4),(402,4);`);
const gpsAt=today+'T09:00:00+06:00';
const event=sqlite.prepare("INSERT INTO hrm_attendance_events VALUES(?,?,?,?,?,?,?,?,?,?,?)");
event.run(1,100,gpsAt,'check_in','mobile','processed',23.5,90.5,12,'verified-photo',JSON.stringify({attendance_location:'Fixture site'}));
event.run(2,100,today+'T10:00:00+06:00','break_start','mobile','pending',24,91,2,'pending-private-photo',JSON.stringify({attendance_location:'Private pending location'}));
event.run(3,200,gpsAt,'check_in','mobile','processed',25,92,10,'foreign-photo',null);
event.run(4,401,gpsAt,'check_in','mobile','processed',26,93,9,'direct-photo',null);
// The legacy VM fixture tests the actual present implementation; native Vite
// presence/absence/fault discovery is verified in its own browser/SSR fixture.
const actualTracking=await load('src/modules/hrm-employee-tracking/reader.server.ts');
if(actualTracking.status!=='evaluated')await actualTracking.evaluate();
mocks['hrm-tracking-module.server.ts']={employeeTrackingAvailable:()=>true,employeeTrackingReader:async deps=>actualTracking.namespace.createEmployeeTrackingReader(deps)};
const tracking=await route('api.hrm.employee-tracking.tsx');
const trackingArgs=()=>args('/api/hrm/employee-tracking?date='+today);
principal=actor(100,'admin',['*']);
const scopedTrack=await (await tracking.loader(trackingArgs())).json();
assert.equal(scopedTrack.success,true);assert.ok(scopedTrack.rows.every(row=>row.staff_id!==200&&row.staff_id!==401));
const localStaff=scopedTrack.rows.find(row=>row.staff_id===100);
assert.equal(localStaff.last_gps.latitude,23.5);assert.equal(localStaff.events[1].latitude,null);assert.equal(localStaff.events[1].longitude,null);assert.equal(localStaff.events[1].selfie_url,null);assert.ok(!JSON.stringify(localStaff).includes('Private pending location'));
principal=actor(402,'manager',['hrm.attendance.tracking.view']);
const directTrack=await (await tracking.loader(trackingArgs())).json();
assert.equal(directTrack.success,true);assert.ok(directTrack.rows.some(row=>row.staff_id===401));assert.ok(directTrack.rows.every(row=>[401,402].includes(row.staff_id)));assert.equal(directTrack.rows.find(row=>row.staff_id===401).events[0].selfie_url,null);
principal=actor(402,'manager',[]);
assert.equal((await tracking.loader(trackingArgs())).status,403);
principal=actor(1,'admin',['*']);
const headTrack=await (await tracking.loader(trackingArgs())).json();
assert.ok(headTrack.rows.some(row=>row.staff_id===200));
console.log('PASS verified GPS punch timeline, scoped admin and direct-POP isolation, pending location/selfie redaction');

// Login activity is sensitive; use synthetic identities/location only.
sqlite.exec(`ALTER TABLE customers ADD COLUMN portal_username TEXT;
 CREATE TABLE staff_login_activity(id INTEGER PRIMARY KEY,staff_id,actor_id,actor_type,actor_label,actor_identifier,event_type,ip_address,user_agent,latitude,longitude,location_accuracy,created_at);
 CREATE TABLE login_networks(ip_address TEXT PRIMARY KEY,provider TEXT,asn INTEGER,seen_at TEXT);
 INSERT INTO staff_login_activity VALUES
 (1,100,NULL,'staff','Own','own','login','fixture-ip',NULL,NULL,NULL,NULL,'2026-12-01'),
 (2,200,NULL,'staff','Other staff','other','login','fixture-ip',NULL,NULL,NULL,NULL,'2026-12-01'),
 (3,NULL,'1','customer','Scoped client','scoped','login','fixture-ip',NULL,NULL,NULL,NULL,'2026-12-01'),
 (4,NULL,'3','customer','Other client','foreign','login','fixture-ip',NULL,NULL,NULL,NULL,'2026-12-01'),
 (5,NULL,NULL,'staff','Unmapped','unknown','login_failed','fixture-ip',NULL,NULL,NULL,NULL,'2026-12-01'),
 (6,NULL,'1-extra','customer','Ambiguous identity','ambiguous','login','fixture-ip',NULL,NULL,NULL,NULL,'2026-12-01');`);
const securityApi=await route('api.security-activity.tsx');
const security=()=>securityApi.loader(args('/api/security-activity'));
principal=null;assert.equal((await security()).status,401);
principal=actor(100,'manager',[]);assert.equal((await security()).status,403);
principal=actor(100,'manager',['security.activity.view']);assert.deepEqual(ids((await (await security()).json()).events),[1]);
principal=actor(100,'admin',['*']);assert.deepEqual(ids((await (await security()).json()).events),[1,3]);
principal=actor(1,'admin',['*']);assert.deepEqual(ids((await (await security()).json()).events),[1,2,3,4,5,6]);
console.log('PASS login activity scoped to authorized staff/customer mappings; unknown identities global admin only; scoped company-report denial');

sqlite.close();
