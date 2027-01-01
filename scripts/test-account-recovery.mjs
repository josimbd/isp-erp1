// Real recovery routes against the real schema and migrations in memory. The
// gateways are doubles, so no message leaves this process. Synthetic accounts.
import assert from "node:assert/strict";
import fs from "node:fs";
import {createRequire} from "node:module";
import {DatabaseSync} from "node:sqlite";
import {build} from "esbuild";

const sent=[];let smsWorks=true,mailStatus=200;
const text=(await build({stdin:{resolveDir:process.cwd(),contents:`export * as ask from "./app/routes/api.password-reset.request";export * as finish from "./app/routes/api.password-reset.complete";
 export {hashPassword,verifyPassword} from "./app/lib/auth.server";`},bundle:true,write:false,platform:"node",format:"cjs",jsx:"automatic",loader:{".css":"empty"},external:["react","react/*","react-router"],
 plugins:[{name:"gateway-doubles",setup(b){
  b.onResolve({filter:/\/ui-settings\.server$/},a=>/account-recovery/.test(a.importer)?{path:"brand",namespace:"double"}:undefined);
  b.onLoad({filter:/.*/,namespace:"double"},()=>({contents:`export const published=async()=>({config:{branding:{companyName:"Fixture ISP"}}});`}));
 }}]})).outputFiles[0].text;
const loaded={exports:{}};new Function("module","exports","require",text)(loaded,loaded.exports,createRequire(import.meta.url));
const app=loaded.exports;

const sql=new DatabaseSync(":memory:");sql.exec(fs.readFileSync("schema.sql","utf8"));
for(const c of ["expire_date TEXT","client_code TEXT","username TEXT","billing_status TEXT","mikrotik_router_id INTEGER","client_type TEXT","billing_start_month TEXT","protocol_type TEXT"])try{sql.exec("ALTER TABLE customers ADD COLUMN "+c);}catch{/* present */}
for(const f of fs.readdirSync("migrations").filter(f=>f.endsWith(".sql")).sort())try{sql.exec(fs.readFileSync("migrations/"+f,"utf8"));}catch(e){if(/account-recovery/.test(f))throw e;}
sql.exec(fs.readFileSync("migrations/2027-01-02-account-recovery.sql","utf8")); // safe twice
const DB={prepare(q){let args=[];const o={bind(...v){args=v;return o;},first:async()=>sql.prepare(q).get(...args)??null,all:async()=>({results:sql.prepare(q).all(...args)}),run:async()=>({success:true,meta:{changes:Number(sql.prepare(q).run(...args).changes)}})};return o;},
 async batch(items){sql.exec("BEGIN");try{const out=[];for(const i of items)out.push(await i.run());sql.exec("COMMIT");return out;}catch(e){sql.exec("ROLLBACK");throw e;}}};
const kv=new Map(),CACHE={get:async k=>kv.get(k)??null,put:async(k,v)=>void kv.set(k,v),delete:async k=>void kv.delete(k),list:async({prefix})=>({keys:[...kv.keys()].filter(k=>k.startsWith(prefix)).map(name=>({name})),list_complete:true})};
const env={DB,CACHE,EMAIL_FROM:"erp@example.invalid",SMS_GATEWAY_URL:"https://sms.example.invalid/send",SMS_GATEWAY_TOKEN:"fixture"};
globalThis.fetch=async(url,init)=>{const b=JSON.parse(init.body);
 if(String(url)===env.SMS_GATEWAY_URL){sent.push({via:"sms",to:b.to,message:b.message});return new Response("{}",{status:smsWorks?200:500});}
 if(String(url).startsWith("https://api.telegram.org/")){sent.push({via:"telegram",to:b.chat_id,message:b.text});return new Response("{}");}
 assert.equal(url,"https://api.resend.com/emails");sent.push({via:"email",to:b.to[0],message:b.text,from:b.from});return new Response("{}",{status:mailStatus});};

const mobile=tail=>["017","22000",tail].join(""),old="fixture old password",fresh="fixture new password";
const h=await app.hashPassword(old);
const staff=(id,role,phone,login,{active=1,enabled=1}={})=>{
 sql.prepare("INSERT INTO staff(id,name,email,role,phone,is_active) VALUES(?,?,?,?,?,?)").run(id,"Staff "+id,`staff${id}@example.invalid`,role,phone,active);
 sql.prepare("INSERT INTO staff_auth(staff_id,password_hash,password_salt,iterations) VALUES(?,?,?,?)").run(id,h.passwordHash,h.passwordSalt,h.iterations);
 sql.prepare("INSERT INTO hrm_staff_account_controls(staff_id,login_id,login_enabled) VALUES(?,?,?)").run(id,login,enabled);
};
const client=(id,code,phone,email=null,enabled=1)=>{
 sql.prepare("INSERT INTO customers(id,name,client_code,phone,email,status) VALUES(?,?,?,?,?,'active')").run(id,"Client "+id,code,phone,email);
 sql.prepare("INSERT INTO customer_portal_auth(customer_id,password_hash,password_salt,iterations,is_enabled) VALUES(?,?,?,?,?)").run(id,h.passwordHash,h.passwordSalt,h.iterations,enabled);
};
staff(901,"super_admin",mobile("901"),"owner.one");staff(902,"staff","+88"+mobile("902"),"pop.two");staff(903,"staff",mobile("903"),"locked.three",{enabled:0});staff(904,"staff",null,"nophone.four");
client(951,"CL-951",mobile("951"),"client951@example.invalid");client(952,"CL-952",mobile("955"));client(953,"CL-953",mobile("955"));client(954,"CL-954",mobile("954"),null,0);

const origin="https://erp.example.invalid";let ip=1;
const call=(route,body,from=origin,address="198.51.100."+(ip++%250+1))=>route.action({context:{cloudflare:{env}},params:{},request:new Request(origin+"/x",{method:"POST",headers:{Origin:from,"Content-Type":"application/json","CF-Connecting-IP":address},body:JSON.stringify(body)})});
const ask=async(identity,purpose="password",...rest)=>{sent.length=0;const r=await call(app.ask,{identity,purpose},...rest);return {status:r.status,body:await r.json(),sent:[...sent]};};
const finish=async(request_id,code,password=fresh)=>(await call(app.finish,{request_id,code,password})).status;
const codeIn=m=>/\b(\d{6})\b/.exec(m.message)[1];
const opens=async(table,key,id,password)=>{const r=sql.prepare(`SELECT * FROM ${table} WHERE ${key}=?`).get(id);return app.verifyPassword(password,r.password_hash,r.password_salt,r.iterations);};

// 1. Staff, POP and client accounts reset by ID, mobile or email; old password stops working.
for(const [identity,to,table,key,id] of [["owner.one",mobile("901"),"staff_auth","staff_id",901],[mobile("902"),mobile("902"),"staff_auth","staff_id",902],
 ["STAFF904@example.invalid","staff904@example.invalid","staff_auth","staff_id",904],["cl-951",mobile("951"),"customer_portal_auth","customer_id",951]]){
 env.RESEND_API_KEY=to.includes("@")?"fixture":"";
 const a=await ask(identity);assert.equal(a.status,200);assert.equal(a.sent.length,1,identity);assert.equal(a.sent[0].to,to);assert.match(a.sent[0].message,/^Fixture ISP: /);
 const code=codeIn(a.sent[0]);assert.ok(!JSON.stringify(sql.prepare("SELECT * FROM account_recovery_codes").all()).includes(a.body.request_id),"The request key is never stored");
 assert.equal(await finish(a.body.request_id,code),200,identity);
 assert.equal(await opens(table,key,id,fresh),true);assert.equal(await opens(table,key,id,old),false);
 assert.equal(await finish(a.body.request_id,code),400,"A code works once");
}
assert.ok(sql.prepare("SELECT revoked_after_ms r FROM hrm_staff_account_controls WHERE staff_id=901").get().r>0,"Old sessions are cut off");
// 1b. Free channels go first: a linked Telegram, then email; SMS only when they are missing or fail.
env.RESEND_API_KEY="fixture";assert.equal((await ask("pop.two")).sent[0].via,"email");
env.TELEGRAM_BOT_TOKEN="fixture";sql.exec("INSERT INTO settings(key,value) VALUES('telegram_staff_902','777')");assert.equal((await ask("pop.two")).sent[0].via,"telegram");
env.TELEGRAM_BOT_TOKEN="";env.RESEND_API_KEY="";sql.exec("DELETE FROM account_recovery_codes WHERE account_id=902");
// 2. Unknown, locked and closed accounts get the same answer and no message.
const known=(await ask("owner.one")).body;
for(const identity of ["nobody.here",mobile("903"),"CL-954",mobile("999")]){
 const a=await ask(identity);assert.equal(a.status,200);assert.equal(a.sent.length,0,identity);
 assert.deepEqual(Object.keys(a.body),Object.keys(known));assert.equal(a.body.message,known.message);assert.equal(await finish(a.body.request_id,"123456"),400);
}
// 3. A shared mobile never resets a guess: its owner receives the IDs to choose from.
{const a=await ask(mobile("955"));assert.equal(a.sent.length,1);assert.match(a.sent[0].message,/CL-952, CL-953/);assert.doesNotMatch(a.sent[0].message,/\b\d{6}\b/);}
// 4. Forgotten ID goes only to the typed mobile or email on file.
{const a=await ask(mobile("951"),"login_id");assert.match(a.sent[0].message,/CL-951/);assert.equal(a.body.request_id,undefined);assert.equal((await ask("CL-951","login_id")).sent.length,0);}
// 5. Five wrong tries end the code; a newer code replaces an older one; expired codes fail.
{const a=await ask("pop.two"),code=codeIn(a.sent[0]),wrong=code==="000000"?"000001":"000000";
 for(let i=0;i<5;i++)assert.equal(await finish(a.body.request_id,wrong),400);assert.equal(await finish(a.body.request_id,code),400);
 const b=await ask("pop.two"),c=await ask("pop.two");assert.equal(await finish(b.body.request_id,codeIn(b.sent[0])),400);
 sql.exec("UPDATE account_recovery_codes SET expires_at=datetime('now','-1 minute') WHERE used_at IS NULL");assert.equal(await finish(c.body.request_id,codeIn(c.sent[0])),400);}
// 6. An account locked after the code was sent cannot use it.
{env.RESEND_API_KEY="fixture";const a=await ask("nophone.four");env.RESEND_API_KEY="";sql.exec("UPDATE hrm_staff_account_controls SET login_enabled=0 WHERE staff_id=904");assert.equal(await finish(a.body.request_id,codeIn(a.sent[0])),400);}
// 7. Limits by typed identity and by address, origin check, short password.
{let last;for(let i=0;i<6;i++)last=await ask("limit.me");assert.equal(last.status,429);
 for(let i=0;i<21;i++)last=await ask("spread."+i,"password",origin,"203.0.113.9");assert.equal(last.status,429);
 assert.equal((await ask("owner.one","password","https://evil.invalid")).status,403);assert.equal(await finish(known.request_id,"123456","short"),400);}
// 8. Failed gateway cancels the code. With nothing switched on the page says so.
{smsWorks=false;sql.exec("DELETE FROM staff_password_reset_attempts;DELETE FROM account_recovery_codes");
 const a=await ask("owner.one");assert.equal(await finish(a.body.request_id,codeIn(a.sent[0])),400);assert.equal(sql.prepare("SELECT count(*) n FROM system_logs WHERE message LIKE 'Account recovery%'").get().n,1);
 env.SMS_GATEWAY_URL="";
 const ways=await (await app.ask.loader({context:{cloudflare:{env}}})).json();assert.deepEqual(ways,{sms:false,email:false,telegram:false});assert.equal((await ask("owner.one")).status,503);}
console.log("PASS account recovery: staff, POP and client reset and ID lookup, neutral answers, limits, lockouts and gateway failure");

// Primary managed email integrates with the new unified recovery; there are
// no legacy password-reset links, nor any send to an unrecorded address.
sql.exec("DELETE FROM staff_password_reset_attempts;DELETE FROM account_recovery_codes");
Object.assign(env,{PAYMENT_POLICY_MODE:"owner_standalone",OTP_EMAIL_ENABLED:"true",OTP_EMAIL_FROM_NAME:"Fixture ISP",OTP_RESEND_FROM:"otp@example.invalid",OTP_RESEND_API_KEY:"synthetic-dedicated"});
assert.deepEqual(await (await app.ask.loader({context:{cloudflare:{env}}})).json(),{sms:false,email:false,telegram:false},"provider key alone does not enable recovery");
sql.prepare("INSERT INTO settings(key,value) VALUES('managed_otp_email_v1',?)").run(JSON.stringify({enabled:true,resendOn:true,cloudflareOn:false,dailyCap:40,revision:1,senderName:"Fixture ISP"}));
assert.equal((await (await app.ask.loader({context:{cloudflare:{env}}})).json()).email,true);
env.SMS_GATEWAY_URL="https://sms.example.invalid/send";smsWorks=true;
// An accepted managed email reaches the contact recorded on the account.
{const a=await ask("cl-951");assert.equal(a.status,200);assert.equal(a.sent.length,1);assert.equal(a.sent[0].via,"email");assert.equal(a.sent[0].to,"client951@example.invalid");assert.equal(a.sent[0].from,"Fixture ISP <otp@example.invalid>");assert.equal(await finish(a.body.request_id,codeIn(a.sent[0])),200);}
// A login ID resembling an email must not leak account identities to that address.
staff(905,"staff",mobile("905"),"alias@example.invalid");
{const a=await ask("alias@example.invalid","login_id");assert.equal(a.status,200);assert.equal(a.sent.length,0);
 const b=await ask("staff905@example.invalid","login_id");assert.equal(b.sent.length,1);assert.equal(b.sent[0].to,"staff905@example.invalid");assert.match(b.sent[0].message,/alias@example.invalid/);}
// A lost/unknown response may still deliver; never send an additional gateway
// message and retain the same bounded, single-use challenge until expiry.
mailStatus=500;
{const a=await ask("owner.one");assert.equal(a.sent.length,1);assert.equal(a.sent[0].via,"email");assert.equal(await finish(a.body.request_id,codeIn(a.sent[0])),200);assert.equal(await finish(a.body.request_id,codeIn(a.sent[0])),400);}
mailStatus=422;
{const a=await ask("owner.one");assert.equal(a.sent.length,2);assert.equal(a.sent[0].via,"email");assert.equal(a.sent[1].via,"sms");assert.equal(await finish(a.body.request_id,codeIn(a.sent[1])),200);}
mailStatus=200;
sql.prepare("UPDATE settings SET value=? WHERE key='managed_otp_email_v1'").run(JSON.stringify({enabled:false,resendOn:true,cloudflareOn:false,dailyCap:40,revision:2,senderName:"Fixture ISP"}));
env.RESEND_API_KEY="legacy"; // a previously saved default must not bypass OFF.
{const a=await ask("owner.one");assert.equal(a.sent.length,1);assert.equal(a.sent[0].via,"sms");assert.equal((await (await app.ask.loader({context:{cloudflare:{env}}})).json()).email,false);}
console.log("PASS managed primary mail in unified recovery: exact stored contacts, policy OFF, accepted, unknown and definitive fallback");
