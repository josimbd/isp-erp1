// An ISP placed in another Cloudflare account: JOSLink passes the request on and
// the node keeps the database. Synthetic records only.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
const require=createRequire(import.meta.url),{build}=require("esbuild");
const out=await build({stdin:{contents:`export {hostedEnv} from "./app/lib/isp-db/tenant";
export {sendToNode,nodeTenant} from "./app/lib/isp-nodes/main.server";
export {nodeRequest} from "./app/lib/isp-nodes/node.server";
export {nodeKey,nodeCronPath} from "./app/lib/isp-nodes/link.server";`,resolveDir:".",loader:"ts"},bundle:true,format:"esm",platform:"neutral",mainFields:["module","main"],write:false});
const {hostedEnv,sendToNode,nodeTenant,nodeRequest,nodeKey,nodeCronPath}=await import("data:text/javascript;base64,"+Buffer.from(out.outputFiles[0].text).toString("base64"));

const runner=sqlite=>async statements=>{
 sqlite.exec("BEGIN");
 try{
  const done=statements.map(({sql,args})=>{const results=sqlite.prepare(sql).all(...args);return {success:true,results,meta:{changes:Number(sqlite.prepare("SELECT changes() n").get().n)}};});
  sqlite.exec("COMMIT");return done;
 }catch(error){sqlite.exec("ROLLBACK");throw error;}
};
const d1=sqlite=>{
 const run=runner(sqlite),statement=(sql,args=[])=>({sql,args,bind:(...values)=>statement(sql,values),
  all:async()=>(await run([{sql,args}]))[0],run:async()=>(await run([{sql,args}]))[0],
  first:async column=>{const row=(await run([{sql,args}]))[0].results[0]??null;return column?row?.[column]??null:row;}});
 return {prepare:statement,batch:list=>run(list)};
};
const central=new DatabaseSync(":memory:");
for(const file of ["schema.sql","migrations/joslink-packages/0001_packages.sql","migrations/joslink-packages/0002_signup.sql","migrations/joslink-packages/0003_nodes.sql","migrations/joslink-packages/0004_software_payments.sql","migrations/joslink-packages/0005_portal_texts.sql"])central.exec(readFileSync("apps/control-plane/"+file,"utf8"));
const template=new DatabaseSync(":memory:");
template.exec(`CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY,name TEXT UNIQUE);INSERT INTO d1_migrations VALUES(1,'one');
CREATE TABLE roles(id INTEGER PRIMARY KEY,is_system INTEGER,created_at TEXT);INSERT INTO roles VALUES(1,1,'2027');
CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,phone TEXT,role TEXT,is_active INTEGER);
CREATE TABLE staff_auth(staff_id INTEGER PRIMARY KEY,password_hash TEXT,password_salt TEXT,iterations INTEGER);
CREATE TABLE auth_bootstrap(id INTEGER PRIMARY KEY);CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
INSERT INTO staff VALUES(1,'Installation staff','x@example.invalid','0','admin',1);`);
const root="synthetic-vault-"+"k".repeat(32);
central.exec(`INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES('alpha','Alpha Net','active'),('beta','Beta Net','active');
INSERT INTO saas_domains(hostname,tenant_id) VALUES('alpha.base.invalid','alpha'),('beta.base.invalid','beta');
INSERT INTO saas_licenses(tenant_id,term,starts_at_ms,expires_at_ms) VALUES('alpha','trial',1,${Date.now()+86_400_000}),('beta','trial',1,${Date.now()+86_400_000});
INSERT INTO saas_isp_contacts(tenant_id,owner_name,mobile,email,created_at_ms) VALUES('alpha','Synthetic Owner','${["0170","0000","001"].join("")}','owner@example.invalid',1);
INSERT INTO saas_nodes(node_id,name,origin,updated_by,updated_at_ms) VALUES('second','Second account','https://node.second.invalid','staff:1',1);
INSERT INTO saas_tenant_nodes(tenant_id,node_id) VALUES('alpha','second');`);
const main={ISP_HOSTING_MODE:"shared-v1",JOSLINK_BASE_DOMAIN:"base.invalid",ERP_INSTALL_ORIGIN:"https://erp.base.invalid",DB:d1(template),SAAS_COMMERCE_DB:d1(central),
 SMS_VAULT_ROOT_KEY:root,RESEND_API_KEY:"synthetic-mail",ISP_DATABASE:{idFromName:name=>name,get:()=>({run:async()=>[]})}};
const own=new DatabaseSync(":memory:"),opened=[];
const node={JOSLINK_NODE_ID:"second",JOSLINK_NODE_SECRET:await nodeKey(root,"second"),JOSLINK_MAIN_ORIGIN:"https://erp.base.invalid",JOSLINK_BASE_DOMAIN:"base.invalid",
 SMS_VAULT_ROOT_KEY:"node-own-"+"n".repeat(32),ISP_DATABASE:{idFromName:name=>(opened.push(name),name),get:()=>({run:runner(own)})}};
let asked=0,arrived;
const toMain=async(url,init)=>{asked++;return await nodeTenant(main,new Request(url,init))??new Response(null,{status:404});};
const toNode=async request=>{arrived=await nodeRequest(node,request,toMain);return arrived instanceof Response?arrived:new Response("served by node");};
const through=(url,init,cron)=>hostedEnv(main,new Request(url,init),undefined,(to,tenant,request)=>sendToNode(main,to,tenant,request,cron,toNode));
const count=sql=>own.prepare(sql).get().n;

const visit=await through("https://alpha.base.invalid/login?x=1",{method:"POST",body:"hello",headers:{"CF-Connecting-IP":"192.0.2.7",Cookie:"s=1","x-joslink-tenant":"beta","x-joslink-cron":"1:* * * * *"}});
assert.equal(await visit.text(),"served by node");
assert.deepEqual(opened,["alpha"],"the visitor cannot name the ISP");
assert.equal(arrived.cron,null,"or ask for the scheduled jobs");
assert.equal(arrived.request.url,"https://alpha.base.invalid/login?x=1");
assert.equal(arrived.request.headers.get("CF-Connecting-IP"),"192.0.2.7");
assert.equal(arrived.request.headers.get("Cookie"),"s=1");
assert.equal([...arrived.request.headers.keys()].filter(name=>name.startsWith("x-joslink")).length,0);
assert.equal(await arrived.request.text(),"hello");
assert.equal(arrived.env.JOSLINK_HOSTED_TENANT,"alpha");
assert.equal(arrived.env.JOSLINK_NODE_SECRET,undefined);
assert.equal(arrived.env.OTP_DEFAULT.RESEND_API_KEY,"synthetic-mail");
assert.equal(count("SELECT count(*) n FROM staff"),1,"the ISP's own first admin, nothing of the installation's");
assert.equal(own.prepare("SELECT name FROM staff").get().name,"Synthetic Owner");

await through("https://alpha.base.invalid/");
assert.equal(asked,1,"a ready ISP asks the installation nothing");
template.exec("CREATE TABLE release_extra(id INTEGER);INSERT INTO d1_migrations VALUES(2,'two')");
const later={...main,DB:d1(template)};
await hostedEnv(later,new Request("https://alpha.base.invalid/"),undefined,(to,tenant,request)=>sendToNode(later,to,tenant,request,undefined,toNode));
assert.equal(count("SELECT count(*) n FROM sqlite_master WHERE name='release_extra'"),1,"a release's new table reaches the node");

await through("https://alpha.base.invalid"+nodeCronPath,undefined,"123|*/5 * * * *");
assert.deepEqual(arrived.cron,{scheduledTime:123,cron:"*/5 * * * *"});

// Refusals: no key, a wrong key, another node's ISP, a switched-off node or ISP.
const direct=headers=>nodeRequest(node,new Request("https://node.second.invalid/",{headers}),toMain);
assert.equal((await direct({})).status,404);
assert.equal((await direct({"x-joslink-edge":"0".repeat(64),"x-joslink-host":"alpha.base.invalid","x-joslink-tenant":"alpha","x-joslink-schema":"1:1"})).status,404);
const ask=(tenant,id="second",key=node.JOSLINK_NODE_SECRET)=>nodeTenant(main,new Request("https://erp.base.invalid/__joslink/node/tenant",{method:"POST",headers:{"x-joslink-node":key},body:JSON.stringify({node:id,tenant,schema:true})}));
assert.equal((await ask("alpha")).status,200);
assert.equal((await ask("beta")).status,404,"an ISP that is not on this node");
assert.equal((await ask("alpha","second",await nodeKey(root,"third"))).status,404);
central.exec("UPDATE saas_nodes SET enabled=0");
assert.equal((await ask("alpha")).status,404);
assert.equal((await through("https://alpha.base.invalid/")).status,503,"never a second, empty database");
central.exec("UPDATE saas_nodes SET enabled=1;UPDATE saas_tenants SET state='suspended' WHERE tenant_id='alpha'");
assert.equal((await through("https://alpha.base.invalid/")).status,403,"the licence is checked before passing on");
assert.equal((await through("https://beta.base.invalid/")).JOSLINK_HOSTED_TENANT,"beta","other ISPs stay where they are");
console.log("PASS ISP nodes: request passed on, database kept on the node, only its own ISPs, off switches hold");
