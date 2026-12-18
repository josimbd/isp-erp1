import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import seeds from '../packages/industry-presets/starter-catalog.json' with {type:'json'};
import {marketPresets,starterPresets} from '../packages/industry-presets/starter.mjs';
import * as validation from '../packages/industry-presets/validate.mjs';
import {industryPresets} from '../apps/control-plane/industry-presets.mjs';

const presets=starterPresets(seeds);
const market=marketPresets(seeds);
const industries=market.filter(p=>!['ALL_ACCESS','FRESH_BLANK'].includes(p.code));
assert.equal(industries.length,25);
assert.equal(new Set(industries.map(p=>p.code)).size,25);
let categoryCount=0,productCount=0;
for(const preset of industries){const parsed=validation.parseIndustryPreset(preset.specification);
 categoryCount+=parsed.categories.length;productCount+=parsed.products.length;
 assert.ok(parsed.categories.length>=8&&parsed.categories.length<=12);
 assert.ok(parsed.products.length>=40&&parsed.products.length<=50);
 assert.ok(parsed.products.every(p=>p.image_path));
}
assert.ok(categoryCount>=150&&productCount>=1000);
for(const previous of presets.slice(0,-1)){
 const expanded=validation.parseIndustryPreset(industries.find(p=>p.code===previous.code).specification);
 assert.deepEqual(expanded.products.slice(0,15),validation.parseIndustryPreset(previous.specification).products);
}
assert.equal(presets.length,17);
assert.equal(new Set(presets.map(p=>p.code)).size,17);
for(const preset of presets.slice(0,-1)){
 const parsed=validation.parseIndustryPreset(preset.specification);
 assert.equal(parsed.products.length,15);
 assert.ok(parsed.products.every(p=>p.image_path));
}
const malicious=JSON.parse(presets[0].specification);
malicious.products[0].image_path='M1 2" onload="alert(1)';
assert.throws(()=>validation.parseIndustryPreset(JSON.stringify(malicious)),/illustration/);

const sqlite=new DatabaseSync(':memory:');
sqlite.exec(`CREATE TABLE saas_tenants(tenant_id TEXT PRIMARY KEY,state TEXT);
 CREATE TABLE saas_licenses(tenant_id TEXT PRIMARY KEY,starts_at_ms INTEGER,expires_at_ms INTEGER);
 INSERT INTO saas_tenants VALUES('shop','active'),('other','active'),('all','active'),('expired','active');
 INSERT INTO saas_licenses VALUES('shop',0,NULL),('other',0,NULL),('all',0,NULL),('expired',0,1);`);
const controlSql=readFileSync('apps/control-plane/migrations/2026-12-19-inv-industry.sql','utf8');
sqlite.exec(controlSql);
sqlite.exec(controlSql);
for(const p of presets)sqlite.prepare('INSERT INTO inv_industry_presets(code,title,specification) VALUES(?,?,?)').run(p.code,p.title,p.specification);
sqlite.exec("INSERT INTO inv_tenant_licenses(tenant_id,assigned_industry_code,updated_by) VALUES('shop','ISP','owner'),('other','GROCERY','owner'),('all','ALL_ACCESS','owner'),('expired','ISP','owner')");
const registry={prepare(sql){return {bind(...args){return {first:async()=>sqlite.prepare(sql).get(...args)??null,all:async()=>({results:sqlite.prepare(sql).all(...args)}),run:async()=>({meta:{changes:sqlite.prepare(sql).run(...args).changes}})};}};},
 async batch(statements){sqlite.exec('BEGIN');try{const results=[];for(const stmt of statements)results.push(await stmt.run());sqlite.exec('COMMIT');return results;}catch(error){sqlite.exec('ROLLBACK');throw error;}}};
const origin='https://master.fixture.invalid';
const reply=(body,status,headers)=>new Response(body,{status,headers});
const manage=(fields,source=origin)=>industryPresets(new Request(origin+'/tenants/industry-presets',{method:'POST',headers:{Origin:source},body:new URLSearchParams(fields)}),registry,'owner',origin,reply,r=>r.formData(),String);
// Verify the actual loader populates a clean registry, not just the in-memory seed generator.
const fresh=new DatabaseSync(':memory:');
fresh.exec(controlSql);
const freshRegistry={prepare(sql){return {bind(...params){return ()=>fresh.prepare(sql).run(...params);}};},
 async batch(statements){fresh.exec('BEGIN');try{const results=statements.map(write=>write());fresh.exec('COMMIT');return results;}catch(error){fresh.exec('ROLLBACK');throw error;}}};
for(let i=0;i<2;i++){
 const request=new Request(origin+'/tenants/industry-presets',{method:'POST',headers:{Origin:origin},body:new URLSearchParams({intent:'install'})});
 assert.equal((await industryPresets(request,freshRegistry,'owner',origin,reply,r=>r.formData(),String)).status,303);
}
const installed=fresh.prepare(`SELECT COUNT(*) AS industries, SUM(json_array_length(specification,'$.categories')) AS categories,
 SUM(json_array_length(specification,'$.products')) AS products FROM inv_industry_presets WHERE code NOT IN ('FRESH_BLANK','ALL_ACCESS')`).get();
assert.deepEqual(Object.values(installed),[industries.length,categoryCount,productCount]);
assert.equal(fresh.prepare("SELECT json_array_length(specification,'$.products') AS n FROM inv_industry_presets WHERE code='FRESH_BLANK'").get().n,0);
fresh.close();
assert.equal((await manage({intent:'assign',tenant:'shop',code:'GROCERY'},'https://other.fixture.invalid')).status,403);
assert.equal((await manage({intent:'assign',tenant:'missing',code:'ISP'})).status,404);
assert.equal((await manage({intent:'assign',tenant:'shop',code:'ISP'})).status,303);
assert.equal((await manage({intent:'save',code:'ISP',title:'Edited ISP',active:'on',specification:presets[0].specification})).status,303);
assert.equal(sqlite.prepare("SELECT title FROM inv_industry_presets WHERE code='ISP'").get().title,'Edited ISP');
const beforeAssignments=sqlite.prepare('SELECT tenant_id,assigned_industry_code FROM inv_tenant_licenses ORDER BY tenant_id').all();
assert.equal((await manage({intent:'install'})).status,303);
assert.equal((await manage({intent:'install'})).status,303);
assert.deepEqual(sqlite.prepare('SELECT tenant_id,assigned_industry_code FROM inv_tenant_licenses ORDER BY tenant_id').all(),beforeAssignments);
assert.equal(validation.parseIndustryPreset(sqlite.prepare("SELECT specification FROM inv_industry_presets WHERE code='ISP'").get().specification).products.length,15);
assert.equal(validation.parseIndustryPreset(sqlite.prepare("SELECT specification FROM inv_industry_presets WHERE code='GROCERY'").get().specification).products.length,50);
assert.equal((await manage({intent:'save',code:'FRESH_BLANK',title:'Not blank',active:'on',specification:presets[0].specification})).status,400);
sqlite.exec("INSERT INTO saas_tenants VALUES('blank','active'); INSERT INTO saas_licenses VALUES('blank',0,NULL);");
assert.equal((await manage({intent:'assign',tenant:'blank',code:'FRESH_BLANK'})).status,303);
const exports={};
runInNewContext(ts.transpileModule(readFileSync('app/lib/inventory-industry.server.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,Response,crypto,require(name){
 if(name.endsWith('/validate.mjs'))return validation;
 throw Error(name);
}});
const {entitledIndustryCatalog:catalog}=exports;
const env={DB:{},PAYMENT_POLICY_DB:registry,PAYMENT_POLICY_MODE:'central_managed'};
const shop=await catalog(env,'shop',null);
assert.equal(shop.preset.products[0].name,'Fiber ONT');
assert.equal(shop.options.length,0);
await assert.rejects(catalog(env,'shop','GROCERY'),{status:404});
await assert.rejects(catalog(env,'other','ISP'),{status:404});
assert.equal(await catalog(env,'expired','ISP'),null);
assert.equal(await catalog(env,'unknown','ISP'),null);
assert.equal(await catalog({...env,DB:registry},'shop',null),null);
assert.equal((await catalog(env,'all',null)).options.length,25);
assert.equal((await catalog(env,'blank',null)).preset.products.length,0);
await assert.rejects(catalog(env,'blank','ISP'),{status:404});
assert.equal((await catalog(env,'all','GROCERY')).preset.products[0].name,'Basmati rice');
sqlite.exec("UPDATE inv_tenant_licenses SET assigned_industry_code='GROCERY' WHERE tenant_id='shop'");
await assert.rejects(catalog(env,'shop','ISP'),{status:404});
sqlite.exec("UPDATE inv_industry_presets SET active=0 WHERE code='GROCERY'");
assert.equal(await catalog(env,'shop',null),null);
await assert.rejects(catalog(env,'all','GROCERY'),{status:404});
sqlite.close();
const local=new DatabaseSync(':memory:');
local.exec(readFileSync('migrations/enterprise/0001_inv_setup.sql','utf8'));
local.exec("INSERT INTO inv_settings(tenant_id,business_name,currency_symbol,timezone,enable_pos_profile,revision) VALUES('shop','Existing','X','UTC',0,1)");
local.exec(readFileSync('migrations/enterprise/0005_inv_industry.sql','utf8'));
assert.equal(local.prepare('SELECT business_name FROM inv_settings').get().business_name,'Existing');
assert.equal(local.prepare('SELECT assigned_industry_code FROM inv_settings').get().assigned_industry_code,null);
local.exec("INSERT INTO inv_settings(tenant_id,business_name,currency_symbol,timezone,enable_pos_profile,revision) VALUES('other','Other','X','UTC',0,1)");
const tenantDb={prepare(sql){return {bind(...params){return ()=>({meta:{changes:local.prepare(sql).run(...params).changes}});}};},
 async batch(stmts){local.exec('BEGIN');try{const r=stmts.map(s=>s());local.exec('COMMIT');return r;}catch(e){local.exec('ROLLBACK');throw e;}}};
const {importIndustryDefaults}=exports;
const defaults={categories:['Test category'],units:['Test unit'],warranties:[{name:'Test coverage',days:90}]};
const added=await importIndustryDefaults(tenantDb,'shop',1,'ISP',defaults);
assert.deepEqual(Object.values(added),[1,1,1]);
local.exec("UPDATE inv_warranty_policies SET duration_days=30,status=0 WHERE tenant_id='shop'");
const repeated=await importIndustryDefaults(tenantDb,'shop',1,'ISP',defaults);
assert.deepEqual(Object.values(repeated),[0,0,0]);
assert.deepEqual(Object.values(local.prepare('SELECT duration_days,status FROM inv_warranty_policies').get()),[30,0]);
assert.equal(local.prepare("SELECT COUNT(*) AS n FROM inv_categories WHERE tenant_id='other'").get().n,0);
await assert.rejects(importIndustryDefaults(tenantDb,'shop',1,'ISP',{...defaults,categories:['Must roll back'],warranties:[{name:'Invalid',days:0}]}));
assert.equal(local.prepare("SELECT COUNT(*) AS n FROM inv_categories WHERE name='Must roll back'").get().n,0);
local.close();
console.log(`Industry presets: ${industries.length} industries, ${categoryCount} category entries and ${productCount} products; upgrade, blank start, isolation and rollback passed`);

const stock=new DatabaseSync(':memory:');
stock.exec(`CREATE TABLE inventory_items(id INTEGER PRIMARY KEY,name TEXT,category TEXT,unit TEXT,unit_price REAL);
CREATE TABLE staff(id INTEGER PRIMARY KEY); INSERT INTO staff VALUES(1);
CREATE TABLE customers(id INTEGER PRIMARY KEY);
CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT);
CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT,module TEXT,action TEXT,description TEXT);
CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER);`);
for(const file of ['2026-11-10-jos-inventory-foundation.sql','2026-11-10-jos-inventory-branch-rbac.sql','2026-11-30-inventory-pos.sql','enterprise/0001_inv_setup.sql','enterprise/0006_inv_products.sql','enterprise/0006_inv_products.sql'])stock.exec(readFileSync(`migrations/${file}`,'utf8'));
stock.exec(`INSERT INTO jos_inventory_branches(id,name,code,active) VALUES(1,'Fixture','fixture',1);
INSERT INTO inv_settings(tenant_id,business_name,currency_symbol,timezone,enable_pos_profile,revision) VALUES('shop','Shop','X','UTC',0,1),('other','Other','X','UTC',0,1);`);
const productsApi={};
runInNewContext(ts.transpileModule(readFileSync('app/lib/inventory-products.server.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports:productsApi,Response,crypto,TextEncoder,File,FormData,btoa,require(name){
 if(name==='./enterprise-inventory.server')return {cleanField:(form,key)=>form.get(key)};
 throw Error(name);
}});
const stockDb={prepare(sql){return {bind(...params){return {write:()=>({meta:{changes:stock.prepare(sql).run(...params).changes}}),first:async()=>stock.prepare(sql).get(...params)??null};}};},
 async batch(stmts){stock.exec('BEGIN');try{const r=stmts.map(s=>s.write());stock.exec('COMMIT');return r;}catch(e){stock.exec('ROLLBACK');throw e;}}};
const {importPresetProducts,editPresetProduct,assertPosProductScope,parsePresetPriceSheet}=productsApi;
const productPreset={products:[{key:'fiber',name:'Fiber kit',category:'Networking',unit:'piece',image_path:null}]};
const form=fields=>{const f=new FormData();Object.entries(fields).forEach(([k,v])=>f.set(k,v));return f;};
const input=form({branch:'1','purchase:fiber':'4.25','selling:fiber':'8','opening:fiber':'3.75'});
const sheet=parsePresetPriceSheet('[ ["fiber","4.25","8","3.75"] ]',productPreset,'1');
assert.equal(sheet.form.get('opening:fiber'),'3.75');
assert.throws(()=>parsePresetPriceSheet('[["other","4","8","3"]]',productPreset,'1'),{status:400});
assert.throws(()=>parsePresetPriceSheet('[["fiber",0,8,3]]',productPreset,'1'),{status:400});
assert.equal((await importPresetProducts(stockDb,'shop',1,'ISP',productPreset,input)).products,1);
assert.equal((await importPresetProducts(stockDb,'shop',1,'ISP',productPreset,input)).products,0);
assert.equal(stock.prepare('SELECT quantity FROM jos_inventory_branch_stock').get().quantity,3.75);
assert.equal(stock.prepare('SELECT count(*) AS n FROM jos_inventory_stock_ledger').get().n,1);
const created=stock.prepare('SELECT * FROM inv_products').get();
await assert.rejects(assertPosProductScope(stockDb,'other',[created.legacy_item_id],['ISP']),{status:404});
await assert.rejects(assertPosProductScope(stockDb,'shop',[created.legacy_item_id],['GROCERY']),{status:404});
await assertPosProductScope(stockDb,'shop',[created.legacy_item_id],['ISP']);
const edit=form({product:created.id,revision:'1',name:'New name',category:'Networking',unit:'piece',purchase:'5',selling:'9'});
const badImage=form(Object.fromEntries(edit));badImage.set('image',new File(['<svg/>'],'fake.png'));
await assert.rejects(editPresetProduct(stockDb,'shop',1,'ISP',badImage),{status:415});
edit.set('image',new File([Uint8Array.from([137,80,78,71,13,10,26,10,0,0,0,0])],'tiny.png'));
await assert.rejects(editPresetProduct(stockDb,'other',1,'ISP',edit),{status:409});
await editPresetProduct(stockDb,'shop',1,'ISP',edit);
await assert.rejects(editPresetProduct(stockDb,'shop',1,'ISP',edit),{status:409});
assert.equal(stock.prepare('SELECT name FROM inventory_items').get().name,'New name');
assert.match(stock.prepare('SELECT image_url FROM inv_products').get().image_url,/^data:image\/png;base64,/);
assert.equal(stock.prepare('SELECT item_name FROM inventory_pos_lines').get().item_name,'Fiber kit');
stock.close();
console.log('Preset POS import: existing receipt/ledger triggers, idempotency, tenant scope and immutable receipt history passed');