// Real dashboard loader/helper SQL against isolated SQLite. Authentication is
// stubbed at its boundary; this does not claim live D1 or signed-in UI coverage.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {canAccessPopSection} from '../app/lib/pop-authorization.server.mjs';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import {navigationIntentPath,preloadModulePath} from '../app/lib/navigation-warmup.ts';
import { buildSync } from 'esbuild';
import {createHash} from 'node:crypto';

let principal=null;
let cardLevels={};
const {fixtureCascade,accessLevels,moduleAccess}=createRequire(import.meta.url)('./fixtures/cascade-route-fixture.cjs');
let enterpriseFlagReads=0,enterpriseFlagOn=false;
const context=vm.createContext({canAccessPopSection,Response,Request,URL,Headers,Date,Intl,console:{...console,error(){}},crypto});
context.cascade=(env,actor)=>fixtureCascade(env,actor,sqlite.prepare("SELECT branch_id,pop_id FROM enterprise_staff_scopes WHERE staff_id=? ORDER BY branch_id,pop_id").all(actor.staffId),[],cardLevels);
Object.assign(context,accessLevels,moduleAccess);
context.staffProjection=async()=>({navigation:{items:[]}});
context.centralControls=async()=>({});
context.published=async()=>({revision:0,config:{navigation:{items:[]}}});
context.defaultMenu=()=>[]; context.destinations={};
context.sidebarPublication=context.published;
const modules=new Map();
async function load(file){
  const absolute=path.resolve(file);
  if(modules.has(absolute))return modules.get(absolute);
  const base=path.basename(absolute);
  const mock=base==='pppoe-secret.server.ts'?{encryptPppoeSecret(){throw Error('Unexpected secret write');}}:
    base==='nid-encryption.server.ts'?{encryptNid(){throw Error('Unexpected NID write');}}:null;
  if(mock){const module=new vm.SyntheticModule(Object.keys(mock),function(){for(const [k,v] of Object.entries(mock))this.setExport(k,v);},{context,identifier:absolute});modules.set(absolute,module);return module;}
  const module=new vm.SourceTextModule(stripTypeScriptTypes(fs.readFileSync(absolute,'utf8'),{mode:'strip'}),{context,identifier:absolute});
  modules.set(absolute,module);
  await module.link((specifier,owner)=>{
    const base=path.resolve(path.dirname(owner.identifier),specifier);
    const target=[base,base+'.ts',base+'.tsx',path.join(base,'index.ts')].find(candidate=>fs.existsSync(candidate)&&fs.statSync(candidate).isFile());
    if(!target)throw Error("Unresolved dashboard fixture dependency: "+specifier+" from "+owner.identifier);
    return load(target);
  });
  return module;
}
for(const [file,names] of [
  ['app/lib/language-preference.ts',['requestLanguage']],
  ['app/lib/sidebar-menu.ts',['menuNodes']],
  ['app/lib/ui-fields.server.ts',['hasStudioTables']],
  ['app/lib/sms.ts',['isSmsModuleEnabled']],
  ['app/lib/dashboard-layout.ts',['defaultDashboardLayout','readDashboardLayout','isDashboardLayout','layoutKey']],
  ['app/lib/software-subscription.ts',['readSoftwareSubscription','subscriptionKey','validSubscription']],
  ['app/lib/db.ts',['getDashboardStats','getTickets','CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL']],
  ['app/lib/hrm-staff-document-access.server.ts',['permittedStaffDocumentAction']],
  ['src/core/cacheLayer.ts',['dashboardCounters','unrestrictedDashboardScope']],
  ['app/lib/customer-presence-summary.ts',['getCustomerPresenceCounts']],
  ['app/lib/customer-branch-scope.server.ts',['STAFF_CUSTOMER_SCOPE_SQL']],
  ['app/lib/daily-billing-preflight.ts',['dhakaCalendarDate','addUtcCalendarDays']],
  ['app/lib/provider-payment-history.server.ts',['sandboxPaymentSql','invoiceReportingDueSql']]
]){const module=await load(file);if(module.status!=='evaluated')await module.evaluate();for(const name of names)context[name]=module.namespace[name];}
context.readCentralOverview=async()=>null; // Covered separately with two installation identities.
// The complete real reporting SQL and permission/installation fences are
// exercised in test-dashboard-reporting.mjs. This test executes the sliced
// native loader, and checks the integration uses its authenticated actor.
const reportingActors=[];
context.readDashboardReporting=async(_env,actor,now)=>{
  assert.equal(actor,principal,"Reporting receives the existing authenticated loader actor");
  assert.ok(Number.isFinite(now.getTime()));
  reportingActors.push(actor.staffId);
  return {receipts:null,packages:null};
};

context.readDashboardReceiptPeriod=async(_env,actor,params,now)=>{
  assert.equal(actor,principal);
  assert.equal(typeof params.get,"function"); assert.ok(Number.isFinite(now.getTime()));
  return null;
};
context.requireBtrcTenant=async()=>"synthetic-tenant";
context.readDashboardProtocolReporting=async(_env,actor,now,includeExactInventory)=>{
 assert.equal(actor,principal);assert.equal(includeExactInventory,false);assert.ok(Number.isFinite(now.getTime()));
 return {configured:null,pppoeMatch:null,allProtocolMatch:null};
};
context.readCustomerStatusSnapshot=async(_db,actor,now)=>{assert.equal(actor,principal);assert.ok(Number.isFinite(now.getTime()));return {available:false,reason:"scope_or_schema_unavailable"};};
context.readBillingPeriodSnapshot=async(_db,actor,month,now)=>{assert.equal(actor,principal);assert.match(month,/^\d{4}-\d{2}$/);assert.ok(Number.isFinite(now.getTime()));return {available:false,reason:"scope_or_schema_unavailable"};};
context.getStaffSession=async()=>principal;
context.saleScope=async()=>null;
// Ledger SQL, sync and access fences are exercised in test-accounting-entries.mjs.
context.readDashboardAccounting=async(_env,actor)=>{assert.equal(actor,principal);return null;};
context.hasPermission=(actor,key)=>actor?.permissions.some(p=>p==='*'||p===key);
const source=fs.readFileSync('app/routes/_index.tsx','utf8');
const loaderSource=source.slice(source.indexOf('export async function loader'),source.indexOf('\nconst money='));
vm.runInContext(stripTypeScriptTypes(loaderSource,{mode:'strip'}).replace('export async function','async function')+'\nglobalThis.loader=loader;',context);
const appearance=await load("app/lib/erp-appearance.ts");await appearance.evaluate();context.appearanceKey=appearance.namespace.appearanceKey;context.validAppearance=appearance.namespace.validAppearance;context.hydrateConnectionAppearance=appearance.namespace.hydrateConnectionAppearance;
context.storeConnectionAppearance=appearance.namespace.storeConnectionAppearance;
const rootSource=fs.readFileSync('app/root.tsx','utf8');
context.DEFAULT_APPEARANCE_CONFIG=appearance.namespace.DEFAULT_APPEARANCE_CONFIG;
// The sliced root loader does not execute app/root.tsx's imports. Bundle its
// actual settings helpers in memory before running it, including their TS/JSON dependencies.
const settingsDependencies=buildSync({
  stdin:{resolveDir:process.cwd(),contents:`
    export {platformSettingsOwner,settingsAreaAccess,tenantSettingsAdmin} from './app/lib/master-settings-access.server';
    export {isMobileSettingsLink,platformSettingsRoutes} from './app/lib/master-settings-groups';
    export {settingsTabAccess} from './app/lib/payment-settings-access.server';
    export {readPaymentPolicy,permitsGateway} from './app/lib/payment-tenant-policy.server';
    export {canManageFeatures} from './app/lib/enterprise-controls.server';
    export {canManageLicenses} from './app/lib/commercial-license-registry.server';
    export {canonicalRoute} from './app/lib/sidebar-menu';
    export {inventoryPanels,inventoryPanelHref} from './app/lib/inventory-navigation';
    export {readListLayout,listActionGranted} from './app/lib/list-layout.server';
    export {mergeTable,tableSettings} from './app/lib/ui-table.server';
    export {readPendingClientCard,readPendingClientCount} from './app/lib/pending-clients.server';
    export {inactivePendingClientsLink} from './app/lib/ui-navigation';
    export {initialItems} from './app/lib/list-layout';
    export {readHardwareHealth,readWeakOptics,healthCounts} from './app/lib/olt-network-health.server';
    export {studioNavigationIntent,studioNavigationKey} from './app/components/StudioWorkspace';
    export {readShellAppearanceSnapshot} from './app/lib/presentation-cache.server';
  `},
  bundle:true,platform:'node',format:'cjs',write:false,
}).outputFiles[0].text;
const settingsModule={exports:{}};
new Function('module','exports','require',settingsDependencies)(settingsModule,settingsModule.exports,createRequire(import.meta.url));
Object.assign(context,settingsModule.exports);
const layoutLoader=rootSource.slice(rootSource.indexOf('const dashboardRootPath ='),rootSource.indexOf('\nexport function Layout'));
vm.runInContext(stripTypeScriptTypes(layoutLoader,{mode:'strip'})
  .replace('export const shouldRevalidate','const shouldRevalidate')
  .replace('export async function loader','async function layoutLoader')
  +'\nglobalThis.layoutLoader=layoutLoader;globalThis.shouldRevalidate=shouldRevalidate;',context,{
  async importModuleDynamically(specifier){
    const stubs=specifier==="./lib/cascade.server"?{cascade:context.cascade}:specifier==="./lib/enterprise-controls.server"?{featureEnabled:async()=>false,enterpriseFeatures:async()=>{enterpriseFlagReads++;return [{id:"night_boost",enabled:enterpriseFlagOn}]}}:
      specifier==="./lib/collector-profiles.server"?{canManageCollector:async()=>false,canOperateCollector:async()=>false}:null;
    if(!stubs)throw Error("Optional dashboard dependency unavailable: "+specifier);
    const mod=new vm.SyntheticModule(Object.keys(stubs),function(){for(const [name,value] of Object.entries(stubs))this.setExport(name,value);},{context});
    await mod.link(()=>{});await mod.evaluate();return mod;
  }
});
// Exercise the actual exported root revalidation rule, not a fixture copy.
// Native sibling routes may reuse presentation data; explicit editor entry,
// exit and tool changes require a fresh authorized location-specific payload.
const revalidate=(current,next,defaultShouldRevalidate=false,extra={})=>context.shouldRevalidate({...extra,
  currentUrl:new URL(current,'https://erp.example.invalid'),
  nextUrl:new URL(next,'https://erp.example.invalid'),defaultShouldRevalidate
});
assert.equal(revalidate('/customers','/billing/list'),false);
assert.equal(revalidate('/customers','/'),true,'Dashboard entry obtains fresh authorized pending badge');
assert.equal(revalidate('/','/customers'),false,'Leaving Dashboard does not force an extra root read');
// React Router's single fetch passes defaultShouldRevalidate=true on every
// ordinary navigation; that alone must not repeat the shell read.
assert.equal(revalidate('/customers','/billing/list',true),false);
assert.equal(revalidate('/customers?page=1','/customers?page=2',true),false,'Filters and paging reuse the shell');
assert.equal(revalidate('/customers','/customers',true),true,'Explicit revalidate() after a settings change');
assert.equal(revalidate('/customers/new','/customers',true,{formMethod:'POST'}),true,'Action redirect refreshes the shell');
assert.equal(revalidate('/customers','/customers',false,{formMethod:'POST'}),false,'A rejected action keeps the router default');
assert.equal(revalidate('/login','/customers',true),true,'Sign-in replaces the public shell');
assert.equal(revalidate('/customers','/login',true),true,'Sign-out drops the staff shell');
assert.equal(revalidate('/staff-permissions','/customers',true),true,'Leaving permissions refreshes menus');
assert.equal(revalidate('/settings/customizer','/billing/list',true),true,'Leaving settings refreshes branding');
assert.equal(revalidate('/settings-like','/billing/list',true),false);
{
  const RealDate=context.Date;
  context.Date=class extends Date{static now(){return RealDate.now()+5*60_000+1000;}};
  assert.equal(revalidate('/customers','/billing/list',true),true,'An old shell is read again on the next navigation');
  context.Date=RealDate;
}
assert.equal(revalidate('/customers','/settings/nocode-studio'),true);
assert.equal(revalidate('/settings/nocode-studio','/customers'),true);
assert.equal(revalidate('/customers','/billing/list?surface=%2Fbilling%2Flist&studio=configure'),true);
assert.equal(revalidate('/billing/list?surface=%2Fbilling%2Flist&studio=configure','/customers'),true);
assert.equal(revalidate('/settings/master','/configuration/package?workspace=master'),true);
assert.equal(revalidate('/payments','/payments/transfers?surface=ignored'),false);
const apiSource=fs.readFileSync('app/routes/api.dashboard.tsx','utf8');
vm.runInContext(stripTypeScriptTypes(apiSource.slice(apiSource.indexOf('const privateHeaders')),{mode:'strip'}).replace('export async function loader','async function apiLoader')+'\nglobalThis.apiLoader=apiLoader;',context);

const sqlite=new DatabaseSync(':memory:');
sqlite.exec("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)");
sqlite.exec(`
  CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,phone TEXT,package_id INTEGER,mikrotik_router_id INTEGER,archived_at TEXT,created_at TEXT,status TEXT,monthly_bill REAL,expire_date TEXT,protocol_type TEXT,is_vip INTEGER,box_id INTEGER);
  CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
  CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
  CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
  CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  ${process.getBuiltinModule('fs').readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8')}
  CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT,archived_at TEXT,created_at TEXT,due_date TEXT);
  CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,amount REAL,payment_status TEXT,payment_method TEXT,payment_date TEXT,received_by INTEGER,entry_by INTEGER);
  CREATE TABLE payment_settlements(payment_id INTEGER,invoice_id INTEGER,customer_id INTEGER,verification_source TEXT,verified_at TEXT);
  CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
  CREATE TABLE tickets(id INTEGER PRIMARY KEY,ticket_number TEXT,customer_id INTEGER,subject TEXT,description TEXT,priority TEXT,status TEXT,assigned_to INTEGER,created_at TEXT,updated_at TEXT);
  CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,role TEXT,is_active INTEGER);
  CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER);
  CREATE TABLE config_options(id INTEGER PRIMARY KEY,name TEXT,parent_id INTEGER,category TEXT);
  CREATE TABLE customer_connection_state(customer_id INTEGER PRIMARY KEY,connection_status TEXT,last_checked_at TEXT);
  CREATE TABLE network_devices(id INTEGER PRIMARY KEY,type TEXT,status TEXT,branch_id INTEGER,pop_id INTEGER);
  CREATE TABLE olt_pon_ports(id INTEGER PRIMARY KEY,device_id INTEGER);
  CREATE TABLE pon_port_customers(customer_id INTEGER);
  CREATE TABLE splitters(pon_port_id INTEGER);
  CREATE TABLE inventory_items(quantity INTEGER,min_quantity INTEGER);
  CREATE TABLE payroll(staff_id INTEGER,net_salary REAL,status TEXT);
  INSERT INTO erp_mikrotik_routers VALUES(10,1,100,1),(11,1,101,1),(20,2,200,1);
  INSERT INTO packages VALUES(1,10);
  INSERT INTO staff VALUES(100,'North POP','manager',1),(101,'North branch','manager',1),(200,'South','manager',1),(900,'Unassigned','staff',1),(1,'Admin','admin',1);
  INSERT INTO staff VALUES(2,'Platform Owner','super_admin',1),(3,'Scoped Super Admin','super_admin',1);
  INSERT INTO staff_branch_scopes VALUES(3,1,100),(100,1,100),(101,1,NULL),(200,2,200);
  INSERT INTO network_devices VALUES(10,'router','online',1,100),(11,'olt','online',1,101),(20,'switch','online',2,200);
  INSERT INTO olt_pon_ports VALUES(10,10),(11,11),(20,20);
  INSERT INTO splitters VALUES(10),(11),(20);
  INSERT INTO inventory_items VALUES(1,5);
  INSERT INTO payroll VALUES(100,1000,'pending'),(200,2000,'pending');
`);
const timestamp=new Date().toISOString();
for(const [id,router,pkg,archived] of [[1,10,null,null],[2,20,null,null],[3,null,1,null],[4,11,null,null],[5,null,null,null],[6,10,null,'2026-01-01'],[7,10,null,null]]){
  sqlite.prepare("INSERT INTO customers VALUES(?,?,?,?,?,?,?,'active',1000,?,'pppoe',0,NULL)").run(id,'Client '+id,'01700000000',pkg,router,archived,timestamp,context.dhakaCalendarDate(new Date()));
  sqlite.prepare("INSERT INTO invoices VALUES(?,?,1000,'unpaid',NULL,?,?)").run(id,id,timestamp,context.addUtcCalendarDays(context.dhakaCalendarDate(new Date()),id));
  sqlite.prepare("INSERT INTO payments VALUES(?,?,?,?, 'completed',?,?,100,100)").run(id,id,id,id*100,['cash','bkash','bank_transfer','other','unknown','cash','cash'][id-1],timestamp);
  sqlite.prepare("INSERT INTO tickets VALUES(?,?,?,'Issue','Fixture','medium','open',100,?,NULL)").run(id,'T'+id,id,timestamp);
  sqlite.prepare("INSERT INTO customer_connection_state VALUES(?,'online',?)").run(id,timestamp);
  sqlite.prepare('INSERT INTO pon_port_customers VALUES(?)').run(id);
}
sqlite.exec("INSERT INTO customer_network_devices VALUES(7,20,'active')");
sqlite.prepare("INSERT INTO payments VALUES(100,1,1,5000,'pending','cash',?,100,100)").run(timestamp);
sqlite.exec(`
  ALTER TABLE invoices ADD COLUMN billing_period TEXT;
  ALTER TABLE invoices ADD COLUMN issue_date TEXT;
  ALTER TABLE payments ADD COLUMN advance_amount REAL NOT NULL DEFAULT 0;
  ALTER TABLE payments ADD COLUMN discount_amount REAL DEFAULT 0;
  ALTER TABLE network_devices ADD COLUMN device_type TEXT;
  ALTER TABLE network_devices ADD COLUMN name TEXT;
  ALTER TABLE network_devices ADD COLUMN last_seen TEXT;
  UPDATE network_devices SET name='Fixture device '||id;
  CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
  INSERT INTO reseller_wallet_installation VALUES(1,'owner_standalone');
  CREATE TABLE network_workspace_visibility(tenant_id,role,disabled_json);
  CREATE TABLE network_workspace_devices(device_id,tenant_id,config_json);
  CREATE TABLE network_monitoring(id INTEGER PRIMARY KEY,device_id,status,checked_at);
  CREATE TABLE olt_connector_configs(device_id,connection_status,last_success_at,last_attempt_at);
  CREATE TABLE olt_connector_samples(id INTEGER PRIMARY KEY,device_id,sample_type,item_key,status,rx_power_dbm,tx_power_dbm,source_timestamp,received_at,payload_json);
  CREATE TABLE nms_metric_samples(id INTEGER PRIMARY KEY,device_id,agent_id,source_timestamp);
  CREATE TABLE switch_snmp_ports_latest(device_id,source_timestamp);
  CREATE TABLE network_olt_switches(tenant_id,id,name,device_category,branch_id,pop_id,last_sample,polling_interval_sec,oper_status,rx_warning_dbm,snmp_ro_enabled,archived_at);
  CREATE TABLE network_olt_onus(tenant_id,device_id,pon_key,onu_key,serial,mac_address,rx_power_dbm,tx_power_dbm,last_sample,oper_status);
  ALTER TABLE customers ADD COLUMN username TEXT;
  ALTER TABLE customers ADD COLUMN billing_status TEXT DEFAULT 'active';
  ALTER TABLE customers ADD COLUMN client_type TEXT;
  ALTER TABLE customers ADD COLUMN branch_id INTEGER;
  ALTER TABLE customers ADD COLUMN pop_id INTEGER;
  CREATE TABLE nms_onu_pppoe_mappings(onu_id,customer_id);
  CREATE TABLE nms_alert_rules(rule_type,is_enabled,branch_id,pop_id,threshold);
  INSERT INTO nms_alert_rules VALUES('onu_power',1,NULL,NULL,-26);
  CREATE TABLE nms_olt_onus(id INTEGER PRIMARY KEY,olt_device_id INT,pon_port_key,onu_key,serial_number,learned_mac,last_seen_at TEXT,rx_power_dbm REAL,tx_power_dbm,status);
  INSERT INTO nms_olt_onus VALUES(1,10,'1','1',NULL,NULL,datetime('now'),-29,NULL,'online'),(2,10,'1','2',NULL,NULL,datetime('now','-1 hour'),-30,NULL,'online'),(3,11,'1','1',NULL,NULL,datetime('now'),-22,NULL,'online'),(4,11,'1','2',NULL,NULL,datetime('now'),-27,NULL,'online');
  INSERT INTO olt_connector_configs VALUES(11,'online',datetime('now'),datetime('now'));
  INSERT INTO switch_snmp_ports_latest VALUES(20,datetime('now'));
  CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER);
  CREATE TABLE pop_funding(pop_id INTEGER,entry_type TEXT,amount REAL,entry_date TEXT);
  INSERT INTO pops VALUES(100,1),(200,2);
  INSERT INTO pop_funding VALUES(100,'expense',100,date('now','+6 hours')),(200,'expense',200,date('now','+6 hours'));
`);
sqlite.exec(`CREATE TABLE IF NOT EXISTS staff_direct_pop_scopes(id INTEGER PRIMARY KEY,staff_id,pop_id);
CREATE TABLE IF NOT EXISTS scope_hardware_permissions(scope TEXT PRIMARY KEY,grants_json TEXT);
CREATE VIEW IF NOT EXISTS enterprise_staff_scopes AS SELECT rowid AS id,staff_id,branch_id,pop_id FROM staff_branch_scopes UNION ALL SELECT -id,staff_id,NULL,pop_id FROM staff_direct_pop_scopes;`);
let failedQuery='';let queries=0;
let beforeRead=null;
const executedSql=[];
function statement(sql,args=[]){return{bind(...values){return statement(sql,values);},async run(){const r=sqlite.prepare(sql).run(...args);return {meta:{changes:r.changes}};},async first(){queries++;executedSql.push(sql);if(beforeRead)await beforeRead(sql);if(failedQuery&&sql.includes(failedQuery))throw Error('Fixture D1 read failure');return sqlite.prepare(sql).get(...args)??null;},async all(){queries++;executedSql.push(sql);if(beforeRead)await beforeRead(sql);if(failedQuery&&sql.includes(failedQuery))throw Error('Fixture D1 read failure');return{results:sqlite.prepare(sql).all(...args)};}};}
const env={DB:{prepare:statement},PAYMENT_POLICY_MODE:'owner_standalone'};
const call=(query='')=>context.loader({context:{cloudflare:{env}},request:new Request('https://erp.example.invalid/'+query)});
const layoutCall=(path='/')=>context.layoutLoader({context:{cloudflare:{env}},request:new Request('https://erp.example.invalid'+path)});
const apiCall=()=>context.apiLoader({context:{cloudflare:{env}},request:new Request('https://erp.example.invalid/api/dashboard')});
const actor=(id,permissions=['dashboard.view','customers.view','billing.view','support.view','network.view','pop.view','inventory.view','hrm.view'],role='manager')=>({staffId:id,name:'Fixture',email:'fixture@example.invalid',permissions,role});
const plain=value=>JSON.parse(JSON.stringify(value));
// Same exact synthetic actor/database for before/after root query measurement.
principal=actor(1,['*'],'admin');
const rootMetrics=[];
for(const path of ['/configuration/package','/']){
  const start=executedSql.length,result=await layoutCall(path),sql=executedSql.slice(start);
  rootMetrics.push({path,reads:sql.length,invoiceCounts:sql.filter(q=>q.includes('COUNT(*) AS total FROM invoices i')).length,adminScopeChecks:sql.filter(q=>q.includes('UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=?')).length,pending:result.stats?.pendingShortcutAllowed===true,stats:plain(result.stats),fingerprints:sql.map(q=>createHash('sha256').update(q.replace(/\s+/g,' ').trim()).digest('hex'))});
}
console.log("SYNTHETIC_ROOT_METRICS "+JSON.stringify(rootMetrics));
assert.equal(rootMetrics[0].invoiceCounts,1,'Only unpaid invoice count in shared header');
assert.equal(rootMetrics[1].invoiceCounts,1);
assert.equal(rootMetrics[0].adminScopeChecks,1,'Repeated authenticated admin scope reads coalesced');
assert.equal(rootMetrics[1].adminScopeChecks,2,'Dashboard retains the pending helper independent scope check');
assert.equal(enterpriseFlagReads,2,'One direct enterprise feature snapshot per actual root request');
assert.deepEqual(rootMetrics[0].stats,{openTickets:7,unpaidInvoices:7,pendingShortcutAllowed:false,pendingClientCount:null});
assert.deepEqual(rootMetrics[1].stats,{openTickets:7,unpaidInvoices:7,pendingShortcutAllowed:true,pendingClientCount:0});
assert.ok(rootMetrics[0].reads<rootMetrics[1].reads,'Ordinary pages skip the pending badge projection');
enterpriseFlagOn=true;
assert.ok((await layoutCall('/customers')).enterpriseRoutes.includes('/customers/turbo-boost'));
enterpriseFlagOn=false;
assert.ok(!(await layoutCall('/customers')).enterpriseRoutes.includes('/customers/turbo-boost'),'Next request immediately observes feature OFF');
assert.equal(enterpriseFlagReads,4);


// A slow independent receipt read must start alongside chart and other cards.
principal=actor(100);
let release,collectionStarted,chartStarted;
const gate=new Promise(resolve=>{release=resolve;});
const collection=new Promise(resolve=>{collectionStarted=resolve;});
const chart=new Promise(resolve=>{chartStarted=resolve;});
beforeRead=async sql=>{
  if(sql.includes("AS cash")){collectionStarted();await gate;}
  if(sql.includes("SELECT month, SUM(amount) AS billed"))chartStarted();
};
const parallelLoad=call();
let deadline;
try {
  await Promise.race([Promise.all([collection,chart]),new Promise((_,reject)=>{deadline=setTimeout(()=>reject(Error('Independent dashboard reads did not overlap')),1000);})]);
} finally {clearTimeout(deadline);release();beforeRead=null;}
assert.ok((await parallelLoad).todayCollection);
// A slow optional overview must not delay the main authorized dashboard payload.
principal=actor(1,["*"],"admin");
const oldOverview=context.readCentralOverview;let finishOverview,overviewStarted;
const overviewGate=new Promise(resolve=>{finishOverview=resolve;});
context.readCentralOverview=()=>{overviewStarted=true;return overviewGate;};
let overviewDeadline;
try{const main=await Promise.race([call(),new Promise((_,reject)=>{overviewDeadline=setTimeout(()=>reject(Error("Optional overview blocked dashboard")),1000);})]);
 assert.equal(overviewStarted,true);assert.ok(main.todayCollection);assert.equal(typeof main.centralOverview?.then,"function");
 finishOverview({asOf:1});assert.equal((await main.centralOverview).asOf,1);
}finally{clearTimeout(overviewDeadline);finishOverview(null);context.readCentralOverview=oldOverview;}
principal=actor(100,["*"],"admin");assert.equal((await call()).expiringClients,2,"A scoped admin must not inherit the whole-ISP expiry count");
principal=actor(1,["*"],"admin");assert.equal((await call()).expiringClients,6,"An unscoped admin retains authorized whole-ISP expiry count");
const origin='https://erp.example.invalid';
assert.equal(preloadModulePath('/assets/customers._index-a1b2c3d4.js',origin),origin+'/assets/customers._index-a1b2c3d4.js');
for(const url of ['/api/customers','/customers.data','/assets/unhashed.js','https://other.example/assets/customer-a1b2c3d4.js','/assets/page-a1b2c3d4.js?secret=1','/assets/page-a1b2c3d4.css'])assert.equal(preloadModulePath(url,origin),null);
assert.equal(navigationIntentPath('/billing/list?payment_status=due',origin,'/'),'/billing/list');
for(const url of ['/','/api/customers','/assets/page-a1b2c3d4.js','/customers.data','https://other.example/billing/list'])assert.equal(navigationIntentPath(url,origin,'/'),null);
console.log('PASS parallel scoped dashboard reads and code-only navigation URL safety');

const assertRetiredOperations=(data,readStart)=>{
  assert.equal(data.operations.length,14,"Keep positional operation envelope");
  for(const i of [0,1,2,5])assert.equal(data.operations[i],null,"Authorized obsolete slot "+i+" is not queried");
  assert.ok(!executedSql.slice(readStart).some(q=>/FROM olt_pon_ports port JOIN network_devices d|FROM pon_port_customers link JOIN customers c|FROM splitters splitter JOIN olt_pon_ports port/.test(q)||q.includes("SUM(p.amount+COALESCE(p.advance_amount,0)),0) AS total FROM payments")&&!q.includes("strftime")&&!q.includes("date(p.payment_date")),"Four dead reads suppressed");
};
for(const [id,customers,total,cash,digital,other,devices,payroll] of [[100,[1,3],400,100,300,0,1,1000],[101,[1,3,4],800,100,300,400,2,1000],[200,[2],200,0,200,0,1,2000],[900,[],0,0,0,0,0,0]]){
  principal=actor(id);const start=executedSql.length,data=await call();assertRetiredOperations(data,start);
  assert.equal(data.billingHistory.reduce((v,row)=>v+row.collected,0),total,'Invoice collections must respect assigned branches');
  assert.equal(data.billingHistory.reduce((v,row)=>v+row.due,0),customers.length*1000-total,'Invoice balances exclude pending receipts');
  assert.equal(data.zoneSummary.reduce((v,row)=>v+row.collected,0),total,'Zone collection scope');
  assert.equal(data.stats.customers,customers.length,'Customer total scope');
  assert.equal(data.summary.directory.total,customers.length,'Directory excludes other scopes and archived clients');
  assert.equal(data.summary.directory.active,customers.length,'Use the billing lifecycle for active subscribers');
  assert.equal(data.stats.activeCustomers,customers.length,'Active total scope');
  assert.equal(data.stats.invoices,customers.length,'Invoice count scope');
  assert.equal(data.stats.openTickets,customers.length,'Ticket count scope');
  assert.equal(data.stats.devices,devices,'Network scope');
  assert.deepEqual(Array.from(data.tickets,t=>t.customer_id).sort((a,b)=>a-b),customers,'Ticket rows scope');
  assert.deepEqual(Array.from(data.unpaid,c=>c.id).sort((a,b)=>a-b),customers,'Debtor rows scope');
  assert.equal(data.presence.total,customers.length,'Presence scope');
  assert.equal(data.presence.online,customers.length,'Verified presence scope');
  assert.equal(data.statusesAvailable,true,"Scoped current status counts are available");
  assert.equal(data.statuses.reduce((sum,row)=>sum+row.total,0),customers.length,"Current status breakdown uses the same customer scope");
  assert.equal(data.monthly.reduce((n,r)=>n+r.total,0),customers.length,'New customer scope');
  assert.equal(data.operations[4].total,payroll,'Payroll scope');
  assert.equal(data.operations[8].total,customers.length*1000,'Subscription billing scope');
  assert.equal(data.operations[9].total,total,'Month collected scope');
  assert.deepEqual(plain(data.todayCollection),{total,cash,digital,other},'Completed cash/digital/other collection scope');
  assert.ok(data.recentCollections.every(p=>customers.some(id=>p.customer_name==='Client '+id)),'Recent collection leak');
  assert.equal(data.operations[3],null,'Unowned legacy inventory must be unavailable');
  const layout=await layoutCall();
  assert.deepEqual(plain(layout.stats),{openTickets:customers.length,unpaidInvoices:customers.length,pendingShortcutAllowed:true,pendingClientCount:0},'Shared layout only exposes scoped authorized badge totals');
  assert.equal(layout.subscription,null,'Customer invoices must not create a software subscription badge');
}
principal=actor(1,['*'],'admin');const adminStart=executedSql.length,admin=await call();assertRetiredOperations(admin,adminStart);
const softwarePlan={enabled:true,portalUrl:'https://provider.example/login',dueDate:'2026-12-14'};
sqlite.prepare('INSERT INTO settings(key,value) VALUES(?,?)').run(context.subscriptionKey,JSON.stringify(softwarePlan));
assert.equal((await layoutCall()).subscription,null,'A local admin cannot see the platform subscription');
principal=actor(2,['*'],'super_admin');
const ownerLayout=await layoutCall();
{
  // Independent shell checks must overlap: count waves of simultaneous reads
  // rather than time, so a return to one-by-one awaits fails deterministically.
  let active=0,peak=0,waves=0,waiting=[];
  beforeRead=()=>new Promise(done=>{
    peak=Math.max(peak,++active);waiting.push(done);
    if(waiting.length===1)setTimeout(()=>{waves++;const ready=waiting;waiting=[];active-=ready.length;for(const next of ready)next();},2);
  });
  const before=queries;await layoutCall('/customers');beforeRead=null;
  const reads=queries-before;
  assert.ok(reads>4&&peak>=4&&waves<=Math.ceil(reads*0.4),`Root loader reads must overlap: ${reads} reads, ${waves} waves, peak ${peak}`);
  console.log(`PASS actual root loader overlap: ${reads} reads in ${waves} waves, peak ${peak}.`);
}
assert.equal(ownerLayout.platformOwner,true,'An active unscoped standalone owner is recognized by the real helper');
assert.deepEqual(plain(ownerLayout.subscription),softwarePlan);
principal=actor(3,['*'],'super_admin');
const scopedLayout=await layoutCall();
assert.equal(scopedLayout.platformOwner,false,'A scope assignment rules out platform ownership');
assert.equal(scopedLayout.subscription,null);
principal=actor(1,['*'],'admin');
// Use the actual SMS helper against isolated SQLite, not an always-true stub.
assert.equal((await layoutCall()).smsModuleEnabled,false,'Missing SMS switch defaults OFF');
sqlite.prepare("INSERT INTO settings(key,value) VALUES('sms_module_enabled','1')").run();
assert.equal((await layoutCall()).smsModuleEnabled,true,'Persisted ON exposes SMS module');
sqlite.prepare("UPDATE settings SET value='0' WHERE key='sms_module_enabled'").run();
assert.equal((await layoutCall()).smsModuleEnabled,false,'Persisted OFF hides SMS module');
failedQuery='SELECT value FROM settings WHERE key=?';
try{assert.equal((await layoutCall()).smsModuleEnabled,false,'Unavailable switch fails closed');}finally{failedQuery='';}
assert.equal(context.validSubscription({...softwarePlan,dueDate:'2026-02-31'}),false);
assert.equal(context.validSubscription({...softwarePlan,portalUrl:'http://provider.example/login'}),false);
assert.equal(context.validSubscription({...softwarePlan,portalUrl:'https://account:secret@provider.example/'}),false);
assert.deepEqual(plain(admin.optical),{sampled:2,weak:1,configured:true});
assert.equal(admin.hardwareSummary.olt.total,1);assert.equal(admin.hardwareSummary.olt.online,1);
assert.equal(admin.hardwareSummary.switch.total,1);assert.equal(admin.hardwareSummary.switch.online,1);
principal=actor(3,["*"],"super_admin");
const scopedHardware=await call();assert.equal(scopedHardware.hardwareSummary.olt.total,0);assert.equal(scopedHardware.hardwareSummary.switch.total,0);
principal=actor(1,["*"],"admin");
sqlite.exec("BEGIN");
try{
  sqlite.exec(`INSERT INTO network_olt_switches VALUES('owner_standalone','inventory:11','Overlay','OLT',1,101,strftime('%s','now'),60,'online',-28,1,NULL);
    INSERT INTO network_olt_switches VALUES('foreign','other','Foreign','OLT',1,101,strftime('%s','now'),60,'online',-22,1,NULL);
    INSERT INTO network_olt_switches VALUES('owner_standalone','inventory:999','Archived overlay','SWITCH',1,101,strftime('%s','now'),60,'online',NULL,1,NULL);`);
  const overlay=await call();assert.equal(overlay.hardwareSummary.olt.total,1,"No duplicate or cross-tenant overlay");
  assert.equal(overlay.optical.weak,0,"Per-device saved threshold takes precedence");
  sqlite.exec("UPDATE network_devices SET status='inactive' WHERE id=11");
  const paused=await call();assert.equal(paused.hardwareSummary.olt.total,1);assert.equal(paused.hardwareSummary.olt.online,0);assert.equal(paused.optical.weak,null);
  sqlite.exec("INSERT INTO network_workspace_visibility VALUES('owner_standalone','*','[\"family.olt\"]')");
  assert.equal((await call()).hardwareSummary.view.olt,false);
}finally{sqlite.exec("ROLLBACK");}
assert.equal(admin.popExpenses.total,300);
assert.equal(admin.stats.customers,6,'Admin retains full unarchived customer visibility');
assert.equal(admin.operations[3].total,1,'Admin retains existing inventory summary');
// A dashboard-only reader must not execute debt-list or unpaid-client queries.
// Hiding their loader result is not sufficient authorization for these reads.
principal=actor(100,['dashboard.view']);const scopedSqlStart=executedSql.length;const limited=await call();
assert.equal(executedSql.length-scopedSqlStart,0, 'Dashboard-only sessions must not read any module data before hiding cards');
assert.equal(limited.operations.length,14);for(const i of [0,1,2,5])assert.deepEqual(plain(limited.operations[i]),{total:0},'Preserve denied sentinel');
const hiddenBillingReads=executedSql.slice(scopedSqlStart).filter(sql=>
  sql.includes('SELECT c.id,c.name,c.phone,COALESCE(SUM(i.amount),0) AS bill') ||
  sql.includes('SELECT COUNT(DISTINCT i.customer_id) AS total FROM invoices i JOIN customers c'));
assert.deepEqual(hiddenBillingReads,[],'Dashboard-only sessions must not execute unpaid customer list/count reads');
assert.equal(limited.canReadNetworkTelemetry,false,"Dashboard-only staff never schedule telemetry");
assert.equal(limited.todayCollection,null);assert.equal(limited.billingHistory,null);assert.equal(limited.zoneSummary,null);
assert.deepEqual(plain(limited.tickets),[]);assert.deepEqual(plain(limited.unpaid),[]);assert.equal(limited.stats.customers,0);
const limitedLayout=await layoutCall();assert.deepEqual(plain(limitedLayout.stats),{openTickets:null,unpaidInvoices:null,pendingShortcutAllowed:false,pendingClientCount:null});assert.equal(limitedLayout.subscription,null);
// The actual API and shared-layout callers must also suppress unauthorized reads.
const apiReadStart=queries;const limitedApi=await apiCall();
assert.equal(limitedApi.status,200);assert.equal(limitedApi.headers.get('Cache-Control'),'no-store');
assert.ok(Object.values((await limitedApi.json()).data).every(value=>value===0));
assert.equal(queries,apiReadStart,'Dashboard-only API must not read module totals');
// These are real persisted-level decisions in the isolated cascade store,
// not a mocked `cards()` return. Both card ceilings and module read permission
// must independently redact the actual route's JSON. A scoped grant still
// returns exactly the assigned POP's two customer counts.
principal=actor(100,['dashboard.view','customers.view']);
try {
  for (const [levels,total,active] of [
    [{},2,2],
    [{'card.total_client':0},0,2],
    [{'card.running_clients':0},2,0],
    [{'widget.clients':0},2,0],
    [{'card.total_client':0,'card.running_clients':0},0,0],
  ]) {
    cardLevels=levels;
    const response=await apiCall();
    assert.equal(response.status,200);
    assert.equal(response.headers.get('Cache-Control'),'no-store');
    const {data}=await response.json();
    assert.equal(data.customers,total,JSON.stringify(levels));
    assert.equal(data.activeCustomers,active,JSON.stringify(levels));
  }
  cardLevels={'action.customers.view':0};
  const before=queries;
  const response=await apiCall();
  assert.equal(response.status,200);
  const {data}=await response.json();
  assert.equal(data.customers,0);
  assert.equal(data.activeCustomers,0);
  assert.equal(queries,before,'A revoked customer read must not query customer totals');
} finally {cardLevels={};}

const domainTables={
  billing:/\b(?:FROM|JOIN) (?:invoices|payments)\b/i,
  support:/\b(?:FROM|JOIN) tickets\b/i,
  payroll:/\b(?:FROM|JOIN) payroll\b|FROM staff s\b/i,
  network:/\b(?:FROM|JOIN) network_devices\b/i,
  pop:/\b(?:FROM|JOIN) (?:olt_pon_ports|pon_port_customers|splitters)\b/i,
  inventory:/\b(?:FROM|JOIN) inventory_items\b/i,
  presence:/\b(?:FROM|JOIN) customer_connection_state\b/i
};
for(const [permission,allowed] of [
  ['customers.view',['presence']],['billing.view',['billing']],['payments.view',['billing']],
  ['support.view',['support']],['tickets.view',['support']],['hrm.view',['payroll']],
  ['network.view',['network']],['network.devices.view',['network']],['pop.view',['pop','network']],
  ['inventory.view',[]],['customers.update',[]],['billing.update',[]]
]){
  principal=actor(100,['dashboard.view',permission]);const start=executedSql.length;const result=await call();
  const statements=executedSql.slice(start);
  for(const [domain,pattern] of Object.entries(domainTables)){
    if(!allowed.includes(domain))assert.equal(statements.filter(sql=>pattern.test(sql)).length,0,permission+' must not read '+domain);
  }
  if(permission==='customers.view')assert.equal(result.stats.customers,2,'Allowed customer aggregate retains scope');
  if(permission==='billing.view'){
    assert.equal(result.finance.billed,2000,'Allowed finance aggregate retains scope');
    assert.deepEqual(plain(result.unpaid),[],'Billing-only reader cannot receive customer-level unpaid rows');
    assert.ok(!statements.some(sql=>/SELECT\s+c\.id,c\.name,c\.phone/i.test(sql)),'Billing-only reader cannot query customer-level unpaid rows');
  }
  if(permission==='support.view')assert.equal(result.tickets.length,2,'Allowed support rows retain scope');
  assert.equal(result.canReadNetworkTelemetry,false,permission+" alone does not grant status category access");
  if(permission.endsWith('.update'))assert.equal(statements.length,0,'Write-only permission does not grant read access');
}
for(const permission of ["network.mikrotik.view","network.olt.view","network.switch.view"]){
 principal=actor(100,["dashboard.view",permission]);
 assert.equal((await call()).canReadNetworkTelemetry,true,permission+" permits scoped telemetry");
 try{cardLevels={["action."+permission]:0};assert.equal((await call()).canReadNetworkTelemetry,false,permission+" revoked in cascade");}finally{cardLevels={};}
}
for(const [permission,allowed] of [['support.view',['support']],['billing.view',['billing']]]){
  principal=actor(100,[permission]);const start=executedSql.length;await layoutCall();
  for(const [domain,pattern] of Object.entries(domainTables))if(!allowed.includes(domain))
    assert.equal(executedSql.slice(start).filter(sql=>pattern.test(sql)).length,0,'Shared layout '+permission+' must not read '+domain);
}
principal=actor(100,['*']);const wildcard=await call();
assert.equal(wildcard.stats.customers,2,'Wildcard module permissions do not bypass Branch/POP scope');
principal=actor(100,['support.view']);assert.deepEqual(plain((await layoutCall()).stats),{openTickets:2,unpaidInvoices:null,pendingShortcutAllowed:false,pendingClientCount:null},'Support-only staff cannot see billing badges');
principal=actor(100,['billing.view']);assert.deepEqual(plain((await layoutCall()).stats),{openTickets:null,unpaidInvoices:2,pendingShortcutAllowed:false,pendingClientCount:null},'Billing-only staff cannot see support badges');
const before=queries;principal=null;await assert.rejects(call(),e=>e.status===401);assert.equal(queries,before,'Unauthenticated loader cannot query D1');
assert.equal((await apiCall()).status,401);assert.equal(queries,before,'Unauthenticated API cannot query D1');
assert.equal((await layoutCall()).stats,null);assert.equal(queries,before,'Public layout with no staff principal cannot query D1');
principal=actor(100,[]);await assert.rejects(call(),e=>e.status===403);assert.equal(queries,before,'Forbidden loader cannot query D1');
assert.equal((await apiCall()).status,403);assert.equal(queries,before,'Forbidden API cannot query D1');
principal=actor(100);failedQuery='AS cash';assert.equal((await call()).todayCollection,null,'D1 failure is unavailable, never a fabricated zero');
failedQuery='SELECT COUNT(*) AS total FROM customers c';assert.equal((await call()).stats.customers,null,'Failed aggregate is unavailable');
// An optional authorized billing count read must not silently become zero.
// Other independently verified financial data and role/scope stay available.
failedQuery='SELECT COUNT(DISTINCT i.customer_id) AS total FROM invoices i JOIN customers c';
const missingUnpaid=await call();
assert.equal(missingUnpaid.unpaidClientCount,null,'Failed debtor count must be unavailable, not zero');
assert.equal(missingUnpaid.todayCollection.total,400,'Debtor count outage does not discard verified collection');
assert.equal(missingUnpaid.dashboardRole,'manager','Optional D1 count outage preserves role');
failedQuery='WITH monthly_clients AS';
const missingBilling=await call();
assert.deepEqual(plain(missingBilling.billingCounts),{billingClients:null,paidClients:null,partialClients:null,unpaidClients:null},
  'Failed billing status counts must not fabricate zeros');
assert.equal(missingBilling.stats.customers,2,'Independent scoped customer total remains verified');
failedQuery='';
// The shared root loader owns only optional chrome badges/appearance: a
// degraded read must not turn every permitted menu/card into a route 500, or
// fabricate a zero-valued financial total.
const originalBadgeStats=context.getDashboardStats;
principal=actor(100,['billing.view','support.view']);
context.getDashboardStats=async()=>{throw Error('Fixture optional badge reader unavailable');};
try {
  const degraded=await layoutCall();
  assert.deepEqual(plain(degraded.stats),{openTickets:null,unpaidInvoices:null,pendingShortcutAllowed:false,pendingClientCount:null},
    'Root badge failure is unavailable, never a 500 or fabricated 0');
  assert.equal(degraded.sessionRole,'manager','Degraded chrome must retain authenticated role');
} finally { context.getDashboardStats=originalBadgeStats; }
// Dashboard module totals are optional display data, not a reason to abort an
// otherwise authenticated page. Missing values stay null, not fabricated zero.
principal=actor(100,['dashboard.view','customers.view','billing.view','network.view','support.view']);
context.getDashboardStats=async()=>{throw Error('Fixture optional dashboard aggregate unavailable');};
try {
  const degraded=await call();
  assert.equal(degraded.stats.customers,null,'Unavailable customer count stays unknown');
  assert.equal(degraded.stats.unpaidInvoices,null,'Unavailable billing count stays unknown');
  assert.equal(degraded.stats.openTickets,null,'Unavailable ticket count stays unknown');
  assert.equal(degraded.stats.onlineDevices,null,'Unavailable network count stays unknown');
  assert.equal(degraded.dashboardRole,'manager','Dashboard failure must not revoke authenticated role');
  assert.equal(degraded.todayCollection?.total,400,'Independent scoped collection still displays verified values');
  assert.ok(degraded.cardPermissions.includes('dashboard.view'),'Existing RBAC payload is preserved');
} finally { context.getDashboardStats=originalBadgeStats; }
const originalPresence=context.getCustomerPresenceCounts;
context.getCustomerPresenceCounts=async()=>{throw Error('Fixture PPPoE presence source unavailable');};
try {
  const degraded=await call();
  assert.equal(degraded.presence.available,false,'Failed presence read must be marked unverified');
  assert.equal(degraded.stats.customers,2,'Other scoped aggregates remain usable');
} finally { context.getCustomerPresenceCounts=originalPresence; }
failedQuery='SELECT value FROM settings WHERE key=?';
const missingAppearance=await layoutCall();
assert.equal(missingAppearance.appearance,null,'Appearance lookup failure must not break authorized page layout');
assert.equal(missingAppearance.sessionRole,'manager','Appearance failure must not clear the authenticated session');
failedQuery='';
const noSession=await context.getDashboardStats(env.DB,null);
assert.equal(noSession.customers,0);assert.equal(noSession.devices,0);assert.equal(noSession.staff,0);
// Dhaka midnight: verify the actual production collection SQL with mixed case,
// whitespace, unknown methods, pending records and an adjacent-day boundary.
const dailySql=source.match(/const collectionJob=readBilling\?db\.prepare\(`([\s\S]*?)`\)/)[1].replace('${billingScope}',context.STAFF_CUSTOMER_SCOPE_SQL).replace('${realReceipt}','NOT '+context.sandboxPaymentSql('p'));
sqlite.exec("UPDATE payments SET payment_date='2026-11-21 17:59:59'; UPDATE payments SET payment_date='2026-11-21 18:00:00',payment_method=' CaSh ' WHERE id=1; UPDATE payments SET payment_date='2026-11-21 18:00:00',payment_method='BANK_TRANSFER' WHERE id=3");
assert.deepEqual({...sqlite.prepare(dailySql).get('2026-11-22',100)},{total:400,cash:100,digital:300,other:0},'Dhaka midnight follows recorded timestamps');
// The dashboard embeds the same self-attendance component as HRM.
principal=actor(100,["dashboard.view","hrm.attendance.self"]);
assert.equal((await call()).canPunchAttendance,true);
principal=actor(200,["dashboard.view","customers.view"]);
assert.equal((await call()).canPunchAttendance,false);
const accessModule=await load("app/lib/hrm-staff-document-access.server.ts");
if(accessModule.status!=="evaluated")await accessModule.evaluate();
context.permittedStaffDocumentAction=accessModule.namespace.permittedStaffDocumentAction;
sqlite.exec("CREATE TABLE IF NOT EXISTS hrm_staff_documents(id INTEGER PRIMARY KEY,staff_id INTEGER,document_type TEXT,content_type TEXT,created_at TEXT)");
sqlite.exec("INSERT INTO hrm_staff_documents VALUES(1,100,'photo','image/jpeg','2026-10-01'),(2,200,'photo','image/jpeg','2026-11-21'),(3,100,'cv','image/jpeg','2026-11-22')");
const account=()=>context.layoutLoader({context:{cloudflare:{env}},request:new Request('https://erp.example.invalid/')});
principal=actor(100,["dashboard.view","hrm.staff.documents.self.view"]);
assert.equal((await account()).staffPhotoId,1);
principal=actor(200,["dashboard.view"]);
assert.equal((await account()).staffPhotoId,null);
// Run the private photo endpoint too. Header links must never turn other HRM files into avatars.
for(const key of ["asStaffId","scopeDocumentStaff","permittedIdentityDocument"]) context[key]=accessModule.namespace[key];
const documentUtils=await load("app/lib/hrm-staff-document-utils.ts");
if(documentUtils.status!=="evaluated")await documentUtils.evaluate();
for(const key of ["cleanDocFileName","isIdentityDoc"]) context[key]=documentUtils.namespace[key];
const photoSource=fs.readFileSync("app/routes/api.hrm.staff-document.$id.tsx","utf8");
vm.runInContext(stripTypeScriptTypes(photoSource.slice(photoSource.indexOf("const error=")),{mode:"strip"})
  .replace("export async function loader","async function serveDocument")+"\nglobalThis.serveDocument=serveDocument;",context);
for(const column of ["title","notes","original_filename","byte_size","sha256","r2_key","expires_on","uploaded_by"]) sqlite.exec("ALTER TABLE hrm_staff_documents ADD COLUMN "+column+" TEXT");
sqlite.exec("UPDATE hrm_staff_documents SET original_filename='example.jpg',r2_key='hrm/staff-private/'||staff_id||'/example.jpg'");
// The common ERP audit fixture was created before financial reporting reads.
const photoEnv={...env,CUSTOMER_DOCUMENTS:{get:async()=>({body:"sample"})}};
const getPhoto=(id,extra="")=>context.serveDocument({context:{cloudflare:{env:photoEnv}},params:{id:String(id)},request:new Request("https://erp.example.invalid/api/hrm/staff-document/"+id+"?selfPhoto=1"+extra)});
principal=actor(100,["dashboard.view","hrm.staff.documents.self.view"]);
assert.equal((await getPhoto(1)).status,200);
assert.equal((await getPhoto(2)).status,404);
assert.equal((await getPhoto(3)).status,404);
assert.equal((await getPhoto(1,"&download=1")).status,404);
principal=actor(100,["dashboard.view"]);
assert.equal((await getPhoto(1)).status,403);
// A staff account can carry a different display role assigned through Staff Permissions.
sqlite.exec("CREATE TABLE roles(id INTEGER PRIMARY KEY,role_name TEXT); CREATE TABLE staff_role_assignments(staff_id INTEGER,role_id INTEGER)");
sqlite.exec("INSERT INTO roles VALUES(1,'Billing Staff'),(2,'Network Engineer'); INSERT INTO staff_role_assignments VALUES(100,1),(200,2)");
principal=actor(100,["dashboard.view"],"staff");
assert.deepEqual(plain((await account()).assignedRoleNames),["Billing Staff"]);
assert.equal((await call()).dashboardRole,"staff","Display roles never change authorization");
principal=actor(200,["dashboard.view"],"staff");
assert.deepEqual(plain((await account()).assignedRoleNames),["Network Engineer"]);
principal=actor(100,["*"],"admin");
assert.deepEqual(plain((await account()).assignedRoleNames),[],"A built-in admin uses its protected session role");
principal=actor(900,["dashboard.view"],"staff");
assert.deepEqual(plain((await account()).assignedRoleNames),[],"Unmapped staff falls back to their account role");
// The shared card layout must survive a second staff session and reject stale admin edits.
sqlite.exec("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)");
const cardApi=fs.readFileSync('app/routes/api.dashboard-layout.tsx','utf8');
context.isSameOrigin=request=>request.headers.get("Origin")===new URL(request.url).origin;
vm.runInContext(stripTypeScriptTypes(cardApi.slice(cardApi.indexOf("export async function action")),{mode:"strip"}).replace("export async function action","async function cardAction")+"\nglobalThis.cardAction=cardAction;",context);
const saveCards=(body,origin="https://erp.example.invalid")=>context.cardAction({context:{cloudflare:{env}},request:new Request("https://erp.example.invalid/api/dashboard-layout",{method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify(body)})});
const layoutInput={order:["month","clients","extra:Paid Clients"],extras:["extra:Paid Clients"],revision:""};
principal=actor(100,["dashboard.view","customers.view"]);
assert.equal((await saveCards(layoutInput)).status,403);
principal=actor(900,["*"],"admin");
assert.equal((await saveCards(layoutInput,"https://invalid.example")).status,403);
assert.equal((await saveCards({...layoutInput,order:["month","month"]})).status,400);
assert.equal((await saveCards({...layoutInput,topMenu:["not-a-shortcut"]})).status,400);
assert.equal((await saveCards({...layoutInput,topMenu:["receive","receive"]})).status,400);
assert.equal((await saveCards({...layoutInput,attendanceTitlePosition:"nowhere"})).status,400);
// Session dependency outages must fail closed without misreporting expiry or
// changing the persisted card layout. Origin checks still precede auth lookup.
const originalSessionLookup=context.getStaffSession;
const storedLayout=()=>sqlite.prepare("SELECT value FROM settings WHERE key=?").get(context.layoutKey);
const beforeLayout=storedLayout(),beforeAuthQueries=queries;
let strictLookups=0;
context.getStaffSession=async(_env,_request,touch,options)=>{
  strictLookups++;
  assert.equal(touch,false);
  assert.equal(options?.throwOnError,true);
  throw Error('Private session dependency failure');
};
try {
  assert.equal((await saveCards(layoutInput,"https://invalid.example")).status,403);
  assert.equal(strictLookups,0);
  for(const response of [await apiCall(),await saveCards(layoutInput)]){
    assert.equal(response.status,503);
    assert.equal(response.headers.get("Cache-Control"),"no-store");
    const body=await response.json();
    assert.equal(body.retryable,true);
    assert.equal(body.error,"Session verification temporarily unavailable");
    assert.ok(!JSON.stringify(body).includes("Private session dependency failure"));
  }
  assert.equal(strictLookups,2);
  assert.equal(queries,beforeAuthQueries);
  assert.deepEqual(storedLayout(),beforeLayout);
} finally {context.getStaffSession=originalSessionLookup;}
principal=null;
assert.equal((await saveCards(layoutInput)).status,401);
assert.deepEqual(storedLayout(),beforeLayout);
principal=actor(900,["*"],"admin");
const created=await saveCards({...layoutInput,topMenu:["tickets","receive"],attendanceTitlePosition:"right"});assert.equal(created.status,200);
const saved=(await created.json()).layout;
assert.equal((await saveCards(layoutInput)).status,409);
const reordered=await saveCards({revision:saved.revision,extras:saved.extras,order:["clients","month","extra:Paid Clients"]});assert.equal(reordered.status,200);
principal=actor(100,["dashboard.view","customers.view"]);
assert.deepEqual(plain((await call()).sharedLayout.order),["clients","month","extra:Paid Clients"]);
assert.equal((await saveCards(saved)).status,403);
assert.equal((await call()).sharedLayout.attendanceTitlePosition,"right");
assert.deepEqual(plain((await call()).sharedLayout.topMenu),["tickets","receive"],"Saving card order from an older editor preserves the top menu");
// Exercise the existing appearance endpoint with the same strict session boundary.
const appearanceApi=fs.readFileSync('app/routes/api.erp-appearance.tsx','utf8');
vm.runInContext(stripTypeScriptTypes(appearanceApi.slice(appearanceApi.indexOf("export async function action")),{mode:"strip"}).replace("export async function action","async function appearanceAction")+"\nglobalThis.appearanceAction=appearanceAction;",context);
const saveAppearance=(body,origin="https://erp.example.invalid")=>context.appearanceAction({context:{cloudflare:{env}},request:new Request("https://erp.example.invalid/api/erp-appearance",{method:"POST",headers:{Origin:origin,"Content-Type":"application/json"},body:JSON.stringify(body)})});
const appearanceInput={revision:"",light:{menu:{text:"#123456"}},dark:{},hiddenHelp:["fixture.help"]};
const storedAppearance=()=>sqlite.prepare("SELECT value FROM settings WHERE key=?").get(context.appearanceKey);
const initialAppearance=storedAppearance();
let appearanceLookups=0;
context.getStaffSession=async(_env,_request,touch,options)=>{
  appearanceLookups++;
  assert.equal(touch,false);
  assert.equal(options?.throwOnError,true);
  throw Error("Private session dependency failure");
};
try {
  assert.equal((await saveAppearance(appearanceInput,"https://invalid.example")).status,403);
  assert.equal(appearanceLookups,0);
  const response=await saveAppearance(appearanceInput);
  assert.equal(response.status,503);
  assert.equal(response.headers.get("Cache-Control"),"private,no-store");
  const body=await response.json();
  assert.equal(body.retryable,true);
  assert.equal(body.error,"Session verification temporarily unavailable");
  assert.ok(!JSON.stringify(body).includes("Private session dependency failure"));
  assert.equal(appearanceLookups,1);
  assert.deepEqual(storedAppearance(),initialAppearance);
} finally {context.getStaffSession=originalSessionLookup;}
principal=null;
assert.equal((await saveAppearance(appearanceInput)).status,401);
principal=actor(100,["dashboard.view"],"staff");
assert.equal((await saveAppearance(appearanceInput)).status,403);
assert.deepEqual(storedAppearance(),initialAppearance);
principal=actor(900,["settings.appearance.manage"],"admin");
assert.equal((await saveAppearance({...appearanceInput,light:{menu:{text:"invalid"}}})).status,400);
// Existing settings may have been seeded by earlier cases. Use the current
// revision, never clear the row, and verify the optimistic concurrency guard.
const appearanceRevision=initialAppearance?JSON.parse(initialAppearance.value).revision:"";
const appearanceSaved=await saveAppearance({...appearanceInput,revision:appearanceRevision});
assert.equal(appearanceSaved.status,200);
const nextAppearance=(await appearanceSaved.json()).appearance;
assert.deepEqual(nextAppearance.hiddenHelp,appearanceInput.hiddenHelp);
assert.equal(nextAppearance.light.menu.text,"#123456");
assert.equal((await saveAppearance({...appearanceInput,revision:appearanceRevision})).status,409);
assert.equal(JSON.parse(storedAppearance().value).revision,nextAppearance.revision);

 // #510: Support is linked directly from the Command Center. Exercise the
 // current actual loader, retaining selected-ticket and assistant behavior.
 {
 const supportSource=fs.readFileSync('app/routes/support.tsx','utf8');
 const source=supportSource.slice(supportSource.indexOf('export async function loader'),supportSource.indexOf('export async function action'));
 let principal=null,outage=true,reads=[],calls=[],assistantReads=0;
 const db={prepare(sql){reads.push({sql,args:[]});const record=reads.at(-1);const result={all:async()=>({results:[{id:reads.indexOf(record)+1}]})};return {...result,bind(...args){record.args=args;return result;}};}};
 const env={DB:db};
 const sandbox=vm.createContext({Response,URL,console,getStaffSession:async(_env,_request,touch,options)=>{
  calls.push([touch,options?.throwOnError]);
  if(outage){if(options?.throwOnError)throw Error('Private session dependency failure');return null;}
  return principal;
 }});
 const assistant=new vm.SyntheticModule(['assistantConfig','supportTenant'],function(){
  this.setExport('assistantConfig',async(actualDb,tenant)=>{assert.equal(actualDb,db);assert.equal(tenant,'fixture');assistantReads++;return {portal_enabled:true};});
  this.setExport('supportTenant',async actualEnv=>{assert.equal(actualEnv,env);return 'fixture';});
 },{context:sandbox});
 await assistant.link(()=>{throw Error('Unexpected module');});await assistant.evaluate();
 const loader=vm.runInContext(stripTypeScriptTypes(source,{mode:'strip'}).replace('export async function loader','async function loader')+'\nloader;',sandbox,{importModuleDynamically:async name=>{assert.equal(name,'../lib/support-assistant.server');return assistant;}});
 const load=()=>loader({context:{cloudflare:{env}},request:new Request('https://erp.example.invalid/support?ticket=77')});
 let failure;
 try{await load();assert.fail('Expected retryable authentication failure');}catch(error){failure=error;}
 assert.equal(failure.status,503);assert.equal(failure.headers.get('Cache-Control'),'private, no-store');assert.doesNotMatch(await failure.text(),/Private session dependency failure/);assert.equal(reads.length,0);assert.equal(assistantReads,0);
 outage=false;
 for(const actor of [null,{role:'staff'},{role:'manager'}]){principal=actor;await assert.rejects(load(),error=>error.status===403);}
 assert.equal(reads.length,0);assert.equal(assistantReads,0);
 for(const actor of [{role:'admin'},{role:'super_admin'}]){principal=actor;const before=reads.length;const result=await load();assert.equal(reads.length-before,4);assert.deepEqual(reads[before].args,[77]);for(const key of ['tickets','customers','staff','messages'])assert.equal(result[key].length,1);assert.equal(result.supportAvailable,true);}
 assert.equal(assistantReads,2);assert.equal(calls.length,6);for(const call of calls)assert.deepEqual(call,[false,true]);
 console.log('PASS support loader: outage 503/no-store, no reads before auth, genuine 403, admin and super-admin, selected ticket, optional support assistant, no activity touch');
 }

// Sandbox payments are intentionally posted into ordinary ERP invoices by
// the provider UAT flows. Keep the test records intact, but exclude their
// money from real collections and recompute those paid-status balances.
sqlite.exec("BEGIN");
try{
  principal=actor(100);
  const current=new Date().toISOString();
  sqlite.prepare("UPDATE payments SET payment_date=?,discount_amount=10,advance_amount=30 WHERE id=1").run(current);
  sqlite.prepare("UPDATE payments SET payment_date=?,discount_amount=20,advance_amount=40 WHERE id=3").run(current);
  sqlite.prepare("INSERT INTO payments(id,invoice_id,customer_id,amount,payment_status,payment_method,payment_date,received_by,entry_by) VALUES(101,1,1,890,'completed','bkash',?,100,100),(102,3,3,680,'completed','upay',?,100,100)").run(current,current);
  sqlite.exec(`
    INSERT INTO payment_settlements VALUES(101,1,1,'provider-server-verify:bkash-v2-erp-test',datetime('now'));
    UPDATE payments SET discount_amount=99 WHERE id IN (101,102);
    INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) VALUES(NULL,'payment.upay_sandbox.auto_settled','payments','payment','102');
    -- A staff-owned audit entry cannot establish provider Sandbox provenance.
    INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) VALUES(100,'payment.upay_sandbox.auto_settled','payments','payment','1');
    UPDATE invoices SET status='paid' WHERE id IN (1,3);
  `);
  const data=await call();
  assert.equal(data.todayCollection.total,470);
  assert.equal(data.operations[9].total,470);
  assert.equal(data.operations[9].discount,30);
  assert.equal(data.finance.due,1570);
  assert.equal(data.billingHistory.reduce((v,r)=>v+r.due,0),1570);
  assert.equal(data.billingHistory.reduce((v,r)=>v+r.collected,0),470);
  assert.equal(data.unpaidClientCount,2);
  assert.ok(data.recentCollections.every(p=>p.id!==101&&p.id!==102));
  // A later committed real collection reappears on the next read, not a TTL
  // or scheduled receipt event; discount and advance are not interchangeable.
  sqlite.prepare("INSERT INTO payments(id,invoice_id,customer_id,amount,payment_status,payment_method,payment_date,received_by,entry_by,advance_amount,discount_amount) VALUES(103,1,1,100,'completed','cash',?,100,100,7,10)").run(current);
  const next=await call();
  assert.equal(next.todayCollection.total,577);
  assert.equal(next.operations[9].discount,40);
  assert.equal(next.unpaid.reduce((v,row)=>v+row.due,0),next.finance.due);
  for(const role of ["admin","super_admin"]){
    // Existing persisted POP assignment limits both customer-identifying
    // Top Unpaid rows and all affected money KPIs; no hidden foreign receipts.
    principal=actor(3,["*"],role);
    const scoped=await call();
    assert.equal(scoped.finance.due,1460);
    assert.equal(scoped.operations[9].total,577);
    assert.equal(scoped.operations[9].discount,40);
    assert.equal(scoped.todayCollection.total,577);
    assert.equal(scoped.unpaidClientCount,2);
    assert.deepEqual(Array.from(scoped.unpaid,(row)=>row.id).sort((a,b)=>a-b),[1,3]);
    assert.ok(scoped.recentCollections.every(p=>[1,3,103].includes(p.id)));
  }

  assert.equal(next.finance.due,1460);
  assert.equal(next.billingHistory.reduce((v,r)=>v+r.collected,0),577);
  // Direct POP scope is independent of a Branch/POP pair.
  sqlite.exec(`
    INSERT INTO staff(id,name,role,is_active) VALUES(4,'Direct POP admin','admin',1);
    INSERT INTO pops(id,branch_id) VALUES(300,NULL);
    INSERT INTO erp_mikrotik_routers(id,branch_id,pop_id,is_active) VALUES(50,NULL,300,1);
    INSERT INTO staff_direct_pop_scopes(staff_id,pop_id) VALUES(4,300);
    INSERT INTO customers(id,name,phone,mikrotik_router_id,status,monthly_bill,archived_at) VALUES(8,'Direct POP only','fixture',50,'active',100,NULL);
  `);
  sqlite.prepare("INSERT INTO invoices(id,customer_id,amount,status,created_at,issue_date) VALUES(8,8,100,'partial',?,?)").run(current,current);
  sqlite.prepare("INSERT INTO payments(id,invoice_id,customer_id,amount,payment_status,payment_method,payment_date,advance_amount,discount_amount) VALUES(104,8,8,20,'completed','cash',?,2,5)").run(current);
  principal=actor(4,["*"],"admin");
  const direct=await call();
  assert.equal(direct.finance.due,75);
  assert.equal(direct.todayCollection.total,22);
  assert.equal(direct.operations[9].discount,5);
  assert.deepEqual(Array.from(direct.unpaid,row=>row.id),[8]);
  // An unexpectedly stale canonical view must deny rather than expand the
  // direct-only admin to the whole tenant. Underlying scope is still present.
  sqlite.exec(`DROP VIEW enterprise_staff_scopes;
    CREATE VIEW enterprise_staff_scopes AS SELECT rowid AS id,staff_id,branch_id,pop_id FROM staff_branch_scopes;`);
  const stale=await call();
  assert.equal(stale.finance.due,0);
  assert.deepEqual(Array.from(stale.unpaid,row=>row.id),[]);
  sqlite.exec(`DROP VIEW enterprise_staff_scopes;
    CREATE VIEW enterprise_staff_scopes AS SELECT rowid AS id,staff_id,branch_id,pop_id FROM staff_branch_scopes
    UNION ALL SELECT -id AS id,staff_id,NULL AS branch_id,pop_id FROM staff_direct_pop_scopes;`);
  principal=actor(200);
  assert.ok((await call()).recentCollections.every(p=>p.id!==101&&p.id!==102&&p.id!==103));
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM payments WHERE id IN (101,102)").get().n,2,"Synthetic evidence rows are not rewritten or deleted by reporting");
}finally{sqlite.exec("ROLLBACK");}
console.log("PASS real Dashboard receipts, discounts, advances, Sandbox-paid debt, fresh committed receipt, Branch/POP scope and source preservation");
// Exercise the actual new pending-client read without contaminating
// unrelated financial, dashboard or cache fixtures.
sqlite.exec("BEGIN");
try{
  sqlite.exec(`ALTER TABLE customers ADD COLUMN mobile_number TEXT;
    UPDATE customers SET billing_status=NULL;
    ALTER TABLE packages ADD COLUMN name TEXT;
    ALTER TABLE config_options ADD COLUMN code TEXT;
    ALTER TABLE config_options ADD COLUMN status TEXT;
    UPDATE packages SET name='Fixture Package' WHERE id=1;
    UPDATE customers SET billing_status='Pending' WHERE id IN(1,2,3,6);
    UPDATE customers SET billing_status='inactive' WHERE id=4;
    UPDATE customers SET status='left',billing_status='pending' WHERE id=5;
    UPDATE customers SET mobile_number='01700000001' WHERE id=1;
    INSERT INTO config_options(id,name,category,code,status) VALUES(9999,'Active','billing-status','active','active');`);
  principal=actor(1,['*'],'admin');const pending=await call();
  assert.equal(pending.canOpenExpiryList,true,'Unrestricted admin can open scoped native expiry filter');
  assert.equal(pending.pendingClientAccess.read,true);
  assert.equal(pending.pendingClientAccess.approve,true);
  assert.deepEqual(plain(await context.readPendingClientCount(env.DB,principal)),{allowed:true,count:3});
  assert.equal(pending.topUnpaidAccess.read,true,"Authorized master sees existing debt summary");
  assert.equal(pending.topUnpaidAccess.receive,true,"Authorized master retains existing receive action");
  const secondPage=await call("?outstanding_page=2");
  assert.equal(secondPage.outstandingPage,2,"The dashboard retains the selected outstanding page");
  assert.deepEqual(plain(secondPage.unpaid),[],"The bounded fixture has no second outstanding page");
  assert.ok(executedSql.some(sql=>sql.includes("ORDER BY due DESC,id LIMIT 20 OFFSET ?")),"Stable bounded outstanding pagination is preserved");
  assert.deepEqual(Array.from(pending.pendingClients,row=>row.id).sort((a,b)=>a-b),[1,2,3],"Verified pending rows exclude inactive, Left and archived");
  assert.equal(pending.pendingClients.find(row=>row.id===1).mobile,"01700000001");
  assert.equal(pending.pendingClients.find(row=>row.id===3).package_name,"Fixture Package");
  assert.equal(pending.pendingClients.find(row=>row.id===1).request_date,timestamp);
  principal=actor(3,['*'],'super_admin');const scoped=await call();
  assert.equal(scoped.canOpenExpiryList,false,'Scoped admin must not deep-link to legacy unrestricted destination');
  assert.deepEqual(Array.from(scoped.pendingClients,row=>row.id).sort((a,b)=>a-b),[1,3],"Scoped administrator is not a head-office reader");
  assert.deepEqual(plain(await context.readPendingClientCount(env.DB,principal)),{allowed:true,count:2});
  const rootBadge=await layoutCall();
  assert.equal(rootBadge.stats.pendingShortcutAllowed,true);assert.equal(rootBadge.stats.pendingClientCount,2);
  const badge=await context.apiLoader({context:{cloudflare:{env}},request:new Request('https://erp.example.invalid/api/dashboard?view=pending-clients')});
  assert.equal(badge.status,200);assert.deepEqual(await badge.json(),{success:true,data:{allowed:true,count:2}});
  assert.equal(badge.headers.get("Cache-Control"),"no-store");
  sqlite.exec(`DROP VIEW enterprise_staff_scopes; CREATE VIEW enterprise_staff_scopes AS SELECT rowid AS id,staff_id,branch_id,pop_id FROM staff_branch_scopes WHERE 0;`);
  assert.deepEqual(plain(await context.readPendingClientCount(env.DB,principal)),{allowed:true,count:0},"Stale scope view never widens pending count");
  assert.deepEqual(plain((await call()).pendingClients),[],"Stale scope view never widens pending rows");
  sqlite.exec(`DROP VIEW enterprise_staff_scopes; CREATE VIEW enterprise_staff_scopes AS SELECT rowid AS id,staff_id,branch_id,pop_id FROM staff_branch_scopes UNION ALL SELECT -id AS id,staff_id,NULL AS branch_id,pop_id FROM staff_direct_pop_scopes;`);

  principal=actor(1,['dashboard.view','customers.view'],'admin');
  assert.equal((await call()).pendingClientAccess.approve,false,"View-only actor cannot see approval control");
  const debtStart=executedSql.length;
  assert.equal((await call()).topUnpaidAccess.read,false,"Customer view alone does not grant debt summary");
  assert.equal((await call()).canOpenExpiryList,false,"Expiry filter requires billing view");
  assert.ok(!executedSql.slice(debtStart).some(sql=>sql.includes("WITH outstanding AS")),"Dependent debt query cannot run without its read grant");
  assert.equal((await call()).topUnpaidAccess.receive,false,"No payment permission means no Receive action");
  principal=actor(100,['dashboard.view','customers.view'],'manager');
  assert.deepEqual(plain(await context.readPendingClientCount(env.DB,principal)),{allowed:true,count:2},"Header count follows non-master Branch/POP permission");
  const start=executedSql.length;assert.equal((await call()).pendingClientAccess.read,false);
  assert.ok(!executedSql.slice(start).some(q=>q.includes("AS request_date")),"Non-master session does not read pending rows");
  principal=actor(1,['dashboard.view','customers.update'],'admin');
  assert.equal((await call()).pendingClientAccess.read,false,"Write-only session cannot read pending rows");
  assert.deepEqual(plain(await context.readPendingClientCount(env.DB,principal)),{allowed:false,count:null});
  assert.equal((await context.apiLoader({context:{cloudflare:{env}},request:new Request('https://erp.example.invalid/api/dashboard?view=pending-clients')})).status,403);
  principal=actor(1,['*'],'admin');
  const hiddenStatus=context.initialItems("clients").map(item=>item.id==="c22"?{...item,enabled:false}:item);
  sqlite.prepare("INSERT INTO settings(key,value) VALUES('staff_list_layout_v1:clients',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({version:1,revision:1,items:hiddenStatus,rosterVersion:4,rosterOrder:"custom",clientRosterVersion:1}));
  const hiddenStart=executedSql.length;
  assert.deepEqual(plain(await context.readPendingClientCount(env.DB,principal)),{allowed:false,count:null},"OFF status excludes pending badge count");
  assert.ok(!executedSql.slice(hiddenStart).some(q=>q.includes("SELECT COUNT(*) AS total FROM customers c")),"OFF status performs no pending count");
  sqlite.exec("DELETE FROM settings WHERE key='staff_list_layout_v1:clients'");

  principal=actor(1,['*'],'admin');failedQuery="AS request_date";
  assert.equal((await call()).pendingClients,null,"Read failure is unavailable, not a verified zero");
  failedQuery="";
}finally{failedQuery="";sqlite.exec("ROLLBACK");}
console.log("PASS real pending client read: normalized status, no Left/archived/inactive, scoped admin, read/edit grants, unavailable state");


sqlite.close();
console.log('PASS dashboard loader: Branch/POP/customer/network/staff isolation, Cash/Digital/Other, Dhaka boundary, null/error and negative RBAC');

assert.ok(reportingActors.length>0,"Authorized native Dashboard launches the reviewed reporting projection");
console.log("PASS native Dashboard reporting helper authenticated integration");
