// Which data a request gets on the shared JOSLink Worker. Synthetic hosts only.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url),{build}=require("esbuild");
const out=await build({entryPoints:["app/lib/isp-db/tenant.ts"],bundle:true,format:"esm",platform:"neutral",write:false});
const {hostedEnv}=await import("data:text/javascript;base64,"+Buffer.from(out.outputFiles[0].text).toString("base64"));
const keys=[],bucket={
 get:async key=>(keys.push(key),{key,text(){return this===real?"bound":"wrong";}}),put:async key=>(keys.push(key),null),head:async()=>null,
 delete:async key=>keys.push(...[key].flat()),list:async o=>(keys.push(o.prefix),{objects:[{key:o.prefix+"a.jpg"}],truncated:false})};
let real;bucket.get=async key=>(keys.push(key),real={key,text(){return this===real?"bound":"wrong";}});
const cache={get:async key=>(keys.push(key),"v"),put:async key=>keys.push(key),delete:async key=>keys.push(key),list:async o=>({keys:[{name:o.prefix+"k"}],list_complete:true})};
const rows={"alpha.base.invalid":{tenant_id:"alpha",state:"active",term:"trial",expires_at_ms:Date.now()+60_000},
 "old.base.invalid":{tenant_id:"old",state:"active",term:"monthly",expires_at_ms:1},
 "new.base.invalid":{tenant_id:"new",state:"pending",term:null,expires_at_ms:null}};
const central={prepare:()=>({bind:host=>({first:async()=>rows[host]??null})})};
const env={ISP_HOSTING_MODE:"shared-v1",JOSLINK_BASE_DOMAIN:"base.invalid",ERP_INSTALL_ORIGIN:"https://erp.base.invalid",DB:{own:true},SAAS_COMMERCE_DB:central,
 ISP_DATABASE:{idFromName:name=>name,get:name=>({run:async statements=>[{results:[{isp:name}],statements}]})},
 CUSTOMER_DOCUMENTS:bucket,BACKUPS:bucket,CACHE:cache,LICENSE_SIGNING_SECRET:"synthetic",ADMIN_SETUP_TOKEN:"synthetic",MASTER_INSTALLATION:"true"};
const at=(host,changed={})=>hostedEnv({...env,...changed},new Request("https://"+host+"/"));
for(const host of ["erp.base.invalid","base.invalid","www.base.invalid","other.invalid"])assert.equal((await at(host)).DB,env.DB,host);
assert.equal((await at("alpha.base.invalid",{ISP_HOSTING_MODE:undefined})).DB,env.DB,"off by default");
assert.equal((await at("nobody.base.invalid")).status,404);
assert.equal((await at("old.base.invalid")).status,403);
assert.equal((await at("new.base.invalid")).status,403);
assert.equal((await at("alpha.base.invalid",{ISP_DATABASE:undefined})).status,503);
const alpha=await at("alpha.base.invalid");
assert.deepEqual(await alpha.DB.prepare("SELECT 1").first(),{isp:"alpha"});
assert.equal(alpha.JOSLINK_HOSTED_TENANT,"alpha");
const mailing=await at("alpha.base.invalid",{RESEND_API_KEY:"synthetic"});
assert.equal(mailing.RESEND_API_KEY,undefined,"an ISP does not send its own mail from the platform account");
assert.equal(mailing.OTP_DEFAULT.RESEND_API_KEY,"synthetic");
const privateMailKeys=["OTP_EMAIL_ENABLED","OTP_EMAIL_DAILY_CAP","OTP_EMAIL_FROM_NAME","OTP_RESEND_API_KEY","OTP_RESEND_FROM","OTP_EMAIL_CF","OTP_CLOUDFLARE_ACCOUNT_ID","OTP_CLOUDFLARE_API_TOKEN","OTP_CLOUDFLARE_VERIFIED","OTP_CLOUDFLARE_FROM","OTP_CLOUDFLARE_RECIPIENTS","BILLING_EMAIL_RESEND_KEY","BILLING_EMAIL_FROM","BILLING_EMAIL_ENABLED","BILLING_EMAIL_START_AT","BILLING_EMAIL_FROM_NAME","BILLING_EMAIL_DAILY_CAP"];
const scopedMail=await at("alpha.base.invalid",Object.fromEntries(privateMailKeys.map(key=>[key,"synthetic"])));
for(const key of privateMailKeys){assert.equal(scopedMail[key],undefined,key);assert.equal(scopedMail.OTP_DEFAULT[key],undefined,key);}

for(const name of ["SAAS_COMMERCE_DB","ISP_DATABASE","LICENSE_SIGNING_SECRET","ADMIN_SETUP_TOKEN","MASTER_INSTALLATION"])assert.equal(alpha[name],undefined,name);
assert.equal(alpha.ERP_INSTALL_ORIGIN,"https://alpha.base.invalid");
const object=await alpha.CUSTOMER_DOCUMENTS.get("nid/1.jpg");
assert.equal(object.key,"nid/1.jpg");assert.equal(object.text(),"bound");
await alpha.CUSTOMER_DOCUMENTS.put("nid/2.jpg","x");await alpha.CUSTOMER_DOCUMENTS.delete(["nid/1.jpg","../beta"]);
assert.equal((await alpha.BACKUPS.list({prefix:""})).objects[0].key,"a.jpg");
await alpha.CACHE.put("k","v");await alpha.CACHE.get("k");await alpha.CACHE.delete("k");
assert.equal((await alpha.CACHE.list()).keys[0].name,"k");
assert.ok(keys.length>=8&&keys.every(key=>key.startsWith("isp/alpha/")),JSON.stringify(keys));
console.log("PASS ISP hosting: off by default, unknown or inactive names refused, data and files kept apart");
