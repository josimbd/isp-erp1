import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import {renderToStaticMarkup} from 'react-dom/server';

const load=(path,dependencies)=>{
 const exports={};
 const source=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 runInNewContext(source,{exports,Response,Request,URL,Headers,TextEncoder,crypto,require(name){
  if(!Object.hasOwn(dependencies,name))throw Error('Unexpected dependency: '+name);
  return dependencies[name];
 }});
 return exports;
};
let calls=[],vendorQueries=[],vendorLinks=true;
const flags={inventory:true,pos:true,walkIn:true,vendorLinks:true,serialTracking:true,requireSerial:false,requireMac:false,ispOnly:false,industryCatalog:true,cameraScan:false,photoAutofill:false,stockTransfer:true,subscriberDeviceLink:true};
const settings={revision:0,flags,rules:{warrantyMonths:0,lowStockThreshold:0,receiptFooter:''},categories:[],units:[],hiddenBranchIds:[],hiddenItemIds:[]};
const policyFixture={inventoryPolicy:async env=>({tenant:env.tenant??'a',settings}),inventoryUnavailable:()=>new Response(null,{status:404}),inventoryItemAllowed:(_settings,item)=>!settings.hiddenItemIds.includes(item.id),inventorySerialRequirement:()=>false,inventoryOpeningRequiresStockIn:()=>false,inventoryProjectionPolicy:()=>({sql:' AND i.id NOT IN (SELECT value FROM json_each(?))',bindings:[JSON.stringify(settings.hiddenItemIds)]}),inventoryExclusionOptions:async()=>({branches:[],items:[]}),blockedByInventoryPolicy:()=>new Response(null,{status:409})};
const nav=load('app/lib/inventory-navigation.ts',{});
const serialList=load('app/lib/inventory-serial-list.ts',{});
const policyMocks={'../lib/inventory-serial-list':serialList,'../components/SaleReceipt':{SaleReceipt:({receipt})=>React.createElement('div',{'data-receipt':receipt.number},receipt.mobile)},'../lib/csv-download':{},'../components/InventoryStockIssue':{InventoryStockIssue:()=>null},'../components/InventoryLedger':{InventoryLedger:()=>null},'../lib/inventory-stock-issue.server':{stockIssueReady:async()=>false},'../lib/inventory-stock-operations.server':{},'../lib/inventory-usage-policy.server':policyFixture,'../lib/inventory-navigation':nav,'../lib/inventory-workspace-settings.server':{inventoryWorkspaceSettingsAccess:async(env,actor)=>env.global&&actor.permissions.includes('inventory.manage')},'../components/InventoryWorkspaceSettingsPanel':{},'../components/InventoryLabelScanner':{InventoryLabelScanner:()=>null},'../lib/device-barcode':{},'../lib/customer-branch-scope.server':{}};

const testActor={staffId:17,permissions:['inventory.view','inventory.manage','inventory.pos.manage']};
const auth={getStaffSession:async env=>env.user,hasPermission:(user,permission)=>user.permissions.includes(permission),isSameOrigin:request=>request.headers.get('Origin')===new URL(request.url).origin};
const env={user:testActor,global:true,tenant:'tenant-fixture',DB:{prepare:sql=>({
 bind:(...params)=>({first:async()=>params[0]===2||params[0]==='tenant-fixture'&&params[1]==='selected-vendor'&&params[2]===4?{id:params.at(-1)}:null}),
 first:async()=>sql.includes('inv_vendor_purchase_links')?vendorLinks?{exists:1}:null:{sql}
})}};
const context={cloudflare:{env}};
const scope={inventoryGlobalAccess:async env=>env.global};
const args=(query='',form=null,origin='https://erp.test')=>({context,request:new Request('https://erp.test/modules/inventory'+query,form&&{method:'POST',headers:{Origin:origin},body:new URLSearchParams(form)})});
const router={data:(data,init)=>({data,init})};
let uiData;
const fixtureRouter={...router,useActionData:()=>undefined,useLoaderData:()=>uiData,
 useFetcher:()=>({}),Form:({children,...props})=>React.createElement('form',props,children),
 Link:({to,children,...props})=>React.createElement('a',{...props,href:to},children)};
const catalogView=load('app/routes/inventory-industry.tsx',{
 'react/jsx-runtime':jsxRuntime,'react':React,'react-router':{...fixtureRouter,useSearchParams:()=>[new URLSearchParams()]},
 '../lib/use-ui-language':{useUiLanguage:()=>({language:'en',toggle:()=>{}})},'../lib/inventory-usage-policy.server':policyFixture,
 '../lib/inventory-industry.server':{},'../lib/inventory-crm.server':{},'../lib/auth.server':auth,
 '../lib/inventory-products.server':{},'../components/expired-portal.css':{}
});
const catalogMarkup=renderToStaticMarkup(React.createElement(catalogView.IndustryCatalogView,{
 workspace:'/modules/inventory?tab=catalog',catalog:{selection:'ISP',options:[{code:'ISP',title:'ISP',product_count:2}],
 preset:{title:'Networking',categories:['Router','ONU'],units:['piece'],warranties:[],products:[
 {name:'Example router',category:'Router',key:'router-a',unit:'piece',image_path:'M4 4H50'},
 {name:'Example access device',category:'ONU',key:'onu-a',unit:'piece'}]},products:null,branches:[],blank:false}
}));
assert.match(catalogMarkup,/<option>ONU<\/option>/);
assert.match(catalogMarkup,/<option>Router<\/option>/);
assert.match(catalogMarkup,/M4 4H50/);
assert.match(catalogMarkup,/M12 18l24-9/);
assert.doesNotMatch(catalogMarkup,/Enterprise Control &amp; Setup|Sync assigned industry/);
let PurchaseView;
const demo=load('app/components/InventorySerialDemo.tsx',{'react/jsx-runtime':jsxRuntime,'../lib/use-ui-language':{useUiLanguage:()=>({language:'bn'})}});
const demoMarkup=renderToStaticMarkup(React.createElement(demo.InventorySerialDemo));
assert.match(demoMarkup,/DEMO-ONU-001/);
assert.match(demoMarkup,/ডেমো/);
assert.doesNotMatch(demoMarkup,/<(?:form|input|button)\b/);
const route=load('app/routes/jos-inventory.tsx',{...policyMocks,
 'react/jsx-runtime':jsxRuntime,'react':React,'react-router':fixtureRouter,'../components/InventoryVendorsPanel':{},'../components/InventorySerialDemo':demo,'../components/InventoryMenuIcon':load('app/components/InventoryMenuIcon.tsx',{'react/jsx-runtime':jsxRuntime}),'../components/StudioTable':{StudioTable:({children})=>React.createElement('table',null,children)},'../components/UnifiedSearchBar':{UnifiedSearchBar:()=>null},'../lib/use-ui-language':{useUiLanguage:()=>({t:x=>x})},
 '../lib/auth.server':auth,'../lib/inventory-workspace-scope.server':scope,
 '../lib/installation-identity.server':{installationTenant:async env=>env.tenant},
 '../lib/enterprise-inventory.server':{inventorySetupAccess:async env=>env.tenant,readInventorySetup:async()=>({})},
 '../lib/inventory-vendor-directory.server':{
  inventoryVendors:async(_db,tenant,search,activeOnly,status)=>{vendorQueries.push({tenant,search,activeOnly,status});return [{id:tenant,name:'Vendor',status:1}];},
  inventoryVendor:async(_db,tenant,id)=>id==='selected-vendor'?{id,tenant}:null,
  saveInventoryVendor:async(_db,tenant)=>{calls.push('vendor:'+tenant);return 'Saved';}
 },
 '../lib/inventory-vendor-finance.server':{
  inventoryVendorLinksReady:async()=>vendorLinks,
  readVendorPurchaseFinance:async()=>({entries:[],totals:{}}),
  postVendorPurchasePayable:async()=>{calls.push('payable');return {created:true};},
  postVendorPurchasePayment:async()=>{calls.push('payment');return {created:true};}
 },
 '../lib/inventory-products.server':{fixedProductField:value=>Math.round(Number(value)*100)},
 '../lib/inventory-manual-product.server':{createManualInventoryProduct:async(_db,target)=>{calls.push(target);return {created:true};}},
 './inventory-pos':{InventoryPosView:props=>React.createElement(PurchaseView,props),loader:async({request},kind)=>({kind,selected:new URL(request.url).searchParams.get('invoice')?{id:9,kind:'purchase'}:null}),action:async()=>{calls.push('pos');return new Response(null,{status:302,headers:{Location:'/inventory/pos?invoice=9'}});}},
 './inventory-industry':{loader:async()=>({data:{preset:null,options:[]}}),action:async()=>{calls.push('catalog');return new Response(null,{status:302,headers:{Location:'/inventory/industry?industry=ISP'}});}},
});
assert.equal((await route.loader(args())).data.panel,'overview');
assert.ok(!('storageCount' in (await route.loader(args())).data));
assert.equal((await route.loader(args('?tab=pos'))).data.canSell,true);
assert.equal((await route.loader(args('?tab=pos'))).data.pos.kind,'sale');
assert.ok((await route.loader(args('?tab=stock'))).data.manualRef);
vendorLinks=false;
const vendorQueryCount=vendorQueries.length;
const stockWithoutLedger=await route.loader(args('?tab=stock&vendor_q=router'));
assert.equal(stockWithoutLedger.data.stockVendors,undefined);
assert.equal(stockWithoutLedger.data.stockVendorLinksUnavailable,true);
assert.equal(vendorQueries.length,vendorQueryCount);
assert.equal(stockWithoutLedger.data.pos.kind,'purchase');
vendorLinks=true;
const stockWithLedger=await route.loader(args('?tab=stock&vendor_q=router'));
assert.equal(stockWithLedger.data.stockVendorLinksUnavailable,false);
assert.deepEqual(stockWithLedger.data.stockVendors,[{id:'tenant-fixture',name:'Vendor',status:1}]);
assert.deepEqual(vendorQueries.at(-1),{tenant:'tenant-fixture',search:'router',activeOnly:true,status:undefined});
vendorLinks=true;
assert.ok((await route.loader(args('?tab=catalog'))).data.catalog);
await assert.rejects(route.loader(args('?tab=pos&invoice=9')),{status:404});
await assert.rejects(route.action(args('?tab=pos',{kind:'sale'},'https://wrong.test')),{status:403});
await assert.rejects(route.action(args('?tab=stock',{kind:'sale'})),{status:400});
await assert.rejects(route.action(args('?tab=stock',{intent:'create-manual-product',branch:'3'})),{status:400});
assert.equal(calls.length,0);
const purchase=await route.action(args('?tab=stock',{kind:'purchase'}));
assert.equal(purchase.headers.get('Location'),'/modules/inventory?invoice=9&tab=stock');
const cat=await route.action(args('?tab=catalog',{intent:'import-products'}));
assert.equal(cat.headers.get('Location'),'/modules/inventory?industry=ISP&tab=catalog');
assert.equal((await route.action(args('?tab=stock',{intent:'create-manual-product',branch:'2'}))).data.productCreated,true);
assert.equal(calls.at(-1).tenant,'tenant-fixture');
assert.equal(calls.at(-1).branch,2);
assert.equal((await route.loader(args('?tab=vendors&vendor=selected-vendor'))).data.vendorLedger,null);
await assert.rejects(route.action(args('?tab=vendors&vendor=selected-vendor',{intent:'vendor-pay',purchase_id:'4'})),{status:403});
assert.equal((await route.action(args('?tab=vendors',{intent:'vendor-create'}))).data.vendorMessage,'Saved');
testActor.permissions.push('finance.journal.manage');
assert.ok((await route.loader(args('?tab=vendors&vendor=selected-vendor'))).data.vendorLedger);
await assert.rejects(route.action(args('?tab=vendors&vendor=other',{intent:'vendor-pay',purchase_id:'4'})),{status:404});
await route.action(args('?tab=vendors&vendor=selected-vendor',{intent:'vendor-post-payable',purchase_id:'4'}));
assert.equal(calls.at(-1),'payable');
await route.action(args('?tab=vendors&vendor=selected-vendor',{intent:'vendor-pay',purchase_id:'4',amount:'0.50'}));
assert.equal(calls.at(-1),'payment');
env.global=false;
await assert.rejects(route.loader(args('?tab=pos')),{status:404});
await assert.rejects(route.loader(args('?tab=catalog')),{status:404});
await assert.rejects(route.action(args('?tab=pos',{kind:'sale'})),{status:403});
await assert.rejects(route.action(args('?tab=catalog',{intent:'import-products'})),{status:403});
await assert.rejects(route.action(args('?tab=vendors',{intent:'vendor-edit'})),{status:403});
env.user=null;
await assert.rejects(route.loader(args()),{status:401});
console.log('Inventory workspace: private tab loaders, scoped dispatch, branch check, CSRF, role denial, receipt and catalog redirect passed');

const {DatabaseSync}=await import('node:sqlite');
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE jos_inventory_branches(id INTEGER, name TEXT, code TEXT, active INTEGER);
 CREATE TABLE jos_inventory_staff_branches(staff_id INTEGER,branch_id INTEGER);
 CREATE TABLE inventory_items(id INTEGER,category TEXT);
 CREATE TABLE jos_inventory_branch_stock(branch_id INTEGER,inventory_item_id INTEGER,quantity INTEGER,reserved_quantity INTEGER);
 CREATE TABLE inv_products(legacy_item_id INTEGER,tenant_id TEXT);
 INSERT INTO jos_inventory_branches VALUES(2,'Allowed','A',1),(3,'Denied','B',1);
 INSERT INTO jos_inventory_staff_branches VALUES(17,2);
 INSERT INTO inventory_items VALUES(1,'Legacy'),(2,'This tenant'),(3,'Another tenant');
 INSERT INTO inv_products VALUES(2,'tenant-fixture'),(3,'other-tenant');
 INSERT INTO jos_inventory_branch_stock VALUES(2,1,1,0),(2,2,2,0),(2,3,3,0),(3,1,4,0);`);
const sqlite={
 prepare(sql){
  const stmt=db.prepare(sql),api=bind=>({first:async()=>stmt.get(...bind)??null,all:async()=>({results:stmt.all(...bind)})});
  return {...api([]),bind:(...bind)=>api(bind)};
 }
};
const realScope=load('app/lib/inventory-workspace-scope.server.ts',{
 './installation-identity.server':{installationTenant:async env=>env.tenant},
 './master-settings-access.server':{tenantSettingsAdmin:async()=>false},
});
const categories=load('app/routes/api.jos-inventory-categories.tsx',{...policyMocks,
 '../lib/auth.server':auth,'../lib/inventory-workspace-scope.server':realScope,
});
const catArgs=branch=>({context:{cloudflare:{env:{...env,DB:sqlite,user:testActor}}},request:new Request('https://erp.test/api/jos-inventory/categories?branch_id='+branch)});
flags.inventory=false;
assert.equal((await categories.loader(catArgs(2))).status,404);
flags.inventory=true;
const allowed=await categories.loader(catArgs(2));
assert.equal(allowed.status,200);
assert.deepEqual((await allowed.json()).categories.map(row=>[row.name,row.on_hand]),[['Legacy',1],['This tenant',2]]);
assert.equal((await categories.loader(catArgs(3))).status,403);
assert.equal((await categories.loader(catArgs('2junk'))).status,400);
console.log('Inventory categories: numeric branch filtering and legacy/tenant-confined aggregation passed');
db.exec(readFileSync('migrations/enterprise/0001_inv_setup.sql','utf8'));
db.exec("INSERT INTO inv_settings(tenant_id,business_name,currency_symbol,timezone,enable_pos_profile,revision) VALUES ('a','A','BDT','UTC',0,1),('b','B','BDT','UTC',0,1)");
function bindStatement(sql,values=[]){
 const q=db.prepare(sql);
 return {bind:(...args)=>bindStatement(sql,args),first:async()=>q.get(...values)??null,all:async()=>({results:q.all(...values)}),
  execute:()=>({meta:{changes:q.run(...values).changes}})};
}
const adapter={prepare:bindStatement,async batch(statements){
 db.exec('BEGIN');
 try{const result=statements.map(s=>s.execute());db.exec('COMMIT');return result;}
 catch(e){db.exec('ROLLBACK');throw e;}
}};
const enterprise=load('app/lib/enterprise-inventory.server.ts',{'./enterprise-controls.server':{},'./installation-identity.server':{}});
const directory=load('app/lib/inventory-vendor-directory.server.ts',{'./enterprise-inventory.server':enterprise});
const vendorForm=entries=>{const f=new FormData();for(const [k,v] of Object.entries(entries))f.set(k,v);return f;};
await directory.saveInventoryVendor(adapter,'a',17,vendorForm({intent:'vendor-create',name:'Vendor 100%',phone:'555-100',email:'mail@example.invalid',status:'0'}));
await directory.saveInventoryVendor(adapter,'a',17,vendorForm({intent:'vendor-create',name:'Active vendor',status:'1'}));
await directory.saveInventoryVendor(adapter,'b',17,vendorForm({intent:'vendor-create',name:'Other vendor',status:'1'}));
const [first]=await directory.inventoryVendors(adapter,'a','%');
assert.equal(first.name,'Vendor 100%');
assert.equal((await directory.inventoryVendors(adapter,'a','other')).length,0);
assert.equal((await directory.inventoryVendors(adapter,'a','',false,'inactive')).length,1);
assert.equal((await directory.inventoryVendors(adapter,'a','',false,'active')).length,1);
assert.equal((await directory.inventoryVendors(adapter,'a','',true)).length,1);
assert.equal(await directory.inventoryVendor(adapter,'b',first.id),null);
await assert.rejects(directory.saveInventoryVendor(adapter,'a',17,vendorForm({intent:'vendor-create',name:'Bad email',email:'bad',status:'1'})),{status:400});
await assert.rejects(directory.saveInventoryVendor(adapter,'a',17,vendorForm({intent:'vendor-create',name:'Bad status',status:'2'})),{status:400});
const edit={intent:'vendor-edit',vendor_id:first.id,name:'Updated vendor',status:'1',former_name:first.name,former_phone:first.phone,former_email:first.email,former_status:'0'};
await assert.rejects(directory.saveInventoryVendor(adapter,'b',17,vendorForm(edit)),{status:409});
await directory.saveInventoryVendor(adapter,'a',17,vendorForm(edit));
await assert.rejects(directory.saveInventoryVendor(adapter,'a',17,vendorForm(edit)),{status:409});
assert.equal((await directory.inventoryVendor(adapter,'a',first.id,true)).name,'Updated vendor');
assert.equal((await directory.inventoryVendor(adapter,'a',first.id)).name,'Updated vendor');
assert.equal(db.prepare("SELECT count(*) AS count FROM inv_audit_logs WHERE entity_type='vendor'").get().count,4);
console.log('Vendor directory: search/status filters, create state, tenant isolation, validation, toggles, stale edits and audit passed');

const stockDb=new DatabaseSync(':memory:');
stockDb.exec(`CREATE TABLE inventory_items(id INTEGER PRIMARY KEY,name TEXT,category TEXT,unit TEXT,unit_price REAL,sku TEXT);
 INSERT INTO inventory_items(id,name,category,unit,unit_price) VALUES(1,'Fixture ONU','Device','Unit',10);
 CREATE TABLE staff(id INTEGER PRIMARY KEY); INSERT INTO staff VALUES(17);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,archived_at TEXT); INSERT INTO customers VALUES(29,'Test subscriber',NULL);
 CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT);
 CREATE TABLE finance_ledger_entries(id INTEGER PRIMARY KEY,direction TEXT,amount REAL,currency TEXT,entry_type TEXT,reference_type TEXT,reference_id TEXT,created_at TEXT,
 UNIQUE(reference_type,reference_id,direction));
 CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT);
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT,module TEXT,action TEXT,description TEXT);
 CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER);`);
const migrateStock=name=>stockDb.exec(readFileSync('migrations/'+name,'utf8'));
for(const name of ['2026-11-10-jos-inventory-foundation.sql','2026-11-10-jos-inventory-branch-rbac.sql',
 '2026-11-30-inventory-pos.sql','2026-11-30-accounting-journal.sql','2026-12-04-accounting-immutable-corrections.sql',
 'enterprise/0001_inv_setup.sql'])migrateStock(name);
stockDb.exec(`INSERT INTO jos_inventory_branches(id,name,code,active) VALUES(2,'Allowed','A',1);
 INSERT INTO inv_settings(tenant_id,business_name,currency_symbol,timezone,enable_pos_profile,revision)
 VALUES('a','A','BDT','UTC',0,1),('b','B','BDT','UTC',0,1);
 INSERT INTO inv_vendors(id,tenant_id,name,phone,email,status) VALUES
 ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','a','Saved vendor','','',1),
 ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','b','Other vendor','','',1),
 ('cccccccc-cccc-4ccc-8ccc-cccccccccccc','a','Inactive vendor','','',0);`);
let writes=0;
function stockStatement(query,params=[]){
 return {bind:(...args)=>stockStatement(query,args),
  first:async key=>{const row=stockDb.prepare(query).get(...params)??null;return key&&row?row[key]:row;},
  all:async()=>({results:stockDb.prepare(query).all(...params)}),
  run:()=>stockDb.prepare(query).run(...params)};
}
const stockAdapter={prepare:stockStatement,async batch(statements){
 writes++;
 stockDb.exec('BEGIN');
 try{const results=statements.map(s=>s.run());stockDb.exec('COMMIT');return results;}
 catch(error){stockDb.exec('ROLLBACK');throw error;}
}};
const finance=load('app/lib/inventory-vendor-finance.server.ts',{});
const posSales=load("app/lib/pos-sales.server.ts",{
 "./auth.server":auth,"./inventory-workspace-scope.server":{inventoryGlobalAccess:async()=>true},
 "./inventory-usage-policy.server":policyFixture,"./cascade.server":{cascade:async()=>({permission:()=>true,pathLevel:()=>3})}
});
const realPos=load('app/routes/inventory-pos.tsx',{...policyMocks,'../lib/pos-sales.server':posSales,'../lib/inventory-workspace-scope.server':{inventoryGlobalAccess:async()=>true},
 'react/jsx-runtime':jsxRuntime,'react':React,'react-router':{...fixtureRouter,redirect:location=>new Response(null,{status:302,headers:{Location:location}})},
 '../components/StudioTable':{StudioTable:({children})=>React.createElement('table',null,children)},'../components/expired-portal.css':{},
 '../lib/auth.server':auth,'../lib/installation-identity.server':{installationTenant:async()=> 'a'},
 '../lib/master-settings-access.server':{tenantSettingsAdmin:async()=>true},
 '../lib/enterprise-inventory.server':{inventorySetupAccess:async()=> 'a',readInventorySetup:async()=>null},'../lib/enterprise-public-invoice.server':{},'../lib/inventory-crm.server':{crmAvailable:async()=>false},
 '../lib/inventory-receipt-brand.server':{},'../lib/inventory-products.server':{assertPosProductScope:async()=>{},managedPosItemIds:async()=>[],visiblePosProductMetadata:async()=>[]},
 '../lib/inventory-manual-product.server':{},'../lib/inventory-industry.server':{posIndustryCodes:async()=>[]},
 '../lib/inventory-vendor-directory.server':directory,'../lib/inventory-vendor-finance.server':finance
});
const activeId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const postStock=(ref,serial,vendor_id='')=>realPos.action({
 context:{cloudflare:{env:{user:{...testActor,role:'admin'},DB:stockAdapter}}},
 request:new Request('https://erp.test/modules/inventory?tab=stock',{
  method:'POST',headers:{Origin:'https://erp.test'},
  body:new URLSearchParams({ref,kind:'purchase',branch:'2',name:'Manual supplier',item:'1',qty:'1',price:'10',serial,mac:'',vendor_id})})
});
const manual='11111111-1111-4111-8111-111111111111',linked='22222222-2222-4222-8222-222222222222';
const count=table=>stockDb.prepare('SELECT count(*) AS n FROM '+table).get().n;
const unavailable=await postStock(linked,'LINK-ONU',activeId);
assert.equal(unavailable.init.status,409);
assert.match(unavailable.data.error,/Vendor linking unavailable.*No stock was posted/);
assert.equal(writes,0);
for(const table of ['inventory_pos_documents','inventory_pos_lines','jos_inventory_serial_units','jos_inventory_stock_ledger'])
 assert.equal(count(table),0);
assert.equal((await postStock(manual,'MANUAL-ONU')).status,302);
assert.equal(stockDb.prepare('SELECT counterparty FROM inventory_pos_documents WHERE ref=?').get(manual).counterparty,'Manual supplier');
assert.equal(count('jos_inventory_serial_units'),1);
assert.equal(count('jos_inventory_stock_ledger'),1);
migrateStock('enterprise/0008_inv_vendor_purchase_links.sql');
assert.equal(count('inv_vendor_purchase_links'),0);
for(const id of ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','cccccccc-cccc-4ccc-8ccc-cccccccccccc'])
 await assert.rejects(postStock(linked,'LINK-ONU',id),{status:404});
assert.equal(writes,1);
const linkedResult=await postStock(linked,'LINK-ONU',activeId);
assert.equal(linkedResult.status,302);
assert.equal((await postStock(linked,'LINK-ONU',activeId)).headers.get('Location'),linkedResult.headers.get('Location'));
assert.equal(count('inventory_pos_documents'),2);
assert.equal(count('jos_inventory_serial_units'),2);
assert.equal(count('jos_inventory_stock_ledger'),2);
assert.equal(count('inv_vendor_purchase_links'),1);
assert.equal(stockDb.prepare('SELECT vendor_id FROM inv_vendor_purchase_links').get().vendor_id,activeId);

testActor.permissions.push('customers.view');
const saleRef='33333333-3333-4333-8333-333333333333';
const sale=()=>realPos.action({
 context:{cloudflare:{env:{user:{...testActor,role:'admin'},DB:stockAdapter}}},
 request:new Request('https://erp.test/modules/inventory?tab=pos',{
 method:'POST',headers:{Origin:'https://erp.test'},
 body:new URLSearchParams({ref:saleRef,kind:'sale',branch:'2',subscriber_id:'29',item:'1',qty:'1',price:'10',serial:'MANUAL-ONU',mac:''})})
});
assert.equal((await sale()).status,302);
assert.equal(stockDb.prepare("SELECT client_id FROM jos_inventory_serial_units WHERE serial_number='MANUAL-ONU'").get().client_id,29);
assert.equal((await sale()).status,302);
assert.equal(stockDb.prepare("SELECT count(*) n FROM jos_inventory_audit WHERE action='pos_client_assignment'").get().n,1);
console.log('PASS serial POS sale links selected ISP subscriber and duplicate receipt does not reassign.');
console.log('Stock-In POS action: absent schema fail-closed, manual purchase, active vendor linking, tenant/status isolation and receipt retry passed');

PurchaseView=realPos.InventoryPosView;
const viewFixture={selected:null,lines:[],docs:[],branches:[{id:2,name:'Allowed'}],items:[{id:1,name:'Fixture ONU'}],
 visualItems:[],submitRef:manual};
function stockMarkup(result){
 uiData={...result.data,manualRef:null,pos:viewFixture};
 return renderToStaticMarkup(React.createElement(route.default));
}
const unavailableMarkup=stockMarkup(stockWithoutLedger);
assert.match(unavailableMarkup,/Saved vendor linking is unavailable/);
assert.match(unavailableMarkup,/name="name"/);
assert.doesNotMatch(unavailableMarkup,/name="vendor_id"/);
env.user=testActor;env.global=true;
flags.pos=false;
await assert.rejects(route.loader(args('?tab=pos')),{status:404});
assert.doesNotMatch(stockMarkup(stockWithLedger),/>Fast POS<\/a>/);
flags.pos=true;
flags.industryCatalog=false;
await assert.rejects(route.loader(args('?tab=catalog')),{status:404});
await assert.rejects(route.action(args('?tab=catalog',{intent:'import-products'})),{status:404});
flags.industryCatalog=true;
const readyMarkup=stockMarkup(stockWithLedger);
assert.match(readyMarkup,/name="vendor_id"/);
assert.match(readyMarkup,/data-inventory-demo="display-only"/);
flags.serialTracking=false;
assert.doesNotMatch(stockMarkup(stockWithLedger),/DEMO-ONU-001/);
flags.serialTracking=true;

assert.match(readyMarkup,/>Vendor<\/option>/);
assert.doesNotMatch(readyMarkup,/Saved vendor linking is unavailable/);
console.log('Stock-In workspace rendering: explicit manual fallback without schema, active selector with schema passed');
assert.doesNotMatch(readyMarkup,/Cloud Storage & Quick Setup/);
assert.match(readyMarkup,/<option value="" disabled="" selected="">Select an authorized branch<\/option>/);
assert.match(readyMarkup,/<option value="" disabled="" selected="">Select an inventory item<\/option>/);
assert.match(readyMarkup,/No (?:purchase )?documents recorded in your authorized branches/);
uiData={...stockWithLedger.data,manualRef:null,pos:{...viewFixture,branches:[],items:[]}};
const emptyMarkup=renderToStaticMarkup(React.createElement(route.default));
assert.match(emptyMarkup,/No active branches available/);
assert.match(emptyMarkup,/No products available; create or import a product first/);
assert.match(emptyMarkup,/<button disabled="">(?:Post document|Record stock purchase)<\/button>/);
assert.doesNotMatch(emptyMarkup,/>Add item<\/button>/);
console.log('Inventory cleanup: no storage banner, explicit Stock-In choices, safe empty form and recent-document prompt passed');

const receiptInsert=stockDb.prepare("INSERT INTO inventory_pos_documents(tenant_id,branch_id,ref,kind,counterparty,actor_id,digest) VALUES(?,2,?,?,?,?,?)");
for(let n=0;n<52;n++)receiptInsert.run('a','sale-fixture-'+n,'sale','Synthetic sale',17,'fixture');
receiptInsert.run('b','wrong-tenant','purchase','Unrelated tenant',17,'fixture');
const readStockArgs={context:{cloudflare:{env:{user:{...testActor,role:'admin'},DB:stockAdapter}}},request:new Request('https://erp.test/modules/inventory?tab=stock')};
const scopedPurchases=await realPos.loader(readStockArgs,'purchase');
assert.deepEqual(scopedPurchases.docs.map(doc=>doc.ref),[linked,manual]);
assert.ok((await realPos.loader(readStockArgs,'sale')).docs.every(doc=>doc.kind==='sale'));
console.log('Recent receipt scope: older purchases remain visible after 52 newer sales; other tenants excluded');

const history=(customer=29,tenant="a",branches="[2]")=>posSales.clientSales(stockAdapter,{tenant,branches},customer,null,null,1);
assert.equal((await history()).rows[0].paid,null);
stockDb.exec("CREATE TABLE enterprise_staff_scopes(staff_id INTEGER)");
migrateStock("2026-12-28-pos-client-sales.sql");
migrateStock("2026-12-28-pos-client-sales.sql");
const submitSale=body=>realPos.action({...readStockArgs,request:new Request("https://erp.test/inventory/pos",{
 method:"POST",headers:{Origin:"https://erp.test"},body:new URLSearchParams(body)})});
const svc={kind:"sale",ref:crypto.randomUUID(),branch:"2",subscriber_id:"29",item:"service",service:"Installation",
 qty:"1",price:"100",serial:"",mac:"",cash:"40",record_sale:"1"};
await assert.rejects(submitSale(svc),{status:403});
testActor.permissions.push("payments.create","payments.view");
const beforeStock=stockDb.prepare("SELECT count(*) n FROM jos_inventory_stock_ledger").get().n;
assert.equal((await submitSale(svc)).status,302);
assert.equal((await submitSale(svc)).status,302);
assert.equal(stockDb.prepare("SELECT count(*) n FROM jos_inventory_stock_ledger").get().n,beforeStock);
const row=(await history()).rows[0];
assert.equal(row.paid,4000);assert.equal(row.total,10000);assert.equal(row.outstanding,6000);
assert.equal(row.unknown,1);assert.equal(row.services,10000);
assert.equal((await history(30)).rows.length,0);
assert.equal((await history(29,"b")).rows.length,0);
assert.equal((await history(29,"a","[1]")).rows.length,0);
const receive={intent:"sale-cash",ref:crypto.randomUUID(),cash:"60",document:String(row.id)};
assert.equal((await submitSale(receive)).status,302);
assert.equal((await submitSale(receive)).status,302);
assert.equal((await submitSale({...receive,ref:crypto.randomUUID()})).init.status,409);
assert.equal((await history()).rows[0].outstanding,0);
assert.equal(stockDb.prepare("SELECT sum(net_minor) paid FROM accounting_vouchers WHERE reference LIKE 'POS-%'").get().paid,10000);
assert.equal((await submitSale({...svc,ref:crypto.randomUUID(),cash:"0",subscriber_id:undefined}).catch(e=>e)).status,400);
const walk={...svc,ref:crypto.randomUUID(),name:"Test subscriber",cash:"0"};delete walk.subscriber_id;
assert.equal((await submitSale(walk)).status,302);
assert.equal((await history()).rows.length,2);
console.log("PASS client sales, legacy unknown payment, service-only stock isolation, cash balance, retry, walk-in and branch scope");
const mixed=new URLSearchParams({...svc,ref:crypto.randomUUID(),cash:"0"});
for(const [key,val] of Object.entries({item:"1",service:"",qty:"1",price:"20",serial:"LINK-ONU",mac:""}))mixed.append(key,val);
assert.equal((await submitSale(mixed)).status,302);
const mixedRow=(await history()).rows[0];
assert.equal(mixedRow.goods,2000);
assert.equal(mixedRow.services,10000);
assert.equal(mixedRow.total,12000);
assert.equal(mixedRow.paid,0);
assert.equal(stockDb.prepare("SELECT count(*) n FROM jos_inventory_stock_ledger").get().n,beforeStock+1);
mixed.set("ref",crypto.randomUUID());
assert.ok((await submitSale(mixed)).error);
assert.equal((await history()).rows.length,3);
const preset=await realPos.loader({...readStockArgs,request:new Request("https://erp.test/inventory/pos?new=sale&subscriber=29")});
assert.equal(preset.initialClient.id,29);
const doc=await realPos.loader({...readStockArgs,request:new Request("https://erp.test/inventory/pos?invoice="+mixedRow.id)});
assert.equal(doc.lines.length,2);assert.equal(doc.linkedClient.id,29);
console.log("PASS mixed invoice stock rollback, preselected client and itemized receipt");
const formHtml=renderToStaticMarkup(React.createElement(realPos.InventoryPosView,{d:preset,workspacePolicy:preset.workspacePolicy}));
assert.match(formHtml,/New Sale/);
assert.match(formHtml,/name="subscriber_id" value="29"/);
assert.match(formHtml,/Service · no stock/);
assert.match(formHtml,/Cash received/);
assert.doesNotMatch(formHtml,/Stock purchase/);
console.log("PASS sales form renders existing ISP selection, service picker and separate cash input");
const salesMonth=stockDb.prepare("SELECT strftime('%Y-%m','now','+6 hours') m").get().m;
const summary=(tenant,branches,products=true)=>posSales.currentSales(stockAdapter,{tenant,branches},salesMonth,products,true);
assert.equal((await summary("a","[2]")).products,3000);
assert.equal((await summary("a","[2]")).services,30000);
assert.equal((await summary("a","[2]",false)).products,null);
assert.equal((await summary("b","[2]")).services,0);
assert.equal((await summary("a","[1]")).products,0);
console.log("PASS masked monthly dashboard totals by line type, tenant and stock branch");

testActor.permissions=testActor.permissions.filter(p=>!p.startsWith("payments."));
migrateStock("2026-12-31-inventory-stock-issues.sql");
const bulkBuy=(ref,serials,extra={})=>submitSale({ref,kind:"purchase",branch:"2",name:"Bulk supplier",item:"1",qty:"1",price:"12.50",serial:"",mac:"",bulk_serials:serials,...extra});
const bulkRef=crypto.randomUUID(),bulkLines="BULK-1, AA:BB:CC:00:00:01\nBULK-2 aabbcc000002\nBULK-3";
assert.equal((await bulkBuy(bulkRef,bulkLines)).status,302);
assert.equal((await bulkBuy(bulkRef,bulkLines)).status,302);
const bought=stockDb.prepare("SELECT serial,mac,quantity_milli q,line_minor m FROM inventory_pos_lines WHERE serial LIKE 'BULK-%' ORDER BY line_no").all();
assert.deepEqual(bought.map(r=>[r.serial,r.mac,r.q,r.m]),[["BULK-1","AA:BB:CC:00:00:01",1000,1250],["BULK-2","AA:BB:CC:00:00:02",1000,1250],["BULK-3",null,1000,1250]]);
const beforeBad=stockDb.prepare("SELECT count(*) n FROM inventory_pos_documents").get().n;
assert.ok((await bulkBuy(crypto.randomUUID(),"BULK-9\nBULK-1")).error);
for(const bad of [["BULK-9\nBULK-9"],["BULK-9",{serial:"BULK-8"}]])assert.equal((await bulkBuy(crypto.randomUUID(),...bad).catch(e=>e)).status,400);
assert.equal(stockDb.prepare("SELECT count(*) n FROM inventory_pos_documents").get().n,beforeBad);
const walkMobile="017"+"12345678",walkIn={...walk,ref:crypto.randomUUID(),name:"Walk-in buyer",mobile:"+880 1712-345678"};
const soldTo=await submitSale(walkIn);
assert.equal(soldTo.status,302);
const walkId=soldTo.headers.get("Location").split("=")[1];
assert.equal(stockDb.prepare("SELECT mobile FROM inventory_pos_contacts WHERE document_id=?").get(Number(walkId)).mobile,walkMobile);
assert.equal((await submitSale({...walkIn,ref:crypto.randomUUID(),mobile:"0171"}).catch(e=>e)).status,400);
const walkDoc=await realPos.loader({...readStockArgs,request:new Request("https://erp.test/inventory/pos?invoice="+walkId)});
assert.equal(walkDoc.mobile,walkMobile);
assert.match(renderToStaticMarkup(React.createElement(realPos.InventoryPosView,{d:walkDoc,workspacePolicy:walkDoc.workspacePolicy})),new RegExp('data-receipt="'+walkId+'">'+walkMobile));
console.log("PASS bulk serial and MAC purchase, duplicate rejection, walk-in mobile and receipt");
