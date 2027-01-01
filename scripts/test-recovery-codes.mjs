// One-time codes for staff, admins and clients. Synthetic accounts only.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url),{build}=require("esbuild");
const source=`export * from "./app/lib/client-recovery.server";
export {sendRecoveryCode,canSendCode} from "./app/lib/recovery-code.server";
export * from "./app/lib/otp-settings.server";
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
}finally{globalThis.fetch=real;}
console.log("PASS recovery codes: free channel first, fallbacks, client reset, single use and limits");
