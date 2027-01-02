import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {runInNewContext} from "node:vm";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

// Synthetic accounts and a fake gateway only. Never sends a real SMS.
const require=createRequire(import.meta.url);
function load(file,imports={}){
 const code=ts.transpileModule(readFileSync(file,"utf8"),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,exports={};
 runInNewContext(code,{exports,Date,crypto,TextEncoder,Uint8Array,Promise,JSON,Map,Set,Array,Object,String,Number,Boolean,Math,Error,btoa,atob,require:k=>{if(k in imports)return imports[k];if(k.startsWith("."))throw Error("Unmapped "+k+" in "+file);return require(k);}});return exports;
}
const plain=v=>JSON.parse(JSON.stringify(v));
const sql=new DatabaseSync(":memory:");
const db={prepare(q){const stmt=sql.prepare(q);let args=[];return {bind(...v){args=v;return this},async first(){return stmt.get(...args)||null},async all(){return {results:stmt.all(...args)}},async run(){return {meta:stmt.run(...args),success:true}}}},
 async batch(items){sql.exec("BEGIN");try{const out=[];for(const s of items)out.push(await s.run());sql.exec("COMMIT");return out}catch(e){sql.exec("ROLLBACK");throw e}}};
sql.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)");
const migration=readFileSync("migrations/2027-01-01-joslink-sms-wallet.sql","utf8");sql.exec(migration);sql.exec(migration);

const smsLib=load("app/lib/sms.ts",{"./sms-catalog":{}});
const host=load("app/lib/joslink-sms-host.server.ts",{
 "./sms":{countSmsMessage:smsLib.countSmsMessage,isSmsGatewayProvider:p=>p==="greenweb",SMS_GATEWAY_PRESETS:{greenweb:{}}},
 "./sms-vault.server":{sendSmsViaVault:async()=>{throw Error("real vault must not be used in this test")}},
});
const env={DB:db,JOSLINK_SMS_HOST:"on",PAYMENT_POLICY_MODE:"owner_standalone",SMS_VAULT_ROOT_KEY:"a".repeat(64),SMS_APPROVED_ENDPOINTS_JSON:"{}"};
const sent=[];let next={success:true,providerHttpStatus:200};
const sender=async(ctx,provider,phone,message,id)=>{sent.push({provider,phone,id});assert.equal(ctx.tenantId,"owner_standalone");return next;};
const bal=id=>sql.prepare("SELECT COALESCE(SUM(amount_paisa),0) n FROM joslink_sms_ledger WHERE account_id=?").get(id).n;
const mob=d=>"01"+"7"+d.repeat(8);
const req=(account,token,body,extra={})=>new Request("https://host.example.test/api/joslink-sms/send",{method:"POST",headers:{"Content-Type":"application/json","X-JOSLink-Account":account,"Authorization":"Bearer "+token,...extra},body});

// Off by default and outside a standalone owner installation.
await assert.rejects(()=>host.ownerOverview({...env,JOSLINK_SMS_HOST:undefined}),/SMS_RESALE_OFF/);
await assert.rejects(()=>host.ownerOverview({...env,PAYMENT_POLICY_TENANT_ID:"x"}),/SMS_RESALE_OFF/);

// Owner sets up an ISP; the ISP sets up its own POP.
await host.setHostProvider(env,"greenweb");
const isp=plain(await host.ownerChange(env,{op:"create",account_id:"isp-alpha",label:"Alpha ISP"},1));
assert.match(isp.token,/^[A-Za-z0-9_-]{43}$/);
assert.ok(!JSON.stringify(sql.prepare("SELECT * FROM joslink_sms_accounts").all()).includes(isp.token),"only the token digest is stored");
await host.ownerChange(env,{op:"rate",account_id:"isp-alpha",sms_type:"non_masking",rate_paisa:25},1);
await host.ownerChange(env,{op:"credit",account_id:"isp-alpha",amount_paisa:1000,reference:"bkash-TRX1"},1);
await assert.rejects(()=>host.ownerChange(env,{op:"credit",account_id:"isp-alpha",amount_paisa:1000,reference:"bkash-TRX1"},1),/REFERENCE_ALREADY_USED/);
assert.equal(bal("isp-alpha"),1000);
const ispAcct=await host.authenticate(env,req("isp-alpha",isp.token,"{}"),"{}");
await assert.rejects(()=>host.authenticate(env,req("isp-alpha","x".repeat(43),"{}"),"{}"),/UNAUTHORIZED/);
const pop=plain(await host.createAccount(env,ispAcct,{account_id:"alpha-pop-1",label:"POP 1"},null));
await assert.rejects(()=>host.setRate(env,ispAcct,{account_id:"isp-alpha",sms_type:"non_masking",rate_paisa:1},null),/OWNER_SETS_YOUR_RATE/);
await host.setRate(env,ispAcct,{account_id:"alpha-pop-1",sms_type:"non_masking",rate_paisa:40},null);
await host.credit(env,ispAcct,{account_id:"alpha-pop-1",amount_paisa:100,reference:"cash-1"},null);
await assert.rejects(()=>host.credit(env,ispAcct,{account_id:"alpha-pop-1",amount_paisa:-5,reference:"x",kind:"adjust"},null),/INVALID_AMOUNT|OWNER_ONLY/);
console.log("PASS Owner and ISP setup: off by default, token digest only, rates per level, one top-up per reference, ISP cannot set its own rate");

// A POP send charges the POP at the ISP's rate and the ISP at the owner's rate.
const popAcct=await host.authenticate(env,req("alpha-pop-1",pop.token,"{}"),"{}");
let r=plain(await host.sendForAccount(env,popAcct,{request_id:"req-00001",to:mob("1"),message:"Your bill is due"},sender));
assert.deepEqual([r.status,r.parts,bal("alpha-pop-1"),bal("isp-alpha"),sent.length],["accepted",1,60,975,1]);
assert.equal(sent[0].phone,"88"+mob("1"));
// Replay: no second charge and no second send.
r=plain(await host.sendForAccount(env,popAcct,{request_id:"req-00001",to:mob("1"),message:"Your bill is due"},sender));
assert.deepEqual([r.replay,bal("alpha-pop-1"),bal("isp-alpha"),sent.length],[true,60,975,1]);
// Short balance at any level: nothing charged, nothing sent.
await assert.rejects(()=>host.sendForAccount(env,popAcct,{request_id:"req-00002",to:mob("2"),message:"x".repeat(200)},sender),/INSUFFICIENT_BALANCE/);
assert.deepEqual([bal("alpha-pop-1"),bal("isp-alpha"),sent.length],[60,975,1]);
assert.equal(sql.prepare("SELECT count(*) n FROM joslink_sms_dispatch WHERE request_id='req-00002'").get().n,0);
console.log("PASS POP send charges every level once, replay is free, a short balance charges and sends nothing");

// Definite rejection refunds every level; an uncertain result stays charged.
next={success:false,definiteRejection:true,providerHttpStatus:400};
r=plain(await host.sendForAccount(env,popAcct,{request_id:"req-00003",to:mob("3"),message:"Hello"},sender));
assert.deepEqual([r.status,bal("alpha-pop-1"),bal("isp-alpha")],["rejected",60,975]);
next={success:false,error:"timeout"};
r=plain(await host.sendForAccount(env,ispAcct,{request_id:"req-00004",to:mob("4"),message:"Hello"},sender));
assert.deepEqual([r.status,bal("isp-alpha")],["unknown",950]);
next={success:true};
// Bangla text is longer per part and costs more parts.
r=plain(await host.sendForAccount(env,ispAcct,{request_id:"req-00005",to:mob("5"),message:"আপনার বিল ".repeat(10)},sender));
assert.ok(r.parts>=2);assert.equal(bal("isp-alpha"),950-25*r.parts);
console.log("PASS Rejected SMS refunds every level, uncertain stays charged for review, Bangla multi-part priced per part");

// Isolation: an ISP sees and acts only for itself and its own children.
const other=plain(await host.ownerChange(env,{op:"create",account_id:"isp-beta",label:"Beta ISP"},1));
const betaAcct=await host.authenticate(env,req("isp-beta",other.token,"{}"),"{}");
await assert.rejects(()=>host.accountView(env,betaAcct,"alpha-pop-1"),/NOT_YOUR_ACCOUNT/);
await assert.rejects(()=>host.sendForAccount(env,betaAcct,{account_id:"isp-alpha",request_id:"req-00006",to:mob("6"),message:"x"},sender),/NOT_YOUR_ACCOUNT/);
await assert.rejects(()=>host.credit(env,betaAcct,{account_id:"isp-alpha",amount_paisa:100,reference:"r"},null),/NOT_YOUR_ACCOUNT/);
const view=plain(await host.accountView(env,ispAcct));
assert.deepEqual([view.balance_paisa,view.children.map(c=>c.account_id)],[bal("isp-alpha"),["alpha-pop-1"]]);
const text=JSON.stringify(view);
assert.ok(!text.includes("greenweb")&&!text.includes(isp.token)&&!text.includes(mob("1")),"no host gateway, token or full phone number in the ISP view");
assert.ok(view.report.every(x=>/^\*\*\*\d{4}$/.test(x.recipient??"***0000")));
console.log("PASS Tenant isolation and ISP view: own account and children only, no host gateway, token or phone number");

// Ledger is append-only.
assert.throws(()=>sql.exec("UPDATE joslink_sms_ledger SET amount_paisa=999999 WHERE kind='topup'"),/append-only/);
assert.throws(()=>sql.exec("DELETE FROM joslink_sms_ledger"),/append-only/);
assert.throws(()=>sql.exec("INSERT INTO joslink_sms_ledger(account_id,kind,amount_paisa,request_id,created_at_ms) VALUES('isp-alpha','refund',100,'isp-alpha:fake-0001',1)"),/matching debit/);

// Disable and rotate.
await host.ownerChange(env,{op:"enabled",account_id:"isp-alpha",enabled:false},1);
await assert.rejects(()=>host.authenticate(env,req("isp-alpha",isp.token,"{}"),"{}"),/ACCOUNT_DISABLED/);
await assert.rejects(()=>host.sendForAccount(env,popAcct,{request_id:"req-00007",to:mob("7"),message:"x"},sender),/ACCOUNT_DISABLED/,"a disabled parent stops its POPs");
await host.ownerChange(env,{op:"enabled",account_id:"isp-alpha",enabled:true},1);
const rotated=plain(await host.ownerChange(env,{op:"rotate",account_id:"isp-alpha"},1));
await assert.rejects(()=>host.authenticate(env,req("isp-alpha",isp.token,"{}"),"{}"),/UNAUTHORIZED/);
assert.equal((await host.authenticate(env,req("isp-alpha",rotated.token,"{}"),"{}")).account_id,"isp-alpha");
// Mapped HTTP gateway header carries the token too.
assert.equal((await host.authenticate(env,new Request("https://h.test/",{headers:{"X-JOSLink-Account":"isp-alpha","X-JOSLink-Token":rotated.token}}),"")).account_id,"isp-alpha");
console.log("PASS Append-only ledger, refund needs a debit, disable stops children, token rotation, mapped-gateway header");

// Ed25519 body signature once a public key is registered.
const {publicKey,privateKey}=await crypto.subtle.generateKey("Ed25519",true,["sign","verify"]);
const raw=new Uint8Array(await crypto.subtle.exportKey("raw",publicKey)),b64=u=>Buffer.from(u).toString("base64url");
await host.ownerChange(env,{op:"public-key",account_id:"isp-alpha",public_key:b64(raw)},1);
const body=JSON.stringify({request_id:"req-00008",to:mob("8"),message:"Signed"});
await assert.rejects(()=>host.authenticate(env,req("isp-alpha",rotated.token,body),body),/SIGNATURE_REQUIRED/);
const at=String(Date.now()),digest=Buffer.from(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(body))).toString("hex");
const sig=b64(new Uint8Array(await crypto.subtle.sign("Ed25519",privateKey,new TextEncoder().encode(["JOSLINK-SMS-V1","isp-alpha",at,digest].join("\n")))));
assert.equal((await host.authenticate(env,req("isp-alpha",rotated.token,body,{"X-JOSLink-Signed-At":at,"X-JOSLink-Signature":sig}),body)).account_id,"isp-alpha");
await assert.rejects(()=>host.authenticate(env,req("isp-alpha",rotated.token,body+" ",{"X-JOSLink-Signed-At":at,"X-JOSLink-Signature":sig}),body+" "),/UNAUTHORIZED/,"changed body fails");
const overview=plain(await host.ownerOverview(env));
assert.deepEqual([overview.provider,overview.accounts.length,overview.accounts.find(a=>a.account_id==="isp-alpha").rates.non_masking],["greenweb",3,25]);
console.log("PASS Ed25519 body signature when registered, tampered body rejected, owner overview");

// Owner page renders in EN and BN before data loads (data comes from the PIN-gated API).
const React=(await import("react")).default,{renderToStaticMarkup}=await import("react-dom/server"),jsx=await import("react/jsx-runtime");
const {SystemHubSmsResale}=load("app/components/SystemHubSmsResale.tsx",{react:React,"react/jsx-runtime":jsx});
assert.match(renderToStaticMarkup(React.createElement(SystemHubSmsResale,{bn:false})),/Loading/);
assert.match(renderToStaticMarkup(React.createElement(SystemHubSmsResale,{bn:true})),/লোড হচ্ছে/);
console.log("PASS Owner SMS resale page renders in EN/BN");

// Automatic top-up from a linked customer's completed payments.
sql.exec(`CREATE TABLE customers(id INTEGER PRIMARY KEY,archived_at TEXT);INSERT INTO customers VALUES(77,NULL),(78,NULL);
CREATE TABLE payments(id INTEGER PRIMARY KEY,customer_id INTEGER,amount REAL,payment_status TEXT);
INSERT INTO payments VALUES(1,77,500,'completed');`);
const before=bal("isp-beta");
await host.ownerChange(env,{op:"link-customer",account_id:"isp-beta",customer_id:77},1);
await assert.rejects(()=>host.ownerChange(env,{op:"link-customer",account_id:"isp-alpha",customer_id:77},1),/CUSTOMER_ALREADY_LINKED/);
await assert.rejects(()=>host.ownerChange(env,{op:"link-customer",account_id:"alpha-pop-1",customer_id:78},1),/ISP_ACCOUNT_ONLY/);
assert.deepEqual(plain(await host.reconcileTopups(env)),{credited:0,reversed:0},"payments before linking do not count");
sql.exec("INSERT INTO payments VALUES(2,77,250.5,'completed'),(3,77,100,'pending'),(4,78,999,'completed')");
assert.equal(plain(await host.reconcileTopups(env)).credited,1);
assert.equal(bal("isp-beta"),before+25050);
assert.equal(plain(await host.reconcileTopups(env)).credited,0,"each payment credits once");
sql.exec("UPDATE payments SET payment_status='completed' WHERE id=3");
await host.reconcileTopups(env);assert.equal(bal("isp-beta"),before+35050);
sql.exec("UPDATE payments SET payment_status='cancelled' WHERE id=2");
assert.equal(plain(await host.reconcileTopups(env)).reversed,1);assert.equal(bal("isp-beta"),before+10000);
assert.equal(plain(await host.reconcileTopups(env)).reversed,0,"a reversal happens once");
assert.deepEqual(plain(await host.reconcileTopups({...env,JOSLINK_SMS_HOST:"off"})),{credited:0,reversed:0});
console.log("PASS Automatic top-up: only payments after linking, completed only, once per payment, cancelled payment taken back once");
