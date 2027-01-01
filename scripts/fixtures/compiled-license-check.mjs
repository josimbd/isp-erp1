// Invoke both installations in-process against the production bundle. No
// outbound sockets, shared DB, real keys or ambient Cloudflare credentials.
import assert from "node:assert/strict";
import {randomBytes,createHash,createHmac} from "node:crypto";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";

export async function checkLicense(worker) {
 const {authority}=JSON.parse(readFileSync("app/config/license-authority.json","utf8"));
 const domain="customer.example.test", origin="https://"+domain;
 const newKey=()=>"JOS-"+randomBytes(32).toString("base64url"), key=newKey();
 const digest=createHash("sha256").update(key).digest("hex");
 const signing=randomBytes(32).toString("hex");
 const db=new DatabaseSync(":memory:");
 db.exec(readFileSync("migrations/2026-12-12-commercial-licenses.sql","utf8"));
 db.prepare("INSERT INTO commercial_licenses(domain,id,customer_name,key_hash,status,expiry_date,revision) VALUES(?,?,?,?,'active','2099-01-01',?)")
   .run(domain,crypto.randomUUID(),"Example",digest,crypto.randomUUID());
 const customer=new DatabaseSync(":memory:");
 customer.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at TEXT)");
 function binding(sqlite){
   function prepare(sql,args=[]){
     if(sql.includes("FROM staff s LEFT JOIN hrm_staff_account_controls"))return {bind(){return this},first:async()=>({id:1,role:"super_admin",name:"Example",email:"test@example.test",is_active:1,login_enabled:1,revoked_after_ms:0})};
     // The synthetic license holder is an unscoped super admin; the new
     // session and cascade checks must observe this, not fail on a fixture
     // missing D1.first(). The actual license write recheck remains asserted.
     if(sql==="SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=? LIMIT 1")return {bind(){return this},first:async()=>null};
     if(sql==="SELECT id,name,role FROM staff WHERE id=? AND is_active=1")return {bind(){return this},first:async()=>({id:1,name:"Example",role:"super_admin"})};
     if(/staff_role_assignments|hrm_staff_permission_overrides|enterprise_staff_scopes/.test(sql))return {bind(){return this},all:async()=>({results:[]})};
     const stmt=sqlite.prepare(sql);
     return {bind:(...params)=>prepare(sql,params), all:async()=>({results:stmt.all(...args)}),first:async()=>stmt.get(...args)??null,run:async()=>({meta:stmt.run(...args)})};
   }
   return {prepare};
 }
 const owner={DB:binding(db),MASTER_INSTALLATION:"true",PAYMENT_POLICY_MODE:"owner_standalone",
   STAFF_WEBAUTHN_ORIGIN:authority,LICENSE_SIGNING_SECRET:signing};
 const user=randomBytes(32).toString("hex");
 const client={DB:binding(customer),PAYMENT_POLICY_MODE:"owner_standalone",
   CACHE:{get:async id=>id==="auth:session:"+user?JSON.stringify({staffId:1,createdAt:Date.now()}):null},ERP_INSTALL_ORIGIN:origin,LICENSE_STORAGE_SECRET:randomBytes(32).toString("hex")};
 const post=(o,data)=>({method:"POST",headers:{Origin:o,"Content-Type":"application/json"},body:JSON.stringify(data)});
 const call=(path,init={},env=client)=>worker.fetch(new Request(origin+path,init),env,{});
 const transaction=(path)=>{const init=post(origin,{});init.headers.Cookie="jupiter_session="+user;return call(path,init)};
 const activate=(licenseKey)=>call("/api/license/activate",post(origin,{licenseKey}));
 const verify=(data)=>worker.fetch(new Request(authority+"/api/license/verify",post(authority,data)),owner,{});
 const status=()=>call("/api/license/status");
 const secretData=()=>customer.prepare("SELECT value FROM settings").get()?.value;
 const realFetch=globalThis.fetch, clock=Date.now;
 let checks=0, mode="normal", seen;
 globalThis.fetch=async(url,init)=>{
   checks++;
   assert.equal(url,authority+"/api/license/verify");assert.equal(init.redirect,"manual");
   assert.equal(init.credentials,"omit");assert.equal(init.method,"POST");
   assert.deepEqual(Object.keys(init.headers).sort(),["Accept","Content-Type"]);
   if(mode==="down")throw Error("Offline");
   const result=await worker.fetch(new Request(url,init),owner,{});
   if(result.status!==200)return result;
   const response=await result.json();
   if(mode==="tamper")response.token=response.token.slice(0,-3)+"000";
   if(mode==="replay")return Response.json(seen);
   seen=response;
   return Response.json(response);
 };
 try {
   assert.equal((await worker.fetch(new Request(authority+"/api/license/status"),{...owner,LICENSE_SIGNING_SECRET:undefined},{})).status,200);
   assert.equal((await worker.fetch(new Request(authority+"/api/license/verify"),owner,{})).status,405);
   assert.equal((await worker.fetch(new Request(authority+"/api/license/manage"),owner,{})).status,401);
   assert.equal((await verify({domain,licenseKey:newKey()})).status,403);
   assert.equal((await verify({domain:"other.test",licenseKey:key})).status,403);
   const issued=await verify({domain,licenseKey:key});
   assert.equal(issued.status,200);
   assert.match(issued.headers.get("cache-control"),/no-store/);
   const payload=await issued.json(), [alg,claims,mac]=payload.token.split(".");
   assert.equal(createHmac("sha256",signing).update(alg+"."+claims).digest("base64url"),mac);
   const decoded=JSON.parse(Buffer.from(claims,"base64url"));
   assert.equal(decoded.aud,origin);assert.equal(decoded.iss,authority);
   assert.equal(decoded.sub,digest);assert.equal(decoded.exp-decoded.iat,90);
   assert(!JSON.stringify(payload).includes(key));assert(!JSON.stringify(payload).includes(signing));
   for(const path of ["/","/login","/settings/master","/api/portal/login","/api/license/manage","/api/license/verify","/__manifest",
       "/api/billing-runs","/api/payments","/api/mikrotik/sync-selected-clients","/api/mikrotik/agent/poll"]){
     const res=await call(path,path.startsWith("/api/")?post(origin,{}):{});
     assert.equal(res.status,403,path);assert.equal(res.headers.get("X-ERP-License"),"locked");
   }
   assert.equal((await call("/billing/list.data")).headers.get("X-Remix-Redirect"),"/license/activate");
   assert.equal((await call("/",{headers:{"X-Forwarded-Host":new URL(authority).hostname}},owner)).status,403);
   assert.equal((await call("/",{},{})).status,403);
   assert.equal((await call("/api/license/activate",post("https://other.test",{licenseKey:key}))).status,403);
   assert.equal(checks,0);
   assert.equal((await activate(newKey())).status,403);assert.equal(secretData(),undefined);
   mode="tamper";assert.equal((await activate(key)).status,503);
   mode="replay";assert.equal((await activate(key)).status,503);
   mode="normal";assert.equal((await activate(key)).status,200);
   const ciphertext=secretData(),before=checks;
   for(const field of [key,digest,seen.token,seen.publicKey,signing])assert(!ciphertext.includes(field));
   assert.equal((await status()).status,200);assert.equal(checks,before,"cached token");
   // A licensed ISP's own Super Admin: no System Hub, but its other owner settings stay open.
   const gated=async path=>{const res=await call(path,{headers:{Cookie:"jupiter_session="+user}});return res.status===403&&(await res.text()).includes("Platform settings access required");};
   for(const path of ["/system-hub","/system-hub.data","/api/system-hub","/api/system/module-health","/api/system-hub/commercial-lifecycle","/settings/ai-constitution","/settings/security-audit-monitor","/api/security-audit-monitor"])
     assert.equal(await gated(path),true,path);
   for(const path of ["/api/backup-preflight","/api/collector/automation","/api/collector/evidence"])assert.equal(await gated(path),false,path);
   assert.equal((await call("/api/license/manage")).status,404);
   assert.equal((await call("/__manifest")).status,204);
   assert.equal((await activate(newKey())).status,403);assert.equal(secretData(),ciphertext);
   assert.equal((await worker.fetch(new Request("https://different.test/api/license/status"),client,{})).status,403);
   const now=clock();Date.now=()=>now+36000;
   const background=[];
   const valid=await worker.fetch(new Request(origin+"/api/license/status"),client,{waitUntil(p){background.push(p)}});
   assert.equal(valid.status,200);assert.equal(background.length,1);await Promise.all(background);
   assert.notEqual(secretData(),ciphertext);
   db.exec("UPDATE commercial_licenses SET status='suspended'");
   const beforeWrite=checks;
   const rejected=await transaction("/api/payments");
   assert.equal(rejected.status,403);assert.equal(checks,beforeWrite+1,"Bill receive independently rechecks");
   assert.equal((await status()).status,403);
   await worker.scheduled({cron:"* * * * *",scheduledTime:Date.now()},client,{waitUntil(){assert.fail("Suspended job ran")}});
   db.exec("UPDATE commercial_licenses SET status='active'");
   assert.equal((await activate(key)).status,200);
   db.exec("UPDATE commercial_licenses SET expiry_date='2020-01-01'");
   const beforeRun=checks;
   assert.equal((await transaction("/api/billing-runs")).status,403);
   assert.equal(checks,beforeRun+1,"Bill generation independently rechecks");
   assert.equal((await activate(key)).status,403);
   db.exec("UPDATE commercial_licenses SET expiry_date='2099-01-01'");
   assert.equal((await activate(key)).status,200);
   db.exec("UPDATE commercial_licenses SET status='suspended'");
   const beforeSync=checks;
   assert.equal((await transaction("/api/mikrotik/sync-selected-clients")).status,403);
   assert.equal(checks,beforeSync+1,"Selected client sync independently rechecks");
   db.exec("UPDATE commercial_licenses SET status='active'");
   assert.equal((await activate(key)).status,200);
   db.exec("UPDATE commercial_licenses SET status='suspended'");
   await worker.scheduled({cron:"*/5 * * * *",scheduledTime:Date.now()},client,{waitUntil(){assert.fail("Suspended cron ran")}});
   assert.equal((await status()).status,403);
   db.exec("UPDATE commercial_licenses SET status='active'");
   assert.equal((await activate(key)).status,200);
   mode="down";Date.now=()=>now+140000;
   assert.equal((await status()).status,403,"expired token during outage");
   customer.exec("UPDATE settings SET value='invalid'");
   assert.equal((await status()).status,403,"tampered storage");

   // The signed token also carries the tenant, expiry, modules and client limit.
   mode="normal";Date.now=()=>now+300000;customer.exec("DELETE FROM settings");
   db.exec(readFileSync("migrations/2026-12-31-commercial-license-scopes.sql","utf8"));
   db.prepare("INSERT INTO commercial_license_scopes(domain,tenant_id,modules_json,client_limit) VALUES(?,'customer-one',?,300)")
     .run(domain,JSON.stringify(["dashboard","clients"]));
   const bound=await (await verify({domain,licenseKey:key})).json();
   assert.deepEqual(JSON.parse(Buffer.from(bound.token.split(".")[1],"base64url")).license,
     {tenant_id:"customer-one",expiry_date:"2099-01-01",module_flags:["dashboard","clients"],client_limit:300});
   client.PAYMENT_POLICY_TENANT_ID="customer-two";
   assert.equal((await activate(key)).status,403,"a licence of another tenant");assert.equal(secretData(),undefined);
   client.PAYMENT_POLICY_TENANT_ID="customer-one";
   assert.equal((await activate(key)).status,200);
   for(const path of ["/network/olt","/network/olt.data","/api/olt/list","/hrm","/api/hrm/attendance"]){
     const res=await call(path);
     assert.equal(res.status,403,path);assert.equal(res.headers.get("X-ERP-License"),null,path+" is refused by the module gate");
   }
   for(const path of ["/customers","/api/customers"])assert.notEqual((await call(path)).status,403,path);
   console.log("PASS compiled master HS256, signed proof verification, license activation, lock, expiry, suspension, shared APIs, bill generation/receipt, MikroTik and cron");
   console.log("PASS compiled licence binding: tenant, expiry, allowed modules and client limit in the signed token");
 }finally{globalThis.fetch=realFetch;Date.now=clock;customer.close();db.close()}
}
