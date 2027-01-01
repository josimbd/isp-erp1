import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {runInNewContext} from "node:vm";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

// Synthetic ISPs with fake WhatsApp and Email senders. No message leaves here.
const require=createRequire(import.meta.url);
function load(file,imports={}){
 const code=ts.transpileModule(readFileSync(file,"utf8"),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,exports={};
 runInNewContext(code,{exports,Date,crypto,TextEncoder,Uint8Array,Promise,JSON,Map,Set,Array,Object,String,Number,Boolean,Math,Error,btoa,atob,AbortSignal,fetch:()=>{throw Error("no network in this test")},require:k=>{if(k in imports)return imports[k];if(k.startsWith("."))throw Error("Unmapped "+k+" in "+file);return require(k);}});return exports;
}
const plain=v=>JSON.parse(JSON.stringify(v));
const sql=new DatabaseSync(":memory:");
const db={prepare(q){const stmt=sql.prepare(q);let args=[];return {bind(...v){args=v;return this},async first(){return stmt.get(...args)||null},async all(){return {results:stmt.all(...args)}},async run(){const meta=stmt.run(...args);return {meta:{changes:meta.changes},success:true}}}},
 async batch(items){sql.exec("BEGIN");try{const out=[];for(const s of items)out.push(await s.run());sql.exec("COMMIT");return out}catch(e){sql.exec("ROLLBACK");throw e}}};
sql.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)");
for(const f of ["migrations/2027-01-01-joslink-sms-wallet.sql","migrations/2027-01-02-joslink-shared-channels.sql","migrations/2027-01-02-joslink-message-relay.sql"]){const m=readFileSync(f,"utf8");sql.exec(m);sql.exec(m);}

class HostError extends Error{constructor(code,status=400){super(code);this.code=code;this.status=status;}}
const hostEnabled=e=>e.JOSLINK_SMS_HOST==="on"&&e.PAYMENT_POLICY_MODE==="owner_standalone"&&!e.PAYMENT_POLICY_TENANT_ID&&!e.PAYMENT_POLICY_DB;
const balance=async(e,id)=>sql.prepare("SELECT COALESCE(SUM(amount_paisa),0) n FROM joslink_sms_ledger WHERE account_id=?").get(id).n;
const hostStub={hostEnabled,HostError,balance,hostSmsContext:()=>({tenantId:"owner_standalone"})};
const shared=load("app/lib/joslink-shared-channels.server.ts",{"./joslink-sms-host.server":hostStub});
const relay=load("app/lib/joslink-message-relay.server.ts",{
 "./sms":{isSmsGatewayProvider:p=>["meta_whatsapp_cloud","whatsapp_qr_api","greenweb"].includes(p)},
 "./sms-vault.server":{sendSmsViaVault:async()=>{throw Error("real vault must not be used in this test")}},
 "./joslink-sms-host.server":hostStub,
 "./joslink-shared-channels.server":shared,
});
const env={DB:db,JOSLINK_SMS_HOST:"on",JOSLINK_SHARED_CHANNELS:"on",PAYMENT_POLICY_MODE:"owner_standalone",RESEND_API_KEY:"test-key",JOSLINK_EMAIL_FROM:"notify@owner.example.test"};
const add=(id,label,parent=null)=>sql.prepare("INSERT INTO joslink_sms_accounts(account_id,label,parent_account_id,token_digest,created_at_ms,updated_at_ms) VALUES(?,?,?,?,1,1)").run(id,label,parent,id.padEnd(64,"0").slice(0,64));
add("isp-alpha","Alpha \"ISP\"\r\nBcc: x");add("isp-beta","Beta ISP");add("alpha-pop","Alpha POP","isp-alpha");
const caller=id=>sql.prepare("SELECT account_id,label,parent_account_id,enabled FROM joslink_sms_accounts WHERE account_id=?").get(id);
const bal=id=>sql.prepare("SELECT COALESCE(SUM(amount_paisa),0) n FROM joslink_sms_ledger WHERE account_id=?").get(id).n;
const credit=(id,n,ref)=>sql.prepare("INSERT INTO joslink_sms_ledger(account_id,kind,amount_paisa,reference,created_at_ms) VALUES(?,'topup',?,?,1)").run(id,n,ref);
const vaultCalls=[],mails=[];let vaultNext={success:true,providerHttpStatus:200},mailNext={accepted:true,definite:false,status:200};
const deps={vault:async(ctx,provider,to,message,id)=>{vaultCalls.push({provider,to,id});assert.equal(ctx.tenantId,"owner_standalone");return vaultNext;},email:async(e,mail)=>{mails.push(mail);return mailNext;}};
const send=(id,body)=>relay.sendMessage(env,caller(id),body,deps);
const mob="01"+"7"+"1".repeat(8);
const wa=(rid,extra={})=>({channel:"whatsapp",request_id:rid,to:mob,message:"Your bill is paid.",...extra});
const mail=(rid,extra={})=>({channel:"email",request_id:rid,to:"customer@example.test",subject:"Invoice",message:"Your bill is <b>paid</b>.",...extra});

// Off unless shared channels are on; the ISP's channel must be on the owner's setup.
await assert.rejects(()=>relay.sendMessage({...env,JOSLINK_SHARED_CHANNELS:undefined},caller("isp-alpha"),wa("req-00001"),deps),/SHARED_CHANNELS_OFF/);
await assert.rejects(()=>send("isp-alpha",wa("req-00001")),/CHANNEL_NOT_SHARED/);
for(const channel of ["whatsapp","email","telegram"])await shared.sharedChange(env,{op:"option",channel,option:"separate",enabled:true},1);
for(const channel of ["whatsapp","email","telegram"])await shared.sharedChange(env,{op:"mode",account_id:"isp-alpha",channel,mode:"separate"},1);
await assert.rejects(()=>send("alpha-pop",wa("req-00001")),/ISP_ACCOUNT_REQUIRED/);
await assert.rejects(()=>send("isp-beta",wa("req-00001")),/CHANNEL_NOT_SHARED/);
await assert.rejects(()=>send("isp-alpha",{...wa("req-00001"),channel:"telegram"}),/TELEGRAM_NEEDS_CHAT_LINK/);
await assert.rejects(()=>send("isp-alpha",wa("req-00001")),/RATE_NOT_SET/);

// Owner settings: WhatsApp gateways only, rates per top-level ISP.
await assert.rejects(()=>relay.relayChange(env,{op:"message-provider",provider:"greenweb"},1),/INVALID_GATEWAY/);
await relay.relayChange(env,{op:"message-provider",provider:"meta_whatsapp_cloud"},1);
await assert.rejects(()=>relay.relayChange(env,{op:"message-rate",account_id:"alpha-pop",channel:"whatsapp",rate_paisa:50,daily_cap:2},1),/ACCOUNT_NOT_FOUND/);
await relay.relayChange(env,{op:"message-rate",account_id:"isp-alpha",channel:"whatsapp",rate_paisa:50,daily_cap:3},1);
await relay.relayChange(env,{op:"message-rate",account_id:"isp-alpha",channel:"email",rate_paisa:30,daily_cap:10},1);

// A short balance charges and sends nothing.
await assert.rejects(()=>send("isp-alpha",wa("req-00001")),/INSUFFICIENT_BALANCE/);
assert.equal(vaultCalls.length,0);assert.equal(bal("isp-alpha"),0);
credit("isp-alpha",1000,"bkash-TOPUP1");

// WhatsApp: charged once, replay is free, the owner's gateway and a per-ISP id are used.
assert.deepEqual(plain(await send("isp-alpha",wa("req-00001"))),{request_id:"req-00001",status:"accepted",charged_paisa:50});
assert.equal(plain(await send("isp-alpha",wa("req-00001"))).replay,true);
assert.equal(vaultCalls.length,1);assert.deepEqual(vaultCalls[0],{provider:"meta_whatsapp_cloud",to:"88"+mob,id:"joslink:isp-alpha:req-00001"});
assert.equal(bal("isp-alpha"),950);
// A definite rejection refunds; an uncertain result stays charged.
vaultNext={success:false,definiteRejection:true,providerHttpStatus:400};
assert.equal(plain(await send("isp-alpha",wa("req-00002"))).status,"rejected");assert.equal(bal("isp-alpha"),950);
vaultNext={success:false,providerHttpStatus:502};
assert.equal(plain(await send("isp-alpha",wa("req-00003"))).status,"unknown");assert.equal(bal("isp-alpha"),900);
// Daily cap counts sent and uncertain messages, not rejected ones.
vaultNext={success:true,providerHttpStatus:200};
await send("isp-alpha",wa("req-00004"));
await assert.rejects(()=>send("isp-alpha",wa("req-00005")),/DAILY_CAP_REACHED/);
assert.equal(bal("isp-alpha"),850);

// The ERP's own WhatsApp relay gateway format works unchanged.
credit("isp-alpha",200,"bkash-TOPUP2");
await relay.relayChange(env,{op:"message-rate",account_id:"isp-alpha",channel:"whatsapp",rate_paisa:50,daily_cap:5},1);
assert.deepEqual(plain(await relay.whatsappGatewaySend(env,caller("isp-alpha"),{provider:"whatsapp_qr_api",to:mob,message:"Hi",sender:"isp-alpha"},"support:00042",deps)),{accepted:true,message_id:"support:00042"});
await assert.rejects(()=>relay.whatsappGatewaySend(env,caller("isp-alpha"),{to:mob,message:"Hi"},null,deps),/INVALID_REQUEST_ID/);
vaultNext={success:false,definiteRejection:true,providerHttpStatus:400};
assert.deepEqual(plain(await relay.whatsappGatewaySend(env,caller("isp-alpha"),{to:mob,message:"Hi"},"support:00043",deps)),{accepted:false,status:"rejected"});
vaultNext={success:true,providerHttpStatus:200};
assert.equal(bal("isp-alpha"),1000);

// Email: the owner's address sends under the ISP's name with header characters dropped; text is escaped.
assert.equal(plain(await send("isp-alpha",mail("mail-00001",{reply_to:"help@alpha.example.test"}))).status,"accepted");
assert.equal(mails.length,1);
assert.equal(mails[0].from,"\"Alpha  ISP    Bcc: x\" <notify@owner.example.test>".replace(/\s+/g," "));
assert.equal(mails[0].replyTo,"help@alpha.example.test");assert.equal(mails[0].idempotencyKey,"joslink:isp-alpha:mail-00001");
assert.ok(!mails[0].from.includes("\n"));
await assert.rejects(()=>send("isp-alpha",mail("mail-00002",{to:"bad@@x"})),/INVALID_RECIPIENT/);
await assert.rejects(()=>send("isp-alpha",mail("mail-00002",{subject:""})),/INVALID_SUBJECT/);
await assert.rejects(()=>relay.sendMessage({...env,JOSLINK_EMAIL_FROM:""},caller("isp-alpha"),mail("mail-00003"),deps),/HOST_EMAIL_UNAVAILABLE/);
assert.equal(bal("isp-alpha"),970);
const html=readFileSync("app/lib/joslink-message-relay.server.ts","utf8");
assert.ok(html.includes("escapeHtml(mail.text)"),"email body is escaped into HTML");
mailNext={accepted:false,definite:true,status:422};
assert.equal(plain(await send("isp-alpha",mail("mail-00004"))).status,"rejected");assert.equal(bal("isp-alpha"),970);

// Switching the owner option off stops the relay at once.
await shared.sharedChange(env,{op:"option",channel:"whatsapp",option:"separate",enabled:false},1);
await assert.rejects(()=>send("isp-alpha",wa("req-00009")),/CHANNEL_NOT_SHARED/);

// Overview shows presence only, and counts today's messages.
const view=plain(await relay.relayOverview(env));
assert.equal(view.whatsapp_provider,"meta_whatsapp_cloud");assert.equal(view.email_ready,true);
assert.equal(view.rates.find(r=>r.channel==="whatsapp").sent_today,4);
assert.ok(!JSON.stringify(view).includes("test-key"));
assert.equal(sql.prepare("SELECT COUNT(*) n FROM joslink_sms_ledger WHERE recipient IS NOT NULL AND recipient NOT GLOB '[*][*][*][0-9][0-9][0-9][0-9]'").get().n,0,"phone numbers are masked in the ledger");
console.log("JOSLink message relay: owner setup only, wallet charge once, refunds, daily cap, email sender and masking OK");
