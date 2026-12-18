import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
import {buildSync} from "esbuild";

const {outputFiles}=buildSync({stdin:{resolveDir:process.cwd(),contents:`
 export {loader,action} from "./app/routes/settings.ai-operations";
 export {hashPassword} from "./app/lib/auth.server";
 export {protectedPlatformRequest} from "./app/lib/master-settings-groups";
`},bundle:true,format:"cjs",platform:"node",jsx:"automatic",write:false,
 loader:{".css":"empty"},external:["react","react/*","react-router"]});
const mock={exports:{}};
new Function("module","exports","require",outputFiles[0].text)(mock,mock.exports,createRequire(import.meta.url));
const {loader,action,hashPassword,protectedPlatformRequest}=mock.exports;
const db=new DatabaseSync(":memory:");
db.exec(`
 CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,role TEXT,is_active INTEGER);
 CREATE TABLE hrm_staff_account_controls(staff_id INTEGER,login_enabled INTEGER,revoked_after_ms INTEGER);
 CREATE TABLE enterprise_staff_scopes(staff_id INTEGER);
 CREATE TABLE staff_branch_scopes(staff_id INTEGER);
 CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER);
 CREATE TABLE staff_auth(staff_id INTEGER,password_hash TEXT,password_salt TEXT,password_iterations INTEGER);
 CREATE TABLE system_logs(level TEXT,category TEXT,message TEXT,staff_id INTEGER,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,
  before_json TEXT,after_json TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
 INSERT INTO staff VALUES (1,'Owner','fixture','super_admin',1),(2,'Admin','fixture','admin',1),(3,'Scoped','fixture','super_admin',1);
 INSERT INTO staff_branch_scopes VALUES (3);
`);
const password="owner-synthetic-test-password";
const entry=await hashPassword(password);
db.prepare("INSERT INTO staff_auth VALUES(1,?,?,?)").run(entry.passwordHash,entry.passwordSalt,entry.iterations);
function prepare(q,args=[]){
 return {q,args,bind:(...v)=>prepare(q,v),first:async()=>db.prepare(q).get(...args)??null,
  all:async()=>({success:true,results:db.prepare(q).all(...args)}),
  run:async()=>({success:true,meta:{changes:db.prepare(q).run(...args).changes}})};
}
let blockAudit=false,revokedAtWrite=false;
const DB={prepare,batch:async rows=>{
 if(revokedAtWrite)db.exec("UPDATE staff SET is_active=0 WHERE id=1");
 db.exec("BEGIN");
 try{
  const result=[];
  for(const [index,row] of rows.entries()){
   if(blockAudit&&index===1)throw Error("synthetic audit failure");
   result.push(await row.run());
  }
  db.exec("COMMIT");return result;
 }catch(error){db.exec("ROLLBACK");throw error;}
}};
const host="https://erp.example.com";
const env={DB,PAYMENT_POLICY_MODE:"owner_standalone",CACHE:{get:async key=>/^auth:session:0{63}[123]$/.test(key)?
 JSON.stringify({staffId:Number(key.at(-1)),createdAt:100}):null,delete:async()=>{}}};
const route=({id=1,body,origin=host,environment=env,activity=false}={})=>({context:{cloudflare:{env:environment}},request:new Request(host+"/settings/ai-operations"+(activity?"?view=activity":""),{
 method:body?"POST":"GET",headers:{...(id?{Authorization:"Bearer "+"0".repeat(63)+id}:{}),
 ...(body?{"Content-Type":"application/json",Origin:origin}:{})},body:body?JSON.stringify(body):undefined})});
const read=async()=> (await loader(route())).data;
const set=async(body,options={})=>action(route({...options,body:{revision:(await read()).revision,...body}}));
assert.equal(protectedPlatformRequest("/settings/ai-operations.data","POST",new URLSearchParams()),true);
for(const id of [0,2,3])await assert.rejects(loader(route({id})),e=>e.status===(id===0?401:403));
await assert.rejects(loader(route({environment:{...env,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"isp",PAYMENT_POLICY_DB:{}}})),e=>e.status===403);
const initial=await read();
assert.equal(initial.emergencyStopped,true);
assert.equal(initial.gatewayConnected,false);
assert.equal(initial.clients.length,0);
const credentials={op:"register",label:"Fixture Codex",kind:"codex",credentialHash:"a".repeat(64),hours:24,password};
await assert.rejects(set(credentials,{origin:"https://another.example.com"}),e=>e.status===403);
assert.equal((await set({...credentials,rawToken:"never accepted"})).init.status,400);
assert.equal((await set(credentials)).data.ok,true);
const initialClient=(await read()).clients[0];
assert.equal(initialClient.grants.length,0);
assert.equal(Object.hasOwn(initialClient,"credentialHash"),false);
assert.equal(Object.hasOwn(initialClient,"credentialRevision"),false);
const grant={op:"grant",id:initialClient.id,tenant:"fixture-tenant",server:"fixture-server",account:"fixture-account",
 operation:"service.restart",mode:"approval_required",password};
assert.equal((await set({...grant,mode:"automatic"})).init.status,400);
assert.equal((await set(grant)).data.ok,true);
assert.equal((await read()).clients[0].grants[0].mode,"approval_required");
assert.equal((await set({...grant,revision:"0",mode:"blocked"})).init.status,409);
assert.equal((await set({op:"resume",password})).data.ok,true);
assert.equal((await read()).emergencyStopped,false);
blockAudit=true;
assert.equal((await set({op:"stop"})).init.status,503);
assert.equal((await read()).emergencyStopped,false,"audit failure cannot leave an unaudited policy write");
blockAudit=false;
revokedAtWrite=true;
assert.equal((await set({op:"stop"})).init.status,409);
revokedAtWrite=false;db.exec("UPDATE staff SET is_active=1 WHERE id=1");
assert.equal((await set({op:"stop"})).data.ok,true);
assert.equal((await read()).emergencyStopped,true);
assert.equal((await set({op:"rotate",id:initialClient.id,credentialHash:"b".repeat(64),hours:1,password})).data.ok,true);
assert.equal((await set({op:"revoke",id:initialClient.id})).data.ok,true);
assert.equal((await read()).clients[0].active,false);
const audits=db.prepare("SELECT * FROM erp_audit_logs").all();
assert.equal(audits.length,6);
assert.equal(audits[1].after_json.includes("approval_required"),true);
db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
 VALUES(1,'security.ai_operations.stop','security','ai_operations','foreign-receipt',?)`)
 .run(JSON.stringify({installation:"different-tenant"}));
const activity=(await loader(route({activity:true}))).data.audit;
assert.equal(activity.length,6);
assert.equal(activity.find(x=>x.action==="grant").current[0].operation,"service.restart");
assert.equal(activity.some(x=>x.subject==="foreign-receipt"),false);
assert.equal((await read()).audit,null);
assert.doesNotMatch(JSON.stringify([audits,activity,await read()]),new RegExp(`a{64}|b{64}|${password}`));
const reportToken="t".repeat(48), installation="fixture-receiver";
const setup={...env,STORAGE_VAULT_ROOT_KEY:"f".repeat(64),COLLECTOR_AI_TASK_REPORT_ENABLED:"0",
 COLLECTOR_TELEMETRY_MODE:"receiver-v1",COLLECTOR_TELEMETRY_TENANT:"owner_standalone",
 COLLECTOR_TELEMETRY_ORIGIN:"https://collector-sandbox.example.com",
 COLLECTOR_TELEMETRY_READ_TOKEN:"q".repeat(48),COLLECTOR_TELEMETRY_WRITE_TOKEN:"w".repeat(48)};
let reads=0;
const realFetch=globalThis.fetch;
globalThis.fetch=async(url,init)=>{
 reads++;
 assert.equal(url.origin,setup.COLLECTOR_TELEMETRY_ORIGIN);
 assert.equal(init.headers.Authorization,"Bearer "+reportToken);
 assert.equal(init.redirect,"error");
 const scope=createHash("sha256").update(["ai-task-report-v1","owner_standalone",installation].join("\0")).digest("hex");
 return Response.json({counts:{queued:0,running:0,paused:0,review_required:0,succeeded:0,failed:0,cancelled:0},
  observed_at_ms:Date.now(),total:0,items:[],next_offset:null},{headers:{"X-Collector-AI-Task-Scope":scope}});
};
try{
 const command={op:"report_credential",installation,readToken:reportToken,password};
 assert.equal((await set({...command,origin:"https://unapproved.example.com"},{environment:setup})).init.status,400);
 assert.equal((await set(command,{environment:setup})).data.ok,true);
 const saved=db.prepare("SELECT value FROM settings").get().value;
 assert.ok(saved.includes("hkdf-v1:"));
 assert.ok(!saved.includes(reportToken));
 const off=(await loader(route({environment:setup,activity:true}))).data;
 assert.equal(off.reportCredentialSaved,true);
 assert.equal(off.taskReport,null);
 assert.equal(reads,0);
 const on={...setup,COLLECTOR_AI_TASK_REPORT_ENABLED:"1"};
 const snapshot=(await loader(route({environment:on,activity:true}))).data;
 assert.equal(snapshot.taskReport.total,0);
 assert.equal(reads,1);
 assert.ok(!JSON.stringify(snapshot).includes(reportToken));
 assert.ok(!JSON.stringify(snapshot).includes("hkdf-v1:"));
 for(const change of [{COLLECTOR_TELEMETRY_ORIGIN:"https://changed-collector.example.com"},{STORAGE_VAULT_ROOT_KEY:"e".repeat(64)}]){
  const result=(await loader(route({environment:{...on,...change},activity:true}))).data;
  assert.equal(result.taskReport,null);
 }
 assert.equal(reads,1);
 assert.equal((await set({op:"report_disconnect"},{environment:on})).data.ok,true);
 const disconnected=(await loader(route({environment:{...on,COLLECTOR_AI_TASK_REPORT_TOKEN:reportToken,
  COLLECTOR_AI_TASK_REPORT_INSTALLATION:installation},activity:true}))).data;
 assert.equal(disconnected.taskReport,null);
 assert.equal(disconnected.reportDisconnected,true);
 assert.equal(reads,1);
 assert.ok(!JSON.stringify(db.prepare("SELECT * FROM erp_audit_logs").all()).includes(reportToken));
}finally{globalThis.fetch=realFetch;}
console.log("PASS ERP AI settings loader/action: owner and CSRF fence, default kill switch, masked credential registration/rotation/revoke, atomic grant/audit and stale state rejection.");
