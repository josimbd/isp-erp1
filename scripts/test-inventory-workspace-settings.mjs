import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import ts from "typescript";
const sql=new DatabaseSync(":memory:");
sql.exec(`CREATE TABLE inventory_items(id INTEGER PRIMARY KEY,category TEXT,unit TEXT);
CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
 CREATE TABLE inv_audit_logs(id TEXT PRIMARY KEY,tenant_id TEXT,user_id INTEGER,action TEXT,entity_type TEXT,entity_id TEXT,revision INTEGER,
 UNIQUE(tenant_id,entity_type,revision));
 CREATE TABLE inv_categories(id TEXT PRIMARY KEY,tenant_id TEXT,name TEXT,status INTEGER,is_serialized INTEGER,UNIQUE(tenant_id,name));
 CREATE TABLE inv_master_lists(id TEXT PRIMARY KEY,tenant_id TEXT,list_type TEXT,label TEXT,status INTEGER,UNIQUE(tenant_id,list_type,label));
 INSERT INTO inv_categories VALUES('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','red','Imported category',1,0);
 INSERT INTO inv_master_lists VALUES('cccccccc-cccc-4ccc-8ccc-cccccccccccc','red','UNIT','Imported unit',1);`);
function st(query,args=[]){return {bind:(...params)=>st(query,params),
 first:async()=>sql.prepare(query).get(...args)??null,
 run:()=>/^SELECT/.test(query)?{success:true,results:sql.prepare(query).all(...args),meta:{changes:0}}:({success:true,meta:{changes:Number(sql.prepare(query).run(...args).changes)}})};}
const db={prepare:st,async batch(statements){
 sql.exec("BEGIN");try{const r=statements.map(s=>s.run());sql.exec("COMMIT");return r;}catch(e){sql.exec("ROLLBACK");throw e;}
}};
const cleanField=(form,key,max,required=true)=>{const v=String(form.get(key)??"").trim();if(v.length>max||required&&!v)throw new Response(null,{status:400});return v;};
let global=true,permission=true,actor={staffId:1};
const dependencies={
 "./auth.server":{getStaffSession:async()=>actor,hasPermission:()=>permission,isSameOrigin:r=>r.headers.get("origin")==="https://test.invalid"},
 "./inventory-workspace-scope.server":{inventoryGlobalAccess:async()=>global},
 "./enterprise-inventory.server":{cleanField},
 "./installation-identity.server":{installationTenant:async()=>"red"},
};
const compiled=ts.transpileModule(readFileSync("app/lib/inventory-workspace-settings.server.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const exports={};new Function("exports","require",compiled)(exports,name=>{assert.ok(dependencies[name],name);return dependencies[name]});
const {readInventoryWorkspaceSettings:read,saveInventoryWorkspaceSettings:save,verifyInventoryWorkspaceSettingsWrite:verify}=exports;
const form=fields=>new URLSearchParams(Object.entries(fields).map(([k,v])=>[k,String(v)]));
const input=fields=>{const f=new FormData();for(const [k,v] of form(fields))f.set(k,v);return f;};
const request=origin=>new Request("https://test.invalid",{method:"POST",headers:{origin}});
await assert.rejects(verify({},request("https://other.invalid")),{status:403});
actor=null;await assert.rejects(verify({},request("https://test.invalid")),{status:401});actor={staffId:1};
global=false;await assert.rejects(verify({},request("https://test.invalid")),{status:403});global=true;
permission=false;await assert.rejects(verify({},request("https://test.invalid")),{status:403});permission=true;
assert.equal((await verify({},request("https://test.invalid"))).tenant,"red");
assert.equal((await read(db,"red")).flags.pos,true);
assert.equal((await read(db,"red")).flags.cameraScan,false);
assert.equal((await read(db,"red")).categories[0].name,"Imported category");
assert.equal((await read(db,"red")).units[0].name,"Imported unit");
assert.deepEqual((await read(db,"blue")).categories,[]);
const rules={intent:"inventory-settings-save",revision:0,inventory:1,serialTracking:1,warrantyMonths:6,lowStockThreshold:4,receiptFooter:"Thank you"};
await assert.rejects(save(db,"red",1,input({...rules,requireMac:1})),{status:400});
await assert.rejects(save(db,"red",1,input({...rules,warrantyMonths:121})),{status:400});
const writes=await Promise.allSettled([save(db,"red",1,input(rules)),save(db,"red",1,input(rules))]);
assert.equal(writes.filter(x=>x.status==="fulfilled").length,1);
assert.equal(writes.find(x=>x.status==="rejected").reason.status,409);
assert.equal((await read(db,"red")).flags.pos,false);
assert.equal((await read(db,"blue")).flags.pos,true);
const cat={intent:"inventory-category-save",revision:1,name:"Network",active:1,isp:1,serialized:1};
const c=(await save(db,"red",1,input(cat))).categories.find(x=>x.name==="Network");
assert.equal(c.serialized,true);
await assert.rejects(save(db,"red",1,input({...cat,revision:2,name:"network"})),{status:409});
await assert.rejects(save(db,"blue",1,input({...cat,revision:0,id:c.id})),{status:404});
assert.equal((await save(db,"red",1,input({...cat,id:c.id,revision:2,active:0}))).categories.find(x=>x.id===c.id).active,false);
assert.equal((await save(db,"red",1,input({intent:"inventory-unit-save",revision:3,name:"Piece",active:1}))).units.some(x=>x.name==="Piece"),true);
const hide=input({intent:"inventory-exclusions-save",revision:4,hiddenItemId:8,hiddenBranchId:3});
await assert.rejects(save(db,"red",1,hide),{status:403});
await assert.rejects(save(db,"red",1,hide,{branchIds:[3],itemIds:[7]}),{status:400});
assert.deepEqual((await save(db,"red",1,hide,{branchIds:[3],itemIds:[8]})).hiddenItemIds,[8]);
assert.deepEqual((await read(db,"blue")).hiddenItemIds,[]);
assert.equal(sql.prepare("SELECT count(*) n FROM inv_audit_logs").get().n,5);
const storedPolicy=JSON.parse(sql.prepare("SELECT value FROM settings").get().value);
assert.ok(!("categories" in storedPolicy)&&!("units" in storedPolicy));
assert.deepEqual(storedPolicy.ispCategoryIds,[c.id]);
sql.exec("UPDATE settings SET value='not JSON';");await assert.rejects(read(db,"red"),{status:503});
sql.close();
console.log("Inventory settings: role/scope, CSRF, strict flags, validation, tenant isolation, concurrent revision, catalog entries, verified hide IDs and atomic audit PASS");
