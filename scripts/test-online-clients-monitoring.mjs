// Run the actual loader/helper SQL against isolated SQLite, plus real React SSR
// and the route's refresh effect. No network, production D1 or router writes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
const require=createRequire(import.meta.url);
const ts=require('typescript'),React=require('react');
const {renderToStaticMarkup}=require('react-dom/server');
let principal=null,routeData,effects=[],refreshEffects=[],refreshes=0,resolveRefresh;
let authOutage=false,authCalls=[];
const navigation={state:'idle'};
const revalidator={state:'idle',revalidate:()=>{refreshes++;return new Promise(resolve=>{resolveRefresh=resolve;});}};
let timerId=0,clockOffset=0,openMenu=false;
const timers=new Map();
class TestDate extends Date{static now(){return Date.now()+clockOffset}}
let currentLocation={hash:'',search:''};
const listeners=new Map();
const root={querySelector:()=>openMenu?{}:null,contains:()=>false,isConnected:true};
const document={visibilityState:'visible',activeElement:null,querySelector:selector=>selector==='.ocm-page'?root:null,addEventListener:(event,fn)=>listeners.set(event,fn),removeEventListener:(event,fn)=>{assert.equal(listeners.get(event),fn);listeners.delete(event);}};
const window={scrollY:0,addEventListener:(event,fn)=>listeners.set('window:'+event,fn),removeEventListener:(event,fn)=>{assert.equal(listeners.get('window:'+event),fn);listeners.delete('window:'+event);},setTimeout(fn,ms){timers.set(++timerId,{fn,due:clockOffset+ms,ms});return timerId;},clearTimeout(id){timers.delete(id);}};
const modules=new Map();
let receiverPresence=null;
function load(file){
  file=path.resolve(file);
  if(modules.has(file))return modules.get(file);
  const exported={};modules.set(file,exported);
  const javascript=ts.transpileModule(fs.readFileSync(file,'utf8'),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
  vm.runInNewContext(javascript,{
    exports:exported,Date:TestDate,URL,URLSearchParams,Response,Request,Intl,TextEncoder,console,window,document,
    require(specifier){
      if(specifier.endsWith('.css'))return {};
      if(specifier.endsWith('/collector-telemetry.server'))return {
        readCollectorPresence:async()=>receiverPresence??[],
        collectorSessionGeneration:async()=>null,
      };
      if(specifier==='react')return {...React,useEffect:fn=>(file.endsWith('/use-staff-list-refresh.ts')?refreshEffects:effects).push(fn)};
      if(specifier==='react/jsx-runtime'||specifier==='react-dom')return require(specifier);
      if(specifier==='react-router')return {
        Form:({children,...props})=>React.createElement('form',props,children),
        Link:({children,to,...props})=>React.createElement('a',{...props,href:to},children),
        redirect:location=>new Response(null,{status:302,headers:{Location:location}}),
        useLocation:()=>currentLocation,useSearchParams:()=>[new URLSearchParams(currentLocation.search),()=>{}],
        Navigate:({to})=>React.createElement('a',{'data-redirect':to}),
        useRouteLoaderData:()=>undefined, // These isolated SSR renders do not mount a root loader.
        useLoaderData:()=>routeData,useRevalidator:()=>revalidator,useNavigation:()=>navigation,
      };
      if(specifier.endsWith('/auth.server'))return {getStaffSession:async(_env,_request,touch,options)=>{
        authCalls.push([touch,options?.throwOnError]);
        if(authOutage){if(options?.throwOnError)throw Error('Private fixture session-store failure');return null;}
        return principal;
      },hasPermission:(actor,key)=>actor.permissions.includes('*')||actor.permissions.includes(key)};
      if(specifier.endsWith('/module-access.server'))return {moduleAccess:async()=>({has:()=>true})};
      assert.ok(specifier.startsWith('.'),'No external service imports');
      if(specifier.endsWith('?raw')){
        const raw=fs.realpathSync(path.resolve(path.dirname(file),specifier.slice(0,-4)));
        const relative=path.relative(fs.realpathSync('.'),raw);
        assert.ok(relative&&relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative),'Raw imports stay inside the repository');
        assert.ok(fs.statSync(raw).isFile(),'Raw imports must be files');
        return {default:fs.readFileSync(raw,'utf8')};
      }
      const base=path.resolve(path.dirname(file),specifier);
      const resolved=[base,base+'.ts',base+'.tsx',path.join(base,'index.ts')].find(candidate=>fs.existsSync(candidate)&&fs.statSync(candidate).isFile());
      assert.ok(resolved,'Resolve '+specifier);return load(resolved);
    },
  },{filename:file});
  return exported;
}
const route=load('app/routes/network-online-clients.tsx');
const {loadClientNetworkObservations}=load('app/lib/online-client-monitoring.server.ts');
const {initialItems,columnNames}=load('app/lib/list-layout.ts');
const {UiLanguageContext}=load('app/lib/ui-language-context.ts');
const sqlite=new DatabaseSync(':memory:');
sqlite.exec(`
  CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,phone TEXT,client_code TEXT,username TEXT,customer_photo_key TEXT,
    package_id INTEGER,mikrotik_router_id INTEGER,archived_at TEXT,box_id INTEGER,server_name TEXT,
    protocol_type TEXT,connection_type TEXT,mikrotik_profile TEXT,
    status TEXT DEFAULT 'active',billing_status TEXT DEFAULT 'active');
  CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,mikrotik_router_id INTEGER);
  CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
  CREATE TABLE network_ingest_routers(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER,is_active INTEGER);
  CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  ${process.getBuiltinModule('fs').readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8')}
  CREATE TABLE customer_network_devices(id INTEGER PRIMARY KEY,customer_id INTEGER,router_id INTEGER,status TEXT,ip_address TEXT,updated_at TEXT);
  CREATE TABLE ip_address_allocations(id INTEGER PRIMARY KEY,customer_id INTEGER,status TEXT,ip_address TEXT);
  CREATE TABLE customer_connection_state(customer_id INTEGER PRIMARY KEY,connection_status TEXT,last_checked_at TEXT,online_since TEXT,offline_since TEXT,last_session_id TEXT,last_online_at TEXT);
  CREATE TABLE reseller_wallet_installation(singleton INTEGER PRIMARY KEY,tenant_id TEXT);
  CREATE TABLE mikrotik_managed_routers(router_id INTEGER,tenant_id TEXT);
  INSERT INTO reseller_wallet_installation VALUES(1,'test-tenant');
  CREATE TABLE config_options(id INTEGER PRIMARY KEY,name TEXT,parent_id INTEGER,category TEXT,status TEXT);
  CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name TEXT,device_type TEXT,type TEXT,branch_id INTEGER,pop_id INTEGER);
  CREATE TABLE olt_pon_ports(id INTEGER PRIMARY KEY,device_id INTEGER);
  CREATE TABLE pon_port_customers(customer_id INTEGER,pon_port_id INTEGER);
  CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
  CREATE TABLE erp_ui_publication(singleton INTEGER PRIMARY KEY,revision_id INTEGER);
  CREATE TABLE erp_ui_revisions(id INTEGER PRIMARY KEY,config_json TEXT);
  CREATE TABLE erp_ui_capabilities(resource_key TEXT,resource_kind TEXT,verb TEXT);
  CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,status TEXT,archived_at TEXT);
  CREATE TABLE payments(id INTEGER PRIMARY KEY,invoice_id INTEGER,customer_id INTEGER,amount REAL,discount_amount REAL,advance_amount REAL,payment_status TEXT);
  INSERT INTO erp_mikrotik_routers VALUES(10,1,100,1),(11,1,101,1),(20,2,200,1);
  INSERT INTO network_ingest_routers VALUES(101,10,1),(102,11,1),(201,20,1);
  INSERT INTO packages VALUES(1,'Fixture package',10);
  INSERT INTO staff_branch_scopes VALUES(100,1,100),(101,1,NULL),(200,2,200);
  INSERT INTO network_devices VALUES(10,'North OLT','olt','olt',1,100),(20,'Foreign OLT','olt','olt',2,200);
  INSERT INTO olt_pon_ports VALUES(10,10),(20,20);
  INSERT INTO config_options VALUES(1,'North zone',NULL,'zone','active'),(2,'North subzone',1,'sub-zone','active'),(3,'North box',2,'box','active'),
    (11,'Foreign zone',NULL,'zone','active'),(12,'Foreign subzone',11,'sub-zone','active'),(13,'Foreign box',12,'box','active');
`);
sqlite.exec('ALTER TABLE customers ADD COLUMN client_type TEXT; ALTER TABLE customers ADD COLUMN monthly_bill REAL; ALTER TABLE customers ADD COLUMN address TEXT; ALTER TABLE packages ADD COLUMN speed_mbps REAL;');
sqlite.exec(fs.readFileSync('migrations/0048_client_usage_btrc_accounting.sql','utf8'));
sqlite.exec(fs.readFileSync('schema.sql','utf8').match(/CREATE TABLE IF NOT EXISTS bandwidth_sessions\b[^;]+;/)[0]);
const now=Date.now(),time=seconds=>new Date(now+seconds*1000).toISOString();
function customer(id,options={}){
  const o={router:10,package:null,username:'client-'+id,protocol:'pppoe',archived:null,box:3,server:'North server',connection:'Fiber',...options};
  sqlite.prepare('INSERT INTO customers(id,name,phone,client_code,username,package_id,mikrotik_router_id,archived_at,box_id,server_name,protocol_type,connection_type,mikrotik_profile) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,o.name||'Client '+id,'01700000000','FIX-'+id,o.username,o.package,o.router,o.archived,o.box,o.server,o.protocol,o.connection,'Fixture profile');
  sqlite.prepare('INSERT INTO customer_connection_state VALUES(?,?,?,?,?,?,?)').run(id,'online',time(-5),time(-600),null,'session-'+id,time(-5));
  sqlite.prepare('INSERT INTO pon_port_customers VALUES(?,?)').run(id,o.router===20?20:10);
}
customer(1,{username:'shared'});
customer(2,{router:20,username:'shared',name:'Foreign subscriber',box:13,server:'Foreign server',connection:'Foreign cable'});
customer(3,{router:null,package:1});
customer(4,{router:11});
customer(5,{router:null});
customer(6,{archived:time(-500)});
customer(7);
sqlite.exec("INSERT INTO customer_network_devices VALUES(7,7,20,'active','198.51.100.70',CURRENT_TIMESTAMP)");
sqlite.exec("INSERT INTO customer_network_devices VALUES(1,1,10,'active','192.0.2.99',CURRENT_TIMESTAMP)");
sqlite.exec(`
 INSERT INTO invoices VALUES(101,1,500,'partial',NULL),(102,1,100,'paid',NULL),
  (103,1,900,'paid','2026-01-01'),(104,1,1110,'cancelled',NULL),
  (201,2,8800,'unpaid',NULL),(301,3,300,'unpaid',NULL),(401,4,400,'paid',NULL),
  (601,6,2222,'unpaid',NULL);
 INSERT INTO payments VALUES(1,101,1,200,50,100,'completed'),(2,101,1,250,0,0,'pending'),
  (3,101,2,9999,0,0,'completed'),(4,101,1,9000,0,0,'failed'),(5,101,1,9000,0,0,'rejected'),
  (6,102,1,100,0,0,'COMPLETED'),(7,103,1,900,0,0,'completed'),(8,104,1,1110,0,0,'completed'),
  (9,301,3,300,0,0,'pending'),(10,401,4,400,0,20,'completed');
 ALTER TABLE customers ADD COLUMN expire_date TEXT;
 ALTER TABLE payments ADD COLUMN payment_method TEXT;
 ALTER TABLE payments ADD COLUMN payment_date TEXT;
 UPDATE customers SET expire_date=CASE WHEN id=3 THEN '2000-01-01' ELSE '2099-01-01' END;
 UPDATE payments SET payment_method=CASE WHEN id=1 THEN 'bkash' WHEN id=6 THEN 'nagad' ELSE 'cash' END,
  payment_date=CASE WHEN id=1 THEN '2026-11-01' WHEN id=6 THEN '2026-11-02' WHEN id=10 THEN '2026-11-03' ELSE '2099-12-01' END;
`);
let failedQuery='',queries=[];
function statement(sql,args=[]){
  assert.match(sql.trim(),/^(SELECT|WITH)\b/,'Monitoring cannot mutate the database');
  const execute=()=>{
    assert.ok(args.length<=100,'D1 parameter limit');queries.push({sql,args});
    if(failedQuery&&sql.includes(failedQuery))throw Error('Private fixture database failure');
    return sqlite.prepare(sql).all(...args);
  };
  return {bind(...values){return statement(sql,values);},async all(){return {results:execute()};},async first(){return execute()[0]||null;}};
}
const db={prepare:statement};
const actor=(staffId,role='staff',permissions=['customers.view'])=>({staffId,role,permissions});
const call=(query='',receiver=false)=>route.loader({context:{cloudflare:{env:{DB:db,...(receiver?{COLLECTOR_SESSION_PAGE_STORAGE:'receiver'}:{})}}},request:new Request('https://erp.example.invalid/network/online-clients'+query)});
const read=(ids=[1],allBranches=true)=>loadClientNetworkObservations(db,ids,{staffId:100,allBranches},allBranches,now);
const plain=value=>JSON.parse(JSON.stringify(value));
function clearAccounting(){sqlite.exec('DELETE FROM network_pppoe_usage_samples; DELETE FROM network_pppoe_sessions;');}
function session(customerId=1,options={}){
  const o={router:101,username:customerId===1?'shared':'client-'+customerId,id:'session-'+customerId,ip:'192.0.2.'+customerId,seen:time(-30),start:time(-600),status:'active',ended:null,duration:0,...options};
  const result=sqlite.prepare(`INSERT INTO network_pppoe_sessions(router_id,customer_id,pppoe_username,session_id,remote_ip,started_at,last_seen_at,status,ended_at,duration_seconds,source_event_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,'fixture')`).run(o.router,customerId,o.username,o.id,o.ip,o.start,o.seen,o.status,o.ended,o.duration);
  return {rowId:Number(result.lastInsertRowid),...o,customerId};
}
function sample(s,seconds,upload,download,options={}){
  const o={router:s.router,customer:s.customerId,username:s.username,id:s.id,...options};
  sqlite.prepare(`INSERT INTO network_pppoe_usage_samples(router_id,customer_id,pppoe_username,session_id,remote_ip,upload_bytes_total,download_bytes_total,sampled_at,source_event_id)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(o.router,o.customer,o.username,o.id,s.ip,upload,download,time(seconds),'sample-'+seconds);
}

// Authentication, real Branch/POP SQL, counts and all customer-derived filters.
queries=[];authCalls=[];
authOutage=true;principal=actor(100);
await assert.rejects(call(),error=>error instanceof Response&&error.status===503&&error.headers.get('Cache-Control')==='private, no-store'&&!error.headers.has('Location'));
assert.deepEqual(authCalls,[[false,true]],'Read-only monitoring must propagate store failure without touching idle activity');
assert.equal(queries.length,0,'Session outage must not reach customer queries');
authOutage=false;principal=null;
await assert.rejects(call(),error=>error instanceof Response&&error.status===302&&error.headers.get('Location')==='/login');
principal=actor(100,'staff',[]);
await assert.rejects(call(),error=>error instanceof Response&&error.status===403);
assert.equal(queries.length,0,'Deny before any customer read');
principal=actor(100);assert.equal((await call()).pageSize,50);assert.equal((await call("?limit=100")).pageSize,100);assert.equal((await call("?limit=invalid")).pageSize,50);
sqlite.exec("UPDATE customers SET customer_photo_key='customers/fixture/test-private-key' WHERE id=1; UPDATE customers SET customer_photo_key='invalid-test-private-key' WHERE id=2");
principal=actor(100,'staff',['customers.list']);const listOnlyPhoto=await call();assert.ok(listOnlyPhoto.clients.every(row=>!row.has_profile_photo));assert.ok(!JSON.stringify(listOnlyPhoto).includes('test-private-key'));
for(const [staff,expected] of [[100,[3,1]],[101,[4,3,1]],[200,[2]],[900,[]]]){
  principal=actor(staff);const data=await call();
  assert.deepEqual(plain(data.clients.map(row=>row.id)),expected);
  assert.ok(data.clients.every(row=>Number(row.has_profile_photo)===(row.id===1?1:0)));assert.ok(!JSON.stringify(data.clients).includes("test-private-key"));
  assert.equal(data.stats.total,expected.length);assert.equal(data.matching,expected.length);
  assert.equal(data.canViewAllocatedIp,false);
  assert.equal(data.canInternet,false);
  assert.equal(data.canViewBillingStatus,false);assert.equal(data.canPay,false);
  assert.ok(data.clients.every(row=>!('due' in row)&&!('received' in row)&&!('payment_status' in row)),'Network-only staff receive no financial fields');
  assert.ok(data.clients.every(row=>row.network.allocated_ip===null),'No saved IP in staff loader JSON');
  if(staff===100){
    assert.deepEqual(plain(data.options.servers),['North server']);
    assert.deepEqual(plain(data.options.zones.map(row=>row.name)),['North zone']);
    assert.deepEqual(plain(data.options.subZones.map(row=>row.name)),['North subzone']);
    assert.deepEqual(plain(data.options.boxes.map(row=>row.name)),['North box']);
    assert.ok(!JSON.stringify(data).includes('Foreign'),'No foreign filter metadata');
  }
}
principal=actor(100);
const scopedBase=await call();
for(const status of ['online','offline','unknown']){
 const filtered=await call('?status='+status);
 assert.equal(filtered.stats.total,scopedBase.stats.total);
 assert.equal(filtered.matching,scopedBase.stats[status]);
 assert.ok(filtered.clients.every(row=>[1,3].includes(row.id)&&row.live_status===status),'Actual scoped status filtering cannot expose foreign clients');
}
// Ordinary Monitoring must exclude both lifecycle and billing Left records,
// including a still-live session, without altering historical accounting.
const beforeLeftInvoices=plain(sqlite.prepare('SELECT * FROM invoices ORDER BY id').all());
const beforeLeftPayments=plain(sqlite.prepare('SELECT * FROM payments ORDER BY id').all());
try {
  sqlite.exec("UPDATE customers SET status=' Left ' WHERE id=1; UPDATE customers SET billing_status='LEFT' WHERE id=3");
  for(const who of [actor(100),actor(1,'admin',['*'])]){
    principal=who;
    for(const query of ['', '?view=network']){
      const data=await call(query);
      assert.ok(data.clients.every(row=>row.id!==1&&row.id!==3),'Both Left states excluded from Monitoring: '+query);
      if(who.staffId===100){
        assert.equal(data.stats.total,0);
        assert.equal(data.matching,0);
      }
    }
    assert.equal((await call('?q=FIX-1')).matching,0,'Search cannot reveal a Left customer');
    assert.equal((await call('?q=FIX-3')).matching,0,'Search cannot reveal billing Left');
  }
  assert.deepEqual(plain(sqlite.prepare('SELECT * FROM invoices ORDER BY id').all()),beforeLeftInvoices);
  assert.deepEqual(plain(sqlite.prepare('SELECT * FROM payments ORDER BY id').all()),beforeLeftPayments);
} finally {
  sqlite.exec("UPDATE customers SET status='active' WHERE id=1; UPDATE customers SET billing_status='active' WHERE id=3");
}
principal=actor(100);
assert.deepEqual(plain((await call()).clients.map(row=>row.id)),[3,1],'Restored customers reappear');
assert.equal((await call('?q=Foreign')).matching,0);
await assert.rejects(call('?olt=20'),error=>error.status===403);
principal=actor(100,'staff',['customers.view','network.olt.view']);
await assert.rejects(call('?olt=20'),error=>error.status===403);
assert.equal((await call('?olt=10')).matching,2);
assert.equal((await call('?server=Foreign+server')).stats.total,0);
assert.equal((await call('?zone=11')).matching,0);

// Actual financial queries use only this page and the same Branch/POP scope.
// Completed invoice-linked payments settle balances; pending/failed/rejected,
// mismatched customer links and archived/cancelled invoices cannot affect them.
const financeQueries=()=>queries.filter(query=>query.sql.includes('invoice_balances AS'));
for(const [permissions,readable,collectable] of [
 [['customers.view'],false,false],
 [['customers.view','payments.create'],false,false],
 [['customers.view','billing.view'],true,false],
 [['customers.view','billing.view','payments.create'],true,false],
 [['customers.view','payments.view'],true,false],
 [['customers.view','payments.view','payments.create'],true,true],
]){
 principal=actor(100,'staff',permissions);queries=[];const result=await call();
 assert.equal(result.canViewBillingStatus,readable,permissions.join(','));assert.equal(result.canPay,collectable,permissions.join(','));
 assert.equal(result.canViewPayments,permissions.includes('payments.view'));
 assert.ok(result.clients.every(c=>c.pending_collection_count===(result.canViewPayments?1:undefined)),'Authorized pending shortcut only, including partial payments');
 assert.equal(result.canViewExpiry,readable);
 assert.equal(result.canViewPaymentMetadata,readable&&permissions.includes('payments.view'));
 assert.equal(financeQueries().length,readable?1:0,'No financial query without read permission');
 if(readable){
  assert.deepEqual(plain(result.clients.map(({id,payment_status,due,received})=>({id,payment_status,due,received}))),[
   {id:3,payment_status:'unpaid',due:300,received:0},{id:1,payment_status:'partial',due:250,received:400},
  ]);
  assert.deepEqual(financeQueries()[0].args,[3,1,100],'Finance read is bounded to current page IDs and rechecks staff scope');
 }
 if(result.canViewPaymentMetadata){
  const receipt=result.clients.find(client=>client.id===1);
  assert.equal(receipt.payment_method,'nagad');assert.equal(receipt.last_payment,'2026-11-02','Latest eligible completed receipt excludes pending, failed, mismatched, archived and cancelled records');
  assert.equal(result.clients.find(client=>client.id===3).payment_method,null,'Pending receipts do not supply a method badge');
 }else assert.ok(result.clients.every(client=>!('payment_method' in client)&&!('last_payment' in client)),'No receipt metadata without payment read permission');
 if(!readable)assert.ok(result.clients.every(client=>!('expire_date' in client)),'Network-only JSON does not disclose new billing metadata');
}
principal=actor(101,'staff',['customers.view','payments.view','payments.remarks.edit']);
let financial=await call();assert.equal(financial.canEditPayment,true);
assert.equal(financial.clients.find(client=>client.id===4).payment_status,'paid');
assert.equal(financial.clients.find(client=>client.id===4).received,420);
principal=actor(200,'staff',['customers.view','billing.view']);financial=await call();
assert.deepEqual(plain(financial.clients.map(({id,due})=>({id,due}))),[{id:2,due:8800}]);
principal=actor(900,'staff',['customers.view','payments.view']);queries=[];
assert.equal((await call()).clients.length,0);assert.equal(financeQueries().length,0,'Empty scope never starts a broad financial read');
principal=actor(100,'staff',['customers.view','payments.view']);
sqlite.exec("UPDATE payments SET payment_status='completed' WHERE id=9");
financial=await call();assert.equal(financial.clients.find(client=>client.id===3).payment_status,'paid');
assert.equal(financial.clients.find(client=>client.id===3).due,0,'Approved completion changes the next loader response');
sqlite.exec("UPDATE invoices SET amount=.3 WHERE id=301; UPDATE payments SET amount=.1,discount_amount=.2 WHERE id=9");
financial=await call();assert.equal(financial.clients.find(client=>client.id===3).payment_status,'paid');
assert.equal(financial.clients.find(client=>client.id===3).due,0,'Currency cents avoid a false remaining fractional balance');
sqlite.exec("UPDATE invoices SET amount=300 WHERE id=301; UPDATE payments SET amount=300,discount_amount=0,payment_status='pending' WHERE id=9");

// Same saved list permissions and published resource grants as both source
// lists: knowing the monitoring URL cannot bypass either field policy.
const collector=()=>actor(100,'staff',['customers.view','payments.view','payments.create']);
for(const list of ['clients','billing'])for(const label of ['Due','Received','B.Status']){
 const items=plain(initialItems(list));items.find(item=>item.id==='c'+columnNames[list].indexOf(label)).permission='fixture.financial.read';
 sqlite.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run('staff_list_layout_v1:'+list,JSON.stringify({version:2,revision:1,items}));
 principal=collector();queries=[];financial=await call();
 assert.equal(financial.canViewBillingStatus,false,list+' '+label+' denied source permission');assert.equal(financial.canPay,false);
 assert.equal(financeQueries().length,0);assert.ok(financial.clients.every(row=>!('payment_status' in row)&&!('due' in row)&&!('received' in row)));
 principal.permissions.push('fixture.financial.read');assert.equal((await call()).canViewBillingStatus,true);
 sqlite.prepare('DELETE FROM settings WHERE key=?').run('staff_list_layout_v1:'+list);
}
for(const list of ['clients','billing']){
 const field='c'+columnNames[list].indexOf('Due'),resource=list+'.'+field;
 const tables=[{key:list,columns:[{key:field,label:{en:'Due',bn:'বকেয়া'},visible:true}]}];
 sqlite.prepare('INSERT OR REPLACE INTO erp_ui_revisions VALUES(1,?)').run(JSON.stringify({tables}));
 sqlite.exec('INSERT OR REPLACE INTO erp_ui_publication VALUES(1,1)');
 sqlite.prepare('INSERT INTO erp_ui_capabilities VALUES(?,?,?)').run(resource,'column','view');
 principal=collector();queries=[];financial=await call();
 assert.equal(financial.canViewBillingStatus,false,'Published '+resource+' grant enforced before enrichment');assert.equal(financeQueries().length,0);
 principal.permissions.push('ui.resource.column.'+resource+'.view');assert.equal((await call()).canPay,true);
 sqlite.exec('DELETE FROM erp_ui_publication; DELETE FROM erp_ui_capabilities;');
 const items=plain(initialItems(list));items.find(item=>item.id==='receive').enabled=false;
 sqlite.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run('staff_list_layout_v1:'+list,JSON.stringify({version:2,revision:1,items}));
 principal=collector();financial=await call();assert.equal(financial.canViewBillingStatus,true);assert.equal(financial.canPay,false,'Disabled source receive action remains disabled');
 sqlite.prepare('DELETE FROM settings WHERE key=?').run('staff_list_layout_v1:'+list);
}
for(const list of ['clients','billing'])for(const label of ['Expire Date','Payment Date',...(list==='clients'?['R.Days']:[])]){
 const items=plain(initialItems(list));items.find(item=>item.id==='c'+columnNames[list].indexOf(label)).permission='fixture.metadata.read';
 sqlite.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run('staff_list_layout_v1:'+list,JSON.stringify({version:2,revision:1,items}));
 principal=collector();queries=[];const result=await call();
 assert.equal(result.canViewBillingStatus,true,'A denied metadata field does not conceal authorized balances');
 if(label==='Payment Date'){
  assert.equal(result.canViewPaymentMetadata,false);assert.ok(result.clients.every(client=>!('payment_method' in client)&&!('last_payment' in client)));
  assert.equal(queries.filter(query=>query.sql.includes('receipt_rank')).length,0,'Denied metadata is not queried');
 }else{assert.equal(result.canViewExpiry,false);assert.ok(result.clients.every(client=>!('expire_date' in client)));}
 sqlite.prepare('DELETE FROM settings WHERE key=?').run('staff_list_layout_v1:'+list);
 const field='c'+columnNames[list].indexOf(label),resource=list+'.'+field;
 sqlite.prepare('INSERT OR REPLACE INTO erp_ui_revisions VALUES(1,?)').run(JSON.stringify({tables:[{key:list,columns:[{key:field,label:{en:label,bn:label},visible:true}]}]}));
 sqlite.exec('INSERT OR REPLACE INTO erp_ui_publication VALUES(1,1)');
 sqlite.prepare('INSERT INTO erp_ui_capabilities VALUES(?,?,?)').run(resource,'column','view');
 const published=await call();assert.equal(label==='Payment Date'?published.canViewPaymentMetadata:published.canViewExpiry,false,'Published metadata resource grant also applies');
 sqlite.exec('DELETE FROM erp_ui_publication; DELETE FROM erp_ui_capabilities;');
}
for(const list of ['clients','billing'])for(const label of ['Server','M.Status / Last Seen']){
 const items=plain(initialItems(list));items.find(item=>item.id==='c'+columnNames[list].indexOf(label)).permission='fixture.network.read';
 sqlite.prepare('INSERT OR REPLACE INTO settings VALUES(?,?)').run('staff_list_layout_v1:'+list,JSON.stringify({version:2,revision:1,items}));
 principal=actor(100,'staff',['customers.view','network.nms.view']);
 const denied=await call();assert.equal(denied.canNetworkDetails,false);
 assert.ok(!denied.actionView.items.some(item=>item.id==='laser'),'The shared laser action cannot bypass either source layout');
 principal.permissions.push('fixture.network.read');assert.equal((await call()).canNetworkDetails,true);
 sqlite.prepare('DELETE FROM settings WHERE key=?').run('staff_list_layout_v1:'+list);
}
principal=collector();failedQuery='invoice_balances AS';
await assert.rejects(call(),/Private fixture database failure/,'Financial failure never fabricates No invoice or zero due');
principal=actor(100);assert.equal((await call()).canViewBillingStatus,false,'Network-only monitoring never depends on ledger availability');failedQuery='';

for(const permissions of [['customers.view','customers.update'],['customers.view','network.mikrotik.manage'],['customers.view','customers.update','network.mikrotik.manage']]){
 principal=actor(100,'staff',permissions);
 assert.equal((await call()).canInternet,permissions.length===3,'Both customer update and MikroTik management are required');
}

// Same username on two routers is valid, but every observed address stays with
// the current customer+router+username. Saved allocations never masquerade live.
clearAccounting();
const good=session();sample(good,-90,1_000_000,2_000_000);sample(good,-30,1_750_000,3_500_000);
session(2,{router:201,username:'shared',ip:'198.51.100.77'});
session(3);
let data=await read([1,2,3]);
assert.equal(data.observations.get(1).live_pppoe_ip,'192.0.2.1');
assert.equal(data.observations.get(2).live_pppoe_ip,'198.51.100.77');
assert.equal(data.observations.get(3).live_pppoe_ip,'192.0.2.3','NULL router inherits current package mapping');
assert.equal(data.observations.get(1).allocated_ip,'192.0.2.99');
assert.equal(data.observations.get(1).upload_bps,100_000);
assert.equal(data.observations.get(1).download_bps,200_000);
data=await read([1,2],false);
assert.equal(data.observations.get(2).live_pppoe_ip,null,'Recheck scope even with a foreign ID supplied internally');
assert.equal(data.observations.get(1).allocated_ip,null);
// Search uses the same current-session identity as the display, across all
// pages; MAC is the PPPoE caller ID, not a guessed ONU or router port.
sqlite.prepare("UPDATE network_pppoe_sessions SET caller_id=? WHERE customer_id=1").run('AA-BB-CC-DD-EE-FF');
sqlite.prepare("UPDATE network_pppoe_sessions SET caller_id=? WHERE customer_id=2").run('AA:BB:CC:DD:EE:FF');
const q=value=>'?view=network&q='+encodeURIComponent(value);
const searchIds=async value=>plain((await call(q(value))).clients.map(row=>row.id));
principal=actor(100,'staff',['customers.view','network.nms.view']);
assert.deepEqual(await searchIds('192.0.2.1'),[1]);
assert.deepEqual(await searchIds('aa:bb:cc:dd:ee:ff'),[1]);
assert.deepEqual(await searchIds('aabbccddeeff'),[1]);
assert.equal((await call(q('aabbccddeeff'))).clients[0].network.live_pppoe_mac,'AA:BB:CC:DD:EE:FF');
assert.ok((await call()).clients.every(row=>!('live_pppoe_mac' in row.network)),'Standard view does not disclose the optional caller MAC');
assert.deepEqual(await searchIds('198.51.100.77'),[],'Foreign live IP is not searchable');
assert.deepEqual(await searchIds('192.0.2.99'),[],'Saved allocation is not a live search result');
assert.deepEqual(await searchIds('192.0.2'),[],'No partial IP scan');
principal=actor(200,'staff',['customers.view','network.nms.view']);
assert.deepEqual(await searchIds('AA-BB-CC-DD-EE-FF'),[2],'Same MAC on different routers stays in staff scope');
principal=actor(100);
assert.ok((await call('?view=network')).clients.every(row=>!('live_pppoe_mac' in row.network)),'Unprivileged compact loader cannot disclose caller MAC');
queries=[];assert.deepEqual(await searchIds('192.0.2.1'),[]);
assert.deepEqual(await searchIds('AA:BB:CC:DD:EE:FF'),[]);
assert.ok(queries.every(query=>!query.sql.includes('WHERE lower(trim(remote_ip))')&&!query.sql.includes("WHERE replace(replace(replace(upper(trim(caller_id))")),'Denied search does not query address candidates');
principal=actor(100,'staff',['customers.view','network.nms.view']);
sqlite.prepare('UPDATE network_pppoe_sessions SET last_seen_at=? WHERE customer_id=1').run(time(-301));
assert.deepEqual(await searchIds('192.0.2.1'),[],'Stale IP is not searchable');
assert.deepEqual(await searchIds('AA:BB:CC:DD:EE:FF'),[],'Stale MAC is not searchable');
assert.ok((await call('?view=network&q=shared')).clients.every(row=>!('live_pppoe_mac' in row.network)),'Stale MAC is not disclosed');
sqlite.prepare('UPDATE network_pppoe_sessions SET last_seen_at=? WHERE customer_id=1').run(time(-30));
const ambiguous=session(1,{id:'ambiguous-search',ip:'192.0.2.44',seen:time(-35)});
assert.deepEqual(await searchIds('192.0.2.1'),[],'Ambiguous current sessions are not searched');
sqlite.prepare('DELETE FROM network_pppoe_sessions WHERE id=?').run(ambiguous.rowId);
sqlite.prepare("UPDATE customer_connection_state SET connection_status='offline',last_checked_at=? WHERE customer_id=1").run(time(-10));
assert.deepEqual(await searchIds('192.0.2.1'),[],'Newer offline evidence overrides search');
sqlite.prepare("UPDATE customer_connection_state SET connection_status='online',last_checked_at=? WHERE customer_id=1").run(time(-5));
failedQuery='WHERE lower(trim(remote_ip))';let degradedSearch=await call(q('192.0.2.1'));failedQuery='';
assert.equal(degradedSearch.networkSearchUnavailable,true);
assert.equal(degradedSearch.matching,0);
assert.deepEqual(await searchIds('shared'),[1],'Existing PPPoE text search remains intact');
principal=actor(1,'admin',['*']);
routeData=await call();
const previewData=routeData;

for(const [name,options] of [
  ['wrong router',{router:201}],['renamed username',{username:'old-name'}],
  ['stale session',{seen:time(-301)}],['future session',{seen:time(60)}],
  ['closed session',{status:'closed',ended:time(-20)}],
]){
  clearAccounting();session(1,options);const row=(await read()).observations.get(1);
  assert.equal(row.live_pppoe_ip,null,name);assert.equal(row.upload_bps,null,name);
}
clearAccounting();session();session(1,{id:'second-session',ip:'192.0.2.2',seen:time(-25)});
sqlite.prepare('UPDATE customer_connection_state SET last_session_id=NULL WHERE customer_id=1').run();
assert.equal((await read()).observations.get(1).ip_state,'ambiguous');
sqlite.prepare("UPDATE customer_connection_state SET last_session_id='session-1' WHERE customer_id=1").run();
clearAccounting();session();
sqlite.prepare("UPDATE customer_connection_state SET connection_status='offline',last_checked_at=? WHERE customer_id=1").run(time(-10));
assert.equal((await read()).observations.get(1).live_pppoe_ip,null,'Newer verified offline beats older active accounting');
sqlite.prepare("UPDATE customer_connection_state SET connection_status='online',last_session_id='different-session' WHERE customer_id=1").run();
assert.equal((await read()).observations.get(1).live_pppoe_ip,null,'Newer PPP session ID invalidates old IP');
sqlite.prepare("UPDATE customer_connection_state SET last_session_id='session-1' WHERE customer_id=1").run();
sqlite.prepare('UPDATE customers SET mikrotik_router_id=20 WHERE id=1').run();
assert.equal((await read()).observations.get(1).live_pppoe_ip,null,'Reassignment hides historical router address');
sqlite.prepare('UPDATE customers SET mikrotik_router_id=10 WHERE id=1').run();
customer(8,{username:' SHARED '});
assert.equal((await read()).observations.get(1).live_pppoe_ip,null,'Ambiguous customer identity on one router is withheld');
sqlite.prepare('UPDATE customers SET archived_at=? WHERE id=8').run(time(-1));
sqlite.prepare('UPDATE customers SET mikrotik_router_id=0 WHERE id=3').run();
assert.equal((await read([3])).observations.get(3).live_pppoe_ip,null,'Explicit zero router does not inherit a package');
sqlite.prepare('UPDATE customers SET mikrotik_router_id=NULL WHERE id=3').run();

// Rates use actual elapsed time in the same session. Unknown is never zero.
for(const [name,configure] of [
  ['first sample',s=>sample(s,-30,1000,2000)],
  ['counter reset',s=>{sample(s,-90,2000,3000);sample(s,-30,1000,2000);}],
  ['future timestamp',s=>{sample(s,-30,1000,2000);sample(s,30,2000,3000);}],
  ['foreign session',s=>{sample(s,-90,1000,2000,{id:'another'});sample(s,-30,2000,3000);}],
  ['wrong username',s=>{sample(s,-90,1000,2000,{username:'other'});sample(s,-30,2000,3000);}],
  ['previous counter predates this session',s=>{sample(s,-90,1000,2000);sample(s,-30,2000,3000);sqlite.prepare('UPDATE network_pppoe_sessions SET started_at=? WHERE id=?').run(time(-60),s.rowId);}],
  ['sample gap too long',s=>{sample(s,-300,1000,2000);sample(s,-30,2000,3000);}],
]){
  clearAccounting();const s=session();configure(s);const row=(await read()).observations.get(1);
  assert.equal(row.upload_bps,null,name);assert.equal(row.download_bps,null,name);
}
clearAccounting();const zero=session();sample(zero,-90,1000,2000);sample(zero,-30,1000,2000);
assert.equal((await read()).observations.get(1).upload_bps,0,'Two equal valid counters establish a measured zero');

// Optional schema/telemetry failures leave the existing authorized roster usable.
principal=actor(100);
failedQuery='network_pppoe_sessions';data=await call();
assert.equal(data.stats.total,2);assert.equal(data.availability.sessions,false);
assert.ok(data.clients.every(row=>row.network.live_pppoe_ip===null));
assert.ok(!JSON.stringify(data).includes('Private fixture'));
failedQuery='network_pppoe_usage_samples';data=await call();
assert.equal(data.clients.find(row=>row.id===1).network.live_pppoe_ip,'192.0.2.1');
assert.equal(data.availability.usage,false);
failedQuery='ip_address_allocations';principal=actor(1,'admin',['*']);data=await call();
assert.equal(data.availability.allocations,false);assert.ok(data.clients.length>0);
failedQuery='';
sqlite.prepare('UPDATE customer_connection_state SET last_checked_at=? WHERE customer_id=1').run(time(60));
assert.equal((await call()).clients.find(row=>row.id===1).live_status,'unknown','Future presence is not verified online');
sqlite.prepare('UPDATE customer_connection_state SET last_checked_at=? WHERE customer_id=1').run(time(-5));

// Actual bilingual page renders and explicit per-client existing monitoring link.
routeData=previewData;
let preview='';
for(const language of ['en','bn']){
  effects=[];
  const html=renderToStaticMarkup(React.createElement(UiLanguageContext.Provider,{value:language},React.createElement(route.default)));
  assert.ok(html.includes(language==='en'?'Live PPPoE IP':'লাইভ PPPoE IP'));
  assert.ok(html.includes(language==='en'?'Saved allocation, not live IP':'সংরক্ষিত বরাদ্দ, লাইভ IP নয়'));
  assert.ok(html.includes('192.0.2.1')&&html.includes('192.0.2.99'));
  assert.ok(html.includes('href="/customers/1?tab=monitoring#customer-profile-monitoring"'));
  assert.ok(html.includes('data-erp-style="item:client-monitoring-results"'));
  if(language==='en')preview=html;
}
// Responsive presentation keeps identity, presence and measured rates together.
// CSS media contracts are checked here; this is SSR coverage, not a browser render.
const renderPage=()=>renderToStaticMarkup(React.createElement(UiLanguageContext.Provider,{value:'en'},React.createElement(route.default)));
const pageHtml=renderPage();
const responsiveRows=pageHtml.match(/<tr data-client-id="[^"]+"[\s\S]*?<\/tr>/g)||[];
assert.equal(responsiveRows.length,previewData.clients.length,'One mounted row per customer across viewport sizes');
const headers=pageHtml.match(/<thead>[\s\S]*?<\/thead>/)[0];
assert.equal((headers.match(/<th\b/g)||[]).length,26,'Monitoring uses the seventeen ledger fields plus the nine authorized action/detail cells in SSR');

assert.deepEqual([...headers.matchAll(/data-ledger-key="([^"]+)"/g)].map(m=>m[1]),["code","username","name","phone","zone","clientType","connectionType","package","speed","expire","monthly","received","vat","due","advance","paymentDate","server"]);
assert.deepEqual([...headers.matchAll(/data-roster-group="([^"]+)"/g)].map(match=>match[1]),['identity','contact','package','payment','network','control','status','actions']);
for(const client of previewData.clients){
  const row=responsiveRows.find(html=>html.includes('data-client-id="'+client.id+'"'));
  // BEGIN owner-freeze: monitoring-shared-control-test
  assert.ok(row.includes('class="ocm-identity"')&&row.includes('class="connection-actual-status connection-status-badge connection-status-line"'),'Identity and the shared combined status remain in the same responsive row');
  assert.match(row,/class="connection-pill"/,'Monitoring uses the same Client/Billing white-knob pill');
  assert.doesNotMatch(row,/connection-sync-details|connection-list-pending/,'Monitoring does not restore routine captions under the shared control');
  const glyph=client.live_status==='online'?'●':'○';
  assert.ok(row.includes('<span aria-hidden="true">'+glyph+'</span>'),'Verified online uses a filled dot; unavailable fixture evidence uses a hollow dot');
  // END owner-freeze: monitoring-shared-control-test
  const controlCell=row.match(/<td[^>]*data-roster-group="control"[\s\S]*?<\/td>/)[0];
  assert.equal((row.match(/data-connection-status=/g)||[]).length,1,'Each row renders one connection status across all columns');
  assert.equal((controlCell.match(/data-connection-status=/g)||[]).length,1,'The sole status belongs beneath the ON/OFF control');
  assert.ok(controlCell.indexOf('class="connection-pill"')<controlCell.indexOf('data-connection-status='),'Combined status follows the pill');
  assert.doesNotMatch(row,/<dt>(?:Online duration|Offline duration|Duration|Last Seen)<\/dt>/,'Details do not repeat the connection duration');
  assert.ok(row.includes('data-roster-group="package"')&&row.includes('Live PPPoE IP'),'Current network data stays in the responsive row');
  assert.equal((row.match(/class="ocm-rate"/g)||[]).length,1,'Download and upload share one compact row');
  assert.ok(row.includes('title="Download"')&&row.includes('title="Upload"')&&row.includes('class="ocm-traffic-meta"'),'Both named rate directions, freshness and graph remain available');
  assert.ok(row.includes('href="/customers/'+client.id+'?tab=monitoring#customer-profile-monitoring"'),'Existing profile monitoring entry point');
  assert.ok(row.includes('class="ocm-details"'),'Secondary fields remain available');
  const networkCell=row.match(/<td[^>]*data-roster-group="network"[\s\S]*?<\/td>/)[0];
  const actionsCell=row.match(/<td[^>]*data-roster-group="actions"[\s\S]*?<\/td>/)[0];
  assert.ok(networkCell.includes('class="ocm-details"')&&networkCell.includes('client-monitoring-profile'),'Original Monitoring deep link and diagnostics move into Network Details');
  assert.ok(!actionsCell.includes('class="ocm-details"')&&!actionsCell.includes('ocm-monitor-link'),'Action cell no longer uses the legacy standalone links');
  assert.deepEqual([...actionsCell.matchAll(/data-roster-action="([^"]+)"/g)].map(match=>match[1]),['profile','extend-date','message','package-scheduler','status-scheduler','history','laser','edit'],'Actual shared action renderer supplies exactly the reference eight entries');
  assert.equal((row.match(/role="switch"/g)||[]).length,1,'One permission-gated Internet switch per customer');
  assert.equal((row.match(/class="billing-status-action"/g)||[]).length,1,'One shared Paid/Due/Partial action beside the existing switch');
  assert.ok(row.includes('billing-status-button '+client.payment_status),'Real ledger status controls the shared button');
  const statusCell=row.match(/<td[^>]*data-roster-group="status"[\s\S]*?<\/td>/)[0];
  assert.ok(statusCell.includes('class="billing-status-action"'),'The payment button stays in its dedicated action column');
  assert.doesNotMatch(statusCell,/data-connection-status=|billing-status-meta|billing-status-subtext/,'Payment actions do not repeat the connection label or receipt/expiry subtext');
  if(client.payment_status==='unpaid'||client.payment_status==='partial')assert.doesNotMatch(statusCell,/<small\b|class="ocm-payment-date"|class="ocm-expiry /,'Due/Pay buttons have no initial receipt, expiry or extra date caption');
  assert.ok(!row.includes('Receive Bill'),'No duplicate receive button');
}
assert.ok(responsiveRows.find(row=>row.includes('data-client-id="3"')).includes('Due ৳ 300'),'Pending payment remains Due in the actual SSR');
assert.ok(responsiveRows.find(row=>row.includes('data-client-id="1"')).includes('Partial ৳ 250'),'Completed collection and discount reduce the rendered due');
assert.ok(responsiveRows.find(row=>row.includes('data-client-id="4"')).includes('✓ Paid'),'Approved settlement renders the shared Paid menu');
assert.ok(responsiveRows.find(row=>row.includes('data-client-id="5"')).includes('No invoice'),'Missing bill stays distinct from Paid');
assert.ok(responsiveRows.find(row=>row.includes('data-client-id="1"')).includes('data-payment-method="nagad"'),'Payment group uses only the actual completed receipt method');
assert.ok(responsiveRows.find(row=>row.includes('data-client-id="3"')).includes('class="ocm-expiry expired" title="2000-01-01"'),'Expiry data comes from the permitted customer field');
assert.ok(!pageHtml.includes('ocm-cards'),'No hidden duplicate mobile markup');
const rosterCss=fs.readFileSync('app/styles/client-roster.css','utf8');
assert.match(rosterCss,/@media\(max-width:1200px\)/,'Card layout starts before desktop controls become cramped');
assert.match(rosterCss,/\.client-roster-table tbody>tr\{[^}]*display:grid/,'One table becomes cards at phone width');
assert.match(pageHtml,/@media\(max-width:600px\)[\s\S]*?\.ocm-stats\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
assert.match(pageHtml,/<details class="ocm-advanced">/,'Advanced filters initially collapsed');
assert.match(pageHtml,/<details class="ocm-source"[^>]*><summary>/,'Technical data notes initially collapsed');
assert.ok(pageHtml.indexOf('name="q"')<pageHtml.indexOf('class="ocm-advanced"'),'Search comes before advanced filters');
function assertStatusControls(html,data,compact=false){
 const cards=Array.from(html.matchAll(/<a\b[^>]*class="ocm-stat roster-kpi"[^>]*>[\s\S]*?<\/a>/g),match=>match[0]);
 assert.equal(cards.length,4,'Exactly four primary status links');
 const choices=[['all','',data.stats.total],['online','online',data.stats.online],['offline','offline',data.stats.offline],['unknown','unknown',data.stats.unknown]];
 for(let i=0;i<choices.length;i++){
  const [name,status,count]=choices[i],card=cards[i];
  assert.ok(card.includes('data-status="'+name+'"')&&card.includes('<strong>'+Number(count).toLocaleString('en-BD')+'</strong>'));
  const href=new URL(card.match(/href="([^"]+)"/)[1].replaceAll('&amp;','&'),'https://fixture.invalid');
  assert.equal(href.pathname,'/network/online-clients');assert.equal(href.searchParams.get('status')||'',status);
  assert.equal(href.searchParams.get('page'),'1');
  for(const [key,value] of Object.entries(data.f))if(key!=='status'&&value)assert.equal(href.searchParams.get(key),String(value));
  assert.equal(card.includes('aria-current="page"'),data.f.status===status);
 }
 assert.doesNotMatch(html,/<nav[^>]*class="[^"]*ocm-tabs/,'No duplicate quick status navigation');
 const statusSelects=Array.from(html.matchAll(/<select\b[^>]*name="status"[^>]*>[\s\S]*?<\/select>/g),m=>m[0]);
 assert.equal(statusSelects.length,1,'One native status selection fallback');
 for(const [,value] of choices)assert.ok(statusSelects[0].includes('value="'+value+'"'));
 assert.ok(new RegExp('<option[^>]*value="'+data.f.status+'"[^>]*selected=""').test(statusSelects[0]),'Selected status retained');
 const statusPosition=html.indexOf('name="status"'),advanced=html.indexOf('class="ocm-advanced"');
 assert.equal(statusPosition<advanced,compact,'Network compact retains primary control; standard view has advanced fallback');
}
assertStatusControls(pageHtml,previewData);
assert.ok(!pageHtml.includes('min-width:1450px'),'Old oversized roster table removed');
assert.ok(!pageHtml.includes('portal.jupiterbd.net'),'No unrelated implementation details in the workflow');

// Selected secondary filters remain visible, individually removable and retained
// when selecting a status tile or moving to another results page.
routeData={...previewData,f:{...previewData.f,q:'shared',server:'North server',zone:'1',status:'online'}};
const filtered=renderPage();
assertStatusControls(filtered,routeData);
assert.ok(filtered.includes('<details class="ocm-advanced">'),'Applied filters remain compact until the user opens their settings');
assert.ok(filtered.indexOf('name="server"')<filtered.indexOf('class="ocm-advanced"')&&filtered.indexOf('name="zone"')<filtered.indexOf('class="ocm-advanced"'),'Server and zone move to the primary toolbar');
assert.ok(filtered.includes('class="ocm-active-filters"'));
assert.ok(filtered.includes('href="/network/online-clients?q=shared&amp;server=North+server&amp;zone=1&amp;status=offline&amp;page=1"'));
assert.ok(filtered.includes('href="/network/online-clients?q=shared&amp;status=online&amp;zone=1"'),'Remove server filter preserves query and status');
assert.ok(filtered.includes('href="/network/online-clients?q=shared&amp;server=North+server&amp;status=online"'),'Remove zone filter preserves other filters');
for(const key of ['q','status','server','zone','protocol','sub_zone','box','connection_type','olt'])assert.equal((filtered.match(new RegExp('name="'+key+'"','g'))||[]).length,1,'One retained form value for '+key);

// No saved allocations/OLT metadata are reintroduced through either layout when
// permission is absent, including data passed by a stale browser loader cache.
routeData={...previewData,canViewAllocatedIp:false,canOlt:false,canAccounting:false,canInternet:false,canNetworkDetails:false,canViewBillingStatus:false,canPay:false,canViewPayments:false,canEditPayment:false};
const restricted=renderPage();
assertStatusControls(restricted,routeData);
assert.ok(!restricted.includes('192.0.2.99'));
assert.ok(!restricted.includes('data-erp-style="item:client-saved-ip"'));
assert.ok(!restricted.includes('North OLT')&&!restricted.includes('name="olt"'));
assert.ok(!restricted.includes('href="/network/accounting"'));
assert.ok(!restricted.includes('role="switch"'),'Read-only staff never mount Internet command controls');
for(const row of restricted.match(/<tr data-client-id="[^"]+"[\s\S]*?<\/tr>/g)||[]){
  const cell=row.match(/<td[^>]*data-roster-group="control"[\s\S]*?<\/td>/)[0];
  assert.equal((row.match(/data-connection-status=/g)||[]).length,1,'Read-only view has one status per customer');
  assert.equal((cell.match(/data-connection-status=/g)||[]).length,1,'Read-only fallback stays in the control column');
  assert.doesNotMatch(cell,/role="switch"|<button\b/,'Read-only summary cannot introduce a command control');
}
assert.ok(!restricted.includes('class="billing-status-action"')&&!restricted.includes('Due ৳')&&!restricted.includes('Partial ৳'),'Financial visibility guard suppresses stale loader values too');
assert.ok(!restricted.includes('class="ocm-expiry ')&&!restricted.includes('data-payment-method='),'Hidden financial group never reintroduces receipt or expiry metadata');
routeData={...previewData,canViewExpiry:false,canViewPaymentMetadata:false};
const hiddenMetadata=renderPage();
assert.ok(!hiddenMetadata.includes('class="ocm-expiry ')&&!hiddenMetadata.includes('data-payment-method='),'Individual metadata gates also protect stale browser loader fields');
assert.ok(hiddenMetadata.includes('Partial ৳ 250'),'Authorized balances remain available when metadata is denied');
routeData={...previewData,canPay:false,canViewPayments:false,canEditPayment:false};
const billingOnly=renderPage(),dueOnly=billingOnly.match(/<tr data-client-id="3"[\s\S]*?<\/tr>/)[0];
assert.match(dueOnly,/Due ৳/,'The scoped balance remains readable');
assert.doesNotMatch(billingOnly,/class="billing-status-button|data-menu-key="receive-bill"|data-menu-key="collect-payment-advance"/,'Billing read access hides every collection control');
assert.ok(!billingOnly.includes('Payment History')&&!billingOnly.includes('Edit Payment Notes'),'Payment menu entries require payment read access');

// Unknown rates stay dashes while a real measured zero is visible in both layouts.
const example=plain(previewData.clients.find(client=>client.id===1));
routeData={...previewData,clients:[{...example,network:{...example.network,download_bps:0,upload_bps:0}}]};
const measuredZero=renderPage();
assert.equal((measuredZero.match(/0 Mbps/g)||[]).length,2,'Both measured zero rates appear once in the shared responsive layout');
routeData={...previewData,clients:[{...example,network:{...example.network,live_pppoe_ip:null,download_bps:null,upload_bps:null,rate_sampled_at:null,ip_state:'stale',ip_checked_at:'2026-11-15 00:00:00'}}]};
const stale=renderPage(),staleCard=stale.match(/<tr data-client-id="[^"]+"[\s\S]*?<\/tr>/)[0];
assert.ok(!staleCard.includes('0 Mbps')&&staleCard.includes('>—</strong>'));
assert.ok(staleCard.includes('Traffic sample is old')&&staleCard.includes('15 Nov'));
routeData={...previewData,clients:[],matching:0};
const empty=renderPage();
assert.ok(empty.includes('class="ocm-empty">No matching clients.</p>'));
assert.ok(!empty.includes('<table')&&!empty.includes('<article'),'Empty state does not require sideways scrolling');
routeData=previewData;

// Mount the real shared refresh effect independently of child control effects.
effects=[];refreshEffects=[];renderPage();
const cleanup=refreshEffects.map(effect=>effect()).find(result=>typeof result==='function');
assert.equal(typeof cleanup,'function');assert.equal(listeners.has('visibilitychange'),true);
assert.deepEqual([...timers.values()].map(timer=>timer.ms),[30_000]);
const flush=async()=>{for(let n=0;n<10;n++){await new Promise(setImmediate);const due=[...timers].filter(([,timer])=>timer.due<=clockOffset);if(!due.length)break;for(const [id,timer] of due){if(timers.delete(id))timer.fn();}}};
const tick=async()=>{clockOffset+=30_000;await flush();};
const visibility=async(value)=>{document.visibilityState=value;listeners.get('visibilitychange')();await flush();};
await visibility('hidden');assert.equal(timers.size,0);await tick();assert.equal(refreshes,0);
navigation.state='loading';await visibility('visible');await tick();assert.equal(refreshes,0);
navigation.state='idle';revalidator.state='loading';await tick();assert.equal(refreshes,0);
revalidator.state='idle';openMenu=true;await tick();assert.equal(refreshes,0,'Do not refresh during row/column menu interaction');
openMenu=false;await tick();assert.equal(refreshes,1);
await tick();assert.equal(refreshes,1,'Do not overlap a pending refresh');
resolveRefresh();await flush();await tick();assert.equal(refreshes,2);
resolveRefresh();await flush();await visibility('visible');assert.equal(refreshes,2,'Repeated visibility event does not trigger a duplicate refresh inside the interval');
await visibility('hidden');await visibility('visible');assert.equal(refreshes,3,'A real foreground transition refreshes once');
await visibility('visible');assert.equal(refreshes,3);resolveRefresh();await flush();
const staleCallback=[...timers.values()][0]?.fn;assert.equal(typeof staleCallback,'function');
cleanup();assert.equal(timers.size,0);assert.equal(listeners.size,0);
staleCallback();await tick();assert.equal(refreshes,3,'No refresh after unmount');
clockOffset=0;

// Full 100-row page plus authorized OLT mapping stays below D1 bind limits.
for(let id=100;id<205;id++)customer(id);
principal=actor(1,'admin',['*']);const defaultPage=await call();assert.equal(defaultPage.clients.length,50);assert.equal(defaultPage.pageSize,50);assert.equal(defaultPage.totalPages,Math.ceil(defaultPage.stats.total/50));
data=await call("?limit=100");assert.equal(data.clients.length,100);assert.equal(data.totalPages,2);
assert.equal((await call("?limit=100&page=2")).clients.length,data.stats.total-100);
assert.ok(queries.every(query=>query.args.length<=100));
// The click-open summary branch must deny before any broad NMS query and return
// only the one customer's uniquely verified ONU plus same-session measurements.
const nms=load('app/routes/api.nms.tsx');
sqlite.exec(`CREATE TABLE scope_hardware_permissions(scope TEXT PRIMARY KEY,grants_json TEXT NOT NULL);
 ALTER TABLE network_devices ADD COLUMN status TEXT;
 CREATE TABLE network_device_router_links(device_id INTEGER,router_id INTEGER,removed_at TEXT);
 CREATE TABLE network_ingest_device_map(device_id INTEGER,router_id INTEGER);
 INSERT INTO network_device_router_links VALUES(10,10,NULL);
 CREATE TABLE nms_olt_onus(id INTEGER PRIMARY KEY,olt_device_id INTEGER,pon_port_key TEXT,onu_key TEXT,serial_number TEXT,learned_mac TEXT,distance_m REAL,rx_power_dbm REAL,tx_power_dbm REAL,status TEXT,last_seen_at TEXT);
 CREATE TABLE nms_onu_pppoe_mappings(onu_id INTEGER PRIMARY KEY,customer_id INTEGER,pppoe_username TEXT,caller_id_mac TEXT,confidence TEXT);
 INSERT INTO nms_olt_onus VALUES(1,10,'1/1','1','SERIAL-ONE','AA:BB:CC:DD:EE:FF',1200,-18.4,2.1,'online',NULL);
 INSERT INTO nms_onu_pppoe_mappings VALUES(1,1,'shared','AA-BB-CC-DD-EE-FF','auto_mac');`);
sqlite.prepare('UPDATE nms_olt_onus SET last_seen_at=?').run(time(-5));
const summaryRequest=(id='1')=>nms.loader({context:{cloudflare:{env:{DB:db}}},request:new Request('https://erp.example.invalid/api/nms?view=customer&customer_id='+id)});
queries=[];principal=null;assert.equal((await summaryRequest()).status,401);
principal=actor(100,'staff',['customers.view']);assert.equal((await summaryRequest()).status,403);
principal=actor(100,'staff',['network.nms.view']);assert.equal((await summaryRequest()).status,403);assert.equal(queries.length,0);
principal=actor(100,'staff',['customers.view','network.nms.view']);
for(const id of ['0','-1','1.2','bad'])assert.equal((await summaryRequest(id)).status,400);
queries=[];assert.equal((await summaryRequest('2')).status,404);assert.ok(queries.every(q=>!q.sql.includes('nms_olt_onus')),'Foreign customer denied before optical reads');
clearAccounting();const tracked=session();sample(tracked,-150,0,0);sample(tracked,-90,1000,2000);sample(tracked,-30,2000,4000);
let details=await (await summaryRequest()).json();
assert.equal(details.customer_id,1);assert.equal(details.optical_state,'fresh');
assert.equal(details.optical.olt_name,'North OLT');assert.equal(details.optical.rx_power_dbm,-18.4);assert.equal(details.optical.distance_m,1200);
assert.equal(details.traffic.history.length,2);assert.ok(details.traffic.history.every(p=>p.download_bps>0));
for(const key of ['devices','agents','onus','alerts','interfaces','allocated_ip'])assert.ok(!(key in details),'No broad network payload: '+key);
sqlite.prepare('UPDATE nms_olt_onus SET last_seen_at=?').run(time(-301));
assert.equal((await (await summaryRequest()).json()).optical_state,'stale');
sqlite.prepare('UPDATE nms_olt_onus SET last_seen_at=?').run(new Date(Date.now()+30_000).toISOString());
assert.equal((await (await summaryRequest()).json()).optical_state,'unknown');
sqlite.prepare('UPDATE nms_olt_onus SET last_seen_at=?').run(time(-5));
sqlite.exec("UPDATE nms_olt_onus SET olt_device_id=20");details=await (await summaryRequest()).json();
assert.equal(details.optical_state,'unverified');assert.equal(details.optical,null);assert.ok(!JSON.stringify(details).includes('Foreign'));
sqlite.exec("UPDATE nms_olt_onus SET olt_device_id=10; UPDATE nms_onu_pppoe_mappings SET caller_id_mac='AA:AA:AA:AA:AA:AA'");
assert.equal((await (await summaryRequest()).json()).optical,null,'Changed ONU MAC invalidates an old automatic mapping');
sqlite.exec("UPDATE nms_onu_pppoe_mappings SET caller_id_mac='AA-BB-CC-DD-EE-FF',pppoe_username='old-name'");
assert.equal((await (await summaryRequest()).json()).optical,null,'Renamed PPPoE identity invalidates mapping');
sqlite.exec("UPDATE nms_onu_pppoe_mappings SET pppoe_username='shared'; UPDATE network_device_router_links SET removed_at=CURRENT_TIMESTAMP");
assert.equal((await (await summaryRequest()).json()).optical,null,'Removed router/OLT link invalidates automatic mapping');
sqlite.exec("UPDATE network_device_router_links SET removed_at=NULL; INSERT INTO nms_olt_onus(id,olt_device_id,learned_mac) VALUES(2,10,'AA-BB-CC-DD-EE-FF')");
assert.equal((await (await summaryRequest()).json()).optical,null,'Ambiguous learned MAC never selects one ONU arbitrarily');
sqlite.exec("DELETE FROM nms_olt_onus WHERE id=2; INSERT INTO nms_onu_pppoe_mappings VALUES(2,1,'shared','AA-BB-CC-DD-EE-FF','manual')");
details=await (await summaryRequest()).json();assert.equal(details.optical_state,'ambiguous');assert.equal(details.optical,null);
sqlite.exec('DELETE FROM nms_onu_pppoe_mappings WHERE onu_id=2');
failedQuery='nms_onu_pppoe_mappings';details=await (await summaryRequest()).json();assert.equal(details.optical_state,'unavailable');assert.equal(details.optical,null);failedQuery='';
clearAccounting();const reset=session();sample(reset,-150,1000,2000);sample(reset,-90,500,1000);sample(reset,-30,1000,2000);
details=await (await summaryRequest()).json();assert.equal(details.traffic.history[0].download_bps,null,'Counter reset is a chart gap');assert.ok(details.traffic.history[1].download_bps>0,'Next valid measured interval is retained');
console.log('PASS customer network summary: dual permission checks, customer/OLT Branch/POP isolation, unique current ONU mapping, real optical timestamps, minimal payload, same-session measured history and reset gaps.');

// Exercise the actual compact view with the same scoped, uniquely verified ONU.
sqlite.exec("ALTER TABLE nms_onu_pppoe_mappings ADD COLUMN router_bridge_interface TEXT; ALTER TABLE nms_onu_pppoe_mappings ADD COLUMN router_vlan_id INTEGER; UPDATE nms_onu_pppoe_mappings SET router_bridge_interface='bridge-olt',router_vlan_id=100");
principal=actor(100,'staff',['customers.view','network.nms.view','network.olt.view']);
queries=[];
// The fixture above inserted 105 more scoped customers; the target ONU's
// customer is no longer on page one. Exercise the full page separately,
// then explicitly search the known fixture identity to verify its mapping.
const fullCompact=await call('?view=network&limit=100');
assert.equal(fullCompact.clients.length,100);
assert.equal(fullCompact.compactOpticalAvailable,true);
assert.ok(queries.every(query=>query.args.length<=100));
assert.equal(queries.filter(q=>q.sql.includes('SELECT m.customer_id,d.name AS olt_name')).length,2,'Full page optical reads are bounded by D1 limits');
queries=[];
let compact=await call('?view=network&q=shared');
assert.ok(compact.clients.some(c=>c.id===1),'Target scoped customer must be on the selected page');
assert.equal(compact.networkView,true);
assert.equal(compact.canReadCompactOptical,true);
assert.equal(compact.compactOpticalAvailable,true);
assert.equal(compact.clients.find(c=>c.id===1)?.compactOptical?.rx_power_dbm,-18.4);
assert.equal(compact.clients.find(c=>c.id===1)?.compactOptical?.router_bridge_interface,'bridge-olt');
assert.ok(!compact.clients.some(c=>c.id===2),'Compact page cannot add an out-of-scope customer');
assert.equal(queries.filter(q=>q.sql.includes('SELECT m.customer_id,d.name AS olt_name')).length,1,'One bounded optical read per page batch');
routeData=compact;
const compactHtml=renderPage();
assertStatusControls(compactHtml,compact,true);
assert.match(compactHtml,/data-erp-style="item:client-monitoring-summary"/,"Compact view retains scoped monitoring totals");
assert.match(compactHtml,/Client, Port &amp; ONU Control Panel/);
assert.match(compactHtml,/-18\.4 dBm/);
assert.match(compactHtml,/bridge-olt/);
assert.match(compactHtml,/name="view" value="network"/);
assert.ok(!compactHtml.includes('role="switch"'),'Read-only compact view does not mount device controls');
for(const row of compactHtml.match(/<tr data-client-id="[^"]+"[\s\S]*?<\/tr>/g)||[]){
  const cell=row.match(/<td[^>]*data-roster-group="control"[\s\S]*?<\/td>/)[0];
  assert.equal((row.match(/data-connection-status=/g)||[]).length,1,'Compact view has one combined status per customer');
  assert.equal((cell.match(/data-connection-status=/g)||[]).length,1);
}
assert.doesNotMatch(compactHtml,/<th[^>]*>Uptime \/ Duration<\/th>|>Last Seen<|>Uptime<|>Duration<\/label>/,'Compact view does not restore a separate uptime/status duplicate');
assert.ok(!compactHtml.includes('Foreign OLT'));
assert.match(compactHtml,/data-level="normal"[^>]*>-18\.4 dBm<\/strong>/,'Recent online ONU renders measured RX');
assert.match(compactHtml,/Customize Columns/);
assert.match(compactHtml,/<h1>Client, Port &amp; ONU Control Panel<\/h1>/);
assert.match(compactHtml,/name="interface"/);
assert.match(compactHtml,/Switch Port/);
assert.match(compactHtml,/No verified physical switch port mapping/);
assert.ok(compact.options.interfaces.includes('bridge-olt'));
const interfaceMatch=await call('?view=network&interface=bridge-olt');
assert.ok(interfaceMatch.clients.some(c=>c.id===1));
const interfaceMissing=await call('?view=network&interface=unknown-interface');
assert.equal(interfaceMissing.matching,0,'Unverified interface name must not match a customer');

for(const state of ['los','offline','unknown']){
 sqlite.prepare('UPDATE nms_olt_onus SET status=?').run(state);
 routeData=await call('?view=network&q=shared');
 const html=renderPage();
 assert.doesNotMatch(html,/-18\.4 dBm/,'Retained RX is not current when ONU is '+state);
 if(state==='los')assert.match(html,/data-level="loss"[^>]*>LOS<\/strong>/,'Explicit fresh LOS is red, independent of PPPoE');
 else assert.doesNotMatch(html,/<strong[^>]*data-level="loss"[^>]*>/,'Offline or unknown does not imply LOS');
}
sqlite.prepare('UPDATE nms_olt_onus SET status=?,rx_power_dbm=?').run('online',-28.9);
routeData=await call('?view=network&q=shared');
assert.match(renderPage(),/data-level="warning"[^>]*>-28\.9 dBm<\/strong>/,'Weak RX uses existing warning threshold');
sqlite.prepare('UPDATE nms_olt_onus SET rx_power_dbm=NULL').run();
routeData=await call('?view=network&q=shared');
assert.match(renderPage(),/data-level="unknown"[^>]*>—<\/strong>/,'A missing RX is never normal or zero');
sqlite.prepare('UPDATE nms_olt_onus SET status=?,rx_power_dbm=?,last_seen_at=?').run('los',-18.4,time(-301));
routeData=await call('?view=network&q=shared');
assert.doesNotMatch(renderPage(),/<strong[^>]*data-level="loss"[^>]*>/,'Old LOS is not current LOS');
sqlite.prepare('UPDATE nms_olt_onus SET status=?').run('online');
sqlite.prepare('UPDATE nms_olt_onus SET last_seen_at=?').run(time(-301));
routeData=await call('?view=network&q=shared');
assert.doesNotMatch(renderPage(),/-18\.4 dBm/,'Stale optical reading is not rendered as current');
sqlite.prepare('UPDATE nms_olt_onus SET last_seen_at=?').run(time(-5));
sqlite.exec("UPDATE nms_olt_onus SET olt_device_id=20");
compact=await call('?view=network&q=shared');
assert.ok(compact.clients.every(c=>!c.compactOptical),'Foreign device invalidates the compact mapping');
sqlite.exec("UPDATE nms_olt_onus SET olt_device_id=10");
principal=actor(100,'staff',['customers.view','network.olt.view']);
queries=[];compact=await call('?view=network&q=shared');
assert.equal(compact.canReadCompactOptical,false);
assert.ok(compact.clients.every(c=>!c.compactOptical));
assert.ok(queries.every(q=>!q.sql.includes('SELECT m.customer_id,d.name AS olt_name')));
principal=actor(100,'staff',['customers.view','network.nms.view','network.olt.view']);
queries=[];await call();
assert.ok(queries.every(q=>!q.sql.includes('SELECT m.customer_id,d.name AS olt_name')),'Standard view does not add an optical query');
failedQuery='nms_onu_pppoe_mappings';compact=await call('?view=network&q=shared');failedQuery='';
assert.equal(compact.compactOpticalAvailable,false);
assert.ok(compact.clients.every(c=>!c.compactOptical),'Optical read fails closed');
const {buildRouterTopology}=load('app/components/RouterTopologyPanel.tsx');
const device=(id,name,kind)=>({id,name,device_type:kind,vendor:null,model:null,status:'unknown'});
const topologyFixture={routers:[{id:10,name:'Scoped Router',connection_mode:'agent',last_seen_at:null,last_discovery_at:null}],registered:[device(10,'Verified OLT','olt'),device(11,'Assigned switch','switch'),device(12,'Inferred OLT','olt'),device(13,'Unlinked','switch')],observations:[{device_id:10,router_id:10,local_interface:'sfp1',last_seen_at:time(-5),match_basis:'mac'},{device_id:999,router_id:10,local_interface:'foreign',last_seen_at:time(-5),match_basis:'mac'}],deviceLinks:[{device_id:11,router_id:10},{device_id:13,router_id:99}],assigned:[],inferred:[{device_id:12,router_id:10,customer_count:5}]};
const topologyRows=plain(buildRouterTopology(topologyFixture,10));
assert.deepEqual(topologyRows.map(r=>[r.device.id,r.evidence,r.port]),[[11,'assigned',null],[12,'inferred',null],[10,'observed','sfp1']]);
assert.equal(buildRouterTopology(topologyFixture,99).length,0);
const observedSwitch={device_id:11,router_id:10,local_interface:'sfp2',last_seen_at:time(-5),match_basis:'lldp_mndp'};
const switchWithHistory={...topologyFixture,observations:[...topologyFixture.observations,observedSwitch,{...observedSwitch,local_interface:'old-port',last_seen_at:time(-901)},{...observedSwitch,local_interface:'future-port',last_seen_at:time(60)}]};
let switchRow=buildRouterTopology(switchWithHistory,10,now).find(r=>r.device.id===11);
assert.equal(switchRow.evidence,'observed');
assert.equal(switchRow.port,'sfp2');
assert.equal(switchRow.portConflict,false,'Stale and future neighbors cannot override recent router port evidence');
switchRow=buildRouterTopology({...switchWithHistory,observations:[...switchWithHistory.observations,{...observedSwitch,local_interface:'sfp3'}]},10,now).find(r=>r.device.id===11);
assert.equal(switchRow.port,null);
assert.equal(switchRow.portConflict,true,'Multiple current router-side ports require review');
switchRow=buildRouterTopology(switchWithHistory,10,now+961000).find(r=>r.device.id===11);
assert.equal(switchRow.port,null,'Historical neighbor is never a current port mapping');
{
 const saved=routeData;
 const view=(file)=>renderToStaticMarkup(React.createElement(UiLanguageContext.Provider,{value:'en'},React.createElement(load(file).default)));
 routeData={routers:[],registered:[],deviceLinks:[],assigned:[],observations:[],inferred:[],canViewNms:false};
 const dedicated=view('app/routes/network-router-topology.tsx');
 assert.match(dedicated,/<h1>Router Network Topology<\/h1>/);
 assert.doesNotMatch(dedicated,/Registered Devices|OLT Router Relationships/);
 routeData={...routeData,olts:[],topologyObservations:[],candidates:[],newCandidates:[]};
 const inventory=view('app/routes/network-olt-router-discovery.tsx');
 assert.match(inventory,/Registered Devices/);
 assert.doesNotMatch(inventory,/Router Network Topology/);
 currentLocation={hash:'#router-topology',search:'?site=1'};
 assert.match(view('app/routes/network-olt-router-discovery.tsx'),/data-redirect="\/network\/router-topology\?site=1"/);
 currentLocation={hash:'',search:''};
 routeData=saved;
}
// Execute the route's exact matched-neighbor read on an independent database.
const discoverySource=fs.readFileSync('app/routes/network-olt-router-discovery.tsx','utf8');
const queryStart=discoverySource.indexOf('SELECT c.device_id,c.router_id,r.name AS router_name,c.management_ip,');
const queryEnd=discoverySource.indexOf('`)',queryStart);
assert.ok(queryStart>=0&&queryEnd>queryStart);
const discoverySql=discoverySource.slice(queryStart,queryEnd);
const topologyDb=new DatabaseSync(':memory:');
topologyDb.exec(`
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,name TEXT,branch_id INTEGER,pop_id INTEGER,is_active INTEGER);
 CREATE TABLE network_devices(id INTEGER PRIMARY KEY,name TEXT,branch_id INTEGER,pop_id INTEGER,device_type TEXT,type TEXT,status TEXT,mac_address TEXT,ip_address TEXT,management_host TEXT);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
  ${process.getBuiltinModule('fs').readFileSync('migrations/2026-12-02-direct-pop-scopes.sql','utf8')}
 CREATE TABLE network_discovery_candidates(device_id INTEGER,router_id INTEGER,management_ip TEXT,identity TEXT,platform TEXT,mac_address TEXT,local_interface TEXT,last_seen_at TEXT,seen_count INTEGER,source TEXT,evidence TEXT,ignored_at TEXT);
 INSERT INTO erp_mikrotik_routers VALUES(1,'A',1,1,1),(2,'B',2,2,1);
 INSERT INTO staff_branch_scopes VALUES(100,1,1);
 INSERT INTO network_devices VALUES(1,'Local switch',1,1,'switch','switch','active','AA:BB:CC:DD:EE:FF','192.0.2.1',NULL),
 (2,'Foreign switch',2,2,'switch','switch','active','AA:BB:CC:DD:EE:FF','192.0.2.1',NULL),
 (3,'Local OLT',1,1,'olt','olt','active',NULL,'192.0.2.3',NULL);
 INSERT INTO network_discovery_candidates VALUES
 (1,1,'192.0.2.1','Local switch',NULL,'AA:BB:CC:DD:EE:FF','sfp1','2026-11-25 00:00:00',1,'lldp_mndp','inventory_match',NULL),
 (2,2,'192.0.2.1','Foreign switch',NULL,'AA:BB:CC:DD:EE:FF','foreign','2026-11-25 00:00:00',1,'lldp_mndp','inventory_match',NULL),
 (1,1,'192.0.2.1','Local switch',NULL,'AA:BB:CC:DD:EE:FF','arp-only','2026-11-25 00:00:00',1,'arp','inventory_match',NULL),
 (1,1,'192.0.2.1','Local switch',NULL,'AA:BB:CC:DD:EE:FF','ignored','2026-11-25 00:00:00',1,'lldp_mndp','inventory_match','2026-11-25'),
 (3,1,'192.0.2.3','Local OLT',NULL,'11:22:33:44:55:66','ether1','2026-11-25 00:00:00',1,'lldp_mndp','inventory_match',NULL);
 `);
const topologyRead=topologyDb.prepare(discoverySql);
assert.deepEqual(plain(topologyRead.all(0,1,0,100).map(row=>row.local_interface)),['sfp1'],'Only scoped, matched LLDP switch observations, not ARP/ignored/foreign');
assert.deepEqual(plain(topologyRead.all(1,0,0,100).map(row=>row.local_interface)),['ether1'],'OLT grant does not expose switch observations');
assert.equal(topologyRead.all(0,0,0,100).length,0);
topologyDb.exec("INSERT INTO network_devices VALUES(4,'Duplicate local switch',1,1,'switch','switch','active','AA:BB:CC:DD:EE:FF','192.0.2.44',NULL)");
assert.equal(topologyRead.all(0,1,0,100).length,0,'Current ambiguous inventory invalidates old match');
topologyDb.close();


console.log('PASS compact client/ONU view: scoped identity, optical freshness, permission denial, no extra default reads, existing controls, and evidence-specific router topology.');

const {ClientNetworkDetails,ClientRemoteIpLink,ClientTrafficSparkline}=load('app/components/ClientNetworkDetails.tsx');
const remoteIp=(ip,state='live')=>renderToStaticMarkup(React.createElement(UiLanguageContext.Provider,{value:'en'},React.createElement(ClientRemoteIpLink,{ip,state})));
for(const [ip,href] of [['192.0.2.12','http://192.0.2.12/'],['2001:db8::1','http://[2001:db8::1]/'],['[2001:db8::2]','http://[2001:db8::2]/']]){
 const html=remoteIp(ip);assert.ok(html.includes(`href="${href}"`));assert.match(html,/target="_blank"/);assert.match(html,/rel="noopener noreferrer"/);
}
for(const ip of ['example.invalid','https://192.0.2.1/','192.0.2.1:8080','192.0.2.256','0177.0.0.1','2130706433','192.0.2.1/path','192.0.2.1@other.invalid','2001:db8:::1','[2001:db8::1]:80','fe80::1%eth0','2001:db8::1/evil','192.0.2.1\n@other.invalid'])assert.ok(!remoteIp(ip).includes('<a '),'Only strict IP literals produce HTTP links: '+ip);
for(const state of ['stale','offline','unknown','LIVE'])assert.ok(!remoteIp('192.0.2.12',state).includes('<a '),'A non-live observation is never linked');
const pppLink=renderToStaticMarkup(React.createElement(ClientRemoteIpLink,{ip:'192.0.2.12',state:'live'},'fixture-pppoe'));
assert.match(pppLink,/>fixture-pppoe<\/a>/);assert.match(pppLink,/href="http:\/\/192\.0\.2\.12\/"/);
const stalePpp=renderToStaticMarkup(React.createElement(ClientRemoteIpLink,{ip:'192.0.2.12',state:'stale'},'fixture-pppoe'));
assert.ok(stalePpp.includes('fixture-pppoe')&&!stalePpp.includes('192.0.2.12')&&!stalePpp.includes('<a '),'Username remains plain without exposing a stale IP');
const sourcedPpp=renderToStaticMarkup(React.createElement(ClientRemoteIpLink,{ip:'192.0.2.12',state:'live',sourceColumns:['c17','c18']},'fixture-pppoe'));
assert.match(sourcedPpp,/data-remote-columns="c17 c18"/);assert.match(sourcedPpp,/class="client-remote-fallback">fixture-pppoe/);
assert.match(sourcedPpp,/data-list-col="c17"><span data-list-col="c18"><a/);
assert.equal((sourcedPpp.match(/<a /g)||[]).length,1,'Source visibility wraps one remote link and a plain username fallback');
assert.ok(!remoteIp(null).includes('<a '));
assert.ok(!renderToStaticMarkup(React.createElement(ClientRemoteIpLink,{state:'live',allocated_ip:'192.0.2.99'})).includes('192.0.2.99'),'A saved allocation is never a live-IP fallback');
const graph=history=>renderToStaticMarkup(React.createElement(UiLanguageContext.Provider,{value:'en'},React.createElement(ClientTrafficSparkline,{history,compact:true})));
assert.equal(graph([]),'','No decorative graph without measurements');
assert.equal(graph([{sampled_at:time(-301),download_bps:1,upload_bps:1},{sampled_at:time(-300),download_bps:2,upload_bps:2}]),'','Old intervals are not presented as live bandwidth');
const zeroLine=graph([{sampled_at:time(-60),download_bps:0,upload_bps:0},{sampled_at:time(-30),download_bps:0,upload_bps:0}]);
assert.ok(zeroLine.includes('<svg')&&!zeroLine.includes('NaN'),'Measured zero renders a valid flat line');
const gapLine=graph([{sampled_at:time(-90),download_bps:1,upload_bps:1},{sampled_at:time(-60),download_bps:2,upload_bps:2},{sampled_at:time(-30),download_bps:null,upload_bps:null},{sampled_at:time(-5),download_bps:1,upload_bps:1}]);
const polylines=[...gapLine.matchAll(/<polyline[^>]*points="([^"]+)"/g)];
assert.equal(polylines.length,2);assert.ok(polylines.every(line=>line[1].split(' ').length===2),'A later isolated point is not joined across a missing interval');
const closed=renderToStaticMarkup(React.createElement(UiLanguageContext.Provider,{value:'en'},React.createElement(ClientNetworkDetails,{customerId:1,allowed:true})));
assert.match(closed,/aria-expanded="false"/);assert.ok(!closed.includes('role="dialog"'),'Data disclosure is closed until explicitly opened');
assert.equal(renderToStaticMarkup(React.createElement(ClientNetworkDetails,{customerId:1,allowed:false})), '','No unauthorized network disclosure');

// Actual loader-to-render coverage for the one combined state below ON/OFF.
// The shared SQL history semantics have their own isolated regressions.
function assertSingleStatus(html,state,visible){
  const row=html.match(/<tr data-client-id="999"[\s\S]*?<\/tr>/)?.[0];
  assert.ok(row,'Synthetic history customer must render');
  const control=row.match(/<td[^>]*data-roster-group="control"[\s\S]*?<\/td>/)?.[0];
  assert.ok(control);
  assert.equal((row.match(/data-connection-status=/g)||[]).length,1,'History status appears exactly once in the row');
  assert.ok(control.includes('data-connection-status="'+state+'"'));
  assert.match(control,visible);
  assert.doesNotMatch(row.replace(/<[^>]*>/g,''),/Last Seen|Offline duration|Online duration/,'Other columns contain no duplicate timer label');
  return row;
}
customer(999);
sqlite.prepare("UPDATE customer_connection_state SET connection_status='offline',last_checked_at=?,last_online_at=NULL,online_since=NULL,offline_since=? WHERE customer_id=999").run(time(-5),time(-11050));
principal=actor(1,'admin',['*']);
routeData=await call('?q=client-999');
assert.equal(routeData.clients.length,1);assert.equal(routeData.clients[0].connection_history.state,'never');
assertSingleStatus(renderPage(),'never',/<span aria-hidden="true">○<\/span><span>Never<\/span>/);
assert.match(renderPage(),/aria-label="Never connected"/,'Compact Never retains its full accessible description');
sqlite.prepare("UPDATE customer_connection_state SET last_checked_at=? WHERE customer_id=999").run(time(-900));
routeData=await call('?q=client-999');
assert.equal(routeData.clients[0].live_status,'unknown');
assertSingleStatus(renderPage(),'never',/<span aria-hidden="true">○<\/span><span>Never<\/span>/);
assert.doesNotMatch(renderPage(),/data-connection-status="offline"/,'Historical absence never fabricates an offline timer');
session(999,{status:'closed',ended:time(-3600),start:time(-7200)});
sqlite.prepare("UPDATE customer_connection_state SET last_checked_at=? WHERE customer_id=999").run(time(-5));
routeData=await call('?q=client-999');
assert.equal(routeData.clients[0].connection_history.state,'connected');
assert.doesNotMatch(renderPage(),/Never connected/);
assertSingleStatus(renderPage(),'offline',/<span aria-hidden="true">●<\/span><span>00\.01\.00\.\d{2}<\/span>/);
routeData={...routeData,canInternet:false};
assert.doesNotMatch(assertSingleStatus(renderPage(),'offline',/<span aria-hidden="true">●<\/span><span>00\.01\.00\.\d{2}<\/span>/),/role="switch"/,'Read-only permissions retain the verified status without Internet controls');
routeData={...routeData,canNetworkDetails:false};
assertSingleStatus(renderPage(),'unknown',/<span aria-hidden="true">○<\/span><span>Unknown<\/span>/);
assert.doesNotMatch(renderPage(),/00\.01\.00\.\d{2}/,'Revoked history permission hides cached duration evidence');
sqlite.prepare("UPDATE customer_connection_state SET connection_status='online',online_since=NULL,last_checked_at=? WHERE customer_id=999").run(time(-5));
routeData=await call('?q=client-999');
assert.equal(routeData.clients[0].online_since,null,'Historical sessions cannot become a current online start');
assertSingleStatus(renderPage(),'online',/<span aria-hidden="true">●<\/span><span>Online<\/span>/);
const current999=session(999,{id:'current-999',start:time(-11050),duration:11020});
sqlite.prepare("UPDATE customer_connection_state SET last_session_id=?,online_since=?,last_online_at=? WHERE customer_id=999").run(current999.id,time(-15),time(-5));
routeData=await call('?q=client-999');
assert.equal(routeData.clients[0].online_since,null,'An accounting observation before the known online transition cannot supply current-session uptime');
sqlite.prepare("UPDATE network_pppoe_sessions SET last_seen_at=?,duration_seconds=11045 WHERE id=?").run(time(-5),current999.rowId);
routeData=await call('?q=client-999');
assert.equal(routeData.clients[0].online_since,time(-11050),'The loader uses actual active-session start, not first observation or last check');
assertSingleStatus(renderPage(),'online',/<span aria-hidden="true">●<\/span><span>00\.03\.04\.\d{2}<\/span>/);
assert.match(renderPage(),/aria-label="Online uptime: 00\.03\.04\.\d{2} \(DD\.HH\.MM\.SS\)"/);
routeData={...routeData,canInternet:false};
assert.doesNotMatch(assertSingleStatus(renderPage(),'online',/<span aria-hidden="true">●<\/span><span>00\.03\.04\.\d{2}<\/span>/),/role="switch"/,'Read-only Internet access retains authorized real uptime');
routeData={...routeData,canNetworkDetails:false};
assertSingleStatus(renderPage(),'online',/<span aria-hidden="true">●<\/span><span>Online<\/span>/);
assert.doesNotMatch(renderPage(),/Online uptime:|00\.03\.04\.\d{2}/,'Revoked session permission hides cached online start');
sqlite.prepare("UPDATE customer_connection_state SET connection_status='offline',last_online_at=NULL,online_since=NULL WHERE customer_id=999").run();
failedQuery='FROM bandwidth_sessions';
sqlite.prepare('DELETE FROM network_pppoe_sessions WHERE customer_id=999').run();
routeData=await call('?q=client-999');
assert.equal(routeData.clients[0].connection_history.state,'unknown');
assert.doesNotMatch(renderPage(),/Never connected/,'Unavailable optional history is never rendered as an empty lifetime history');
assertSingleStatus(renderPage(),'unknown',/<span aria-hidden="true">○<\/span><span>Unknown<\/span>/);
failedQuery='';

sqlite.exec(`
 CREATE TABLE IF NOT EXISTS mikrotik_agent_sync_batches(tenant_id TEXT,router_id INTEGER,stream TEXT,published_generation TEXT,published_at_ms INTEGER,published_token_hash TEXT);
 CREATE TABLE IF NOT EXISTS mikrotik_router_agent_tokens(router_id INTEGER,is_active INTEGER,token_hash TEXT,pending_token_hash TEXT);
`);
const presenceCustomer=sqlite.prepare("SELECT id,username,mikrotik_router_id FROM customers WHERE id=999").get();
const presenceAt=Date.now()-1000;
sqlite.prepare("INSERT INTO mikrotik_agent_sync_batches VALUES('test-tenant',?,'sessions','receiver-generation',?,'fixture-token')").run(presenceCustomer.mikrotik_router_id,presenceAt);
sqlite.prepare("INSERT INTO mikrotik_router_agent_tokens VALUES(?,1,'fixture-token',NULL)").run(presenceCustomer.mikrotik_router_id);
receiverPresence=[[999,presenceCustomer.mikrotik_router_id,presenceCustomer.username.trim().toLowerCase(),'online',presenceAt]];
const filteredReceiver=await call('?q=client-999&status=online',true);
assert.equal(filteredReceiver.stats.online,1);
assert.deepEqual(Array.from(filteredReceiver.clients,c=>c.id),[999]);
const offlineReceiver=await call('?q=client-999&status=offline',true);
assert.equal(offlineReceiver.stats.offline,0);
assert.equal(offlineReceiver.clients.length,0);

if(process.env.ERP_MONITORING_PREVIEW){
  const css='body{font-family:Arial,sans-serif;margin:0;padding:20px;background:#f5f7fb;color:#172033}*{box-sizing:border-box}a{color:inherit;text-decoration:none}button,input,select{font:inherit}';
  fs.writeFileSync(process.env.ERP_MONITORING_PREVIEW,'<!doctype html><meta charset="utf-8"><title>Online Clients Monitoring — isolated fixture preview</title><style>'+css+'</style>'+preview);
}
console.log('PASS online client monitoring: actual SQLite scope/filter counts, completed-invoice payment balances and action gates, both source-list/published field permissions, router+customer identity, freshness and ambiguity, measured same-session rates, optional-schema degradation, bilingual SSR, one shared payment action and switch per row, compact responsive roster, preserved/removable filters, permission-safe details, existing Monitoring links and 30-second visible/idle refresh cleanup.');
