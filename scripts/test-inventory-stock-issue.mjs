import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import ts from "typescript";

const sql=new DatabaseSync(":memory:");
sql.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE inventory_items(id INTEGER PRIMARY KEY,name TEXT,sku TEXT,category TEXT,unit TEXT);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,client_code TEXT,archived_at TEXT);
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,is_active INTEGER);
 CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key UNIQUE,module,action,description);
 CREATE TABLE roles(id INTEGER PRIMARY KEY,role_key TEXT);CREATE TABLE role_permissions(role_id,permission_id,allowed);
 CREATE TABLE inv_products(legacy_item_id INTEGER,tenant_id TEXT,industry_code TEXT);
 CREATE TABLE inv_audit_logs(id TEXT PRIMARY KEY,tenant_id TEXT,user_id INTEGER,action TEXT,entity_type TEXT,entity_id TEXT);
 INSERT INTO staff VALUES(1,'Admin',1),(2,'Technician',1),(3,'Former',0),(4,'Viewer',1);
 INSERT INTO customers VALUES(1,'Test Client','C-001',NULL),(2,'Archived','C-002','2026-01-01');
 INSERT INTO inventory_items VALUES(1,'Drop cable',NULL,'Fiber','m'),(2,'ONU',NULL,'Equipment','pcs'),(3,'Foreign',NULL,'Fiber','pcs');
 INSERT INTO inv_products VALUES(3,'other','ISP');`);
const migrate=name=>sql.exec(readFileSync("migrations/"+name,"utf8"));
for(const name of ["2026-11-10-jos-inventory-foundation.sql","2026-11-10-jos-inventory-branch-rbac.sql","2026-11-30-inventory-pos.sql"])migrate(name);
sql.exec(`INSERT INTO jos_inventory_branches(id,name,code) VALUES(1,'Main store','main'),(2,'POP North','pop'),(3,'Hidden','hidden');
 INSERT INTO jos_inventory_staff_branches VALUES(4,2);
 INSERT INTO inventory_pos_documents(id,tenant_id,branch_id,ref,kind,counterparty,actor_id,digest) VALUES(1,'red',1,'p1','purchase','Supplier',1,'x');
 INSERT INTO inventory_pos_lines VALUES(1,1,1,'Drop cable',NULL,NULL,100000,1500,150000),(1,2,2,'ONU','ONU-A','AA:BB:CC:DD:EE:01',1000,90000,90000),(1,3,2,'ONU','ONU-B',NULL,1000,90000,90000),(1,4,2,'ONU','ONU-C',NULL,1000,90000,90000);`);
const DB={prepare(query){const stmt=sql.prepare(query),make=args=>({bind:(...v)=>make(v),first:async key=>{const row=stmt.get(...args)??null;return key&&row?row[key]:row;},all:async()=>({results:stmt.all(...args)}),run:async()=>({success:true,meta:stmt.run(...args)})});return make([]);},
 async batch(list){sql.exec("BEGIN");try{const out=[];for(const s of list)out.push(await s.run());sql.exec("COMMIT");return out;}catch(error){sql.exec("ROLLBACK");throw error;}}};
const policy={flags:{inventory:true,stockTransfer:true,subscriberDeviceLink:true,serialTracking:true},hiddenBranchIds:[3],hiddenItemIds:[],categories:[{name:"Equipment",active:true,serialized:true}],units:[]};
const load=(path,mocks)=>{
 const exports={},source=ts.transpileModule(readFileSync(path,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 runInNewContext(source,{exports,require:name=>{assert.ok(name in mocks,name);return mocks[name];},Response,URL,crypto,TextEncoder,FormData});
 return exports;
};
const usage={inventoryPolicy:async()=>({tenant:"red",settings:policy}),inventoryUnavailable:()=>new Response(null,{status:404}),inventoryItemAllowed:(p,x)=>!p.hiddenItemIds.includes(x.id),inventorySerialRequirement:(p,c)=>p.flags.serialTracking&&c==="Equipment",inventoryProjectionPolicy:()=>({sql:"",bindings:[]})};
const scope={inventoryGlobalAccess:async(_e,s)=>s.role==="admin",inventoryProjectionFilter:async()=>({sql:" AND NOT EXISTS(SELECT 1 FROM inv_products p WHERE p.legacy_item_id=i.id AND p.tenant_id<>?)",bindings:["red"]})};
const list=load("app/lib/inventory-serial-list.ts",{});
const lib=load("app/lib/inventory-stock-issue.server.ts",{"./inventory-usage-policy.server":usage,"./inventory-workspace-scope.server":scope,"./inventory-serial-list":list,
 "./inventory-products.server":{assertPosProductScope:async()=>{}},"./inventory-manual-product.server":{manualInventoryIndustryCode:"MANUAL"},"./inventory-industry.server":{posIndustryCodes:async()=>["ISP"]}});

const pasted=list.parseSerialList("SN-1, aa-bb-cc-dd-ee-0f\nSN-2\taabbccddee10\n\nSN-3");
assert.equal(pasted.error,null);
assert.equal(pasted.units.map(u=>u.serial+"|"+u.mac).join(),"SN-1|AA:BB:CC:DD:EE:0F,SN-2|AA:BB:CC:DD:EE:10,SN-3|null");
assert.equal(list.parseSerialList("HW 001,").units[0].serial,"HW 001");
for(const bad of ["SN-1\nsn-1","SN-1,nope","SN-1,AABBCCDDEE01\nSN-2,AA:BB:CC:DD:EE:01","a,b,c,d",Array.from({length:201},(_,i)=>"S"+i).join("\n")])assert.ok(list.parseSerialList(bad).error,bad.slice(0,20));

assert.equal(await lib.stockIssueReady(DB),false);
migrate("2026-12-31-inventory-stock-issues.sql");migrate("2026-12-31-inventory-stock-issues.sql");
assert.equal(await lib.stockIssueReady(DB),true);
const ctx={env:{DB},tenant:"red",actor:1,policy};
const form=fields=>{const f=new FormData();for(const [k,v] of Object.entries(fields))f.set(k,String(v));return f;};
const issue=over=>form({ref:crypto.randomUUID(),from:1,item:1,target_kind:"client",target:1,quantity:"40.5",serials:"",note:"",...over});
const stock=(branch,item)=>sql.prepare("SELECT quantity FROM jos_inventory_branch_stock WHERE branch_id=? AND inventory_item_id=?").get(branch,item)?.quantity;
const unit=serial=>sql.prepare("SELECT status,client_id,branch_id FROM jos_inventory_serial_units WHERE serial_number=?").get(serial);
const moves=()=>sql.prepare("SELECT count(*) n FROM jos_inventory_stock_ledger").get().n;

const cable=issue();
assert.equal(await lib.issueStock(DB,ctx,cable),true);
assert.equal(await lib.issueStock(DB,ctx,cable),false);
assert.equal(stock(1,1),59.5);assert.equal(moves(),5);
cable.set("quantity","1");await assert.rejects(lib.issueStock(DB,ctx,cable),{status:409});

const denied=async(over,status)=>{const before=moves();await assert.rejects(lib.issueStock(DB,ctx,issue(over)),{status});assert.equal(moves(),before);};
await denied({quantity:"59.501"},409);
await denied({quantity:"0"},400);
await denied({target:2},404);
await denied({target_kind:"staff",target:3},404);
await denied({target_kind:"location",target:1},404);
await denied({target_kind:"location",target:3},404);
await denied({target_kind:"other"},404);
await denied({from:3},404);
await denied({item:3},404);
await denied({item:2},400);
await denied({serials:"ONU-A"},400);
await denied({item:2,serials:"ONU-A\nMISSING"},404);
await denied({item:2,serials:"ONU-A,AA:BB:CC:DD:EE:99"},404);

assert.equal(await lib.issueStock(DB,ctx,issue({item:2,serials:"ONU-A, AA:BB:CC:DD:EE:01"})),true);
assert.deepEqual({...unit("ONU-A")},{status:"assigned",client_id:1,branch_id:1});
assert.equal(await lib.issueStock(DB,ctx,issue({item:2,target_kind:"staff",target:2,serials:"ONU-B"})),true);
assert.equal(unit("ONU-B").status,"reserved");
assert.equal(await lib.issueStock(DB,ctx,issue({item:2,target_kind:"location",target:2,serials:"ONU-C"})),true);
assert.deepEqual({...unit("ONU-C")},{status:"in_stock",client_id:null,branch_id:2});
assert.equal(stock(1,2),0);assert.equal(stock(2,2),1);
await denied({item:2,serials:"ONU-B"},409);

// Mid-batch failure must leave nothing behind.
sql.exec("UPDATE jos_inventory_branch_stock SET reserved_quantity=1 WHERE branch_id=2 AND inventory_item_id=2");
await denied({from:2,item:2,serials:"ONU-C"},409);
assert.equal(unit("ONU-C").status,"in_stock");
sql.exec("UPDATE jos_inventory_branch_stock SET reserved_quantity=0 WHERE branch_id=2");

const open=await lib.openIssues({DB},ctx);
assert.deepEqual(open.map(r=>r.serial??r.open_milli),["ONU-B","ONU-A",40500]);
const back=(row,quantity)=>form({ref:crypto.randomUUID(),issue:row.issue_id,line:row.line_no,quantity});
const partial=back(open[2],"10");
assert.equal(await lib.returnStock(DB,ctx,partial),true);
assert.equal(await lib.returnStock(DB,ctx,partial),false);
assert.equal(stock(1,1),69.5);
await assert.rejects(lib.returnStock(DB,ctx,back(open[2],"30.501")),{status:409});
assert.equal(stock(1,1),69.5);
assert.equal(await lib.returnStock(DB,ctx,back(open[0],"1")),true);
assert.equal(unit("ONU-B").status,"in_stock");
await assert.rejects(lib.returnStock(DB,ctx,back(open[0],"1")),{status:409});
assert.equal(await lib.returnStock(DB,ctx,back(open[1],"1")),true);
assert.deepEqual({...unit("ONU-A")},{status:"in_stock",client_id:null,branch_id:1});
await assert.rejects(lib.returnStock(DB,{...ctx,tenant:"blue"},back(open[2],"1")),{status:404});
assert.equal((await lib.openIssues({DB},{...ctx,tenant:"blue"})).length,0);
assert.deepEqual((await lib.findIssueClients(DB,"c-00")).map(c=>c.id),[1]);
policy.flags.stockTransfer=false;await denied({target_kind:"location",target:2,quantity:1},404);policy.flags.stockTransfer=true;

const api=load("app/routes/api.jos-inventory-ledger.tsx",{"../lib/inventory-usage-policy.server":usage,"../lib/inventory-workspace-scope.server":scope,"../lib/inventory-stock-issue.server":lib,
 "../lib/auth.server":{getStaffSession:async env=>env.user,hasPermission:(s,p)=>s.permissions.includes(p)}});
const admin={role:"admin",staffId:1,permissions:["inventory.view","customers.view"]},viewer={role:"staff",staffId:4,permissions:["inventory.view"]};
const ledger=async(user,query="")=>{const r=await api.loader({context:{cloudflare:{env:{DB,user}}},request:new Request("https://erp.test/api/jos-inventory/ledger?"+query)});return {status:r.status,...await r.json().catch(()=>({}))};};
const all=await ledger(admin);
assert.equal(all.total,moves());
assert.equal(all.rows[0].type,"return");assert.equal(all.rows[0].balance,stock(1,2));
const first=all.rows.at(-1);
assert.equal(first.party,"Supplier");assert.equal(first.balance,100);
assert.equal(all.rows.find(r=>r.type==="purchase"&&r.serial==="ONU-A")?.item,"ONU");
assert.ok(all.rows.some(r=>r.type==="assignment"&&r.party==="Technician"));
assert.equal((await ledger(admin,"q=onu-c")).total,3);
assert.equal((await ledger(admin,"type=transfer_out")).total,1);
assert.equal((await ledger(admin,"to=2001-01-01")).total,0);
assert.equal((await ledger(admin,"type=drop")).status,400);
const scoped=await ledger(viewer);
assert.deepEqual([...new Set(scoped.rows.map(r=>r.branch))],["POP North"]);
assert.equal((await ledger(viewer,"branch_id=1")).status,403);
assert.equal((await ledger({...viewer,permissions:[]})).status,403);
assert.equal((await ledger(null)).status,401);
const masked=await ledger({...admin,permissions:["inventory.view"]},"type=assignment");
assert.ok(masked.rows.some(r=>r.party===null)&&!JSON.stringify(masked.rows).includes("Test Client"));
console.log("PASS stock issue to client, POP and staff, bulk serial list, returns, replay, rollback, tenant and branch scope, ledger balance and client name masking");
