import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import {validIndustryCode} from '../packages/industry-presets/validate.mjs';

function load(source,deps={}){
 const exports={};
 runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,
  {exports,Response,crypto,require(name){assert.ok(name in deps,name);return deps[name];}});
 return exports;
}
const read=path=>readFileSync(path,'utf8');
const fields=load(read('app/lib/enterprise-inventory.server.ts'),Object.fromEntries(
 [...read('app/lib/enterprise-inventory.server.ts').matchAll(/from ["']([^"']+)["']/g)].map(([,name])=>[name,{}])));
const products=load(read('app/lib/inventory-products.server.ts'),{'./enterprise-inventory.server':fields});
const {manualInventoryIndustryCode,createManualInventoryProduct:create}=load(
 read('app/lib/inventory-manual-product.server.ts'),{'./enterprise-inventory.server':fields,'./inventory-products.server':products});
assert.equal(validIndustryCode(manualInventoryIndustryCode),false);

const sql=new DatabaseSync(':memory:');
sql.exec(`CREATE TABLE inventory_items(id INTEGER PRIMARY KEY,name TEXT,category TEXT,unit TEXT,unit_price REAL);
 CREATE TABLE staff(id INTEGER PRIMARY KEY); INSERT INTO staff VALUES(1),(2);
 CREATE TABLE customers(id INTEGER PRIMARY KEY);
 CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT);
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT,module TEXT,action TEXT,description TEXT);
 CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER);`);
for(const path of ['2026-11-10-jos-inventory-foundation.sql','2026-11-10-jos-inventory-branch-rbac.sql',
 '2026-11-30-inventory-pos.sql','enterprise/0001_inv_setup.sql','enterprise/0006_inv_products.sql'])sql.exec(read('migrations/'+path));
sql.exec(`INSERT INTO jos_inventory_branches(id,name,code,active) VALUES(1,'A','a',1),(2,'B','b',0),(3,'C','c',1);
 INSERT INTO inv_settings(tenant_id,business_name,currency_symbol,timezone,enable_pos_profile,revision) VALUES('red','Red','X','UTC',0,1),('blue','Blue','X','UTC',0,1);`);
const db={prepare(statement){return {bind(...args){return {
 run(){const stmt=sql.prepare(statement);
  if(statement.trimStart().startsWith('SELECT'))return {success:true,results:stmt.all(...args),meta:{changes:0}};
  return {success:true,results:[],meta:{changes:stmt.run(...args).changes}};
 } };}};},async batch(statements){sql.exec('BEGIN');try{
 const result=statements.map(v=>v.run());sql.exec('COMMIT');return result;
 }catch(error){sql.exec('ROLLBACK');throw error;}}};
const form=(patch={})=>{const f=new FormData();for(const [k,v] of Object.entries({ref:'11111111-1111-4111-8111-111111111111',name:'Test router',
 category:'Fibre',unit:'piece',sku:'R-1',purchase:'10.50',selling:'12.15',...patch}))f.set(k,v);return f;};
const scope={tenant:'red',actor:1,branch:1};
const count=table=>sql.prepare('SELECT count(*) AS n FROM '+table).get().n;
await assert.rejects(create(db,scope,form({ref:'bad'})),{status:400});
await assert.rejects(create(db,scope,form({selling:'1.001'})),{status:400});
await assert.rejects(create(db,scope,form({name:'a\u0000b'})),{status:400});
await assert.rejects(create(db,{...scope,branch:2},form()),{status:404});
assert.equal(count('inv_products'),0);
const first=await create(db,scope,form({opening:'999'}));
assert.equal(first.created,true);
assert.equal(count('inventory_items'),1);
assert.equal(count('inv_audit_logs'),1);
assert.equal(count('inventory_pos_documents'),0);
assert.equal(count('jos_inventory_branch_stock'),0);
assert.equal(count('jos_inventory_stock_ledger'),0);
const repeat=await create(db,scope,form());
assert.equal(repeat.created,false);
assert.equal(repeat.productId,first.productId);
await assert.rejects(create(db,scope,form({sku:'Different'})),{status:409});
await assert.rejects(create(db,{...scope,actor:2},form()),{status:409});
await assert.rejects(create(db,{...scope,branch:3},form()),{status:409});
assert.equal(count('inv_audit_logs'),1);
const blue=await create(db,{...scope,tenant:'blue'},form());
assert.equal(blue.created,true);
assert.notEqual(blue.productId,first.productId);
assert.notEqual(blue.legacyItemId,first.legacyItemId);
assert.equal(count('inv_products'),2);
assert.equal(count('inventory_items'),2);
assert.equal(count('inv_audit_logs'),2);
sql.exec(`CREATE TRIGGER simulated_audit_rejection BEFORE INSERT ON inv_audit_logs
 WHEN NEW.entity_type='inventory_manual_product' BEGIN SELECT RAISE(ABORT,'audit refused'); END;`);
await assert.rejects(create(db,scope,form({ref:'22222222-2222-4222-8222-222222222222'})),/audit refused/);
assert.equal(count('inv_products'),2);
assert.equal(count('inventory_items'),2);
assert.equal(count('inv_audit_logs'),2);
sql.close();
console.log('Manual inventory: fields, inactive branch, tenant isolation, idempotency, zero stock and atomic audit rollback PASS');
