import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { runInNewContext } from "node:vm";
import ts from "typescript";

function read(p) { return readFileSync(p,"utf8"); }
function load(p,ctx={}) {
  const transpiled=ts.transpileModule(read(p),{reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}});
  assert.deepEqual(transpiled.diagnostics,[]);
  const exports={};
  const context={exports,URL,AbortSignal,...ctx};
  if(p==="app/lib/sms-vault.server.ts"){
    const existing=context.require;
    context.require=name=>name==="./customer-branch-scope.server"?load("app/lib/customer-branch-scope.server.ts"):
      name==="./ui-table.server"?load("app/lib/ui-table.server.ts",{require(dep){if(dep==="./list-layout")return load("app/lib/list-layout.ts");throw Error(dep);}}):existing(name);
  }
  runInNewContext(transpiled.outputText,context);
  return exports;
}
const sql=new DatabaseSync(":memory:");
sql.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE system_logs(level TEXT,category TEXT,message TEXT);
CREATE TABLE customers(id INTEGER PRIMARY KEY, name TEXT, phone TEXT, mobile_number TEXT, email TEXT);
CREATE TABLE invoices(id INTEGER PRIMARY KEY, customer_id INTEGER, invoice_number TEXT,amount REAL,due_date TEXT,billing_run_id TEXT);
CREATE TABLE invoice_notification_queue(id INTEGER PRIMARY KEY, invoice_id INTEGER, channel TEXT, attempts INTEGER DEFAULT 0,status TEXT DEFAULT 'queued',updated_at TEXT DEFAULT (datetime('now')),next_attempt_at TEXT);
INSERT INTO customers VALUES(1,'Sample','01700000000',NULL,'fixture@example.invalid');
INSERT INTO invoices VALUES(1,1,'FIXTURE',50,NULL,'fixture');`);
const key="sms_module_enabled";
const setting=(k,v)=>sql.prepare("INSERT OR REPLACE INTO settings VALUES(?,?)").run(k,v);
let calls=[], flipAfterConfig=false,changeAfterConfig=null,failAfterConfig=false,configReads=0;
const db={prepare(q){
  const st=sql.prepare(q);let args=[];
  return {bind(...a){args=a;return this},async first(){return st.get(...args)??null},async all(){
    if(failAfterConfig&&q.includes("key IN")&&configReads++===1)throw Error("Fixture configuration read failed");
    const results=st.all(...args);
    if(flipAfterConfig&&q.includes("key IN"))setting(key,"0");
    if(changeAfterConfig&&q.includes("key IN")){
      const change=changeAfterConfig;changeAfterConfig=null;setting(...change);
    }
    return {success:true,results};
  },async run(){return {success:true,meta:st.run(...args)}}};
}};
const {sendSms,isSmsModuleEnabled}=load("app/lib/sms.ts",{fetch:async (...args)=>{calls.push(args);return {ok:true,status:200}}});
const send=()=>sendSms(db,"01700000000","fixture");
assert.equal(await isSmsModuleEnabled(db),false);
setting("sms_api_url","https://fixture.invalid/gateway");
setting("sms_api_key","fixture-secret");
setting("sms_sender_id","FIXTURE");
for(const mode of ["0","true"," 1","2",null]){
 setting(key,mode);
 assert.equal((await send()).skipped,true);
}
assert.equal((await sendSms({prepare(){throw Error("unready D1")}},"01700000000","fixture")).skipped,true);
assert.equal(calls.length,0);
assert.equal(sql.prepare("SELECT count(*) AS n FROM system_logs").get().n,0);
setting(key,"1");
setting("sms_api_url","http://fixture.invalid/gateway");
assert.equal((await send()).success,false);
assert.equal(calls.length,0);
setting("sms_api_url","https://fixture.invalid/gateway");
flipAfterConfig=true;
assert.equal((await send()).skipped,true);
assert.equal(calls.length,0);
flipAfterConfig=false;
setting(key,"1");
// Gateway changes between snapshots must not submit using stale configuration.
const resetGatewayFixture=()=>{
  setting("sms_api_url","https://fixture.invalid/gateway");
  setting("sms_api_key","fixture-secret");
  setting("sms_sender_id","FIXTURE");
};
for(const change of [
  ["sms_api_url","https://changed.invalid/gateway"],["sms_api_key","changed-secret"],
  ["sms_sender_id","CHANGED"],["sms_api_url","http://fixture.invalid/gateway"],
  ["sms_api_key",""],["sms_sender_id",null]
]){
  resetGatewayFixture();changeAfterConfig=change;
  assert.equal((await send()).success,false);
  assert.equal(calls.length,0);
}
resetGatewayFixture();
failAfterConfig=true;configReads=0;
assert.equal((await send()).success,false);
assert.equal(calls.length,0);
failAfterConfig=false;
assert.equal((await send()).success,true);
assert.equal(calls.length,1);
assert.equal(calls[0][1].redirect,"error");
assert.equal(JSON.parse(calls[0][1].body).to,"8801700000000");
const log=sql.prepare("SELECT message FROM system_logs").get().message;
assert.ok(log.endsWith("***0000")&&!log.includes("01700000000")&&!log.includes("fixture-secret"));

// SMS settings snapshots must fail closed on unsuccessful, ambiguous or malformed D1 receipts.
{
  const goodRows=[
    {key:"sms_module_enabled",value:"1"},{key:"sms_api_url",value:"https://fixture.invalid/gateway"},
    {key:"sms_api_key",value:"fixture-secret"},{key:"sms_sender_id",value:"FIXTURE"}
  ];
  const good={success:true,results:goodRows};
  const malformed=[
    undefined,null,{}, {results:goodRows},{success:false,results:goodRows},
    {success:1,results:goodRows},{success:"true",results:goodRows},
    {success:true,results:null},{success:true,results:{}},{success:true,results:[]},
    {success:true,results:goodRows.slice(0,3)},
    {success:true,results:[...goodRows,goodRows[0]]},
    {success:true,results:[...goodRows.slice(0,3),goodRows[0]]},
    {success:true,results:[...goodRows.slice(0,3),{key:"unexpected",value:"FIXTURE"}]},
    {success:true,results:[...goodRows.slice(0,3),null]},
    {success:true,results:[...goodRows.slice(0,3),{key:"sms_sender_id",value:12}]},
    {success:true,results:[...goodRows.slice(0,3),{key:"sms_sender_id",value:null}]},
    {success:true,results:goodRows.map(r=>r.key==="sms_module_enabled"?{...r,value:"0"}:r)}
  ];
  for(const bad of malformed)for(const badRead of [1,2]){
    let reads=0,logs=0;
    const before=calls.length;
    const fakeDb={prepare(query){return {
      bind(){return this;},
      async first(){return {value:"1"};},
      async all(){assert.ok(query.includes("key IN"));return ++reads===badRead?bad:good;},
      async run(){logs++;return {success:true,meta:{changes:1}};}
    };}};
    assert.equal((await sendSms(fakeDb,"01700000000","fixture")).success,false);
    assert.equal(reads,badRead);
    assert.equal(calls.length,before);
    assert.equal(logs,0);
  }
  const before=calls.length;
  const reordered={success:true,results:[...goodRows].reverse()};
  const validDb={prepare(){return {bind(){return this;},async first(){return {value:"1"};},async all(){return reordered;},async run(){return {success:true,meta:{changes:1}};}};}};
  assert.equal((await sendSms(validDb,"01700000000","fixture")).success,true);
  assert.equal(calls.length,before+1);
  calls.pop(); // retain prior fixture's call count for subsequent regression cases
  console.log("PASS: unsuccessful or malformed SMS setting snapshots block both configuration reads; row order is irrelevant.");
}

// Execute the actual SQL from the existing monthly billing producer and cron worker.
const monthly=read("app/lib/monthly-billing.server.ts");
const auto=monthly.match(/INSERT OR IGNORE INTO invoice_notification_queue \(invoice_id, channel\)\s+SELECT i.id, 'sms'[\s\S]*?(?=`\)\.bind)/)?.[0];
assert.ok(auto);
const dispatch=read("workers/app.ts");
const select=dispatch.match(/SELECT q\.id,q\.invoice_id,q\.channel,q\.attempts[\s\S]*?(?=`\)\.bind\(smsAllowed,limit\))/)?.[0];
const claim=dispatch.match(/UPDATE invoice_notification_queue SET status='sending',attempts=attempts\+1[\s\S]*?(?=`\))/)?.[0];
assert.ok(select&&claim);
setting(key,"0");
assert.equal(sql.prepare(auto).run("fixture",1).changes,0);
setting(key,"1");
assert.equal(sql.prepare(auto).run("fixture",1).changes,1);
sql.exec("INSERT INTO invoice_notification_queue(invoice_id, channel) VALUES(1, 'email')");
const sms=sql.prepare(select).all(1,25).find(r=>r.channel==="sms");
assert.ok(sms);
assert.deepEqual(sql.prepare(select).all(0,25).map(x=>x.channel),["email"]);
assert.equal(sql.prepare(claim).run(sms.id,sms.status,sms.attempts,sms.updated_at,0).changes,0);
setting(key,"0");
assert.deepEqual(sql.prepare(select).all(1,25).map(x=>x.channel),["email"]);
assert.equal(sql.prepare(claim).run(sms.id,sms.status,sms.attempts,sms.updated_at,1).changes,0);
assert.equal(sql.prepare("SELECT attempts FROM invoice_notification_queue WHERE channel='sms'").get().attempts,0);
console.log("PASS: strict persisted ON, OFF/unknown/DB failure/final-check race block provider fetch, HTTPS only, masked logs, automatic queue SQL gates preserve email.");

// Regression: the browser-facing template helper cannot resolve a server-only vault.
const sharedSms=read("app/lib/sms.ts"), vaultSms=read("app/lib/sms-vault.server.ts");
assert.doesNotMatch(sharedSms,/payment-merchant-vault|sms-vault\.server|export\s+async\s+function\s+(?:saveSmsGatewayCredentials|revealSmsGatewayCredentials|sendSmsViaVault|smsGatewayConfigured)\b/);
assert.match(vaultSms,/from "\.\/payment-merchant-vault\.server"/);
for(const name of ["saveSmsGatewayCredentials","revealSmsGatewayCredentials","sendSmsViaVault","smsGatewayConfigured"])assert.ok(vaultSms.includes("export async function "+name+"("));
const shared=load("app/lib/sms.ts",{crypto,fetch:()=>{throw Error("Template rendering must not send")}});
assert.equal(shared.renderSmsTemplate("Hello {{name}}",{name:"Sample"}).message,"Hello Sample");
assert.equal(shared.renderSmsTemplate("^".repeat(81),{}).parts,2);
assert.equal(shared.renderSmsTemplate("অ".repeat(71),{}).parts,2);
assert.throws(()=>shared.renderSmsTemplate("{{missing}}",{}),/Missing SMS template variable/);
console.log("PASS: SMS client template helper is isolated from credential vault and dispatch exports");

 
// Shared recipient parser regression, preserving the OTP-only legacy bare format.
const otpModule=load("app/lib/customer-onboarding-otp.server.ts",{
  require(name){if(name==="./sms")return shared;throw Error("Unexpected module "+name);}
});
for(const phone of ["01700000000","8801700000000","+8801700000000"," 01700-000000 ","+880 (1700) 000000","01900000000"]){
  const expected=phone==="01900000000"?"8801900000000":"8801700000000";
  assert.equal(shared.normalizeSmsBangladeshMobile(phone),expected);
  assert.equal(otpModule.normalizeBangladeshMobile(phone),"+"+expected);
}
for(const phone of ["abc01700000000","01700000000 ext 1","++8801700000000","+01700000000","+1700000000","+9101700000000","01700000000\n","01700\t000000","0170000000","017000000000","01200000000","001700000000","1700000000","",null,1700000000,{},["01700000000"]]){
  assert.equal(shared.normalizeSmsBangladeshMobile(phone),null);
  assert.equal(otpModule.normalizeBangladeshMobile(phone),phone==="1700000000"?"+8801700000000":null);
}
assert.match(read("app/routes/api.customer-onboarding-otp.tsx"),/normalizeBangladeshMobile\(input\.phone\)/);
assert.match(read("app/routes/api.sms-send.tsx"),/const phoneNumber=normalizeSmsBangladeshMobile;/);
console.log("PASS: customer SMS and OTP share strict contact validation; legacy bare number accepted only by OTP.");

// Reconciled vault recipient regression: retain relay idempotency from main.
let vaultEnabled=true,vaultReads=0,vaultRequests=[];
const vaultModule=load("app/lib/sms-vault.server.ts",{
  require(name){
    if(name==="./sms")return {...shared,isSmsModuleEnabled:async()=>vaultEnabled};
    if(name==="./payment-merchant-vault.server")return {decryptMerchant:async()=>({apiKey:"synthetic-key",senderId:"FIXTURE"})};
    throw Error("Unexpected module "+name);
  },
  Headers,URLSearchParams,btoa,
  fetch:async(_url,init)=>{
    vaultRequests.push({body:JSON.parse(init.body),id:init.headers.get("Idempotency-Key")});
    return {ok:true,json:async()=>({accepted:true,message_id:"synthetic"})};
  }
});
const vaultCtx={tenantId:"fixture",rootSecret:"a".repeat(64),approvedEndpoints:{android_sim_gateway:"https://example.com/fixture"},
  db:{prepare(){vaultReads++;return {bind(){return this},async first(){return {value:JSON.stringify({encrypted_credentials:"synthetic",encryption_iv:"synthetic"})}}}}}};
const vaultSend=(phone,message="hello",id="id-1")=>vaultModule.sendSmsViaVault(vaultCtx,"android_sim_gateway",phone,message,id);
for(const phone of ["abc01700000000","01700000000 ext 1","++8801700000000","+01700000000","01700 000000","01700-000000",null,1700000000,"","1234567","1234567890123456"])
  assert.equal((await vaultSend(phone)).success,false);
// Control bytes must be rejected before trimming or opening the vault.
for(const code of [...Array.from({length:32},(_,i)=>i),127]){
  const control=String.fromCharCode(code);
  for(const phone of [control+"01700000000","01700000000"+control,"01700"+control+"000000"]){
    const result=await vaultSend(phone);
    assert.equal(result.success,false);
    assert.equal(result.error,"Invalid SMS recipient or message");
    assert.equal(vaultReads,0);
    assert.equal(vaultRequests.length,0);
  }
}
for(const message of [null,23,""," ","x".repeat(641),"a\u0000b","a\u000bb"])
  assert.equal((await vaultSend("01700000000",message)).success,false);
assert.equal(vaultReads,0);
assert.equal(vaultRequests.length,0);
for(const phone of ["01700000000","8801700000000","+8801700000000"," 01700000000 "]){
  assert.equal((await vaultSend(phone)).success,true);
  assert.equal(vaultRequests.at(-1).body.to,"8801700000000");
  assert.equal(vaultRequests.at(-1).id,"id-1");
}
assert.equal((await vaultSend("01700000000","hello","bad id")).success,false);
assert.equal(vaultRequests.length,4);
vaultEnabled=false;
assert.equal((await vaultSend("01700000000")).skipped,true);
assert.equal(vaultRequests.length,4);
console.log("PASS: vault rejects malformed recipient/message before credential reads and preserves relay idempotency, OFF blocks sends.");

// Validate every supplied request identity before credential access,
// including providers without a verified idempotency-header contract.
{
  const beforeReads=vaultReads,beforeRequests=vaultRequests.length;
  vaultEnabled=true;
  const providers=["android_sim_gateway","whatsapp_qr_api","ssl_wireless","twilio","vonage","infobip","meta_whatsapp_cloud","telegram_bot","viber"];
  for(const provider of providers){
    const ctx={...vaultCtx,approvedEndpoints:{[provider]:"https://example.com/fixture"}};
    for(const id of ["","bad id","x".repeat(129),null,23,true,["id"],{}, "id\n"]){
      const reads=vaultReads,requests=vaultRequests.length;
      const result=await vaultModule.sendSmsViaVault(ctx,provider,"01700000000","fixture",id);
      assert.equal(result.success,false);
      assert.equal(result.error,"Invalid notification identity");
      assert.equal(vaultReads,reads);
      assert.equal(vaultRequests.length,requests);
    }
  }
  for(const provider of ["android_sim_gateway","whatsapp_qr_api","ssl_wireless"]){
    const ctx={...vaultCtx,approvedEndpoints:{[provider]:"https://example.com/fixture"}};
    for(const id of [undefined,"a","x".repeat(128),"id-1:_."]){
      assert.equal((await vaultModule.sendSmsViaVault(ctx,provider,"01700000000","fixture",id)).success,true);
      assert.equal(vaultRequests.at(-1).id,provider==="ssl_wireless"?null:id??null);
    }
  }
  vaultReads=beforeReads;vaultRequests.length=beforeRequests;vaultEnabled=false;
  console.log("PASS: malformed vault request identities fail closed before credential reads across providers.");
}

// A vault rotation/removal while preparing a request must fail closed.
const vaultDispatchFenceQuery="SELECT value FROM settings WHERE key=? AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value='1')";
{
  vaultEnabled=true;
  const original={encrypted_credentials:"synthetic",encryption_iv:"synthetic"};
  for(const mode of ["unchanged","ciphertext","iv","removed","invalid","read-error","off"]){
    let reads=0;
    const previous=vaultRequests.length;
    const ctx={...vaultCtx,db:{prepare(query){
      assert.equal(query,reads===0?"SELECT value FROM settings WHERE key=?":vaultDispatchFenceQuery);
      return {bind(...keys){assert.deepEqual(keys,reads===0?["sms_vault:fixture:android_sim_gateway"]:["sms_vault:fixture:android_sim_gateway","sms_module_enabled"]);return this;},
        async first(){
          if(++reads===1)return {value:JSON.stringify(original)};
          if(mode==="removed")return null;
          if(mode==="invalid")return {value:"malformed"};
          if(mode==="read-error")throw Error("Synthetic read failure");
          if(mode==="off"){vaultEnabled=false;return null;}
          return {value:JSON.stringify({...original,...(mode==="ciphertext"?{encrypted_credentials:"changed"}:mode==="iv"?{encryption_iv:"changed"}:{})})};
        }};
    }}};
    const result=await vaultModule.sendSmsViaVault(ctx,"android_sim_gateway","01700000000","hello","rotation-fixture");
    assert.equal(reads,2,mode);
    assert.equal(result.success,mode==="unchanged",mode);
    assert.equal(vaultRequests.length-previous,mode==="unchanged"?1:0,mode);
    if(mode==="off")assert.equal(result.skipped,true);
    vaultEnabled=true;
  }
  console.log("PASS: vault snapshot rotation, removal, invalid envelope, read failure and OFF prevent submission.");
}


// The final switch read used to follow the vault comparison. Rotate/remove
// the exact vault row during that read, and revoke the switch immediately
// before the last credential query. Real SQLite enforces the combined fence.
{
  const provider="android_sim_gateway",vaultKey="sms_vault:fixture:"+provider;
  for(const mode of ["unchanged","rotate","same-cipher-new-save","remove","wrong-tenant","off-before-final","missing-switch"]){
    const fixture=new DatabaseSync(":memory:");
    fixture.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)");
    const set=(k,v)=>fixture.prepare("INSERT OR REPLACE INTO settings VALUES(?,?)").run(k,v);
    const original={encrypted_credentials:"fixture",encryption_iv:"fixture",save_id:"first"};
    set("sms_module_enabled","1");set(vaultKey,JSON.stringify(original));
    let checks=0,reads=0,requests=0;
    const localDb={prepare(query){
      const stmt=fixture.prepare(query);let args=[];
      return {bind(...values){args=values;return this;},async first(){
        if(args[0]===vaultKey&&++reads===2){
          if(mode==="off-before-final")set("sms_module_enabled","0");
          if(mode==="missing-switch")fixture.prepare("DELETE FROM settings WHERE key=?").run("sms_module_enabled");
        }
        return stmt.get(...args)??null;
      }};
    }};
    const adapter=load("app/lib/sms-vault.server.ts",{
      require(name){
        if(name==="./sms")return {...shared,isSmsModuleEnabled:async(d)=>{
          const enabled=await shared.isSmsModuleEnabled(d);
          if(++checks===2){
            if(mode==="rotate")set(vaultKey,JSON.stringify({...original,encrypted_credentials:"rotated",save_id:"second"}));
            if(mode==="same-cipher-new-save")set(vaultKey,JSON.stringify({...original,save_id:"second"}));
            if(mode==="remove"||mode==="wrong-tenant")fixture.prepare("DELETE FROM settings WHERE key=?").run(vaultKey);
            if(mode==="wrong-tenant")set("sms_vault:other:"+provider,JSON.stringify(original));
          }
          return enabled;
        }};
        if(name==="./payment-merchant-vault.server")return {decryptMerchant:async()=>({apiKey:"synthetic-key",senderId:"FIXTURE"})};
        throw Error("Unexpected module "+name);
      },
      Headers,URLSearchParams,btoa,
      fetch:async()=>{requests++;return {ok:true,json:async()=>({accepted:true,message_id:"fixture"})};}
    });
    const ctx={...vaultCtx,db:localDb};
    const result=await adapter.sendSmsViaVault(ctx,provider,"01700000000","fixture","final-fence");
    assert.equal(result.success,mode==="unchanged",mode);
    assert.equal(requests,mode==="unchanged"?1:0,mode);
    assert.equal(reads,2,mode);
    if(mode==="off-before-final"||mode==="missing-switch")assert.equal(result.skipped,true,mode);
    fixture.close();
  }
  console.log("PASS: exact tenant vault row and persisted SMS switch checked together before immediate dispatch; no stale credential, synthetic fetch only.");
}

// Immediate vault dispatch must retain the same trusted installation and
// endpoint throughout preparation. No provider I/O after a changed context.
{
  const provider="android_sim_gateway";
  const scenarios=[["none","none"]];
  for(const phase of ["initial","first","decrypt","second","final"])
    for(const change of ["db","tenantId","rootSecret","endpoint","removeEndpoint"])
      scenarios.push([phase,change]);
  for(const [phase,change] of scenarios){
    let reads=0,checks=0,requests=0;
    const originalDb={prepare(query){
      assert.equal(query,reads===0?"SELECT value FROM settings WHERE key=?":vaultDispatchFenceQuery);
      return {bind(...keys){assert.deepEqual(keys,reads===0?["sms_vault:fixture:android_sim_gateway"]:["sms_vault:fixture:android_sim_gateway","sms_module_enabled"]);return this;},
        async first(){mutate(++reads===1?"first":"second");
          return {value:JSON.stringify({encrypted_credentials:"synthetic",encryption_iv:"synthetic"})};}};
    }};
    const ctx={db:originalDb,tenantId:"fixture",rootSecret:"a".repeat(64),
      approvedEndpoints:{[provider]:"https://example.com/fixture"}};
    function mutate(at){
      if(at!==phase)return;
      if(change==="db")ctx.db={prepare(){throw Error("Foreign fixture DB must not be read");}};
      if(change==="tenantId")ctx.tenantId="other";
      if(change==="rootSecret")ctx.rootSecret="b".repeat(64);
      if(change==="endpoint")ctx.approvedEndpoints[provider]="https://example.org/other";
      if(change==="removeEndpoint")delete ctx.approvedEndpoints[provider];
    }
    const adapter=load("app/lib/sms-vault.server.ts",{
      require(name){
        if(name==="./sms")return {...shared,isSmsModuleEnabled:async(db)=>{
          assert.equal(db,originalDb);mutate(++checks===1?"initial":"final");return true;
        }};
        if(name==="./payment-merchant-vault.server")return {decryptMerchant:async()=>{
          mutate("decrypt");return {apiKey:"synthetic-key",senderId:"FIXTURE"};
        }};
        throw Error("Unexpected module "+name);
      },
      Headers,URLSearchParams,btoa,
      fetch:async(url,init)=>{
        requests++;assert.equal(url,"https://example.com/fixture");
        assert.equal(init.headers.get("Idempotency-Key"),"context-fixture");
        return {ok:true,json:async()=>({accepted:true,message_id:"synthetic"})};
      }
    });
    const result=await adapter.sendSmsViaVault(ctx,provider,"01700000000","fixture","context-fixture");
    const unchanged=phase==="none";
    assert.equal(result.success,unchanged,phase+":"+change);
    assert.equal(requests,unchanged?1:0,phase+":"+change);
    if(!unchanged)assert.equal(result.error,"SMS gateway context changed",phase+":"+change);
  }
  console.log("PASS: immediate vault dispatch rejects 25 asynchronous installation/endpoint changes; unchanged context sends once in fixture.");
}

// HTTP 200 is insufficient: reject ambiguous receipts and coercible status values.
{
  let receipt,requests=0;
  const adapter=load("app/lib/sms-vault.server.ts",{
    require(name){
      if(name==="./sms")return {...shared,isSmsModuleEnabled:async()=>true};
      if(name==="./payment-merchant-vault.server")return {decryptMerchant:async()=>({apiKey:"fixture",apiSecret:"fixture",accountSid:"fixture",senderId:"FIXTURE"})};
      throw Error("Unexpected module "+name);
    },
    Headers,URLSearchParams,btoa,
    fetch:async()=>{requests++;return {ok:true,json:async()=>receipt};}
  });
  const fixtures=[
    ["twilio",{sid:"SMfixture",status:"queued"},true],["twilio",{sid:" ",status:"queued"},false],["twilio",{sid:"",status:"sent"},false],["twilio",{sid:"SMfixture",status:["queued"]},false],["twilio",{sid:"SMfixture",status:"failed"},false],
    ["vonage",{messages:[{status:"0","message-id":"fixture"}]},true],["vonage",{messages:[{status:"0","message-id":" "}]},false],["vonage",{messages:[{status:"0","message-id":"fixture"},{status:"1"}]},false],["vonage",{messages:[]},false],
    ["infobip",{messages:[{messageId:"fixture",status:{groupId:1}}]},true],["infobip",{messages:[{messageId:"fixture",status:{groupId:3}}]},true],["infobip",{messages:[{messageId:"fixture",status:{groupId:"3"}}]},true],["infobip",{messages:[{messageId:"fixture",status:{groupId:true}}]},false],["infobip",{messages:[{messageId:"fixture",status:{groupId:[1]}}]},false],["infobip",{messages:[{messageId:" ",status:{groupId:1}}]},false],["infobip",{messages:[{messageId:"fixture",status:{groupId:2}}]},false],
    ["meta_whatsapp_cloud",{messages:[{id:"wamid.fixture"}]},true],["meta_whatsapp_cloud",{messages:[{id:" "}]},false],["meta_whatsapp_cloud",{messages:[{id:"ok"},{id:"other"}]},false],
    ["android_sim_gateway",{accepted:true,message_id:"fixture"},true],["android_sim_gateway",{accepted:true,message_id:" "},false],["android_sim_gateway",{accepted:"true",message_id:"fixture"},false],["android_sim_gateway",{accepted:true,message_id:1},false],["android_sim_gateway",null,false]
  ];
  // The same bounded, visible ASCII receipt ID is required in immediate and
  // scheduled paths. A malformed success response must remain unconfirmed.
  for(const [id,expected] of [["x",true],["x".repeat(256),true],["x".repeat(257),false],[" leading",false],["trailing ",false],["inner space",false],["a\nb",false],["a\u007fb",false],["বাংলা",false]]){
    fixtures.push(
      ["twilio",{sid:id,status:"queued"},expected],
      ["vonage",{messages:[{status:"0","message-id":id}]},expected],
      ["infobip",{messages:[{messageId:id,status:{groupId:1}}]},expected],
      ["meta_whatsapp_cloud",{messages:[{id}]},expected],
      ["android_sim_gateway",{accepted:true,message_id:id},expected]
    );
  }
  for(const [provider,value,expected] of fixtures){
    receipt=value;
    const ctx={...vaultCtx,approvedEndpoints:{[provider]:"https://example.com/fixture"},
      db:{prepare(){return {bind(){return this},async first(){return {value:JSON.stringify({encrypted_credentials:"synthetic",encryption_iv:"synthetic"})}}}}}};
    const result=await adapter.sendSmsViaVault(ctx,provider,"01700000000","fixture");
    assert.equal(result.success,expected,JSON.stringify([provider,value]));
    if(!expected)assert.equal(result.error,"Gateway acceptance unconfirmed");
  }
  assert.equal(requests,fixtures.length);
  console.log("PASS: provider acceptance requires nonblank receipt ID, unambiguous single response and noncoercible status.");
}

// The customer API forwards its durable request identity to either adapter.
assert.match(read("app/routes/api.sms-send.tsx"),/sendSmsViaVault\(selected\.ctx,selected\.provider,a\.phone,message,requestId\)/);
assert.match(read("app/routes/api.sms-send.tsx"),/sendSms\(a\.db,a\.phone,message,requestId\)/);


// Legacy transport must never silently transform arbitrary text into a phone number
// or discard a supplied invalid idempotency identity.
setting(key,"1");
const legacyBaseline=calls.length;
for(const phone of ["abc01700000000","01700000000 ext 1","++8801700000000","+01700000000","01700000000\n",1700000000,null,{},["01700000000"],"1234567","1234567890123456"])
  assert.equal((await sendSms(db,phone,"fixture","id-1")).success,false);
for(const msg of [null,23,""," ","x".repeat(641),"a\u0000b","a\u000bb","a\u007fb"])
  assert.equal((await sendSms(db,"01700000000",msg,"id-1")).success,false);
for(const id of ["","bad id","x".repeat(129),null,23])
  assert.equal((await sendSms(db,"01700000000","fixture",id)).success,false);
assert.equal(calls.length,legacyBaseline);
for(const [phone,expected] of [["01700-000000","8801700000000"],["+880 (1700) 000000","8801700000000"],["+1 (202) 555-0123","12025550123"]]){
  assert.equal((await sendSms(db,phone,"fixture","id-1")).success,true);
  assert.equal(JSON.parse(calls.at(-1)[1].body).to,expected);
  assert.equal(calls.at(-1)[1].headers["Idempotency-Key"],"id-1");
}
assert.equal(calls.length,legacyBaseline+3);
console.log("PASS: legacy gateway rejects malformed recipients, messages and request identities without provider I/O; formatted valid contacts retained.");



// Public password recovery: the loader exposes only capability, never credentials,
// and the disabled/mobile-unconfigured control must be absent from the rendered tree.
{
  let viewData={mobileRecoveryEnabled:false};
  const jsx=(type,props,key)=>({type,props,key});
  const page=load("app/routes/forgot-password.tsx",{
    require(name){
      if(name==="react/jsx-runtime")return {jsx,jsxs:jsx,Fragment:"fragment"};
      if(name==="react")return {useState:initial=>[initial,()=>{}]};
      if(name==="react-router")return {useLoaderData:()=>viewData,useSearchParams:()=>[new URLSearchParams()]};
      if(name==="../components/PublicAuthFrame")return {PublicAuthFrame:"PublicAuthFrame"};
      if(name==="../lib/use-ui-language")return {useUiLanguage:()=>({language:"en",t:value=>value})};
      if(name==="../lib/sms")return shared;
      throw Error("Unexpected dependency "+name);
    },Response
  });
  const cfg={PAYMENT_POLICY_MODE:"owner_standalone",SMS_GATEWAY_URL:"https://fixture.invalid/sms",SMS_GATEWAY_TOKEN:"synthetic-secret"};
  let reads=0;
  const dbFor=value=>({prepare(query){reads++;assert.match(query,/SELECT value FROM settings WHERE key=/);return {bind(key){assert.equal(key,"sms_module_enabled");return this},async first(){return {value}}}}});
  const render=()=>{const element=page.default();return {key:element.key,tree:JSON.stringify(element.type(element.props))}};
  for(const [override,value,expected] of [
    [{}, "1",true],[{},"0",false],[{},"true",false],[{},null,false],
    [{PAYMENT_POLICY_MODE:"central_managed"},"1",false],
    [{PAYMENT_POLICY_TENANT_ID:"fixture-tenant"},"1",false],
    [{PAYMENT_POLICY_DB:{}},"1",false],
    [{SMS_GATEWAY_URL:"http://fixture.invalid/sms"},"1",false],
    [{SMS_GATEWAY_TOKEN:""},"1",false],[{SMS_GATEWAY_TOKEN:"  "},"1",false],
  ]){
    reads=0;
    const env={...cfg,...override,DB:dbFor(value)};
    const response=await page.loader({context:{cloudflare:{env}}});
    assert.equal(response.headers.get("Cache-Control"),"no-store");
    viewData=await response.json();
    assert.deepEqual(viewData,{mobileRecoveryEnabled:expected});
    assert.equal(reads, Object.keys(override).length===0?1:0);
    const rendered=render();
    assert.equal(rendered.tree.includes("Mobile OTP"),expected);
    assert.equal(rendered.tree.includes("recovery-channels"),expected);
    assert.ok(rendered.tree.includes("Registered email"));
    assert.equal(rendered.key,expected?"mobile-enabled":"email-only");
    assert.ok(!rendered.tree.includes("synthetic-secret"));
  }
  const failure=await page.loader({context:{cloudflare:{env:{...cfg,DB:{prepare(){throw Error("synthetic unavailable DB")}}}}}});
  assert.deepEqual(await failure.json(),{mobileRecoveryEnabled:false});
  assert.equal(page.headers()["Cache-Control"],"no-store");
  console.log("PASS: public recovery mobile control omitted on OFF/unavailable/managed installations; email retained and no credentials serialized.");
}

// Legacy password recovery and customer OTP must not access shared challenge
// tables or bypass the installation master switch. All delivery is simulated.
const deniedOtpPolicies=[
 {},{PAYMENT_POLICY_MODE:"unknown"},
 {PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"fixture-tenant",PAYMENT_POLICY_DB:{}},
 {PAYMENT_POLICY_MODE:"owner_standalone",PAYMENT_POLICY_TENANT_ID:"fixture-tenant"},
 {PAYMENT_POLICY_MODE:"owner_standalone",PAYMENT_POLICY_DB:{}}
];
let recoverySwitch=true,recoveryReads=0,recoverySends=0,otpAuthReads=0;
let recoveryMode="ok",recoveryLastOptions,recoveryDuringFetch=()=>{};
const recoveryAuth={isSameOrigin:()=>true,digestHex:async value=>"fixture:"+value};
const recoveryModule=load("app/routes/api.password-reset.request.tsx",{
  require(name){if(name==="../lib/auth.server")return recoveryAuth;if(name==="../lib/sms")return {...shared,isSmsModuleEnabled:async()=>{recoveryReads++;return recoverySwitch;}};throw Error("Unexpected dependency "+name);},
  Response,crypto,Uint8Array,Uint32Array,
  fetch:async(_url,options)=>{recoverySends++;recoveryLastOptions=options;recoveryDuringFetch(options);if(recoveryMode==="throw")throw Error("Synthetic transport failure");return {ok:recoveryMode==="ok"};}
});
const onboardingModule=load("app/routes/api.customer-onboarding-otp.tsx",{
  require(name){
    if(name==="../lib/auth.server")return {isSameOrigin:()=>true,getStaffSession:async()=>{otpAuthReads++;throw Error("Unexpected session access");}};
    if(name==="../lib/sms")return shared;
    if(name==="../lib/customer-onboarding-otp.server")return otpModule;
    throw Error("Unexpected dependency "+name);
  },Response
});
const noOtpDB={prepare(){throw Error("Unexpected OTP DB access");}};
const noOtpKV={get(){throw Error("Unexpected recovery KV access");},put(){throw Error("Unexpected recovery KV write");}};
const otpPost=(handler,env,body)=>handler.action({context:{cloudflare:{env}},request:new Request("https://fixture.invalid/api",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)})});
const recoveryBody={channel:"mobile",identity:"01700000000"};
const recoveryEnv={DB:noOtpDB,CACHE:noOtpKV,SMS_GATEWAY_URL:"https://fixture.invalid/sms",SMS_GATEWAY_TOKEN:"synthetic"};
for(const policy of deniedOtpPolicies){
  assert.equal(shared.allowsLegacySmsInstallation(policy),false);
  assert.equal((await otpPost(recoveryModule,{...recoveryEnv,...policy},recoveryBody)).status,503);
  for(const intent of ["send","verify"])
    assert.equal((await otpPost(onboardingModule,{...recoveryEnv,...policy},{intent,phone:"01700000000"})).status,403);
}
assert.equal(recoveryReads,0);assert.equal(recoverySends,0);assert.equal(otpAuthReads,0);
const standaloneOtp={...recoveryEnv,PAYMENT_POLICY_MODE:"owner_standalone"};
assert.equal(shared.allowsLegacySmsInstallation(standaloneOtp),true);
recoverySwitch=false;
assert.equal((await otpPost(recoveryModule,standaloneOtp,recoveryBody)).status,503);
assert.equal(recoveryReads,1);assert.equal(recoverySends,0);
// Use real SQLite challenge statements; switch OFF after token reservation.
const resetSql=new DatabaseSync(":memory:");
resetSql.exec("CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,phone TEXT,is_active INTEGER); INSERT INTO staff VALUES(1,'Fixture','fixture@example.invalid','01700000000',1);");
// Use the canonical challenge schema, including created_at and its index.
resetSql.exec(read("migrations/0022_staff_password_recovery.sql"));
assert.ok(resetSql.prepare("PRAGMA table_info(staff_password_resets)").all().some(column=>column.name==="created_at"&&column.notnull===1));
assert.ok(resetSql.prepare("PRAGMA index_list(staff_password_resets)").all().some(index=>index.name==="idx_staff_password_resets_staff"));
resetSql.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); INSERT INTO settings VALUES('sms_module_enabled','1');");
let flipRecovery=false;
const resetDB={
 prepare(query){
  const stmt=resetSql.prepare(query);let args=[];
  return {bind(...values){args=values;return this;},async first(){return stmt.get(...args)??null;},async run(){const result=stmt.run(...args);return {success:true,meta:{...result,last_row_id:Number(result.lastInsertRowid)}};}};
 },
 async batch(statements){
  resetSql.exec("BEGIN");
  try{
   const results=[];
   for(const statement of statements)results.push(await statement.run());
   resetSql.exec("COMMIT");
   if(flipRecovery)recoverySwitch=false;
   return results;
  }catch(error){resetSql.exec("ROLLBACK");throw error;}
 }
};
const resetEnv={...standaloneOtp,DB:resetDB,CACHE:{get:async()=>null,put:async()=>{}},APP_BASE_URL:"https://fixture.invalid",RESEND_API_KEY:"synthetic",EMAIL_FROM:"fixture@example.invalid"};
recoverySwitch=true;flipRecovery=true;
assert.equal((await otpPost(recoveryModule,resetEnv,recoveryBody)).status,503);
assert.equal(recoverySends,0);
assert.equal(resetSql.prepare("SELECT count(*) AS n FROM staff_password_resets WHERE used_at IS NULL").get().n,0);
recoverySwitch=true;flipRecovery=false;
resetSql.exec("UPDATE staff SET phone='00880 (1700) 000000' WHERE id=1");
assert.equal((await otpPost(recoveryModule,resetEnv,recoveryBody)).status,200);
assert.equal(recoverySends,1);
assert.equal(JSON.parse(recoveryLastOptions.body).to,"8801700000000");
resetSql.exec("UPDATE staff SET phone='01700000000' WHERE id=1");
recoverySwitch=false;
assert.equal((await otpPost(recoveryModule,{...resetEnv,PAYMENT_POLICY_MODE:"central_managed"},{channel:"email",identity:"fixture@example.invalid"})).status,200);
assert.equal(recoverySends,2);
assert.equal(resetSql.prepare("SELECT count(*) AS n FROM staff_password_resets WHERE staff_id=1 AND channel='mobile' AND used_at IS NULL").get().n,1,'Email recovery must not consume the independent mobile OTP');
// Recovery must refuse unsafe gateway URLs before reserving or delivering OTPs.
recoverySwitch=true;
const resetCount=()=>resetSql.prepare("SELECT count(*) AS n FROM staff_password_resets").get().n;
const activeResetCount=()=>resetSql.prepare("SELECT count(*) AS n FROM staff_password_resets WHERE channel='mobile' AND used_at IS NULL").get().n;
const activeEmailReset=()=>resetSql.prepare("SELECT token_hash FROM staff_password_resets WHERE channel='email' AND used_at IS NULL").get()?.token_hash;
const emailBeforeMobile=activeEmailReset();
assert.ok(emailBeforeMobile);
const beforeUnsafe=resetCount();
for(const url of ["http://fixture.invalid","https://user:pass@fixture.invalid","https://fixture.invalid/#fragment","not-a-url",""]){
  assert.equal(shared.normalizeSmsGatewayUrl(url),null);
  assert.equal((await otpPost(recoveryModule,{...resetEnv,SMS_GATEWAY_URL:url},recoveryBody)).status,503);
  assert.equal(resetCount(),beforeUnsafe);
  assert.equal(recoverySends,2);
}
assert.equal(shared.normalizeSmsGatewayUrl("https://fixture.invalid/sms"),"https://fixture.invalid/sms");
for(const mode of ["throw","http-fail"]){
  recoveryMode=mode;
  const failed=await otpPost(recoveryModule,resetEnv,recoveryBody);
  assert.equal(failed.status,503);
  assert.equal(failed.headers.get("Cache-Control"),"no-store");
  assert.equal(activeResetCount(),0);
  assert.equal(activeEmailReset(),emailBeforeMobile);
  assert.equal(recoveryLastOptions.redirect,"error");
  assert.ok(recoveryLastOptions.signal instanceof AbortSignal);
}
recoveryMode="ok";
assert.equal((await otpPost(recoveryModule,resetEnv,recoveryBody)).status,200);
assert.equal(activeResetCount(),1);
assert.equal(activeEmailReset(),emailBeforeMobile);
assert.equal(recoverySends,5);
// Ambiguous phone must not reserve a new token or call a gateway.
const beforeDuplicate=resetCount(), beforeDuplicateSends=recoverySends;
resetSql.exec("DELETE FROM staff_password_reset_attempts"); // isolated fixture quota reset
resetSql.exec("INSERT INTO staff VALUES(2,'Other','other@example.invalid','+880 (1700) 000000',1)");
for(const identity of ["01700000000","8801700000000","+8801700000000","008801700000000"]){
  assert.equal((await otpPost(recoveryModule,resetEnv,{channel:"mobile",identity})).status,200);
  assert.equal(resetCount(),beforeDuplicate);
  assert.equal(recoverySends,beforeDuplicateSends);
}
// Alias changes and independent IPs must not reset the atomic mobile issuance quota.
resetSql.exec("DELETE FROM staff_password_reset_attempts");
const rateEnv={...resetEnv,CACHE:noOtpKV};
const issueRows=()=>resetSql.prepare("SELECT identity_hash,COUNT(*) AS n FROM staff_password_reset_attempts GROUP BY identity_hash ORDER BY identity_hash").all().map(r=>[r.identity_hash,r.n]);
const issueFromIp=(identity,ip)=>recoveryModule.action({context:{cloudflare:{env:rateEnv}},request:new Request("https://fixture.invalid/api",{method:"POST",headers:{"Content-Type":"application/json","CF-Connecting-IP":ip},body:JSON.stringify({channel:"mobile",identity})})});
const recoveryAliases=["01700000000","8801700000000","+8801700000000","008801700000000","01700-000000","+880 (1700) 000000"];
for(const [i,identity] of recoveryAliases.entries()){
  assert.equal(shared.legacySmsRecoveryPhone(identity).local,"01700000000");
  assert.equal((await otpPost(recoveryModule,rateEnv,{channel:"mobile",identity})).status,i===5?429:200);
}
for(const identity of ["01700000000\n","\t01700000000","01700000000"+" ".repeat(19)+"x","01700000000"+" ".repeat(243)+"x"]){
  assert.equal((await otpPost(recoveryModule,rateEnv,{channel:"mobile",identity})).status,200);
}
assert.deepEqual(issueRows().map(r=>r[1]),[5,5]);
const beforeIssuePhone=issueRows();
assert.equal((await issueFromIp(recoveryBody.identity,"192.0.2.1")).status,429);
assert.deepEqual(issueRows(),beforeIssuePhone);
for(let i=0;i<20;i++)assert.equal((await issueFromIp("019"+String(i).padStart(8,"0"),"192.0.2.2")).status,200);
const beforeIssueIp=issueRows();
assert.equal((await issueFromIp("01800000000","192.0.2.2")).status,429);
assert.deepEqual(issueRows(),beforeIssueIp);
resetSql.exec("UPDATE staff_password_reset_attempts SET created_at=datetime('now','-6 minutes')");
assert.equal((await issueFromIp(recoveryBody.identity,"192.0.2.1")).status,429);
resetSql.exec("UPDATE staff_password_reset_attempts SET created_at=datetime('now','-16 minutes')");
assert.equal((await issueFromIp(recoveryBody.identity,"192.0.2.2")).status,200);
assert.equal(resetCount(),beforeDuplicate);
assert.equal(recoverySends,beforeDuplicateSends);
// Failed atomic reservation rolls back invalidation; neither the previous OTP
// nor the independent email link may be consumed by a failed database insert.
resetSql.exec("DELETE FROM staff_password_reset_attempts");
resetSql.exec("DELETE FROM staff WHERE id=2");
const mobileBeforeFailedReservation=resetSql.prepare("SELECT id FROM staff_password_resets WHERE channel='mobile' AND used_at IS NULL").get().id;
resetSql.exec("CREATE TRIGGER reject_mobile_fixture BEFORE INSERT ON staff_password_resets WHEN NEW.channel='mobile' BEGIN SELECT RAISE(ABORT,'synthetic insert failure'); END");
assert.equal((await otpPost(recoveryModule,resetEnv,recoveryBody)).status,503);
assert.equal(resetCount(),beforeDuplicate);
assert.equal(activeResetCount(),1);
assert.equal(resetSql.prepare("SELECT id FROM staff_password_resets WHERE channel='mobile' AND used_at IS NULL").get().id,mobileBeforeFailedReservation);
assert.equal(activeEmailReset(),emailBeforeMobile);
assert.equal(recoverySends,beforeDuplicateSends);
// Scope the injected failure to its rollback test; subsequent positive cases must
// exercise the real reservation path with the canonical schema restored.
resetSql.exec("DROP TRIGGER reject_mobile_fixture");
assert.equal(resetSql.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='trigger' AND name='reject_mobile_fixture'").get().n,0);
// Lookup may match a malformed stored phone after stripping punctuation;
// the outbound fence must return the generic response without reservation or I/O.
resetSql.exec("DELETE FROM staff_password_reset_attempts");
resetSql.exec("UPDATE staff SET phone='++8801700000000' WHERE id=1");
assert.equal((await otpPost(recoveryModule,resetEnv,recoveryBody)).status,200);
assert.equal(resetCount(),beforeDuplicate);
assert.equal(recoverySends,beforeDuplicateSends);
assert.equal(activeResetCount(),1);
assert.equal(activeEmailReset(),emailBeforeMobile);
resetSql.exec("UPDATE staff SET phone='01700000000' WHERE id=1");
resetSql.exec("DROP TABLE staff_password_reset_attempts"); // synthetic schema unavailable
assert.equal((await otpPost(recoveryModule,rateEnv,recoveryBody)).status,503);
assert.equal(resetCount(),beforeDuplicate);
assert.equal(recoverySends,beforeDuplicateSends);
resetSql.exec(read("migrations/0022_staff_password_recovery.sql"));
// Gateway acceptance must precede the first usable reset hash. Exercise the
// actual route and SQL with synthetic provider I/O; never send an SMS.
for(const mode of ["accepted","switch-off","persisted-off","deactivated","changed-phone","duplicate","expired","superseded","changed-marker"]){
  resetSql.exec("DELETE FROM staff_password_reset_attempts; DELETE FROM staff_password_resets WHERE channel='mobile'; DELETE FROM staff WHERE id=2; UPDATE staff SET is_active=1,phone='01700000000' WHERE id=1; UPDATE settings SET value='1';");
  recoverySwitch=true;
  let expectedHash="",originalExpiry="",pendingId=0;
  recoveryDuringFetch=options=>{
    const code=JSON.parse(options.body).message.match(/OTP is (\d{6})\./)?.[1];
    assert.ok(code,mode);
    expectedHash="fixture:mobile-reset|1|"+code;
    const pending=resetSql.prepare("SELECT id,token_hash,expires_at FROM staff_password_resets WHERE channel='mobile' AND used_at IS NULL").get();
    assert.ok(pending.token_hash.startsWith("pending:"),mode);
    assert.notEqual(pending.token_hash,expectedHash,mode);
    originalExpiry=pending.expires_at;pendingId=pending.id;
    if(mode==="switch-off")recoverySwitch=false;
    if(mode==="persisted-off")resetSql.exec("UPDATE settings SET value='0'");
    if(mode==="deactivated")resetSql.exec("UPDATE staff SET is_active=0 WHERE id=1");
    if(mode==="changed-phone")resetSql.exec("UPDATE staff SET phone='01900000000' WHERE id=1");
    if(mode==="duplicate")resetSql.exec("INSERT INTO staff VALUES(2,'Other','other@example.invalid','01700000000',1)");
    if(mode==="expired")resetSql.exec("UPDATE staff_password_resets SET expires_at=datetime('now','-1 minute') WHERE channel='mobile'");
    if(mode==="superseded")resetSql.exec("UPDATE staff_password_resets SET used_at=datetime('now') WHERE channel='mobile'; INSERT INTO staff_password_resets(staff_id,channel,token_hash,expires_at) VALUES(1,'mobile','pending:newer',datetime('now','+5 minutes'))");
    if(mode==="changed-marker")resetSql.exec("UPDATE staff_password_resets SET token_hash='pending:changed' WHERE channel='mobile'");
  };
  const response=await otpPost(recoveryModule,resetEnv,recoveryBody);
  recoveryDuringFetch=()=>{};
  assert.equal(response.status,mode==="accepted"?200:503,mode);
  const row=resetSql.prepare("SELECT token_hash,expires_at,used_at FROM staff_password_resets WHERE id=?").get(pendingId);
  if(mode==="accepted"){
    assert.equal(row.token_hash,expectedHash,mode);
    assert.equal(row.expires_at,originalExpiry,mode);
    assert.equal(row.used_at,null,mode);
  }else{
    assert.notEqual(row.token_hash,expectedHash,mode);
    if(mode==="superseded")assert.equal(resetSql.prepare("SELECT used_at FROM staff_password_resets WHERE token_hash='pending:newer'").get().used_at,null);
    if(mode==="changed-marker")assert.equal(row.used_at,null);
  }
  assert.equal(activeEmailReset(),emailBeforeMobile,mode);
}
recoverySwitch=true;
resetSql.close();
assert.match(read("app/routes/api.customer-onboarding-otp.tsx"),/sendSms\(env\.DB, phone, [^\n]+, challengeId\)/);
console.log("PASS: legacy OTP issuance and verification denied in ambiguous installations; mobile recovery OFF and reservation race block delivery, email preserved.");

// Retry timestamps must be evaluated by SQLite, not bound as SQL source text.
const retrySql=dispatch.match(/UPDATE invoice_notification_queue SET status=\?,last_error=\?,next_attempt_at=datetime\('now',\?\),updated_at=datetime\('now'\) WHERE id=\? AND status='sending' AND attempts=\?/)[0];
assert.match(dispatch,/const retryModifier=row\.channel!=="sms"&&status==="failed"&&attempts<4\?\x60\+\$\{retryHours\} hours\x60:null;/);
assert.match(dispatch,/\.bind\(status,result\.error\|\|null,retryModifier,row\.id,attempts\)/);
const retryDb=new DatabaseSync(":memory:");
retryDb.exec("CREATE TABLE invoice_notification_queue(id INTEGER PRIMARY KEY,status TEXT,last_error TEXT,next_attempt_at TEXT,updated_at TEXT,attempts INTEGER); INSERT INTO invoice_notification_queue VALUES(1,'sending',NULL,NULL,datetime('now'),1);");
const retryUpdate=retryDb.prepare(retrySql);
for(const hours of [1,6,24]){
  const modifier="+"+hours+" hours";
  retryDb.exec("UPDATE invoice_notification_queue SET status='sending'");
  retryUpdate.run("failed","synthetic",modifier,1,1);
  const row=retryDb.prepare("SELECT next_attempt_at=datetime('now',?) AS exact,next_attempt_at<=datetime('now') AS due,datetime(next_attempt_at) IS NOT NULL AS valid FROM invoice_notification_queue").get(modifier);
  assert.equal(row.exact,1);
  assert.equal(row.due,0);
  assert.equal(row.valid,1);
}
for(const status of ["sent","not_configured","failed"]){
  retryDb.exec("UPDATE invoice_notification_queue SET status='sending'");
  retryUpdate.run(status,null,null,1,1);
  assert.equal(retryDb.prepare("SELECT next_attempt_at FROM invoice_notification_queue").get().next_attempt_at,null);
}
retryDb.close();
console.log("PASS: invoice notification retry backoff is a real SQLite timestamp; terminal status clears schedule.");


// Execute actual route SQL against isolated SQLite; no provider or live DB.
{
  const otpRouteSource=read("app/routes/api.customer-onboarding-otp.tsx");
  const otpWrongSql=otpRouteSource.match(/"UPDATE customer_onboarding_otp_challenges SET attempt_count=attempt_count\+1[^"]+RETURNING attempt_count"/)?.[0]?.slice(1,-1);
  const otpRightSql=otpRouteSource.match(/"UPDATE customer_onboarding_otp_challenges SET status='verified',verified_at=datetime\('now'\)[^"]+attempt_count<5[^"]+"/)?.[0]?.slice(1,-1);
  assert.ok(otpWrongSql&&otpRightSql);
  assert.match(otpRouteSource,/if \(challenge\.status === "verified"\) \{\s*if \(submittedHash !== challenge\.otp_hash\) return json/);
  const attemptDb=new DatabaseSync(":memory:");
  attemptDb.exec("CREATE TABLE customer_onboarding_otp_challenges(challenge_id TEXT PRIMARY KEY,phone_hash TEXT,staff_id INTEGER,otp_hash TEXT,status TEXT,attempt_count INTEGER,otp_expires_at TEXT,verified_at TEXT); INSERT INTO customer_onboarding_otp_challenges VALUES('fixture','phone',7,'correct','pending',0,datetime('now','+5 minutes'),NULL)");
  const otpWrong=attemptDb.prepare(otpWrongSql),otpRight=attemptDb.prepare(otpRightSql);
  const attemptRow=()=>attemptDb.prepare("SELECT attempt_count,status FROM customer_onboarding_otp_challenges WHERE challenge_id='fixture'").get();
  const resetAttempt=(count=0,expiry="+5 minutes")=>attemptDb.prepare("UPDATE customer_onboarding_otp_challenges SET status='pending',attempt_count=?,otp_expires_at=datetime('now',?),verified_at=NULL").run(count,expiry);
  const staleWrite=attemptDb.prepare("UPDATE customer_onboarding_otp_challenges SET attempt_count=?,status=? WHERE challenge_id=? AND status='pending'");
  const firstRead=attemptRow().attempt_count,secondRead=attemptRow().attempt_count;
  staleWrite.run(firstRead+1,"pending","fixture");staleWrite.run(secondRead+1,"pending","fixture");
  assert.equal(attemptRow().attempt_count,1);
  resetAttempt();
  for(let count=1;count<=5;count++){
    assert.equal(otpWrong.get("fixture","phone",7,"correct")?.attempt_count,count);
    assert.equal(attemptRow().status,count===5?"failed":"pending");
  }
  assert.equal(otpWrong.get("fixture","phone",7,"correct"),undefined);
  assert.equal(otpRight.run("fixture","phone",7,"correct").changes,0);
  assert.equal(attemptRow().attempt_count,5);
  resetAttempt();
  assert.equal(otpWrong.get("fixture","other",7,"correct"),undefined);
  assert.equal(otpWrong.get("fixture","phone",8,"correct"),undefined);
  assert.equal(otpRight.run("fixture","other",7,"correct").changes,0);
  assert.equal(otpRight.run("fixture","phone",8,"correct").changes,0);
  assert.equal(attemptRow().attempt_count,0);
  attemptDb.exec("UPDATE customer_onboarding_otp_challenges SET otp_hash='replacement'");
  assert.equal(otpWrong.get("fixture","phone",7,"correct"),undefined);
  assert.equal(otpRight.run("fixture","phone",7,"correct").changes,0);
  assert.equal(attemptRow().attempt_count,0);
  assert.equal(attemptRow().status,"pending");
  attemptDb.exec("UPDATE customer_onboarding_otp_challenges SET otp_hash='correct'");
  resetAttempt(0,"-1 minute");
  assert.equal(otpWrong.get("fixture","phone",7,"correct"),undefined);
  assert.equal(otpRight.run("fixture","phone",7,"correct").changes,0);
  resetAttempt(4);
  assert.equal(otpRight.run("fixture","phone",7,"correct").changes,1);
  assert.equal(attemptRow().status,"verified");
  assert.equal(otpWrong.get("fixture","phone",7,"correct"),undefined);
  assert.equal(otpRight.run("fixture","phone",7,"correct").changes,0);
  assert.equal(attemptRow().attempt_count,4);
  resetAttempt(4);
  assert.equal(otpWrong.get("fixture","phone",7,"correct")?.attempt_count,5);
  assert.equal(otpRight.run("fixture","phone",7,"correct").changes,0);
  assert.equal(attemptRow().status,"failed");
  attemptDb.close();
  console.log("PASS: atomic OTP attempts, terminal lockout, phone/staff/expiry fences and no stale correct-code write.");
}

// OTP atomic issuance quotas: exercise the actual route statement with SQLite.
{
  const issuanceSource=read("app/routes/api.customer-onboarding-otp.tsx");
  const reservationSql=issuanceSource.match(/\x60(INSERT INTO customer_onboarding_otp_challenges[\s\S]*?RETURNING challenge_id)\x60/)?.[1];
  assert.ok(reservationSql);
  assert.match(issuanceSource,/\.bind\(challengeId, phoneHash, ipHash, staff\.staffId, otpHash, phoneHash, staff\.staffId, ipHash\)/);
  assert.match(issuanceSource,/if \(!reserved\) return json\([^\n]+429\);/);
  const issuanceDb=new DatabaseSync(":memory:");
  issuanceDb.exec("CREATE TABLE customer_onboarding_otp_challenges(challenge_id TEXT PRIMARY KEY,phone_hash TEXT,ip_hash TEXT,staff_id INTEGER,otp_hash TEXT,status TEXT,attempt_count INTEGER,otp_expires_at TEXT,created_at TEXT DEFAULT (datetime('now')))");
  const reserve=issuanceDb.prepare(reservationSql);
  let seq=0;
  const issue=(phone,staff,ip)=>{
    const id="fixture-"+(++seq);
    return reserve.get(id,phone,ip,staff,"synthetic",phone,staff,ip)?.challenge_id===id;
  };
  const clear=()=>issuanceDb.exec("DELETE FROM customer_onboarding_otp_challenges");
  const count=()=>issuanceDb.prepare("SELECT COUNT(*) AS n FROM customer_onboarding_otp_challenges").get().n;
  for(let i=0;i<3;i++)assert.equal(issue("phone",i,"ip-"+i),true);
  assert.equal(issue("phone",4,"other-ip"),false);assert.equal(count(),3);
  issuanceDb.exec("UPDATE customer_onboarding_otp_challenges SET status='failed'");
  assert.equal(issue("phone",4,"other-ip"),false);
  issuanceDb.exec("UPDATE customer_onboarding_otp_challenges SET created_at=datetime('now','-2 hours')");
  assert.equal(issue("phone",4,"other-ip"),true);assert.equal(count(),4);
  clear();
  for(let i=0;i<30;i++)assert.equal(issue("phone-"+i,7,"ip-"+i),true);
  assert.equal(issue("new-phone",7,"new-ip"),false);assert.equal(count(),30);
  assert.equal(issue("new-phone",8,"new-ip"),true);
  clear();
  for(let i=0;i<15;i++)assert.equal(issue("phone-"+i,i,"ip"),true);
  assert.equal(issue("fresh-phone",90,"ip"),false);assert.equal(count(),15);
  assert.equal(issue("fresh-phone",90,"other-ip"),true);
  const row=issuanceDb.prepare("SELECT status,attempt_count,otp_expires_at>datetime('now') AS valid FROM customer_onboarding_otp_challenges WHERE phone_hash='fresh-phone'").get();
  assert.equal(row.status,"pending");assert.equal(row.attempt_count,0);assert.equal(row.valid,0);
  // A reservation counts against quota but is not usable before acceptance.
  const activationSql=issuanceSource.match(/"UPDATE customer_onboarding_otp_challenges SET otp_expires_at=[^"]+RETURNING unixepoch[^"]+"/)?.[0]?.slice(1,-1);
  assert.ok(activationSql);
  const activate=issuanceDb.prepare(activationSql);
  const findFresh=()=>issuanceDb.prepare("SELECT challenge_id FROM customer_onboarding_otp_challenges WHERE phone_hash='fresh-phone'").get().challenge_id;
  const id=findFresh();
  assert.equal(activate.get(id,"wrong",90,"synthetic"),undefined);
  assert.equal(activate.get(id,"fresh-phone",91,"synthetic"),undefined);
  assert.equal(activate.get(id,"fresh-phone",90,"wrong"),undefined);
  assert.equal(issuanceDb.prepare("SELECT otp_expires_at>datetime('now') AS valid FROM customer_onboarding_otp_challenges WHERE challenge_id=?").get(id).valid,0);
  const activated=activate.get(id,"fresh-phone",90,"synthetic");
  assert.ok(activated.expires_in_seconds>0&&activated.expires_in_seconds<=300);
  assert.equal(activate.get(id,"fresh-phone",90,"synthetic"),undefined);
  assert.equal(issuanceDb.prepare("SELECT otp_expires_at=datetime(created_at,'+5 minutes') AS correct FROM customer_onboarding_otp_challenges WHERE challenge_id=?").get(id).correct,1);
  for(const mode of ["expired","failed","changed-hash","attempted"]){
    clear();
    assert.equal(issue("fresh-phone",90,"other-ip"),true);
    const next=findFresh();
    if(mode==="expired")issuanceDb.exec("UPDATE customer_onboarding_otp_challenges SET created_at=datetime('now','-6 minutes'),otp_expires_at=datetime('now','-6 minutes')");
    if(mode==="failed")issuanceDb.exec("UPDATE customer_onboarding_otp_challenges SET status='failed'");
    if(mode==="changed-hash")issuanceDb.exec("UPDATE customer_onboarding_otp_challenges SET otp_hash='changed'");
    if(mode==="attempted")issuanceDb.exec("UPDATE customer_onboarding_otp_challenges SET attempt_count=1");
    assert.equal(activate.get(next,"fresh-phone",90,"synthetic"),undefined,mode);
    assert.equal(issuanceDb.prepare("SELECT otp_expires_at>datetime('now') AS valid FROM customer_onboarding_otp_challenges WHERE challenge_id=?").get(next).valid,0,mode);
  }
  assert.ok(issuanceSource.indexOf("const issued = await")>issuanceSource.indexOf("if (!sent)"));
  issuanceDb.close();
  console.log("PASS: OTP atomic issuance quotas preserve 3/30/15 hourly limits and count failed reservations.");
}


// Bounded stale notification claims and compare-and-set completion. SQLite only.
{
  const expireSql=dispatch.match(/UPDATE invoice_notification_queue SET status='failed',last_error=CASE WHEN channel='sms'[^`]+/)?.[0];
  const auditSql=dispatch.match(/INSERT INTO invoice_notifications\(invoice_id,channel,recipient,status,detail\) SELECT [^"]+/)?.[0];
  assert.ok(expireSql&&auditSql);
  const leaseDb=new DatabaseSync(":memory:");
  leaseDb.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE invoice_notification_queue(id INTEGER PRIMARY KEY,invoice_id INTEGER,channel TEXT,status TEXT,attempts INTEGER,updated_at TEXT,next_attempt_at TEXT,last_error TEXT); CREATE TABLE invoice_notifications(invoice_id INTEGER,channel TEXT,recipient TEXT,status TEXT,detail TEXT); CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,invoice_number TEXT,amount REAL,due_date TEXT); CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,phone TEXT,mobile_number TEXT,email TEXT); INSERT INTO settings VALUES('sms_module_enabled','1'); INSERT INTO invoices VALUES(1,1,'FIXTURE',50,NULL); INSERT INTO customers VALUES(1,'Fixture','01700000000',NULL,'fixture@example.invalid');");
  const expire=leaseDb.prepare(expireSql),pick=leaseDb.prepare(select),take=leaseDb.prepare(claim),log=leaseDb.prepare(auditSql),finish=leaseDb.prepare(retrySql);
  const add=leaseDb.prepare("INSERT INTO invoice_notification_queue VALUES(?,1,?,'sending',?,datetime('now',?),NULL,NULL)");
  const row=id=>leaseDb.prepare("SELECT * FROM invoice_notification_queue WHERE id=?").get(id);
  add.run(6,"sms",1,"-31 minutes");
  add.run(1,"sms",4,"-31 minutes");add.run(2,"email",3,"-31 minutes");add.run(3,"email",4,"-31 minutes");add.run(4,"sms",4,"-1 minute");add.run(5,"sms",5,"-31 minutes");
  assert.deepEqual(pick.all(1,25).map(x=>x.id),[2]);
  assert.equal(take.run(1,"sending",4,row(1).updated_at,1).changes,0);
  assert.equal(take.run(5,"sending",5,row(5).updated_at,1).changes,0);
  leaseDb.exec("UPDATE settings SET value='0'");
  assert.equal(expire.run(1,25).changes,1);assert.equal(row(1).status,"sending");
  assert.equal(row(3).status,"failed");assert.equal(row(3).attempts,4);assert.equal(row(3).next_attempt_at,null);
  assert.deepEqual(pick.all(1,25).map(x=>x.id),[2]);
  leaseDb.exec("UPDATE settings SET value='1'");
  assert.equal(expire.run(0,25).changes,0);
  assert.equal(expire.run(1,1).changes,1);assert.equal(row(1).status,"failed");assert.equal(row(1).attempts,4);assert.equal(row(5).status,"sending");
  assert.equal(expire.run(1,25).changes,2);assert.equal(row(5).status,"failed");assert.equal(row(5).attempts,5);
  assert.equal(row(6).status,"failed");assert.equal(row(6).attempts,1);assert.equal(row(6).next_attempt_at,null);
  assert.match(row(6).last_error,/delivery outcome unknown/);
  assert.equal(take.run(6,"failed",1,row(6).updated_at,1).changes,0);
  assert.equal(row(4).status,"sending");assert.equal(expire.run(1,25).changes,0);
  // Fresh queued SMS can still be claimed; previously failed SMS cannot be replayed.
  leaseDb.exec("INSERT INTO invoice_notification_queue VALUES(7,1,'sms','queued',0,datetime('now'),NULL,NULL),(8,1,'sms','failed',1,datetime('now'),datetime('now','-1 minute'),'ambiguous')");
  assert.deepEqual(pick.all(1,25).map(x=>x.id),[2,7]);
  assert.equal(take.run(8,"failed",1,row(8).updated_at,1).changes,0);
  assert.equal(take.run(7,"queued",0,row(7).updated_at,1).changes,1);
  assert.equal(finish.run("failed","synthetic",null,7,1).changes,1);
  assert.equal(take.run(7,"failed",1,row(7).updated_at,1).changes,0);
  assert.equal(take.run(2,"sending",3,row(2).updated_at,1).changes,1);assert.equal(row(2).attempts,4);
  assert.equal(log.run(1,"email","fixture","sent",null,2,3).changes,0);
  assert.equal(finish.run("sent",null,null,2,3).changes,0);assert.equal(row(2).status,"sending");
  assert.equal(log.run(1,"email","fixture","sent",null,2,4).changes,1);
  assert.equal(finish.run("sent",null,null,2,4).changes,1);assert.equal(row(2).status,"sent");
  assert.equal(log.run(1,"email","fixture","failed",null,2,4).changes,0);
  assert.equal(finish.run("failed",null,"+1 hours",2,4).changes,0);assert.equal(row(2).status,"sent");
  assert.equal(leaseDb.prepare("SELECT COUNT(*) AS n FROM invoice_notifications").get().n,1);
  assert.equal(pick.all(1,25).length,0);
  assert.equal(finish.run("sent",null,null,1,4).changes,0);
  assert.equal(log.run(1,"sms","fixture","sent",null,1,4).changes,0);
  leaseDb.close();
  console.log("PASS: unknown SMS delivery never automatically replays; bounded email retries and current-claim CAS remain; OFF pauses SMS.");
}

 
// Execute the actual cron dispatcher with a synthetic SQLite D1 adapter.
// Stale snapshots or ambiguous SMS claim receipts never reach provider I/O.
{
  const from=dispatch.indexOf("async function dispatchInvoiceNotificationQueue(");
  const to=dispatch.indexOf("export default {",from);
  assert.ok(from>=0&&to>from);
  const compiled=ts.transpileModule(dispatch.slice(from,to),{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022}});
  assert.deepEqual(compiled.diagnostics,[]);
  for(const mode of ["valid","selection-failed","selection-malformed","claim-failed","claim-coerced","phone-changed","customer-changed","invoice-changed","claim-lost","off"]){
    const fixture=new DatabaseSync(":memory:");
    fixture.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE invoice_notification_queue(id INTEGER PRIMARY KEY,invoice_id INTEGER,channel TEXT,status TEXT,attempts INTEGER,updated_at TEXT,next_attempt_at TEXT,last_error TEXT); CREATE TABLE invoice_notifications(invoice_id INTEGER,channel TEXT,recipient TEXT,status TEXT,detail TEXT); CREATE TABLE invoices(id INTEGER PRIMARY KEY,customer_id INTEGER,invoice_number TEXT,amount REAL,due_date TEXT); CREATE TABLE customers(id INTEGER PRIMARY KEY,name TEXT,phone TEXT,mobile_number TEXT,email TEXT); INSERT INTO settings VALUES('sms_module_enabled','1'); INSERT INTO invoices VALUES(1,1,'FIXTURE',50,NULL); INSERT INTO customers VALUES(1,'Fixture','01700000000',NULL,NULL),(2,'Other','01700000000',NULL,NULL); INSERT INTO invoice_notification_queue VALUES(1,1,'sms','queued',0,datetime('now'),NULL,NULL);");
    let submissions=0;
    const adapter={prepare(query){
      const statement=fixture.prepare(query);let args=[];
      return {bind(...values){args=values;return this;},async first(){return statement.get(...args)??null;},
        async all(){
          const results=statement.all(...args);
          if(mode==="selection-failed")return {success:false,results};
          if(mode==="selection-malformed")return {success:true,results:null};
          return {success:true,results};
        },
        async run(){
          const meta=statement.run(...args);
          if(query.includes("SET status='sending',attempts=attempts+1")){
            if(mode==="claim-failed")return {success:false,meta};
            if(mode==="claim-coerced")return {success:true,meta:{...meta,changes:"1"}};
            if(mode==="phone-changed")fixture.exec("UPDATE customers SET phone='01800000000' WHERE id=1");
            if(mode==="customer-changed")fixture.exec("UPDATE invoices SET customer_id=2");
            if(mode==="invoice-changed")fixture.exec("UPDATE invoices SET amount=75");
            if(mode==="claim-lost")fixture.exec("UPDATE invoice_notification_queue SET status='failed'");
            if(mode==="off")fixture.exec("UPDATE settings SET value='0'");
          }
          return {success:true,meta};
        }};
    },async batch(statements){
      fixture.exec("BEGIN");
      try{const results=[];for(const statement of statements)results.push(await statement.run());fixture.exec("COMMIT");return results;}
      catch(error){fixture.exec("ROLLBACK");throw error;}
    }};
    const invoke=runInNewContext(compiled.outputText+"\ndispatchInvoiceNotificationQueue",{
      URL,allowsLegacySmsInstallation:()=>true,isSmsModuleEnabled:async()=>fixture.prepare("SELECT value FROM settings WHERE key='sms_module_enabled'").get().value==="1",
      sendSms:async(_db,phone,message,identity)=>{submissions++;assert.equal(phone,"01700000000");assert.match(message,/FIXTURE.*50\.00/);assert.equal(identity,"invoice:1");return {success:true};},
      sendMonthlyBillingEmail:async()=>{throw Error("Unexpected email");}
    });
    await invoke({DB:adapter},25);
    assert.equal(submissions,mode==="valid"?1:0,mode);
    const state=fixture.prepare("SELECT status,attempts FROM invoice_notification_queue").get();
    const receipts=fixture.prepare("SELECT count(*) AS n FROM invoice_notifications").get().n;
    assert.equal(receipts,mode==="valid"?1:0,mode);
    if(mode==="valid"){assert.equal(state.status,"sent");assert.equal(state.attempts,1);}
    if(["phone-changed","customer-changed","invoice-changed","off","selection-failed","selection-malformed"].includes(mode)){assert.equal(state.status,"queued",mode);assert.equal(state.attempts,0,mode);}
    if(["claim-failed","claim-coerced"].includes(mode)){assert.equal(state.status,"sending",mode);assert.equal(state.attempts,1,mode);}
    if(mode==="claim-lost")assert.equal(state.status,"failed");
    fixture.close();
  }
  console.log("PASS: real invoice SMS dispatcher rejects ambiguous D1 receipts, stale contacts/invoices and lost claims without provider submission.");
}

// Completion must use the same installation fence as issuance, before any
// staff/challenge lookup or rate-limit read/write. Email stays independent.
{
  const completion=load("app/routes/api.password-reset.complete.tsx",{
    require(name){
      if(name==="../lib/auth.server")return {...recoveryAuth,hashPassword:async()=>{throw Error("Unexpected password mutation");}};
      if(name==="../lib/sms")return shared;
      throw Error("Unexpected dependency "+name);
    },Response
  });
  const body={channel:"mobile",identity:"01700000000",otp:"123456",password:"synthetic-password"};
  for(const policy of deniedOtpPolicies){
    const response=await otpPost(completion,{...recoveryEnv,...policy},body);
    assert.equal(response.status,503);
    assert.equal(response.headers.get("Cache-Control"),"no-store");
  }
  const completionSql=new DatabaseSync(":memory:");
  completionSql.exec("CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,phone TEXT,is_active INTEGER); INSERT INTO staff VALUES(1,'Fixture',NULL,'01700000000',1);");
  completionSql.exec(read("migrations/0022_staff_password_recovery.sql"));
  completionSql.exec(read("migrations/0001_staff_auth.sql"));
  completionSql.exec("CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,revoked_after_ms INTEGER,password_created_at TEXT,changed_at TEXT); CREATE TABLE staff_login_activity(staff_id INTEGER,event_type TEXT,ip_address TEXT,user_agent TEXT); INSERT INTO staff_auth(staff_id,password_hash,password_salt) VALUES(1,'original','original');");
  let reads=0,kvReads=0,kvWrites=0;
  const completionEnv={...standaloneOtp,DB:{prepare(query){reads++;const stmt=completionSql.prepare(query);return {bind(...args){return {async first(){return stmt.get(...args)??null;},async run(){return {success:true,meta:stmt.run(...args)};}};}};}},CACHE:{async get(){kvReads++;throw Error("Unexpected mobile rate-limit KV read");},async put(){kvWrites++;throw Error("Unexpected mobile rate-limit KV write");}}};
  const attemptRows=()=>completionSql.prepare("SELECT identity_hash,COUNT(*) AS n FROM staff_password_reset_attempts GROUP BY identity_hash ORDER BY identity_hash").all().map(r=>[r.identity_hash,r.n]);
  // No matching token: valid standalone mobile request reaches its own lookup.
  assert.equal((await otpPost(completion,completionEnv,body)).status,400);
  assert.equal(reads,3);assert.equal(kvReads,0);assert.equal(kvWrites,0);
  assert.deepEqual(attemptRows().map(r=>r[1]),[1,1]);
  // OFF only stops new sends; existing isolated challenges may still be checked.
  // Email is unaffected by this mobile-specific fence.
  assert.equal((await otpPost(completion,{...completionEnv,PAYMENT_POLICY_MODE:"central_managed"},{token:"a".repeat(64),password:body.password})).status,400);
  assert.equal(reads,4);assert.equal(kvReads,0);assert.equal(kvWrites,0);
  completionSql.exec("INSERT INTO staff VALUES(2,'Other',NULL,'008801700000000',1)");
  const beforeDuplicateReads=reads;
  assert.equal((await otpPost(completion,completionEnv,body)).status,400);
  assert.equal(reads,beforeDuplicateReads+2); // quota reservation and staff lookup; no challenge lookup
  completionSql.exec("DELETE FROM staff_password_reset_attempts"); // isolated fixture only
  const rateEnv=completionEnv;
  const aliases=["01700000000","8801700000000","+8801700000000","008801700000000","01700-000000","+880 (1700) 000000"];
  for(const [i,identity] of aliases.entries())assert.equal((await otpPost(completion,rateEnv,{...body,identity})).status,i===5?429:400);
  assert.equal(attemptRows().length,2); // one phone and one IP key
  assert.deepEqual(attemptRows().map(r=>r[1]),[5,5]);
  const beforeMalformedReads=reads,beforeMalformedRows=attemptRows();
  for(const identity of ["01700000000\n","\t01700000000","01700000000"+" ".repeat(19)+"x","01700000000"+" ".repeat(243)+"x"]){
    assert.equal((await otpPost(completion,rateEnv,{...body,identity})).status,400);
  }
  assert.equal(reads,beforeMalformedReads);
  assert.deepEqual(attemptRows(),beforeMalformedRows);
  const postFromIp=(identity,ip)=>completion.action({context:{cloudflare:{env:rateEnv}},request:new Request("https://fixture.invalid/api",{method:"POST",headers:{"Content-Type":"application/json","CF-Connecting-IP":ip},body:JSON.stringify({...body,identity})})});
  assert.equal((await postFromIp(body.identity,"192.0.2.1")).status,429);
  assert.deepEqual(attemptRows(),beforeMalformedRows); // rejected phone doesn't consume IP quota
  for(let i=0;i<20;i++)assert.equal((await postFromIp("019"+String(i).padStart(8,"0"),"192.0.2.2")).status,400);
  const beforeIpLimit=attemptRows();
  assert.equal((await postFromIp("01800000000","192.0.2.2")).status,429);
  assert.deepEqual(attemptRows(),beforeIpLimit); // rejected IP doesn't consume phone quota
  completionSql.exec("UPDATE staff_password_reset_attempts SET created_at=datetime('now','-6 minutes')");
  assert.equal((await postFromIp(body.identity,"192.0.2.2")).status,400);
  // Account changes while password hashing is in flight must not consume a
  // mobile challenge, including a change immediately before the claim SQL.
  let raceMode="";
  const racingCompletion=load("app/routes/api.password-reset.complete.tsx",{
    require(name){
      if(name==="../lib/auth.server")return {...recoveryAuth,hashPassword:async()=>{
        if(raceMode==="deactivated")completionSql.exec("UPDATE staff SET is_active=0 WHERE id=1");
        if(raceMode==="changed")completionSql.exec("UPDATE staff SET phone='01800000000' WHERE id=1");
        if(raceMode==="duplicate")completionSql.exec("INSERT INTO staff VALUES(2,'Other',NULL,'008801700000000',1)");
        return {passwordHash:"synthetic",passwordSalt:"synthetic",iterations:1};
      }};
      if(name==="../lib/sms")return shared;
      throw Error("Unexpected dependency "+name);
    },Response,crypto
  });
  for(const mode of ["deactivated","changed","duplicate","claim-race","claim-duplicate-local","claim-duplicate-intl","claim-duplicate-dial","claim-duplicate-formatted"]){
    raceMode=mode;
    completionSql.exec("DELETE FROM staff WHERE id=2; UPDATE staff SET is_active=1,phone='01700000000' WHERE id=1; DELETE FROM staff_password_reset_attempts; DELETE FROM staff_password_resets;");
    completionSql.prepare("INSERT INTO staff_password_resets(id,staff_id,channel,token_hash,expires_at) VALUES(7,1,'mobile',?,datetime('now','+5 minutes'))").run("fixture:mobile-reset|1|123456");
    let claimPreparations=0;
    const racingEnv={...completionEnv,DB:{prepare(query){
      // Match only the account-fenced claim, not the later reset cleanup
      // whose EXISTS subquery reads staff_password_resets.
      if(query.startsWith("UPDATE staff_password_resets SET used_at")&&query.includes("EXISTS (SELECT 1 FROM staff WHERE id=? AND is_active=1 AND phone=?)")){
        claimPreparations++;
        if(mode==="claim-race")completionSql.exec("UPDATE staff SET is_active=0 WHERE id=1");
        const duplicates={"claim-duplicate-local":"01700000000","claim-duplicate-intl":"+8801700000000","claim-duplicate-dial":"008801700000000","claim-duplicate-formatted":"+880 (1700) 000000"};
        if(duplicates[mode])completionSql.prepare("INSERT INTO staff VALUES(2,'Other',NULL,?,1)").run(duplicates[mode]);
      }
      return completionEnv.DB.prepare(query);
    },async batch(statements){
      completionSql.exec("BEGIN");
      try{const results=[];for(const statement of statements)results.push(await statement.run());completionSql.exec("COMMIT");return results;}
      catch(error){completionSql.exec("ROLLBACK");throw error;}
    }}};
    assert.equal((await otpPost(racingCompletion,racingEnv,body)).status,400,mode);
    assert.equal(claimPreparations,mode.startsWith("claim-")?1:0,`${mode}: exact claim injection count`);
    assert.equal(completionSql.prepare("SELECT password_hash FROM staff_auth WHERE staff_id=1").get().password_hash,"original",mode);
    assert.equal(completionSql.prepare("SELECT count(*) AS n FROM hrm_staff_account_controls").get().n,0,mode);
    assert.equal(completionSql.prepare("SELECT used_at FROM staff_password_resets WHERE id=7").get().used_at,null,mode);
  }
  completionSql.exec("DROP TABLE staff_password_reset_attempts"); // synthetic schema unavailable
  assert.equal((await postFromIp(body.identity,"192.0.2.2")).status,503);
  assert.equal(kvReads,0);assert.equal(kvWrites,0);
  completionSql.close();
  console.log("PASS: mobile reset completion rejects ambiguous installations before any legacy DB/KV access; standalone and email lookup retained.");
}

// Canonical outbound mobile recovery recipient; no raw phone sent to the relay.
for(const value of ["01700000000","8801700000000","+880 (1700) 000000","00880 (1700) 000000","01700-000000"])
  assert.equal(shared.legacySmsRecoveryRecipient(value),"8801700000000");
for(const value of ["+1 (202) 555-0123","0012025550123","12025550123"])
  assert.equal(shared.legacySmsRecoveryRecipient(value),"12025550123");
for(const value of [null,17,"++8801700000000","01700000000\n","123","+01700000000","01234567890","0012","abc01700000000"])
  assert.equal(shared.legacySmsRecoveryRecipient(value),null);

// Shared helper exercised against SQLite for local, international and
// 00-prefix aliases, formatting, inactive duplicates and malformed inputs.
{
  const lookupSql=new DatabaseSync(":memory:");
  lookupSql.exec("CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,phone TEXT,is_active INTEGER)");
  let reads=0;
  const lookupDb={prepare(query){reads++;return {bind(...args){return {async first(){return lookupSql.prepare(query).get(...args)??null;}};}};}};
  const add=lookupSql.prepare("INSERT INTO staff VALUES(?,'Fixture',NULL,?,?)");
  const lookup=value=>shared.findUniqueLegacySmsStaff(lookupDb,value);
  const aliases=["01700000000","8801700000000","+8801700000000","008801700000000","01700-000000"];
  add.run(1,"01700000000",1);
  for(const value of aliases)assert.equal((await lookup(value)).id,1);
  add.run(2,"+880 (1700) 000000",1);
  for(const value of aliases)assert.equal(await lookup(value),null);
  lookupSql.exec("UPDATE staff SET is_active=0 WHERE id=2");
  assert.equal((await lookup("008801700000000")).id,1);
  lookupSql.exec("UPDATE staff SET phone='008801700000000',is_active=1 WHERE id=2");
  assert.equal(await lookup("01700000000"),null);
  assert.equal(await lookup("008801700000000"),null);
  add.run(3,"+1 (202) 555-0123",1);
  assert.equal((await lookup("+12025550123")).id,3);
  // Non-BD international aliases must share both the account lookup and quota key.
  for(const value of ["+12025550123","0012025550123","12025550123"]){
    assert.equal(shared.legacySmsRecoveryPhone(value).local,"12025550123");
    assert.equal((await lookup(value)).id,3);
  }
  add.run(4,"0012025550123",1);
  for(const value of ["+12025550123","0012025550123","12025550123"])assert.equal(await lookup(value),null);
  lookupSql.exec("UPDATE staff SET is_active=0 WHERE id=3");
  assert.equal((await lookup("+12025550123")).id,4);
  add.run(5,"+01711111111",1);
  assert.equal(await lookup("01711111111"),null);
  for(const value of ["+0012025550123","001234567890123456","01234567890"])assert.equal(shared.legacySmsRecoveryPhone(value),null);
  assert.equal(shared.legacySmsRecoveryPhone("00123456789012345").local,"123456789012345");
  assert.equal(await lookup("01900000000"),null);
  const before=reads;
  for(const value of ["abc01700000000","123","01700000000\n","",null])assert.equal(await lookup(value),null);
  assert.equal(reads,before);
  lookupSql.close();
  console.log("PASS: unique mobile recovery lookup refuses ambiguous staff accounts.");
}

 // Both individual sends and every bulk target use the exact final outbound
 // validation before a durable claim or gateway request. Rendering is per customer.
{
  const resolve=shared.resolveCustomerSmsMessage;
  const customer={name:"Sample",client_code:"0007"};
  assert.equal(resolve("  hello  ",undefined,customer),"hello");
  assert.equal(resolve("ignored","Hello {{customer_name}} {{customer_code}}",customer),"Hello Sample 0007");
  assert.equal(resolve("x".repeat(640),undefined,customer),"x".repeat(640));
  assert.equal(resolve(undefined,"{{customer_name}}",{name:"x".repeat(640)}),"x".repeat(640));
  for(const value of [null,23,""," ","x".repeat(641),"a\u0000b","a\u007fb"])assert.equal(resolve(value,undefined,customer),null);
  for(const template of ["{{missing}}","{{customer_name}}"+ "x".repeat(640),"{{customer_name}}\u007f"," "])assert.equal(resolve("fallback",template,customer),null);
  assert.equal(resolve("fallback","{{customer_name}}",undefined),null);
  const targets=[customer,{name:"x".repeat(641),client_code:"0008"}];
  assert.deepEqual(targets.map(c=>resolve(undefined,"{{customer_name}}",c)),["Sample",null]);
  const route=read("app/routes/api.sms-send.tsx");
  const bulk=route.slice(route.indexOf('if(mode==="bulk"){'),route.indexOf("async function sendIndividual"));
  assert.ok(bulk.indexOf("if(!message)")>=0&&bulk.indexOf("if(!message)")<bulk.indexOf("await sendIndividual"));
  assert.ok(bulk.indexOf("reviews.set(id,")>=0&&bulk.indexOf("reviews.set(id,")<bulk.indexOf("await sendIndividual"));
  const individual=route.slice(route.indexOf("async function sendIndividual"));
  assert.ok(individual.indexOf("if(!message)")>=0&&individual.indexOf("if(!message)")<individual.indexOf("INSERT INTO system_logs"));
  console.log("PASS: common final message validation rejects invalid bulk targets before dispatch and individual claims.");
}

// A thrown dispatch/audit failure can mean the provider already accepted the SMS.
// Exercise the actual bulk-loop source with synthetic dependencies, no external I/O.
{
  const route=read('app/routes/api.sms-send.tsx');
  const start=route.indexOf('    const results:Array<');
  const end=route.indexOf('\n  }\n  // Tests use',start);
  assert.ok(start>=0&&end>start);
  const body=route.slice(start,end);
  const fixture=ts.transpileModule('async function run(ids,body,env,input,selected,batchId,isSmsModuleEnabled,crypto,TextEncoder,sendIndividual,json,reviews,childIds){'+body+'}\nexports.run=run;', {reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  assert.deepEqual(fixture.diagnostics,[]);
  const exports={};runInNewContext(fixture.outputText,{exports});
  async function run(failAt,offAt,ordinaryAt,receiptAt,receiptStatus,httpStatus,malformed=false){
    const calls=[];let gates=0;
    const reviews=new Map([1,2,3].map(id=>[id,{staffId:7,phone:"fixture-"+id,storedPhone:"fixture-"+id,message:"fixture"}]));
    const result=await exports.run([1,2,3],{message:'fixture'},{DB:{}},{},undefined,'fixture',async()=>++gates!==offAt,crypto,TextEncoder,async(_input,b,_selected,review,internalBatchId)=>{
      assert.equal(review,reviews.get(b.customer_id));
      assert.equal(internalBatchId,'fixture');
      calls.push(b.customer_id);
      if(b.customer_id===failAt)throw Error('synthetic audit failure');
      if(b.customer_id===receiptAt){
        if(malformed)return new Response("not JSON",{status:httpStatus});
        return Response.json(receiptStatus===undefined?{}:{status:receiptStatus},{status:httpStatus});
      }
      return Response.json({status:b.customer_id===ordinaryAt?"conflict":"accepted"},{status:b.customer_id===ordinaryAt?409:200});
    },x=>x,reviews,new Map([1,2,3].map(id=>[id,'fixture-'+id])));
    return {calls,result:JSON.parse(JSON.stringify(result))};
  }
  let r=await run(2);
  assert.deepEqual(r.calls,[1,2]);
  assert.deepEqual(r.result.results,[{customer_id:1,status:200,success:true},{customer_id:2,status:503,success:false,delivery_unknown:true}]);
  assert.equal(r.result.unattempted,1);assert.equal(r.result.success,false);
  r=await run(1);assert.deepEqual(r.calls,[1]);assert.equal(r.result.unattempted,2);
  r=await run();assert.equal(r.result.success,true);assert.deepEqual(r.calls,[1,2,3]);
  r=await run(undefined,2);assert.deepEqual(r.calls,[1]);assert.equal(r.result.unattempted,2);assert.equal(r.result.success,false);
  r=await run(undefined,undefined,2);assert.deepEqual(r.calls,[1,2]);assert.deepEqual(r.result.results[1],{customer_id:2,status:409,success:false});assert.equal(r.result.unattempted,1);assert.equal(r.result.success,false);
  for(const http of [400,401,403,404,429]){
    r=await run(undefined,undefined,undefined,2,undefined,http);
    assert.deepEqual(r.calls,[1,2]);assert.deepEqual(r.result.results[1],{customer_id:2,status:http,success:false});assert.equal(r.result.unattempted,1);
  }
  for(const [status,http] of [[undefined,200],["unexpected",200],["rejected",200],["accepted",403],["rejected",503]]){
    r=await run(undefined,undefined,undefined,2,status,http);
    assert.deepEqual(r.calls,[1,2]);assert.deepEqual(r.result.results[1],{customer_id:2,status:http,success:false,delivery_unknown:true});assert.equal(r.result.unattempted,1);
  }
  r=await run(undefined,undefined,undefined,2,"rejected",409);
  assert.deepEqual(r.calls,[1,2,3]);assert.deepEqual(r.result.results[1],{customer_id:2,status:409,success:false});
  for(const [status,http] of [["unknown",502],["unknown",409],["sending",409],[undefined,503]]){
    r=await run(undefined,undefined,undefined,2,status,http);
    assert.deepEqual(r.calls,[1,2]);
    assert.deepEqual(r.result.results,[{customer_id:1,status:200,success:true},{customer_id:2,status:http,success:false,delivery_unknown:true}]);
    assert.equal(r.result.unattempted,1);assert.equal(r.result.success,false);
  }
  r=await run(undefined,undefined,undefined,2,"rejected",502);
  assert.deepEqual(r.calls,[1,2,3]);assert.deepEqual(r.result.results[1],{customer_id:2,status:502,success:false});
  r=await run(undefined,undefined,undefined,2,undefined,502,true);
  assert.deepEqual(r.calls,[1,2]);assert.equal(r.result.results[1].delivery_unknown,true);
  r=await run(undefined,undefined,undefined,2,"skipped_changed",409);
  assert.deepEqual(r.calls,[1,2]);assert.equal(r.result.unattempted,1);assert.equal(r.result.success,false);
  console.log('PASS: bulk dispatch preserves prior receipts and stops on thrown, unknown or in-flight delivery; definitive outcomes and master OFF remain intact.');
}


// A failed or malformed D1 claim cannot authorize provider dispatch.
{
  const route=read("app/routes/api.sms-send.tsx");
  const start=route.indexOf("    // An uncertain claim result");
  const end=route.indexOf("    let consentCurrent=true;",start);
  assert.ok(start>=0&&end>start);
  const exports={};
  runInNewContext("function run(claim,json){"+route.slice(start,end)+";return {admitted:true};} exports.run=run;",{exports});
  for(const [claim,status] of [
    [{success:true,meta:{changes:1,last_row_id:9}},200],
    [{success:true,meta:{changes:0,last_row_id:0}},409],
    [{success:false,meta:{changes:1,last_row_id:9}},503],
    [{meta:{changes:1,last_row_id:9}},503],
    [{success:"true",meta:{changes:1,last_row_id:9}},503],
    [{success:true},503],
    [{success:true,meta:{changes:"1",last_row_id:9}},503],
    [{success:true,meta:{changes:true,last_row_id:9}},503],
    [{success:true,meta:{changes:2,last_row_id:9}},503],
    [{success:true,meta:{changes:-1,last_row_id:9}},503],
    [{success:false,meta:{changes:0,last_row_id:0}},503],
    [{success:true,meta:{changes:1}},503],
    [{success:true,meta:{changes:1,last_row_id:0}},503],
    [{success:true,meta:{changes:1,last_row_id:-1}},503],
    [{success:true,meta:{changes:1,last_row_id:"9"}},503],
    [{success:true,meta:{changes:1,last_row_id:1.5}},503],
    [{success:true,meta:{changes:1,last_row_id:Number.MAX_SAFE_INTEGER+1}},503]
  ]){
    const result=exports.run(claim,(body,status)=>({body,status}));
    if(status===200)assert.equal(result.admitted,true);
    else {assert.equal(result.status,status);assert.equal(result.body.success,false);if(status===503)assert.equal(result.body.status,"unknown");}
  }
  console.log("PASS: SMS dispatch requires a confirmed single-row claim and valid receipt identity.");
}

// A gateway acceptance must never become a successful receipt if its exact
// durable claim could not be finalized. Test actual route source with fake D1.
{
  const route=read("app/routes/api.sms-send.tsx");
  const start=route.indexOf("    // A provider response is not a durable receipt");
  const end=route.indexOf("    return json({success:outcome.success",start);
  assert.ok(start>=0&&end>start);
  const body=route.slice(start,end);
  const exports={};
  runInNewContext("async function run(a,outcome,audit,status,claim,id,requestId,requestPath,json){"+body+";return {finalized:true};} exports.run=run;",{exports});
  for(const [changes,throws,success=true] of [[1,false],[0,false],[2,false],[undefined,false],[1,true],[1,false,false],[1,false,null],["1",false],[true,false],[1n,false]]){
    let query="",args=[];
    const db={prepare(sql){query=sql;return {bind(...values){args=values;return {async run(){if(throws)throw Error("fixture");return {success,meta:{changes}};}};}};}};
    const r=await exports.run({db,actor:{staffId:7}},{success:true},{request_id:"fixture"},"accepted",{meta:{last_row_id:9}},3,"fixture","request_path",(body,status)=>({body,status}));
    assert.ok(query.includes("category='sms' AND request_path=?"));
    assert.ok(query.includes("'$.status')='sending'"));
    assert.ok(query.endsWith(" AND message=?"));
    assert.deepEqual(JSON.parse(JSON.stringify(args)),["info",JSON.stringify({request_id:"fixture",status:"accepted"}),9,7,3,"fixture",JSON.stringify({request_id:"fixture"})]);
    if(changes===1&&!throws&&success===true){assert.equal(r.finalized,true);}
    else {assert.equal(r.status,503);assert.equal(r.body.status,"unknown");assert.equal(r.body.success,false);}
  }
  // Exercise the actual revised finalizer against SQLite, not only a fake
  // changes count. Replacement metadata with the same request ID must survive.
  const audit={request_id:"fixture",hash_version:2,message_hash:"original",status:"sending"};
  const path="lower(json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.request_id'))";
  for(const mode of ["valid","changed-hash","changed-purpose","changed-status","changed-staff","changed-customer","deleted","invalid-json","changed-request"]){
    const sqlite=new DatabaseSync(":memory:");
    sqlite.exec("CREATE TABLE system_logs(id INTEGER PRIMARY KEY,staff_id INTEGER,entity_id INTEGER,category TEXT,level TEXT,message TEXT)");
    sqlite.prepare("INSERT INTO system_logs VALUES(9,7,3,'sms','info',?)").run(JSON.stringify(audit));
    const mutations={
      "changed-hash":"UPDATE system_logs SET message=json_set(message,'$.message_hash','replacement')",
      "changed-purpose":"UPDATE system_logs SET message=json_set(message,'$.purpose','retention')",
      "changed-status":"UPDATE system_logs SET message=json_set(message,'$.status','unknown')",
      "changed-staff":"UPDATE system_logs SET staff_id=8",
      "changed-customer":"UPDATE system_logs SET entity_id=4",
      "deleted":"DELETE FROM system_logs",
      "invalid-json":"UPDATE system_logs SET message='broken'",
      "changed-request":"UPDATE system_logs SET message=json_set(message,'$.request_id','different')"
    };
    if(mutations[mode])sqlite.exec(mutations[mode]);
    const before=JSON.stringify(sqlite.prepare("SELECT * FROM system_logs").all());
    const db={prepare(sql){return {bind(...values){return {async run(){return {success:true,meta:sqlite.prepare(sql).run(...values)};}};}};}};
    const r=await exports.run({db,actor:{staffId:7}},{success:true},audit,"accepted",{meta:{last_row_id:9}},3,"fixture",path,(body,status)=>({body,status}));
    if(mode==="valid"){
      assert.equal(r.finalized,true,mode);
      assert.equal(sqlite.prepare("SELECT message FROM system_logs").get().message,JSON.stringify({...audit,status:"accepted"}),mode);
    }else{
      assert.equal(r.status,503,mode);assert.equal(r.body.status,"unknown",mode);
      assert.equal(JSON.stringify(sqlite.prepare("SELECT * FROM system_logs").all()),before,mode);
    }
    sqlite.close();
  }
  console.log("PASS: exact SMS receipt finalization fails closed on missing/replaced claims or audit errors.");
}


// An adapter may throw after submitting externally. Exercise both dispatch paths
// and durable receipt outcomes using the actual source and synthetic providers.
{
  const route=read("app/routes/api.sms-send.tsx");
  const start=route.indexOf("    let outcome:Awaited<ReturnType<typeof sendSms>>;");
  const end=route.indexOf("  }catch(error){if(error instanceof Response)return error;return json({success:false,status:\"unknown\",error:\"SMS operation could not be confirmed. Check the original request before sending again.\"},503);}",start);
  assert.ok(start>=0&&end>start);
  const fixture=ts.transpileModule("async function run(consentCurrent,selected,a,message,requestId,sendSmsViaVault,sendSms,audit,claim,id,requestPath,json){"+route.slice(start,end)+"}\nexports.run=run;",{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  assert.deepEqual(fixture.diagnostics,[]);
  const exports={};runInNewContext(fixture.outputText,{exports});
  for(const vault of [false,true])for(const mode of ["success","skip","reject","unknown","throw","changed","validation422","http401","http403","http404","http408","http425","http429","http499","vault429","vault400"])for(const changes of [0,1]){
    let calls=0,receipt;
    const gateway=async()=>{calls++;if(mode==="throw")throw Error("private fixture");return mode==="success"?{success:true}:mode==="skip"?{success:false,skipped:true}:mode==="reject"?{success:false,error:"HTTP 400"}:mode==="validation422"?{success:false,error:"HTTP 422"}:mode.startsWith("http")?{success:false,error:"HTTP "+mode.slice(4)}:mode.startsWith("vault")?{success:false,error:"Gateway HTTP "+mode.slice(5)}:{success:false,error:"timeout"};};
    const a={db:{prepare:()=>({bind:(...args)=>({run:async()=>{receipt=JSON.parse(args[1]);return {success:true,meta:{changes}};}})})},actor:{staffId:2},phone:"8801700000001"};
    const result=await exports.run(mode!=="changed",vault?{ctx:{},provider:"relay"}:undefined,a,"fixture","fixture-id",gateway,gateway,{request_id:"fixture-id"},{meta:{last_row_id:1}},1,"request_id",(body,status)=>({body,status}));
    const status={success:"accepted",skip:"skipped_off",reject:"rejected",unknown:"unknown",throw:"unknown",changed:"skipped_changed",validation422:"rejected",http401:"unknown",http403:"unknown",http404:"unknown",http408:"unknown",http425:"unknown",http429:"unknown",http499:"unknown",vault429:"unknown",vault400:"unknown"}[mode];
    assert.equal(calls,mode==="changed"?0:1);assert.equal(receipt.status,status);
    assert.equal(result.body.status,changes?status:"unknown");
    assert.equal(result.status,changes?(mode==="success"?200:(mode==="skip"||mode==="changed")?403:502):503);
    assert.ok(!JSON.stringify(result).includes("private fixture"));
  }
  console.log("PASS: unexpected legacy or vault dispatch exceptions finalize as unknown without retry or disclosure.");
}

// Test rejection sampling against deterministic boundary draws, with no provider I/O.
{
  for(const digits of [4,6]){
    const size=10**digits, cutoff=0x100000000-(0x100000000%size);
    const draw=(values)=>{
      let calls=0;
      const fixture=load("app/lib/sms.ts",{crypto:{getRandomValues(sample){
        if(calls>=values.length)throw Error("synthetic random source exhausted");
        sample[0]=values[calls++];return sample;
      }}});
      return {generate:()=>fixture.generateSmsOtp(digits),calls:()=>calls};
    };
    for(const [values,expected,calls] of [
      [[0],"0".repeat(digits),1],
      [[size-1],"9".repeat(digits),1],
      [[size+7],String(7).padStart(digits,"0"),1],
      [[cutoff-1],"9".repeat(digits),1],
      [[cutoff,0xffffffff,42],String(42).padStart(digits,"0"),3]
    ]){
      const fixture=draw(values);
      assert.equal(fixture.generate(),expected);
      assert.equal(fixture.calls(),calls);
    }
    const rejected=draw(Array(32).fill(cutoff));
    assert.throws(()=>rejected.generate(),/OTP random source unavailable/);
    assert.equal(rejected.calls(),32);
    assert.throws(()=>draw([]).generate(),/synthetic random source exhausted/);
  }
  assert.throws(()=>shared.generateSmsOtp(5),/Unsupported OTP width/);
  const customer=read("app/routes/api.customer-onboarding-otp.tsx");
  const staff=read("app/routes/api.password-reset.request.tsx");
  assert.ok(customer.indexOf("generateSmsOtp(4)")>=0&&customer.indexOf("generateSmsOtp(4)")<customer.indexOf("INSERT INTO customer_onboarding_otp_challenges"));
  assert.ok(staff.indexOf("generateSmsOtp(6)")>=0&&staff.indexOf("generateSmsOtp(6)")<staff.indexOf("let resetId"));
  console.log("PASS: unbiased 4/6-digit OTP generation, leading zeros, bounded rejection and fail-closed source ordering.");
}

// A superseded, expired or reassigned mobile OTP must not be dispatched.
// Exercise the actual post-reservation guard against isolated SQLite.
{
  const route=read("app/routes/api.password-reset.request.tsx");
  const start=route.indexOf("  // Recheck account and exact reservation");
  const end=route.indexOf("  let delivered=false;",start);
  assert.ok(start>=0&&end>start);
  const exports={};
  runInNewContext("async function run(env,identity,staff,recipient,resetId,pendingHash,mobileIdentity,allowsLegacySmsInstallation,findUniqueLegacySmsStaff,legacySmsRecoveryRecipient,isSmsModuleEnabled,revokeReservation,Response){"+route.slice(start,end)+";return 'send';} exports.run=run;",{exports,LEGACY_SMS_STAFF_PHONE_MATCH:shared.LEGACY_SMS_STAFF_PHONE_MATCH,SMS_MODULE_SETTING:shared.SMS_MODULE_SETTING});
  for(const mode of ["valid","managed","different","missing","phone","used","expired","lookup-error","query-error","off","switch-error","changed-marker","persisted-off","staff-deactivated","duplicate","policy-changed"]){
    const db=new DatabaseSync(":memory:");
    db.exec("CREATE TABLE staff_password_resets(id INTEGER PRIMARY KEY,staff_id INTEGER,channel TEXT,token_hash TEXT,expires_at TEXT,used_at TEXT); CREATE TABLE staff(id INTEGER PRIMARY KEY,phone TEXT,is_active INTEGER); CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); INSERT INTO staff VALUES(1,'01700000000',1); INSERT INTO settings VALUES('sms_module_enabled','1'); INSERT INTO staff_password_resets VALUES(7,1,'mobile','pending:fixture',datetime('now','+5 minutes'),NULL),(8,1,'mobile','other',datetime('now','+5 minutes'),NULL),(9,1,'email','email',datetime('now','+5 minutes'),NULL);");
    if(mode==="used")db.exec("UPDATE staff_password_resets SET used_at=datetime('now') WHERE id=7");
    if(mode==="expired")db.exec("UPDATE staff_password_resets SET expires_at=datetime('now','-1 minute') WHERE id=7");
    let policy=mode!=="managed",revoked=0,reads=0,lookups=0,gate=0;
    const staff={id:1,phone:"01700000000"};
    const env={DB:{prepare(q){
      reads++;
      if(mode==="query-error")throw Error("fixture");
      return {bind(...args){return {first:async()=>{if(mode==="policy-changed")policy=false;return db.prepare(q).get(...args)??null;}};}};
    }}};
    const result=await exports.run(env,staff.phone,staff,"8801700000000",7,"pending:fixture",shared.legacySmsRecoveryPhone(staff.phone),()=>policy,
      async()=>{lookups++;if(mode==="lookup-error")throw Error("fixture");return mode==="missing"?null:mode==="different"?{...staff,id:2}:mode==="phone"?{...staff,phone:"01800000000"}:staff;},
      shared.legacySmsRecoveryRecipient,async()=>{
        gate++;
        if(mode==="switch-error")throw Error("fixture");
        if(mode==="changed-marker")db.exec("UPDATE staff_password_resets SET token_hash='other-marker' WHERE id=7");
        if(mode==="persisted-off")db.exec("UPDATE settings SET value='0'");
        if(mode==="staff-deactivated")db.exec("UPDATE staff SET is_active=0");
        if(mode==="duplicate")db.exec("INSERT INTO staff VALUES(2,'+880 (1700) 000000',1)");
        return mode!=="off";
      },
      async()=>{revoked++;db.exec("UPDATE staff_password_resets SET used_at=datetime('now') WHERE id=7 AND token_hash='pending:fixture' AND used_at IS NULL");},Response);
    assert.equal(mode==="valid"?result:result.status,mode==="valid"?"send":503,mode);
    assert.equal(revoked,mode==="valid"?0:1,mode);
    if(mode==="valid")assert.equal(gate,1);
    if(mode==="managed")assert.equal(lookups,0);
    if(["managed","missing","different","phone","lookup-error"].includes(mode))assert.equal(reads,0);
    assert.equal(db.prepare("SELECT count(*) n FROM staff_password_resets WHERE id IN (8,9) AND used_at IS NULL").get().n,2,mode);
    if(mode==="changed-marker")assert.equal(db.prepare("SELECT used_at FROM staff_password_resets WHERE id=7").get().used_at,null);
    db.close();
  }
  console.log("PASS: exact pending marker, active unique staff, persisted SMS switch and installation rechecked before mobile recovery dispatch.");
}

// Exercise the actual mobile completion transaction with isolated SQLite. The
// fixture deliberately fails later statements to prove the challenge rolls back.
{
  const route=read("app/routes/api.password-reset.complete.tsx");
  const start=route.indexOf(" if(mobileStaff){\n  // A unique consumed-token marker");
  const end=route.indexOf(" let cursor:string|undefined;",start);
  assert.ok(start>=0&&end>start);
  const out=ts.transpileModule("async function apply(mobileStaff,reset,env,hashed,digestHex,LEGACY_SMS_STAFF_PHONE_MATCH,request){"+route.slice(start,end)+";return Response.json({success:true});} exports.apply=apply;",{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  assert.deepEqual(out.diagnostics,[]);
  const fixture={};runInNewContext(out.outputText,{exports:fixture,crypto,Response});
  for(const mode of ["valid","duplicate","inactive","phone","used","expired","wrong-token","missing-auth","fail-password","fail-fence","fail-invalidate","fail-audit","marker-collision","replay"]){
    const db=new DatabaseSync(":memory:");
    db.exec("CREATE TABLE staff(id INTEGER PRIMARY KEY,phone TEXT,is_active INTEGER);CREATE TABLE staff_auth(staff_id INTEGER PRIMARY KEY,password_hash TEXT,password_salt TEXT,iterations INTEGER);CREATE TABLE staff_password_resets(id INTEGER PRIMARY KEY,staff_id INTEGER,channel TEXT,token_hash TEXT UNIQUE,expires_at TEXT,used_at TEXT);CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,revoked_after_ms INTEGER,password_created_at TEXT,changed_at TEXT);CREATE TABLE staff_login_activity(staff_id INTEGER,event_type TEXT,ip_address TEXT,user_agent TEXT);INSERT INTO staff VALUES(1,'01700000000',1),(2,'01900000000',1);INSERT INTO staff_auth VALUES(1,'old','old',1),(2,'other','other',1);INSERT INTO staff_password_resets VALUES(7,1,'mobile','otp',datetime('now','+5 minutes'),NULL),(8,1,'email','email',datetime('now','+5 minutes'),NULL),(9,2,'mobile','other',datetime('now','+5 minutes'),NULL);");
    if(mode==="duplicate")db.exec("UPDATE staff SET phone='+880 (1700) 000000' WHERE id=2");
    if(mode==="inactive")db.exec("UPDATE staff SET is_active=0 WHERE id=1");
    if(mode==="phone")db.exec("UPDATE staff SET phone='01800000000' WHERE id=1");
    if(mode==="used"||mode==="replay")db.exec("UPDATE staff_password_resets SET used_at=datetime('now') WHERE id=7");
    if(mode==="expired")db.exec("UPDATE staff_password_resets SET expires_at=datetime('now','-1 minute') WHERE id=7");
    if(mode==="wrong-token")db.exec("UPDATE staff_password_resets SET token_hash='changed' WHERE id=7");
    if(mode==="missing-auth")db.exec("DELETE FROM staff_auth WHERE staff_id=1");
    if(mode==="marker-collision")db.exec("UPDATE staff_password_resets SET token_hash='marker' WHERE id=9");
    const before=JSON.stringify(db.prepare("SELECT * FROM staff_password_resets ORDER BY id").all());
    const env={DB:{prepare(q){return {bind(...args){return {q,args};}};},async batch(statements){
      db.exec("BEGIN");
      try{
        const result=statements.map(({q,args},i)=>{
          if((mode==="fail-password"&&i===1)||(mode==="fail-fence"&&i===2)||(mode==="fail-invalidate"&&i===3)||(mode==="fail-audit"&&i===4))throw Error("fixture");
          return {success:true,meta:db.prepare(q).run(...args)};
        });
        db.exec("COMMIT");return result;
      }catch(error){db.exec("ROLLBACK");throw error;}
    }}};
    const response=await fixture.apply({id:1,phone:"01700000000",tokenHash:"otp",aliases:["01700000000","01700000000","8801700000000","008801700000000"]},{id:7,staff_id:1},env,{passwordHash:"new",passwordSalt:"new",iterations:2},async()=>"marker",shared.LEGACY_SMS_STAFF_PHONE_MATCH,new Request("https://fixture.invalid",{headers:{"CF-Connecting-IP":"192.0.2.1","User-Agent":"fixture"}}));
    assert.equal(response.status,mode==="valid"?200:mode.startsWith("fail-")||mode==="marker-collision"?503:400,mode);
    assert.equal(db.prepare("SELECT password_hash FROM staff_auth WHERE staff_id=1").get()?.password_hash,mode==="valid"?"new":mode==="missing-auth"?undefined:"old",mode);
    assert.equal(db.prepare("SELECT count(*) AS n FROM hrm_staff_account_controls").get().n,mode==="valid"?1:0,mode);
    assert.equal(db.prepare("SELECT count(*) AS n FROM staff_login_activity").get().n,mode==="valid"?1:0,mode);
    if(mode==="valid"){
      assert.deepEqual({...db.prepare("SELECT * FROM staff_login_activity").get()},{staff_id:1,event_type:"password_reset",ip_address:"192.0.2.1",user_agent:"fixture"});
      assert.equal(db.prepare("SELECT token_hash FROM staff_password_resets WHERE id=7").get().token_hash,"marker");
      assert.ok(db.prepare("SELECT used_at FROM staff_password_resets WHERE id=8").get().used_at);
      assert.equal(db.prepare("SELECT used_at FROM staff_password_resets WHERE id=9").get().used_at,null);
    }else assert.equal(JSON.stringify(db.prepare("SELECT * FROM staff_password_resets ORDER BY id").all()),before,mode);
    db.close();
  }
  console.log("PASS: atomic mobile reset claim, password, revocation and sibling invalidation; invalid and failed transactions preserve original state.");
}

// Mobile cache cleanup cannot turn an already committed password reset into an error
// or remove another staff member's malformed/unowned session. Email behavior stays unchanged.
{
  const route=read("app/routes/api.password-reset.complete.tsx");
  const start=route.indexOf(" let cursor:string|undefined;");
  const end=route.indexOf("\n}",start);
  assert.ok(start>=0&&end>start);
  const out=ts.transpileModule("async function cleanup(mobileStaff,reset,env,request){"+route.slice(start,end)+"} exports.cleanup=cleanup;",{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  assert.deepEqual(out.diagnostics,[]);
  const fixture={};runInNewContext(out.outputText,{exports:fixture,Response});
  for(const mobile of [true,false])for(const mode of ["ok","list-error","get-error"]){
    const deleted=[];let audits=0;
    const data={own:'{"staffId":1}',other:'{"staffId":2}',corrupt:'not-json'};
    const env={CACHE:{async list(){if(mode==="list-error")throw Error("fixture");return {list_complete:true,keys:Object.keys(data).map(name=>({name}))};},async get(name){if(mode==="get-error")throw Error("fixture");return data[name];},async delete(name){deleted.push(name);}},DB:{prepare(){return {bind(){return {async run(){audits++;}};}};}}};
    const call=()=>fixture.cleanup(mobile?{}:null,{staff_id:1},env,new Request("https://fixture.invalid"));
    if(!mobile&&mode!=="ok"){await assert.rejects(call,/fixture/);assert.equal(audits,0);continue;}
    assert.equal((await call()).status,200);
    assert.equal(audits,mobile?0:1);
    assert.deepEqual(deleted,mode==="ok"?(mobile?["own"]:["own","corrupt"]):[]);
  }
  console.log("PASS: mobile post-commit cleanup failure is nonfatal and unrelated corrupt cache entries are preserved; email behavior unchanged.");
}



 // Re-authentication admission must fail closed for an uncertain D1 write.
 // No password check or secret disclosure may follow a failed reservation.
{
  const route=read("app/routes/api.sms-send.tsx");
  const start=route.indexOf("    const claim=await env.DB.prepare(");
  const end=route.indexOf("    const readAuthSnapshot=",start);
  assert.ok(start>=0&&end>start);
  const fixture={};
  runInNewContext("async function admit(env,actor,selected,mode,json){"+route.slice(start,end)+"return {status:200};} exports.admit=admit;",{exports:fixture});
  for(const mode of ["save","reveal"])for(const [claim,status] of [
    [{success:true,meta:{changes:1}},200],
    [{success:true,meta:{changes:0}},429],
    [{success:false,meta:{changes:1}},503],
    [{success:false,meta:{changes:0}},503],
    [{meta:{changes:1}},503],
    [{success:true,meta:{}},503],
    [{success:true},503],
    [{success:true,meta:{changes:"1"}},503],
    [{success:true,meta:{changes:2}},503],
    [{success:true,meta:{changes:-1}},503]
  ]){
    let args;
    const env={DB:{prepare(sql){assert.ok(sql.includes("COUNT(*)"));return {bind(...a){args=a;return {run:async()=>claim};}};}}};
    const result=await fixture.admit(env,{staffId:7},{provider:"fixture"},mode,(body,status)=>({body,status}));
    assert.equal(result.status,status);
    assert.equal(args[1],7);
    assert.equal(args[2],7);
    assert.equal(JSON.parse(args[0]).action,mode+"_attempt");
  }
  console.log("PASS: SMS re-authentication admission requires a successful, exact single-row D1 reservation.");
}

 // Credential reveal must not disclose after authorization changes during the
 // asynchronous vault read and audit. No real secret or provider I/O is used.
{
  const route=read("app/routes/api.sms-send.tsx");
  const start=route.indexOf("    const stillAuthorized=async()=>{");
  const end=route.indexOf("\n  }",start);
  assert.ok(start>=0&&end>start);
  const fixture={};
  runInNewContext("async function reveal(env,input,actor,selected,getStaffSession,hasPermission,allowsLegacySmsInstallation,isSmsModuleEnabled,revealSmsGatewayCredentials,json,mode,body,saveSmsGatewayCredentials,readAuthSnapshot,row,iterations){"+route.slice(start,end).replace("candidate as SmsGatewayCredentials","candidate")+"} exports.reveal=reveal;",{exports:fixture,readSessionToken:request=>request.token??null,digestHex:async()=> "a".repeat(64)});
  for(const mode of ["valid","initial-off","off","different","missing","role","permission","managed","session-error","switch-error","audit-error","password-hash","password-salt","password-iterations","password-removed","password-read-error","initial-password-changed"]){
    const actor={staffId:1,role:"admin"};
    let opened=0;
    const snapshot={password_hash:"fixture-hash",password_salt:"fixture-salt",iterations:123};
    const readSnapshot=async()=>{
      if(opened&&mode==="password-read-error")throw Error("fixture");
      if(opened&&mode==="password-removed")return null;
      if(mode==="initial-password-changed"||opened&&mode==="password-hash")return {...snapshot,password_hash:"changed"};
      if(opened&&mode==="password-salt")return {...snapshot,password_salt:"changed"};
      if(opened&&mode==="password-iterations")return {...snapshot,password_iterations:456};
      return {...snapshot};
    };
    const call=()=>fixture.reveal({DB:{}},{request:{}},actor,{ctx:{},provider:"fixture"},
      async()=>{if(opened&&mode==="session-error")throw Error("fixture");return opened&&mode==="missing"?null:opened&&mode==="different"?{...actor,staffId:2}:opened&&mode==="role"?{...actor,role:"staff"}:actor;},
      ()=>!(opened&&mode==="permission"),()=>!(opened&&mode==="managed"),
      async()=>{if(opened&&mode==="switch-error")throw Error("fixture");return mode!=="initial-off"&&!(opened&&mode==="off");},
      async()=>{opened++;if(mode==="audit-error")throw Error("fixture");return {apiKey:"synthetic-secret"};},
      (body,status=200)=>({body,status}),"reveal",{},undefined,readSnapshot,snapshot,123);
    if(mode.endsWith("-error")){await assert.rejects(call,/fixture/);assert.equal(opened,1);continue;}
    const result=await call();
    assert.equal(result.status,mode==="valid"?200:403,mode);
    assert.equal(opened,["initial-off","initial-password-changed"].includes(mode)?0:1,mode);
    assert.equal(JSON.stringify(result).includes("synthetic-secret"),mode==="valid",mode);
  }
  for(const mode of ["valid","initial-off","different","role","permission","managed","missing-credentials","array","replacement","revoked","password-changed","password-removed","legacy-session","missing-session"]){
    const actor={staffId:1,role:"admin"};let writes=0,attempts=0;
    const snapshot={password_hash:"fixture-hash",password_salt:"fixture-salt",password_iterations:123};
    const readSnapshot=async()=>attempts&&mode==="password-removed"?null:attempts&&mode==="password-changed"?{...snapshot,password_hash:"changed"}:{...snapshot};
    const result=await (async()=>{
      try{return await fixture.reveal({DB:{},STAFF_SESSION_D1_MODE:mode==="legacy-session"?"kv":"authoritative"},{request:{token:mode==="missing-session"?null:"fixture-token"}},actor,{ctx:{},provider:"fixture"},
        async()=>mode==="different"?{...actor,staffId:2}:mode==="role"?{...actor,role:"staff"}:actor,
        ()=>mode!=="permission",()=>mode!=="managed",
        async()=>mode!=="initial-off"&&!(attempts&&mode==="revoked"),
        async()=>{throw Error("Save must not reveal");},(body,status=200)=>({body,status}),"save",
        mode==="missing-credentials"?{}:mode==="array"?{credentials:[]}:mode==="replacement"?{credentials:{apiKey:"synthetic-secret"},expectedValue:null}:{credentials:{apiKey:"synthetic-secret"}},
        async(_ctx,_provider,_candidate,staffId,authorize,proof)=>{attempts++;assert.equal(staffId,1);assert.equal(proof.hash,snapshot.password_hash);assert.equal(proof.salt,snapshot.password_salt);assert.equal(proof.iterations,123);assert.equal(proof.sessionDigest,"a".repeat(64));if(!await authorize())throw Error("revoked");writes++;},readSnapshot,snapshot,123);
      }catch(error){assert.ok(["revoked","password-changed","password-removed"].includes(mode));assert.equal(error.message,"revoked");return {status:503};}
    })();
    assert.equal(result.status,mode==="valid"?200:["revoked","password-changed","password-removed","legacy-session","missing-session"].includes(mode)?503:["missing-credentials","array","replacement"].includes(mode)?400:403,mode);
    assert.equal(writes,mode==="valid"?1:0,mode);
    assert.ok(!JSON.stringify(result).includes("synthetic-secret"));
    if(mode==="valid")assert.equal(result.body.status,"saved_local_only");
  }
  console.log("PASS: credential reveal and create-only save recheck installation, session, role, permissions, SMS switch and current password snapshot; save never reveals secrets.");
}

 // Recheck the actual post-claim guard without network access or real contacts.
{
  const route=read("app/routes/api.sms-send.tsx");
  const start=route.indexOf("    let consentCurrent=true;");
  const end=route.indexOf("    let outcome:Awaited",start);
  assert.ok(start>=0&&end>start);
  const fixture={};
  runInNewContext("async function run(input,id,a,selected,body,message,retention,authorized,resolveCustomerSmsMessage,retentionAccess,retentionPreview,batchId){"+route.slice(start,end)+"return consentCurrent;} exports.run=run;",{exports:fixture});
  for(const batchId of [undefined,"fixture-batch"])for(const mode of ["valid","vault","actor","permission","phone","stored","gateway","template","denied","retention-off","retention-error","retention-ok","retention-actor","retention-tenant","retention-stale","retention-access-error","retention-no-snapshot"]){
    const a={actor:{staffId:2},canSend:true,phone:"8801700000001",storedPhone:"01700000001",gatewayReady:true,customer:{name:"fixture"}};
    const fresh={...a,actor:{...a.actor},customer:{...a.customer}};
    if(mode==="actor")fresh.actor.staffId=3;
    if(mode==="permission")fresh.canSend=false;
    if(mode==="phone")fresh.phone="8801700000002";
    if(mode==="stored")fresh.storedPhone="01700000002";
    if(["gateway","vault"].includes(mode))fresh.gatewayReady=false;
    if(mode==="template")fresh.customer.name="changed";
    let ret=0,authorizationModes=[];
    const result=await fixture.run({context:{cloudflare:{env:{}}},request:{}},1,a,mode==="vault"?{}:undefined,mode==="retention-no-snapshot"?{}:{retention_snapshot:"review-v1"},"fixture",mode.startsWith("retention-")?{tenant:"fixture-tenant"}:null,
      (_input,_id,isBatch)=>{authorizationModes.push(isBatch);if(mode==="denied")throw Error("fixture");return Promise.resolve(fresh);},(_m,_t,c)=>c.name,
      async()=>{if(mode==="retention-access-error")throw Error("fixture");return {actor:{staffId:mode==="retention-actor"?3:2},tenant:mode==="retention-tenant"?"other":"fixture-tenant"};},
      async()=>{ret++;if(mode==="retention-error")throw Error("fixture");return {smsAllowed:mode!=="retention-off",snapshot:mode==="retention-stale"?"review-v2":"review-v1"};},batchId);
    assert.equal(result,["valid","vault","retention-ok"].includes(mode),mode);
    assert.equal(ret,mode.startsWith("retention-")&&!["retention-actor","retention-tenant","retention-access-error"].includes(mode)?1:0,mode);
    assert.deepEqual(authorizationModes,[batchId!==undefined],mode);
  }
  assert.ok(route.includes('if(retention.actor.staffId!==a.actor.staffId)return json('));
  console.log("PASS: individual and bulk post-claim SMS authorization, recipient, rendered message and exact retention snapshot recheck.");
}


// Canonical request IDs prevent case aliases and malformed 36-character
// strings from generating distinct bulk claims. Older individual receipt IDs
// remain visible to the lower-case lookup, without rewriting historical logs.
{
  const route=read("app/routes/api.sms-send.tsx");
  const pattern=route.match(/const smsRequestIdPattern=(\/[^\n]+\/);/);
  assert.ok(pattern);
  const valid="a1b2c3d4-1234-5678-9abc-0123456789ab";
  const fixture={};
  runInNewContext("exports.valid=(id)=>typeof id==='string'&&"+pattern[1]+".test(id);",{exports:fixture});
  for(const value of [valid,"00000000-0000-0000-0000-000000000000"])assert.equal(fixture.valid(value),true);
  for(const value of [valid.toUpperCase(),"-".repeat(36),"a".repeat(36),valid+" ",valid+"\n",null,{},[valid],123])assert.equal(fixture.valid(value),false);
  assert.ok(route.includes('typeof batchId!=="string"||!smsRequestIdPattern.test(batchId)'));
  assert.ok(route.includes('typeof requestId!=="string"||!smsRequestIdPattern.test(requestId)'));
  const path=route.match(/const requestPath="([^"]+)";/);
  assert.ok(path);
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE system_logs(category TEXT,message TEXT)");
  db.prepare("INSERT INTO system_logs VALUES (?,?)").run("sms",JSON.stringify({request_id:valid.toUpperCase(),status:"accepted"}));
  db.prepare("INSERT INTO system_logs VALUES (?,?)").run("sms","not-json");
  const count=db.prepare("SELECT count(*) AS n FROM system_logs WHERE category='sms' AND "+path[1]+"=?");
  assert.equal(count.get(valid).n,1);
  assert.equal(count.get("00000000-0000-0000-0000-000000000000").n,0);
  assert.ok(route.includes("AND NOT EXISTS(SELECT 1 FROM system_logs WHERE category IN ('sms','sms-bulk') AND ${requestPath}=?)".replace("\\$","$")));
  // Exercise the actual atomic predicate, including a bulk receipt written
  // after the individual lookup. Malformed historical JSON remains harmless.
  const predicate=route.match(/AND NOT EXISTS\(SELECT 1 FROM system_logs WHERE category IN \('sms','sms-bulk'\) AND \$\{requestPath\}=\?\)/);
  assert.ok(predicate);
  const claim=db.prepare("INSERT INTO system_logs(category,message) SELECT 'sms',? WHERE 1=1 "+predicate[0].replace("${requestPath}",path[1]));
  const fresh="00000000-0000-4000-8000-000000000001";
  const bulk="00000000-0000-4000-8000-000000000002";
  assert.equal(Number(claim.run(JSON.stringify({request_id:valid}),valid).changes),0);
  db.prepare("INSERT INTO system_logs VALUES (?,?)").run("sms-bulk",JSON.stringify({request_id:bulk.toUpperCase(),status:"claimed"}));
  assert.equal(Number(claim.run(JSON.stringify({request_id:bulk}),bulk).changes),0);
  db.prepare("INSERT INTO system_logs VALUES (?,?)").run("sms-bulk","malformed");
  assert.equal(Number(claim.run(JSON.stringify({request_id:fresh}),fresh).changes),1);
  assert.equal(Number(claim.run(JSON.stringify({request_id:fresh}),fresh).changes),0);
  db.close();
  console.log("PASS: canonical SMS request identifiers and legacy uppercase individual receipt fence.");
}

 // Bulk preflight must retain the exact actor, contact and rendered message.
{
  const route=read("app/routes/api.sms-send.tsx");
  const source=route.slice(route.indexOf("function bulkSmsReviewMatches"),route.indexOf("\n\ntype SelectedVault"));
  const compiled=ts.transpileModule(source+"\nexports.check=bulkSmsReviewMatches;",{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  assert.deepEqual(compiled.diagnostics,[]);
  const exports={};runInNewContext(compiled.outputText,{exports});
  const review={staffId:7,phone:"fixture-a",storedPhone:"fixture-A",message:"fixture message"};
  for(const [patch,expected] of [[{},true],[{staffId:8},false],[{phone:"fixture-b"},false],[{storedPhone:"fixture-B"},false],[{message:"changed"},false],[{phone:null},false],[{staffId:0,message:"changed"},false]])
    assert.equal(exports.check(review,{...review,...patch}),expected);
  const individual=route.slice(route.indexOf("async function sendIndividual"));
  assert.ok(individual.indexOf("if(review&&")>=0&&individual.indexOf("if(review&&")<individual.indexOf("INSERT INTO system_logs"));
  assert.ok(route.includes("request_id:requestId},selected,review,batchId)"));
  console.log("PASS: bulk preflight snapshot is bound to the individual send.");
}

// Idempotency receipts must bind the exact destination, provider and purpose.
// Old unbound receipts are still duplicate fences, never evidence of a new send.
{
  const route=read("app/routes/api.sms-send.tsx");
  const source=route.slice(route.indexOf("function customerSmsRequestFingerprint"),route.indexOf("\n\nasync function sendIndividual"));
  const compiled=ts.transpileModule(source+"\nexports.f=customerSmsRequestFingerprint;exports.m=smsReceiptMatches;",{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  assert.deepEqual(compiled.diagnostics,[]);
  const exports={};runInNewContext(compiled.outputText,{exports});
  const digest=async (...args)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(exports.f(...args)))),v=>v.toString(16).padStart(2,"0")).join("");
  const base=["fixture-phone-a","fixture message",undefined,false];
  const h=await digest(...base);
  for(const [args,expected] of [[base,true],[["fixture-phone-b",...base.slice(1)],false],[[base[0],"different",undefined,false],false],[[base[0],base[1],"fixture-provider",false],false],[[base[0],base[1],undefined,true],false]])
    assert.equal(await digest(...args)===h,expected);
  for(const [state,expected] of [[{hash_version:2,message_hash:h,status:"accepted"},true],[{hash_version:2,message_hash:h,status:"rejected"},true],[{hash_version:2,message_hash:h,status:"sending"},true],[{hash_version:2,message_hash:h,status:"unknown"},true],[{hash_version:2,message_hash:h,status:"skipped_off"},true],[{hash_version:2,message_hash:h,status:"skipped_changed"},true],[{message_hash:h,status:"accepted"},false],[{hash_version:1,message_hash:h,status:"accepted"},false],[{hash_version:2,message_hash:"other",status:"accepted"},false],[{hash_version:2,message_hash:h,status:"bogus"},false],[{hash_version:2,message_hash:h,status:["accepted"]},false],[{hash_version:2,message_hash:h,status:{toString:null}},false],[null,false],[[],false]])
    assert.equal(exports.m(state,h),expected);
  const individual=route.slice(route.indexOf("async function sendIndividual"));
  assert.ok(individual.includes("customerSmsRequestFingerprint(a.phone,message,selected?.provider,!!retention)"));
  assert.ok(individual.includes("!smsReceiptMatches(state,hash)"));
  assert.ok(individual.includes("request_id:requestId,hash_version:2,message_hash:hash"));
  assert.ok(individual.indexOf("!smsReceiptMatches(state,hash)")<individual.indexOf("INSERT INTO system_logs"));
  console.log("PASS: versioned SMS receipt binds destination, provider and purpose; legacy duplicate fence retained.");
}


// Ambiguous or unsuccessful historical receipt lookups must not replay or
// acknowledge a new message. Exercise the actual route lookup with SQLite.
{
  const route=read("app/routes/api.sms-send.tsx");
  const start=route.indexOf("    // Duplicate historical receipts");
  const end=route.indexOf("    const audit=",start);
  assert.ok(start>=0&&end>start);
  const source=route.slice(route.indexOf("function smsReceiptMatches"),route.indexOf("\n\nasync function sendIndividual"));
  const compiled=ts.transpileModule(source+"\nasync function run(a,id,requestId,requestPath,hash,json){"+route.slice(start,end)+";return {admitted:true};}\nexports.run=run;",{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  assert.deepEqual(compiled.diagnostics,[]);
  const exports={};runInNewContext(compiled.outputText,{exports});
  const requestId="a1b2c3d4-1234-5678-9abc-0123456789ab",hash="fixture-hash";
  const requestPath="lower(json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.request_id'))";
  const row={entity_id:3,staff_id:7,message:JSON.stringify({request_id:requestId,hash_version:2,message_hash:hash,status:"accepted"})};
  const sqlDb=new DatabaseSync(":memory:");
  sqlDb.exec("CREATE TABLE system_logs(entity_id INTEGER,staff_id INTEGER,message TEXT,category TEXT)");
  const insert=sqlDb.prepare("INSERT INTO system_logs VALUES(?,?,?,'sms')");
  let override;
  const a={actor:{staffId:7},db:{prepare(sql){return {bind(...args){return {async all(){return override===undefined?{success:true,results:sqlDb.prepare(sql).all(...args)}:override;}};}};}}};
  const run=()=>exports.run(a,3,requestId,requestPath,hash,(body,status)=>({body,status}));
  assert.equal((await run()).admitted,true);
  insert.run(3,7,JSON.stringify({...JSON.parse(row.message),request_id:requestId.toUpperCase()}));
  assert.equal((await run()).status,200);
  insert.run(4,8,row.message);
  assert.equal((await run()).status,503);
  for(const value of [null,{}, {success:false,results:[]},{success:"true",results:[]},{success:true},{success:true,results:[null]},{success:true,results:[{...row,message:"invalid"}]},{success:true,results:[row,row]}]){
    override=value;
    const response=await run();assert.equal(response.status,503);assert.equal(response.body.status,"unknown");
  }
  for(const value of [{...row,staff_id:8},{...row,entity_id:4},{...row,message:JSON.stringify({status:"accepted"})}]){
    override={success:true,results:[value]};assert.equal((await run()).status,409);
  }
  sqlDb.close();
  console.log("PASS: SMS receipt lookup rejects duplicate and malformed results without new submission.");
}


// The onboarding OTP issuer must not use the stale staff authorization from
// before its atomic quota reservation. Exercise the actual dispatch block
// with synthetic identities and a stubbed gateway, without any external I/O.
{
  const route=read("app/routes/api.customer-onboarding-otp.tsx");
  const start=route.indexOf("    let sent = false;");
  const end=route.indexOf("    if (!sent)",start);
  assert.ok(start>=0&&end>start);
  const fixture={};
  runInNewContext("async function dispatch(env,request,staff,phone,code,challengeId,allowsLegacySmsInstallation,getStaffSession,hasPermission,isSmsModuleEnabled,sendSms){"+route.slice(start,end)+"return sent;} exports.dispatch=dispatch;",{exports:fixture});
  const modes=["create","update","missing","different","revoked","managed","changed-policy","off","session-error","switch-error","gateway-false","gateway-error"];
  for(const mode of modes){
    let policyReads=0, calls=0, sessionReads=0;
    const env={DB:{}}, request={}, staff={staffId:7};
    const sent=await fixture.dispatch(env,request,staff,"fixture-phone","1234","fixture-id",
      ()=>{policyReads++;return mode!=="managed"&&!(mode==="changed-policy"&&policyReads>1);},
      async()=>{sessionReads++;if(mode==="session-error")throw Error("fixture");return mode==="missing"?null:{staffId:mode==="different"?8:7};},
      (_actor,permission)=>mode!=="revoked"&&permission===(mode==="update"?"customers.update":"customers.create"),
      async()=>{if(mode==="switch-error")throw Error("fixture");return mode!=="off";},
      async(db,phone,message,id)=>{calls++;assert.equal(db,env.DB);assert.equal(phone,"fixture-phone");assert.ok(message.includes("1234"));assert.equal(id,"fixture-id");if(mode==="gateway-error")throw Error("fixture");return {success:mode!=="gateway-false"};});
    assert.equal(sent,["create","update"].includes(mode),mode);
    assert.equal(calls,["create","update","gateway-false","gateway-error"].includes(mode)?1:0,mode);
    assert.equal(sessionReads,mode==="managed"?0:1,mode);
  }
  console.log("PASS: onboarding OTP rechecks staff identity, permissions, installation and SMS switch after reservation.");
}


// Execute the actual OTP verification route against the real challenge schema.
// Simulate authorization and challenge changes during the HMAC await.
{
  const challengeId="11111111-1111-4111-8111-111111111111";
  const cases=[
    ["verified",200],["wrong-code",400],["create",200],["update",200],
    ["revoked",403],["different-staff",403],["missing-staff",403],["managed",403],
    ["revoked-pending",403],["revoked-wrong",403],
    ["consumed",409],["reserved",409],["expired",409],["changed-hash",409],
    ["changed-hash-pending",409],["changed-hash-wrong-pending",409],
    ["wrong-pending",400],["correct-pending",200]
  ];
  for(const [mode,expected] of cases){
    const db=new DatabaseSync(":memory:");
    db.exec("CREATE TABLE staff(id INTEGER PRIMARY KEY); CREATE TABLE customers(id INTEGER PRIMARY KEY); CREATE TABLE customer_onboarding_consents(id INTEGER PRIMARY KEY); INSERT INTO staff VALUES(7),(8);");
    db.exec(read("migrations/0141_customer_onboarding_otp_and_terms.sql"));
    db.exec("CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,after_json TEXT)");
    const initial=mode.includes("pending")||mode==="revoked-wrong"?"pending":"verified";
    db.prepare("INSERT INTO customer_onboarding_otp_challenges(challenge_id,phone_hash,ip_hash,staff_id,otp_hash,status,otp_expires_at) VALUES(?,?,?,?,?,?,datetime('now','+5 minutes'))").run(challengeId,"phone","ip",7,"correct",initial);
    let sessionReads=0,policy=true;
    const env={DB:{prepare(query){const stmt=db.prepare(query);return {bind(...args){return {async first(){return stmt.get(...args)??null},async run(){return {success:true,meta:stmt.run(...args)}}}}}}}};
    const auth={isSameOrigin:()=>true,getStaffSession:async()=>{sessionReads++;if(sessionReads===1)return {staffId:7,allowed:true};return mode==="missing-staff"?null:{staffId:mode==="different-staff"?8:7,allowed:!mode.startsWith("revoked")};},
      hasPermission:(staff,permission)=>staff.allowed&&permission===(mode==="update"?"customers.update":"customers.create")};
    const helper={normalizeBangladeshMobile:()=>"+8801700000000",getCustomerOtpSecret:()=>"synthetic",
      customerOtpHmacHex:async(_secret,value)=>{
        if(value.startsWith("phone:"))return "phone";if(value.startsWith("ip:"))return "ip";
        if(mode==="managed")policy=false;
        if(mode==="consumed"||mode==="reserved")db.prepare("UPDATE customer_onboarding_otp_challenges SET status=?").run(mode);
        if(mode==="expired")db.exec("UPDATE customer_onboarding_otp_challenges SET otp_expires_at=datetime('now','-1 minute')");
        if(mode.startsWith("changed-hash"))db.exec("UPDATE customer_onboarding_otp_challenges SET otp_hash='changed'");
        return mode.includes("wrong")?"wrong":"correct";
      }};
    const handler=load("app/routes/api.customer-onboarding-otp.tsx",{Response,require(name){
      if(name==="../lib/auth.server")return auth;
      if(name==="../lib/customer-onboarding-otp.server")return helper;
      if(name==="../lib/sms")return {allowsLegacySmsInstallation:()=>policy,sendSms:()=>{throw Error("No provider I/O permitted");}};
      throw Error("Unexpected dependency "+name);
    }});
    const response=await otpPost(handler,env,{intent:"verify",challengeId,phone:"01700000000",code:"1234"});
    assert.equal(response.status,expected,mode);
    assert.equal(sessionReads,2,mode);
    const state=db.prepare("SELECT status,attempt_count FROM customer_onboarding_otp_challenges").get();
    if(mode==="wrong-pending")assert.equal(state.attempt_count,1,mode);
    else assert.equal(state.attempt_count,0,mode);
    if(mode==="correct-pending")assert.equal(state.status,"verified");
    if(mode==="revoked-pending"||mode==="revoked-wrong"||mode.startsWith("changed-hash")&&mode.includes("pending"))assert.equal(state.status,"pending");
    db.close();
  }
  console.log("PASS: OTP verify rechecks authorization and current unconsumed challenge state; pending attempt fences preserved.");
}


// A successful gateway submission cannot activate an OTP after the staff
// session, authorization, installation policy, or master switch changes.
{
  const route=read("app/routes/api.customer-onboarding-otp.tsx");
  const start=route.indexOf("    let activationAuthorized = false;");
  const end=route.indexOf("    // The reserved challenge starts expired:",start);
  assert.ok(start>=0&&end>start);
  assert.ok(route.indexOf("    if (!sent)")<start);
  assert.ok(end<route.indexOf("    const issued = await env.DB.prepare",end));
  const fixture={};
  runInNewContext("async function guard(env,request,staff,challengeId,phoneHash,otpHash,allowsLegacySmsInstallation,getStaffSession,hasPermission,isSmsModuleEnabled,audit,json){"+route.slice(start,end)+"return {status:200};} exports.guard=guard;",{exports:fixture});
  for(const mode of ["create","update","missing","different","revoked","managed","changed-policy","off","session-error","switch-error"]){
    let policyReads=0,sessionReads=0,writes=0,audits=0,switchReads=0;
    const env={DB:{prepare(q){
      assert.ok(q.includes("status='pending'")&&q.includes("attempt_count=0")&&q.includes("otp_expires_at=created_at"));
      return {bind(...args){assert.equal(args.join("|"),"fixture-id|fixture-phone|7|fixture-hash");return {async run(){writes++;}};}};
    }}};
    const result=await fixture.guard(env,{}, {staffId:7},"fixture-id","fixture-phone","fixture-hash",
      ()=>{policyReads++;return mode!=="managed"&&!(mode==="changed-policy"&&policyReads>1);},
      async()=>{sessionReads++;if(mode==="session-error")throw Error("fixture");return mode==="missing"?null:{staffId:mode==="different"?8:7};},
      (_actor,permission)=>mode!=="revoked"&&permission===(mode==="update"?"customers.update":"customers.create"),
      async()=>{switchReads++;if(mode==="switch-error")throw Error("fixture");return mode!=="off";},
      async(_env,staffId,action,id,extra)=>{audits++;assert.equal(staffId,7);assert.equal(action,"customer.onboarding.otp.activation_denied");assert.equal(id,"fixture-id");assert.equal(extra.phone_hash,"fixture-phone");},
      (body,status)=>({body,status}));
    const allowed=mode==="create"||mode==="update";
    assert.equal(result.status,allowed?200:403,mode);
    assert.equal(writes,allowed?0:1,mode);
    assert.equal(audits,allowed?0:1,mode);
    assert.equal(sessionReads,mode==="managed"?0:1,mode);
    assert.equal(switchReads,["create","update","off","switch-error"].includes(mode)?1:0,mode);
  }
  console.log("PASS: post-provider onboarding OTP authorization rechecked before activation; denied reservations stay unusable.");
}


// Credential rotation/removal during the mandatory audit cannot disclose stale plaintext.
{
  for(const mode of ["valid","rotated","iv-changed","removed","malformed","read-error","audit-error","audit-zero","initial-missing"]){
    let reads=0,audits=0,decrypts=0;
    const original={encrypted_credentials:"synthetic",encryption_iv:"synthetic-iv"};
    const adapter=load("app/lib/sms-vault.server.ts",{
      require(name){
        if(name==="./sms")return shared;
        if(name==="./payment-merchant-vault.server")return {decryptMerchant:async(row)=>{
          decrypts++;assert.equal(row.encrypted_credentials,original.encrypted_credentials);
          assert.equal(row.encryption_iv,original.encryption_iv);
          assert.equal(row.account_name,"fixture");return {apiKey:"synthetic-secret"};
        }};
        throw Error("Unexpected module "+name);
      },
      fetch:()=>{throw Error("Credential reveal must not send");}
    });
    const ctx={...vaultCtx,db:{prepare(q){return {bind(...args){
      if(q.startsWith("SELECT")){
        assert.equal(args[0],"sms_vault:fixture:android_sim_gateway");
        return {async first(){
          reads++;
          if(mode==="initial-missing")return null;
          if(reads===1)return {value:JSON.stringify(original)};
          if(mode==="read-error")throw Error("fixture read");
          if(mode==="removed")return null;
          if(mode==="malformed")return {value:"{"};
          return {value:JSON.stringify({...original,...(mode==="rotated"?{encrypted_credentials:"new"}:mode==="iv-changed"?{encryption_iv:"new"}:{})})};
        }};
      }
      assert.ok(q.startsWith("INSERT INTO system_logs"));
      return {async run(){
        audits++;assert.equal(args[1],7);
        assert.ok(!String(args[0]).includes("synthetic-secret"));
        return {success:mode!=="audit-error",meta:{changes:mode==="audit-zero"?0:1}};
      }};
    }}}}};
    const reveal=()=>adapter.revealSmsGatewayCredentials(ctx,"android_sim_gateway",7);
    if(mode==="valid")assert.equal((await reveal()).apiKey,"synthetic-secret");
    else await assert.rejects(reveal);
    assert.equal(decrypts,mode==="initial-missing"?0:1,mode);
    assert.equal(audits,mode==="initial-missing"?0:1,mode);
    assert.equal(reads,["initial-missing","audit-error","audit-zero"].includes(mode)?1:2,mode);
  }
  console.log("PASS: credential reveal rechecks exact encrypted snapshot after audit, denies stale or unavailable credentials.");
}



// A reveal must not cross installation boundaries during any async read,
// decrypt or audit, even if the foreign fixture has the same encrypted row.
{
  for(const phase of ["none","read","decrypt","audit","final","revision"]){
    for(const change of phase==="none"||phase==="revision"?["none"]:["db","tenant","root"]){
      let reads=0,audits=0,decrypts=0,foreignReads=0;
      const provider="android_sim_gateway",original=JSON.stringify({encrypted_credentials:"fixture",encryption_iv:"fixture",save_id:"old"});
      const foreignDb={prepare(){foreignReads++;throw Error("Unexpected foreign database access");}};
      const db={prepare(q){return {bind(...args){
        if(q.startsWith("SELECT")){
          assert.equal(args[0],"sms_vault:fixture:"+provider);
          return {async first(){
            reads++;mutate(reads===1?"read":"final");
            return {value:phase==="revision"&&reads===2?JSON.stringify({...JSON.parse(original),save_id:"new"}):original};
          }};
        }
        assert.ok(q.startsWith("INSERT INTO system_logs"));
        return {async run(){
          audits++;assert.equal(JSON.parse(args[0]).tenant,"fixture");
          assert.equal(args[1],7);mutate("audit");
          return {success:true,meta:{changes:1}};
        }};
      }}}};
      const ctx={...vaultCtx,db};
      function mutate(at){
        if(at!==phase)return;
        if(change==="db")ctx.db=foreignDb;
        if(change==="tenant")ctx.tenantId="other";
        if(change==="root")ctx.rootSecret="b".repeat(64);
      }
      const adapter=load("app/lib/sms-vault.server.ts",{
        require(name){
          if(name==="./sms")return shared;
          if(name==="./payment-merchant-vault.server")return {decryptMerchant:async()=>{
            decrypts++;mutate("decrypt");return {apiKey:"fixture"};
          }};
          throw Error("Unexpected dependency "+name);
        },
        fetch:()=>{throw Error("Reveal must not send");}
      });
      const reveal=()=>adapter.revealSmsGatewayCredentials(ctx,provider,7);
      if(phase==="none")assert.equal((await reveal()).apiKey,"fixture");
      else await assert.rejects(reveal,phase==="revision"?/SMS gateway credentials changed/:/SMS vault context changed/);
      assert.equal(foreignReads,0);
      assert.equal(decrypts,phase==="read"?0:1);
      assert.equal(audits,phase==="read"||phase==="decrypt"?0:1);
    }
  }
  console.log("PASS: reveal denies 12 installation mutations and a changed save revision without foreign reads or credential disclosure.");
}

// A stored encrypted envelope is not proof of local gateway readiness.
// Reuse the actual adapter builder and synthetic credentials, never fetch.
{
  const original={encrypted_credentials:"synthetic",encryption_iv:"synthetic-iv"};
  const cases=[
    ["valid",true],["missing",false],["malformed",false],["decrypt-error",false],
    ["missing-field",false],["invalid-field",false],["endpoint-missing",false],
    ["endpoint-http",false],["endpoint-userinfo",false],["rotated",false],
    ["iv-changed",false],["removed",false],["read-error",false],
    ["telegram",false],["viber",false]
  ];
  for(const [mode,expected] of cases){
    let reads=0,decrypts=0;
    const provider=mode==="telegram"?"telegram_bot":mode==="viber"?"viber":"android_sim_gateway";
    const endpoint=mode==="endpoint-missing"?undefined:mode==="endpoint-http"?"http://example.com/fixture":mode==="endpoint-userinfo"?"https://user@example.com/fixture":"https://example.com/fixture";
    const adapter=load("app/lib/sms-vault.server.ts",{
      Headers,URLSearchParams,btoa,
      require(name){
        if(name==="./sms")return shared;
        if(name==="./payment-merchant-vault.server")return {decryptMerchant:async()=>{
          decrypts++;
          if(mode==="decrypt-error")throw Error("fixture decrypt");
          if(mode==="missing-field")return {apiKey:"fixture"};
          if(mode==="invalid-field")return {apiKey:"fixture\n",senderId:"FIXTURE"};
          return {apiKey:"fixture",senderId:"FIXTURE"};
        }};
        throw Error("Unexpected dependency "+name);
      },
      fetch:()=>{throw Error("Local gateway readiness must never send");}
    });
    const ctx={...vaultCtx,approvedEndpoints:{[provider]:endpoint},db:{prepare(q){
      assert.equal(q,"SELECT value FROM settings WHERE key=?");
      return {bind(k){assert.equal(k,"sms_vault:fixture:"+provider);return this;},async first(){
        reads++;
        if(mode==="missing")return null;
        if(mode==="malformed")return {value:"{"};
        if(reads>1&&mode==="read-error")throw Error("fixture read");
        if(reads>1&&mode==="removed")return null;
        return {value:JSON.stringify({...original,...(reads>1&&mode==="rotated"?{encrypted_credentials:"new"}:reads>1&&mode==="iv-changed"?{encryption_iv:"new"}:{})})};
      }};
    }}};
    assert.equal(await adapter.smsGatewayConfigured(ctx,provider),expected,mode);
    if(mode==="telegram"||mode==="viber"){assert.equal(reads,0);assert.equal(decrypts,0);}
    if(mode==="valid"){assert.equal(reads,2);assert.equal(decrypts,1);}
  }
  console.log("PASS: vault local readiness requires decryptable, complete approved adapter configuration and unchanged encrypted snapshot; no external I/O.");
}


// Every decrypted credential consumer uses the same bounded validation as
// persistence. Old envelopes must not bypass the save-time field contract.
{
  const cases=[
    ["valid",{apiKey:"fixture",senderId:"FIXTURE"},true],
    ["empty",{},false],["null",null,false],["array",["fixture"],false],
    ["number",{apiKey:7,senderId:"FIXTURE"},false],
    ["bad-key",{apiKey:"fixture",senderId:"FIXTURE","bad-key":"x"},false],
    ["too-many",Object.fromEntries(Array.from({length:21},(_,i)=>["k"+i,"x"])),false],
    ["too-long",{apiKey:"x".repeat(2049),senderId:"FIXTURE"},false],
    ["tab",{apiKey:"fixture",senderId:"FIX\tTURE"},false],
    ["nul",{apiKey:"fixture\0",senderId:"FIXTURE"},false],
    ["del",{apiKey:"fixture",senderId:"FIX\x7fTURE"},false],
    ["crlf",{apiKey:"fixture\r\n",senderId:"FIXTURE"},false],
    ["escape",{apiKey:"fixture",senderId:"FIX\x1bTURE"},false],
    ["unicode",{apiKey:"fixture",senderId:"বাংলা"},true],
    ["boundary",{apiKey:"x".repeat(2048),senderId:"FIXTURE"},true]
  ];
  for(const [mode,payload,valid] of cases){
    let requests=0,audits=0;
    const adapter=load("app/lib/sms-vault.server.ts",{
      Headers,URLSearchParams,btoa,
      require(name){
        if(name==="./sms")return {...shared,isSmsModuleEnabled:async()=>true};
        if(name==="./payment-merchant-vault.server")return {decryptMerchant:async()=>payload};
        throw Error("Unexpected module "+name);
      },
      fetch:async()=>{requests++;return {ok:true,json:async()=>({accepted:true,message_id:"fixture"})};}
    });
    const ctx={...vaultCtx,db:{prepare(q){return {bind(){
      if(q.startsWith("SELECT"))return {async first(){return {value:JSON.stringify({encrypted_credentials:"synthetic",encryption_iv:"synthetic"})};}};
      assert.ok(q.startsWith("INSERT INTO system_logs"));
      return {async run(){audits++;return {success:true,meta:{changes:1}};}};
    }}}}};
    assert.equal(await adapter.smsGatewayConfigured(ctx,"android_sim_gateway"),valid,mode);
    assert.equal((await adapter.sendSmsViaVault(ctx,"android_sim_gateway","01700000000","fixture")).success,valid,mode);
    const reveal=()=>adapter.revealSmsGatewayCredentials(ctx,"android_sim_gateway",7);
    if(valid)assert.deepEqual(await reveal(),payload,mode);
    else await assert.rejects(reveal,/Invalid SMS credentials/,mode);
    assert.equal(requests,valid?1:0,mode);
    assert.equal(audits,valid?1:0,mode);
  }
  console.log("PASS: decrypted credential bounds and control-character validation shared by readiness, dispatch and reveal.");
}

// Restore the read-only, installation-fenced SMS reconciliation worklist.
// Real SQLite query fixtures; no provider, credentials, or production reads.
{
  const reviewDb=new DatabaseSync(":memory:");
  reviewDb.exec(`
    CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    INSERT INTO settings VALUES('sms_module_enabled','1');
    CREATE TABLE system_logs(id INTEGER PRIMARY KEY,level TEXT,category TEXT,message TEXT,created_at TEXT);
    INSERT INTO system_logs VALUES(1,'info','system','SMS submitted: ***1234','2026-01-01'),
      (2,'info','billing','SMS unrelated','2026-01-01');
    CREATE TABLE invoice_notification_queue(id INTEGER PRIMARY KEY,invoice_id INTEGER,channel TEXT,attempts INTEGER,status TEXT,updated_at TEXT,last_error TEXT);
    INSERT INTO invoice_notification_queue VALUES
      (1,101,'sms',1,'failed',datetime('now','-40 minutes'),'private-provider-error'),
      (2,102,'sms',1,'not_configured',datetime('now','-40 minutes'),'private-provider-error'),
      (3,103,'sms',1,'sending',datetime('now','-40 minutes'),'private-provider-error'),
      (4,104,'sms',1,'sending',datetime('now'),'private-provider-error'),
      (5,105,'sms',0,'failed',datetime('now'),'private-provider-error'),
      (6,106,'email',1,'failed',datetime('now'),'private-provider-error'),
      (7,107,'sms',1,'sent',datetime('now'),'private-provider-error');
  `);
  let principal={staffId:7,role:"admin",permissions:["roles.manage"]},reads=0,flip=false,afterReview=null,badRead=null;
  const reviewStore={prepare(query){
    reads++;const stmt=reviewDb.prepare(query);let values=[];
    return {bind(...args){values=args;return this},async first(){return stmt.get(...values)??null},
      async all(){const results=stmt.all(...values);
        if(flip&&query.includes("FROM invoice_notification_queue"))reviewDb.exec("UPDATE settings SET value='0'");
        if(query.includes("FROM invoice_notification_queue")&&afterReview)principal=afterReview();
        if(badRead&&query.includes(badRead.query))return badRead.result;
        return {success:true,results};}};
  }};
  const {loader}=load("app/routes/api.sms-logs.tsx",{Response,require(name){
    if(name==="../lib/auth.server")return {getStaffSession:async()=>principal,hasPermission:(actor,key)=>actor.permissions.includes(key)};
    if(name==="../lib/sms")return shared;
    throw Error("Unexpected module "+name);
  }});
  const invoke=(env={},query="")=>loader({context:{cloudflare:{env:{DB:reviewStore,PAYMENT_POLICY_MODE:"owner_standalone",...env}}},request:{url:"https://fixture.invalid/api/sms-logs"+query}});
  const denied=async(env,status)=>{reads=0;const res=await invoke(env);assert.equal(res.status,status);assert.equal(reads,0);assert.equal(res.headers.get("Cache-Control"),"no-store");assert.equal((await res.json()).manual_review,undefined);};
  principal=null;await denied({},401);
  principal={staffId:7,role:"staff",permissions:["roles.manage"]};await denied({},403);
  principal={staffId:7,role:"admin",permissions:[]};await denied({},403);
  principal={staffId:7,role:"admin",permissions:["roles.manage"]};
  for(const env of [{PAYMENT_POLICY_MODE:"central_managed"},{PAYMENT_POLICY_MODE:undefined},{PAYMENT_POLICY_TENANT_ID:"fixture"},{PAYMENT_POLICY_DB:{}}])await denied(env,403);
  reviewDb.exec("UPDATE settings SET value='0'");
  reads=0;let res=await invoke();assert.equal(res.status,403);assert.equal(reads,1);
  reviewDb.exec("UPDATE settings SET value='1'");
  res=await invoke();assert.equal(res.status,200);assert.equal(res.headers.get("Cache-Control"),"no-store");
  const result=await res.json();
  assert.deepEqual(result.data.map(row=>row.id),[1]);
  assert.deepEqual(result.manual_review.map(row=>row.queue_id),[3,2,1]);
  assert.deepEqual(result.manual_review.map(row=>row.review_reason),["interrupted","configuration_required","delivery_unconfirmed"]);
  assert.ok(result.manual_review.every(row=>Object.keys(row).sort().join(",")==="attempts,invoice_id,queue_id,review_reason,status,updated_at"));
  assert.ok(!JSON.stringify(result).includes("private-provider-error"));
  assert.equal((await (await invoke({},"?limit=1")).json()).manual_review.length,1);
  assert.equal((await (await invoke({},"?limit=invalid")).json()).manual_review.length,3);
  for(const next of [null,{staffId:8,role:"admin",permissions:["roles.manage"]},{staffId:7,role:"staff",permissions:["roles.manage"]},{staffId:7,role:"admin",permissions:[]}]){
    principal={staffId:7,role:"admin",permissions:["roles.manage"]};afterReview=()=>next;
    res=await invoke();assert.equal(res.status,403);const body=await res.json();assert.equal(body.data,undefined);assert.equal(body.manual_review,undefined);
  }
  afterReview=null;principal={staffId:7,role:"admin",permissions:["roles.manage"]};
  for(const query of ["FROM system_logs","FROM invoice_notification_queue"]){
    for(const result of [null,undefined,{}, {success:false,results:[]},{results:[]},{success:true,results:null}]){
      badRead={query,result};res=await invoke();assert.equal(res.status,503);const body=await res.json();assert.equal(body.data,undefined);assert.equal(body.manual_review,undefined);
    }
  }
  badRead=null;
  flip=true;res=await invoke();assert.equal(res.status,403);assert.equal((await res.json()).manual_review,undefined);
  assert.equal(reviewDb.prepare("SELECT count(*) AS n FROM invoice_notification_queue").get().n,7);
  reviewDb.close();
  console.log("PASS: standalone SMS review worklist RBAC, tenant fence, redacted queue fields, status/limit, D1 read receipts and principal/OFF races.");
}

// The roster SMS queue controls must agree with the server's installation fence.
// Evaluate the actual loader expressions (no real gateway or customer records).
{
  const policy=load("app/lib/sms.ts").allowsLegacySmsInstallation;
  for(const [path,pattern,clientGuard,domGuard] of [
    ["app/routes/billing-list.tsx",/const smsConfig=(.*);/,'channel==="sms"&&!d.smsConfigured','sms:d.canNotify&&d.smsConfigured&&'],
    ["app/routes/customers._index.tsx",/const smsConfig = (.*);/,'channel==="sms"&&!smsConfigured','sms:canNotify&&smsConfigured&&']
  ]){
    const source=read(path),expression=source.match(pattern)?.[1];
    assert.ok(expression,path+" SMS loader");
    const js=ts.transpileModule("exports.run=async()=>("+expression+");",{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
    for(const [env,canNotify,enabled,expected,reads] of [
      [{PAYMENT_POLICY_MODE:"owner_standalone"},true,true,true,1],
      [{PAYMENT_POLICY_MODE:"owner_standalone"},true,false,false,1],
      [{PAYMENT_POLICY_MODE:"owner_standalone"},false,true,false,0],
      [{PAYMENT_POLICY_MODE:"managed"},true,true,false,0],
      [{PAYMENT_POLICY_MODE:"owner_standalone",PAYMENT_POLICY_TENANT_ID:"fixture"},true,true,false,0],
      [{PAYMENT_POLICY_MODE:"owner_standalone",PAYMENT_POLICY_DB:{}},true,true,false,0],
      [{},true,true,false,0]
    ]){
      let calls=0;const exports={};
      runInNewContext(js,{exports,env,canNotify,db:{},allowsLegacySmsInstallation:policy,getSmsConfig:async()=>{calls++;return enabled?{apiUrl:"https://fixture.invalid"}:null;}});
      assert.equal(Boolean((await exports.run())?.apiUrl),expected,path);
      assert.equal(calls,reads,path+" gateway reads");
    }
    assert.ok(source.includes(clientGuard),path+" stale click guard");
    assert.ok(source.includes(domGuard),path+" conditional SMS control");
  }
  const moduleRoute=read("app/routes/module-placeholder.tsx");
  assert.ok(moduleRoute.includes('params.module==="sms"&&(!enabled||!canManageSms||!allowsLegacySmsInstallation(env))'));
  assert.ok(moduleRoute.includes('if(!allowsLegacySmsInstallation(env)||!/^[a-f0-9]{64}$/i.test'));
}

 
// Settings exposes the installation-scoped SMS switch only to authorized standalone
// administrators. Exercise the exact SMS/settings loader branch and the actual action
// without importing network modules, contacting a gateway or using production D1.
{
 const source=read("app/routes/module-placeholder.tsx");
 const loaderStart=source.indexOf("export async function loader(");
 const loaderEnd=source.indexOf('\n if(params.module==="mikrotik"',loaderStart);
 const actionStart=source.indexOf("export async function action(");
 const actionEnd=source.indexOf("\nconst modules:",actionStart);
 assert.ok(loaderStart>=0&&loaderEnd>loaderStart&&actionStart>loaderEnd&&actionEnd>actionStart);
 const loaderSource=source.slice(loaderStart,loaderEnd).replace("export async function loader","exports.run=async function")+"\n}";
 const actionSource=source.slice(actionStart,actionEnd).replace("export async function action","exports.run=async function");
 const policy=load("app/lib/sms.ts").allowsLegacySmsInstallation;
 const compile=(s)=>{const out=ts.transpileModule(s,{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022}});assert.equal(out.diagnostics.length,0);return out.outputText;};
 const loaderJs=compile(loaderSource),actionJs=compile(actionSource);
 let count=0;
 for(const [binding,role,permit,enabled,allowed] of [
  [{PAYMENT_POLICY_MODE:"owner_standalone"},"admin",true,true,true],
  [{PAYMENT_POLICY_MODE:"owner_standalone"},"super_admin",true,false,true],
  [{PAYMENT_POLICY_MODE:"owner_standalone"},"admin",false,true,false],
  [{PAYMENT_POLICY_MODE:"owner_standalone"},"staff",true,true,false],
  [{PAYMENT_POLICY_MODE:"managed"},"admin",true,true,false],
  [{PAYMENT_POLICY_MODE:"owner_standalone",PAYMENT_POLICY_TENANT_ID:"fixture"},"admin",true,true,false],
  [{PAYMENT_POLICY_MODE:"owner_standalone",PAYMENT_POLICY_DB:{}},"admin",true,true,false],
  [{},"admin",true,true,false]
 ]){
  for(const module of ["settings","sms"]){
   let reads=0,contexts=0,forms=0,batches=0;const prepared=[];
   const db={prepare(q){return {bind(...args){prepared.push({q,args});return this;}}},async batch(statements){batches++;assert.equal(statements.length,2);}};
   const env={...binding,DB:db};const exports={};
   const redirect=(path,status=302)=>new Response(null,{status,headers:{Location:path}});
   const context={exports,Response,redirect,getStaffSession:async()=>({role,staffId:7}),hasPermission:()=>permit,isSameOrigin:()=>true,allowsLegacySmsInstallation:policy,isSmsModuleEnabled:async()=>{reads++;return enabled;},smsUiContext:()=>{contexts++;return null;},SMS_MODULE_SETTING:"sms_module_enabled"};
   const args={context:{cloudflare:{env}},params:{module},request:{method:"POST",formData:async()=>{forms++;return new Map([["intent","update_sms_switch"],["sms_module_enabled","0"]]);}}};
   runInNewContext(loaderJs,context);
   if(module==="sms"&&(!allowed||!enabled))await assert.rejects(()=>exports.run(args),e=>e.status===302&&e.headers.get("Location")==="/modules/settings");
   else {const result=await exports.run(args);assert.equal(result.canManageSms,allowed);assert.equal(result.smsModuleEnabled,allowed&&enabled);}
   assert.equal(reads,allowed?1:0);assert.equal(contexts,module==="sms"&&allowed&&enabled?1:0);
   runInNewContext(actionJs,context);const response=await exports.run(args);
   assert.equal(response.status,allowed?303:403);assert.equal(forms,allowed?1:0);assert.equal(batches,allowed?1:0);assert.equal(prepared.length,allowed?2:0);
   if(allowed){assert.equal(prepared[0].args[0],"sms_module_enabled");assert.equal(prepared[0].args[1],"0");assert.equal(JSON.parse(prepared[1].args[0]).status,"disabled");}
   count++;
  }
 }
 console.log("PASS: "+count+" SMS settings/workspace loader and action scenarios (mock DB).");
}

// Manual review UI uses a redacted projection and clears old data before refresh.
{
 const route=read("app/routes/module-placeholder.tsx");
 const start=route.indexOf("function readSmsDeliveryLogs("),end=route.indexOf("\n\nfunction readSmsRevealResponse(",start);
 assert.ok(start>=0&&end>start);
 const compiled=ts.transpileModule(route.slice(start,end)+"\nexports.read=readSmsDeliveryLogs;",{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
 assert.deepEqual(compiled.diagnostics,[]);
 const fixture={};runInNewContext(compiled.outputText,{exports:fixture});
 const readLogs=fixture.read;
 const row={queue_id:1,invoice_id:2,attempts:1,status:"failed",review_reason:"delivery_unconfirmed",updated_at:"2026-12-04 00:00:00",phone:"private",message:"private"};
 const payload={success:true,data:[],manual_review:[row]};
 for(const [status,review_reason] of [["failed","delivery_unconfirmed"],["sending","interrupted"],["not_configured","configuration_required"]]){
  const result=readLogs({...payload,manual_review:[{...row,status,review_reason}]});
  assert.equal(result.manualReview[0].reason,review_reason);
  assert.equal(Object.keys(result.manualReview[0]).sort().join(","),"attempts,invoiceId,queueId,reason,updatedAt");
 }
 assert.equal(readLogs({...payload,manual_review:[]}).manualReview.length,0);
 for(const value of [null,{}, {...payload,success:false},{...payload,data:null},{...payload,manual_review:null},{...payload,manual_review:Array(101).fill(row)},...[null,{...row,queue_id:0},{...row,invoice_id:"2"},{...row,attempts:0},{...row,status:"sent"},{...row,review_reason:"interrupted"},{...row,updated_at:"private"}].map(v=>({...payload,manual_review:[v]}))])assert.throws(()=>readLogs(value));
 const refresh=route.slice(route.indexOf("const loadLogs=async()=>"),route.indexOf("\n return <section",route.indexOf("const loadLogs=async()=>")));
 assert.ok(refresh.indexOf("setLogs(null)")>=0&&refresh.indexOf("setLogs(null)")<refresh.indexOf("await fetch"));
 assert.ok(refresh.includes("setLogs(readSmsDeliveryLogs(await r.json()))"));
 assert.ok(route.includes("Read-only review. Delivery is not confirmed; do not automatically resend these messages."));
 assert.ok(route.includes("JSON.stringify(logs.data,null,2)")&&!route.includes("JSON.stringify(logs,null,2)"));
 console.log("PASS: SMS manual review projection, invalid response rejection and read-only UI source guards.");
}

 
// Credential reveal must match the requested provider and cannot render a
// malformed credential map. While pending, provider/tab/cancel controls are locked.
{
 const route=read("app/routes/module-placeholder.tsx");
 // Compile only the pure reveal parser, not the later JSX credential editor.
 const start=route.indexOf("function readSmsRevealResponse("),end=route.indexOf("\n\nfunction readSmsWriteResponse(",start);
 const panelStart=route.indexOf("\n\nfunction SmsMessagingPanel(",end);
 assert.ok(panelStart>end);
 assert.ok(start>=0&&end>start);
 const compiled=ts.transpileModule(route.slice(start,end)+"\nexports.read=readSmsRevealResponse;",{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
 assert.deepEqual((compiled.diagnostics??[]).map(d=>ts.flattenDiagnosticMessageText(d.messageText,"\n")),[]);
 const fixtureExports={};runInNewContext(compiled.outputText,{exports:fixtureExports});
 const readReveal=fixtureExports.read;
 const fixture={success:true,provider:"twilio",credentials:{apiKey:"fixture",senderId:"Fixture"}};
 assert.equal(JSON.stringify(readReveal(fixture,"twilio")),JSON.stringify(fixture.credentials));
 for(const value of [null,[],{}, {...fixture,success:false},{...fixture,provider:"vonage"},{...fixture,credentials:null},{...fixture,credentials:[]},{...fixture,credentials:{}},{...fixture,credentials:{apiKey:7}},{...fixture,credentials:{"bad-key":"fixture"}},{...fixture,credentials:{apiKey:"x".repeat(2049)}},{...fixture,credentials:{apiKey:"bad\nvalue"}},{...fixture,credentials:Object.fromEntries(Array.from({length:21},(_,i)=>["k"+i,"v"]))}])assert.throws(()=>readReveal(value,"twilio"));
 const panel=route.slice(panelStart,route.indexOf("\nexport default function ModulePlaceholder",panelStart));
 assert.ok(panel.includes('setRevealed(readSmsRevealResponse(result,provider))'));
 assert.ok(panel.includes('aria-pressed={tab===name} disabled={busy}'));
 assert.ok(panel.includes('aria-pressed={provider===key} disabled={busy}'));
 assert.ok(panel.includes('disabled={busy} onClick={()=>{if(!busy){setShowReauth(false);setPassword("");}}}'));
 assert.ok(panel.includes('smsGatewayCredentialFields(provider).map(key=>')&&panel.includes('<input disabled name={key}'));
 assert.ok(panel.includes('smsGatewayCredentialFields(provider).length===0')&&panel.includes('Verified recipient mapping required'));
 assert.ok(panel.includes('<button type="submit" disabled>Save &amp; Update</button>'));
 assert.ok(panel.includes('LOCAL CHECK ONLY')&&panel.includes('provider not verified'));
 console.log("PASS: SMS reveal response identity and schema, pending selection lock and dormant credentials form source guards.");
}


// Vault save primitive: actual transactional SQL, synthetic credentials.
// The re-authenticated HTTP replacement route is opt-in; replacement UI remains dormant.
{
  const scenarios=["create","off","off-during-encryption","revoked-before","revoked-during-encryption","existing-create","stale","replace","missing-field","extra-field","unapproved","unsupported","bad-actor","audit-failure","batch-password-hash","batch-password-salt","batch-password-iterations","batch-password-removed","batch-inactive","batch-demoted","batch-login-disabled","super-admin","invalid-proof","batch-session-revoked","batch-session-expired","batch-session-other-tenant","batch-session-other-digest","batch-session-other-actor","batch-session-missing","batch-account-revoked","invalid-session-proof","batch-expiry-boundary","existing-identical-ciphertext"];
  for(const mode of scenarios){
    const fixture=new DatabaseSync(":memory:");
    fixture.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT); CREATE TABLE system_logs(level TEXT,category TEXT,message TEXT,staff_id INTEGER); CREATE TABLE staff(id INTEGER PRIMARY KEY,is_active INTEGER,role TEXT); CREATE TABLE staff_auth(staff_id INTEGER PRIMARY KEY,password_hash TEXT,password_salt TEXT,iterations INTEGER); CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER,revoked_after_ms INTEGER); INSERT INTO settings VALUES('sms_module_enabled','1',NULL); INSERT INTO staff VALUES(7,1,'admin'); INSERT INTO staff_auth VALUES(7,'hash','salt',123);");
     fixture.exec(read("migrations/2026-11-29-staff-session-d1-authority.sql"));
     const now=Date.now();
     let clockReads=0;
     // First authorization sees a live session; any second time check would
     // see it expired. The save audit must describe the committed write.
     if(mode==="batch-expiry-boundary")fixture.function("strftime",(_format,_value)=>String(Math.floor(now/1000)+(clockReads++>0?120:0)));
     fixture.prepare("INSERT INTO staff_auth_session_records(tenant_id,session_digest,staff_id,created_at_ms,last_activity_at_ms,expires_at_ms,geo_enforced,remember_me) VALUES(?,?,?,?,?,?,0,0)").run("fixture","a".repeat(64),7,now-10000,now-10000,now+60000);
    if(mode==="super-admin")fixture.exec("UPDATE staff SET role='super_admin' WHERE id=7");
    const provider=mode==="unsupported"?"telegram_bot":"android_sim_gateway";
    const key="sms_vault:fixture:"+provider,old=JSON.stringify({encrypted_credentials:"old",encryption_iv:"old-iv"});
    if(["existing-create","stale","replace","audit-failure"].includes(mode))fixture.prepare("INSERT INTO settings VALUES(?,?,NULL)").run(key,old);
    if(mode==="existing-identical-ciphertext")fixture.prepare("INSERT INTO settings VALUES(?,?,NULL)").run(key,JSON.stringify({encrypted_credentials:"new-ciphertext",encryption_iv:"new-iv",save_id:"previous-operation"}));
    if(mode==="off")fixture.exec("UPDATE settings SET value='0' WHERE key='sms_module_enabled'");
    if(mode==="audit-failure")fixture.exec("CREATE TRIGGER fail_audit BEFORE INSERT ON system_logs BEGIN SELECT RAISE(ABORT,'fixture audit failure'); END;");
    let encrypted=0;
    const adapter=load("app/lib/sms-vault.server.ts",{
      Headers,URLSearchParams,btoa,crypto,
      require(name){
        if(name==="./sms")return shared;
        if(name==="./payment-merchant-vault.server")return {encryptMerchant:async()=>{
          encrypted++;
          if(mode==="off-during-encryption")fixture.exec("UPDATE settings SET value='0' WHERE key='sms_module_enabled'");
          return {encrypted_credentials:"new-ciphertext",encryption_iv:"new-iv"};
        }};
        throw Error("Unexpected module "+name);
      },
      fetch:()=>{throw Error("Save validation must never send");}
    });
    const ctx={...vaultCtx,approvedEndpoints:mode==="unapproved"?{}:{[provider]:"https://example.com/fixture"},db:{
      prepare(q){const statement=fixture.prepare(q);return {bind(...args){return {first:async()=>statement.get(...args)??null,run:()=>({success:true,meta:statement.run(...args)})};}};},
      async batch(statements){
        // Simulate a concurrent security change after the final JS check but
        // before the D1 transaction starts. Neither write may be admitted.
        const mutation={
          "batch-password-hash":"UPDATE staff_auth SET password_hash='changed'",
          "batch-password-salt":"UPDATE staff_auth SET password_salt='changed'",
          "batch-password-iterations":"UPDATE staff_auth SET iterations=124",
          "batch-password-removed":"DELETE FROM staff_auth",
          "batch-inactive":"UPDATE staff SET is_active=0",
          "batch-demoted":"UPDATE staff SET role='staff'",
          "batch-login-disabled":"INSERT INTO hrm_staff_account_controls VALUES(7,0,0)",
           "batch-session-revoked":"UPDATE staff_auth_session_records SET revoked_at_ms=created_at_ms",
           "batch-session-expired":"UPDATE staff_auth_session_records SET created_at_ms=1,last_activity_at_ms=1,expires_at_ms=2",
           "batch-session-other-tenant":"UPDATE staff_auth_session_records SET tenant_id='other'",
           "batch-session-other-digest":"UPDATE staff_auth_session_records SET session_digest='"+ "b".repeat(64)+"'",
           "batch-session-other-actor":"INSERT INTO staff VALUES(8,1,'admin'); UPDATE staff_auth_session_records SET staff_id=8",
           "batch-session-missing":"DELETE FROM staff_auth_session_records",
           "batch-account-revoked":"INSERT INTO hrm_staff_account_controls VALUES(7,1,9999999999999)"
        }[mode];
        if(mutation)fixture.exec(mutation);
        fixture.exec("BEGIN");try{const result=statements.map(s=>s.run());fixture.exec("COMMIT");return result;}catch(e){fixture.exec("ROLLBACK");throw e;}
      }
    }};
    const before=fixture.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value;
    const expected=mode==="stale"?"stale-envelope":["replace","audit-failure"].includes(mode)?old:null;
    const call=()=>adapter.saveSmsGatewayCredentials(ctx,provider,mode==="missing-field"?{apiKey:"synthetic-secret"}:mode==="extra-field"?{apiKey:"synthetic-secret",senderId:"FIXTURE",apiSecret:"unused-fixture"}:{apiKey:"synthetic-secret",senderId:"FIXTURE"},mode==="bad-actor"?0:7,async()=>mode!=="revoked-before"&&!(mode==="revoked-during-encryption"&&encrypted),{hash:"hash",salt:"salt",iterations:mode==="invalid-proof"?0:123,sessionDigest:mode==="invalid-session-proof"?"invalid":"a".repeat(64)},expected);
    const success=["create","replace","super-admin","batch-expiry-boundary"].includes(mode);
    if(success)await call();else await assert.rejects(call,undefined,mode);
    const after=fixture.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value;
    const audits=fixture.prepare("SELECT message,staff_id FROM system_logs").all();
    if(!success)assert.equal(after,before,mode);
    assert.equal(audits.length,success?1:0,mode);
    if(success){
      const saved=JSON.parse(after),audit=JSON.parse(audits[0].message);
      assert.equal(saved.encrypted_credentials,"new-ciphertext");assert.equal(saved.encryption_iv,"new-iv");
      assert.match(saved.save_id,/^[a-f0-9-]{36}$/);
      assert.equal(audit.save_id,saved.save_id);
      assert.equal(audits[0].staff_id,7);assert.equal(audit.provider,provider);
      assert.ok(!audits[0].message.includes("synthetic-secret")&&!after.includes("synthetic-secret"));
      if(mode==="batch-expiry-boundary")assert.equal(clockReads,1);
    }
    if(["off","revoked-before","missing-field","extra-field","unapproved","unsupported","bad-actor","invalid-proof","invalid-session-proof"].includes(mode))assert.equal(encrypted,0,mode);
    fixture.close();
  }
  console.log("PASS: SMS vault save checks authorization at the guarded upsert, binds the audit to the unique persisted receipt, and rolls back on audit failure; expiry boundaries and denied saves produce no false audit.");
}


// Verify exact credential fields for all supported adapter families, without I/O.
{
 const source=read("app/lib/sms-vault.server.ts");
 const start=source.indexOf("function approvedSmsEndpoint("),end=source.indexOf("\nfunction smsProviderAccepted",start);
 assert.ok(start>=0&&end>start);
 const compiled=ts.transpileModule(source.slice(start,end)+"\nexports.build=makeSmsGatewayRequest;",{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
 assert.deepEqual(compiled.diagnostics,[]);
 const fixture={};
 runInNewContext(compiled.outputText,{exports:fixture,SMS_GATEWAY_PRESETS:shared.SMS_GATEWAY_PRESETS,Headers,URL,URLSearchParams,btoa,AbortSignal});
 const fields={relay:{apiKey:"synthetic",senderId:"FIXTURE"},twilio:{accountSid:"fixture",apiKey:"synthetic",senderId:"FIXTURE"},vonage:{apiKey:"synthetic",apiSecret:"fixture",senderId:"FIXTURE"},infobip:{apiKey:"synthetic",senderId:"FIXTURE"},meta:{apiKey:"synthetic"}};

 // An approved endpoint must be an explicit own string entry. URL parsing
 // must not repair malformed configuration or bypass restricted DNS suffixes.
 {
   const provider="android_sim_gateway",endpoint="https://example.com/fixture";
   const invalid=[{},null,Object.create({[provider]:endpoint}),{[provider]:[endpoint]},{[provider]:{toString:()=>endpoint}},...[
     "",null,123," https://example.com/fixture","https://example.com/fixture\n","https://exam\tple.com/fixture","https://example.com\\fixture",
     "https://relay.local./fixture","https://relay.internal./fixture","https://example.com./fixture","https://relay.local/fixture",
     "http://example.com/fixture","https://127.0.0.1/fixture","https://example.com:444/fixture","https://example.com/fixture?x=1",
     "https://user@example.com/fixture","https://example.com/fixture#x",
     "https:example.com/fixture","https:/example.com/fixture","https:///example.com/fixture",
     "https://@example.com/fixture","https://:@example.com/fixture","https://%65xample.com/fixture",
     "https://example.com:/fixture","https://example.com:0443/fixture",
     "https://example.com/fixture?","https://example.com/fixture#"
   ].map(raw=>({[provider]:raw}))];
   for(const approvedEndpoints of invalid)
     assert.throws(()=>fixture.build({approvedEndpoints},provider,fields.relay,"","",true),/Unapproved SMS endpoint|Invalid SMS endpoint/);
   for(const raw of [endpoint,"https://EXAMPLE.COM:443/fixture","https://example.com/a%20b","https://example.com","HTTPS://EXAMPLE.COM:443/fixture","https://example.com/a%3Fb%23c"])
     assert.equal(fixture.build({approvedEndpoints:{[provider]:raw}},provider,fields.relay,"","",true).url.protocol,"https:");
 }
 for(const [provider,kind] of Object.entries(shared.SMS_GATEWAY_PRESETS)){
   const previewFields=Array.from(shared.smsGatewayCredentialFields(provider));
   if(kind==="telegram"||kind==="viber"){assert.deepEqual(previewFields,[]);continue;}
   const credentials=fields[kind];
   assert.deepEqual(previewFields.slice().sort(),Object.keys(credentials).sort(),provider);
   assert.equal(new Set(previewFields).size,previewFields.length,provider);
   for(const key of previewFields){
     const incomplete={...credentials};delete incomplete[key];
     assert.throws(()=>fixture.build({approvedEndpoints:{[provider]:"https://example.com/fixture"}},provider,incomplete,"","",true),/Missing SMS gateway field/,provider+":"+key);
   }
   const ctx={approvedEndpoints:{[provider]:"https://example.com/fixture"}};
   assert.equal(fixture.build(ctx,provider,credentials,"","",true).init.method,"POST");
   assert.throws(()=>fixture.build(ctx,provider,{...credentials,unused:"synthetic"},"","",true),/Unexpected SMS gateway field/);
   assert.throws(()=>fixture.build(ctx,provider,Object.create(credentials),"","",true),/Missing SMS gateway field/);
   assert.equal(fixture.build(ctx,provider,{...credentials,unused:"synthetic"},"","").init.method,"POST");
 }
 console.log("PASS: all supported SMS save adapters reject extra and inherited credential fields, while existing read/send compatibility is preserved.");
}

// Existing malformed/unverified vaults are not empty create slots. Presence
// uses a tenant-bound lookup that does not select or decrypt secret data.
{
 const adapter=load("app/lib/sms-vault.server.ts",{
  require(name){if(name==="./sms")return shared;if(name==="./payment-merchant-vault.server")return {decryptMerchant(){throw Error("Must not decrypt");}};throw Error(name);}
 });
 for(const [row,expected] of [[null,"absent"],[{present:1},"stored"],[undefined,"unavailable"],[{},"unavailable"],[{present:0},"unavailable"],["failure","unavailable"]]){
  let queries=0;
  const ctx={...vaultCtx,db:{prepare(q){queries++;assert.equal(q,"SELECT 1 AS present FROM settings WHERE key=?");return {bind(key){assert.equal(key,"sms_vault:"+vaultCtx.tenantId+":twilio");return {async first(){if(row==="failure")throw Error("fixture DB failure");return row;}};}};}}};
  assert.equal(await adapter.smsGatewayStorageState(ctx,"twilio"),expected);
  assert.equal(queries,1);
 }
 const route=read("app/routes/module-placeholder.tsx");
 assert.ok(route.includes('storage==="stored"&&await smsGatewayConfigured(ctx,provider)'));
 assert.ok(route.includes('selected?.storage==="absent"?"Vault: Not configured":"Vault: Status unavailable"'));
 assert.ok(route.includes('<button type="submit" disabled>Save &amp; Update</button>'));
 console.log("PASS: SMS vault presence distinguishes absent, existing and unavailable without reading secret values or enabling save.");
}


// Runtime scope validation must not coerce arrays, numbers or objects into
// tenant keys, provider names, root secrets or authoritative session digests.
{
  let binds=0,encryptions=0;
  const adapter=load("app/lib/sms-vault.server.ts",{
    require(name){
      if(name==="./sms")return {...shared,isSmsModuleEnabled:async()=>true};
      if(name==="./payment-merchant-vault.server")return {encryptMerchant:async()=>{encryptions++;throw Error("Unexpected encryption");}};
      throw Error(name);
    },
    fetch:()=>{throw Error("Unexpected network request");}
  });
  const ctx={...vaultCtx,db:{prepare(){return {bind(key){binds++;assert.equal(key,"sms_vault:fixture:twilio");return {first:async()=>null};}};}}};
  const digest="a".repeat(64);
  const malformed=[
    [{tenantId:["fixture"]},"twilio"],[{tenantId:123},"twilio"],[{tenantId:{toString:()=>"fixture"}},"twilio"],
    [{tenantId:""},"twilio"],[{tenantId:"other:fixture"},"twilio"],[{tenantId:"a".repeat(65)},"twilio"],
    [{rootSecret:[digest]},"twilio"],[{rootSecret:{toString:()=>digest}},"twilio"],[{rootSecret:123},"twilio"],
    [{rootSecret:"a".repeat(63)},"twilio"],[{},["twilio"]],[{},{toString:()=>"twilio"}],[{},"__proto__"],[{},null]
  ];
  for(const [patch,provider] of malformed){
    assert.equal(await adapter.smsGatewayStorageState({...ctx,...patch},provider),"unavailable");
    assert.equal(binds,0);
  }
  assert.equal(await adapter.smsGatewayStorageState(ctx,"twilio"),"absent");
  assert.equal(binds,1);
  for(const sessionDigest of [[digest],{toString:()=>digest},123,null,"",digest.toUpperCase()]){
    await assert.rejects(()=>adapter.saveSmsGatewayCredentials(ctx,"twilio",{apiKey:"fixture"},7,async()=>true,{hash:"hash",salt:"salt",iterations:123,sessionDigest}),/Invalid SMS session proof/);
    assert.equal(binds,1);
    assert.equal(encryptions,0);
  }
  console.log("PASS: SMS vault rejects non-string tenant/provider/secret/session identities without coercion.");
}

// Strict D1 confirmation for both vault writes and mandatory reveal audit.
// Ambiguous receipts never authorize acknowledgement or disclosure.
{
  const confirmed={success:true,meta:{changes:1}};
  const uncertain=[
    null,{}, {success:1,meta:{changes:1}}, {success:"true",meta:{changes:1}},
    {success:false,meta:{changes:1}}, {success:true}, {success:true,meta:{}},
    {success:true,meta:{changes:0}}, {success:true,meta:{changes:2}},
    {success:true,meta:{changes:"1"}}, {success:true,meta:{changes:true}},
    {success:true,meta:{changes:[1]}}
  ];
  const cases=[["valid",[confirmed,confirmed],true],
    ["missing",null,false],["one",[confirmed],false],
    ["extra",[confirmed,confirmed,confirmed],false],
    ["sparse-both",new Array(2),false],["sparse-write",[,confirmed],false],
    ["sparse-audit",[confirmed,,],false],["undefined-write",[undefined,confirmed],false],
    ["undefined-audit",[confirmed,undefined],false],
    ...uncertain.flatMap((row,i)=>[["write-"+i,[row,confirmed],false],["audit-"+i,[confirmed,row],false]])];
  for(const [mode,batch,valid] of cases){
    let writes=0;
    const adapter=load("app/lib/sms-vault.server.ts",{
      Headers,URLSearchParams,btoa,crypto,
      require(name){
        if(name==="./sms")return {...shared,isSmsModuleEnabled:async()=>true};
        if(name==="./payment-merchant-vault.server")return {encryptMerchant:async()=>({encrypted_credentials:"fixture",encryption_iv:"fixture"})};
        throw Error("Unexpected module "+name);
      },
      fetch:()=>{throw Error("Vault save must not send");}
    });
    const ctx={...vaultCtx,approvedEndpoints:{android_sim_gateway:"https://example.com/fixture"},db:{
      prepare(){return {bind(){return {};}};},
      async batch(){writes++;return batch;}
    }};
    const call=()=>adapter.saveSmsGatewayCredentials(ctx,"android_sim_gateway",{apiKey:"fixture",senderId:"FIXTURE"},7,async()=>true,{hash:"hash",salt:"salt",iterations:123,sessionDigest:"a".repeat(64)});
    if(valid)await call();else await assert.rejects(call,/SMS vault save not confirmed/,mode);
    assert.equal(writes,1,mode);
  }
  for(const [i,audit] of [confirmed,...uncertain].entries()){
    let reads=0;
    const adapter=load("app/lib/sms-vault.server.ts",{
      require(name){
        if(name==="./sms")return shared;
        if(name==="./payment-merchant-vault.server")return {decryptMerchant:async()=>({apiKey:"fixture"})};
        throw Error("Unexpected module "+name);
      },
      fetch:()=>{throw Error("Credential reveal must not send");}
    });
    const ctx={...vaultCtx,db:{prepare(q){return {bind(){
      if(q.startsWith("SELECT"))return {async first(){reads++;return {value:JSON.stringify({encrypted_credentials:"fixture",encryption_iv:"fixture"})};}};
      return {async run(){return audit;}};
    }}}}};
    const call=()=>adapter.revealSmsGatewayCredentials(ctx,"android_sim_gateway",7);
    if(i===0)assert.equal((await call()).apiKey,"fixture");else await assert.rejects(call,/SMS reveal audit unavailable/);
    assert.equal(reads,i===0?2:1);
  }
  console.log("PASS: SMS vault save and reveal require exact successful single-row D1 receipts; ambiguous metadata denies acknowledgement/disclosure.");
}


// Dormant replacement preflight: revision checks do not authorize a save.
// Use the canonical guarded write, with server-read ciphertext as the CAS input.
{
  const source=read("app/lib/sms-vault.server.ts");
  const start=source.indexOf("function parseSmsVaultEnvelope(");
  const end=source.indexOf("/** Server-only persistence.",start);
  const replaceStart=source.indexOf("export async function replaceSmsGatewayCredentials(");
  const replaceEnd=source.indexOf("async function openSmsGatewayCredentials(",replaceStart);
  assert.ok(start>=0&&end>start&&replaceStart>=0&&replaceEnd>replaceStart);
  const compiled=ts.transpileModule(source.slice(start,end)+source.slice(replaceStart,replaceEnd),{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  assert.deepEqual(compiled.diagnostics,[]);
  const exports={};
  let stored=JSON.stringify({encrypted_credentials:"fixture-ciphertext",encryption_iv:"fixture-iv"});
  const legacy=stored;
  const changed=JSON.stringify({encrypted_credentials:"fixture-ciphertext",encryption_iv:"fixture-iv",save_id:"new-operation"});
  let enabled=true,allowed=true,writes=0,race=false,readFailure=false;
  const db={prepare(q){assert.equal(q,"SELECT value FROM settings WHERE key=?");return {bind(){return {async first(){if(readFailure)throw Error("fixture read failure");return stored===null?null:{value:stored};}};}};}};
  const ctx={db,tenantId:"fixture"},other={db,tenantId:"other"};
  const authorized=async()=>allowed;
  const proof={hash:"fixture",salt:"fixture",iterations:123,sessionDigest:"a".repeat(64)};
  const credentials={apiKey:"fixture",senderId:"FIXTURE"};
  runInNewContext(compiled.outputText,{exports,crypto,TextEncoder,
    smsVaultKey:(ctx,provider)=>"sms_vault:"+ctx.tenantId+":"+provider,
    isSmsModuleEnabled:async()=>enabled,
    saveSmsGatewayCredentials:async(c,p,creds,actor,check,pw,expected)=>{
      writes++;assert.equal(c,ctx);assert.equal(p,"twilio");assert.equal(creds,credentials);
      assert.equal(actor,7);assert.equal(check,authorized);assert.equal(pw,proof);
      if(race)stored=changed;
      if(expected!==stored)throw Error("fixture CAS conflict");
      stored=changed;
    }
  });
  const revision=()=>exports.readSmsGatewayRevision(ctx,"twilio",authorized);
  const replace=rev=>exports.replaceSmsGatewayCredentials(ctx,"twilio",credentials,7,authorized,proof,rev);
  const first=await revision();
  assert.match(first,/^[a-f0-9]{64}$/);
  assert.equal(await revision(),first);
  assert.notEqual(await exports.readSmsGatewayRevision(other,"twilio",authorized),first);
  assert.notEqual(await exports.readSmsGatewayRevision(ctx,"vonage",authorized),first);
  for(const bad of [null,"",first+"\n",first.toUpperCase(),"z".repeat(64)]){
    await assert.rejects(()=>replace(bad),/Invalid SMS vault revision/);
  }
  stored=changed;assert.notEqual(await revision(),first);await assert.rejects(()=>replace(first),/revision changed/);
  stored=null;assert.equal(await revision(),null);await assert.rejects(()=>replace(first),/revision changed/);
  stored="{}";await assert.rejects(revision,/Invalid SMS vault envelope/);
  stored=JSON.stringify({encrypted_credentials:"",encryption_iv:"fixture"});await assert.rejects(revision,/Invalid SMS vault envelope/);
  stored=legacy;readFailure=true;await assert.rejects(revision,/fixture read failure/);await assert.rejects(()=>replace(first),/fixture read failure/);readFailure=false;
  enabled=false;await assert.rejects(revision,/authorization changed/);await assert.rejects(()=>replace(first),/authorization changed/);enabled=true;
  allowed=false;await assert.rejects(revision,/authorization changed/);await assert.rejects(()=>replace(first),/authorization changed/);allowed=true;
  assert.equal(writes,0);
  race=true;await assert.rejects(()=>replace(first),/CAS conflict/);assert.equal(stored,changed);assert.equal(writes,1);
  race=false;stored=legacy;await replace(first);assert.equal(writes,2);assert.equal(stored,changed);
  console.log("PASS: dormant SMS replacement revision binds tenant/provider/exact ciphertext, rejects stale/absent/malformed/unauthorized reads, and uses canonical CAS.");
}


// Exercise real Web Crypto and SQLite for the dormant replacement primitive.
// This D1-shaped fixture does not establish actual Cloudflare D1 behavior.
{
  const store=new DatabaseSync(":memory:");
  try{
    store.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
      CREATE TABLE staff(id INTEGER PRIMARY KEY,is_active INTEGER,role TEXT);
      CREATE TABLE staff_auth(staff_id INTEGER PRIMARY KEY,password_hash TEXT,password_salt TEXT,iterations INTEGER);
      CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER,revoked_after_ms INTEGER);
      CREATE TABLE staff_auth_session_records(tenant_id TEXT,session_digest TEXT,staff_id INTEGER,revoked_at_ms INTEGER,created_at_ms INTEGER,expires_at_ms INTEGER);
      CREATE TABLE system_logs(level TEXT,category TEXT,message TEXT,staff_id INTEGER);
      INSERT INTO settings VALUES('sms_module_enabled','1',NULL);
      INSERT INTO staff VALUES(7,1,'admin');
      INSERT INTO staff_auth VALUES(7,'hash','salt',123);
      INSERT INTO hrm_staff_account_controls VALUES(7,1,0);`);
    const proof={hash:"hash",salt:"salt",iterations:123,sessionDigest:"a".repeat(64)};
    store.prepare("INSERT INTO staff_auth_session_records VALUES(?,?,7,NULL,?,?)").run("fixture",proof.sessionDigest,Date.now()-1000,Date.now()+3600000);
    let beforeBatch=()=>{},fetches=0;
    const db={prepare(q){return {bind(...args){return {async first(){return store.prepare(q).get(...args)??null;},run(){return {success:true,meta:store.prepare(q).run(...args)};}};}};},
      async batch(statements){beforeBatch();store.exec("BEGIN");try{const results=statements.map(s=>s.run());store.exec("COMMIT");return results;}catch(e){store.exec("ROLLBACK");throw e;}}};
    const merchant=load("app/lib/payment-merchant-vault.server.ts",{crypto,TextEncoder,TextDecoder,btoa,atob});
    const adapter=load("app/lib/sms-vault.server.ts",{crypto,TextEncoder,Headers,URLSearchParams,btoa,
      require(name){if(name==="./sms")return shared;if(name==="./payment-merchant-vault.server")return merchant;throw Error("Unexpected module "+name);},
      fetch(){fetches++;throw Error("Fixture must not contact provider");}});
    const ctx={db,tenantId:"fixture",rootSecret:"a".repeat(64),approvedEndpoints:{android_sim_gateway:"https://example.com/fixture"}};
    const provider="android_sim_gateway",key="sms_vault:fixture:"+provider;
    const creds={apiKey:"fixture-secret-one",senderId:"FIXTURE"},next={apiKey:"fixture-secret-two",senderId:"FIXTURE"};
    const auth=async()=>true;
    const raw=()=>store.prepare("SELECT value FROM settings WHERE key=?").get(key)?.value;
    const audits=()=>store.prepare("SELECT count(*) AS n FROM system_logs").get().n;
    const revision=()=>adapter.readSmsGatewayRevision(ctx,provider,auth);
    const replace=(rev)=>adapter.replaceSmsGatewayCredentials(ctx,provider,next,7,auth,proof,rev);
    const decrypt=(value,tenant="fixture",p=provider)=>merchant.decryptMerchant({...JSON.parse(value),provider:"sms:"+p,branch_id:0,pop_id:null,environment:"outbound",account_name:tenant},ctx.rootSecret);
    assert.equal(await revision(),null);
    await adapter.saveSmsGatewayCredentials(ctx,provider,creds,7,auth,proof);
    const first=raw(),rev=await revision();
    assert.match(rev,/^[a-f0-9]{64}$/);assert.equal(await revision(),rev);
    assert.equal((await decrypt(first)).apiKey,creds.apiKey);assert.ok(!first.includes(creds.apiKey));assert.equal(audits(),1);
    await assert.rejects(()=>decrypt(first,"other"));await assert.rejects(()=>decrypt(first,"fixture","twilio"));
    await replace(rev);const second=raw(),rev2=await revision();
    assert.notEqual(rev,rev2);assert.notEqual(first,second);assert.equal((await decrypt(second)).apiKey,next.apiKey);assert.equal(audits(),2);
    await assert.rejects(()=>replace(rev),/revision changed/);assert.equal(raw(),second);assert.equal(audits(),2);
    // Mutate the row between revision read and atomic SQL to simulate a competing writer.
    const competing=JSON.stringify({...JSON.parse(first),save_id:"fixture-competing-writer"});
    beforeBatch=()=>store.prepare("UPDATE settings SET value=? WHERE key=?").run(competing,key);
    await assert.rejects(()=>replace(rev2),/save not confirmed/);assert.equal(raw(),competing);assert.equal(audits(),2);
    const rev3=await revision();
    beforeBatch=()=>store.exec("UPDATE staff_auth_session_records SET revoked_at_ms=1");
    await assert.rejects(()=>replace(rev3),/save not confirmed/);assert.equal(raw(),competing);assert.equal(audits(),2);
    store.exec("UPDATE staff_auth_session_records SET revoked_at_ms=NULL");
    beforeBatch=()=>store.exec("UPDATE settings SET value='0' WHERE key='sms_module_enabled'");
    await assert.rejects(()=>replace(rev3),/save not confirmed/);assert.equal(raw(),competing);assert.equal(audits(),2);
    store.exec("UPDATE settings SET value='1' WHERE key='sms_module_enabled'");beforeBatch=()=>{};
    store.exec("CREATE TRIGGER fixture_audit_failure BEFORE INSERT ON system_logs BEGIN SELECT RAISE(ABORT,'fixture audit failure'); END");
    await assert.rejects(()=>replace(rev3),/fixture audit failure/);assert.equal(raw(),competing);assert.equal(audits(),2);
    store.exec("DROP TRIGGER fixture_audit_failure");
    await replace(rev3);assert.equal((await decrypt(raw())).apiKey,next.apiKey);assert.equal(audits(),3);
    assert.ok(store.prepare("SELECT message FROM system_logs").all().every(r=>!r.message.includes(creds.apiKey)&&!r.message.includes(next.apiKey)));
    assert.equal(fetches,0);
    console.log("PASS: real crypto/SQLite SMS vault replacement, stale and concurrent revisions, tenant/provider envelope isolation, session and switch race, audit rollback, no dispatch.");
  }finally{store.close();}
}


 // Candidate-only replacement HTTP boundary reuses the existing re-auth and
 // vault CAS. Execute the actual route snippets; mocks never send or reveal.
{
  const route=read("app/routes/api.sms-send.tsx");
  const gateStart=route.indexOf('    if(!admin)return json({success:false,error:"Administrator permission required."},403);');
  const gateEnd=route.indexOf("    const selected=providerSelection",gateStart);
  const start=route.indexOf("    const stillAuthorized=async()=>{");
  const end=route.indexOf("\n  }",start);
  assert.ok(gateStart>=0&&gateEnd>gateStart&&start>=0&&end>start);
  assert.ok(route.includes('mode==="revision"||mode==="replace"||mode==="test"'));
  const fixture={};
  runInNewContext("async function gate(admin,mode,env,json){"+route.slice(gateStart,gateEnd)+"return {status:200};} exports.gate=gate;"+
    "async function operate(env,input,actor,selected,getStaffSession,hasPermission,allowsLegacySmsInstallation,isSmsModuleEnabled,revealSmsGatewayCredentials,json,mode,body,saveSmsGatewayCredentials,readAuthSnapshot,row,iterations,readSmsGatewayRevision,replaceSmsGatewayCredentials){"+route.slice(start,end).replace("candidate as SmsGatewayCredentials","candidate")+"} exports.operate=operate;",
    {exports:fixture,readSessionToken:request=>request.token??null,digestHex:async()=> "a".repeat(64)});
  const json=(body,status=200)=>({body,status});
  for(const mode of ["revision","replace"]){
    for(const [admin,flag,status] of [[false,"1",403],[true,undefined,503],[true,"0",503],[true,"true",503],[true,"1",200]]){
      assert.equal((await fixture.gate(admin,mode,{SMS_VAULT_REPLACEMENT_ENABLED:flag,SMS_VAULT_LIVE_ENABLED:"1"},json)).status,status);
    }
  }
  for(const mode of ["save","reveal"])assert.equal((await fixture.gate(true,mode,{},json)).status,200);
  const revision="b".repeat(64),creds={apiKey:"synthetic-secret",senderId:"FIXTURE"};
  const cases=[
    ["revision",{},200,"revision"],["revision",{credentials:creds},400,null],
    ["revision",{expectedRevision:revision},400,null],["revision",{expectedValue:null},400,null],
    ["replace",{credentials:creds,expectedRevision:revision},200,"replace"],
    ["replace",{credentials:creds},400,null],["replace",{credentials:creds,expectedRevision:revision+"\n"},400,null],
    ["replace",{credentials:creds,expectedRevision:revision.toUpperCase()},400,null],
    ["replace",{credentials:creds,expectedRevision:42},400,null],
    ["replace",{credentials:[],expectedRevision:revision},400,null],
    ["replace",{credentials:creds,expectedRevision:revision,expectedValue:"raw"},400,null],
    ["save",{credentials:creds,expectedRevision:revision},400,null],
    ["save",{credentials:creds},200,"save"],
    ["revision",{},503,null,"legacy"],["replace",{credentials:creds,expectedRevision:revision},503,null,"legacy"],
    ["revision",{},503,null,"missing-token"],["replace",{credentials:creds,expectedRevision:revision},503,null,"missing-token"],
    ["revision",{},403,null,"denied"],["replace",{credentials:creds,expectedRevision:revision},403,null,"denied"],
    ["revision",{},403,"revision","revoked-after-read"],
    ["replace",{credentials:creds,expectedRevision:revision},503,"replace","stale"],
    ["replace",{credentials:creds,expectedRevision:revision},503,"replace","revoked-before-write"]
  ];
  for(const [mode,body,status,expectedCall,scenario] of cases){
    const actor={staffId:7,role:"admin"},snapshot={password_hash:"hash",password_salt:"salt",iterations:123};
    const selected={ctx:{},provider:"android_sim_gateway"};
    let call=null,writes=0;
    const neverReveal=async()=>{throw Error("Unexpected disclosure");};
    const save=async()=>{assert.equal(call,null);call="save";writes++;};
    const readRevision=async(ctx,provider,authorize)=>{
      assert.equal(call,null);call="revision";assert.equal(ctx,selected.ctx);assert.equal(provider,selected.provider);
      // Revocation after the helper returns is separately guarded by the route.
      if(scenario!=="revoked-after-read")assert.equal(await authorize(),true);
      return revision;
    };
    const replace=async(ctx,provider,credentials,staffId,authorize,proof,expected)=>{
      assert.equal(call,null);call="replace";assert.equal(ctx,selected.ctx);assert.equal(provider,selected.provider);
      assert.equal(credentials,creds);assert.equal(staffId,7);assert.equal(proof.hash,"hash");
      assert.equal(proof.salt,"salt");assert.equal(proof.iterations,123);assert.equal(proof.sessionDigest,"a".repeat(64));assert.equal(expected,revision);
      if(scenario==="stale"||!await authorize())throw Error("fixture denial");
      writes++;
    };
    let result;
    try{
      result=await fixture.operate({DB:{},STAFF_SESSION_D1_MODE:scenario==="legacy"?"kv":"authoritative"},
        {request:{token:scenario==="missing-token"?null:"fixture-token"}},actor,selected,
        async()=>scenario==="denied"?null:actor,()=>true,()=>true,
        async()=>!(call==="revision"&&scenario==="revoked-after-read")&&!(call==="replace"&&scenario==="revoked-before-write"),
        neverReveal,json,mode,body,save,async()=>snapshot,snapshot,123,readRevision,replace);
    }catch(error){assert.equal(error.message,"fixture denial");result={status:503};}
    assert.equal(result.status,status,mode+" "+scenario);
    assert.equal(call,expectedCall);
    assert.equal(writes,status===200&&(mode==="save"||mode==="replace")?1:0);
    assert.ok(!JSON.stringify(result).includes("synthetic-secret"));
    if(status===200&&mode==="revision"){assert.equal(result.body.revision,revision);assert.equal(result.body.provider,selected.provider);}
    if(status===200&&mode==="replace")assert.equal(result.body.status,"replaced_local_only");
  }
  console.log("PASS: dormant replacement HTTP gate and re-authenticated revision/replace routing, no raw ciphertext or disclosure, stale/revoked write denied.");
}


// Dormant re-authenticated credential editor: validate response identity and local-only status.
{
 const source=read("app/routes/module-placeholder.tsx");
 const start=source.indexOf("function readSmsWriteResponse("),end=source.indexOf("// Opt-in editor only.",start);
 assert.ok(start>=0&&end>start);
 const out=ts.transpileModule(source.slice(start,end)+"\nexports.readSmsWriteResponse=readSmsWriteResponse;",{reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
 assert.deepEqual(out.diagnostics,[]);
 const exports={};runInNewContext(out.outputText,{exports});
 const readResponse=exports.readSmsWriteResponse,provider="ssl_wireless",revision="a".repeat(64);
 for(const action of ["save","replace","revision"]){
  const valid=action==="revision"?{success:true,provider,revision}:{success:true,provider,status:action==="save"?"saved_local_only":"replaced_local_only"};
  assert.equal(readResponse(valid,provider,action),action==="revision"?revision:null);
  for(const value of [null,[],{}, {...valid,success:false},{...valid,provider:"twilio"},{...valid,credentials:{}},{...valid,expectedValue:"x"},{...valid,success:1}])assert.throws(()=>readResponse(value,provider,action));
  if(action==="revision")for(const bad of [null,"","A".repeat(64),revision+"\n",42])assert.throws(()=>readResponse({...valid,revision:bad},provider,action));
  else for(const status of ["accepted","replaced","saved",null])assert.throws(()=>readResponse({...valid,status},provider,action));
 }
 const editor=source.slice(source.indexOf("function SmsCredentialEditor("),source.indexOf("function SmsMessagingPanel("));
 assert.ok(editor.includes('setPassword("");setValues({});'));
 assert.ok(editor.includes('expectedRevision:revision'));
 assert.ok(editor.includes('type="button"'));
 assert.ok(!editor.includes("<form")&&!editor.includes("<Form")&&!editor.includes("localStorage"));
 assert.ok(source.includes('SMS_VAULT_REPLACEMENT_ENABLED==="1"&&env.STAFF_SESSION_D1_MODE==="authoritative"'));
 assert.ok(source.includes('writeEnabled&&vaultAvailable&&selected?.approved'));
}

 
// Customer onboarding must reserve the verified OTP only on a confirmed D1 write.
// An ambiguous receipt cannot authorize a new customer, even if changes is truthy.
{
  const helper=load("app/lib/customer-onboarding-otp.server.ts",{
    crypto,TextEncoder,require(name){if(name==="./sms")return shared;throw Error("Unexpected module "+name);}
  });
  const challengeId="11111111-1111-4111-8111-111111111111",secret="fixture-only-secret-not-for-production";
  const phoneHash=await helper.customerOtpHmacHex(secret,"phone:+8801700000000");
  const receipts=[
    {success:true,meta:{changes:1}},
    {success:false,meta:{changes:1}},
    {meta:{changes:1}},
    {success:true,meta:{changes:"1"}},
    {success:true,meta:{changes:0}},
    {success:true,meta:{changes:2}},
    {success:true},
    {success:"true",meta:{changes:1}},
    null,undefined
  ];
  for(const [i,receipt] of receipts.entries()){
    const db={prepare(query){
      assert.ok(query.includes("staff_id=?")&&query.includes("status='verified'"));
      return {bind(...args){
        assert.deepEqual(args,[challengeId,phoneHash,7]);
        return {async run(){return receipt;}};
      }};
    }};
    const result=await helper.reserveVerifiedCustomerOtp(db,challengeId,"01700000000",7,secret);
    if(i===0){assert.equal(result.challengeId,challengeId);assert.equal(result.phoneHash,phoneHash);}
    else assert.equal(result,null);
  }
  console.log("PASS: customer onboarding OTP reservation requires explicit successful single-row D1 receipt.");
}

 
// OTP verification must not report success or audit on an ambiguous D1 receipt.
{
  const route=read("app/routes/api.customer-onboarding-otp.tsx");
  const start=route.indexOf("    const updated = await env.DB.prepare(");
  const end=route.indexOf("\n  }",start);
  assert.ok(start>=0&&end>start);
  const exports={};
  runInNewContext("async function verify(env,challengeId,phoneHash,staff,submittedHash,audit,json){"+route.slice(start,end)+"} exports.verify=verify;",{exports});
  const receipts=[{success:true,meta:{changes:1}}, {success:false,meta:{changes:1}}, {meta:{changes:1}}, {success:true,meta:{changes:"1"}}, {success:true,meta:{changes:0}}, {success:true,meta:{changes:2}}, {success:true}, {success:"true",meta:{changes:1}}, null, undefined];
  for(const [i,receipt] of receipts.entries()){
    let audits=0,writes=0;
    const env={DB:{prepare(query){
      assert.ok(query.includes("staff_id=?")&&query.includes("otp_hash=?")&&query.includes("status='pending'")&&query.includes("attempt_count<5")&&query.includes("otp_expires_at>datetime('now')"));
      return {bind(...args){assert.deepEqual(args,["fixture-id","fixture-phone",7,"fixture-hash"]);return {async run(){writes++;return receipt;}};}};
    }}};
    const result=await exports.verify(env,"fixture-id","fixture-phone",{staffId:7},"fixture-hash",async()=>{audits++;},(body,status=200)=>({body,status}));
    assert.equal(result.status,i===0?200:409);
    assert.equal(result.body.success,i===0);
    assert.equal(audits,i===0?1:0);
    assert.equal(writes,1);
  }
  console.log("PASS: onboarding OTP verification requires explicit successful single-row D1 receipt.");
}

 
// A RETURNING row must identify this reservation; activated lifetime must be
// a numeric integer within the original five-minute window.
{
  const route=read("app/routes/api.customer-onboarding-otp.tsx");
  const begin=route.indexOf("    if (!reserved) return json(");
  const end=route.indexOf("\n\n    let sent",begin);
  const activate=route.indexOf("    if (!issued ||");
  const activateEnd=route.indexOf("\n  }",activate);
  assert.ok(begin>=0&&end>begin&&activate>=0&&activateEnd>activate);
  const exports={};
  runInNewContext("function reservation(reserved,challengeId,json){"+route.slice(begin,end)+";return null;} async function activation(issued,env,staff,challengeId,phoneHash,otpHash,audit,json){"+route.slice(activate,activateEnd)+"} exports.reservation=reservation;exports.activation=activation;",{exports});
  const challengeId="11111111-1111-4111-8111-111111111111";
  const json=(body,status=200)=>({body,status});
  for(const [value,status] of [[null,429],[undefined,429],[{},503],[{challenge_id:"other"},503],[{challenge_id:1},503],[{challenge_id:challengeId},null]]){
    assert.equal(exports.reservation(value,challengeId,json)?.status??null,status);
  }
  for(const [issued,status] of [[null,409],[{},409],[{expires_in_seconds:"300"},409],[{expires_in_seconds:0},409],[{expires_in_seconds:-1},409],[{expires_in_seconds:1.5},409],[{expires_in_seconds:301},409],[{expires_in_seconds:Infinity},409],[{expires_in_seconds:NaN},409],[{expires_in_seconds:1},200],[{expires_in_seconds:300},200]]){
    for(const revocationFails of [false,true]){
      const audits=[];let revocations=0;
      const env={DB:{prepare(query){
        assert.ok(query.includes("challenge_id=? AND phone_hash=? AND staff_id=? AND otp_hash=? AND status='pending'"));
        assert.ok(query.includes("otp_expires_at IN (created_at,datetime(created_at,'+5 minutes'))"));
        return {bind(...args){
          assert.deepEqual(args,[challengeId,"fixture-phone",7,"fixture-hash"]);
          return {async run(){revocations++;if(revocationFails)throw Error("fixture outage");return {success:true,meta:{changes:1}};}};
        }};
      }}};
      const result=await exports.activation(issued,env,{staffId:7},challengeId,"fixture-phone","fixture-hash",async(...args)=>audits.push(args[2]),json);
      assert.equal(result.status,status);
      assert.equal(result.body.success,status===200);
      assert.equal(revocations,status===200?0:1);
      assert.deepEqual(audits,[status===200?"customer.onboarding.otp.sent":"customer.onboarding.otp.activation_failed"]);
      if(status===200)assert.equal(result.body.expiresInSeconds,issued.expires_in_seconds);
    }
  }
  console.log("PASS: OTP reservation identity and activation deadline receipts are strictly validated.");
}

// Confirm verification reads and wrong-code counters belong to the exact
// challenge and use numeric SQLite receipts, not coerced or stale data.
{
  const route=read("app/routes/api.customer-onboarding-otp.tsx");
  const lines=route.split("\n");
  const guard=(prefix,tail="")=>{
    const line=lines.find(value=>value.trim().startsWith(prefix));
    assert.ok(line,prefix);
    const exports={};
    runInNewContext("exports.check=function(challenge,challengeId,stillVerified,failed,json){"+line+tail+";return null;}",{exports});
    return exports.check;
  };
  const initial=guard("if (!challenge ||");
  const repeat=guard("if (stillVerified?.challenge_id");
  const counter=guard("if (!failed ||",lines.find(value=>value.includes("failed.attempt_count >= 5 ?")));
  const id="11111111-1111-4111-8111-111111111111";
  const json=(body,status=200)=>({body,status});
  for(const [value,status] of [[null,400],[{},400],[{challenge_id:"other",attempt_count:0},400],[{challenge_id:id,attempt_count:"0"},400],[{challenge_id:id,attempt_count:-1},400],[{challenge_id:id,attempt_count:6},400],[{challenge_id:id,attempt_count:1.5},400],[{challenge_id:id,attempt_count:0},null],[{challenge_id:id,attempt_count:5},null]]){
    assert.equal(initial(value,id,null,null,json)?.status??null,status);
  }
  for(const [value,status] of [[null,409],[{},409],[{challenge_id:"other"},409],[{challenge_id:id},null]]){
    assert.equal(repeat(null,id,value,null,json)?.status??null,status);
  }
  for(const [value,status,locked] of [[null,409,false],[{},409,false],[{attempt_count:"5"},409,false],[{attempt_count:0},409,false],[{attempt_count:6},409,false],[{attempt_count:1.5},409,false],[{attempt_count:1},400,false],[{attempt_count:4},400,false],[{attempt_count:5},400,true]]){
    const result=counter(null,id,null,value,json);
    assert.equal(result.status,status);
    assert.equal(result.body.error.startsWith("Too many"),locked);
  }
  console.log("PASS: OTP verification receipt identity and counter validation.");
}


// Mobile recovery must not issue or consume a challenge unless the atomic
// two-key quota reservation reports a confirmed D1 write.
{
  const receipts=[
    [{success:true,meta:{changes:2}},true],
    [{success:true,meta:{changes:0}},false],
    [{success:false,meta:{changes:2}},null],
    [{success:false,meta:{changes:0}},null],
    [{meta:{changes:2}},null],
    [{success:"true",meta:{changes:2}},null],
    [{success:true,meta:{changes:"2"}},null],
    [{success:true,meta:{changes:"0"}},null],
    [{success:true,meta:{changes:1}},null],
    [{success:true,meta:{changes:3}},null],
    [{success:true,meta:{changes:-1}},null],
    [{success:true,meta:{changes:null}},null],
    [{success:true,meta:{}},null],
    [null,null],[undefined,null]
  ];
  for(const phase of ["issue","complete"]){
    const window=phase==="issue"?"-15 minutes":"-5 minutes";
    for(const [receipt,expected] of receipts){
      let writes=0;
      const db={prepare(query){
        assert.match(query,/INSERT INTO staff_password_reset_attempts/);
        return {bind(...args){
          assert.deepEqual(args,["phone-key","ip-key","phone-key",window,"ip-key",window]);
          return {async run(){writes++;return receipt;}};
        }};
      }};
      const run=()=>shared.reserveLegacySmsRecoveryQuota(db,["phone-key","ip-key"],phase);
      if(expected===null)await assert.rejects(run,/Unexpected mobile recovery quota reservation/);
      else assert.equal(await run(),expected);
      assert.equal(writes,1);
    }
  }
  console.log("PASS: mobile recovery quota admission requires exact successful D1 receipt in both phases.");
}

 
// A completed mobile reset requires a confirmed authoritative batch, including
// the session revocation fence and sibling challenge invalidation receipt.
// A malformed/failed receipt is ambiguous, never successful or an invalid OTP.
{
  const route=read("app/routes/api.password-reset.complete.tsx");
  const start=route.indexOf("  // Do not acknowledge a password change");
  const end=route.indexOf("\n }else{",start);
  assert.ok(start>=0&&end>start);
  const check=new Function("result","Response",route.slice(start,end)+"\nreturn Response.json({success:true});");
  const receipt=(changes,success=true)=>({success,meta:{changes}});
  const good=[1,1,1,2,1].map(n=>receipt(n));
  const denied=[0,0,0,0,0].map(n=>receipt(n));
  const cases=[[good,200],[denied,400],[[1,1,1,0,1].map(n=>receipt(n)),200],
    [null,503],[undefined,503],[{},503],[good.slice(0,4),503],[[...good,receipt(0)],503]];
  for(let i=0;i<5;i++){
    for(const value of [null,undefined,{},receipt(1,false),receipt(1,"true"),receipt("1"),receipt(-1),receipt(1.5),receipt(NaN),{success:true,meta:{}}]){
      const rows=good.slice();rows[i]=value;cases.push([rows,503]);
    }
    const sparse=good.slice();delete sparse[i];cases.push([sparse,503]);
    const changed=denied.slice();changed[i]=receipt(1);cases.push([changed,503]);
  }
  for(const i of [0,1,2,4]){
    for(const value of [0,2]){
      const rows=good.slice();rows[i]=receipt(value);cases.push([rows,503]);
    }
  }
  for(const [rows,status] of cases){
    const response=check(rows,Response);
    assert.equal(response.status,status);
    assert.equal((await response.json()).success,status===200);
    if(status!==200)assert.equal(response.headers.get("Cache-Control"),"no-store");
  }
  console.log("PASS: mobile reset batch receipt must confirm all authoritative writes before success.");
}


// Staff mobile OTP issuance requires confirmed reservation and activation
// receipts. An ambiguous activation must revoke only its own pending/digest row.
{
  const route=read("app/routes/api.password-reset.request.tsx");
  const start=route.indexOf("   // A pending challenge cannot be dispatched");
  const end=route.indexOf("\n  }catch",start);
  assert.ok(start>=0&&end>start);
  const reserve=new Function("reserved","let resetId;\n"+route.slice(start,end)+"\nreturn resetId;");
  const receipt=(changes,success=true,last_row_id=17)=>({success,meta:{changes,last_row_id}});
  const good=[receipt(0),receipt(1)];
  const bad=[null,undefined,{},[],good.slice(0,1),[...good,receipt(0)],[receipt(0),receipt(0)],[receipt(0),receipt(2)]];
  for(let i=0;i<2;i++){
    for(const value of [null,undefined,{},receipt(0,false),receipt(1,"true"),receipt("1"),receipt(-1),receipt(1.5),{success:true,meta:{}}]){
      const rows=good.slice();rows[i]=value;bad.push(rows);
    }
    const sparse=good.slice();delete sparse[i];bad.push(sparse);
  }
  for(const id of [0,-1,"17",null,undefined,1.5,Number.MAX_SAFE_INTEGER+1])bad.push([receipt(0),{success:true,meta:{changes:1,last_row_id:id}}]);
  for(const rows of bad)assert.throws(()=>reserve(rows),/mobile recovery reservation/i);
  assert.equal(reserve(good),17);
  assert.equal(reserve([receipt(4),receipt(1,true,42)]),42);
  const assignment=route.match(/activated=result[^;]+;/)?.[0];
  assert.ok(assignment);
  const activate=new Function("result","let activated=false;"+assignment+"return activated;");
  for(const value of [null,undefined,{},receipt(1,false),receipt(1,"true"),receipt("1"),receipt(0),receipt(2),receipt(-1),receipt(1.5),{success:true,meta:{}}])assert.equal(activate(value),false);
  assert.equal(activate(receipt(1)),true);
  const cleanupStart=route.indexOf("  if(!activated){");
  const cleanupEnd=route.indexOf("\n  }",cleanupStart+20);
  assert.ok(cleanupStart>=0&&cleanupEnd>cleanupStart);
  const cleanup=new Function("env","resetId","staff","pendingHash","otpHash","Response","return (async()=>{let activated=false;"+route.slice(cleanupStart,cleanupEnd+4)+"})()");
  for(const unavailable of [false,true]){
    let writes=0;
    const env={DB:{prepare(sql){
      assert.match(sql,/WHERE id=\? AND staff_id=\? AND channel='mobile' AND token_hash IN \(\?,\?\) AND used_at IS NULL/);
      return {bind(...args){assert.deepEqual(args,[17,3,"pending:fixture","digest:fixture"]);return {async run(){writes++;if(unavailable)throw Error("synthetic DB outage");return receipt(1);}};}};
    }}};
    const response=await cleanup(env,17,{id:3},"pending:fixture","digest:fixture",Response);
    assert.equal(response.status,503);assert.equal(response.headers.get("Cache-Control"),"no-store");assert.equal(writes,1);
  }
  console.log("PASS: mobile OTP issuance validates reservation and activation receipts, with exact challenge cleanup on ambiguity.");
}

// A durable bulk admission must be one-shot even when all individual child
// IDs would be new, and must refuse overlapping historical child receipts.
{
  const route=read("app/routes/api.sms-send.tsx");
  const pattern=route.match(/const smsRequestIdPattern=(\/[^\n]+\/);/);
  const start=route.indexOf("async function bulkChildRequestId(");
  const end=route.indexOf("\nasync function suiteAction(",start);
  assert.ok(pattern&&start>=0&&end>start);
  // Compile the canonical permission SQL from the vault, not a test-only copy.
  const vaultSource=read("app/lib/sms-vault.server.ts");
  const guardStart=vaultSource.indexOf("function scheduledSmsPermissionSql(");
  const guardEnd=vaultSource.indexOf("\n// A Bulk receipt",guardStart);
  assert.ok(guardStart>=0&&guardEnd>guardStart);
  const guard=vaultSource.slice(guardStart,guardEnd).replace("export const SCHEDULED_SMS_ACTOR_PERMISSION_SQL","const SCHEDULED_SMS_ACTOR_PERMISSION_SQL");
  const out=ts.transpileModule(guard+"\nconst smsRequestIdPattern="+pattern[1]+";\n"+route.slice(start,end)+"\nexports.claim=claimCustomerSmsBatch;exports.child=bulkChildRequestId;exports.sessionGuard=smsSessionClaimGuard;",{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  assert.deepEqual(out.diagnostics,[]);
  const exports={};runInNewContext(out.outputText,{exports,crypto,TextEncoder,
    allowsLegacySmsInstallation:env=>env.PAYMENT_POLICY_MODE==="owner_standalone"&&!env.PAYMENT_POLICY_TENANT_ID&&!env.PAYMENT_POLICY_DB,
    readSessionToken:request=>request.token??null,
    digestHex:async token=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token))),v=>v.toString(16).padStart(2,"0")).join("")});
  const db=new DatabaseSync(":memory:");
  db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE system_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,level TEXT,category TEXT,message TEXT,staff_id INTEGER,created_at TEXT DEFAULT (datetime('now'))); INSERT INTO settings VALUES('sms_module_enabled','1')");
  db.exec(`CREATE TABLE staff(id INTEGER PRIMARY KEY,is_active INTEGER,role TEXT NOT NULL);
    CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER,revoked_after_ms INTEGER);
    CREATE TABLE staff_auth_session_records(tenant_id TEXT,session_digest TEXT,staff_id INTEGER,created_at_ms INTEGER,expires_at_ms INTEGER,revoked_at_ms INTEGER);
    CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE NOT NULL);
    CREATE TABLE roles(id INTEGER PRIMARY KEY,is_active INTEGER NOT NULL);
    CREATE TABLE staff_role_assignments(staff_id INTEGER,role_id INTEGER,PRIMARY KEY(staff_id,role_id));
    CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER,PRIMARY KEY(role_id,permission_id));
    CREATE TABLE hrm_staff_permission_overrides(staff_id INTEGER,permission_id INTEGER,allowed INTEGER,PRIMARY KEY(staff_id,permission_id));
    INSERT INTO staff VALUES(7,1,'operator'),(8,1,'operator');
    INSERT INTO hrm_staff_account_controls VALUES(7,1,0);
    INSERT INTO permissions VALUES(1,'customers.view'),(2,'billing.create_invoice'),(3,'*');
    INSERT INTO roles VALUES(81,1);
    INSERT INTO staff_role_assignments VALUES(7,81),(8,81);
    INSERT INTO role_permissions VALUES(81,1,1),(81,2,1);`);
  let envelope=null,beforeRun=()=>{};
  const adapter={prepare(q){const stmt=db.prepare(q);return {bind(...args){return {async run(){beforeRun();const meta=stmt.run(...args);return envelope??{success:true,meta:{changes:Number(meta.changes),last_row_id:Number(meta.lastInsertRowid)}};}};}};}};
  // Execute the same policy predicate shape used by the canonical guard.
  db.prepare("INSERT INTO settings VALUES(?,?)").run("staff_list_layout_v1:clients","fixture-allowed");
  const policy={condition:"(SELECT value FROM settings WHERE key='staff_list_layout_v1:clients') IS ?",values:["fixture-allowed"],stamp:'["fixture-allowed"]'};
  const legacyGuard=await exports.sessionGuard({STAFF_SESSION_D1_MODE:"kv"},{});
  assert.equal(legacyGuard.condition,"1=1");
  assert.equal(legacyGuard.values.length,0);
  assert.equal((await exports.sessionGuard({},{})).condition,"1=1");
  const authEnv={STAFF_SESSION_D1_MODE:"authoritative",PAYMENT_POLICY_MODE:"owner_standalone"};
  await assert.rejects(exports.sessionGuard(authEnv,{}),/session proof unavailable/);
  await assert.rejects(exports.sessionGuard({...authEnv,PAYMENT_POLICY_TENANT_ID:"other"},{token:"fixture"}),/session authority unavailable/);
  await assert.rejects(exports.sessionGuard({...authEnv,STAFF_SESSION_D1_MODE:"invalid"},{token:"fixture"}),/session authority unavailable/);
  const authoritativeGuard=await exports.sessionGuard(authEnv,{token:"fixture"});
  const digest=authoritativeGuard.values[1],now=Date.now();
  assert.match(digest,/^[a-f0-9]{64}$/);
  assert.equal(authoritativeGuard.values[0],"owner_standalone");
  const resetSession=()=>{
    db.exec("DELETE FROM staff_auth_session_records; UPDATE hrm_staff_account_controls SET revoked_after_ms=0 WHERE staff_id=7");
    db.prepare("INSERT INTO staff_auth_session_records VALUES(?,?,?,?,?,NULL)").run("owner_standalone",digest,7,now-10000,now+3600000);
  };
  resetSession();
  const sessionRevocations=[
    "UPDATE staff_auth_session_records SET revoked_at_ms=created_at_ms",
    "UPDATE staff_auth_session_records SET expires_at_ms=1",
    "UPDATE staff_auth_session_records SET tenant_id='other'",
    "UPDATE staff_auth_session_records SET session_digest='other'",
    "UPDATE staff_auth_session_records SET staff_id=8",
    "DELETE FROM staff_auth_session_records",
    "UPDATE hrm_staff_account_controls SET revoked_after_ms=9999999999999 WHERE staff_id=7"
  ];
  let parentGuard=legacyGuard;
  const claim=(...args)=>exports.claim(...args,policy,"operator",parentGuard);
  const make=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
  const batch=make(1),child=await exports.child(batch,11),other=await exports.child(batch,12);
  assert.match(child,/^[0-9a-f-]{36}$/);assert.notEqual(child,other);
  assert.equal(await exports.child(batch,11),child);
  // A missing candidate schema cannot silently bypass scheduled reservations.
  assert.equal(await claim(adapter,7,batch,[child]),"unknown");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM system_logs").get().n,0);
  db.exec(read("migrations/2026-12-08-scheduled-custom-sms.sql"));
  const scheduled=(tenant,id,status)=>db.prepare("INSERT INTO scheduled_custom_sms(tenant_id,request_id,customer_id,staff_id,due_at_ms,authorized_at_ms,encrypted_credentials,encryption_iv,status) VALUES(?,?,?,?,?,?,?,?,?)").run(tenant,id,11,8,2000,1000,"fixture-only","fixture-only",status);
  // All scheduled states reserve IDs, including old case aliases and terminal
  // receipts, independently of actor. Another tenant does not reserve our IDs.
  scheduled("other",batch,"held");
  scheduled("other",child,"unknown");
  for(const [index,status] of ["held","queued","sending","accepted","rejected","unknown","skipped","cancelled"].entries()){
    const parent=await exports.child(make(80),100+index);
    const reservedChild=await exports.child(make(81),200+index);
    scheduled("owner_standalone",parent.toUpperCase(),status);
    scheduled("owner_standalone",reservedChild.toUpperCase(),status);
    assert.equal(await claim(adapter,7,parent,[other]),"conflict");
    assert.equal(await claim(adapter,7,make(81),[reservedChild]),"conflict");
  }
  const scheduledGuard=route.split("\n").find(line=>line.includes("AND NOT EXISTS(SELECT 1 FROM scheduled_custom_sms scheduled")&&line.includes("scheduled.request_id=? COLLATE NOCASE"));
  assert.ok(scheduledGuard);
  const individualEligible=db.prepare("SELECT 1 AS allowed WHERE 1=1 "+scheduledGuard.trim());
  assert.equal(individualEligible.get(batch).allowed,1);
  assert.equal(individualEligible.get(child).allowed,1);
  assert.equal(individualEligible.get(await exports.child(make(81),205)),undefined);
  assert.equal(individualEligible.get(await exports.child(make(80),107)),undefined);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM system_logs").get().n,0);
  // A concurrent publication change between review and mutation must not
  // reserve the parent or its children, even though the SMS switch is ON.
  db.prepare("UPDATE settings SET value=? WHERE key=?").run("fixture-revoked","staff_list_layout_v1:clients");
  assert.equal(await claim(adapter,7,batch,[child]),"conflict");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM system_logs").get().n,0);
  db.prepare("UPDATE settings SET value=? WHERE key=?").run("fixture-allowed","staff_list_layout_v1:clients");
  // Simulate changes after the final asynchronous authorization, immediately
  // before the same SQLite statement reserves the parent and child identities.
  for(const [revoke,restore] of [
    ["UPDATE staff SET is_active=0 WHERE id=7","UPDATE staff SET is_active=1 WHERE id=7"],
    ["UPDATE hrm_staff_account_controls SET login_enabled=0 WHERE staff_id=7","UPDATE hrm_staff_account_controls SET login_enabled=1 WHERE staff_id=7"],
    ["UPDATE staff SET role='admin' WHERE id=7","UPDATE staff SET role='operator' WHERE id=7"],
    ["UPDATE roles SET is_active=0 WHERE id=81","UPDATE roles SET is_active=1 WHERE id=81"],
    ["UPDATE role_permissions SET allowed=0 WHERE role_id=81 AND permission_id=2","UPDATE role_permissions SET allowed=1 WHERE role_id=81 AND permission_id=2"],
    ["DELETE FROM staff_role_assignments WHERE staff_id=7","INSERT INTO staff_role_assignments VALUES(7,81)"],
    ["INSERT INTO hrm_staff_permission_overrides VALUES(7,1,0)","DELETE FROM hrm_staff_permission_overrides WHERE staff_id=7"]
  ]){
    beforeRun=()=>db.exec(revoke);
    assert.equal(await claim(adapter,7,batch,[child]),"conflict",revoke);
    beforeRun=()=>{};
    assert.equal(db.prepare("SELECT COUNT(*) n FROM system_logs").get().n,0);
    db.exec(restore);
  }
  parentGuard=authoritativeGuard;
  for(const revoke of sessionRevocations){
    beforeRun=()=>db.exec(revoke);
    assert.equal(await claim(adapter,7,batch,[child]),"conflict",revoke);
    beforeRun=()=>{};
    assert.equal(db.prepare("SELECT COUNT(*) n FROM system_logs").get().n,0);
    resetSession();
  }
  assert.equal(await claim(adapter,7,batch,[child]),"claimed");
  parentGuard=legacyGuard;
  assert.equal(await claim(adapter,7,batch,[other]),"conflict");
  assert.equal(await claim(adapter,8,batch,[other]),"conflict");
  const legacyBatch=make(2),legacyChild=await exports.child(legacyBatch,11);
  db.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms',?,7)").run(JSON.stringify({request_id:legacyChild.toUpperCase(),status:"accepted"}));
  assert.equal(await claim(adapter,7,legacyBatch,[legacyChild,await exports.child(legacyBatch,12)]),"conflict");
  // Batch and child IDs share the existing durable receipt namespace. A
  // historical individual ID cannot be reused as a batch, and an existing
  // batch ID cannot be reused as a new child. No provider calls are involved.
  const historicalIndividual=make(40);
  db.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms',?,7)").run(JSON.stringify({request_id:historicalIndividual.toUpperCase(),status:"accepted"}));
  assert.equal(await claim(adapter,7,historicalIndividual,[other]),"conflict");
  assert.equal(await claim(adapter,7,make(41),[batch]),"conflict");
  assert.equal(await claim(adapter,7,make(42),[make(42)]),"unknown");
  // A reserved but not yet dispatched child blocks any other batch or direct
  // request, even from the same staff member. The internal batch argument is
  // not derived from the HTTP body.
  assert.equal(await claim(adapter,7,child,[other]),"conflict");
  assert.equal(await claim(adapter,8,make(43),[child]),"conflict");
  const childGuard=route.split("\n").find(line=>line.includes("AND NOT EXISTS(SELECT 1 FROM system_logs reserved")&&line.includes("lower(child.value)=?"));
  assert.ok(childGuard);
  const eligible=db.prepare("SELECT 1 AS allowed WHERE 1=1 "+childGuard.trim());
  assert.equal(eligible.get(child,null,7,null),undefined);
  assert.equal(eligible.get(child,batch,8,batch),undefined);
  assert.equal(eligible.get(child,make(43),7,make(43)),undefined);
  assert.equal(eligible.get(child,batch,7,batch).allowed,1);
  assert.equal(eligible.get(other,null,7,null).allowed,1);
  db.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms-bulk',?,7)").run("malformed");
  assert.equal(eligible.get(other,null,7,null).allowed,1);
  db.prepare("DELETE FROM system_logs WHERE message='malformed'").run(); // synthetic fixture only
  assert.ok(route.includes("selected,review,batchId);"));
  db.exec("UPDATE settings SET value='0' WHERE key='sms_module_enabled'");
  assert.equal(await claim(adapter,7,make(3),[other]),"conflict");
  db.exec("UPDATE settings SET value='1' WHERE key='sms_module_enabled'");
  assert.equal(await claim(adapter,7,make(3),[other,other]),"unknown");
  assert.equal(await claim(adapter,0,make(3),[other]),"unknown");
  envelope={success:false,meta:{changes:1,last_row_id:99}};
  assert.equal(await claim(adapter,7,make(4),[other]),"unknown");
  envelope=null;
  assert.equal(await claim(adapter,7,make(4),[other]),"conflict","Ambiguous committed receipt must block replay");
  for(let n=5;n<=32;n++)assert.equal(await claim(adapter,7,make(n),[make(n+100)]),"claimed");
  assert.equal(await claim(adapter,7,make(33),[make(133)]),"conflict");
  const rows=db.prepare("SELECT message FROM system_logs WHERE category='sms-bulk'").all();
  assert.equal(rows.length,30);
  assert.ok(rows.every(row=>Object.keys(JSON.parse(row.message)).sort().join(",")==="action,child_request_ids,recipient_count,request_id,status"));
  const bulk=route.slice(route.indexOf('if(mode==="bulk"){'),route.indexOf("async function sendIndividual"));
  assert.ok(bulk.indexOf("await claimCustomerSmsBatch")<bulk.indexOf("await sendIndividual"));
  assert.match(bulk,/if\(admission!=="claimed"\)/);
  assert.match(bulk,/current\.staffId!==actor\.staffId/);
  assert.ok(bulk.indexOf("await readListPolicyGuard(env.DB)")<bulk.indexOf("await authorized(input,id,true)"));
  assert.ok(bulk.includes("a.listPolicy?.stamp!==listPolicy.stamp"));
  assert.ok(bulk.includes("claimCustomerSmsBatch(env.DB,actor.staffId,batchId,[...childIds.values()],listPolicy,actor.role,sessionGuard)"));
  // Execute the actual individual claim, with and without the internal bulk
  // reservation, using the same canonical permission SQL as the parent.
  const claimStart=route.indexOf("    const claim=await a.db.prepare(",route.indexOf("async function sendIndividual"));
  const claimEnd=route.indexOf("    // An uncertain claim result",claimStart);
  assert.ok(claimStart>=0&&claimEnd>claimStart);
  const individualCode=ts.transpileModule(guard+"\nasync function run(a,id,audit,retention,requestPath,requestId,batchId,sessionGuard){"+route.slice(claimStart,claimEnd)+"return claim;}\nexports.run=run;",{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  assert.deepEqual(individualCode.diagnostics,[]);
  const individualFixture={};
  runInNewContext(individualCode.outputText,{exports:individualFixture});
  db.exec("ALTER TABLE system_logs ADD COLUMN entity_type TEXT; ALTER TABLE system_logs ADD COLUMN entity_id INTEGER; CREATE TABLE customers(id INTEGER PRIMARY KEY,archived_at TEXT,phone TEXT,mobile_number TEXT); INSERT INTO customers VALUES(11,NULL,'01700000001',NULL)");
  const requestPath="lower(json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.request_id'))";
  const individualActor={db:adapter,actor:{staffId:7,role:"operator"},scope:"",args:[],storedPhone:"01700000001",listPolicy:policy};
  const individualClaim=(requestId,batchId)=>individualFixture.run(individualActor,11,{request_id:requestId,status:"sending"},null,requestPath,requestId,batchId,authoritativeGuard);
  for(const [requestId,parentId] of [[make(999),undefined],[child,batch]]){
    const count=()=>db.prepare("SELECT COUNT(*) n FROM system_logs WHERE category='sms'").get().n;
    const initial=count();
    for(const [revoke,restore] of [
      ["UPDATE staff SET is_active=0 WHERE id=7","UPDATE staff SET is_active=1 WHERE id=7"],
      ["UPDATE hrm_staff_account_controls SET login_enabled=0 WHERE staff_id=7","UPDATE hrm_staff_account_controls SET login_enabled=1 WHERE staff_id=7"],
      ["UPDATE staff SET role='admin' WHERE id=7","UPDATE staff SET role='operator' WHERE id=7"],
      ["UPDATE roles SET is_active=0 WHERE id=81","UPDATE roles SET is_active=1 WHERE id=81"],
      ["UPDATE role_permissions SET allowed=0 WHERE role_id=81 AND permission_id=2","UPDATE role_permissions SET allowed=1 WHERE role_id=81 AND permission_id=2"],
      ["DELETE FROM staff_role_assignments WHERE staff_id=7","INSERT INTO staff_role_assignments VALUES(7,81)"],
      ["INSERT INTO hrm_staff_permission_overrides VALUES(7,1,0)","DELETE FROM hrm_staff_permission_overrides WHERE staff_id=7"]
    ]){
      beforeRun=()=>db.exec(revoke);
      assert.equal((await individualClaim(requestId,parentId)).meta.changes,0,revoke);
      beforeRun=()=>{};
      assert.equal(count(),initial);
      db.exec(restore);
    }
    for(const revoke of sessionRevocations){
      beforeRun=()=>db.exec(revoke);
      assert.equal((await individualClaim(requestId,parentId)).meta.changes,0,revoke);
      beforeRun=()=>{};
      assert.equal(count(),initial);
      resetSession();
    }
    assert.equal((await individualClaim(requestId,parentId)).meta.changes,1);
    assert.equal(count(),initial+1);
    assert.equal((await individualClaim(requestId,parentId)).meta.changes,0);
  }
  console.log("PASS: parent, individual and admitted bulk child SMS reject revoked, expired, wrong-tenant, wrong-digest, wrong-staff, missing and account-revoked D1 sessions atomically; no provider traffic.");
  console.log("PASS: individual and admitted bulk child SMS atomic staff account, role and permission checks; no provider traffic.");
  db.close();
  console.log("PASS: durable bulk one-shot admission, legacy overlap, OFF, quota, ambiguous receipt and replay checks; no provider traffic.");
}


// Candidate scheduled custom SMS storage remains held: no provider call,
// no invoice queue reuse, and no claim that a background dispatcher exists.
{
  const fixture=new DatabaseSync(":memory:");
  fixture.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT);
    CREATE TABLE staff(id INTEGER PRIMARY KEY,is_active INTEGER,role TEXT NOT NULL);
    CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER,revoked_after_ms INTEGER);
    CREATE TABLE customers(id INTEGER PRIMARY KEY,phone TEXT,mobile_number TEXT,archived_at TEXT,package_id INTEGER,mikrotik_router_id INTEGER);
    CREATE TABLE packages(id INTEGER PRIMARY KEY,mikrotik_router_id INTEGER);
    CREATE TABLE erp_mikrotik_routers(id INTEGER PRIMARY KEY,is_active INTEGER,branch_id INTEGER,pop_id INTEGER);
    CREATE TABLE customer_network_devices(customer_id INTEGER,router_id INTEGER,status TEXT);
    CREATE TABLE enterprise_staff_scopes(staff_id INTEGER,branch_id INTEGER,pop_id INTEGER);
    CREATE TABLE permissions(id INTEGER PRIMARY KEY,permission_key TEXT UNIQUE NOT NULL);
    CREATE TABLE roles(id INTEGER PRIMARY KEY,is_active INTEGER NOT NULL);
    CREATE TABLE staff_role_assignments(staff_id INTEGER,role_id INTEGER,PRIMARY KEY(staff_id,role_id));
    CREATE TABLE role_permissions(role_id INTEGER,permission_id INTEGER,allowed INTEGER,PRIMARY KEY(role_id,permission_id));
    CREATE TABLE hrm_staff_permission_overrides(staff_id INTEGER,permission_id INTEGER,allowed INTEGER,PRIMARY KEY(staff_id,permission_id));
    INSERT INTO permissions VALUES(1,'customers.view'),(2,'billing.create_invoice'),(3,'*');
    INSERT INTO roles VALUES(81,1);
    INSERT INTO staff_role_assignments VALUES(7,81);
    INSERT INTO role_permissions VALUES(81,1,1),(81,2,1);
    INSERT INTO erp_mikrotik_routers VALUES(41,1,51,61),(42,1,52,62);
    INSERT INTO enterprise_staff_scopes VALUES(7,51,61);
    CREATE TABLE customer_notification_consent(customer_id INTEGER PRIMARY KEY,sms_opt_in INTEGER);
    INSERT INTO customer_notification_consent VALUES(11,1),(12,1);
    CREATE TABLE system_logs(category TEXT,message TEXT);
    INSERT INTO settings VALUES('sms_module_enabled','1');
    INSERT INTO staff VALUES(7,1,'admin'),(8,1,'admin');
    INSERT INTO customers VALUES(11,'01700000000',NULL,NULL,NULL,41),(12,'01900000000',NULL,NULL,NULL,42);`);
  const migration=read("migrations/2026-12-08-scheduled-custom-sms.sql");
  fixture.exec(migration);fixture.exec(migration);
  fixture.exec(read("migrations/2026-12-11-scheduled-sms-reservation-age.sql"));
  const merchant=load("app/lib/payment-merchant-vault.server.ts",{crypto,TextEncoder,TextDecoder,btoa,atob});
  let reservationClock=null,dispatchFixture=null,dispatchCalls=0;
  const vault=load("app/lib/sms-vault.server.ts",{crypto,TextEncoder,Headers,URLSearchParams,btoa,Date:class extends Date {
    static now(){return reservationClock??Date.now();}
  },require(name){
    if(name==="./sms")return shared;
    if(name==="./payment-merchant-vault.server")return merchant;
    if(name==="./auth.server")return load("app/lib/auth.server.ts");
    if(name==="./list-layout")return load("app/lib/list-layout.ts");
    if(name==="./list-layout.server")return load("app/lib/list-layout.server.ts",{require(dep){
      if(dep==="./auth.server")return load("app/lib/auth.server.ts");
      if(dep==="./list-layout")return load("app/lib/list-layout.ts");
      if(dep==="./customer-entry-storage")return load("app/lib/customer-entry-storage.ts");
      if(dep==="./customer-entry.server")return load("app/lib/customer-entry.server.ts",{require(child){
        if(child==="./customer-entry")return load("app/lib/customer-entry.ts");
        throw Error(child);
      }});
      throw Error(dep);
    }});
    throw Error(name);
  },fetch(...args){dispatchCalls++;if(!dispatchFixture)throw Error("Held SMS must not dispatch");return dispatchFixture(...args);}});
  let ambiguous=false,ambiguousRead=false,writes=0,beforeRun=()=>{};
  const DB={prepare(q){const stmt=fixture.prepare(q);return {async first(){return stmt.get()??null;},bind(...args){return {
    async first(){return stmt.get(...args)??null;},
    async all(){return {success:!ambiguousRead,results:stmt.all(...args)};},
    async run(){writes++;beforeRun();const meta=stmt.run(...args);return {success:!ambiguous,meta:{changes:Number(meta.changes)}};}
  };}};}};
  const env={DB,PAYMENT_POLICY_MODE:"owner_standalone",SMS_VAULT_ROOT_KEY:"ab".repeat(32)};
  const make=n=>"00000000-0000-4000-8000-"+String(n).padStart(12,"0");
  const input={requestId:make(1),staffId:7,customerId:11,phone:"8801700000000",storedPhone:"01700000000",message:"Private fixture",dueAtMs:Date.now()+3600000};
  const admit=(patch={},policy=env,authorize=async()=>true)=>vault.stageHeldCustomSms(policy,{...input,...patch},authorize);
  const n=()=>fixture.prepare("SELECT COUNT(*) AS n FROM scheduled_custom_sms").get().n;
  assert.equal(await admit({}, {...env,PAYMENT_POLICY_TENANT_ID:"another"}),"unavailable");
  assert.equal(await admit({}, {...env,SMS_VAULT_ROOT_KEY:"bad"}),"unavailable");
  for(const patch of [{dueAtMs:Date.now()},{dueAtMs:Date.now()+91*86400000},{phone:"01900000000"},{storedPhone:"01900000000"},{requestId:make(1)+"\n"},{provider:"unknown"},{message:""},{staffId:0}])
    assert.equal(await admit(patch),"conflict");
  assert.equal(writes,0);
  assert.equal(await admit({},env,async()=>false),"unavailable");
  // Both authorization decisions must be explicitly true, not merely truthy.
  for(const value of [1,"true",{},[]]){
    assert.equal(await admit({},env,async()=>value),"unavailable");
    let calls=0;
    assert.equal(await admit({},env,async()=>++calls===1?true:value),"unavailable");
    assert.equal(calls,2);
  }
  assert.equal(writes,0);
  assert.equal(n(),0);
  let checks=0;
  assert.equal(await admit({},env,async()=>++checks===1),"unavailable");
  // Tenant, root and DB changes inside either awaited authorization must
  // deny storage before any write or access to a replacement binding.
  let foreignReads=0;
  const foreignDB={prepare(){foreignReads++;throw Error("Foreign DB must not be accessed");}};
  for(const at of [1,2])for(const patch of [{DB:foreignDB},{PAYMENT_POLICY_TENANT_ID:"other"},{SMS_VAULT_ROOT_KEY:"cd".repeat(32)}]){
    const changing={...env};let calls=0;
    assert.equal(await admit({},changing,async()=>{if(++calls===at)Object.assign(changing,patch);return true;}),"unavailable");
  }
  assert.equal(foreignReads,0);
  assert.equal(writes,0);
  fixture.exec("INSERT INTO hrm_staff_account_controls VALUES(7,0,0)");
  assert.equal(await admit(),"conflict");
  fixture.exec("UPDATE hrm_staff_account_controls SET login_enabled=1");
  beforeRun=()=>fixture.prepare("UPDATE hrm_staff_account_controls SET revoked_after_ms=? WHERE staff_id=7").run(Date.now());
  assert.equal(await admit(),"conflict");
  beforeRun=()=>{};fixture.exec("DELETE FROM hrm_staff_account_controls");
  assert.equal(n(),0);
  fixture.exec("DELETE FROM customer_notification_consent WHERE customer_id=11");
  assert.equal(await admit(),"conflict");
  fixture.exec("INSERT INTO customer_notification_consent VALUES(11,0)");
  assert.equal(await admit(),"conflict");
  fixture.exec("UPDATE customer_notification_consent SET sms_opt_in=NULL WHERE customer_id=11");
  assert.equal(await admit(),"conflict");
  fixture.exec("UPDATE customer_notification_consent SET sms_opt_in=1 WHERE customer_id=11");
  beforeRun=()=>fixture.exec("UPDATE customer_notification_consent SET sms_opt_in=0 WHERE customer_id=11");
  assert.equal(await admit(),"conflict");
  beforeRun=()=>{};fixture.exec("UPDATE customer_notification_consent SET sms_opt_in=1 WHERE customer_id=11");
  assert.equal(n(),0);
  // Scope is checked atomically even if the external callback grants access.
  fixture.exec("UPDATE staff SET role='staff' WHERE id=7; UPDATE enterprise_staff_scopes SET branch_id=52 WHERE staff_id=7");
  assert.equal(await admit(),"conflict");
  fixture.exec("UPDATE enterprise_staff_scopes SET branch_id=51,pop_id=62 WHERE staff_id=7");
  assert.equal(await admit(),"conflict");
  fixture.exec("UPDATE enterprise_staff_scopes SET pop_id=61 WHERE staff_id=7");
  beforeRun=()=>fixture.exec("DELETE FROM enterprise_staff_scopes WHERE staff_id=7");
  assert.equal(await admit(),"conflict");
  beforeRun=()=>{};fixture.exec("INSERT INTO enterprise_staff_scopes VALUES(7,51,61)");
  assert.equal(await admit(),"held");
  fixture.exec("UPDATE staff SET role='admin' WHERE id=7");
  assert.equal(await admit({staffId:8,customerId:12,phone:"8801900000000",storedPhone:"01900000000"}),"conflict");
  const row=fixture.prepare("SELECT * FROM scheduled_custom_sms").get();
  assert.equal(row.status,"held");
  assert.ok(!JSON.stringify(row).includes(input.message)&&!JSON.stringify(row).includes(input.phone));
  const envelope={provider:"sms:scheduled_payload",branch_id:0,pop_id:null,environment:"held",account_name:JSON.stringify([row.tenant_id,row.request_id,row.customer_id,row.staff_id,row.due_at_ms,row.authorized_at_ms]),encrypted_credentials:row.encrypted_credentials,encryption_iv:row.encryption_iv};
  assert.equal((await merchant.decryptMerchant(envelope,env.SMS_VAULT_ROOT_KEY)).message,input.message);
  await assert.rejects(()=>merchant.decryptMerchant({...envelope,account_name:JSON.stringify(["other",row.request_id,row.customer_id,row.staff_id,row.due_at_ms,row.authorized_at_ms])},env.SMS_VAULT_ROOT_KEY));
  await assert.rejects(()=>merchant.decryptMerchant({...envelope,account_name:JSON.stringify([row.tenant_id,row.request_id,row.customer_id,row.staff_id,row.due_at_ms+1,row.authorized_at_ms])},env.SMS_VAULT_ROOT_KEY));
  checks=0;
  assert.equal(await admit({requestId:make(2)},env,async()=>{if(++checks===2)fixture.exec("UPDATE settings SET value='0'");return true;}),"conflict");
  fixture.exec("UPDATE settings SET value='1'");
  fixture.exec("UPDATE staff SET is_active=0 WHERE id=7");
  assert.equal(await admit({requestId:make(2)}),"conflict");
  fixture.exec("UPDATE staff SET is_active=1 WHERE id=7; UPDATE customers SET phone='01900000000' WHERE id=11");
  assert.equal(await admit({requestId:make(2)}),"conflict");
  fixture.exec("UPDATE customers SET phone='01700000000' WHERE id=11");
  fixture.prepare("INSERT INTO system_logs VALUES('sms',?)").run(JSON.stringify({request_id:make(2)}));
  assert.equal(await admit({requestId:make(2)}),"conflict");
  ambiguous=true;
  assert.equal(await admit({requestId:make(3)}),"unavailable");
  ambiguous=false;
  assert.equal(await admit({requestId:make(3)}),"conflict");
  assert.equal(n(),2);
  for(let i=4;i<32;i++)assert.equal(await admit({requestId:make(i)}),"held");
  assert.equal(n(),30);
  assert.equal(await admit({requestId:make(32)}),"conflict");
  assert.equal(fixture.prepare("SELECT COUNT(*) AS n FROM scheduled_custom_sms WHERE status<>'held'").get().n,0);
  assert.match(read("app/routes/api.sms-send.tsx"),/Scheduled custom SMS requires the durable background dispatcher/);
  // Apply the additive receipt migration to existing rows before review
  // so admission, reservation and recovery all require absent receipt evidence.
  const beforeReceiptMigration=fixture.prepare("SELECT * FROM scheduled_custom_sms ORDER BY tenant_id,request_id").all();
  fixture.exec(read("migrations/2026-12-11-scheduled-sms-receipt-fingerprint.sql"));
  const afterReceiptMigration=fixture.prepare("SELECT * FROM scheduled_custom_sms ORDER BY tenant_id,request_id").all();
  assert.equal(afterReceiptMigration.length,beforeReceiptMigration.length);
  for(const [i,row] of afterReceiptMigration.entries()){
    const {provider_receipt_fingerprint,...previous}=row;
    assert.equal(provider_receipt_fingerprint,null);
    assert.deepEqual(previous,{...beforeReceiptMigration[i]});
  }
  // Worker-side due review never claims, sends or exposes a payload through HTTP.
  const due=make(90), dueAt=Date.now()-1000, authorizedAt=dueAt-120000;
  const sealed=await merchant.encryptMerchant({phone:input.phone,message:input.message,provider:""},
    env.SMS_VAULT_ROOT_KEY,["sms:scheduled_payload",0,null,"held",JSON.stringify(["owner_standalone",due,11,7,dueAt,authorizedAt])]);
  fixture.prepare("INSERT INTO scheduled_custom_sms(tenant_id,request_id,customer_id,staff_id,due_at_ms,authorized_at_ms,encrypted_credentials,encryption_iv,status) VALUES(?,?,?,?,?,?,?,?,?)").run("owner_standalone",due,11,7,dueAt,authorizedAt,sealed.encrypted_credentials,sealed.encryption_iv,"held");
  const inspect=(policy=env,authorize=async()=>true,id=due)=>vault.reviewDueHeldCustomSms(policy,id,authorize);
  assert.equal(await inspect(env,async()=>true,make(1)),null);
  assert.equal(await inspect({...env,PAYMENT_POLICY_TENANT_ID:"other"}),null);
  assert.equal(await inspect({...env,SMS_VAULT_ROOT_KEY:"cd".repeat(32)}),null);
  assert.equal(await inspect(env,async()=>false),null);
  ambiguousRead=true;assert.equal(await inspect(),null);ambiguousRead=false;
  const beforeWrites=writes;
  const review=await inspect(env,async r=>r.staffId===7&&r.customerId===11);
  assert.equal(review.message,input.message);assert.equal(review.phone,input.phone);
  assert.equal(Object.isFrozen(review),true);
  for(const patch of [{DB:foreignDB},{PAYMENT_POLICY_TENANT_ID:"other"},{SMS_VAULT_ROOT_KEY:"cd".repeat(32)}]){
    const changing={...env};
    assert.equal(await inspect(changing,async()=>{Object.assign(changing,patch);return true;}),null);
  }
  assert.equal(foreignReads,0);
  assert.equal(writes,beforeWrites);
  for(const [change,restore] of [
    ["UPDATE settings SET value='0'","UPDATE settings SET value='1'"],
    ["UPDATE staff SET is_active=0 WHERE id=7","UPDATE staff SET is_active=1 WHERE id=7"],
    ["UPDATE customers SET phone='01900000000' WHERE id=11","UPDATE customers SET phone='01700000000' WHERE id=11"],
    ["UPDATE scheduled_custom_sms SET status='cancelled' WHERE request_id='"+due+"'","UPDATE scheduled_custom_sms SET status='held' WHERE request_id='"+due+"'"],
    ["UPDATE scheduled_custom_sms SET due_at_ms=due_at_ms-1 WHERE request_id='"+due+"'","UPDATE scheduled_custom_sms SET due_at_ms=due_at_ms+1 WHERE request_id='"+due+"'"]
  ]){
    assert.equal(await inspect(env,async()=>{fixture.exec(change);return true;}),null);
    fixture.exec(restore);
  }
  fixture.prepare("UPDATE scheduled_custom_sms SET authorized_at_ms=authorized_at_ms-1 WHERE request_id=?").run(due);
  assert.equal(await inspect(),null);
  assert.equal(writes,beforeWrites);
  assert.equal(fixture.prepare("SELECT status FROM scheduled_custom_sms WHERE request_id=?").get(due).status,"held");
  // Queue admission is dormant. A state change never submits a provider call.
  const seedDue=async (n,provider="")=>{
    const id=make(n),at=Date.now()-1000,authorized=at-120000;
    const payload=await merchant.encryptMerchant({phone:input.phone,message:input.message,provider},
      env.SMS_VAULT_ROOT_KEY,["sms:scheduled_payload",0,null,"held",JSON.stringify(["owner_standalone",id,11,7,at,authorized])]);
    fixture.prepare("INSERT INTO scheduled_custom_sms(tenant_id,request_id,customer_id,staff_id,due_at_ms,authorized_at_ms,encrypted_credentials,encryption_iv,status) VALUES(?,?,?,?,?,?,?,?,?)").run("owner_standalone",id,11,7,at,authorized,payload.encrypted_credentials,payload.encryption_iv,"held");
    return id;
  };
  const queue=(id,policy=env,authorize=async()=>true)=>vault.queueDueHeldCustomSms(policy,id,authorize);
  // A scheduled request ID is unique only within its tenant, not across tenants.
  const state=(id,tenant="owner_standalone")=>fixture.prepare("SELECT status FROM scheduled_custom_sms WHERE tenant_id=? AND request_id=?").get(tenant,id).status;
  // Absence is a separate assertion: never dereference a row that must not exist.
  const assertNoScheduledRow=(id,tenant="owner_standalone")=>assert.equal(fixture.prepare("SELECT 1 FROM scheduled_custom_sms WHERE tenant_id=? AND request_id=?").get(tenant,id),undefined);
  const ready=await seedDue(100);
  assert.equal(await queue(ready,{...env,PAYMENT_POLICY_TENANT_ID:"other"}),"not_eligible");
  assert.equal(await queue(ready,env,async()=>false),"not_eligible");
  assert.equal(await queue(ready),"queued");
  assert.equal(state(ready),"queued");
  assert.equal(await queue(ready),"not_eligible");
  const concurrent=await seedDue(101);
  const outcomes=await Promise.all([queue(concurrent),queue(concurrent)]);
  assert.deepEqual(outcomes.sort(),["not_eligible","queued"]);
  for(const [n,change,restore] of [
    [102,"UPDATE settings SET value='0'","UPDATE settings SET value='1'"],
    [103,"UPDATE staff SET is_active=0 WHERE id=7","UPDATE staff SET is_active=1 WHERE id=7"],
    [104,"UPDATE customers SET phone='01900000000' WHERE id=11","UPDATE customers SET phone='01700000000' WHERE id=11"],
    [105,"UPDATE customers SET archived_at='fixture' WHERE id=11","UPDATE customers SET archived_at=NULL WHERE id=11"]
  ]){
    const id=await seedDue(n);
    beforeRun=()=>fixture.exec(change);
    assert.equal(await queue(id),"not_eligible");
    assert.equal(state(id),"held");
    beforeRun=()=>{};fixture.exec(restore);
  }
  const cancelled=await seedDue(106);
  beforeRun=()=>fixture.prepare("UPDATE scheduled_custom_sms SET status='cancelled' WHERE request_id=?").run(cancelled);
  assert.equal(await queue(cancelled),"not_eligible");assert.equal(state(cancelled),"cancelled");
  const tampered=await seedDue(107);
  beforeRun=()=>fixture.prepare("UPDATE scheduled_custom_sms SET encryption_iv='tampered' WHERE request_id=?").run(tampered);
  assert.equal(await queue(tampered),"not_eligible");assert.equal(state(tampered),"held");
  const conflict=await seedDue(108);
  beforeRun=()=>fixture.prepare("INSERT INTO system_logs VALUES('sms-bulk',?)").run(JSON.stringify({request_id:conflict.toUpperCase()}));
  assert.equal(await queue(conflict),"not_eligible");assert.equal(state(conflict),"held");
  beforeRun=()=>{};
  // Existing immediate/bulk admission must block plaintext review before
  // the authorization callback, not merely the subsequent queue mutation.
  let duplicateReviewed=false;
  assert.equal(await inspect(env,async()=>{duplicateReviewed=true;return true;},conflict),null);
  assert.equal(duplicateReviewed,false);
  const conflictDuringReview=await seedDue(216);
  assert.equal(await inspect(env,async()=>{
    fixture.prepare("INSERT INTO system_logs VALUES('sms',?)").run(JSON.stringify({request_id:conflictDuringReview.toUpperCase()}));
    return true;
  },conflictDuringReview),null);
  assert.equal(await queue(conflictDuringReview),"not_eligible");
  assert.equal(state(conflictDuringReview),"held");
  const uncertain=await seedDue(109);
  ambiguous=true;
  assert.equal(await queue(uncertain),"unknown");
  ambiguous=false;
  assert.equal(state(uncertain),"queued");
  assert.equal(await queue(uncertain),"not_eligible");
  assert.equal(fixture.prepare("SELECT COUNT(*) AS n FROM scheduled_custom_sms WHERE status IN ('sending','accepted')").get().n,0);
  // Reservation independently rechecks a queued item. No provider I/O or payload return.
  const reserve=(id,policy=env,authorize=async()=>true)=>vault.reserveQueuedCustomSms(policy,id,authorize);
  const prepareQueued=async n=>{const id=await seedDue(n);assert.equal(await queue(id),"queued");return id;};
  const heldOnly=await seedDue(110);
  assert.equal(await reserve(heldOnly),"not_eligible");
  assert.equal(state(heldOnly),"held");
  const reservable=await prepareQueued(111);
  assert.equal(await reserve(reservable,{...env,PAYMENT_POLICY_TENANT_ID:"other"}),"not_eligible");
  assert.equal(await reserve(reservable,{...env,SMS_VAULT_ROOT_KEY:"cd".repeat(32)}),"not_eligible");
  assert.equal(await reserve(reservable,env,async()=>false),"not_eligible");
  assert.equal(state(reservable),"queued");
  assert.equal(await reserve(reservable,env,async r=>r.staffId===7&&r.customerId===11&&r.message===input.message),"reserved");
  assert.equal(state(reservable),"sending");
  assert.equal(await reserve(reservable),"not_eligible");
  assert.equal(await queue(reservable),"not_eligible");
  const parallel=await prepareQueued(112);
  assert.deepEqual((await Promise.all([reserve(parallel),reserve(parallel)])).sort(),["not_eligible","reserved"]);
  for(const [i,change,restore] of [
    [113,"UPDATE settings SET value='0'","UPDATE settings SET value='1'"],
    [114,"UPDATE staff SET is_active=0 WHERE id=7","UPDATE staff SET is_active=1 WHERE id=7"],
    [115,"UPDATE customers SET phone='01900000000' WHERE id=11","UPDATE customers SET phone='01700000000' WHERE id=11"],
    [116,"UPDATE customers SET archived_at='fixture' WHERE id=11","UPDATE customers SET archived_at=NULL WHERE id=11"]
  ]){
    const id=await prepareQueued(i);
    beforeRun=()=>fixture.exec(change);
    assert.equal(await reserve(id),"not_eligible");
    assert.equal(state(id),"queued");
    beforeRun=()=>{};fixture.exec(restore);
  }
  const stale=await prepareQueued(117);
  beforeRun=()=>fixture.prepare("UPDATE scheduled_custom_sms SET encryption_iv='changed' WHERE request_id=?").run(stale);
  assert.equal(await reserve(stale),"not_eligible");assert.equal(state(stale),"queued");
  beforeRun=()=>{};
  const lateReceipt=await prepareQueued(118);
  beforeRun=()=>fixture.prepare("INSERT INTO system_logs VALUES('sms',?)").run(JSON.stringify({request_id:lateReceipt.toUpperCase()}));
  assert.equal(await reserve(lateReceipt),"not_eligible");assert.equal(state(lateReceipt),"queued");
  beforeRun=()=>{};
  let duplicateReservationReviewed=false;
  assert.equal(await reserve(lateReceipt,env,async()=>{duplicateReservationReviewed=true;return true;}),"not_eligible");
  assert.equal(duplicateReservationReviewed,false);
  assert.equal(state(lateReceipt),"queued");
  const uncertainReservation=await prepareQueued(119);
  ambiguous=true;
  assert.equal(await reserve(uncertainReservation),"unknown");
  ambiguous=false;
  assert.equal(state(uncertainReservation),"sending");
  assert.equal(await reserve(uncertainReservation),"not_eligible");
  // A binding change during the atomic write makes the receipt uncertain,
  // even if the original database committed it. Never use the foreign DB.
  const changedReservation=await prepareQueued(120);
  const changingReservation={...env};
  beforeRun=()=>{changingReservation.DB=foreignDB;};
  assert.equal(await reserve(changedReservation,changingReservation),"unknown");
  beforeRun=()=>{};
  assert.equal(state(changedReservation),"sending");
  assert.equal(await reserve(changedReservation),"not_eligible");
  assert.equal(foreignReads,0);
  assert.equal(fixture.prepare("SELECT COUNT(*) AS n FROM scheduled_custom_sms WHERE status='accepted'").get().n,0);
  console.log("PASS: dormant queued SMS reservation, concurrent one-shot claims, late conflicts and uncertain receipt; no dispatch.");

  // Discovery returns only request IDs in bounded deterministic due order.
  // Oldest synthetic rows ensure ordering is independent of wall-clock timing.
  const insertDiscovery=(tenant,id,at,status)=>fixture.prepare("INSERT INTO scheduled_custom_sms(tenant_id,request_id,customer_id,staff_id,due_at_ms,authorized_at_ms,encrypted_credentials,encryption_iv,status) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(tenant,id,11,7,at,at-1,"fixture-only","fixture-only",status);
  insertDiscovery("owner_standalone",make(130),1001,"held");
  insertDiscovery("owner_standalone",make(129),1001,"held");
  insertDiscovery("owner_standalone",make(128),1002,"held");
  insertDiscovery("owner_standalone",make(131),1001,"queued");
  insertDiscovery("other",make(127),1000,"held");
  insertDiscovery("owner_standalone",make(132),1000,"sending");
  insertDiscovery("owner_standalone",make(133),1000,"accepted");
  insertDiscovery("owner_standalone",make(134),Date.now()+3600000,"held");
  const discover=(status="held",limit=2,policy=env)=>vault.discoverDueCustomSms(policy,status,limit);
  const discoveryWrites=writes;
  // The implementation is loaded in a separate node:vm realm. Verify the
  // array type first, then compare values/order in the test realm; null must fail.
  const heldDiscovery=await discover();
  assert.ok(Array.isArray(heldDiscovery));
  assert.deepEqual([...heldDiscovery],[make(129),make(130)]);
  const queuedDiscovery=await discover("queued",1);
  assert.ok(Array.isArray(queuedDiscovery));
  assert.deepEqual([...queuedDiscovery],[make(131)]);
  const batch=await discover("held",25);
  assert.ok(batch.length<=25&&!batch.includes(make(127))&&!batch.includes(make(132))&&!batch.includes(make(133))&&!batch.includes(make(134)));
  // A bounded scan must not repeatedly select rows already carrying receipt
  // or reservation evidence. Preserve those rows for review without writes.
  for(const [offset,status] of [[5000,"held"],[5100,"queued"]]){
    const blocked=[];
    for(let i=0;i<25;i++){
      const id=make(offset+i);
      const fingerprint=i%2===0?(offset+i).toString(16).padStart(64,"0"):null;
      const age=i%2===1?100:null;
      insertDiscovery("owner_standalone",id,900+i,status);
      fixture.prepare("UPDATE scheduled_custom_sms SET provider_receipt_fingerprint=?,reserved_at_ms=? WHERE tenant_id=? AND request_id=?").run(fingerprint,age,"owner_standalone",id);
      blocked.push({id,fingerprint,age});
    }
    const candidates=await discover(status,25);
    assert.ok(Array.isArray(candidates));
    assert.equal(candidates[0],make(status==="held"?129:131));
    assert.ok(blocked.every(({id})=>!candidates.includes(id)));
    for(const {id,fingerprint,age} of blocked){
      const row=fixture.prepare("SELECT status,provider_receipt_fingerprint,reserved_at_ms FROM scheduled_custom_sms WHERE tenant_id=? AND request_id=?").get("owner_standalone",id);
      assert.equal(row.status,status);
      assert.equal(row.provider_receipt_fingerprint,fingerprint);
      assert.equal(row.reserved_at_ms,age);
      // Remove only this synthetic fixture row, never a production row.
      fixture.prepare("DELETE FROM scheduled_custom_sms WHERE tenant_id=? AND request_id=?").run("owner_standalone",id);
    }
  }
  assert.equal(writes,discoveryWrites);
  console.log("PASS: bounded held/queued discovery excludes receipt/reservation evidence without starving valid rows or mutating the queue; no dispatch.");
  for(const limit of [0,26,1.5,NaN])assert.equal(await discover("held",limit),null);
  assert.equal(await discover("sending"),null);
  assert.equal(await discover("held",2,{...env,PAYMENT_POLICY_TENANT_ID:"other"}),null);
  assert.equal(await discover("held",2,{...env,SMS_VAULT_ROOT_KEY:"bad"}),null);
  const changingDiscovery={...env};let discoveryQueries=0;
  changingDiscovery.DB={prepare(q){discoveryQueries++;const bound=DB.prepare(q);return {bind(...args){const stmt=bound.bind(...args);return {...stmt,async first(){const result=await stmt.first();changingDiscovery.DB=foreignDB;return result;}};}};}};
  assert.equal(await discover("held",2,changingDiscovery),null);
  assert.equal(discoveryQueries,1);
  assert.equal(foreignReads,0);
  ambiguousRead=true;assert.equal(await discover(),null);ambiguousRead=false;
  fixture.exec("UPDATE settings SET value='0'");
  assert.equal(await discover(),null);
  fixture.exec("UPDATE settings SET value='1'");
  insertDiscovery("owner_standalone","malformed",999,"held");
  assert.equal(await discover(),null);
  assert.equal(writes,discoveryWrites);
  // Quarantine a known uncertain reservation even if the master switch is off.
  // No acceptance, requeue, provider call, or cross-tenant change is possible.
  const quarantine=(id,policy=env)=>vault.quarantineReservedCustomSms(policy,id);
  assert.equal(await quarantine(uncertainReservation,{...env,PAYMENT_POLICY_TENANT_ID:"other"}),"not_eligible");
  assert.equal(await quarantine(heldOnly),"not_eligible");
  assert.equal(await quarantine(make(133)),"not_eligible");
  fixture.exec("UPDATE settings SET value='0'");
  assert.equal(await quarantine(uncertainReservation),"recorded");
  assert.equal(state(uncertainReservation),"unknown");
  assert.equal(await quarantine(uncertainReservation),"not_eligible");
  fixture.exec("UPDATE settings SET value='1'");
  assert.equal(await reserve(uncertainReservation),"not_eligible");
  assert.equal(await queue(uncertainReservation),"not_eligible");
  ambiguous=true;
  assert.equal(await quarantine(parallel),"unknown");
  ambiguous=false;
  assert.equal(state(parallel),"unknown");
  assert.equal(await quarantine(parallel),"not_eligible");
  const changingQuarantine={...env};
  beforeRun=()=>{changingQuarantine.PAYMENT_POLICY_TENANT_ID="other";};
  assert.equal(await quarantine(changedReservation,changingQuarantine),"unknown");
  beforeRun=()=>{};
  assert.equal(state(changedReservation),"unknown");
  assert.equal(await quarantine(changedReservation),"not_eligible");
  assert.equal(foreignReads,0);
  assert.equal(state(make(133)),"accepted");
  console.log("PASS: dormant SMS original binding pinned across authorization, discovery and uncertain write receipts.");
  console.log("PASS: dormant indexed SMS discovery, tenant/status/limit/OFF checks and terminal uncertainty quarantine; no dispatch.");

  // Account controls also invalidate a previously authorized item, including
  // changes between the final read and atomic state transition.
  const disabledDue=await seedDue(201);
  fixture.exec("INSERT INTO hrm_staff_account_controls VALUES(7,0,0)");
  assert.equal(await inspect(env,async()=>true,disabledDue),null);
  assert.equal(await queue(disabledDue),"not_eligible");
  fixture.exec("UPDATE hrm_staff_account_controls SET login_enabled=1");
  const revokedAt=fixture.prepare("SELECT authorized_at_ms FROM scheduled_custom_sms WHERE request_id=?").get(disabledDue).authorized_at_ms;
  fixture.prepare("UPDATE hrm_staff_account_controls SET revoked_after_ms=?").run(revokedAt);
  assert.equal(await inspect(env,async()=>true,disabledDue),null);
  assert.equal(await queue(disabledDue),"not_eligible");
  fixture.prepare("UPDATE hrm_staff_account_controls SET revoked_after_ms=?").run(revokedAt-1);
  assert.ok(await inspect(env,async()=>true,disabledDue));
  beforeRun=()=>fixture.prepare("UPDATE hrm_staff_account_controls SET revoked_after_ms=?").run(revokedAt);
  assert.equal(await queue(disabledDue),"not_eligible");
  assert.equal(state(disabledDue),"held");
  beforeRun=()=>{};fixture.exec("DELETE FROM hrm_staff_account_controls");
  const disabledQueued=await prepareQueued(202);
  beforeRun=()=>fixture.exec("INSERT INTO hrm_staff_account_controls VALUES(7,0,0)");
  assert.equal(await reserve(disabledQueued),"not_eligible");
  assert.equal(state(disabledQueued),"queued");
  beforeRun=()=>{};
  assert.equal(await reserve(disabledQueued),"not_eligible");
  fixture.exec("UPDATE hrm_staff_account_controls SET login_enabled=1");
  const queuedAuth=fixture.prepare("SELECT authorized_at_ms FROM scheduled_custom_sms WHERE request_id=?").get(disabledQueued).authorized_at_ms;
  beforeRun=()=>fixture.prepare("UPDATE hrm_staff_account_controls SET revoked_after_ms=?").run(queuedAuth);
  assert.equal(await reserve(disabledQueued),"not_eligible");
  beforeRun=()=>{};
  assert.equal(await reserve(disabledQueued),"not_eligible");
  assert.equal(state(disabledQueued),"queued");
  fixture.exec("DELETE FROM hrm_staff_account_controls");
  console.log("PASS: dormant SMS login disable and revocation fence at admission, review, queue and reservation; no dispatch.");

  // Current consent is mandatory even if an authorization callback approves.
  const consentDue=await seedDue(203);
  fixture.exec("DELETE FROM customer_notification_consent WHERE customer_id=11");
  assert.equal(await inspect(env,async()=>true,consentDue),null);
  assert.equal(await queue(consentDue),"not_eligible");
  fixture.exec("INSERT INTO customer_notification_consent VALUES(11,0)");
  assert.equal(await inspect(env,async()=>true,consentDue),null);
  fixture.exec("UPDATE customer_notification_consent SET sms_opt_in=1 WHERE customer_id=11");
  assert.equal(await inspect(env,async()=>{fixture.exec("UPDATE customer_notification_consent SET sms_opt_in=0 WHERE customer_id=11");return true;},consentDue),null);
  fixture.exec("UPDATE customer_notification_consent SET sms_opt_in=1 WHERE customer_id=11");
  beforeRun=()=>fixture.exec("DELETE FROM customer_notification_consent WHERE customer_id=11");
  assert.equal(await queue(consentDue),"not_eligible");
  assert.equal(state(consentDue),"held");
  beforeRun=()=>{};fixture.exec("INSERT INTO customer_notification_consent VALUES(11,1)");
  const consentQueued=await prepareQueued(204);
  beforeRun=()=>fixture.exec("UPDATE customer_notification_consent SET sms_opt_in=0 WHERE customer_id=11");
  assert.equal(await reserve(consentQueued),"not_eligible");
  assert.equal(state(consentQueued),"queued");
  beforeRun=()=>{};
  assert.equal(await reserve(consentQueued),"not_eligible");
  fixture.exec("UPDATE customer_notification_consent SET sms_opt_in=1 WHERE customer_id=11");
  fixture.exec("ALTER TABLE customer_notification_consent RENAME TO missing_consent_fixture");
  assert.equal(await inspect(env,async()=>true,consentDue),null);
  assert.equal(await reserve(consentQueued),"not_eligible");
  assert.equal(await admit({requestId:make(205)}),"unavailable");
  fixture.exec("ALTER TABLE missing_consent_fixture RENAME TO customer_notification_consent");
  assert.equal(state(consentDue),"held");
  assert.equal(state(consentQueued),"queued");
  console.log("PASS: dormant scheduled SMS requires canonical opt-in at admission, review and both atomic transitions; missing consent schema fails closed.");
  // A scheduled item must not retain access after a Branch/POP move,
  // role downgrade, scope revocation or conflicting router mapping.
  fixture.exec("UPDATE staff SET role='staff' WHERE id=7");
  const scopedDue=await seedDue(206);
  assert.ok(await inspect(env,async()=>true,scopedDue));
  for(const [change,restore] of [
    ["UPDATE enterprise_staff_scopes SET branch_id=52 WHERE staff_id=7","UPDATE enterprise_staff_scopes SET branch_id=51 WHERE staff_id=7"],
    ["UPDATE enterprise_staff_scopes SET pop_id=62 WHERE staff_id=7","UPDATE enterprise_staff_scopes SET pop_id=61 WHERE staff_id=7"],
    ["UPDATE erp_mikrotik_routers SET is_active=0 WHERE id=41","UPDATE erp_mikrotik_routers SET is_active=1 WHERE id=41"],
    ["INSERT INTO customer_network_devices VALUES(11,42,'active')","DELETE FROM customer_network_devices WHERE customer_id=11"]
  ]){
    assert.equal(await inspect(env,async()=>{fixture.exec(change);return true;},scopedDue),null);
    assert.equal(await queue(scopedDue),"not_eligible");
    fixture.exec(restore);
  }
  beforeRun=()=>fixture.exec("DELETE FROM enterprise_staff_scopes WHERE staff_id=7");
  assert.equal(await queue(scopedDue),"not_eligible");
  assert.equal(state(scopedDue),"held");
  beforeRun=()=>{};fixture.exec("INSERT INTO enterprise_staff_scopes VALUES(7,51,61)");
  const scopedQueued=await prepareQueued(207);
  beforeRun=()=>fixture.exec("UPDATE enterprise_staff_scopes SET pop_id=62 WHERE staff_id=7");
  assert.equal(await reserve(scopedQueued),"not_eligible");
  assert.equal(state(scopedQueued),"queued");
  beforeRun=()=>{};fixture.exec("UPDATE enterprise_staff_scopes SET pop_id=61 WHERE staff_id=7");
  // An admin exemption is based on the current database role, not a
  // previously granted callback or admission-time privilege.
  fixture.exec("UPDATE staff SET role='admin' WHERE id=7; DELETE FROM enterprise_staff_scopes WHERE staff_id=7");
  const demoted=await prepareQueued(208);
  beforeRun=()=>fixture.exec("UPDATE staff SET role='staff' WHERE id=7");
  assert.equal(await reserve(demoted),"not_eligible");
  assert.equal(state(demoted),"queued");
  beforeRun=()=>{};
  fixture.exec("INSERT INTO enterprise_staff_scopes VALUES(7,51,61)");
  assert.equal(await reserve(scopedQueued),"reserved");
  fixture.exec("ALTER TABLE enterprise_staff_scopes RENAME TO missing_scope_fixture");
  assert.equal(await inspect(env,async()=>true,scopedDue),null);
  assert.equal(await reserve(demoted),"not_eligible");
  fixture.exec("ALTER TABLE missing_scope_fixture RENAME TO enterprise_staff_scopes");
  console.log("PASS: dormant scheduled SMS canonical Branch/POP scope, active mapping, role downgrade and atomic revocation checks; no dispatch.");
  // A role transition must invalidate the reviewed authorization even when
  // the actor retains a valid Branch/POP assignment under both roles.
  fixture.exec("UPDATE staff SET role='staff' WHERE id=7");
  const roleChangedDue=await seedDue(209);
  assert.ok(await inspect(env,async()=>true,roleChangedDue));
  assert.equal(await inspect(env,async()=>{fixture.exec("UPDATE staff SET role='admin' WHERE id=7");return true;},roleChangedDue),null);
  fixture.exec("UPDATE staff SET role='staff' WHERE id=7");
  beforeRun=()=>fixture.exec("UPDATE staff SET role='admin' WHERE id=7");
  assert.equal(await queue(roleChangedDue),"not_eligible");
  assert.equal(state(roleChangedDue),"held");
  beforeRun=()=>{};
  const roleChangedQueued=await prepareQueued(210);
  beforeRun=()=>fixture.exec("UPDATE staff SET role='staff' WHERE id=7");
  assert.equal(await reserve(roleChangedQueued),"not_eligible");
  assert.equal(state(roleChangedQueued),"queued");
  beforeRun=()=>{};
  assert.ok(await inspect(env,async()=>true,roleChangedDue));
  assert.equal(await reserve(roleChangedQueued),"reserved");
  console.log("PASS: dormant SMS rejects role changes during review and both atomic transitions, even with valid Branch/POP scope; no dispatch.");
  // Independently compare base grants against the canonical interactive
  // permission resolver, including role lifecycle, wildcard and overrides.
  const auth=load("app/lib/auth.server.ts");
  fixture.exec("UPDATE staff SET role='staff' WHERE id=7");
  const permissionDue=await seedDue(211);
  const canonicalAllows=async()=>{
    const permissions=await auth.currentStaffPermissions(DB,7,"staff");
    const actor={staffId:7,role:"staff",name:"Fixture",email:"",permissions};
    return auth.hasPermission(actor,"customers.view")&&auth.hasPermission(actor,"billing.create_invoice");
  };
  const rightsCases=[
    ["UPDATE role_permissions SET allowed=0 WHERE role_id=81 AND permission_id=1","UPDATE role_permissions SET allowed=1 WHERE role_id=81 AND permission_id=1"],
    ["UPDATE roles SET is_active=0 WHERE id=81","UPDATE roles SET is_active=1 WHERE id=81"],
    ["DELETE FROM staff_role_assignments WHERE staff_id=7 AND role_id=81","INSERT INTO staff_role_assignments VALUES(7,81)"],
    ["INSERT INTO hrm_staff_permission_overrides VALUES(7,2,0)","DELETE FROM hrm_staff_permission_overrides WHERE staff_id=7 AND permission_id=2"]
  ];
  assert.equal(await canonicalAllows(),true);
  assert.ok(await inspect(env,async()=>true,permissionDue));
  for(const [deny,restore] of rightsCases){
    fixture.exec(deny);
    assert.equal(await canonicalAllows(),false);
    assert.equal(await inspect(env,async()=>true,permissionDue),null);
    assert.equal(await queue(permissionDue),"not_eligible");
    fixture.exec(restore);
    assert.equal(await canonicalAllows(),true);
    beforeRun=()=>fixture.exec(deny);
    assert.equal(await queue(permissionDue),"not_eligible");
    assert.equal(state(permissionDue),"held");
    beforeRun=()=>{};fixture.exec(restore);
  }
  assert.equal(await queue(permissionDue),"queued");
  beforeRun=()=>fixture.exec("UPDATE roles SET is_active=0 WHERE id=81");
  assert.equal(await reserve(permissionDue),"not_eligible");
  assert.equal(state(permissionDue),"queued");
  beforeRun=()=>{};
  // An explicit allow is effective without the disabled assigned role.
  fixture.exec("INSERT INTO hrm_staff_permission_overrides VALUES(7,1,1),(7,2,1)");
  assert.equal(await canonicalAllows(),true);
  assert.equal(await reserve(permissionDue),"reserved");
  fixture.exec("DELETE FROM hrm_staff_permission_overrides; UPDATE roles SET is_active=1 WHERE id=81; UPDATE role_permissions SET allowed=0 WHERE role_id=81; INSERT INTO role_permissions VALUES(81,3,1)");
  const wildcardDue=await seedDue(212);
  assert.equal(await canonicalAllows(),true);
  assert.ok(await inspect(env,async()=>true,wildcardDue));
  fixture.exec("INSERT INTO hrm_staff_permission_overrides VALUES(7,3,0)");
  assert.equal(await canonicalAllows(),false);
  assert.equal(await inspect(env,async()=>true,wildcardDue),null);
  fixture.exec("DELETE FROM hrm_staff_permission_overrides; DELETE FROM role_permissions WHERE permission_id=3; UPDATE role_permissions SET allowed=1 WHERE role_id=81");
  // Reset only synthetic held rows to exercise admission below its quota.
  fixture.exec("DELETE FROM scheduled_custom_sms WHERE request_id<'00000000-0000-4000-8000-000000000090'");
  const deniedAdmission=make(213);
  beforeRun=()=>fixture.exec("UPDATE role_permissions SET allowed=0 WHERE role_id=81 AND permission_id=2");
  assert.equal(await admit({requestId:deniedAdmission}),"conflict");
  assert.equal(fixture.prepare("SELECT status FROM scheduled_custom_sms WHERE request_id=?").get(deniedAdmission),undefined);
  beforeRun=()=>{};fixture.exec("UPDATE role_permissions SET allowed=1 WHERE role_id=81 AND permission_id=2");
  // Missing lifecycle or override schema must fail closed, not grant legacy access.
  fixture.exec("ALTER TABLE hrm_staff_permission_overrides RENAME TO missing_permission_fixture");
  assert.equal(await inspect(env,async()=>true,wildcardDue),null);
  assert.equal(await admit({requestId:deniedAdmission}),"unavailable");
  fixture.exec("ALTER TABLE missing_permission_fixture RENAME TO hrm_staff_permission_overrides");
  assert.equal(await admit({requestId:deniedAdmission}),"held");
  console.log("PASS: dormant SMS atomic base RBAC, active role lifecycle, grants/overrides and wildcard; canonical resolver comparison; no dispatch.");
  // The canonical list-policy snapshot must survive through the actual SQL
  // write, not only through the trusted permission callback. No live sends.
  const policyKey="staff_list_layout_v1:clients";
  const editPolicy=()=>fixture.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)").run(policyKey,"changed policy fixture");
  const clearPolicy=()=>fixture.prepare("DELETE FROM settings WHERE key=?").run(policyKey);
  const policyDue=await seedDue(214);
  assert.equal(await inspect(env,async()=>{editPolicy();return true;},policyDue),null);
  clearPolicy();
  beforeRun=editPolicy;
  assert.equal(await queue(policyDue),"not_eligible");
  assert.equal(state(policyDue),"held");
  beforeRun=()=>{};clearPolicy();
  assert.equal(await queue(policyDue),"queued");
  beforeRun=editPolicy;
  assert.equal(await reserve(policyDue),"not_eligible");
  assert.equal(state(policyDue),"queued");
  beforeRun=()=>{};clearPolicy();
  assert.equal(await reserve(policyDue),"reserved");
  beforeRun=editPolicy;
  const policyAdmission=make(215);
  assert.equal(await admit({requestId:policyAdmission}),"conflict");
  assert.equal(stateForPolicyAdmission(),undefined);
  function stateForPolicyAdmission(){return fixture.prepare("SELECT status FROM scheduled_custom_sms WHERE request_id=?").get(policyAdmission);}
  beforeRun=()=>{};clearPolicy();
  assert.equal(await admit({requestId:policyAdmission}),"held");
  console.log("PASS: canonical list-policy publication snapshot guards held admission, due review, queue and reservation; no dispatch.");
  // A bulk parent can reserve a child without an individual receipt. Check
  // all dormant admission/review/CAS boundaries against the reserved child.
  const reservedChild="abcdef01-0000-4000-8000-000000000221";
  const recordChild=id=>fixture.prepare("INSERT INTO system_logs VALUES('sms-bulk',?)").run(JSON.stringify({request_id:make(999),child_request_ids:[id]}));
  const removeChild=id=>fixture.prepare("DELETE FROM system_logs WHERE category='sms-bulk' AND message=?").run(JSON.stringify({request_id:make(999),child_request_ids:[id]}));
  // Staff 8 has a separate admission quota in this isolated fixture.
  recordChild(reservedChild.toUpperCase());
  assert.equal(await admit({staffId:8,requestId:reservedChild}),"conflict");
  assert.equal(fixture.prepare("SELECT request_id FROM scheduled_custom_sms WHERE request_id=?").get(reservedChild),undefined);
  removeChild(reservedChild.toUpperCase());
  beforeRun=()=>recordChild(reservedChild);
  assert.equal(await admit({staffId:8,requestId:reservedChild}),"conflict");
  beforeRun=()=>{};removeChild(reservedChild);
  assert.equal(await admit({staffId:8,requestId:reservedChild}),"held");
  const childDue=await seedDue(222);
  recordChild(childDue);
  let childReviewed=false;
  assert.equal(await inspect(env,async()=>{childReviewed=true;return true;},childDue),null);
  assert.equal(childReviewed,false);
  assert.equal(await queue(childDue),"not_eligible");
  removeChild(childDue);
  assert.equal(await inspect(env,async()=>{recordChild(childDue);return true;},childDue),null);
  removeChild(childDue);
  beforeRun=()=>recordChild(childDue);
  assert.equal(await queue(childDue),"not_eligible");
  assert.equal(state(childDue),"held");
  beforeRun=()=>{};removeChild(childDue);
  assert.equal(await queue(childDue),"queued");
  recordChild(childDue);
  childReviewed=false;
  assert.equal(await reserve(childDue,env,async()=>{childReviewed=true;return true;}),"not_eligible");
  assert.equal(childReviewed,false);
  removeChild(childDue);
  beforeRun=()=>recordChild(childDue);
  assert.equal(await reserve(childDue),"not_eligible");
  assert.equal(state(childDue),"queued");
  beforeRun=()=>{};removeChild(childDue);
  // Unrelated and malformed historical audit messages do not reserve this ID.
  recordChild(make(223));
  fixture.exec("INSERT INTO system_logs VALUES('sms-bulk','not json')");
  assert.equal(await reserve(childDue),"reserved");
  console.log("PASS: dormant scheduled SMS rejects bulk child reservations at admission, review, queue and sending reservation; no dispatch.");
  // Imported case aliases are ambiguous even when they are terminal or
  // belong to a different staff member. Tenant boundaries remain independent.
  const aliasAdmission="abcdef02-0000-4000-8000-000000000224";
  const aliasDue="abcdef03-0000-4000-8000-000000000225";
  const insertAlias=(tenant,id)=>fixture.prepare("INSERT INTO scheduled_custom_sms(tenant_id,request_id,customer_id,staff_id,due_at_ms,authorized_at_ms,encrypted_credentials,encryption_iv,status) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(tenant,id.toUpperCase(),11,8,Date.now()+3600000,Date.now(),"fixture-only","fixture-only","unknown");
  const removeAlias=(tenant,id)=>fixture.prepare("DELETE FROM scheduled_custom_sms WHERE tenant_id=? AND request_id=?").run(tenant,id.toUpperCase());
  insertAlias("other",aliasAdmission);
  insertAlias("owner_standalone",aliasAdmission);
  assert.equal(await admit({staffId:8,requestId:aliasAdmission}),"conflict");
  removeAlias("owner_standalone",aliasAdmission);
  beforeRun=()=>insertAlias("owner_standalone",aliasAdmission);
  assert.equal(await admit({staffId:8,requestId:aliasAdmission}),"conflict");
  beforeRun=()=>{};removeAlias("owner_standalone",aliasAdmission);
  assert.equal(await admit({staffId:8,requestId:aliasAdmission}),"held");
  const aliasAt=Date.now()-1000,aliasAuthorized=aliasAt-120000;
  const aliasPayload=await merchant.encryptMerchant({phone:input.phone,message:input.message,provider:""},
    env.SMS_VAULT_ROOT_KEY,["sms:scheduled_payload",0,null,"held",JSON.stringify(["owner_standalone",aliasDue,11,7,aliasAt,aliasAuthorized])]);
  fixture.prepare("INSERT INTO scheduled_custom_sms(tenant_id,request_id,customer_id,staff_id,due_at_ms,authorized_at_ms,encrypted_credentials,encryption_iv,status) VALUES(?,?,?,?,?,?,?,?,?)").run("owner_standalone",aliasDue,11,7,aliasAt,aliasAuthorized,aliasPayload.encrypted_credentials,aliasPayload.encryption_iv,"held");
  insertAlias("other",aliasDue);
  assert.ok(await inspect(env,async()=>true,aliasDue));
  insertAlias("owner_standalone",aliasDue);
  assert.equal(await inspect(env,async()=>true,aliasDue),null);
  assert.equal(await queue(aliasDue),"not_eligible");
  removeAlias("owner_standalone",aliasDue);
  assert.equal(await inspect(env,async()=>{insertAlias("owner_standalone",aliasDue);return true;},aliasDue),null);
  removeAlias("owner_standalone",aliasDue);
  beforeRun=()=>insertAlias("owner_standalone",aliasDue);
  assert.equal(await queue(aliasDue),"not_eligible");
  assert.equal(state(aliasDue),"held");
  beforeRun=()=>{};removeAlias("owner_standalone",aliasDue);
  assert.equal(await queue(aliasDue),"queued");
  beforeRun=()=>insertAlias("owner_standalone",aliasDue);
  assert.equal(await reserve(aliasDue),"not_eligible");
  assert.equal(state(aliasDue),"queued");
  beforeRun=()=>{};removeAlias("owner_standalone",aliasDue);
  assert.equal(await reserve(aliasDue),"reserved");
  console.log("PASS: dormant scheduled SMS case-alias admission, review, atomic queue/reservation and tenant separation; no dispatch.");
  // Exercise the bounded dormant batch using only fresh synthetic fixture rows.
  // It must never start provider I/O or advance a queued item into sending.
  fixture.exec("DELETE FROM scheduled_custom_sms");
  const batchFirst=await seedDue(230),batchSecond=await seedDue(231),batchThird=await seedDue(232);
  let batchReviews=0;
  const batchAdmission=(limit,authorize=async()=>true,policy=env)=>vault.admitDueCustomSmsBatch(policy,limit,authorize);
  const receipt=await batchAdmission(2,async r=>{batchReviews++;return r.requestId===batchFirst;});
  assert.equal(receipt.status,"complete");assert.equal(receipt.queued,1);assert.equal(receipt.notEligible,1);
  assert.equal(batchReviews,2);
  assert.equal(state(batchFirst),"queued");assert.equal(state(batchSecond),"held");assert.equal(state(batchThird),"held");
  assert.equal((await batchAdmission(0)).status,"unavailable");
  assert.equal((await batchAdmission(2,null)).status,"unavailable");
  fixture.exec("UPDATE settings SET value='0'");
  assert.equal((await batchAdmission(2)).status,"unavailable");
  fixture.exec("UPDATE settings SET value='1'");
  const changingBatch={...env};
  const changedBatch=await batchAdmission(2,async()=>{changingBatch.DB=foreignDB;return true;},changingBatch);
  assert.equal(changedBatch.status,"unavailable");assert.equal(changedBatch.queued,0);
  assert.equal(state(batchSecond),"held");assert.equal(state(batchThird),"held");assert.equal(foreignReads,0);
  ambiguous=true;
  const uncertainBatch=await batchAdmission(2);
  ambiguous=false;
  assert.equal(uncertainBatch.status,"unknown");assert.equal(uncertainBatch.queued,0);
  assert.equal(state(batchSecond),"queued");assert.equal(state(batchThird),"held");
  const finalBatch=await batchAdmission(2);
  assert.equal(finalBatch.status,"complete");assert.equal(finalBatch.queued,1);
  assert.equal(state(batchThird),"queued");
  assert.equal(fixture.prepare("SELECT count(*) AS n FROM scheduled_custom_sms WHERE status<>'queued'").get().n,0);
  console.log("PASS: dormant bounded batch admission, per-item authorization, switch/binding fence and stop on uncertain receipt; no dispatch.");
  // A bounded page of denied rows must not prevent a later eligible row
  // from being admitted on the next page. Denial is not a terminal state.
  fixture.exec("DELETE FROM scheduled_custom_sms");
  const deniedA=await seedDue(240),deniedB=await seedDue(241),later=await seedDue(242);
  const deniedPage=await vault.admitDueCustomSmsBatch(env,2,async()=>false);
  assert.equal(deniedPage.status,"complete");assert.equal(deniedPage.notEligible,2);
  assert.equal(deniedPage.queued,0);assert.equal(deniedPage.nextCursor.requestId,deniedB);
  // A mutable continuation must be snapshotted before the asynchronous
  // persisted master-switch read, including rejection of invalid input.
  for(const [start,patch,expected] of [
    [{...deniedPage.nextCursor},{dueAtMs:0},[later]],
    [{...deniedPage.nextCursor},{dueAtMs:1},[later]],
    [{...deniedPage.nextCursor},{dueAtMs:Date.now(),requestId:later},[later]],
    [{...deniedPage.nextCursor,dueAtMs:0},{...deniedPage.nextCursor},null],
    [{...deniedPage.nextCursor},{},[later]],
  ]){
    const cursor={...start};
    let switchReads=0;const reviewed=[];
    const cursorDB={prepare(q){
      const stmt=DB.prepare(q);
      if(q!=="SELECT value FROM settings WHERE key=?")return stmt;
      return {...stmt,bind(...args){
        const bound=stmt.bind(...args);
        return {...bound,async first(){
          const result=await bound.first();
          if(++switchReads===1)Object.assign(cursor,patch);
          return result;
        }};
      }};
    }};
    const observed=await vault.admitDueCustomSmsBatch({...env,DB:cursorDB},2,
      async r=>{reviewed.push(r.requestId);return false;},cursor);
    assert.equal(observed.status,expected===null?"unavailable":"complete");
    assert.equal(observed.queued,0);
    assert.deepEqual(reviewed,expected??[]);
    if(expected===null)assert.equal(switchReads,0);
    assert.equal(state(deniedA),"held");assert.equal(state(deniedB),"held");assert.equal(state(later),"held");
  }
  const laterPage=await vault.admitDueCustomSmsBatch(env,2,async r=>r.requestId===later,deniedPage.nextCursor);
  assert.equal(laterPage.status,"complete");assert.equal(laterPage.queued,1);assert.equal(laterPage.nextCursor,null);
  assert.equal(state(deniedA),"held");assert.equal(state(deniedB),"held");assert.equal(state(later),"queued");
  const invalidPage=await vault.admitDueCustomSmsBatch(env,2,async()=>true,{dueAtMs:0,requestId:deniedB});
  assert.equal(invalidPage.status,"unavailable");assert.equal(invalidPage.nextCursor,null);
  ambiguous=true;
  const uncertainPage=await vault.admitDueCustomSmsBatch(env,2,async()=>true);
  ambiguous=false;
  assert.equal(uncertainPage.status,"unknown");assert.equal(uncertainPage.nextCursor,null);
  assert.equal(state(deniedA),"queued");assert.equal(state(deniedB),"held");
  console.log("PASS: dormant scheduled SMS keyset continuation skips denied page, preserves held rows and stops on uncertain receipt; no dispatch.");
  // Durable held-admission continuation: use the existing fixture and no provider.
  fixture.exec(read("migrations/2026-12-10-scheduled-sms-admission-cursor.sql"));
  fixture.exec(read("migrations/2026-12-10-scheduled-sms-admission-cursor.sql"));
  fixture.exec("DELETE FROM scheduled_custom_sms");
  const durableA=await seedDue(250),durableB=await seedDue(251),durableC=await seedDue(252);
  const persistent=(limit=2,authorize=async()=>false,policy=env)=>vault.admitDueCustomSmsPersisted(policy,limit,authorize);
  const storedCursor=()=>fixture.prepare("SELECT state_json FROM scheduled_custom_sms_admission_cursor WHERE tenant_id='owner_standalone'").get()?.state_json;
  assert.equal((await persistent()).status,"complete");
  assert.equal(JSON.parse(storedCursor()).cursor.requestId,durableB);
  assert.equal(state(durableA),"held");assert.equal(state(durableB),"held");
  assert.equal((await persistent(2,async r=>r.requestId===durableC)).status,"complete");
  assert.equal(state(durableC),"queued");assert.equal(JSON.parse(storedCursor()).cursor,null);
  const startRevision=storedCursor();
  fixture.exec("UPDATE settings SET value='0'");
  assert.equal((await persistent()).status,"unavailable");assert.equal(storedCursor(),startRevision);
  fixture.exec("UPDATE settings SET value='1'");
  ambiguousRead=true;
  assert.equal((await persistent()).status,"unavailable");ambiguousRead=false;
  assert.equal(storedCursor(),startRevision);
  // A competitor changes the revision just before the cursor write. The
  // denied page causes no item transition writes, so this targets the CAS.
  const competitor=JSON.stringify({revision:make(800),cursor:null});
  beforeRun=()=>fixture.prepare("UPDATE scheduled_custom_sms_admission_cursor SET state_json=? WHERE tenant_id='owner_standalone'").run(competitor);
  assert.equal((await persistent()).status,"contended");beforeRun=()=>{};
  assert.equal(storedCursor(),competitor);
  // Unknown item admission receipt must preserve the trusted cursor.
  ambiguous=true;
  assert.equal((await persistent(2,async()=>true)).status,"unknown");
  ambiguous=false;
  assert.equal(storedCursor(),competitor);
  assert.equal(state(durableA),"queued");assert.equal(state(durableB),"held");
  // A malformed persisted cursor is not silently replaced or treated as empty.
  fixture.exec("UPDATE scheduled_custom_sms_admission_cursor SET state_json='invalid' WHERE tenant_id='owner_standalone'");
  assert.equal((await persistent()).status,"unavailable");
  assert.equal(storedCursor(),"invalid");
  assert.equal((await persistent(2,async()=>true,{...env,PAYMENT_POLICY_TENANT_ID:"other"})).status,"unavailable");
  assert.equal(state(durableB),"held");
  assert.equal(fixture.prepare("SELECT count(*) AS n FROM scheduled_custom_sms WHERE status='sending'").get().n,0);
  console.log("PASS: dormant durable held admission cursor, restart, CAS contention, malformed state, switch and uncertain item receipt; no dispatch.");
  // Synthetic response reconciliation: no provider calls, and no acceptance
  // from an unowned, ambiguous or replayed reservation. The additive receipt
  // migration was exercised earlier against existing rows before due review.
  assert.equal(state(durableA),"queued");
  assert.equal(fixture.prepare("SELECT count(*) AS n FROM scheduled_custom_sms WHERE provider_receipt_fingerprint IS NOT NULL").get().n,0);
  fixture.exec("DELETE FROM scheduled_custom_sms");
  const own=async(n,provider="android_sim_gateway")=>{
    const id=await seedDue(n,provider);assert.equal(await queue(id),"queued");
    const reservation=await vault.reserveQueuedCustomSmsForWorker(env,id,async()=>true);
    assert.equal(reservation.status,"reserved");
    assert.equal(state(id),"sending");
    return {id,claim:reservation.claim};
  };
  const record=(claim,receipt,policy=env)=>vault.recordReservedCustomSmsReceipt(policy,claim,receipt);
  const goodReceipt={provider:"android_sim_gateway",httpOk:true,body:{accepted:true,message_id:"synthetic-only"}};
  // Owned reservation preflight is read-only and independently rechecks current
  // authorization, consent, switch and the exact reserved row. Never sends.
  const preflight=await own(275);
  const reviewReserved=(claim=preflight.claim,authorize=async()=>true,policy=env)=>vault.reviewReservedCustomSmsForWorker(policy,claim,authorize);
  const preflightWrites=writes;
  assert.equal(await reviewReserved(preflight.claim,async r=>r.requestId===preflight.id&&r.staffId===7&&r.customerId===11),true);
  assert.equal(await reviewReserved({...preflight.claim}),false);
  assert.equal(await reviewReserved(preflight.claim,async()=>true,{...env,DB:foreignDB}),false);
  assert.equal(await reviewReserved(preflight.claim,async()=>true,{...env,PAYMENT_POLICY_TENANT_ID:"other"}),false);
  assert.equal(await reviewReserved(preflight.claim,async()=>1),false);
  assert.equal(await reviewReserved(preflight.claim,async()=>{throw Error("unavailable");}),false);
  for(const [change,restore] of [
    ["UPDATE settings SET value='0'","UPDATE settings SET value='1'"],
    ["UPDATE staff SET is_active=0 WHERE id=7","UPDATE staff SET is_active=1 WHERE id=7"],
    ["UPDATE customers SET phone='01900000000' WHERE id=11","UPDATE customers SET phone='01700000000' WHERE id=11"],
    ["UPDATE customer_notification_consent SET sms_opt_in=0 WHERE customer_id=11","UPDATE customer_notification_consent SET sms_opt_in=1 WHERE customer_id=11"]
  ]){
    fixture.exec(change);
    assert.equal(await reviewReserved(),false);
    fixture.exec(restore);
    assert.equal(await reviewReserved(preflight.claim,async()=>{fixture.exec(change);return true;}),false);
    fixture.exec(restore);
  }
  const initialReservationTime=fixture.prepare("SELECT reserved_at_ms FROM scheduled_custom_sms WHERE request_id=?").get(preflight.id).reserved_at_ms;
  const alterPreflightTime=value=>fixture.prepare("UPDATE scheduled_custom_sms SET reserved_at_ms=? WHERE request_id=?").run(value,preflight.id);
  for(const changed of [initialReservationTime+1,null]){
    alterPreflightTime(changed);
    let reviewed=false;
    assert.equal(await reviewReserved(preflight.claim,async()=>{reviewed=true;return true;}),false);
    assert.equal(reviewed,false);
    alterPreflightTime(initialReservationTime);
    assert.equal(await reviewReserved(preflight.claim,async()=>{alterPreflightTime(changed);return true;}),false);
    alterPreflightTime(initialReservationTime);
  }
  // Keep the persisted timestamp unchanged: expiry must fail even when
  // recovery has not run. Exercise the boundary, rollback and callback race.
  try {
    const expiry=initialReservationTime+24*60*60*1000;
    reservationClock=initialReservationTime-1;
    assert.equal(await reviewReserved(),false);
    reservationClock=expiry-1;
    assert.equal(await reviewReserved(),true);
    reservationClock=expiry;
    let expiredReviewed=false;
    assert.equal(await reviewReserved(preflight.claim,async()=>{expiredReviewed=true;return true;}),false);
    assert.equal(expiredReviewed,false);
    reservationClock=expiry-1;
    assert.equal(await reviewReserved(preflight.claim,async()=>{reservationClock=expiry;return true;}),false);
    assert.equal(state(preflight.id),"sending");
  } finally {reservationClock=null;}
  assert.equal(await reviewReserved(),true);
  assert.equal(writes,preflightWrites);
  assert.equal(state(preflight.id),"sending");
  assert.equal(await record(preflight.claim,null),"unknown_recorded");
  assert.equal(await reviewReserved(),false);
  console.log("PASS: dormant owned reservation preflight rechecks current authorization, exact reservation, consent and SMS switch; no dispatch.");
  const first=await own(260);
  assert.equal(await record({...first.claim},goodReceipt),"not_eligible");
  assert.equal(await record(first.claim,goodReceipt,{...env,PAYMENT_POLICY_TENANT_ID:"other"}),"not_eligible");
  assert.equal(await record(first.claim,goodReceipt,{...env,DB:foreignDB}),"not_eligible");
  fixture.exec("UPDATE settings SET value='0'");
  assert.equal(await record(first.claim,goodReceipt),"accepted");
  assert.equal(state(first.id),"accepted");
  const fingerprintOf=(id,tenant="owner_standalone")=>fixture.prepare("SELECT provider_receipt_fingerprint AS hash FROM scheduled_custom_sms WHERE tenant_id=? AND request_id=?").get(tenant,id)?.hash;
  const expectedHash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(["android_sim_gateway","synthetic-only"])))),b=>b.toString(16).padStart(2,"0")).join("");
  assert.equal(fingerprintOf(first.id),expectedHash);
  assert.equal(await record(first.claim,goodReceipt),"not_eligible");
  fixture.exec("UPDATE settings SET value='1'");
  // A different reservation cannot reuse the same accepted provider ID.
  // Insert the foreign same-ID row first: an unscoped receipt assertion
  // would otherwise read its fingerprint instead of the owner reservation.
  const foreignHash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(["android_sim_gateway","fixture-other-tenant-same-request"])))),b=>b.toString(16).padStart(2,"0")).join("");
  insertDiscovery("other",make(270),1000,"accepted");
  fixture.prepare("UPDATE scheduled_custom_sms SET provider_receipt_fingerprint=? WHERE tenant_id=? AND request_id=?").run(foreignHash,"other",make(270));
  const duplicateReceipt=await own(270);
  assert.equal(fingerprintOf(duplicateReceipt.id),null);
  assert.equal(fingerprintOf(duplicateReceipt.id,"other"),foreignHash);
  assert.equal(await record(duplicateReceipt.claim,goodReceipt),"unknown_recorded");
  assert.equal(state(duplicateReceipt.id),"unknown");
  assert.equal(fingerprintOf(duplicateReceipt.id),null);
  assert.equal(state(duplicateReceipt.id,"other"),"accepted");
  assert.equal(fingerprintOf(duplicateReceipt.id,"other"),foreignHash);
  assert.equal(await record(duplicateReceipt.claim,goodReceipt),"not_eligible");
  assert.equal(await reserve(duplicateReceipt.id),"not_eligible");
  assert.equal(fingerprintOf(first.id),expectedHash);
  // A collision can quarantine only the same exact reservation, and never
  // after an ambiguous zero-change receipt. Preserve the accepted original.
  const ambiguousDuplicate=await own(276);
  const writesBeforeDuplicate=writes;
  ambiguous=true;
  assert.equal(await record(ambiguousDuplicate.claim,goodReceipt),"unknown");
  ambiguous=false;
  assert.equal(writes,writesBeforeDuplicate+1);
  assert.equal(state(ambiguousDuplicate.id),"sending");
  assert.equal(await record(ambiguousDuplicate.claim,goodReceipt),"not_eligible");
  const changedDuplicate=await own(277);
  let duplicateWrites=0;
  beforeRun=()=>{if(++duplicateWrites===2)fixture.prepare("UPDATE scheduled_custom_sms SET reserved_at_ms=reserved_at_ms+1 WHERE tenant_id='owner_standalone' AND request_id=?").run(changedDuplicate.id);};
  assert.equal(await record(changedDuplicate.claim,goodReceipt),"not_eligible");
  beforeRun=()=>{};
  assert.equal(duplicateWrites,2);
  assert.equal(state(changedDuplicate.id),"sending");
  assert.equal(fingerprintOf(changedDuplicate.id),null);
  assert.equal(fingerprintOf(first.id),expectedHash);
  // A fingerprint in a different tenant is not a collision.
  const isolatedReceipt=await own(278);
  const isolatedId="fixture-other-tenant-receipt";
  const isolatedHash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(["android_sim_gateway",isolatedId])))),b=>b.toString(16).padStart(2,"0")).join("");
  insertDiscovery("other",make(279),1000,"accepted");
  fixture.prepare("UPDATE scheduled_custom_sms SET provider_receipt_fingerprint=? WHERE tenant_id='other' AND request_id=?").run(isolatedHash,make(279));
  assert.equal(await record(isolatedReceipt.claim,{...goodReceipt,body:{accepted:true,message_id:isolatedId}}),"accepted");
  assert.equal(state(isolatedReceipt.id),"accepted");
  assert.equal(fingerprintOf(isolatedReceipt.id),isolatedHash);
  assert.equal(state(make(279),"other"),"accepted");
  assert.equal(fingerprintOf(make(279),"other"),isolatedHash);
  for(const [n,provider,receipt] of [
    [261,"android_sim_gateway",null],
    [262,"android_sim_gateway",{...goodReceipt,httpOk:"true"}],
    [263,"android_sim_gateway",{...goodReceipt,provider:"whatsapp_qr_api"}],
    [264,"android_sim_gateway",{...goodReceipt,body:{accepted:true}}],
    [265,"",goodReceipt],
    [271,"android_sim_gateway",{...goodReceipt,body:{accepted:true,message_id:"a".repeat(257)}}],
    [272,"android_sim_gateway",{...goodReceipt,body:{accepted:true,message_id:"synthetic\nreceipt"}}],
  ]){
    const x=await own(n,provider);
    assert.equal(await record(x.claim,receipt),"unknown_recorded");
    assert.equal(state(x.id),"unknown");
    assert.equal(fingerprintOf(x.id),null);
    assert.equal(await reserve(x.id),"not_eligible");
  }
  const altered=await own(266);
  beforeRun=()=>fixture.prepare("UPDATE scheduled_custom_sms SET encryption_iv='changed' WHERE request_id=?").run(altered.id);
  assert.equal(await record(altered.claim,goodReceipt),"not_eligible");beforeRun=()=>{};
  assert.equal(state(altered.id),"sending");
  // A claim must own the exact reservation timestamp written by its CAS.
  // Even an otherwise identical sending row must not accept a stale receipt.
  for(const [n,clear] of [[273,false],[274,true]]){
    const staleClaim=await own(n);
    const original=fixture.prepare("SELECT reserved_at_ms FROM scheduled_custom_sms WHERE tenant_id='owner_standalone' AND request_id=?").get(staleClaim.id).reserved_at_ms;
    assert.ok(Number.isSafeInteger(original)&&original>0);
    beforeRun=()=>fixture.prepare("UPDATE scheduled_custom_sms SET reserved_at_ms=? WHERE tenant_id='owner_standalone' AND request_id=?").run(clear?null:original+1,staleClaim.id);
    assert.equal(await record(staleClaim.claim,goodReceipt),"not_eligible");
    beforeRun=()=>{};
    assert.equal(state(staleClaim.id),"sending");
    assert.equal(fingerprintOf(staleClaim.id),null);
    assert.equal(await record(staleClaim.claim,null),"not_eligible");
  }
  const uncertainOwned=await own(267);
  ambiguous=true;
  assert.equal(await record(uncertainOwned.claim,{...goodReceipt,body:{accepted:true,message_id:"synthetic-uncertain"}}),"unknown");ambiguous=false;
  assert.equal(state(uncertainOwned.id),"accepted");
  assert.match(fingerprintOf(uncertainOwned.id),/^[0-9a-f]{64}$/);
  assert.notEqual(fingerprintOf(uncertainOwned.id),expectedHash);
  assert.equal(await record(uncertainOwned.claim,goodReceipt),"not_eligible");
  const uncertainReserve=await seedDue(268,"android_sim_gateway");
  assert.equal(await queue(uncertainReserve),"queued");
  ambiguous=true;
  const noClaim=await vault.reserveQueuedCustomSmsForWorker(env,uncertainReserve,async()=>true);
  ambiguous=false;
  assert.equal(noClaim.status,"unknown");assert.equal(noClaim.claim,undefined);
  assert.equal(state(uncertainReserve),"sending");
  const strict=await seedDue(269);
  assert.equal(await queue(strict,env,async()=>1),"not_eligible");
  assert.equal(state(strict),"held");
  console.log("PASS: dormant scheduled SMS owned receipt reconciliation, durable unique fingerprint, strict review, immutable CAS, OFF recording, unknown and replay protection; no dispatch.");
  // Exercise the dormant dispatch integration against only a synthetic fetch.
  // No actual provider, live credential, route or cron activation.
  assert.equal(dispatchCalls,0);
  const dispatchProvider="android_sim_gateway",dispatchKey="sms_vault:owner_standalone:"+dispatchProvider;
  const dispatchEnvelope=await merchant.encryptMerchant({apiKey:"synthetic",senderId:"fixture"},env.SMS_VAULT_ROOT_KEY,
    ["sms:"+dispatchProvider,0,null,"outbound","owner_standalone"]);
  const dispatchValue=JSON.stringify(dispatchEnvelope);
  fixture.prepare("INSERT INTO settings VALUES(?,?)").run(dispatchKey,dispatchValue);
  const dispatchCtx={db:DB,tenantId:"owner_standalone",rootSecret:env.SMS_VAULT_ROOT_KEY,approvedEndpoints:{[dispatchProvider]:"https://relay.example.com/sms"}};
  const dispatch=(claim,authorize=async()=>true,ctx=dispatchCtx)=>vault.dispatchReservedCustomSmsForWorker(env,claim,ctx,authorize);
  const sent=await own(290);
  dispatchFixture=async(url,init)=>{
    assert.equal(url,"https://relay.example.com/sms");
    assert.equal(init.headers.get("Idempotency-Key"),sent.id);
    assert.equal(JSON.parse(init.body).to,input.phone);
    assert.equal(JSON.parse(init.body).message,input.message);
    assert.equal(await record(sent.claim,goodReceipt),"not_eligible");
    assert.equal(await dispatch(sent.claim),"not_eligible");
    return {ok:true,json:async()=>({accepted:true,message_id:"fixture-dispatch-290"})};
  };
  // The worker must not bypass the deployment opt-in used by interactive
  // encrypted sends. An initially disabled gate does not consume the claim.
  const gateWrites=writes;
  for(const disabled of [undefined,"0","true",1,true]){
    env.SMS_VAULT_LIVE_ENABLED=disabled;
    let reviewed=false;
    assert.equal(await dispatch(sent.claim,async()=>{reviewed=true;return true;}),"not_eligible");
    assert.equal(reviewed,false);assert.equal(state(sent.id),"sending");
    assert.equal(dispatchCalls,0);assert.equal(writes,gateWrites);
  }
  env.SMS_VAULT_LIVE_ENABLED="1"; // synthetic fixture only
  assert.equal(await dispatch({...sent.claim}),"not_eligible");
  assert.equal(await dispatch(sent.claim,async()=>true,{...dispatchCtx,tenantId:"other"}),"not_eligible");
  assert.equal(await dispatch(sent.claim),"accepted");
  assert.equal(state(sent.id),"accepted");assert.equal(dispatchCalls,1);
  assert.equal(await dispatch(sent.claim),"not_eligible");
  // The scheduled path must not turn an inherited endpoint into an
  // approved own property, including removal during final authorization.
  const inheritedEndpoint=Object.create({[dispatchProvider]:dispatchCtx.approvedEndpoints[dispatchProvider]});
  const inheritedClaim=await own(356);
  let inheritedReviews=0;
  assert.equal(await dispatch(inheritedClaim.claim,async()=>{inheritedReviews++;return true;},{...dispatchCtx,approvedEndpoints:inheritedEndpoint}),"unknown_recorded");
  assert.equal(inheritedReviews,0);
  assert.equal(state(inheritedClaim.id),"unknown");
  assert.equal(fingerprintOf(inheritedClaim.id),null);
  assert.equal(dispatchCalls,1);
  const removedEndpoint=Object.assign(Object.create({[dispatchProvider]:dispatchCtx.approvedEndpoints[dispatchProvider]}),dispatchCtx.approvedEndpoints);
  const removedClaim=await own(357);
  let endpointReviews=0;
  assert.equal(await dispatch(removedClaim.claim,async()=>{
    if(++endpointReviews===2)delete removedEndpoint[dispatchProvider];
    return true;
  },{...dispatchCtx,approvedEndpoints:removedEndpoint}),"unknown_recorded");
  assert.equal(endpointReviews,2);
  assert.equal(state(removedClaim.id),"unknown");
  assert.equal(fingerprintOf(removedClaim.id),null);
  assert.equal(dispatchCalls,1);
  assert.equal(await dispatch(removedClaim.claim),"not_eligible");
  console.log("PASS: scheduled dispatcher requires explicit endpoint ownership before review and through final authorization; synthetic fetch only.");
  // Published individual-message and mobile-field permissions are not
  // implied by the two base grants or an affirmative caller callback.
  // Exercise both lists and current permission revocation.
  fixture.exec("UPDATE staff SET role='staff' WHERE id=7; INSERT INTO permissions VALUES(4,'fixture.message.send')");
  const listModel=load("app/lib/list-layout.ts");
  for(const [list,id,target] of [["clients",297,"message"],["billing",298,"message"],["clients",9001,"mobile"],["billing",9002,"mobile"]]){
    const key="staff_list_layout_v1:"+list;
    const protectedId=target==="message"?"message":"c"+listModel.columnNames[list].indexOf("Mobile Number");
    const items=listModel.initialItems(list).map(item=>item.id===protectedId?{...item,permission:"fixture.message.send"}:item);
    assert.ok(listModel.validListItems(list,items,new Set()));
    // Reserve before publication changes so the existing final-dispatch
    // regression still exercises a previously valid in-flight claim.
    const denied=await own(id);let calls=0;
    const deniedDue=await seedDue(id+10),deniedQueued=await prepareQueued(id+20);
    fixture.prepare("INSERT INTO settings VALUES(?,?)").run(key,JSON.stringify({revision:1,items}));
    // An affirmative external callback cannot admit a new held request when
    // either published list denies the current staff member.
    const freshAdmission=make(id+40);
    assert.equal(await admit({requestId:freshAdmission}),"conflict");
    assertNoScheduledRow(freshAdmission);
    let admissionReviewed=false;
    const authorizeAdmission=async()=>{admissionReviewed=true;return true;};
    assert.equal(await inspect(env,authorizeAdmission,deniedDue),null);
    assert.equal(await reviewReserved(denied.claim,authorizeAdmission),false);
    assert.equal(await queue(deniedDue,env,authorizeAdmission),"not_eligible");
    assert.equal(await reserve(deniedQueued,env,authorizeAdmission),"not_eligible");
    assert.equal(admissionReviewed,false);
    assert.equal(state(deniedDue),"held");
    assert.equal(state(deniedQueued),"queued");
    assert.equal(await dispatch(denied.claim,async()=>{calls++;return true;}),"unknown_recorded");
    assert.equal(calls,0);assert.equal(state(denied.id),"unknown");assert.equal(dispatchCalls,1);
    if(target==="mobile"){
      // Revoking a contact-field grant after review must also deny the
      // atomic SQL transition, not merely the initial layout check.
      fixture.exec("INSERT INTO role_permissions VALUES(81,4,1)");
      assert.ok(await inspect(env,async()=>true,deniedDue));
      for(const [request,transition,expected] of [[deniedDue,queue,"held"],[deniedQueued,reserve,"queued"]]){
        beforeRun=()=>fixture.exec("INSERT INTO hrm_staff_permission_overrides VALUES(7,4,0)");
        assert.equal(await transition(request),"not_eligible");
        assert.equal(state(request),expected);
        beforeRun=()=>{};fixture.exec("DELETE FROM hrm_staff_permission_overrides WHERE permission_id=4");
      }
      fixture.exec("DELETE FROM role_permissions WHERE role_id=81 AND permission_id=4");
    }
    fixture.prepare("DELETE FROM settings WHERE key=?").run(key);
  }
  const listKey="staff_list_layout_v1:billing";
  fixture.prepare("INSERT INTO settings VALUES(?,?)").run(listKey,JSON.stringify({revision:1,items:listModel.initialItems("billing").map(item=>item.id==="message"?{...item,permission:"fixture.message.send"}:item)}));
  fixture.exec("INSERT INTO role_permissions VALUES(81,4,1)");
  // Revoke the published grant after successful review but immediately
  // before each atomic transition. Neither callback nor policy snapshot
  // alone may authorize a write after the current staff grant is revoked.
  const freshRace=make(340);
  const freshRoleRace=make(341);
  let admissionChecks=0;
  assert.equal(await admit({requestId:freshRace},env,async()=>{
    if(++admissionChecks===2)fixture.exec("INSERT INTO hrm_staff_permission_overrides VALUES(7,4,0)");
    return true;
  }),"conflict");
  assert.equal(admissionChecks,2);
  assertNoScheduledRow(freshRace);
  fixture.exec("DELETE FROM hrm_staff_permission_overrides WHERE permission_id=4");
  beforeRun=()=>fixture.exec("INSERT INTO hrm_staff_permission_overrides VALUES(7,4,0)");
  assert.equal(await admit({requestId:freshRace}),"conflict");
  assertNoScheduledRow(freshRace);
  beforeRun=()=>fixture.exec("UPDATE staff SET role='admin' WHERE id=7");
  fixture.exec("DELETE FROM hrm_staff_permission_overrides WHERE permission_id=4");
  assert.equal(await admit({requestId:freshRoleRace}),"conflict");
  assertNoScheduledRow(freshRoleRace);
  beforeRun=()=>{};
  fixture.exec("UPDATE staff SET role='staff' WHERE id=7");
  assert.equal(await admit({requestId:freshRace}),"held");
  assert.equal(state(freshRace),"held");
  const raceDue=await seedDue(330),raceQueued=await prepareQueued(331);
  const reviewClaim=await own(332);
  const revokeDuringReview=async()=>{fixture.exec("INSERT INTO hrm_staff_permission_overrides VALUES(7,4,0)");return true;};
  const beforeReviewWrites=writes;
  assert.ok(await inspect(env,async()=>true,raceDue));
  assert.equal(await reviewReserved(reviewClaim.claim),true);
  assert.equal(await inspect(env,revokeDuringReview,raceDue),null);
  fixture.exec("DELETE FROM hrm_staff_permission_overrides WHERE permission_id=4");
  assert.equal(await reviewReserved(reviewClaim.claim,revokeDuringReview),false);
  fixture.exec("DELETE FROM hrm_staff_permission_overrides WHERE permission_id=4");
  assert.equal(writes,beforeReviewWrites);
  assert.equal(state(raceDue),"held");
  assert.equal(state(reviewClaim.id),"sending");
  assert.equal(await record(reviewClaim.claim,null),"unknown_recorded");
  for(const [id,transition,expected] of [[raceDue,queue,"held"],[raceQueued,reserve,"queued"]]){
    beforeRun=()=>fixture.exec("INSERT INTO hrm_staff_permission_overrides VALUES(7,4,0)");
    assert.equal(await transition(id),"not_eligible");
    assert.equal(state(id),expected);
    beforeRun=()=>{};
    fixture.exec("DELETE FROM hrm_staff_permission_overrides WHERE permission_id=4");
  }
  assert.equal(await queue(raceDue),"queued");
  assert.equal(await reserve(raceQueued),"reserved");
  assert.equal(dispatchCalls,1);
  console.log("PASS: scheduled queue/reservation enforce current published list grants in atomic SQL; synthetic fixture only.");
  const revokedList=await own(299);let listChecks=0;
  assert.equal(await dispatch(revokedList.claim,async()=>{
    if(++listChecks===2)fixture.exec("INSERT INTO hrm_staff_permission_overrides VALUES(7,4,0)");
    return true;
  }),"unknown_recorded");
  assert.equal(listChecks,2);assert.equal(state(revokedList.id),"unknown");assert.equal(dispatchCalls,1);
  fixture.prepare("DELETE FROM settings WHERE key=?").run(listKey);
  fixture.exec("DELETE FROM hrm_staff_permission_overrides WHERE permission_id=4; DELETE FROM role_permissions WHERE permission_id=4; DELETE FROM permissions WHERE id=4; UPDATE staff SET role='admin' WHERE id=7");
  console.log("PASS: dormant scheduled dispatcher uses canonical individual-message list grants and final SQL rechecks custom permission overrides; synthetic fetch only.");
  for(const [id,change,restore] of [
    [291,()=>fixture.exec("UPDATE settings SET value='0' WHERE key='sms_module_enabled'"),()=>fixture.exec("UPDATE settings SET value='1' WHERE key='sms_module_enabled'")],
    [292,()=>fixture.exec("UPDATE customer_notification_consent SET sms_opt_in=0 WHERE customer_id=11"),()=>fixture.exec("UPDATE customer_notification_consent SET sms_opt_in=1 WHERE customer_id=11")],
    [293,()=>fixture.prepare("UPDATE settings SET value=? WHERE key=?").run(dispatchValue+" ",dispatchKey),()=>fixture.prepare("UPDATE settings SET value=? WHERE key=?").run(dispatchValue,dispatchKey)],
    [296,()=>{env.SMS_VAULT_LIVE_ENABLED="0";},()=>{env.SMS_VAULT_LIVE_ENABLED="1";}],
  ]){
    const denied=await own(id);let authorizations=0;
    assert.equal(await dispatch(denied.claim,async()=>{if(++authorizations===2)change();return true;}),"unknown_recorded");
    restore();assert.equal(state(denied.id),"unknown");assert.equal(dispatchCalls,1);
    assert.equal(await dispatch(denied.claim),"not_eligible");
  }
  const ambiguousDispatch=await own(294);
  dispatchFixture=async()=>{throw Error("Synthetic transport uncertainty");};
  assert.equal(await dispatch(ambiguousDispatch.claim),"unknown_recorded");
  assert.equal(state(ambiguousDispatch.id),"unknown");assert.equal(dispatchCalls,2);
  assert.equal(await dispatch(ambiguousDispatch.claim),"not_eligible");
  assert.equal(await reserve(ambiguousDispatch.id),"not_eligible");
  const changedDuringIo=await own(295);
  dispatchFixture=async()=>{
    env.PAYMENT_POLICY_TENANT_ID="other";
    return {ok:true,json:async()=>({accepted:true,message_id:"fixture-dispatch-295"})};
  };
  assert.equal(await dispatch(changedDuringIo.claim),"not_eligible");
  delete env.PAYMENT_POLICY_TENANT_ID;
  assert.equal(state(changedDuringIo.id),"sending");assert.equal(dispatchCalls,3);
  assert.equal(await dispatch(changedDuringIo.claim),"not_eligible");
  assert.equal(await record(changedDuringIo.claim,goodReceipt),"not_eligible");
  assert.equal(dispatchCalls,3);
  dispatchFixture=null;
  delete env.SMS_VAULT_LIVE_ENABLED;
  fixture.prepare("DELETE FROM settings WHERE key=?").run(dispatchKey);
  console.log("PASS: dormant canonical scheduled SMS dispatch, final vault/consent/switch fence, single claim and no retry on uncertainty; synthetic fetch only.");
  // Restart recovery is quarantine only. No old or uncertain send can be
  // replayed, and no raw provider receipt or message is read by recovery.
  const aged=await own(280),recent=await own(281),legacy=await own(282),ambiguousAge=await own(283);
  const ageOf=id=>fixture.prepare("SELECT reserved_at_ms AS age FROM scheduled_custom_sms WHERE tenant_id='owner_standalone' AND request_id=?").get(id)?.age;
  assert.ok(Number.isSafeInteger(ageOf(aged.id))&&ageOf(aged.id)>Date.now()-60000);
  const staleTime=Date.now()-2*86400000;
  const setAge=(id,age)=>fixture.prepare("UPDATE scheduled_custom_sms SET reserved_at_ms=? WHERE tenant_id='owner_standalone' AND request_id=?").run(age,id);
  setAge(aged.id,staleTime);setAge(ambiguousAge.id,staleTime+1);setAge(legacy.id,null);
  setAge(first.id,staleTime); // accepted remains terminal
  insertDiscovery("other",aged.id,1000,"sending");
  fixture.prepare("UPDATE scheduled_custom_sms SET reserved_at_ms=? WHERE tenant_id='other' AND request_id=?").run(staleTime,aged.id);
  assert.equal(state(aged.id),"sending");
  assert.equal(state(aged.id,"other"),"sending");
  const recover=(limit=25,policy=env)=>vault.quarantineStaleScheduledSmsReservations(policy,limit);
  const recoveryWrites=writes;
  assert.equal((await recover(26)).status,"unavailable");
  assert.equal((await recover(0)).status,"unavailable");
  assert.equal((await recover(1,{...env,PAYMENT_POLICY_TENANT_ID:"other"})).status,"unavailable");
  assert.equal(writes,recoveryWrites);
  fixture.exec("UPDATE settings SET value='0'");
  const recovered=await recover(1);
  assert.equal(recovered.status,"recorded");assert.equal(recovered.count,1);
  assert.equal(state(aged.id),"unknown");
  assert.equal(await record(aged.claim,goodReceipt),"not_eligible");
  assert.equal(state(recent.id),"sending");assert.equal(state(legacy.id),"sending");
  assert.equal(state(first.id),"accepted");
  assert.equal(state(aged.id,"other"),"sending");
  ambiguous=true;
  assert.equal((await recover(1)).status,"unknown");ambiguous=false;
  assert.equal(state(ambiguousAge.id),"unknown");
  const emptyRecovery=await recover();
  assert.equal(emptyRecovery.status,"recorded");assert.equal(emptyRecovery.count,0);
  fixture.exec("UPDATE settings SET value='1'");
  assert.equal(await reserve(aged.id),"not_eligible");
  assert.equal(await reserve(ambiguousAge.id),"not_eligible");
  // Known-request recovery must also preserve undated, future-dated and
  // receipt-bearing rows, including while the persisted switch is OFF.
  const futureRecovery=await own(284),receiptRecovery=await own(285),knownRecovery=await own(286);
  setAge(futureRecovery.id,Date.now()+86400000);
  const recoveryFingerprint="e".repeat(64);
  fixture.prepare("UPDATE scheduled_custom_sms SET provider_receipt_fingerprint=? WHERE tenant_id='owner_standalone' AND request_id=?").run(recoveryFingerprint,receiptRecovery.id);
  insertDiscovery("other",knownRecovery.id,1000,"sending");
  fixture.prepare("UPDATE scheduled_custom_sms SET reserved_at_ms=? WHERE tenant_id='other' AND request_id=?").run(staleTime,knownRecovery.id);
  fixture.exec("UPDATE settings SET value='0'");
  for(const id of [legacy.id,futureRecovery.id,receiptRecovery.id]){
    assert.equal(await quarantine(id),"not_eligible");
    assert.equal(state(id),"sending");
  }
  assert.equal(fingerprintOf(receiptRecovery.id),recoveryFingerprint);
  assert.equal(await quarantine(knownRecovery.id),"recorded");
  assert.equal(state(knownRecovery.id),"unknown");
  assert.equal(state(knownRecovery.id,"other"),"sending");
  assert.equal(await quarantine(knownRecovery.id),"not_eligible");
  fixture.exec("UPDATE settings SET value='1'");
  // Imported/inconsistent receipt-bearing held or queued rows must not
  // expose plaintext to the review callback or progress to a sending claim.
  // Recheck the same receipt fence in the write, not only at preflight.
  for(const [n,from,late] of [[301,"held",false],[302,"queued",false],[303,"held",true],[304,"queued",true]]){
    const id=from==="held"?await seedDue(n):await prepareQueued(n);
    const fingerprint=n.toString(16).padStart(64,"0");
    const markReceipt=()=>fixture.prepare("UPDATE scheduled_custom_sms SET provider_receipt_fingerprint=? WHERE tenant_id='owner_standalone' AND request_id=?").run(fingerprint,id);
    let reviewed=0;
    if(late)beforeRun=markReceipt;
    else markReceipt();
    try{
      const change=from==="held"?queue:reserve;
      assert.equal(await change(id,env,async()=>{reviewed++;return true;}),"not_eligible");
    }finally{beforeRun=()=>{};}
    assert.equal(reviewed,late?1:0);
    assert.equal(state(id),from);
    assert.equal(fingerprintOf(id),fingerprint);
    assert.equal(ageOf(id),null);
  }
  console.log("PASS: receipt-bearing held/queued rows denied at review and atomic admission/reservation; no dispatch.");
  // A held/queued row with an existing reservation is inconsistent. Do not
  // decrypt for a review callback or attempt another claim. Recheck after
  // authorization and retain the existing atomic NULL-reservation fence.
  for(const [n,from,phase] of [[350,"held","initial"],[351,"queued","initial"],[352,"held","review"],[353,"queued","review"],[354,"held","write"],[355,"queued","write"]]){
    const id=from==="held"?await seedDue(n):await prepareQueued(n);
    const age=Date.now()-1000;
    const markReservation=()=>setAge(id,age);
    let reviewed=0;
    if(phase==="initial")markReservation();
    if(phase==="write")beforeRun=markReservation;
    const priorWrites=writes;
    try{
      const change=from==="held"?queue:reserve;
      assert.equal(await change(id,env,async()=>{
        reviewed++;
        if(phase==="review")markReservation();
        return true;
      }),"not_eligible");
    }finally{beforeRun=()=>{};}
    assert.equal(reviewed,phase==="initial"?0:1);
    assert.equal(writes-priorWrites,phase==="write"?1:0);
    assert.equal(state(id),from);
    assert.equal(ageOf(id),age);
    assert.equal(fingerprintOf(id),null);
  }
  console.log("PASS: inconsistent held/queued reservations denied before review, after authorization and at atomic transition; no dispatch.");
  console.log("PASS: dormant bounded stale reservation quarantine, OFF recovery, legacy undated protection, tenant isolation, late receipt and ambiguous result; no dispatch.");
  fixture.close();
  console.log("PASS: candidate held scheduled SMS storage, encrypted metadata binding, OFF/revocation/contact races, one-shot receipts and quota; no dispatch.");
  console.log("PASS: dormant due SMS queue compare-and-set, concurrent admission, late conflicts and ambiguous receipt; no dispatch.");
}


// Credential save must bind validation, encryption, SQL and acknowledgement to
// the same trusted context. After batch submission, a changed context makes
// acknowledgement uncertain; it cannot retroactively undo the pinned write.
{
  for(const phase of ["switch","auth1","encrypt","auth2","batch","none"]){
    for(const field of ["db","tenant","root","endpoint"]){
      let ctx,auths=0,writes=0,foreignWrites=0,fetches=0;
      const confirmed={success:true,meta:{changes:1}};
      const alternate={prepare(){return {bind(){return {};}};},async batch(){foreignWrites++;return [confirmed,confirmed];}};
      const mutate=p=>{
        if(p!==phase)return;
        if(field==="db")ctx.db=alternate;
        if(field==="tenant")ctx.tenantId="other";
        if(field==="root")ctx.rootSecret="b".repeat(64);
        if(field==="endpoint")ctx.approvedEndpoints={android_sim_gateway:"https://other.example.com/fixture"};
      };
      const db={prepare(){return {bind(){return {};}};},async batch(){writes++;mutate("batch");return [confirmed,confirmed];}};
      const adapter=load("app/lib/sms-vault.server.ts",{
        Headers,URLSearchParams,btoa,crypto,
        require(name){
          if(name==="./sms")return {...shared,isSmsModuleEnabled:async()=>{mutate("switch");return true;}};
          if(name==="./payment-merchant-vault.server")return {encryptMerchant:async()=>{mutate("encrypt");return {encrypted_credentials:"fixture",encryption_iv:"fixture"};}};
          throw Error("Unexpected module "+name);
        },
        fetch(){fetches++;throw Error("Vault save must not send");}
      });
      ctx={db,tenantId:"fixture",rootSecret:"a".repeat(64),approvedEndpoints:{android_sim_gateway:"https://example.com/fixture"}};
      const call=()=>adapter.saveSmsGatewayCredentials(ctx,"android_sim_gateway",{apiKey:"fixture",senderId:"FIXTURE"},7,async()=>{mutate(++auths===1?"auth1":"auth2");return true;},{hash:"hash",salt:"salt",iterations:123,sessionDigest:"a".repeat(64)});
      if(phase==="none")await call();else await assert.rejects(call,/SMS vault context changed/,phase+":"+field);
      assert.equal(writes,phase==="batch"||phase==="none"?1:0,phase+":"+field);
      assert.equal(foreignWrites,0);
      assert.equal(fetches,0);
    }
  }
  console.log("PASS: SMS credential save rejects context changes across authorization, encryption and batch acknowledgement, never redirects a write or sends.");
}


 // Pin the installation from revision preflight through the canonical save.
 // Every asynchronous boundary must deny drift before reading or writing under
 // a different context; mocks never contact a provider or persist credentials.
{
  const source=read("app/lib/sms-vault.server.ts");
  const start=source.indexOf("function parseSmsVaultEnvelope(");
  const end=source.indexOf("/** Server-only persistence.",start);
  const replaceStart=source.indexOf("export async function replaceSmsGatewayCredentials(");
  const replaceEnd=source.indexOf("async function openSmsGatewayCredentials(",replaceStart);
  assert.ok(start>=0&&end>start&&replaceStart>=0&&replaceEnd>replaceStart);
  const compiled=ts.transpileModule(source.slice(start,end)+source.slice(replaceStart,replaceEnd),{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  assert.deepEqual(compiled.diagnostics,[]);
  const stored=JSON.stringify({encrypted_credentials:"fixture",encryption_iv:"fixture",save_id:"fixture"});
  const provider="twilio",proof={hash:"fixture",salt:"fixture",iterations:123,sessionDigest:"a".repeat(64)};
  for(const [operation,phases] of [["read",["switch1","auth1","read","digest","auth2","switch2"]],["replace",["switch1","auth1","read","digest"]]]){
    for(const [phase,field] of [...phases.flatMap(p=>["db","tenantId","rootSecret","endpoint","removeEndpoint"].map(f=>[p,f])),["stable","none"]]){
      let writes=0,foreignReads=0,switches=0,auths=0;
      const alternate={prepare(){foreignReads++;throw Error("foreign read");}};
      const mutate=p=>{
        if(p!==phase)return;
        if(field==="db")ctx.db=alternate;
        if(field==="tenantId")ctx.tenantId="other";
        if(field==="rootSecret")ctx.rootSecret="b".repeat(64);
        if(field==="endpoint")ctx.approvedEndpoints[provider]="https://other.invalid";
        if(field==="removeEndpoint")delete ctx.approvedEndpoints[provider];
      };
      const db={prepare(){return {bind(){return {async first(){mutate("read");return {value:stored};}};}};}};
      const ctx={db,tenantId:"fixture",rootSecret:"a".repeat(64),approvedEndpoints:{[provider]:"https://fixture.invalid"}};
      const exports={};
      runInNewContext(compiled.outputText,{exports,TextEncoder,
        crypto:{subtle:{async digest(){mutate("digest");return new Uint8Array(32).buffer;}}},
        smsVaultKey:(c,p)=>"sms_vault:"+c.tenantId+":"+p,
        isSmsModuleEnabled:async d=>{if(d!==db)foreignReads++;mutate("switch"+(++switches));return true;},
        saveSmsGatewayCredentials:async()=>{writes++;}
      });
      const auth=async()=>{mutate("auth"+(++auths));return true;};
      const invoke=()=>operation==="read"?exports.readSmsGatewayRevision(ctx,provider,auth):
        exports.replaceSmsGatewayCredentials(ctx,provider,{apiKey:"fixture"},7,auth,proof,"0".repeat(64));
      if(phase==="stable"){
        const result=await invoke();assert.equal(result,operation==="read"?"0".repeat(64):undefined);
      }else await assert.rejects(invoke,/SMS vault context changed/,operation+" "+phase+" "+field);
      assert.equal(writes,phase==="stable"&&operation==="replace"?1:0);
      assert.equal(foreignReads,0);
    }
  }
  console.log("PASS: SMS revision read and replacement preflight reject installation and endpoint drift across every asynchronous boundary.");
}


// Read-only vault presence and local readiness must never report an earlier
// tenant/binding or a superseded saved revision as the current gateway.
{
  for(const [operation,phases] of [["storage",["read1"]],["configured",["read1","decrypt","read2"]]]){
    for(const [phase,field] of [...phases.flatMap(p=>["db","tenantId","rootSecret","endpoint","removeEndpoint"].map(f=>[p,f])),["stable","none"],...(operation==="configured"?[["read2","saveId"]]:[])]){
      const provider="android_sim_gateway",stored=JSON.stringify({encrypted_credentials:"fixture",encryption_iv:"fixture",save_id:"original"});
      let reads=0,foreignReads=0;
      const mutate=p=>{
        if(p!==phase)return;
        if(field==="db")ctx.db={prepare(){foreignReads++;throw Error("foreign read");}};
        if(field==="tenantId")ctx.tenantId="other";
        if(field==="rootSecret")ctx.rootSecret="b".repeat(64);
        if(field==="endpoint")ctx.approvedEndpoints[provider]="https://other.example.com/fixture";
        if(field==="removeEndpoint")delete ctx.approvedEndpoints[provider];
      };
      const db={prepare(q){return {bind(){return {async first(){
        const p="read"+(++reads);mutate(p);
        return q.startsWith("SELECT 1")?{present:1}:{value:p===phase&&field==="saveId"?JSON.stringify({...JSON.parse(stored),save_id:"replacement"}):stored};
      }};}};}};
      const ctx={db,tenantId:"fixture",rootSecret:"a".repeat(64),approvedEndpoints:{[provider]:"https://example.com/fixture"}};
      const adapter=load("app/lib/sms-vault.server.ts",{
        Headers,URLSearchParams,btoa,
        require(name){
          if(name==="./sms")return shared;
          if(name==="./payment-merchant-vault.server")return {decryptMerchant:async()=>{mutate("decrypt");return {apiKey:"fixture",senderId:"FIXTURE"};}};
          throw Error(name);
        },
        fetch:()=>{throw Error("Local readiness must never send");}
      });
      const expected=operation==="storage"?(phase==="stable"?"stored":"unavailable"):phase==="stable";
      const result=operation==="storage"?await adapter.smsGatewayStorageState(ctx,provider):await adapter.smsGatewayConfigured(ctx,provider);
      assert.equal(result,expected,operation+" "+phase+" "+field);
      assert.equal(foreignReads,0);
    }
  }
  console.log("PASS: SMS presence and local readiness reject context drift and changed complete saved revision; no provider I/O.");
}

// Exercise the actual dormant queued-delivery orchestration with synthetic
// dependencies. The existing SQLite/crypto fixtures cover the underlying
// discovery, reservation, authorization, dispatcher and receipt primitives.
{
  const source=read("app/lib/sms-vault.server.ts");
  const start=source.indexOf("export async function dispatchDueCustomSmsBatch(");
  const end=source.indexOf("/** Dormant bounded held-to-queued admission pass.",start);
  assert.ok(start>=0&&end>start);
  const compiled=ts.transpileModule(source.slice(start,end),{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  assert.deepEqual(compiled.diagnostics,[]);
  for(const [mode,expected,accepted,unknownRecorded,notEligible,discovered,reserved,dispatched] of [
    ["stable","complete",3,0,0,1,3,3],["denied-first","complete",2,0,1,1,3,2],
    ["missing-vault","complete",0,0,3,1,3,0],["unknown-reservation","unknown",1,0,0,1,2,1],
    ["unknown-recorded","unknown",1,1,0,1,2,2],["unknown-receipt","unknown",1,0,0,1,2,2],
    ["ineligible-dispatch","unknown",1,0,0,1,2,2],["off-after-reservation","unknown",1,0,0,1,2,1],
    ["off-before-discovery","unavailable",0,0,0,0,0,0],["wrong-tenant","unavailable",0,0,0,0,0,0],
    ["invalid-limit","unavailable",0,0,0,0,0,0],["binding-drift","unknown",1,0,0,1,2,1],
    ["missing-provider","complete",0,0,3,1,3,0]
  ]){
    const db={},root="a".repeat(64),env={DB:db,SMS_VAULT_ROOT_KEY:root,SMS_VAULT_LIVE_ENABLED:mode==="off-before-discovery"?"0":"1"};
    const ctx={db,tenantId:mode==="wrong-tenant"?"other":"owner_standalone",rootSecret:root};
    const after={dueAtMs:1,requestId:"previous"},next={dueAtMs:2,requestId:"three"};
    let scans=0,claims=0,sends=0;
    const exports={};
    runInNewContext(compiled.outputText,{exports,
      heldSmsBindingCurrent:(e,d,r)=>e.DB===d&&e.SMS_VAULT_ROOT_KEY===r,
      isSmsModuleEnabled:async()=>true,
      discoverDueCustomSmsPage:async(e,status,limit,cursor)=>{scans++;assert.equal(e,env);assert.equal(status,"queued");assert.equal(limit,3);assert.equal(cursor,after);return {ids:["one","two","three"],nextCursor:next};},
      smsGatewayConfigured:async(c,p)=>{assert.equal(c,ctx);assert.equal(p,"android_sim_gateway");return mode!=="missing-vault";},
      reserveQueuedCustomSmsForWorker:async(e,id,authorize)=>{
        claims++;assert.equal(e,env);
        if(!await authorize({requestId:id,provider:mode==="missing-provider"?undefined:"android_sim_gateway"}))return {status:"not_eligible"};
        if(id==="two"&&mode==="unknown-reservation")return {status:"unknown"};
        if(id==="two"&&mode==="off-after-reservation")env.SMS_VAULT_LIVE_ENABLED="0";
        if(id==="two"&&mode==="binding-drift")ctx.db={};
        return {status:"reserved",claim:{requestId:id}};
      },
      dispatchReservedCustomSmsForWorker:async(e,claim,c,authorize)=>{
        sends++;assert.equal(e,env);assert.equal(c,ctx);assert.equal(await authorize({requestId:claim.requestId}),true);
        if(claim.requestId==="two"){
          if(mode==="unknown-recorded")return "unknown_recorded";
          if(mode==="unknown-receipt")return "unknown";
          if(mode==="ineligible-dispatch")return "not_eligible";
        }
        return "accepted";
      }
    });
    const result=await exports.dispatchDueCustomSmsBatch(env,ctx,mode==="invalid-limit"?6:3,async r=>mode!=="denied-first"||r.requestId!=="one",after);
    assert.equal(result.status,expected,mode);assert.equal(result.accepted,accepted,mode);assert.equal(result.unknownRecorded,unknownRecorded,mode);assert.equal(result.notEligible,notEligible,mode);
    assert.equal(result.nextCursor,expected==="complete"?next:null,mode);assert.equal(scans,discovered,mode);assert.equal(claims,reserved,mode);assert.equal(sends,dispatched,mode);
  }
  console.log("PASS: dormant bounded queued SMS delivery pass, trusted authorization, cursor only on complete, stop on uncertainty/binding drift, synthetic dependencies only.");
}


 // Actual persisted cursor implementation with SQLite and synthetic passes:
 // retain old admission state, keep sweeps independent, and never advance
 // after uncertainty, switch disablement, malformed state or CAS contention.
{
  const source=read("app/lib/sms-vault.server.ts");
  const start=source.indexOf("/** Shared persisted scan continuation.");
  const end=source.indexOf("/** Dormant trusted-worker recovery primitive",start);
  assert.ok(start>=0&&end>start);
  const compiled=ts.transpileModule(source.slice(start,end),{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  assert.deepEqual(compiled.diagnostics,[]);
  const sqlite=new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT); INSERT INTO settings VALUES('sms_module_enabled','1');");
  sqlite.exec(read("migrations/2026-12-10-scheduled-sms-admission-cursor.sql"));
  const state=(revision,cursor)=>JSON.stringify({revision,cursor});
  const cursor={dueAtMs:1,requestId:"00000000-0000-0000-0000-000000000001"};
  const admission=state("00000000-0000-0000-0000-000000000002",cursor);
  sqlite.prepare("INSERT INTO scheduled_custom_sms_admission_cursor VALUES(?,?)").run("owner_standalone",admission);
  sqlite.prepare("INSERT INTO scheduled_custom_sms_admission_cursor VALUES(?,?)").run("other",admission);
  sqlite.exec(read("migrations/2026-12-13-scheduled-sms-delivery-cursor.sql"));
  sqlite.exec(read("migrations/2026-12-13-scheduled-sms-delivery-rate.sql"));
  const get=(tenant="owner_standalone")=>sqlite.prepare("SELECT * FROM scheduled_custom_sms_admission_cursor WHERE tenant_id=?").get(tenant);
  let beforeWrite=()=>{},beforeRate=()=>{},ambiguous=false,ambiguousRate=false,mode="normal",calls=0,seen=[],now=180000;
  const db={prepare(sql){return {bind(...args){return {async all(){return {success:true,results:sqlite.prepare(sql).all(...args)}},async run(){const rate=sql.includes("delivery_last_pass_at_ms");(rate?beforeRate:beforeWrite)();const r=sqlite.prepare(sql).run(...args);return {success:!(rate?ambiguousRate:ambiguous),meta:{changes:r.changes}}}}}}}};
  const env={DB:db,SMS_VAULT_ROOT_KEY:"a".repeat(64),SMS_VAULT_LIVE_ENABLED:"1"};
  const ctx={db,rootSecret:env.SMS_VAULT_ROOT_KEY,tenantId:"owner_standalone"};
  const exports={};
  const pass=async(after,empty)=>{calls++;seen.push(after);return {...empty,status:mode==="unknown"?"unknown":"complete",nextCursor:mode==="end"?null:cursor}};
  runInNewContext(compiled.outputText,{exports,crypto,Date:{now:()=>now},heldSmsBindingCurrent:(e,d,r)=>e.DB===d&&e.SMS_VAULT_ROOT_KEY===r&&e.PAYMENT_POLICY_TENANT_ID!=="other",isSmsModuleEnabled:async()=>sqlite.prepare("SELECT value FROM settings WHERE key='sms_module_enabled'").get().value==="1",validDueSmsCursor:(c,now)=>!!c&&Number.isSafeInteger(c.dueAtMs)&&c.dueAtMs>0&&c.dueAtMs<=now&&/^[0-9a-f-]{36}$/.test(c.requestId),admitDueCustomSmsBatch:async(e,l,a,after)=>pass(after,{queued:0,notEligible:2}),dispatchDueCustomSmsBatch:async(e,c,l,a,after)=>pass(after,{accepted:0,unknownRecorded:0,notEligible:2})});
  const sameMinute=(c=ctx,l=2,e=env)=>exports.dispatchDueCustomSmsPersisted(e,c,l,async()=>false);
  const delivery=(c=ctx,l=2,e=env)=>{now+=60000;return sameMinute(c,l,e);};
  assert.equal(get().state_json,admission);assert.equal(get().delivery_state_json,null);
  assert.equal((await delivery()).status,"complete");assert.equal(get().state_json,admission);assert.equal(JSON.parse(get().delivery_state_json).cursor.requestId,cursor.requestId);assert.equal(seen.at(-1),null);
  mode="end";assert.equal((await delivery()).status,"complete");assert.equal(seen.at(-1).requestId,cursor.requestId);assert.equal(JSON.parse(get().delivery_state_json).cursor,null);
  const prior=get().delivery_state_json;mode="unknown";assert.equal((await delivery()).status,"unknown");assert.equal(get().delivery_state_json,prior);
  mode="normal";sqlite.exec("UPDATE settings SET value='0'");assert.equal((await delivery()).status,"unavailable");assert.equal(get().delivery_state_json,prior);sqlite.exec("UPDATE settings SET value='1'");
  const n=calls;assert.equal((await delivery({...ctx,tenantId:"other"})).status,"unavailable");assert.equal((await delivery(ctx,6)).status,"unavailable");assert.equal((await delivery(ctx,2,{...env,SMS_VAULT_LIVE_ENABLED:"0"})).status,"unavailable");assert.equal(calls,n);
  const competitor=state("00000000-0000-0000-0000-000000000003",null);
  beforeWrite=()=>sqlite.prepare("UPDATE scheduled_custom_sms_admission_cursor SET delivery_state_json=? WHERE tenant_id='owner_standalone'").run(competitor);assert.equal((await delivery()).status,"contended");assert.equal(get().delivery_state_json,competitor);beforeWrite=()=>{};
  sqlite.exec("UPDATE scheduled_custom_sms_admission_cursor SET delivery_state_json='bad' WHERE tenant_id='owner_standalone'");assert.equal((await delivery()).status,"unavailable");assert.equal(get().delivery_state_json,"bad");
  assert.equal((await exports.admitDueCustomSmsPersisted(env,2,async()=>false)).status,"complete");assert.equal(get().delivery_state_json,"bad");assert.equal(get("other").state_json,admission);assert.equal(get("other").delivery_state_json,null);
  sqlite.exec("DELETE FROM scheduled_custom_sms_admission_cursor WHERE tenant_id='owner_standalone'");assert.equal((await delivery()).status,"complete");assert.equal(JSON.parse(get().state_json).cursor,null);assert.equal(JSON.parse(get().delivery_state_json).cursor.requestId,cursor.requestId);
  ambiguous=true;assert.equal((await delivery()).status,"unknown");ambiguous=false;
  // Across workers and restarts, the admission budget is one pass per
  // tenant per rolling minute. The other cursor and other tenant stay intact.
  const beforeLimit=calls,rateState=get().delivery_last_pass_at_ms;
  assert.equal((await sameMinute()).status,"rate_limited");
  now+=59999;assert.equal((await sameMinute()).status,"rate_limited");assert.equal(calls,beforeLimit);
  now++;
  const concurrentRate=await Promise.all([sameMinute(),sameMinute()]);
  assert.deepEqual(concurrentRate.map(r=>r.status).sort(),["complete","rate_limited"]);
  assert.equal(calls,beforeLimit+1);assert.equal(get().delivery_last_pass_at_ms,rateState+60000);
  now-=1000;assert.equal((await sameMinute()).status,"rate_limited");now+=61000;
  const beforeOff=get().delivery_last_pass_at_ms,offCalls=calls;
  beforeRate=()=>sqlite.exec("UPDATE settings SET value='0'");
  assert.equal((await sameMinute()).status,"rate_limited");assert.equal(calls,offCalls);assert.equal(get().delivery_last_pass_at_ms,beforeOff);
  beforeRate=()=>{};sqlite.exec("UPDATE settings SET value='1'");
  ambiguousRate=true;assert.equal((await sameMinute()).status,"unknown");ambiguousRate=false;
  assert.equal(calls,offCalls);assert.equal((await sameMinute()).status,"rate_limited");
  assert.equal(get("other").state_json,admission);assert.equal(get("other").delivery_last_pass_at_ms,null);
  sqlite.close();
  console.log("PASS: dormant independent persisted queued-delivery cursor, SQLite migration, CAS, restart, switch and ambiguous receipt; no dispatch.");
  console.log("PASS: rolling tenant delivery-pass admission, contention, clock rollback, OFF race and uncertain rate receipt; synthetic passes only.");
}

// Synthetic pass orchestration: recovery before either cursor, no provider I/O.
{
  const source=read("app/lib/sms-vault.server.ts");
  const start=source.indexOf("export async function runDormantScheduledSmsPass(");
  assert.ok(start>=0);
  const compiled=ts.transpileModule(source.slice(start),{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  assert.deepEqual(compiled.diagnostics,[]);
  for(const [mode,expected,order] of [
    ["stable","complete","recover,admit,deliver"],["off","unavailable","recover"],["no-opt-in","unavailable",""],["wrong-tenant","unavailable",""],
    ["recovery-unknown","unknown","recover"],["recovery-unavailable","unavailable","recover"],["recovery-drift","unknown","recover"],
    ["admission-unknown","unknown","recover,admit"],["admission-contended","contended","recover,admit"],["admission-off","unavailable","recover,admit"],
    ["delivery-limited","rate_limited","recover,admit,deliver"],["delivery-unknown","unknown","recover,admit,deliver"],["delivery-drift","unknown","recover,admit,deliver"]
  ]){
    const db={},root="a".repeat(64),env={DB:db,SMS_VAULT_ROOT_KEY:root,SMS_VAULT_LIVE_ENABLED:mode==="no-opt-in"?"0":"1"};
    const ctx={db,tenantId:mode==="wrong-tenant"?"other":"owner_standalone",rootSecret:root};
    let enabled=mode!=="off",calls=[];
    const exports={};
    runInNewContext(compiled.outputText,{exports,
      heldSmsBindingCurrent:(e,d,r)=>e.DB===d&&e.SMS_VAULT_ROOT_KEY===r,
      isSmsModuleEnabled:async d=>{assert.equal(d,db);return enabled;},
      quarantineStaleScheduledSmsReservations:async(e,l)=>{
        calls.push("recover");assert.equal(e,env);assert.equal(l,25);
        if(mode==="recovery-drift")ctx.db={};
        return mode==="recovery-unknown"?{status:"unknown"}:mode==="recovery-unavailable"?{status:"unavailable"}:{status:"recorded",count:2};
      },
      admitDueCustomSmsPersisted:async(e,l,a)=>{
        calls.push("admit");assert.equal(e,env);assert.equal(l,25);assert.equal(await a({}),true);
        if(mode==="admission-off")enabled=false;
        return {status:mode==="admission-unknown"?"unknown":mode==="admission-contended"?"contended":"complete",queued:3};
      },
      dispatchDueCustomSmsPersisted:async(e,c,l,a)=>{
        calls.push("deliver");assert.equal(e,env);assert.equal(c,ctx);assert.equal(l,5);assert.equal(await a({}),true);
        if(mode==="delivery-drift")ctx.db={};
        return {status:mode==="delivery-limited"?"rate_limited":mode==="delivery-unknown"?"unknown":"complete",accepted:mode==="delivery-limited"?0:1,unknownRecorded:mode==="delivery-unknown"?1:0};
      }
    });
    const r=await exports.runDormantScheduledSmsPass(env,ctx,async()=>true);
    assert.equal(r.status,expected,mode);assert.equal(calls.join(","),order,mode);
    assert.equal(r.quarantined,order&&!["recovery-unknown","recovery-unavailable"].includes(mode)?2:0,mode);
    assert.equal(r.queued,order.includes("admit")?3:0,mode);
    assert.equal(r.accepted,order.includes("deliver")&&mode!=="delivery-limited"?1:0,mode);
    assert.equal(r.unknownRecorded,mode==="delivery-unknown"?1:0,mode);
  }
  console.log("PASS: dormant scheduled SMS recovery/admission/delivery orchestration, bounded passes and stop on uncertainty or OFF; synthetic dependencies only.");
}


// Shared trusted binding context and candidate-only scheduled entry.
// No real provider, database, credentials, or registered cron.
{
  const source=read("app/lib/sms-vault.server.ts");
  const a=source.indexOf("type SmsVaultBindingEnv=");
  const b=source.indexOf("export type SmsGatewayCredentials=",a);
  const c=source.indexOf("/** Candidate-only trusted scheduled entry.");
  assert.ok(a>=0&&b>a&&c>b);
  const compiled=ts.transpileModule(source.slice(a,b)+"\n"+source.slice(c),{reportDiagnostics:true,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}});
  assert.deepEqual(compiled.diagnostics,[]);
  const exports={},root="a".repeat(64),db={};
  let calls=0,review={provider:"twilio"},mode="stable";
  const valid=()=>({DB:db,PAYMENT_POLICY_MODE:"owner_standalone",SMS_VAULT_ROOT_KEY:root,SMS_APPROVED_ENDPOINTS_JSON:JSON.stringify({twilio:"https://example.com/messages",unrecognized:"https://example.com",viber:"https://example.com"}),SMS_VAULT_LIVE_ENABLED:"1",SMS_SCHEDULED_DISPATCH_ENABLED:"1"});
  const isolated=e=>e.PAYMENT_POLICY_MODE==="owner_standalone"&&!e.PAYMENT_POLICY_TENANT_ID;
  runInNewContext(compiled.outputText,{exports,SMS_GATEWAY_PRESETS:{twilio:"twilio",viber:"viber",telegram_bot:"telegram"},allowsLegacySmsInstallation:isolated,
    heldSmsBindingCurrent:(e,d,r)=>isolated(e)&&e.DB===d&&e.SMS_VAULT_ROOT_KEY===r,
    approvedSmsEndpoint:(ctx,p)=>{if(!Object.hasOwn(ctx.approvedEndpoints,p)||!ctx.approvedEndpoints[p].startsWith("https://"))throw Error("fixture rejected");},
    runDormantScheduledSmsPass:async(e,c,a)=>{
      calls++;assert.equal(c.db,db);assert.equal(c.tenantId,"owner_standalone");assert.equal(Object.isFrozen(c.approvedEndpoints),true);
      if(mode==="drift")e.SMS_APPROVED_ENDPOINTS_JSON="{}";
      const ok=await a(review);return {status:"complete",quarantined:0,queued:Number(ok),accepted:0,unknownRecorded:0};
    }});
  for(const [over,status] of [[{},"ready"],[{PAYMENT_POLICY_TENANT_ID:"other"},"isolated_required"],[{SMS_VAULT_ROOT_KEY:root+"\n"},"vault_unavailable"],[{SMS_VAULT_ROOT_KEY:undefined},"vault_unavailable"],[{SMS_APPROVED_ENDPOINTS_JSON:"{"},"configuration_unavailable"],[{SMS_APPROVED_ENDPOINTS_JSON:"[]"},"configuration_unavailable"],[{SMS_APPROVED_ENDPOINTS_JSON:"null"},"configuration_unavailable"],[{SMS_APPROVED_ENDPOINTS_JSON:undefined},"ready"]]){
    const r=exports.resolveSmsVaultContext({...valid(),...over});
    assert.equal(r.status,status);
    if(r.status==="ready"){assert.equal(r.ctx.db,db);assert.equal(Object.hasOwn(r.ctx.approvedEndpoints,"unrecognized"),false);assert.ok(Object.isFrozen(r.ctx.approvedEndpoints));}
  }
  for(const over of [{SMS_SCHEDULED_DISPATCH_ENABLED:undefined},{SMS_SCHEDULED_DISPATCH_ENABLED:"true"},{SMS_VAULT_LIVE_ENABLED:"0"},{PAYMENT_POLICY_TENANT_ID:"foreign"},{SMS_APPROVED_ENDPOINTS_JSON:"{}"}]){
    const before=calls;assert.equal((await exports.runConfiguredScheduledSmsPass({...valid(),...over},async()=>true)).status,"unavailable");assert.equal(calls,before);
  }
  for(const [p,expected] of [["twilio",1],["viber",0],["telegram_bot",0],["unknown",0],[undefined,0]]){
    review={provider:p};const r=await exports.runConfiguredScheduledSmsPass(valid(),async()=>true);assert.equal(r.queued,expected);
  }
  review={provider:"twilio"};mode="drift";
  assert.equal((await exports.runConfiguredScheduledSmsPass(valid(),async()=>{throw Error("unexpected auth")})).status,"unknown");
  mode="stable";assert.equal((await exports.runConfiguredScheduledSmsPass(valid(),async()=>false)).queued,0);
  const e=valid();assert.equal((await exports.runConfiguredScheduledSmsPass(e,async()=>{e.SMS_SCHEDULED_DISPATCH_ENABLED="0";return true})).status,"unknown");
  assert.match(read("app/routes/api.sms-send.tsx"),/const selected=resolveSmsVaultContext\(env\)/);
  console.log("PASS: shared SMS binding parser and dormant scheduled entry; explicit opt-in, endpoint/tenant drift and authorization; synthetic dependencies only.");
}
