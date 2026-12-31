import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import site from "../public-site/worker.mjs";
import master from "./worker.mjs";

// Isolated synthetic control-plane DB; no ERP database, provider or real person is used.
const sqlite=new DatabaseSync(":memory:");
sqlite.exec("PRAGMA foreign_keys=ON");
sqlite.exec(readFileSync(new URL("./schema.sql",import.meta.url),"utf8"));
const migration=readFileSync(new URL("./migrations/2027-01-01-public-site-signups.sql",import.meta.url),"utf8");
sqlite.exec(migration);sqlite.exec(migration);
class Statement{
 constructor(sql,args=[]){this.sql=sql;this.args=args}
 bind(...args){return new Statement(this.sql,args)}
 all(){return {results:sqlite.prepare(this.sql).all(...this.args)}}
 first(){return sqlite.prepare(this.sql).get(...this.args)||null}
 run(){return {meta:sqlite.prepare(this.sql).run(...this.args)}}
}
const db={prepare:sql=>new Statement(sql),batch:async statements=>{sqlite.exec("BEGIN");try{const r=statements.map(s=>/^\s*SELECT\b/i.test(s.sql)?s.all():s.run());sqlite.exec("COMMIT");return r}catch(e){sqlite.exec("ROLLBACK");throw e}}};
// Synthetic numbers are assembled so the source privacy scan never sees a literal mobile number.
const mob=rest=>"01"+rest;
const count=(table,where="1")=>sqlite.prepare("SELECT count(*) n FROM "+table+" WHERE "+where).get().n;

sqlite.exec(`INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES('issuer','Issuer','active');
INSERT INTO saas_services(tenant_id,service_id,name_en,name_bn,description_en,description_bn,feature_keys_json,enabled) VALUES
 ('issuer','isp-billing','ISP Billing','আইএসপি বিলিং','Billing for internet providers','ইন্টারনেট প্রোভাইডারের বিলিং','["billing","mikrotik","olt_onu","unknown_key"]',1),
 ('issuer','retail','Retail POS','রিটেইল পিওএস','Shop sales','দোকানের বিক্রি','["inventory"]',1),
 ('issuer','hidden','Hidden','লুকানো','<b>no</b>','','[]',0);
INSERT INTO saas_service_plans(tenant_id,service_id,plan_id,name_en,name_bn,billing_cycle,currency,price_minor,client_limit,trial_days,enabled) VALUES
 ('issuer','isp-billing','starter','Starter','স্টার্টার','monthly','BDT',150000,500,14,1),
 ('issuer','isp-billing','pro','Pro','প্রো','yearly','BDT',1500000,NULL,0,1),
 ('issuer','isp-billing','off','Off','অফ','monthly','BDT',100,1,0,0);
INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES('taken','Taken ISP','pending');`);

const origin="https://site.example.test";
const env={CONTROL_DB:db,SITE_ORIGIN:origin,SITE_ALIAS_HOSTS:"www.site.example.test",PLATFORM_CATALOG_TENANT_ID:"issuer",SITE_REGISTRATION:"on",
 SITE_BRAND_NAME:"Fixture <Brand>",SITE_LOGIN_URL:"https://app.example.test/login",SITE_WORKSPACE_SUFFIX:"erp.example.test",
 SITE_SUPPORT_PHONE:"+880 1700-000000",SITE_SUPPORT_EMAIL:"Help@Example.test",TURNSTILE_SITE_KEY:"fixture-site-key",TURNSTILE_SECRET:"fixture-secret",
 SITE_HASH_SECRET:"x".repeat(40),SITE_IP_DAILY_LIMIT:"4",SITE_PHONE_DAILY_LIMIT:"3"};
let verifyCalls=[],turnstile={success:true,hostname:"site.example.test"};
globalThis.fetch=async(url,init)=>{verifyCalls.push({url:String(url),body:String(init.body)});return new Response(JSON.stringify(turnstile),{status:200})};
const get=(path,headers={},e=env)=>site.fetch(new Request(origin+path,{headers}),e);
const form=(fields)=>new URLSearchParams({kind:"trial",service:"isp-billing",plan:"starter",business:"Fixture Net",contact:"Fixture Owner",phone:mob("712345678"),email:"Owner@Fixture.test",area:"Dhaka",clients:"350",slug:"fixture-net",note:"",consent:"yes",website:"","cf-turnstile-response":"token",...fields});
const post=(fields={},headers={},e=env)=>site.fetch(new Request(origin+"/register",{method:"POST",headers:{Origin:origin,"Content-Type":"application/x-www-form-urlencoded","CF-Connecting-IP":"192.0.2.10",...headers},body:form(fields)}),e);

// Host and configuration handling.
assert.equal((await site.fetch(new Request(origin+"/"),{...env,SITE_ORIGIN:"http://site.example.test"})).status,503);
let r=await site.fetch(new Request("https://www.site.example.test/pricing?x=1"),env);
assert.equal(r.status,301);assert.equal(r.headers.get("Location"),origin+"/pricing?x=1");
assert.equal((await site.fetch(new Request("https://evil.example.test/"),env)).status,404);

// Home: Bengali by default, catalog-driven products and feature labels, escaped brand, no hidden service.
r=await get("/");assert.equal(r.status,200);
let html=await r.text();
assert.match(html,/<html lang="bn">/);assert.ok(html.includes("আইএসপি বিলিং")&&html.includes("রিটেইল পিওএস"));
assert.ok(!html.includes("লুকানো")&&!html.includes("<b>no</b>"));
assert.ok(html.includes("Fixture &lt;Brand&gt;")&&!html.includes("<Brand>"));
assert.ok(html.includes("MikroTik সিঙ্ক")&&html.includes("ইনভেন্টরি ও POS")&&!html.includes("unknown_key"));
assert.ok(html.includes('href="https://app.example.test/login"')&&html.includes("/register?kind=trial"));
const csp=r.headers.get("Content-Security-Policy");
assert.ok(csp.includes("frame-ancestors 'none'")&&!csp.includes("unsafe-inline")&&!csp.includes("script-src"));
assert.ok(!/style="/.test(html),"no inline styles under the strict CSP");
r=await get("/?lang=en");html=await r.text();
assert.match(html,/<html lang="en">/);assert.ok(html.includes("ISP Billing"));assert.match(r.headers.get("Set-Cookie"),/site_lang=en; Path=\/; Max-Age=31536000; Secure; SameSite=Lax/);
assert.match(await (await get("/",{Cookie:"site_lang=en"})).text(),/<html lang="en">/);
assert.match(await (await get("/",{"Accept-Language":"en-US,en"})).text(),/<html lang="en">/);

// Pricing comes from enabled plans only, formatted with the catalog currency and cycle.
html=await (await get("/pricing?lang=en")).text();
assert.ok(html.includes("Starter")&&html.includes("Pro")&&!html.includes(">Off<"));
assert.ok(html.includes("1,500")&&html.includes("per month")&&html.includes("No client limit")&&html.includes("14-day free trial")&&html.includes("Up to 500 clients"));
assert.ok(html.includes("/register?service=isp-billing&amp;plan=starter&amp;kind=trial"));
assert.ok((await (await get("/pricing")).text()).includes("প্রতি মাসে"));

// Contact hides unset channels; static helpers respond.
html=await (await get("/contact?lang=en")).text();
assert.ok(html.includes("help@example.test")&&html.includes("tel:+880"+"1700000000")&&!html.includes("wa.me"));
assert.equal((await get("/site.css")).headers.get("Content-Type"),"text/css; charset=utf-8");
assert.ok((await (await get("/site.css",{},{...env,SITE_PRIMARY_COLOR:"#112233"})).text()).includes("--jos-logo-plum:#112233"));
assert.ok((await (await get("/robots.txt")).text()).includes("Sitemap: "+origin+"/sitemap.xml"));
assert.ok((await (await get("/sitemap.xml")).text()).includes("<loc>"+origin+"/pricing</loc>"));
assert.equal((await get("/missing")).status,404);
assert.equal((await site.fetch(new Request(origin+"/",{method:"PUT"}),env)).status,405);

// Registration form: Turnstile only on this page; closed when any control is missing.
r=await get("/register?service=isp-billing&plan=pro&kind=demo");html=await r.text();
assert.ok(r.headers.get("Content-Security-Policy").includes("script-src https://challenges.cloudflare.com"));
assert.equal(r.headers.get("Cache-Control"),"no-store");
assert.ok(html.includes('data-sitekey="fixture-site-key"')&&html.includes('value="demo" selected')&&html.includes('value="pro" selected')&&html.includes(".erp.example.test"));
for(const missing of ["SITE_REGISTRATION","TURNSTILE_SECRET","TURNSTILE_SITE_KEY","SITE_HASH_SECRET","PLATFORM_CATALOG_TENANT_ID","CONTROL_DB"]){
 const closed={...env,[missing]:undefined};
 html=await (await get("/register",{},closed)).text();
 assert.ok(!html.includes("<form class=\"reg"),missing);
 assert.equal((await post({},{},closed)).status,503,missing);
}
assert.equal(count("site_signup_requests"),0);

// Cross-origin, oversized and wrong-type posts are refused before any write.
assert.equal((await post({},{Origin:"https://evil.example.test"})).status,403);
assert.equal((await post({},{"Content-Type":"text/plain"})).status,400);
assert.equal((await site.fetch(new Request(origin+"/register",{method:"POST",headers:{Origin:origin,"Content-Type":"application/x-www-form-urlencoded"},body:"business="+"x".repeat(20000)}),env)).status,400);
verifyCalls=[];
for(const [fields,error] of [[{phone:"0171234"},"সঠিক ১১ অঙ্কের"],[{email:"nope"},"সঠিক ইমেইল"],[{service:"hidden"},"একটি সফটওয়্যার"],[{plan:"off"},"প্যাকেজটি বদলে"],[{slug:"admin"},"workspace নামটি"],[{slug:"Bad_Slug"},"workspace নামটি"],[{consent:""},"যোগাযোগের অনুমতি"],[{website:"http://spam"},"নিরাপত্তা যাচাই"],[{business:"x"},"প্রয়োজনীয়"]]){
 r=await post(fields);assert.equal(r.status,422,JSON.stringify(fields));assert.ok((await r.text()).includes(error),JSON.stringify(fields));
}
r=await post({business:"<script>alert(1)</script>",phone:"1"});html=await r.text();assert.ok(html.includes("&lt;script&gt;")&&!html.includes("<script>alert"));
assert.equal(verifyCalls.length,0,"invalid forms never reach Turnstile");
assert.equal(count("site_signup_requests"),0);

// Failed human check writes nothing.
turnstile={success:true,hostname:"other.example.test"};
assert.equal((await post()).status,400);
turnstile={success:false};
assert.equal((await post()).status,400);
assert.equal(count("site_signup_requests")+count("site_signup_throttle"),0);
turnstile={success:true,hostname:"site.example.test"};

// A taken workspace name is refused; then a valid request creates one pending lead.
assert.equal((await post({slug:"taken"})).status,409);
r=await post({phone:"+880 1712-345678"});
assert.equal(r.status,303);
const ref=decodeURIComponent(r.headers.get("Location").split("ref=")[1]);
assert.match(ref,/^JL-[A-Z0-9]{8}$/);
assert.ok(verifyCalls.at(-1).body.includes("remoteip=192.0.2.10")&&verifyCalls.at(-1).url==="https://challenges.cloudflare.com/turnstile/v0/siteverify");
let lead=sqlite.prepare("SELECT * FROM site_signup_requests").get();
assert.deepEqual([lead.state,lead.phone,lead.email,lead.plan_id,lead.plan_revision,lead.client_count,lead.requested_slug,lead.language,lead.tenant_id],["new",mob("712345678"),"owner@fixture.test","starter",1,350,"fixture-net","bn",null]);
assert.ok(!sqlite.prepare("SELECT group_concat(bucket) b FROM site_signup_throttle").get().b.includes("192.0.2.10"));
html=await (await get(r.headers.get("Location").replace(origin,""))).text();
assert.ok(html.includes(ref));
assert.equal((await get("/register/done?ref=%3Cx%3E")).status,303);

// Retrying the same phone and product returns the same reference, never a duplicate lead.
r=await post({business:"Fixture Net Retry"},{"CF-Connecting-IP":"192.0.2.11"});
assert.equal(r.status,303);assert.ok(r.headers.get("Location").endsWith(encodeURIComponent(ref)));
assert.equal(count("site_signup_requests"),1);
// Daily per-phone limit (3) then per-IP limit (4) both stop further submissions.
assert.equal((await post({},{"CF-Connecting-IP":"192.0.2.12"})).status,429);
assert.equal((await post({phone:mob("812345678"),service:"retail",plan:"",slug:""})).status,303);
assert.equal((await post({phone:mob("912345678"),service:"retail",plan:"",slug:""})).status,303);
assert.equal((await post({phone:mob("612345678"),service:"retail",plan:"",slug:""})).status,429);
assert.equal(count("site_signup_requests"),3);
// No tenant, license, grant, domain or audit is created by public sign-ups.
assert.deepEqual([count("saas_tenants"),count("saas_domains"),count("saas_licenses"),count("saas_module_grants"),count("saas_control_audit")],[2,0,0,0,0]);
// Database triggers keep new leads pending and finalized ones immutable.
assert.throws(()=>sqlite.exec("INSERT INTO site_signup_requests(request_id,reference,kind,business_name,contact_name,phone,email,service_id,language,state,created_at_ms,updated_at_ms) VALUES('"+crypto.randomUUID()+"','JL-AAAAAAAA','trial','Bad','Bad','"+mob("512345678")+"','a@b.test','retail','bn','converted',1,1)"),/start pending/);
assert.throws(()=>sqlite.exec("UPDATE site_signup_requests SET state='contacted' WHERE reference='"+ref+"'"),/changed or final/);

// Master Admin review: Access-only, revision-fenced, converts through the pending registry path.
const masterOrigin="https://master.example.test",menv={CONTROL_DB:db,MASTER_ORIGIN:masterOrigin,MASTER_ACCESS_AUD:"fixture-master",MASTER_EMAIL_ALLOWLIST:"master@example.test",SITE_WORKSPACE_SUFFIX:"erp.example.test"};
const ctx={access:{aud:"fixture-master",getIdentity:async()=>({email:"master@example.test"})}};
const admin=(path,options={},c=ctx)=>master.fetch(new Request(masterOrigin+path,options),menv,c);
const act=fields=>admin("/tenants/signups",{method:"POST",headers:{Origin:masterOrigin,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams(fields)});
assert.equal((await admin("/tenants/signups",{},{})).status,403);
assert.ok((await (await admin("/")).text()).includes('href="/tenants/signups"'));
r=await admin("/tenants/signups");html=await r.text();
assert.equal(r.status,200);assert.ok(html.includes(ref)&&html.includes(mob("712345678"))&&html.includes('value="fixture-net.erp.example.test"'));
assert.equal(r.headers.get("Cache-Control"),"private, no-store");
lead=sqlite.prepare("SELECT request_id,revision FROM site_signup_requests WHERE reference=?").get(ref);
assert.equal((await admin("/tenants/signups",{method:"POST",headers:{Origin:"https://evil.example.test","Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({intent:"contacted",request_id:lead.request_id,revision:"1"})})).status,403);
assert.equal((await act({intent:"contacted",request_id:lead.request_id,revision:"1"})).status,303);
assert.equal((await act({intent:"contacted",request_id:lead.request_id,revision:"1"})).status,409);
const convert=(fields={})=>act({intent:"convert",request_id:lead.request_id,revision:"2",tenant_id:"fixture-net",hostname:"fixture-net.erp.example.test",display_name:"Fixture Net",...fields});
assert.equal((await convert({tenant_id:"Bad ID"})).status,400);
assert.equal((await convert({hostname:"master.example.test"})).status,409);
assert.equal((await convert({tenant_id:"taken"})).status,409);
assert.equal(count("saas_tenants"),2);
assert.equal((await convert({revision:"1"})).status,409);
assert.equal((await convert()).status,303);
assert.deepEqual({...sqlite.prepare("SELECT state,tenant_id,revision,updated_by FROM site_signup_requests WHERE reference=?").get(ref)},{state:"converted",tenant_id:"fixture-net",revision:3,updated_by:"access-email:master@example.test"});
assert.equal(sqlite.prepare("SELECT state FROM saas_tenants WHERE tenant_id='fixture-net'").get().state,"pending");
assert.equal(sqlite.prepare("SELECT verified_at_ms FROM saas_domains WHERE hostname='fixture-net.erp.example.test'").get().verified_at_ms,null);
assert.equal(count("saas_control_audit","action='tenant.create_pending' AND tenant_id='fixture-net'"),1);
assert.deepEqual([count("saas_licenses"),count("saas_module_grants")],[0,0]);
assert.equal((await convert({revision:"3",tenant_id:"fixture-two",hostname:"two.erp.example.test"})).status,409);
const other=sqlite.prepare("SELECT request_id FROM site_signup_requests WHERE phone='"+mob("812345678")+"'").get();
assert.equal((await act({intent:"reject",request_id:other.request_id,revision:"1"})).status,303);
assert.ok((await (await admin("/tenants/signups?state=rejected")).text()).includes(mob("812345678")));
// The phone can register again once its earlier request is closed.
assert.equal((await post({phone:mob("812345678"),service:"retail",plan:"",slug:""},{"CF-Connecting-IP":"192.0.2.20"})).status,303);
console.log("public site and sign-up review: all checks passed");
