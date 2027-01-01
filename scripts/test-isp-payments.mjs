// A switched-off ISP pays and is switched on again, only on the gateway's own
// word. Synthetic gateway answers and records only.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
const require=createRequire(import.meta.url),{build}=require("esbuild");
const out=await build({stdin:{contents:`export {billingPortal} from "./app/lib/isp-packages/portal.server";
export {hostedEnv} from "./app/lib/isp-db/tenant";
export {lockedIsp,softwareAccount,paymentCallback,recoverPayments,callbackPath} from "./app/lib/isp-packages/pay.server";
export {gateways} from "./app/lib/isp-packages/gateways/index.server";`,resolveDir:".",loader:"ts"},bundle:true,format:"esm",platform:"node",write:false});
const {billingPortal,hostedEnv,lockedIsp,softwareAccount,paymentCallback,recoverPayments,callbackPath,gateways}=await import("data:text/javascript;base64,"+Buffer.from(out.outputFiles[0].text).toString("base64"));

const sqlite=new DatabaseSync(":memory:");sqlite.exec("PRAGMA foreign_keys=ON");
for(const file of ["schema.sql",...["0001_packages","0002_signup","0003_nodes","0004_software_payments","0005_portal_texts"].map(n=>"migrations/joslink-packages/"+n+".sql")])sqlite.exec(readFileSync("apps/control-plane/"+file,"utf8"));
const statement=(sql,args=[])=>({bind:(...v)=>statement(sql,v),first:async c=>{const row=sqlite.prepare(sql).get(...args)??null;return c?row?.[c]??null:row;},
 all:async()=>({results:sqlite.prepare(sql).all(...args)}),run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}})});
const db={prepare:statement,async batch(list){sqlite.exec("BEGIN");try{const done=[];for(const s of list)done.push(await s.run());sqlite.exec("COMMIT");return done;}catch(e){sqlite.exec("ROLLBACK");throw e;}}};
const one=(sql,...a)=>sqlite.prepare(sql).get(...a);
const now=Date.now(),day=86_400_000;
sqlite.exec(`INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES('alpha','Alpha <Net>','active'),('fresh','Fresh','pending');
INSERT INTO saas_domains(hostname,tenant_id) VALUES('alpha.base.invalid','alpha'),('fresh.base.invalid','fresh');
INSERT INTO saas_licenses(tenant_id,term,starts_at_ms,expires_at_ms) VALUES('alpha','trial',1,${now-day});
INSERT INTO saas_isp_plans(tenant_id,catalog_tenant_id,service_id,updated_by,updated_at_ms) VALUES('alpha','joslink','basic','staff:1',1),('fresh','joslink','basic','staff:1',1);`);

// A made-up second gateway proves the flow asks nothing bKash-specific.
let paidTrx=null,asked=[],failStart=false;
const fake={key:"fakepay",name:"FakePay",client:async env=>env.FAKEPAY?{}:null,
 start:async(_,order)=>{if(failStart)throw Error("down");return {paymentId:"P"+order.id,checkoutUrl:"https://pay.invalid/"+order.id,signatureHash:"s"};},
 returned:async(url,order)=>url.searchParams.get("paymentID")!==order.payment_id?null:url.searchParams.get("status")==="success"?"claimed":"not-paid",
 paid:async(_,order,first)=>{asked.push(first);return paidTrx;}};
const env={DB:{},SAAS_COMMERCE_DB:db,SAAS_CATALOG_TENANT_ID:"joslink",ERP_INSTALL_ORIGIN:"https://erp.base.invalid",FAKEPAY:"1",
 ISP_HOSTING_MODE:"shared-v1",JOSLINK_BASE_DOMAIN:"base.invalid",ISP_DATABASE:{idFromName:n=>n,get:()=>({run:async()=>[]})}};
const visit=(url,init,e=env)=>hostedEnv(e,new Request(url,init),undefined,undefined,(tenant,request)=>lockedIsp(e,request,tenant,now,[fake]));
const post=(months,gateway="fakepay",origin="https://alpha.base.invalid")=>visit("https://alpha.base.invalid/license-pay",{method:"POST",headers:{Origin:origin,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({months:String(months),gateway})});

sqlite.exec("INSERT INTO saas_portal_access VALUES('alpha',0)");
const notice=await visit("https://alpha.base.invalid/clients"),text=await notice.text();
assert.equal(notice.status,402);assert.match(text,/বিল পরিশোধ/);assert.match(text,/৳500\.00/);assert.match(text,/FakePay/);assert.match(text,/Alpha &#60;Net&#62;/);
assert.equal((await visit("https://alpha.base.invalid/api/customers")).status,402);
assert.equal((await visit("https://fresh.base.invalid/")).status,403,"never switched on: nothing to pay");
assert.match(await (await visit("https://alpha.base.invalid/",{},{...env,FAKEPAY:""})).text(),/যোগাযোগ/,"no gateway set: no pay button");
sqlite.exec("DELETE FROM saas_portal_access");
const moved=await visit("https://alpha.base.invalid/clients");
assert.equal(moved.status,303);assert.equal(moved.headers.get("Location"),"https://crm.base.invalid/?isp=alpha","a switched-off ISP goes to the billing portal");
sqlite.exec("INSERT INTO saas_portal_access VALUES('alpha',0)");
assert.equal((await post(1,"fakepay","https://evil.invalid")).status,403);
assert.equal((await post(7)).status,502,"a term that is not offered");
assert.equal((await post(1,"nagad")).status,502,"a gateway that is not offered");
failStart=true;assert.equal((await post(1)).status,502);failStart=false;
const first=await post(1);assert.equal(first.status,303);
assert.equal((await post(1)).headers.get("Location"),first.headers.get("Location"),"a second press reuses the open payment");
const order=one("SELECT * FROM saas_software_payments WHERE status='initiated'");
assert.equal(order.amount_minor,50000);assert.equal(order.gateway,"fakepay");

const back=(status,paymentID=order.payment_id,key=order.callback_key)=>paymentCallback(env,new Request("https://erp.base.invalid"+callbackPath+key+"?status="+status+"&paymentID="+paymentID),now,[fake]);
assert.equal((await back("success","other")).status,404);
assert.equal((await back("success",order.payment_id,"0".repeat(64))).status,404);
assert.equal((await back("success")).headers.get("Location"),"https://alpha.base.invalid/settings/software-subscription?pay=failed","a return without the gateway's word changes nothing");
assert.equal(one("SELECT expires_at_ms e FROM saas_licenses WHERE tenant_id='alpha'").e,now-day);
assert.equal((await visit("https://alpha.base.invalid/")).status,402);
paidTrx="TRX12345";asked=[];
assert.equal((await back("success")).headers.get("Location"),"https://alpha.base.invalid/settings/software-subscription");
assert.deepEqual(asked,[true]);
const licence=one("SELECT * FROM saas_licenses WHERE tenant_id='alpha'");
assert.equal(licence.term,"monthly");assert.ok(licence.expires_at_ms>now+27*day);
assert.equal((await visit("https://alpha.base.invalid/")).JOSLINK_HOSTED_TENANT,"alpha","switched on by itself");
assert.equal((await back("success")).headers.get("Location"),"https://alpha.base.invalid/settings/software-subscription");
assert.equal(one("SELECT expires_at_ms e FROM saas_licenses WHERE tenant_id='alpha'").e,licence.expires_at_ms,"paid once, extended once");
assert.equal(one("SELECT count(*) n FROM saas_control_audit WHERE action='isp.paid'").n,1);

// Switched off by the owner, paid, browser never returned: the scheduled check finds it.
sqlite.exec("UPDATE saas_tenants SET state='suspended' WHERE tenant_id='alpha'");
assert.equal((await visit("https://alpha.base.invalid/")).status,402);
paidTrx="TRX67890";assert.equal((await post(12)).status,303);
await recoverPayments(env,now+60_000,[fake]);
assert.equal(one("SELECT state s FROM saas_tenants WHERE tenant_id='alpha'").s,"suspended","not before two minutes");
asked=[];await recoverPayments(env,now+180_000,[fake]);
assert.deepEqual(asked,[false],"never a second execute");
assert.equal(one("SELECT state s FROM saas_tenants WHERE tenant_id='alpha'").s,"active");
assert.ok(one("SELECT expires_at_ms e FROM saas_licenses WHERE tenant_id='alpha'").e>licence.expires_at_ms+360*day);
// The running ISP's own account: its bill and its invoices, nobody else's.
const account=softwareAccount(env,"alpha",[fake]),seen=await account.summary(now);
assert.equal(seen.due,0);assert.equal(seen.monthly,50000);assert.ok(seen.packageName);assert.equal(seen.invoices.length,2);assert.equal(seen.invoices[0].gateway,"FakePay");assert.deepEqual(seen.gateways,[{key:"fakepay",name:"FakePay"}]);
assert.equal((await softwareAccount(env,"fresh",[fake]).summary(now)).invoices.length,0);
assert.match(await account.pay("fakepay",1,now),/^https:\/\/pay\.invalid\//);
assert.equal(await account.pay("nagad",1,now),null);
sqlite.exec("UPDATE saas_licenses SET term='lifetime',expires_at_ms=NULL WHERE tenant_id='alpha';UPDATE saas_tenants SET state='suspended' WHERE tenant_id='alpha'");
assert.equal((await visit("https://alpha.base.invalid/")).status,403);
assert.deepEqual((await account.summary(now)).terms,[],"lifetime owes nothing");

// The portal: same login as the ERP, own bill only, and System Hub can close it.
sqlite.exec("DELETE FROM saas_portal_access");
sqlite.exec("UPDATE saas_licenses SET term='monthly',expires_at_ms="+(now-day)+" WHERE tenant_id='alpha'");
const crm="https://crm.base.invalid",space={idFromName:n=>n,get:()=>({run:async()=>[]})},portalEnv={...env,ISP_DATABASE:space};
let seenLogin=null;
const refuse=async({request,context})=>{seenLogin={url:request.url,body:await request.json(),tenant:context.cloudflare.env.JOSLINK_HOSTED_TENANT,central:context.cloudflare.env.SAAS_COMMERCE_DB};return Response.json({success:false},{status:401});};
const enter=(isp,e=portalEnv,origin=crm)=>billingPortal(e,new Request(crm+"/login",{method:"POST",headers:{Origin:origin,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({isp,login:"owner",password:"p"})}),now,[fake],refuse);
assert.equal(await billingPortal(portalEnv,new Request("https://alpha.base.invalid/"),now),null,"only the crm address");
assert.match(await (await billingPortal(portalEnv,new Request(crm+"/?isp=alpha"),now)).text(),/value="alpha"/);
assert.equal((await enter("alpha",portalEnv,"https://evil.invalid")).status,403);
assert.equal((await enter("nobody")).status,401);assert.equal(seenLogin,null,"an unknown ISP reaches no database");
assert.equal((await enter("alpha")).status,401);
assert.deepEqual([seenLogin.url,seenLogin.tenant,seenLogin.central],["https://alpha.base.invalid/api/login","alpha",undefined]);
const forged=await billingPortal(portalEnv,new Request(crm+"/pay",{method:"POST",headers:{Origin:crm,Cookie:"__Host-joslink_crm=alpha."+"a".repeat(64)},body:new URLSearchParams({months:"1",gateway:"fakepay"})}),now,[fake]);
assert.equal(forged.headers.get("Location"),"/","a made-up session pays and sees nothing");
for(const closed of ["alpha","joslink"]){
 sqlite.exec("INSERT INTO saas_portal_access VALUES('"+closed+"',0)");seenLogin=null;
 assert.equal((await enter("alpha")).status,401);assert.equal(seenLogin,null);
 assert.equal((await softwareAccount(env,"alpha",[fake]).summary(now)).portal,null);
 sqlite.exec("DELETE FROM saas_portal_access");
}
assert.match(await softwareAccount(env,"alpha",[fake],"portal").pay("fakepay",1,now),/pay\.invalid/);paidTrx="TRXPORTAL";
const viaPortal=one("SELECT * FROM saas_software_payments WHERE return_to='portal' AND status='initiated'");
const home=await paymentCallback(env,new Request("https://erp.base.invalid"+callbackPath+viaPortal.callback_key+"?status=success&paymentID="+viaPortal.payment_id),now,[fake]);
assert.equal(home.headers.get("Location"),"https://crm.base.invalid/","paid from the portal, back to the portal");

// bKash itself is offered only with every merchant setting present.
assert.deepEqual(gateways.map(g=>g.key),["bkash"]);
assert.equal(await gateways[0].client({...env,SMS_VAULT_ROOT_KEY:"k".repeat(32),JOSLINK_BKASH_MODE:"sandbox"}),null);
const merchant={...env,SMS_VAULT_ROOT_KEY:"k".repeat(32),JOSLINK_BKASH_MODE:"sandbox",JOSLINK_BKASH_BASE_URL:"https://tokenized.sandbox.bka.sh/v2",...Object.fromEntries(["APP_KEY","APP_SECRET","USERNAME","PASSWORD"].map(name=>["JOSLINK_BKASH_"+name,crypto.randomUUID()]))};
assert.equal((await gateways[0].client(merchant)).BKASH_V2_ENVIRONMENT,"sandbox");
console.log("PASS ISP payments: notice when off, only a confirmed payment switches on, once, for any listed gateway");
