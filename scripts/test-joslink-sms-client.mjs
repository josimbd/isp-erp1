// Canonical QA invokes test entrypoints with plain Node; TS needs transformation.
import {spawnSync as runNode} from "node:child_process";
if(!process.execArgv.includes("--experimental-transform-types")){
 const child=runNode(process.execPath,["--experimental-transform-types",...process.execArgv,...process.argv.slice(1)],{stdio:"inherit"});
 process.exit(child.status??1);
}
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import {registerHooks} from "node:module";
// Two synthetic installations in one process: a client ISP and the owner host.
// No network, no real gateway, no production data.
registerHooks({resolve(spec,ctx,next){
 if(/\/auth\.server$/.test(spec))return {url:"data:text/javascript,export const getStaffSession=async()=>null;export const hasPermission=()=>false;export const isSameOrigin=()=>false;",shortCircuit:true};
 if(/^\.\.?\//.test(spec)&&!/\.(ts|tsx|js|mjs|json)$/.test(spec))return next(spec+".ts",ctx);
 return next(spec,ctx);
}});
const database=()=>{const sql=new DatabaseSync(":memory:");return {sql,db:{prepare(q){const s=sql.prepare(q);let a=[];return {bind(...x){a=x;return this},async first(){return s.get(...a)||null},async all(){return {results:s.all(...a)}},async run(){return {meta:s.run(...a)}}}},
 async batch(xs){sql.exec("BEGIN");try{const o=[];for(const x of xs)o.push(await x.run());sql.exec("COMMIT");return o}catch(e){sql.exec("ROLLBACK");throw e}}}};};
const vault=await import("../app/lib/sms-vault.server.ts");
const mapping=await import("../app/lib/sms-http-mapping.server.ts");
const client=await import("../app/lib/joslink-sms-client.server.ts");
const host=await import("../app/lib/joslink-sms-host.server.ts");
const route=await import("../app/routes/api.joslink-sms.ts");

// Host installation.
const H=database();H.sql.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)");H.sql.exec(readFileSync("migrations/2027-01-01-joslink-sms-wallet.sql","utf8"));
const hostEnv={DB:H.db,JOSLINK_SMS_HOST:"on",PAYMENT_POLICY_MODE:"owner_standalone"};
const created=await host.ownerChange(hostEnv,{op:"create",account_id:"isp-alpha",label:"Alpha ISP"},1);
await host.ownerChange(hostEnv,{op:"rate",account_id:"isp-alpha",sms_type:"non_masking",rate_paisa:30},1);
await host.ownerChange(hostEnv,{op:"credit",account_id:"isp-alpha",amount_paisa:5000,reference:"bkash-T1"},1);

// Client ISP installation with the JOSLink gateway saved as a custom HTTP gateway.
const C=database();C.sql.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);CREATE TABLE system_logs(level,category,message,staff_id)");
const clientEnv={DB:C.db,PAYMENT_POLICY_MODE:"owner_standalone",SMS_VAULT_ROOT_KEY:"c".repeat(64),SMS_APPROVED_ENDPOINTS_JSON:"{}"};
const ctx={db:C.db,tenantId:"owner_standalone",rootSecret:clientEnv.SMS_VAULT_ROOT_KEY,approvedEndpoints:{}};
assert.equal(await client.clientLink(clientEnv),null,"not linked yet");
assert.deepEqual(await client.clientView(clientEnv),{ok:false,error:"NOT_LINKED"});
const profile={name:"JOSLink SMS",user:"isp-alpha",apiKey:created.token,approvedEndpoint:"https://host.example.com/api/joslink-sms/send",transport:"mapped_http",requestMethod:"POST_JSON",
 parameterMap:JSON.stringify({to:"to",message:"message",request_id:"notificationId"}),headerMap:JSON.stringify({"X-JOSLink-Account":"user","X-JOSLink-Token":"apiKey"}),
 acceptanceRule:JSON.stringify({status:"accepted"}),rejectionRule:JSON.stringify({ok:false}),priority:"1"};
await vault.saveSmsGatewayCredentials(ctx,"custom_00000000-0000-4000-8000-000000000001",profile,1);
const link=await client.clientLink(clientEnv);
assert.deepEqual([link.origin,link.account,link.token],["https://host.example.com","isp-alpha",created.token]);
assert.ok(!JSON.stringify(C.sql.prepare("SELECT value FROM settings").all()).includes(created.token),"token is stored encrypted");

// The ERP's own mapped HTTP sender produces exactly what the host accepts.
const built=mapping.buildMappedSmsRequest(new URL(profile.approvedEndpoint),profile,["880","17","1234","5678"].join(""),"Hello","sms:abc12345");
const sent=built.init??built;const hdr=new Headers(sent.headers);
assert.equal(hdr.get("X-JOSLink-Account"),"isp-alpha");assert.equal(hdr.get("X-JOSLink-Token"),created.token);
const body=JSON.parse(sent.body);assert.deepEqual(Object.keys(body).sort(),["message","request_id","to"]);assert.equal(body.request_id,"sms:abc12345");
console.log("PASS Client link: JOSLink custom gateway found server-side, token encrypted, mapped sender matches the host contract");

// End to end: the client page's calls reach the host route through a fake network.
const calls=[];
const network=async(url,init)=>{
 const u=new URL(url);calls.push({path:u.pathname,redirect:init.redirect,account:init.headers["X-JOSLink-Account"]});
 assert.equal(u.origin,"https://host.example.com");
 const op=u.pathname.split("/").pop(),request=new Request(u,{method:init.method,headers:init.headers,body:init.body});
 const args={request,context:{cloudflare:{env:hostEnv}},params:{op}};
 return init.method==="GET"?route.loader(args):route.action(args);
};
let view=await client.clientView(clientEnv,undefined,network);
assert.deepEqual([view.ok,view.balance_paisa,view.rates[0].rate_paisa],[true,5000,30]);
assert.ok(!JSON.stringify(view).includes(created.token));
const pop=await client.clientChange(clientEnv,{op:"child-create",account_id:"alpha-pop-1",label:"POP 1"},network);
assert.equal(pop.ok,true);assert.match(pop.token,/^[A-Za-z0-9_-]{43}$/);
assert.equal((await client.clientChange(clientEnv,{op:"child-rate",account_id:"alpha-pop-1",sms_type:"non_masking",rate_paisa:45},network)).ok,true);
assert.equal((await client.clientChange(clientEnv,{op:"child-credit",account_id:"alpha-pop-1",amount_paisa:2000,reference:"cash-77"},network)).ok,true);
assert.equal((await client.clientChange(clientEnv,{op:"child-credit",account_id:"alpha-pop-1",amount_paisa:2000,reference:"cash-77"},network)).error,"REFERENCE_ALREADY_USED");
assert.equal((await client.clientChange(clientEnv,{op:"child-rate",account_id:"isp-alpha",sms_type:"non_masking",rate_paisa:1},network)).error,"OWNER_SETS_YOUR_RATE");
view=await client.clientView(clientEnv,undefined,network);
assert.deepEqual(view.children.map(c=>[c.account_id,c.balance_paisa]),[["alpha-pop-1",2000]]);
assert.ok(calls.every(c=>c.redirect==="error"&&c.account==="isp-alpha"));
// Host unreachable or off: a clear, non-secret error.
assert.deepEqual(await client.clientView(clientEnv,undefined,async()=>{throw Error("down")}),{ok:false,error:"HOST_UNREACHABLE"});
hostEnv.JOSLINK_SMS_HOST="off";
assert.equal((await client.clientView(clientEnv,undefined,network)).error,"SMS_RESALE_OFF");
console.log("PASS Client page end to end: balance and rates, POP account, POP rate, one credit per reference, ISP cannot set its own rate, host off or down");
