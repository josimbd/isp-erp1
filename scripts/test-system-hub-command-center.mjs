import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {runInNewContext} from "node:vm";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

const require=createRequire(import.meta.url);
function load(file,imports={}){
 const code=ts.transpileModule(readFileSync(file,"utf8"),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,exports={};
 runInNewContext(code,{exports,Date,Intl,crypto,URL,Response,Request,TextEncoder,Promise,JSON,Map,Set,WeakSet,Array,Object,String,Number,Boolean,require:k=>{if(k in imports)return imports[k];if(k.startsWith("."))throw Error("Unmapped "+k+" in "+file);return require(k);}});return exports;
}
const plain=v=>JSON.parse(JSON.stringify(v));
const sql=new DatabaseSync(":memory:");
const db={prepare(q){const stmt=sql.prepare(q);let args=[];return {bind(...v){args=v;return this},async first(column){const row=stmt.get(...args)||null;return column&&row?row[column]:row},async all(){return {results:stmt.all(...args)}},async run(){return {meta:stmt.run(...args),success:true}}}},async batch(items){sql.exec("BEGIN");try{const rows=[];for(const s of items)rows.push(await s.run());sql.exec("COMMIT");return rows}catch(e){sql.exec("ROLLBACK");throw e}}};

// Tabs: eight command-center tabs cover every section exactly once.
const projections=load("app/lib/system-hub-projections.server.ts",{
 "./auth.server":{hasPermission:(actor,p)=>actor.permissions.includes(p)},
 "./master-settings-access.server":{platformSettingsOwner:async()=>true},
 "./storage-governance.server":{readStorageGovernance:async()=>({d1_bytes:1,d1_usage_percent:1})},
 "./storage-routing-draft.server":{readStorageRoutingDraft:async()=>null},
 "./collector-profiles.server":{canOperateCollector:async()=>true},
});
const tabs=load("app/lib/system-hub-tabs.ts");
assert.equal(tabs.hubTabs.length,8);
const listed=tabs.hubTabs.flatMap(t=>t.sections);
assert.deepEqual([...listed].sort(),[...projections.hubSections].sort());
assert.equal(new Set(listed).size,listed.length);
for(const section of ["branding","billing","pop-policy","gateways","hrm","ai-training"])assert.equal(projections.hubSection(section),section);
assert.equal(projections.hubSection("unknown"),"overview");
assert.equal(tabs.hubTabOf("constitution").id,"ai");assert.equal(tabs.hubTabOf("audit").id,"license");assert.equal(tabs.hubTabOf("collector").id,"collectors");

sql.exec(`
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
 CREATE TABLE customers(id INTEGER PRIMARY KEY,archived_at TEXT,is_vip INTEGER);
 CREATE TABLE package_configuration_details(package_id INTEGER PRIMARY KEY,vat_percent REAL);
 CREATE TABLE branches(id INTEGER PRIMARY KEY); CREATE TABLE pops(id INTEGER PRIMARY KEY,branch_id INTEGER);
 CREATE TABLE payment_merchant_accounts(id INTEGER PRIMARY KEY,encrypted_credentials TEXT,encryption_iv TEXT);
 CREATE TABLE hrm_attendance_devices(id INTEGER PRIMARY KEY);
 CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER);
 CREATE TABLE collector_hosts(tenant_id TEXT,enabled INTEGER,token_hash TEXT);
 CREATE TABLE enterprise_staff_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
 CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id,action,module,entity_type,entity_id,before_json,after_json,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
 INSERT INTO settings(key,value) VALUES('billing.vat.preset.v1.fixture','{"rate":5,"mode":"excluded"}'),('auto_off_enabled','true'),('auto_off_grace_days','3'),('billing.prorate_activation_cycle','1'),('sms_module_enabled','1');
 INSERT INTO customers VALUES(1,NULL,1),(2,NULL,0),(3,'2026-01-01',1);
 INSERT INTO branches VALUES(1),(2); INSERT INTO pops VALUES(1,1),(2,1),(3,2);
 INSERT INTO payment_merchant_accounts VALUES(1,'x','y'),(2,NULL,NULL);
 INSERT INTO erp_mikrotik_routers VALUES(1,1),(2,0);
`);
const hub=permissions=>({env:{DB:db},tenant:"fixture",actor:{staffId:1,role:"admin",permissions}});
const metrics=p=>plain(Object.fromEntries(p.metrics.map(m=>[m.label,m.value])));
const links=p=>plain(p.links.map(l=>l.to));
let p=await projections.hubProjection(hub(["settings.billing_grace.manage","billing.vat.manage","roles.manage","billing.view"]),"billing");
assert.deepEqual(metrics(p),{"ISP VAT preset":"5% · VAT Excluded","Automatic Internet OFF":"On","Internet OFF grace days":3,"Billing suspension grace days":7,"Pro-rata first bill":"On","VIP clients (never auto OFF)":1});
assert.deepEqual(links(p),["/settings/billing-grace","/settings/master","/configuration/package","/billing/run"]);
// Links follow each native module's own permission; optional metrics appear with their migrations.
p=await projections.hubProjection(hub([]),"billing");assert.deepEqual(links(p),[]);
sql.exec("ALTER TABLE package_configuration_details ADD COLUMN vat_exempt INTEGER NOT NULL DEFAULT 0; INSERT INTO package_configuration_details VALUES(1,0,1),(2,5,0); INSERT INTO settings VALUES('billing.free_zero_invoice','1',NULL)");
p=await projections.hubProjection(hub([]),"billing");assert.equal(metrics(p)["No VAT packages"],1);assert.equal(Object.hasOwn(metrics(p),"Free clients ৳0 record"),false);
p=await projections.hubProjection(hub(["branches.view"]),"pop-policy");assert.deepEqual(metrics(p),{Branches:2,POPs:3});assert.deepEqual(links(p),["/branches","/settings/enterprise-control"]);
p=await projections.hubProjection(hub(["payment.view","roles.manage"]),"gateways");assert.deepEqual(metrics(p),{"Encrypted payment profiles":1,"SMS module":"On"});assert.deepEqual(links(p),["/settings/payments","/settings/sms-management"]);
p=await projections.hubProjection(hub(["ui.customize"]),"branding");assert.deepEqual(links(p),["/settings/customizer","/settings/invoice-brand"]);
p=await projections.hubProjection(hub([]),"hrm");assert.deepEqual(metrics(p),{"Attendance devices":0});assert.deepEqual(links(p),["/modules/hrm-locations"]);
p=await projections.hubProjection(hub([]),"collector");assert.equal(metrics(p)["Active MikroTik routers"],1);assert.ok(links(p).includes("/network/olt-snmp-monitoring"));
// The AI tab hides counts until the AI schema exists, then reports them.
p=await projections.hubProjection(hub([]),"ai-training");assert.deepEqual(metrics(p),{});assert.deepEqual(links(p),["/settings/ai-command-center"]);

// Built-in AI training: one content store, an owner ON/OFF switch, and no paid provider.
sql.exec(readFileSync("migrations/2026-12-27-ai-command-center.sql","utf8"));
sql.exec("INSERT INTO ai_command_settings(tenant_id,enabled) VALUES('fixture',1)");
const brain=load("app/lib/ai-command/local-brain.server.ts",{
 "./identity.server":{aiCommandScope:async()=>{throw Error("unused")},aiCommandJson:(body,status=200)=>Response.json(body,{status}),aiCommandInput:async()=>({})},
 "./builtin-guides":load("app/lib/ai-command/builtin-guides.ts"),
});
const owner={db,tenant:"fixture",actor:{staffId:1},canConfigure:true,settings:{control_level:1,revision:1}};
const staff={...owner,actor:{staffId:2},canConfigure:false};
const status=async promise=>{try{await promise;return 200}catch(e){if(e instanceof Response)return e.status;throw e;}};
const policy={scope_kind:"TENANT",kind:"POLICY",category:"Billing",title_bn:"বিল কবে দিতে হয়",title_en:"When is the bill due",guidance_bn:"প্রতি মাসের ১০ তারিখের মধ্যে।",guidance_en:"By the 10th of each month."};
const countDrafts=()=>Number(sql.prepare("SELECT count(*) n FROM ai_learned_solutions").get().n);
assert.equal(await status(brain.readLocalMemory(owner,true)),503,"New training must not render without its schema");
assert.equal(await status(brain.draftLocalMemory(owner,policy)),503,"A typed draft must not silently lose its kind");
assert.equal(countDrafts(),0);
assert.deepEqual(plain(await brain.readLocalMemory(owner)),[],"Legacy native memory remains compatible before training migration");
sql.exec(readFileSync("migrations/2027-01-01-system-hub-ai-training.sql","utf8"));
sql.exec(readFileSync("migrations/2027-01-01-system-hub-ai-training.sql","utf8"));
sql.exec("CREATE TRIGGER synthetic_metadata_failure BEFORE INSERT ON ai_training_knowledge WHEN NEW.solution_id='fixture-atomic' BEGIN SELECT RAISE(ABORT,'synthetic fixture'); END");
await assert.rejects(brain.draftLocalMemory(owner,{...policy,solution_id:"fixture-atomic"}),/synthetic fixture/);
assert.equal(countDrafts(),0,"Draft and metadata must roll back together");
sql.exec("DROP TRIGGER synthetic_metadata_failure");
const draft=await brain.draftLocalMemory(owner,policy);
assert.equal(await status(brain.draftLocalMemory(owner,{scope_kind:"TENANT",kind:"SECRET",category:"x",title_bn:"x",title_en:"x",guidance_bn:"x",guidance_en:"x"})),400);
await brain.approveLocalMemory(owner,{solution_id:draft.solution_id,version:draft.version,content_digest:draft.content_digest});
let memory=plain(await brain.readLocalMemory(owner,true));
assert.equal(memory.length,1,"Invalid kind must leave no draft");
const entry=memory.find(r=>r.solution_id===draft.solution_id);
assert.deepEqual([entry.kind,entry.enabled,entry.knowledge_revision,entry.status],["POLICY",1,1,"APPROVED"]);
let answer=await brain.runLocalChat(owner,{message:"When is the bill due",request_id:"req-1",language:"en"});
assert.equal(answer.source,"LOCAL_APPROVED_MEMORY");assert.equal(answer.cost_usd_micros,0);
// Only the owner can switch knowledge, and a stale screen cannot overwrite a newer switch.
assert.equal(await status(brain.toggleLocalMemory(staff,{solution_id:draft.solution_id,enabled:false,revision:1})),403);
assert.equal(await status(brain.toggleLocalMemory(owner,{solution_id:draft.solution_id,enabled:false,revision:0})),409);
assert.equal(await status(brain.toggleLocalMemory(owner,{solution_id:"missing",enabled:false,revision:0})),404);
assert.equal(await status(brain.toggleLocalMemory(owner,{solution_id:draft.solution_id,enabled:"no",revision:1})),400);
const off=plain(await brain.toggleLocalMemory(owner,{solution_id:draft.solution_id,enabled:false,revision:1}));
assert.deepEqual([off.enabled,off.revision],[0,2]);
assert.equal(sql.prepare("SELECT count(*) n FROM erp_audit_logs WHERE action='ai.knowledge.toggle' AND entity_id=?").get(draft.solution_id).n,1);
answer=await brain.runLocalChat(owner,{message:"When is the bill due",request_id:"req-2",language:"en"});
assert.equal(answer.source,"LOCAL_NO_MATCH","A switched-OFF entry is never used for answers");
memory=plain(await brain.readLocalMemory(owner,true));
assert.equal(memory.find(r=>r.solution_id===draft.solution_id).enabled,0,"The owner still sees switched-OFF entries to turn them back on");
assert.equal(plain(await brain.readLocalMemory(owner)).some(r=>r.solution_id===draft.solution_id),false,"Native memory omits switched-OFF entries; only the unlocked Training owner sees the switch");
assert.equal(plain(await brain.readLocalMemory(staff)).some(r=>r.solution_id===draft.solution_id),false);
await brain.toggleLocalMemory(owner,{solution_id:draft.solution_id,enabled:true,revision:2});
answer=await brain.runLocalChat(owner,{message:"বিল কবে দিতে হয়",request_id:"req-3",language:"bn"});
assert.equal(answer.answer,"প্রতি মাসের ১০ তারিখের মধ্যে।");
// Switch history is kept: no deletes, identity and revision only move forward.
assert.throws(()=>sql.exec("DELETE FROM ai_training_knowledge"),/Switch the knowledge entry OFF/);
assert.throws(()=>sql.exec("UPDATE ai_training_knowledge SET revision=1"),/append-only/);
p=await projections.hubProjection(hub([]),"ai-training");assert.deepEqual(metrics(p),{"Approved knowledge":1,"Switched OFF":0});

// The new training surface requires the existing current owner Hub grant in addition
// to native AI permissions; the legacy memory surface remains available as before.
let currentHubUnlocked=false,currentHubTenant="fixture",currentHubActor=1;
const route=load("app/routes/api.ai-command.memory.ts",{
 "../lib/ai-command/identity.server":{aiCommandScope:async()=>owner},
 "../lib/system-hub-access.server":{hubStatus:async()=>({c:{tenant:currentHubTenant,actor:{staffId:currentHubActor}},status:{unlocked:currentHubUnlocked}})},
 "../lib/ai-command/local-brain.server":{...brain,readLocalJson:async request=>request.json()},
});
const context={cloudflare:{env:{}}},nativeUrl="https://example.test/api/ai-command/memory",trainingUrl=nativeUrl+"?surface=system-hub";
const get=url=>route.loader({context,request:new Request(url)});
const post=(url,body)=>route.action({context,request:new Request(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)})});
assert.equal((await get(nativeUrl)).status,200);
assert.equal((await get(trainingUrl)).status,403);
assert.equal((await post(trainingUrl,policy)).status,400,"An operation must be specified");
assert.equal((await post(trainingUrl,{operation:"draft",...policy})).status,403);
assert.equal((await post(nativeUrl,{operation:"draft",...policy})).status,403);
assert.equal(countDrafts(),1);
currentHubUnlocked=true;
currentHubTenant="other";assert.equal((await get(trainingUrl)).status,403);
currentHubTenant="fixture";currentHubActor=2;assert.equal((await get(trainingUrl)).status,403);
currentHubActor=1;assert.equal((await get(trainingUrl)).status,200);
const {kind:ignoredKind,...untyped}=policy;
assert.equal((await post(trainingUrl,{operation:"draft",...untyped})).status,400);
assert.equal((await post(trainingUrl,{operation:"draft",...policy})).status,200);
assert.equal(countDrafts(),2);


// The main sidebar keeps BTRC Reports and Network SNMP/OLT; the hub only links to them.
const nav=readFileSync("app/lib/ui-navigation.ts","utf8")+readFileSync("app/root.tsx","utf8");
assert.match(nav,/olt-snmp-monitoring/);assert.match(nav,/btrc/i);
console.log("PASS System Hub command center: 8 tabs, permission-gated native links, AI knowledge switch");
