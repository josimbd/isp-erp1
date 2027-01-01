import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {DatabaseSync} from "node:sqlite";
const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
function compile(path,names,deps={}){
 const js=stripTypeScriptTypes(read(path),{mode:"strip"}).replace(/^import[^\n]*\n/gm,"").replace(/\bexport\s+(?=(?:async\s+)?(?:function|const|let|class)\b)/g,"");
 return new Function(...Object.keys(deps),js+"\nreturn {"+names.join(",")+"};")(...Object.values(deps));
}
// The real price lock runs; this fixture has no tariff tables, so no buy rate applies.
const {retailPriceJoins}=compile("app/lib/customer-package-price.server.ts",["retailPriceJoins"]);
const {belowBuyRate,priceLockMessage}=compile("app/lib/price-lock.server.ts",["belowBuyRate","priceLockMessage"],{retailPriceJoins});
const {encryptNid,decryptNid}=compile("app/lib/nid-encryption.server.ts",["encryptNid","decryptNid"]);
const {STAFF_CUSTOMER_SCOPE_SQL}=compile("app/lib/customer-branch-scope.server.ts",["STAFF_CUSTOMER_SCOPE_SQL"]);
const {installationTenant}=compile("app/lib/installation-identity.server.ts",["installationTenant"],{paymentPortalTenant:e=>e.PAYMENT_POLICY_MODE==="owner_standalone"?"owner_standalone":e.PAYMENT_POLICY_MODE==="central_managed"?e.PAYMENT_POLICY_TENANT_ID:null});
const sql=new DatabaseSync(":memory:");
sql.exec("PRAGMA foreign_keys=ON;");
sql.exec("CREATE TABLE permissions(permission_key TEXT UNIQUE,module TEXT,action TEXT,description TEXT); CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,role TEXT,department TEXT,is_active INTEGER); CREATE TABLE branches(id INTEGER PRIMARY KEY,status TEXT); CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER,status TEXT); CREATE TABLE staff_branch_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER); CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER,pop_id INTEGER); CREATE VIEW enterprise_staff_scopes AS SELECT staff_id,branch_id,pop_id FROM staff_branch_scopes UNION ALL SELECT staff_id,NULL,pop_id FROM staff_direct_pop_scopes; CREATE TABLE packages(id INTEGER PRIMARY KEY,name TEXT,price REAL,is_active INTEGER,mikrotik_router_id INTEGER); CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,branch_id INTEGER,pop_id INTEGER,is_active INTEGER); CREATE TABLE config_options(id INTEGER PRIMARY KEY,name TEXT,category TEXT,parent_id INTEGER,status TEXT); CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT); CREATE TABLE customers(id INTEGER PRIMARY KEY,client_code TEXT,phone TEXT,archived_at TEXT,mikrotik_router_id INTEGER,package_id INTEGER); CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT); CREATE TABLE website_connection_requests(request_number TEXT,applicant_name TEXT,phone TEXT,address TEXT,package_name TEXT,ip_address TEXT,latitude REAL,longitude REAL,status TEXT,created_at TEXT); CREATE TABLE tenant_installation_state(tenant_id TEXT);");
sql.exec(read("migrations/0006_customer_requests.sql"));
sql.exec(read("migrations/0151_client_request_setup.sql"));
sql.exec(read("migrations/2026-12-22-client-request-workflow.sql"));
sql.exec(read("migrations/2027-01-02-request-coverage.sql"));
const testPhoneA=['017','12345678'].join(''),testPhoneB=['018','12345678'].join(''),testLegacyPhone='017'+'0'.repeat(8);
sql.exec(`INSERT INTO staff VALUES(1,'Head','admin','management',1),(2,'Tech One','staff','field',1),(3,'Tech Two','staff','field',1),(4,'Other','staff','field',1),(5,'Inactive','staff','field',0); INSERT INTO branches VALUES(1,'active'),(2,'active'); INSERT INTO pops VALUES(1,1,'active'),(2,2,'active'),(3,NULL,'active'); INSERT INTO staff_branch_scopes VALUES(2,1,1),(3,1,1),(4,2,2),(5,1,1); INSERT INTO erp_mikrotik_routers VALUES(1,1,1,1),(2,2,2,1),(3,NULL,3,1); INSERT INTO packages VALUES(1,'Fixture package A',500,1,1),(2,'Fixture package B',400,1,2),(3,'Fixture direct pop',300,1,3); INSERT INTO config_options VALUES(1,'Zone A','zone',NULL,'active'),(2,'Sub A','sub-zone',1,'active'),(3,'Home','client-type',NULL,'active'),(4,'Fiber','connection-type',NULL,'active'); INSERT INTO customers VALUES(1,'MATCH','${testPhoneA}',NULL,1,1),(2,'WRONG-PHONE','${testPhoneB}',NULL,1,1),(3,'OTHER-POP','${testPhoneA}',NULL,2,2); INSERT INTO customer_requests(request_number,applicant_name,phone,requested_package_id) VALUES('LEGACY','Legacy fixture','${testLegacyPhone}',1);`);
function statement(q,args=[]){
 return {bind(...values){return statement(q,values);},first(){return sql.prepare(q).get(...args)??null;},all(){return {success:true,results:sql.prepare(q).all(...args)};},run(){const r=sql.prepare(q).run(...args);return {success:true,meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};}};
}
const DB={prepare:statement,batch(stmts){sql.exec("BEGIN");try{const r=stmts.map(s=>s.run());sql.exec("COMMIT");return r;}catch(e){sql.exec("ROLLBACK");throw e;}}};
const perms=["customers.create","customers.view","customers.update","customers.requests.assign","customers.export"];
let actor={staffId:1,role:"admin",permissions:perms},exportCalls=0;
const env={DB,CACHE:{},PAYMENT_POLICY_MODE:"owner_standalone",NID_ENCRYPTION_KEY:"a".repeat(64)};
const norm=v=>{const n=String(v??"").replace(/\D/g,"");return /^01[3-9]\d{8}$/.test(n)?"+880"+n.slice(1):/^8801[3-9]\d{8}$/.test(n)?"+"+n:/^1[3-9]\d{8}$/.test(n)?"+880"+n:null;};
const {requestList,saveRequest,csvCell,setupTransitionAllowed}=compile("app/lib/request-intake.server.ts",["requestList","saveRequest","csvCell","setupTransitionAllowed"],{
 // Synthetic authorization, package provider and website adapter boundaries;
 // all handler SQL, real migrations, D1 batch shape and identity cipher execute.
 getStaffSession:async()=>actor,hasPermission:(s,p)=>s.permissions.includes(p),isSameOrigin:r=>r.headers.get("origin")===new URL(r.url).origin,
 readWebsiteRequests:(_db,read)=>read(),validCalendarDate:s=>/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s)),
 customerPackages:async()=>DB.prepare("SELECT id,name,price FROM packages WHERE is_active=1").all(),encryptNid,normalizeBangladeshMobile:norm,STAFF_CUSTOMER_SCOPE_SQL,installationTenant,belowBuyRate,priceLockMessage,
 authorizeExport:async()=>{exportCalls++;return "";},markCsv:s=>s,data:(body,init)=>({data:body,status:init?.status??200,headers:init?.headers}),redirect:(where,init)=>new Response(null,{status:302,headers:{location:where,...init?.headers}})
});
const args=request=>({request,context:{cloudflare:{env}}});
async function post(fields,path="/customers/requests",origin="https://erp.example.test"){
 const body=new URLSearchParams();
 for(const [k,v] of Object.entries(fields))for(const x of Array.isArray(v)?v:[v])body.append(k,String(x));
 return saveRequest(args(new Request("https://erp.example.test"+path,{method:"POST",headers:{origin},body})));
}
const get=query=>requestList(args(new Request("https://erp.example.test/customers/requests"+(query||""))));
const record=id=>sql.prepare("SELECT r.status,r.setup_status,r.connectivity,r.assigned_to,w.* FROM customer_requests r JOIN customer_request_workflow w ON w.request_id=r.id WHERE r.id=?").get(id);
const fail=r=>assert.ok(r?.data?.error,"expected structured validation failure");
const ok=r=>assert.equal(r.status,302);
assert.equal(setupTransitionAllowed("assigned","completed","pending","new_connection"),false);
assert.equal(setupTransitionAllowed("assigned","completed","connected","new_connection"),true);
assert.equal(csvCell(" =SUM(1,2)"),"\"' =SUM(1,2)\"");
const form={applicant_name:"=Fixture Applicant",phone:testPhoneA,email:"fixture@example.test",zone_id:1,subzone_id:2,requested_package_id:1,client_type:"Home",connection_type:"Fiber",request_type:"new_connection",monthly_bill:"500",billing_day:"3",connection_charge:"100",document_type:"nid",document_number:"FIXTURE-IDENTITY",father_name:"Synthetic relative",birth_date:"2000-01-01",requested_billing_status:"Active"};
ok(await post(form));
const id=sql.prepare("SELECT id FROM customer_requests WHERE request_number<>'LEGACY'").get().id;
const initial=record(id);
assert.equal(initial.revision,0);assert.equal(initial.tenant_id,"owner_standalone");assert.equal(initial.branch_id,1);assert.equal(initial.pop_id,1);
assert.equal(await decryptNid(initial.document_ciphertext,env.NID_ENCRYPTION_KEY),"FIXTURE-IDENTITY");assert.notEqual(initial.document_ciphertext,"FIXTURE-IDENTITY");
assert.equal(initial.status,"pending");
const listed=await get();assert.ok(listed.data.requests.some(r=>r.id===id));assert.ok(listed.data.requests.every(r=>!("document_ciphertext" in r)&&!("father_name" in r)));
const edited=await get("?edit="+id);assert.equal(edited.data.editRecord.document_present,1);assert.ok(!("document_ciphertext" in edited.data.editRecord));
assert.equal(edited.data.editRecord.father_name,"Synthetic relative");
let csv=await get("?format=csv");assert.equal(exportCalls,1);let csvText=await csv.text();assert.ok(csvText.includes("\"'=Fixture Applicant\""));assert.ok(!csvText.includes("FIXTURE-IDENTITY")&&!csvText.includes("Synthetic relative"));
ok(await post({...form,intent:"edit",id,revision:0,applicant_name:"Fixture Applicant Edit",document_number:""},"/customers/requests?edit="+id));
assert.equal(record(id).revision,1);assert.equal(record(id).document_ciphertext,initial.document_ciphertext);
fail(await post({...form,intent:"edit",id,revision:0}));assert.equal(record(id).revision,1);
actor={staffId:2,role:"staff",permissions:["customers.view","customers.requests.assign","customers.create"]};
assert.equal((await get()).data.requests.length,1);assert.equal((await get()).data.editRecord,null);
await assert.rejects(get("?format=csv"),err=>err.status===403);assert.equal(exportCalls,1);
fail(await post({intent:"setup",id:1,revision:0,setup_status:"assigned",connectivity:"pending",assigned_staff_ids:[2]}));
assert.equal(sql.prepare("SELECT count(*) n FROM customer_request_workflow WHERE request_id=1").get().n,0);
const setup=(revision,ids,status,connectivity,extra={})=>post({intent:"setup",id,revision,assigned_staff_ids:ids,department:"field",setup_status:status,connectivity,...extra});
fail(await setup(1,[4],"assigned","pending"));fail(await setup(1,[5],"assigned","pending"));fail(await setup(1,[2,3],"completed","connected"));
fail(await setup(1,[2],"pending","pending"));
ok(await setup(1,[2,3],"assigned","pending"));assert.equal(record(id).assigned_staff_json,"[2,3]");assert.equal(record(id).assigned_to,2);
fail(await setup(1,[2],"assigned","pending"));fail(await setup(2,[2,3],"completed","pending"));
fail(await setup(2,[2,3],"completed","connected",{otc_state:"reported_paid"}));
ok(await setup(2,[2,3],"completed","connected"));assert.equal(record(id).setup_status,"completed");
await assert.rejects(post({intent:"decision",id,revision:3,decision:"approved"}),e=>e.status===403);
actor={staffId:1,role:"admin",permissions:perms};
ok(await post({intent:"decision",id,revision:3,decision:"approved"}));
ok(await post({intent:"otc",id,revision:4,otc_state:"reported_paid"}));assert.equal(record(id).otc_state,"reported_paid");
const link=code=>post({intent:"link_customer",id,revision:5,customer_code:code,confirm_link:"yes"});
fail(await link("WRONG-PHONE"));fail(await link("OTHER-POP"));
ok(await link("MATCH"));assert.equal(record(id).status,"converted");assert.equal(record(id).converted_customer_id,1);
fail(await link("MATCH"));assert.equal(record(id).revision,6);
sql.prepare("INSERT INTO customer_requests(request_number,applicant_name,phone,requested_package_id,request_type,status,setup_status,connectivity) VALUES('DUP','Duplicate test',?,1,'new_connection','approved','completed','connected')").run(testPhoneA);
const dup=sql.prepare("SELECT id FROM customer_requests WHERE request_number='DUP'").get().id;
sql.prepare("INSERT INTO customer_request_workflow(request_id,tenant_id,branch_id,pop_id,last_operation) VALUES(?,'owner_standalone',1,1,'fixture')").run(dup);
fail(await post({intent:"link_customer",id:dup,revision:0,customer_code:"MATCH",confirm_link:"yes"}));assert.equal(record(dup).status,"approved");
assert.equal(sql.prepare("SELECT count(*) n FROM customers").get().n,3);assert.equal(sql.prepare("SELECT phone FROM customers WHERE id=1").get().phone,testPhoneA);
assert.ok(sql.prepare("SELECT count(*) n FROM erp_audit_logs").get().n>=6);assert.ok(sql.prepare("SELECT after_json FROM erp_audit_logs").all().every(r=>!r.after_json.includes("FIXTURE-IDENTITY")));
await assert.rejects(post(form,"/customers/requests","https://foreign.example.test"),e=>e.status===403);
actor=null;await assert.rejects(get(),e=>e.status===302);
actor={staffId:1,role:"admin",permissions:perms};
env.PAYMENT_POLICY_MODE="central_managed";env.PAYMENT_POLICY_TENANT_ID="other-tenant";env.PAYMENT_POLICY_DB={};sql.exec("INSERT INTO tenant_installation_state VALUES('other-tenant')");
assert.equal((await get()).data.requests.length,0);
console.log("Client request workflow actual handler + isolated SQLite checks PASS (synthetic authorization/package adapters; no production writes).");
