import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import ts from "typescript";

// Pure in-memory doubles. The VM gets neither a real fetch nor a database binding.
const code=ts.transpileModule(readFileSync("app/lib/sms.ts","utf8"),{
  fileName:"sms.ts",reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
});
assert.deepEqual(code.diagnostics,[]);
let calls=[],audit=[],flip=false,broken=false,cases=0;
const sms={};
runInNewContext(code.outputText,{exports:sms,URL,AbortSignal,fetch:async(url,init)=>{
  calls.push({url,init});return {ok:true,status:200};
}});
const live="sms_vault_live_enabled",master="sms_module_enabled";
const values=new Map([["sms_api_url","https://transport.invalid/"],["sms_api_key","synthetic"],["sms_sender_id","TEST"]]);
const db={prepare(sql){
 let args;
 return {bind(...a){args=a;return this},
 async first(){
  assert.match(sql,/^SELECT value FROM settings/);
  if(broken&&args[0]===live)throw Error("unavailable");
  return values.has(args[0])?{value:values.get(args[0])}:null;
 },
 async all(){
  assert.match(sql,/^SELECT key, value FROM settings/);
  const results=[...values].map(([key,value])=>({key,value}));
  if(flip)values.set(live,"0");
  return {results};
 },
 async run(){assert.match(sql,/^INSERT INTO system_logs/);audit.push(args);}
 };
}};
const send=policy=>sms.sendSms(db,"01700000000","fixture","invoice:7",policy);
for(const m of ["1","0",null])for(const row of [undefined,"1","0",null,"true"])
 for(const env of [undefined,"","1","0","false"," 1"])for(const vaultPresent of [false,true]){
  values.set(master,m);
  if(row===undefined)values.delete(live);else values.set(live,row);
  const veto=env!==undefined&&env!==""&&env!=="1";
  const legacy=!veto&&m==="1";
  const vault=!veto&&(row===undefined?env==="1":row==="1");
  const manual=legacy&&(vault||(!vaultPresent&&row===undefined&&!env));
  assert.equal(await sms.smsVaultLiveAllowed(db,env),vault);
  for(const [flag,want] of [[false,legacy],[true,manual]]){
   const before=calls.length;
   const result=await send({manual:flag,vaultPresent,deploymentLiveSetting:env});
   assert.equal(result.success,want);
   if(!want)assert.equal(result.skipped,true);
   assert.equal(calls.length-before,Number(want));
   cases++;
  }
 }
values.set(master,"1");values.set(live,"1");
const before=calls.length;
broken=true;
assert.equal((await send({manual:true})).skipped,true);
broken=false;flip=true;
assert.equal((await send({manual:true,deploymentLiveSetting:"1"})).skipped,true);
assert.equal((await sms.notifySuspension(db,"Fixture","01700000000","0")).skipped,true);
assert.equal((await sms.notifyPaymentConfirm(db,"Fixture","01700000000",0,"test","invalid")).skipped,true);
assert.equal(calls.length,before);
assert.equal(audit.length,calls.length);
assert.ok(calls.length>0);
for(const {url,init} of calls){
 assert.equal(url,"https://transport.invalid/");
 assert.equal(init.headers["Idempotency-Key"],"invoice:7");
 assert.equal(init.redirect,"error");
}
assert.doesNotMatch(JSON.stringify(audit),/01700000000|synthetic|fixture/i);
console.log("PASS",cases,"policy cases plus DB failure, final OFF race, notification veto, masked logs and idempotency");

// Execute live-toggle through the actual route. Only SQL doubles and fake re-auth are available.
const route={};
const routeCode=ts.transpileModule(readFileSync("app/routes/api.sms-send.tsx","utf8"),{
 fileName:"api.sms-send.tsx",reportDiagnostics:true,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
});
assert.deepEqual(routeCode.diagnostics,[]);
let actor,reads,revoked,attempts,batches,good;
const root="a".repeat(64);
const fakeDb={prepare(sql){
 return {sql,bind(...args){this.args=args;return this},async first(){
  if(sql.includes("FROM enterprise_staff_scopes"))return null;assert.match(sql,/FROM staff_auth/);return {password_hash:"synthetic",password_salt:"salt",iterations:10};
 },async run(){
  assert.match(sql,/sms-reauth/);return {meta:{changes:++attempts<=5?1:0}};
 }};
},async batch(ops){batches.push(ops)}};
const deps={
 "../lib/auth.server":{isSameOrigin:()=>true,hasPermission:()=>true,verifyPassword:async()=>good,
  getStaffSession:async()=>++reads>1&&revoked?null:actor},
 "../lib/sms":sms,"../lib/sms-log.server":{},"../lib/sms-vault.server":{},"../lib/customer-retention.server":{},
 "../lib/customer-branch-scope.server":{},"../lib/list-layout.server":{},"../lib/ui-table.server":{}
};
runInNewContext(routeCode.outputText,{exports:route,Response,URL,require:name=>{
 assert.ok(Object.hasOwn(deps,name));return deps[name];
}});
async function toggle({role="admin",password="synthetic-password",enabled=true,kill,lose=false,valid=true,prior=0}={}){
 actor={staffId:7,role};reads=0;revoked=lose;attempts=prior;batches=[];good=valid;
 const env={DB:fakeDb,PAYMENT_POLICY_MODE:"owner_standalone",SMS_VAULT_ROOT_KEY:root,SMS_VAULT_LIVE_ENABLED:kill};
 const request=new Request("https://fixture.invalid/api/sms-send",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"live-toggle",enabled,password})});
 const result=await route.action({context:{cloudflare:{env}},request,params:{}});
 if(!result.ok)assert.equal(batches.length,0);
 else{
  assert.equal(batches.length,1);assert.equal(batches[0].length,2);
  const [save,log]=batches[0];assert.match(save.sql,/INSERT INTO settings/);
  assert.equal(save.args[0],live);assert.equal(save.args[1],enabled?"1":"0");
  assert.match(log.sql,/sms-settings/);assert.equal(log.args[1],7);
  assert.equal(JSON.parse(log.args[0]).enabled,enabled);
  assert.ok((!password||!log.args[0].includes(password))&&!log.args[0].includes(root));
 }
 return result.status;
}
for(const [opts,status] of [[{role:"manager"},403],[{password:""},200],[{valid:false},200],[{lose:true},403],
 [{prior:5},200],[{kill:"0"},403],[{kill:"false"},403],[{enabled:"1"},400],[{},200],[{role:"super_admin",kill:"0",enabled:false},200]])
 assert.equal(await toggle(opts),status);
console.log("PASS 10 real route toggle cases including session checks, revocation, no re-prompt, veto and batched audit");

// Include the outage notice route in the existing SMS QA gate.
const {execFileSync}=await import("node:child_process");
execFileSync(process.execPath,["scripts/test-outage-notices.cjs"],{stdio:"inherit"});
