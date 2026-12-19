import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';

const load=(path,dependencies)=>{
 const exports={};
 const source=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 runInNewContext(source,{exports,Response,Request,URL,Headers,crypto,require(name){
  if(!Object.hasOwn(dependencies,name))throw Error('Unexpected dependency: '+name);
  return dependencies[name];
 }});
 return exports;
};
let calls=[],vendorQueries=[],vendorLinks=true;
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
const route=load('app/routes/jos-inventory.tsx',{
 'react/jsx-runtime':{},'react':{},'react-router':router,'../components/InventoryVendorsPanel':{},'../components/StudioTable':{},'../components/UnifiedSearchBar':{},'../lib/use-ui-language':{},
 '../lib/auth.server':auth,'../lib/inventory-workspace-scope.server':scope,
 '../lib/installation-identity.server':{installationTenant:async env=>env.tenant},
 '../lib/enterprise-inventory.server':{inventorySetupAccess:async env=>env.tenant,readInventorySetup:async()=>({})},
 '../lib/inventory-vendor-directory.server':{
  inventoryVendors:async(_db,tenant,search,activeOnly,status)=>{vendorQueries.push({tenant,search,activeOnly,status});return [{id:tenant,name:'Vendor',status:1}];},
  inventoryVendor:async(_db,tenant,id)=>id==='selected-vendor'?{id,tenant}:null,
  saveInventoryVendor:async(_db,tenant)=>{calls.push('vendor:'+tenant);return 'Saved';}
 },
 '../lib/inventory-vendor-finance.server':{
  readVendorPurchaseFinance:async()=>({entries:[],totals:{}}),
  postVendorPurchasePayable:async()=>{calls.push('payable');return {created:true};},
  postVendorPurchasePayment:async()=>{calls.push('payment');return {created:true};}
 },
 '../lib/inventory-products.server':{fixedProductField:value=>Math.round(Number(value)*100)},
 '../lib/inventory-manual-product.server':{createManualInventoryProduct:async(_db,target)=>{calls.push(target);return {created:true};}},
 '../lib/storage-routing-draft.server':{storageProviderKinds:['r2','oracle']},'../lib/storage-dynamic.server':{dynamicKinds:['r2','supabase']},
 './inventory-pos':{loader:async({request})=>({selected:new URL(request.url).searchParams.get('invoice')?{id:9,kind:'purchase'}:null}),action:async()=>{calls.push('pos');return new Response(null,{status:302,headers:{Location:'/inventory/pos?invoice=9'}});}},
 './inventory-industry':{loader:async()=>({data:{preset:null,options:[]}}),action:async()=>{calls.push('catalog');return new Response(null,{status:302,headers:{Location:'/inventory/industry?industry=ISP'}});}},
});
assert.equal((await route.loader(args())).data.panel,'overview');
assert.equal((await route.loader(args())).data.storageCount,3);
assert.equal((await route.loader(args('?tab=pos'))).data.canSell,true);
assert.ok((await route.loader(args('?tab=stock'))).data.manualRef);
vendorLinks=false;
const stockWithoutLedger=await route.loader(args('?tab=stock&vendor_q=router'));
assert.deepEqual(stockWithoutLedger.data.stockVendors,[{id:'tenant-fixture',name:'Vendor',status:1}]);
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
assert.equal((await route.loader(args('?tab=pos'))).data.pos,null);
assert.equal((await route.loader(args('?tab=catalog'))).data.catalog,null);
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
const categories=load('app/routes/api.jos-inventory-categories.tsx',{
 '../lib/auth.server':auth,'../lib/inventory-workspace-scope.server':realScope,
});
const catArgs=branch=>({context:{cloudflare:{env:{...env,DB:sqlite,user:testActor}}},request:new Request('https://erp.test/api/jos-inventory/categories?branch_id='+branch)});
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
