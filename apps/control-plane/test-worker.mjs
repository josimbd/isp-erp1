import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import worker from "./worker.mjs";
const sqlite=new DatabaseSync(":memory:");
sqlite.exec(readFileSync(new URL("./schema.sql",import.meta.url),"utf8"));
class Statement{
 constructor(sql,args=[]){this.sql=sql;this.args=args}
 bind(...args){return new Statement(this.sql,args)}
 all(){return {results:sqlite.prepare(this.sql).all(...this.args)}}
 first(){return sqlite.prepare(this.sql).get(...this.args)||null}
 run(){return {meta:sqlite.prepare(this.sql).run(...this.args)}}
}
const db={prepare:sql=>new Statement(sql),batch:async statements=>{sqlite.exec("BEGIN");try{const r=statements.map(s=>/^SELECT\b/i.test(s.sql.trimStart())?s.all():s.run());sqlite.exec("COMMIT");return r}catch(e){sqlite.exec("ROLLBACK");throw e}}};
const origin="https://master.example.test",env={CONTROL_DB:db,MASTER_ORIGIN:origin,MASTER_ACCESS_AUD:"fixture-master",MASTER_EMAIL_ALLOWLIST:"master@example.test"};
const access={aud:"fixture-master",getIdentity:async()=>({email:"master@example.test"})};
const ctx={access};
const call=(path,options={},e=env,c=ctx)=>worker.fetch(new Request(origin+path,options),e,c);
const create=(id,name,host,overrides={},e=env,c=ctx)=>call("/tenants",{method:"POST",headers:{Origin:origin,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({tenant_id:id,display_name:name,hostname:host}),...overrides},e,c);
let result=await call("/api/tenants",{},env,{});
assert.equal(result.status,403);
assert.equal((await call("/",{headers:{"Cf-Access-Authenticated-User-Email":"master@example.test","Cf-Access-Jwt-Assertion":"forged","Cookie":"jupiter_session=fixture"}},env,{})).status,403);
assert.equal((await call("/",{},env,{access:{...access,aud:"tenant-erp"}})).status,403);
assert.equal((await call("/",{},env,{access:{...access,getIdentity:async()=>({email:"tenant@example.test"})}})).status,403);
assert.equal((await call("/",{},env,{access:{...access,getIdentity:async()=>{throw Error("Access unavailable")}}})).status,403);
assert.equal((await call("/",{},{...env,MASTER_EMAIL_ALLOWLIST:""})).status,403);
assert.equal((await call("/",{},{...env,MASTER_ORIGIN:"http://master.example.test"})).status,403);
assert.equal((await worker.fetch(new Request("https://erp.example.test/"),env,ctx)).status,403);
assert.equal((await call("/",{},{...env,CONTROL_DB:undefined})).status,503);
assert.equal((await create("isp-a","ISP A","erp.a.example.test",{headers:{Origin:"https://other.example.test","Content-Type":"application/x-www-form-urlencoded"}})).status,403);
assert.equal((await create("isp-a","ISP A","erp.a.example.test",{},env,{})).status,403);
for(const host of ["http://erp.a.example.test","192.0.2.1","erp.a.example.test:443","0x7f.0x0.0x0.0x1","*.example.test"])assert.equal((await create("isp-a","ISP A",host)).status,400);
assert.equal((await create("ISP-A","ISP A","erp.a.example.test")).status,400);
assert.equal((await create("isp-a","x".repeat(5000),"erp.a.example.test")).status,400);
assert.equal((await create("isp-a","ISP A","master.example.test")).status,409);
assert.equal((await create("isp-a","<script>alert(1)</script>","erp.a.example.test")).status,303);
assert.equal((await create("isp-a","Other","erp.b.example.test")).status,409);
assert.equal((await create("isp-b","ISP B","erp.a.example.test")).status,409);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_tenants").get().n,1);
assert.equal(sqlite.prepare("SELECT state FROM saas_tenants WHERE tenant_id='isp-a'").get().state,"pending");
assert.equal(sqlite.prepare("SELECT verified_at_ms FROM saas_domains").get().verified_at_ms,null);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_control_audit").get().n,1);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_licenses").get().n,0);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_module_grants").get().n,0);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_resource_assignments").get().n,0);
sqlite.exec("CREATE TRIGGER fixture_audit_failure BEFORE INSERT ON saas_control_audit WHEN NEW.tenant_id='isp-b' BEGIN SELECT RAISE(ABORT,'fixture'); END");
assert.equal((await create("isp-b","ISP B","erp.b.example.test")).status,503);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_tenants").get().n,1);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_domains").get().n,1);
result=await call("/api/tenants");
assert.equal(result.status,200);
assert.equal(result.headers.get("Cache-Control"),"private, no-store");
const listing=await result.json();assert.equal(listing.tenants.length,1);assert.equal(listing.tenants[0].verified_domains,0);
assert.equal((await call("/?after=%27%20OR%201=1")).status,400);
result=await call("/");
const html=await result.text();assert.ok(html.includes("&lt;script&gt;"));assert.ok(!html.includes("<script>"));assert.ok(result.headers.get("Content-Security-Policy").includes("frame-ancestors 'none'"));
assert.equal((await call("/api/tenants",{method:"POST"})).status,405);
assert.equal((await call("/api/activate",{method:"POST"})).status,404);

// Pending-only license/module/limit configuration, with atomic revision and audit.
const catalog=sqlite.prepare("SELECT module_key FROM saas_module_catalog ORDER BY module_key").all().map(r=>r.module_key);
const makeSettings=(id="isp-a",rev="0",changes={})=>{
 const values={tenant_id:id,revision:rev,term:"monthly",starts:"2026-12-01",expires:"2027-01-01",...Object.fromEntries(catalog.map(k=>["module."+k,k==="billing"?"1":"0"])),...Object.fromEntries(["clients","staff","routers","olts","switches"].map(k=>["limit."+k,k==="clients"?"1000":"unlimited"])),...changes};
 return new URLSearchParams(values);
};
const configure=(form,headers={Origin:origin,"Content-Type":"application/x-www-form-urlencoded"},context=ctx)=>call("/tenants/configure",{method:"POST",headers,body:form},env,context);
assert.equal((await call("/tenants/configure?tenant_id=isp-a")).status,200);
assert.ok((await (await call("/tenants/configure?tenant_id=isp-a")).text()).includes("Save pending configuration"));
assert.equal((await configure(makeSettings(),{Origin:"https://other.example.test","Content-Type":"application/x-www-form-urlencoded"})).status,403);
assert.equal((await configure(makeSettings(),undefined,{})).status,403);
for(const changes of [{term:"other"},{term:"lifetime"},{expires:"2026-11-01"},{starts:"2026-02-30"},{"limit.clients":"-1"},{"limit.clients":"1.5"},{"limit.clients":"9007199254740992"},{"module.billing":"true"},{"module.fake":"1"}]){
 assert.equal((await configure(makeSettings("isp-a","0",changes))).status,400);
}
assert.equal((await configure(makeSettings())).status,303);
assert.equal(sqlite.prepare("SELECT state FROM saas_tenants WHERE tenant_id='isp-a'").get().state,"pending");
assert.equal(sqlite.prepare("SELECT term FROM saas_licenses WHERE tenant_id='isp-a'").get().term,"monthly");
assert.equal(sqlite.prepare("SELECT enabled FROM saas_module_grants WHERE tenant_id='isp-a' AND module_key='billing'").get().enabled,1);
assert.equal(sqlite.prepare("SELECT enabled FROM saas_module_grants WHERE tenant_id='isp-a' AND module_key='payments'").get().enabled,0);
assert.equal(sqlite.prepare("SELECT max_count FROM saas_limits WHERE tenant_id='isp-a' AND resource_key='clients'").get().max_count,1000);
assert.equal(sqlite.prepare("SELECT max_count FROM saas_limits WHERE tenant_id='isp-a' AND resource_key='staff'").get().max_count,null);
assert.equal((await configure(makeSettings("isp-a","0",{"limit.clients":"99"}))).status,409);
assert.equal(sqlite.prepare("SELECT max_count FROM saas_limits WHERE tenant_id='isp-a' AND resource_key='clients'").get().max_count,1000);
assert.equal((await configure(makeSettings("isp-a","1",{term:"lifetime",expires:"","limit.clients":"unlimited","module.billing":"0"}))).status,303);
assert.equal(sqlite.prepare("SELECT expires_at_ms FROM saas_licenses WHERE tenant_id='isp-a'").get().expires_at_ms,null);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_pending_config_revisions WHERE tenant_id='isp-a'").get().n,2);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_control_audit WHERE tenant_id='isp-a' AND action='tenant.configure_pending'").get().n,2);
sqlite.exec("DROP TRIGGER fixture_audit_failure");
assert.equal((await create("isp-b","ISP B","erp.b.example.test")).status,303);
assert.equal((await configure(makeSettings("isp-b","0",{"limit.clients":"7"}))).status,303);
assert.equal(sqlite.prepare("SELECT max_count FROM saas_limits WHERE tenant_id='isp-a' AND resource_key='clients'").get().max_count,null);
sqlite.exec("CREATE TRIGGER fixture_config_failure BEFORE INSERT ON saas_control_audit WHEN NEW.action='tenant.configure_pending' BEGIN SELECT RAISE(ABORT,'fixture'); END");
assert.equal((await configure(makeSettings("isp-b","1",{"limit.clients":"999"}))).status,503);
assert.equal(sqlite.prepare("SELECT max_count FROM saas_limits WHERE tenant_id='isp-b' AND resource_key='clients'").get().max_count,7);
assert.equal(sqlite.prepare("SELECT MAX(revision) r FROM saas_pending_config_revisions WHERE tenant_id='isp-b'").get().r,1);
sqlite.exec("UPDATE saas_tenants SET state='suspended' WHERE tenant_id='isp-a'");
assert.equal((await call("/tenants/configure?tenant_id=isp-a")).status,404);
assert.equal((await configure(makeSettings("isp-a","2"))).status,409);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_resource_assignments").get().n,0);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_domains WHERE verified_at_ms IS NOT NULL").get().n,0);
console.log("PASS pending configuration: invalid and stale forms, license types, explicit module grants/limits, per-ISP isolation, atomic rollback, no activation");


{
 // Commercial catalog tests use existing registry and authenticated Master Admin.
const catalogEnv={...env,PLATFORM_CATALOG_TENANT_ID:"isp-b"};
const commercial=(path="/saas",options={},e=catalogEnv,c=ctx)=>call(path,options,e,c);
const commercialSave=(values,e=catalogEnv,c=ctx,requestOrigin=origin)=>commercial("/saas",{method:"POST",headers:{Origin:requestOrigin,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams(values)},e,c);
const draft={intent:"branding",revision:"0",platform_name:"Fixture platform",light_logo:"/assets/light",dark_logo:"",favicon:"",primary_color:"#123456",secondary_color:"#abcdef",primary_domain:"fixture.example.test",wildcard_suffix:"*.fixture.example.test"};
assert.equal((await commercial("/saas",{},env)).status,503);
assert.equal((await commercial("/saas",{},catalogEnv,{})).status,403);
assert.equal((await commercialSave(draft,catalogEnv,ctx,"https://other.example.test")).status,403);
assert.equal((await commercialSave({...draft,primary_domain:"bad..test"})).status,400);
assert.equal((await commercialSave({...draft,light_logo:"javascript:alert(1)"})).status,400);
assert.equal((await commercialSave(draft)).status,303);
assert.equal((await commercialSave(draft)).status,409);
assert.equal(sqlite.prepare("SELECT wildcard_suffix FROM platform_branding_settings WHERE tenant_id='isp-b'").get().wildcard_suffix,"fixture.example.test");
assert.equal(sqlite.prepare("SELECT count(*) n FROM platform_branding_settings WHERE tenant_id='isp-a'").get().n,0);
const service={intent:"service",revision:"0",service_id:"sample",name_en:"<Sample>",name_bn:"নমুনা",icon:"",description_en:"",description_bn:"",feature:"billing",enabled:"1"};
assert.equal((await commercialSave({...service,feature:"nonexistent"})).status,400);
assert.equal((await commercialSave(service)).status,303);
assert.equal((await commercialSave({...service,revision:"1",name_en:"Changed"})).status,303);
assert.equal((await commercialSave({...service,revision:"1",name_en:"Stale"})).status,409);
assert.equal(sqlite.prepare("SELECT name_en FROM saas_services WHERE tenant_id='isp-b' AND service_id='sample'").get().name_en,"Changed");
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_services WHERE tenant_id='isp-a'").get().n,0);
const plan={intent:"plan",revision:"0",service_id:"sample",plan_id:"tier",name_en:"Tier",name_bn:"স্তর",billing_cycle:"monthly",currency:"BDT",price_minor:"10000",client_limit:"",trial_days:"7",enabled:"1"};
assert.equal((await commercialSave({...plan,price_minor:"0.1"})).status,400);
assert.equal((await commercialSave({...plan,service_id:"missing"})).status,409);
assert.equal((await commercialSave(plan)).status,303);
assert.equal(sqlite.prepare("SELECT price_minor FROM saas_service_plans WHERE tenant_id='isp-b' AND plan_id='tier'").get().price_minor,10000);
assert.equal((await commercialSave({...plan,revision:"1",price_minor:"20000"})).status,303);
const html=await (await commercial("/saas?service=sample")).text();
assert.ok(html.includes("Plan &amp; pricing manager")&&html.includes("20000"));
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_subscriptions").get().n,0);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_invoices").get().n,0);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_domains WHERE verified_at_ms IS NOT NULL").get().n,0);
sqlite.exec("CREATE TRIGGER fixture_catalog_failure BEFORE INSERT ON saas_control_audit WHEN NEW.action='saas.service.save_attempt' BEGIN SELECT RAISE(ABORT,'fixture'); END");
assert.equal((await commercialSave({...service,revision:"2",name_en:"Rollback"})).status,409);
assert.equal(sqlite.prepare("SELECT name_en FROM saas_services WHERE tenant_id='isp-b' AND service_id='sample'").get().name_en,"Changed");
console.log("PASS commercial catalog: configured issuer, Access and CSRF, immutable draft revisions, scoped catalog, CAS, pricing, audit rollback and no activation");


 // Commercial client UI, independent Access audience and tenant isolation.
const clientOrigin="https://subscriptions.example.test",clientAudience="fixture-client";
const files=new Map();
const clientEnv={...catalogEnv,SAAS_CLIENT_ORIGIN:clientOrigin,SAAS_CLIENT_ACCESS_AUD:clientAudience,SAAS_SUPPORT_CATEGORIES:"Billing,Technical",SAAS_ATTACHMENTS:{
 async put(key,value){files.set(key,new Uint8Array(value))},
 async get(key){const value=files.get(key);return value?{size:value.byteLength,body:value}:null}
}};
const clientCtx=email=>({access:{aud:clientAudience,getIdentity:async()=>({email})}});
const enroll=(tenant,email,revision="0",enabled=true)=>call("/saas/members",{method:"POST",headers:{Origin:origin,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({intent:"membership",tenant_id:tenant,email,revision,...(enabled?{enabled:"1"}:{})})},clientEnv);
const clientCall=(email,path="/client",options={},e=clientEnv,c=clientCtx(email))=>worker.fetch(new Request(clientOrigin+path,options),e,c);
const clientPost=(email,values,requestOrigin=clientOrigin)=>clientCall(email,"/client",{method:"POST",headers:{Origin:requestOrigin,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams(values)});
const alice="alice@example.test",bob="bob@example.test";
assert.equal((await clientCall(alice)).status,403);
assert.equal((await enroll("isp-a",alice)).status,303);
assert.equal((await enroll("isp-b",bob)).status,303);
assert.equal((await enroll("isp-b",alice)).status,409);
assert.equal((await clientCall(alice,"/client",{},clientEnv,ctx)).status,403);
assert.equal((await clientCall(alice,"/client",{},clientEnv,{access:{aud:[clientAudience,env.MASTER_ACCESS_AUD],getIdentity:async()=>({email:alice})}})).status,403);
assert.equal((await clientCall(alice,"/saas")).status,404);
assert.equal((await call("/client",{},clientEnv,clientCtx(alice))).status,403);
assert.equal((await clientPost(alice,{intent:"business_create",display_name:"A private company",slug:"company-a"},"https://other.example.test")).status,403);
assert.equal((await clientPost(alice,{intent:"business_create",display_name:"A private company",slug:"company-a",tenant_id:"isp-b"})).status,303);
assert.equal((await clientPost(bob,{intent:"business_create",display_name:"B private company",slug:"company-b"})).status,303);
const companyA=sqlite.prepare("SELECT business_id FROM saas_client_businesses WHERE tenant_id='isp-a'").get().business_id,companyB=sqlite.prepare("SELECT business_id FROM saas_client_businesses WHERE tenant_id='isp-b'").get().business_id;
const aliceHtml=await (await clientCall(alice)).text();
assert.ok(aliceHtml.includes("A private company")&&!aliceHtml.includes("B private company")&&aliceHtml.includes("company-a.fixture.example.test")&&aliceHtml.includes("not activated")&&aliceHtml.includes("Changed"));
assert.equal((await clientPost(alice,{intent:"business_edit",business_id:companyB,display_name:"Wrong tenant"})).status,409);
const order={intent:"subscribe",business_id:companyA,service_id:"sample",plan_id:"tier",revision:"2",amount_minor:"1"};
assert.equal((await clientPost(alice,{...order,business_id:companyB})).status,409);
assert.equal((await clientPost(alice,{...order,revision:"1"})).status,409);
assert.equal((await clientPost(alice,order)).status,303);
assert.equal((await clientPost(alice,order)).status,409);
const sub=sqlite.prepare("SELECT * FROM saas_subscriptions WHERE tenant_id='isp-a'").get();
const invoice=sqlite.prepare("SELECT * FROM saas_invoices WHERE tenant_id='isp-a'").get();
assert.equal(sub.status,"pending");assert.equal(sub.valid_until_ms,null);
assert.equal(invoice.amount_minor,20000);assert.equal(invoice.status,"unpaid");
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_invoices WHERE tenant_id='isp-b'").get().n,0);
assert.equal((await clientPost(alice,{intent:"pay",invoice_id:invoice.invoice_id})).status,503);
assert.equal(sqlite.prepare("SELECT status FROM saas_invoices WHERE tenant_id='isp-a'").get().status,"unpaid");
assert.ok((await (await clientCall(alice)).text()).includes("Payment due"));
assert.ok(!(await (await clientCall(bob)).text()).includes("A private company"));
assert.equal((await clientPost(alice,{intent:"ticket",business_id:companyB,category:"Billing",subject:"Wrong",body:"Test"})).status,400);
const supportForm=new FormData();
for(const [k,v] of Object.entries({intent:"ticket",business_id:companyA,category:"Billing",subject:"Private support",body:"<script>not executable</script>"}))supportForm.set(k,v);
supportForm.set("attachment",new Blob(["fixture attachment"],{type:"text/plain"}),"private.txt");
assert.equal((await clientCall(alice,"/client",{method:"POST",headers:{Origin:clientOrigin},body:supportForm})).status,303);
const support=sqlite.prepare("SELECT ticket_id FROM saas_support_tickets WHERE tenant_id='isp-a'").get();
const firstReply=sqlite.prepare("SELECT reply_id,attachment_key FROM saas_ticket_replies WHERE tenant_id='isp-a'").get();
const attachmentPath="/client/attachment?ticket="+support.ticket_id+"&reply="+firstReply.reply_id;
assert.equal(await (await clientCall(alice,attachmentPath)).text(),"fixture attachment");
assert.equal((await clientCall(bob,attachmentPath)).status,404);
assert.equal((await clientPost(bob,{intent:"reply",ticket_id:support.ticket_id,body:"Wrong tenant"})).status,404);
const thread=await (await clientCall(alice,"/client?ticket="+support.ticket_id)).text();
assert.ok(thread.includes("&lt;script&gt;not executable&lt;/script&gt;")&&!thread.includes("<script>"));
assert.equal((await call("/saas/members",{method:"POST",headers:{Origin:origin,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({intent:"support_reply",tenant_id:"isp-a",ticket_id:support.ticket_id,body:"Support response"})},clientEnv)).status,303);
assert.ok((await (await clientCall(alice,"/client?ticket="+support.ticket_id)).text()).includes("Support response"));
assert.equal((await enroll("isp-a",alice,"1",false)).status,303);
assert.equal((await clientCall(alice)).status,403);
assert.equal((await clientCall(alice,attachmentPath)).status,403);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_module_grants WHERE tenant_id='isp-a' AND enabled=1").get().n,0);
console.log("PASS client portal: independent Access, enrollment revocation, A/B isolation, server-priced pending invoice, disabled settlement, scoped support threads and private attachments");

}

const testKeys=await crypto.subtle.generateKey("Ed25519",true,["sign","verify"]);
const signer={...env,SAAS_LICENSE_ED25519_PKCS8:Buffer.from(await crypto.subtle.exportKey("pkcs8",testKeys.privateKey)).toString("base64")};
sqlite.exec("INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES('pkg','Package','active'); INSERT INTO saas_licenses(tenant_id,term,starts_at_ms,expires_at_ms) VALUES('pkg','lifetime',1,NULL);INSERT INTO saas_domains(hostname,tenant_id,verified_at_ms) VALUES('pkg.example.test','pkg',1);INSERT INTO saas_module_grants(tenant_id,module_key,enabled) VALUES('pkg','clients',1);");
const postTerms=(data)=>worker.fetch(new Request(origin+"/saas/license-terms",{method:"POST",headers:{Origin:origin},body:new URLSearchParams({tenant_id:"pkg",...data})}),signer,{access});
assert.equal((await postTerms({intent:"save",revision:"0",pops:"2",clients:"100",routers:"10"})).status,303);
const issued=await postTerms({intent:"issue"});
assert.equal(issued.status,200);
assert.equal(JSON.parse(Buffer.from((await issued.text()).split(".")[0],"base64url")).limits.pops,2);
const rotated=await (await postTerms({intent:"rotate"})).text();
const pull=(id,token)=>worker.fetch(new Request(origin+"/saas/license-sync?tenant_id="+id,{headers:{Authorization:"Bearer "+token}}),signer,{});
assert.equal((await pull("pkg",rotated)).status,200);assert.equal((await pull("other",rotated)).status,403);
assert.equal((await postTerms({intent:"save",revision:"1",pops:"2",clients:"100",routers:"10",renew:"on",subscription:"unrelated",issuer:"wrong"})).status,400);
console.log("Master scoped package terms, Ed25519 issuance, per-tenant sync credentials and renewal checks passed");
console.log("PASS isolated Master Admin: Access audience/email, origin, bounded setup, rollback, duplicate denial, pending-only, registry display");

// Demo links have a separate synthetic origin, expire, and never regain access after disable.
const demoEnv={...env,SAAS_DEMO_ORIGIN:"https://demo.example.test"};
const demoHome="https://demo.example.test";
const demoManage=(tenant,params)=>call("/tenants/demo-links?tenant_id="+tenant,params ? {method:"POST",
 headers:{Origin:origin,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({tenant_id:tenant,...params})}: {},demoEnv);
const demoConfigure=(tenant,revision,enabled)=>demoManage(tenant,{op:"configure",revision,enabled,
 max_hours:"12",display_name:"Synthetic fixture tenant",view:"clients"});
const demoCreate=async(tenant,label)=>{
 const r=await demoManage(tenant,{op:"create",hours:"1",label});assert.equal(r.status,200);
 const path=(await r.text()).match(/\/demo\/[a-f0-9]{64}/)?.[0];assert.ok(path);return path;
};
const demoOpen=(path,options)=>worker.fetch(new Request(demoHome+path,options),demoEnv,{});
assert.equal((await create("demo-a","Demo A","a.demo.example.test")).status,303);
assert.equal((await create("demo-b","Demo B","b.demo.example.test")).status,303);
for(const tenant of ["demo-a","demo-b"])assert.equal((await demoConfigure(tenant,0,"1")).status,303);
const demoA=await demoCreate("demo-a","A fixture");
const demoB=await demoCreate("demo-b","B fixture");
const expired=await demoCreate("demo-a","Expiry fixture");
const realDemoTime=Date.now, futureDemoTime=Date.now()+3600001;
Date.now=()=>futureDemoTime;
try { assert.equal((await demoOpen(expired)).status,404); }
finally { Date.now=realDemoTime; }
assert.equal((await demoOpen(demoA,{method:"POST"})).status,405);
assert.equal((await demoOpen(demoA+"?view=billing")).status,404);
let demoResponse=await demoOpen(demoA);
assert.equal(demoResponse.status,200);
assert.match(await demoResponse.text(),/SYNTHETIC DATA · READ ONLY/);
assert.equal((await demoConfigure("demo-a",99,"0")).status,409);
assert.equal((await demoOpen(demoA)).status,200);
assert.equal((await demoConfigure("demo-a",1,"0")).status,303);
assert.equal((await demoConfigure("demo-a",2,"1")).status,303);
assert.equal((await demoOpen(demoA)).status,404);
assert.equal((await demoOpen(demoB)).status,200);
assert.equal((await demoOpen(await demoCreate("demo-a","New link"))).status,200);
assert.equal(sqlite.prepare("SELECT count(*) n FROM saas_demo_links WHERE tenant_id=? AND revoked_at_ms IS NOT NULL").get("demo-a").n,2);
console.log("PASS public demo: exact origin, synthetic/read-only, expiry, stale revision, permanent revocation and tenant isolation");
sqlite.close();
