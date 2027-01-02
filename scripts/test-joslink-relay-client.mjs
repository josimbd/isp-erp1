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
// A client ISP and the owner host in one process. No network, no real gateway:
// the owner's email provider is a fake fetch and no WhatsApp gateway is saved.
registerHooks({resolve(spec,ctx,next){
 if(/\/auth\.server$/.test(spec))return {url:"data:text/javascript,export const getStaffSession=async()=>null;export const hasPermission=()=>false;export const isSameOrigin=()=>false;",shortCircuit:true};
 if(/^\.\.?\//.test(spec)&&!/\.(ts|tsx|js|mjs|json)$/.test(spec))return next(spec+".ts",ctx);
 return next(spec,ctx);
}});
const database=()=>{const sql=new DatabaseSync(":memory:");return {sql,db:{prepare(q){const s=sql.prepare(q);let a=[];return {bind(...x){a=x;return this},async first(){return s.get(...a)||null},async all(){return {results:s.all(...a)}},async run(){const m=s.run(...a);return {meta:{changes:m.changes},success:true}}}},
 async batch(xs){sql.exec("BEGIN");try{const o=[];for(const x of xs)o.push(await x.run());sql.exec("COMMIT");return o}catch(e){sql.exec("ROLLBACK");throw e}}}};};
const vault=await import("../app/lib/sms-vault.server.ts");
const client=await import("../app/lib/joslink-sms-client.server.ts");
const host=await import("../app/lib/joslink-sms-host.server.ts");
const shared=await import("../app/lib/joslink-shared-channels.server.ts");
const relay=await import("../app/lib/joslink-message-relay.server.ts");
const route=await import("../app/routes/api.joslink-shared.ts");
const entry=await import("../app/lib/joslink-relay-mail.server.ts");
const email=await import("../app/lib/email.ts");

// Owner host.
const H=database();H.sql.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)");
for(const f of ["migrations/2027-01-01-joslink-sms-wallet.sql","migrations/2027-01-02-joslink-shared-channels.sql","migrations/2027-01-02-joslink-message-relay.sql"])H.sql.exec(readFileSync(f,"utf8"));
const hostEnv={DB:H.db,JOSLINK_SMS_HOST:"on",JOSLINK_SHARED_CHANNELS:"on",PAYMENT_POLICY_MODE:"owner_standalone",RESEND_API_KEY:"fake-key",JOSLINK_EMAIL_FROM:"notify@owner.example.com",SMS_VAULT_ROOT_KEY:"a".repeat(64),SMS_APPROVED_ENDPOINTS_JSON:"{}"};
const created=await host.ownerChange(hostEnv,{op:"create",account_id:"isp-alpha",label:"Alpha ISP"},1);
await host.ownerChange(hostEnv,{op:"credit",account_id:"isp-alpha",amount_paisa:500,reference:"bkash-T1"},1);
const bal=()=>H.sql.prepare("SELECT COALESCE(SUM(amount_paisa),0) n FROM joslink_sms_ledger WHERE account_id='isp-alpha'").get().n;

// Client ISP with the JOSLink SMS gateway saved, as in SMS resale.
const C=database();C.sql.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);CREATE TABLE system_logs(level,category,message,staff_id)");
const clientEnv={DB:C.db,PAYMENT_POLICY_MODE:"owner_standalone",SMS_VAULT_ROOT_KEY:"c".repeat(64),SMS_APPROVED_ENDPOINTS_JSON:"{}"};
const ctx={db:C.db,tenantId:"owner_standalone",rootSecret:clientEnv.SMS_VAULT_ROOT_KEY,approvedEndpoints:{}};
const mail={to:"customer@example.com",requestId:"invoice:101",...entry.invoiceMailText({customerName:"Rahim",invoiceNumber:"INV-101",amount:1200,dueDate:"2027-01-10",link:"https://alpha.example.com/client/login"})};
assert.equal(await client.relayEmail(clientEnv,mail,async()=>{throw Error("must not call")}),null,"not linked: send as usual");
assert.equal(await entry.relayMail(clientEnv,mail),null,"off unless JOSLINK_RELAY_CLIENT is on");
assert.equal(await entry.relayMail({...clientEnv,JOSLINK_RELAY_CLIENT:"on"},mail),null,"on but not linked: send as usual");
await vault.saveSmsGatewayCredentials(ctx,"custom_00000000-0000-4000-8000-000000000001",{name:"JOSLink SMS",user:"isp-alpha",apiKey:created.token,approvedEndpoint:"https://host.example.com/api/joslink-sms/send",transport:"mapped_http",requestMethod:"POST_JSON",
 parameterMap:JSON.stringify({to:"to",message:"message",request_id:"notificationId"}),headerMap:JSON.stringify({"X-JOSLink-Account":"user","X-JOSLink-Token":"apiKey"}),
 acceptanceRule:JSON.stringify({status:"accepted"}),rejectionRule:JSON.stringify({ok:false}),priority:"1"},1);

// Fake network to the host route; the owner's email provider is a fake too.
const resend=[];
const realFetch=globalThis.fetch;
globalThis.fetch=async(url,init)=>{if(String(url).startsWith("https://host.example.com/"))return network(url,init);assert.equal(String(url),"https://api.resend.com/emails");resend.push({headers:init.headers,body:JSON.parse(init.body)});return new Response(JSON.stringify({id:"e1"}),{status:200});};
const network=async(url,init)=>{
 const u=new URL(url);assert.equal(u.origin,"https://host.example.com");assert.equal(init.redirect,"error");
 const request=new Request(u,{method:init.method,headers:init.headers,body:init.body});
 return route.action({request,context:{cloudflare:{env:hostEnv}},params:{op:u.pathname.split("/").pop()}});
};
try{
 // Email on the ISP's own setup: the relay declines and the ERP sends as usual.
 assert.equal(await client.relayEmail(clientEnv,mail,network),null);
 // Host without the relay route, or shared channels off there: send as usual.
 assert.equal(await client.relayEmail(clientEnv,mail,async()=>new Response("Not found",{status:404})),null);

 for(const channel of ["email","whatsapp"]){await shared.sharedChange(hostEnv,{op:"option",channel,option:"separate",enabled:true},1);await shared.sharedChange(hostEnv,{op:"mode",account_id:"isp-alpha",channel,mode:"separate"},1);}
 await relay.relayChange(hostEnv,{op:"message-rate",account_id:"isp-alpha",channel:"email",rate_paisa:40,daily_cap:10},1);
 await relay.relayChange(hostEnv,{op:"message-rate",account_id:"isp-alpha",channel:"whatsapp",rate_paisa:60,daily_cap:10},1);

 // On the owner's setup: sent once through the owner, charged once, replay free.
 assert.deepEqual(await client.relayEmail(clientEnv,mail,network),{success:true});
 assert.deepEqual(await client.relayEmail(clientEnv,mail,network),{success:true});
 assert.equal(resend.length,1);assert.equal(bal(),460);
 assert.equal(resend[0].body.from,"\"Alpha ISP\" <notify@owner.example.com>");
 assert.equal(resend[0].headers["Idempotency-Key"],"joslink:isp-alpha:invoice:101");
 assert.match(resend[0].body.text,/INV-101/);assert.ok(!JSON.stringify(resend).includes(created.token));
 // The ERP's own invoice email sender uses the relay once it is switched on here.
 const invoice={to:"customer@example.com",customerName:"Karim",invoiceNumber:"INV-202",amount:800,dueDate:null,invoiceUrl:"https://alpha.example.com/i/1"};
 assert.deepEqual(await email.sendInvoiceEmail({...clientEnv,JOSLINK_RELAY_CLIENT:"on"},invoice),{success:true});
 assert.equal(resend.length,2);assert.match(resend[1].body.text,/INV-202/);assert.match(resend[1].headers["Idempotency-Key"],/^joslink:isp-alpha:invoice-new:\d{4}-\d{2}-\d{2}:INV-202$/);
 assert.equal(bal(),420);
 // Switched off on the ISP: its own provider is used (not configured here).
 assert.equal((await email.sendInvoiceEmail(clientEnv,invoice)).success,false);assert.equal(resend.length,2);
 // A host that cannot be reached is a failure, never a second send through the ISP's own provider.
 assert.deepEqual(await client.relayEmail(clientEnv,{...mail,requestId:"invoice:102"},async()=>{throw Error("down")}),{success:false,error:"JOSLink email relay unreachable"});

 // The ERP's WhatsApp relay gateway format reaches the owner's WhatsApp setup.
 // No owner WhatsApp gateway is selected here, so the host refuses before any charge.
 const wa=new Request("https://host.example.com/api/joslink-shared/whatsapp-relay",{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+created.token,"Idempotency-Key":"support:00042"},
  body:JSON.stringify({provider:"whatsapp_qr_api",to:"01"+"7"+"1".repeat(8),message:"Hi",sender:"isp-alpha"})});
 const r=await route.action({request:wa,context:{cloudflare:{env:hostEnv}},params:{op:"whatsapp-relay"}});
 assert.equal(r.status,503);assert.deepEqual(await r.json(),{ok:false,error:"HOST_GATEWAY_NOT_SELECTED"});
 assert.equal(bal(),420);
 const bad=new Request("https://host.example.com/api/joslink-shared/whatsapp-relay",{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+"x".repeat(43),"Idempotency-Key":"support:00043"},body:JSON.stringify({to:"x",message:"Hi",sender:"isp-alpha"})});
 assert.equal((await route.action({request:bad,context:{cloudflare:{env:hostEnv}},params:{op:"whatsapp-relay"}})).status,401);
}finally{globalThis.fetch=realFetch;}
console.log("PASS JOSLink relay client: own setup and missing relay fall back, owner setup sends once and charges once, unreachable host never double-sends, WhatsApp gateway format authenticated");
