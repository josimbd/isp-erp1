// One-time codes for staff, admins and clients. Synthetic accounts only.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
const require=createRequire(import.meta.url),{build}=require("esbuild");
const source=`export * from "./app/lib/client-recovery.server";
export {sendRecoveryCode,canSendCode} from "./app/lib/recovery-code.server";
export * from "./app/lib/otp-settings.server";
export {sendCode,sendOtpEmail,otpEmailConfigured,managedOtpEmailStatus,saveManagedOtpEmail} from "./app/lib/send-code.server";
export {action as ask} from "./app/routes/api.password-reset.request";`;
const out=await build({stdin:{contents:source,resolveDir:process.cwd(),loader:"ts"},bundle:true,format:"esm",platform:"neutral",write:false,external:["cloudflare:*"],mainFields:["module","main"]});
const lib=await import("data:text/javascript;base64,"+Buffer.from(out.outputFiles[0].text).toString("base64"));
const store=new Map(),CACHE={get:async k=>store.get(k)??null,put:async(k,v)=>void store.set(k,v),delete:async k=>void store.delete(k),list:async()=>({keys:[],list_complete:true})};
const writes=[],DB={prepare:sql=>({bind:(...args)=>({
 first:async()=>/customer_portal_auth/.test(sql)&&String(args[0]).toUpperCase()==="C100"?{id:7,phone:["0170","0000","009"].join(""),email:"client@example.invalid"}:null,
 run:async()=>(writes.push(sql),{meta:{changes:1}})})})};
let mailDown=false,sent=[];
const real=globalThis.fetch;
globalThis.fetch=async(url,options)=>{if(mailDown&&String(url).includes("resend"))return new Response(null,{status:500});sent.push({url:String(url),body:JSON.parse(options.body)});return new Response(null,{status:200});};
const env={DB,CACHE,RESEND_API_KEY:"synthetic",EMAIL_FROM:"no-reply@example.invalid",SMS_GATEWAY_URL:"https://sms.example.invalid/send",SMS_GATEWAY_TOKEN:"synthetic"};
const request=()=>new Request("https://erp.example.invalid/api",{method:"POST",headers:{"CF-Connecting-IP":"192.0.2.1"}});
const codeIn=message=>JSON.stringify(message.body).match(/is (\d{6})/)[1];
try{
 assert.equal(lib.canSendCode({DB}),false);
 // Telegram costs nothing, so a linked chat is tried before email.
 const botEnv={...env,TELEGRAM_BOT_TOKEN:"synthetic"};
 assert.equal(await lib.sendRecoveryCode(botEnv,{email:"staff@example.invalid",telegram:"777"},"123456"),true);
 assert.match(sent.at(-1).url,/api\.telegram\.org/);assert.equal(sent.at(-1).body.chat_id,"777");
 assert.equal(await lib.sendRecoveryCode(botEnv,{email:"staff@example.invalid"},"123456"),true);
 assert.match(sent.at(-1).url,/resend/);sent=[];assert.equal(lib.canSendCode(env),true);
 const unknown=await lib.requestClientCode(env,request(),"NOBODY");assert.equal(unknown.status,200);assert.equal(sent.length,0);
 const asked=await lib.requestClientCode(env,request(),"c100");
 assert.deepEqual(await asked.json(),await unknown.json(),"the answer never says whether an account exists");
 assert.match(sent[0].url,/resend/,"the free channel goes first");
 const code=codeIn(sent[0]),wrong=code==="000000"?"111111":"000000",fresh=["synthetic","fresh","1"].join("-");
 assert.equal((await lib.completeClientReset(env,request(),"C100",wrong,fresh)).status,400);
 assert.equal(writes.length,0);
 assert.equal((await lib.completeClientReset(env,request(),"C100",code,fresh)).status,200);
 assert.ok(writes.some(sql=>/customer_portal_auth/.test(sql)));
 assert.equal((await lib.completeClientReset(env,request(),"C100",code,fresh)).status,400,"a code works once");
 for(let i=0;i<2;i++)await lib.completeClientReset(env,request(),"C100",wrong,fresh);
 assert.equal((await lib.completeClientReset(env,request(),"C100",wrong,fresh)).status,429);
 mailDown=true;sent=[];
 assert.equal(await lib.sendRecoveryCode(env,{email:"a@example.invalid",mobile:["0170","0000","009"].join("")},"123456"),true);
 assert.match(sent[0].url,/sms\.example/,"a failed email falls through to SMS");
 sent=[];assert.equal(await lib.sendRecoveryCode(env,{email:"a@example.invalid"},"123456"),false,"an email check never goes to a phone");
 assert.equal(sent.length,0);

 // Channels typed in the ERP: encrypted, never read back, and used before the default.
 const rows=new Map(),kept={prepare:sql=>({bind:(...args)=>({sql,args,first:async()=>rows.has(args[0])?{value:rows.get(args[0])}:null})}),batch:async list=>{for(const s of list)if(/INSERT INTO settings/.test(s.sql))rows.set(s.args[0],s.args[1]);return [];}};
 const own={...env,DB:kept,SMS_VAULT_ROOT_KEY:"ab".repeat(32)},url="https://own-sms.example.invalid/send";
 assert.equal(await lib.saveChannel(own,1,"sms",{url:"http://plain.invalid",token:"synthetic-own"}),400);
 assert.equal(await lib.saveChannel(own,1,"pigeon",{}),400);
 assert.equal(await lib.saveChannel({...own,SMS_VAULT_ROOT_KEY:undefined},1,"sms",{url,token:"synthetic-own"}),503);
 assert.equal(await lib.saveChannel(own,1,"sms",{url,token:"synthetic-own"}),200);
 assert.ok(![...rows.values()].join("").includes("own-sms"),"stored encrypted");
 assert.deepEqual(await lib.channelStatus(own),{email:false,whatsapp:false,sms:true,telegram:false});
 mailDown=false;sent=[];await lib.sendRecoveryCode(own,{email:"a@example.invalid",mobile:["0170","0000","009"].join("")},"123456");
 assert.match(sent[0].url,/own-sms/,"the installation's own channel goes before the default");
 sent=[];await lib.sendRecoveryCode(own,{email:"a@example.invalid"},"123456");assert.match(sent[0].url,/resend/,"default where it has none");
 assert.equal(await lib.saveChannel(own,1,"sms",null),200);assert.equal((await lib.channelStatus(own)).sms,false);

 // Production-only dedicated sender, explicit verified-address CF fallback, and
 // atomic local quota. All provider requests are stubbed; no actual email.
 const quota=new DatabaseSync(":memory:");
 quota.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER);
 CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER,revoked_after_ms INTEGER);
 CREATE TABLE staff_auth_session_records(staff_id INTEGER,tenant_id TEXT,session_digest TEXT,created_at_ms INTEGER,expires_at_ms INTEGER,revoked_at_ms INTEGER);
 CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT);
 INSERT INTO staff VALUES(1,'super_admin',1),(2,'staff',1);`);
 const now=Date.now(),digest="a".repeat(64);
 quota.prepare("INSERT INTO staff_auth_session_records VALUES(1,'owner_standalone',?,?,?,NULL)").run(digest,now-1000,now+600000);
 quota.prepare("INSERT INTO staff_auth_session_records VALUES(2,'owner_standalone',?,?,?,NULL)").run(digest,now-1000,now+600000);
 const mailDb={prepare:sql=>({bind:(...args)=>({sql,args,first:async()=>quota.prepare(sql).get(...args)??null,
 run:async()=>({meta:{changes:Number(quota.prepare(sql).run(...args).changes)}})})}),
 batch:async ops=>{quota.exec("BEGIN");try{const result=ops.map(op=>({meta:{changes:Number(quota.prepare(op.sql).run(...op.args).changes)}}));quota.exec("COMMIT");return result;}catch(e){quota.exec("ROLLBACK");throw e;}}};

 let cfSent=[],rsSent=[],mode=200;
 const adapter=async(url,options)=>{rsSent.push({url,headers:options.headers,body:JSON.parse(options.body)});if(mode==="timeout")throw Error("unknown");return new Response(null,{status:mode});};
 const managed={DB:mailDb,PAYMENT_POLICY_MODE:"owner_standalone",STAFF_SESSION_D1_MODE:"authoritative",OTP_EMAIL_ENABLED:"true",OTP_EMAIL_FROM_NAME:"Synthetic ISP",OTP_CLOUDFLARE_VERIFIED:"true",OTP_EMAIL_DAILY_CAP:"40",OTP_RESEND_API_KEY:"synthetic-dedicated",OTP_RESEND_FROM:"otp@example.invalid",OTP_EMAIL_CF:{send:async message=>{cfSent.push(message);return {messageId:"synthetic"};}},OTP_CLOUDFLARE_FROM:"staff@example.invalid",OTP_CLOUDFLARE_RECIPIENTS:"owner@example.invalid"};
 const message={to:"owner@example.invalid",subject:"Code",text:"Synthetic code"};
 assert.equal(lib.otpEmailConfigured(managed),true);
 assert.equal(lib.otpEmailConfigured({...managed,OTP_EMAIL_ENABLED:"false"}),false);
 assert.equal(lib.otpEmailConfigured({...managed,JOSLINK_HOSTED_TENANT:"other"}),false);
 assert.equal(await lib.sendOtpEmail(managed,message,adapter),"rejected");assert.equal(rsSent.length,0,"default OFF");
 const policy={enabled:true,resendOn:true,cloudflareOn:true,dailyCap:40,revision:0,senderName:"Synthetic ISP"};
 assert.equal((await lib.managedOtpEmailStatus(managed)).senderName,"Synthetic ISP");
 assert.equal(await lib.saveManagedOtpEmail(managed,1,digest,{...policy,senderName:"Unsafe\r\nBcc:test@example.invalid"},now),400);
 assert.equal(await lib.saveManagedOtpEmail(managed,2,digest,policy,now),409,"non-owner SQL fence");
 assert.equal(await lib.saveManagedOtpEmail({...managed,OTP_CLOUDFLARE_VERIFIED:"false"},1,digest,policy,now),400,"cannot enable unverified Cloudflare");
 assert.equal(await lib.saveManagedOtpEmail(managed,1,digest,policy,now),200);
 assert.equal(await lib.saveManagedOtpEmail(managed,1,digest,policy,now),409,"stale revision denied");
 const publicPolicy=await lib.managedOtpEmailStatus(managed);
 assert.equal(publicPolicy.revision,1);assert.equal(publicPolicy.resendReady,true);assert.equal(publicPolicy.cloudflareReady,true);
 assert.ok(!JSON.stringify(publicPolicy).includes("synthetic-dedicated"));
 quota.prepare("UPDATE staff_auth_session_records SET revoked_at_ms=? WHERE staff_id=1").run(now);
 assert.equal(await lib.saveManagedOtpEmail(managed,1,digest,{...policy,revision:1,dailyCap:39},now),409,"revoked session denied");
 quota.exec("UPDATE staff_auth_session_records SET revoked_at_ms=NULL WHERE staff_id=1");
 assert.equal(await lib.sendOtpEmail(managed,message,adapter),"accepted");
 assert.equal(rsSent.at(-1).headers.Authorization,"Bearer synthetic-dedicated");assert.equal(rsSent.at(-1).body.from,"Synthetic ISP <otp@example.invalid>");assert.equal(cfSent.length,0);
 mode=429;
 assert.equal(await lib.sendOtpEmail(managed,message,adapter),"accepted");assert.equal(cfSent.length,1);
 assert.deepEqual(cfSent[0].from,{email:"staff@example.invalid",name:"Synthetic ISP"});assert.equal(cfSent[0].to,message.to);
 assert.equal(await lib.sendOtpEmail(managed,{...message,to:"other@example.invalid"},adapter),"rejected");assert.equal(cfSent.length,1);
 for(const unknown of [500,408,409,"timeout"]){mode=unknown;assert.equal(await lib.sendOtpEmail(managed,message,adapter),"unknown");assert.equal(cfSent.length,1);}
 mode=422;assert.equal(await lib.sendOtpEmail(managed,message,adapter),"rejected");assert.equal(cfSent.length,1);
 mode=200;
 const before=rsSent.length;
 assert.equal(await lib.sendOtpEmail({...managed,OTP_EMAIL_DAILY_CAP:"0"},message,adapter),"rejected");assert.equal(rsSent.length,before);
 assert.equal(await lib.sendOtpEmail({...managed,DB:undefined},message,adapter),"rejected");
 const actual=Number(quota.prepare("SELECT value FROM settings WHERE key='otp_email_daily_quota_v1'").get().value.split(":")[1]);
 const cap=actual+2;
 assert.equal(await lib.saveManagedOtpEmail(managed,1,digest,{...policy,dailyCap:cap,revision:1,senderName:"Synthetic Updated"},now),200);
 const results=await Promise.all(Array.from({length:6},()=>lib.sendOtpEmail(managed,message,adapter)));
 assert.equal(results.filter(x=>x==="accepted").length,2);assert.equal(rsSent.length,before+2);assert.equal(rsSent.at(-1).body.from,"Synthetic Updated <otp@example.invalid>");
 // No managed key can accidentally be used by the legacy invoice key path.
 assert.equal(await lib.sendOtpEmail({...managed,OTP_EMAIL_ENABLED:"false"},message,adapter),"rejected");

 // Owner's managed staff link and client recovery use only stored addresses.
 // Reset links follow the requesting installation; no external URL from config.
 quota.exec("DELETE FROM settings WHERE key='otp_email_daily_quota_v1'");
 assert.equal(await lib.saveManagedOtpEmail(managed,1,digest,{...policy,dailyCap:40,revision:2},now),200);
 // An OFF between primary rejection and second claim must prevent fallback.
 const cfBefore=cfSent.length;
 const changing=async()=>{assert.equal(await lib.saveManagedOtpEmail(managed,1,digest,{...policy,enabled:false,revision:3},now),200);return new Response(null,{status:429});};
 assert.equal(await lib.sendOtpEmail(managed,message,changing),"rejected");assert.equal(cfSent.length,cfBefore);
 assert.equal(await lib.saveManagedOtpEmail(managed,1,digest,{...policy,resendOn:true,cloudflareOn:false,revision:4},now),200);
 const records=[];
 const recoveryDb={prepare:sql=>sql.includes("otp_email_daily_quota_v1")||sql.includes("SELECT value FROM settings WHERE key=?")?mailDb.prepare(sql):({bind:(...args)=>({
  first:async()=>sql.includes("FROM staff WHERE")&&args[0]==="staff@example.invalid"?{id:11,name:"Synthetic",email:"staff@example.invalid",phone:""}:sql.includes("customer_portal_auth")&&String(args[0]).toUpperCase()==="C100"?{id:7,phone:["0170","0000","009"].join(""),email:"client@example.invalid"}:null,
  run:async()=>(records.push({sql,args}),{meta:{changes:1}})
 })})};
 const recoveryEnv={...managed,DB:recoveryDb,CACHE,APP_BASE_URL:"https://other.example.invalid"};
 globalThis.fetch=adapter;mode=200;rsSent=[];
 const staffRequest=new Request("https://erp.example.invalid/api",{method:"POST",headers:{Origin:"https://erp.example.invalid","Content-Type":"application/json","CF-Connecting-IP":"192.0.2.2"},body:JSON.stringify({channel:"email",identity:"staff@example.invalid"})});
 const staffReset=await lib.ask({request:staffRequest,context:{cloudflare:{env:recoveryEnv}}});
 assert.equal(staffReset.status,200);
 assert.equal(rsSent.length,1);assert.deepEqual(rsSent[0].body.to,["staff@example.invalid"]);
 assert.match(rsSent[0].body.text,/https:\/\/erp\.example\.invalid\/forgot-password/);assert.ok(!rsSent[0].body.html.includes("other.example.invalid"));
 assert.ok(records.some(row=>row.sql.includes("INSERT INTO staff_password_resets")));
 store.clear();rsSent=[];
 const managedClient=await lib.requestClientCode(recoveryEnv,request(),"C100");
 assert.equal(managedClient.status,200);assert.deepEqual(rsSent[0].body.to,["client@example.invalid"]);
 const otp=codeIn(rsSent[0]);
 assert.equal((await lib.completeClientReset(recoveryEnv,request(),"C100",otp,"new-synthetic-password")).status,200);
 mode="timeout";rsSent=[];store.clear();
 await lib.requestClientCode(recoveryEnv,request(),"C100");
 assert.equal(rsSent.length,1,"unknown acceptance does not trigger another send");
 assert.ok(store.has("auth:client-reset:7"),"uncertain mail may still deliver a valid code until expiry");
 // The optional REST lane avoids publishing existing infrastructure bindings.
 // Only the private validated account and Email Sending Write secret are used.
 quota.exec("DELETE FROM settings WHERE key='otp_email_daily_quota_v1'");
 const privateRest={...managed,OTP_EMAIL_CF:undefined,OTP_CLOUDFLARE_ACCOUNT_ID:"c".repeat(32),OTP_CLOUDFLARE_API_TOKEN:"synthetic-sending-only"};
 assert.equal(await lib.saveManagedOtpEmail(privateRest,1,digest,{...policy,resendOn:false,cloudflareOn:true,revision:5},now),200);
 const restCalls=[];
 const restProvider=async(url,options)=>{restCalls.push({url,headers:options.headers,body:JSON.parse(options.body),redirect:options.redirect});return Response.json({success:true,result:{message_id:"synthetic-id",queued:[message.to],delivered:[],permanent_bounces:[],suppressed_recipients:[]}});};
 assert.equal(await lib.sendOtpEmail(privateRest,message,restProvider),"accepted");
 assert.equal(restCalls[0].url,"https://api.cloudflare.com/client/v4/accounts/"+"c".repeat(32)+"/email/sending/send");
 assert.equal(restCalls[0].headers.Authorization,"Bearer synthetic-sending-only");assert.deepEqual(restCalls[0].body.from,{address:"staff@example.invalid",name:"Synthetic ISP"});assert.equal(restCalls[0].redirect,"error");
 assert.equal(await lib.sendOtpEmail(privateRest,{...message,to:"other@example.invalid"},restProvider),"rejected");assert.equal(restCalls.length,1);
 assert.equal(await lib.sendOtpEmail({...privateRest,OTP_CLOUDFLARE_VERIFIED:"false"},message,restProvider),"rejected");
 assert.equal(await lib.sendOtpEmail({...privateRest,OTP_CLOUDFLARE_ACCOUNT_ID:"invalid"},message,restProvider),"rejected");assert.equal(restCalls.length,1);
 assert.equal(await lib.sendOtpEmail(privateRest,message,async()=>Response.json({success:true,result:{message_id:"synthetic-id",queued:[],delivered:[],permanent_bounces:[message.to]}})),"rejected");
 assert.equal(await lib.sendOtpEmail(privateRest,message,async()=>Response.json({success:true,result:{message_id:"synthetic-id"}})),"unknown");
 quota.close();
}finally{globalThis.fetch=real;}
console.log("PASS recovery codes: free channel first, fallbacks, client reset, single use and limits");

// One actual Workers/D1 fixture proves conditional policy+audit writes and
// quota reservations use D1 semantics, not only the in-memory SQLite adapter.
const {Miniflare,convertV4MiniflareOptions}=require("miniflare");
const workerSource=`import {saveManagedOtpEmail,sendOtpEmail,managedOtpEmailStatus} from "./app/lib/send-code.server";
export default {async fetch(request,bindings){
 const DB=bindings.DB, now=Date.now(), digest="b".repeat(64);
 await DB.batch([
  DB.prepare("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT DEFAULT CURRENT_TIMESTAMP)"),
  DB.prepare("CREATE TABLE staff(id INTEGER PRIMARY KEY,role TEXT,is_active INTEGER)"),
  DB.prepare("CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER,revoked_after_ms INTEGER)"),
  DB.prepare("CREATE TABLE staff_auth_session_records(staff_id INTEGER,tenant_id TEXT,session_digest TEXT,created_at_ms INTEGER,expires_at_ms INTEGER,revoked_at_ms INTEGER)"),
  DB.prepare("CREATE TABLE erp_audit_logs(actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT)"),
  DB.prepare("INSERT INTO staff VALUES(1,'super_admin',1)"),
  DB.prepare("INSERT INTO staff_auth_session_records VALUES(1,'owner_standalone',?,?,?,NULL)").bind(digest,now-1000,now+600000)
 ]);
 const env={DB,PAYMENT_POLICY_MODE:"owner_standalone",STAFF_SESSION_D1_MODE:"authoritative",OTP_EMAIL_ENABLED:"true",OTP_RESEND_API_KEY:"synthetic",OTP_RESEND_FROM:"otp@example.invalid"};
 let submitted=0;
 const transport=async()=>{submitted++;return new Response(null,{status:200});};
 const mail={to:"owner@example.invalid",subject:"Synthetic",text:"Synthetic"};
 const policy={enabled:true,resendOn:true,cloudflareOn:false,dailyCap:2,revision:0,senderName:"Synthetic ISP"};
 const before=await sendOtpEmail(env,mail,transport);
 const saved=await saveManagedOtpEmail(env,1,digest,policy,now);
 const stale=await saveManagedOtpEmail(env,1,digest,policy,now);
 const attempts=await Promise.all(Array.from({length:4},()=>sendOtpEmail(env,mail,transport)));
 const audits=await DB.prepare("SELECT count(*) n FROM erp_audit_logs").first();
 const status=await managedOtpEmailStatus(env);
 const switched=await saveManagedOtpEmail(env,1,digest,{...policy,enabled:false,revision:1},now);
 const after=await sendOtpEmail(env,mail,transport);
 await DB.prepare("UPDATE staff_auth_session_records SET revoked_at_ms=? WHERE staff_id=1").bind(now).run();
 const revoked=await saveManagedOtpEmail(env,1,digest,{...policy,revision:2},now);
 return Response.json({before,saved,stale,attempts,submitted,audits:audits.n,statusRevision:status.revision,switched,after,revoked});
}};`;
const workerdBundle=await build({stdin:{contents:workerSource,resolveDir:process.cwd(),loader:"ts"},bundle:true,format:"esm",platform:"neutral",write:false,external:["cloudflare:*"]});
const options={modules:true,script:workerdBundle.outputFiles[0].text,compatibilityDate:"2026-10-23",d1Databases:["DB"]};
const fixture=new Miniflare(convertV4MiniflareOptions?convertV4MiniflareOptions(options):options);
try{
 const response=await fixture.dispatchFetch("https://fixture.invalid/");
 const raw=await response.text();assert.equal(response.status,200,raw);
 const result=JSON.parse(raw);
 assert.equal(result.before,"rejected");assert.equal(result.saved,200);assert.equal(result.stale,409);
 assert.equal(result.attempts.filter(value=>value==="accepted").length,2);
 assert.equal(result.submitted,2);assert.equal(result.audits,1);assert.equal(result.statusRevision,1);
 assert.equal(result.switched,200);assert.equal(result.after,"rejected");assert.equal(result.revoked,409);
 console.log("PASS Workers/D1 managed email policy: OFF default, atomic owner/audit fence, concurrent cap, revision, revoked session");
}finally{await fixture.dispose();}
