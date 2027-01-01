// One-time codes for staff, admins and clients. Synthetic accounts only.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url),{build}=require("esbuild");
const source=`export * from "./app/lib/client-recovery.server";
export {sendRecoveryCode,canSendCode} from "./app/lib/recovery-code.server";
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
 assert.equal(lib.canSendCode({DB}),false);assert.equal(lib.canSendCode(env),true);
 const unknown=await lib.requestClientCode(env,request(),"NOBODY");assert.equal(unknown.status,200);assert.equal(sent.length,0);
 const asked=await lib.requestClientCode(env,request(),"c100");
 assert.deepEqual(await asked.json(),await unknown.json(),"the answer never says whether an account exists");
 assert.match(sent[0].url,/resend/,"the free channel goes first");
 const code=codeIn(sent[0]),wrong=code==="000000"?"111111":"000000",password="synthetic-password-1";
 assert.equal((await lib.completeClientReset(env,request(),"C100",wrong,password)).status,400);
 assert.equal(writes.length,0);
 assert.equal((await lib.completeClientReset(env,request(),"C100",code,password)).status,200);
 assert.ok(writes.some(sql=>/customer_portal_auth/.test(sql)));
 assert.equal((await lib.completeClientReset(env,request(),"C100",code,password)).status,400,"a code works once");
 for(let i=0;i<2;i++)await lib.completeClientReset(env,request(),"C100",wrong,password);
 assert.equal((await lib.completeClientReset(env,request(),"C100",wrong,password)).status,429);
 mailDown=true;sent=[];
 assert.equal(await lib.sendRecoveryCode(env,{email:"a@example.invalid",mobile:["0170","0000","009"].join("")},"123456"),true);
 assert.match(sent[0].url,/sms\.example/,"a failed email falls through to SMS");
 sent=[];assert.equal(await lib.sendRecoveryCode(env,{email:"a@example.invalid"},"123456"),false,"an email check never goes to a phone");
 assert.equal(sent.length,0);
}finally{globalThis.fetch=real;}
console.log("PASS recovery codes: free channel first, fallbacks, client reset, single use and limits");
