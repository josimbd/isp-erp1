// Real Worker Web Crypto, fetch implementation and two disposable D1 stores.
// The second Worker can only talk to the first, never a production server.
const {Miniflare,convertV4MiniflareOptions}=require("miniflare");
const {readFileSync}=require("node:fs");
const {buildSync}=require("esbuild");
const {createHash,randomBytes}=require("node:crypto");
const assert=require("node:assert/strict");
const {authority}=require("../app/config/license-authority.json");
const compatibilityDate=JSON.parse(readFileSync("wrangler.jsonc","utf8")).compatibility_date;
const script=buildSync({
  stdin:{contents:`
    import {commercialGate} from "./app/lib/commercial-license.server";
    import {moduleGate} from "./app/lib/module-access.server";
    export default {
      async fetch(request,env,ctx) {
        return (await commercialGate(env,request,ctx)) ?? (await moduleGate(env,new URL(request.url).pathname)) ?? new Response("ok");
      }
    }`,resolveDir:process.cwd(),loader:"ts"},
  bundle:true,format:"esm",write:false,platform:"browser",minify:true
}).outputFiles[0].text;
function instance(bindings,outboundService) {
  const opts={cf:false,workers:[{name:"fixture",modules:true,script,compatibilityDate,bindings,d1Databases:["DB"],outboundService}]};
  return new Miniflare(convertV4MiniflareOptions ? convertV4MiniflareOptions(opts) : opts);
}
const fresh=()=>randomBytes(32).toString("hex");
const master=instance({
  MASTER_INSTALLATION:"true",STAFF_WEBAUTHN_ORIGIN:authority,
  LICENSE_SIGNING_SECRET:fresh(),PAYMENT_POLICY_MODE:"owner_standalone"
},async()=>{throw Error("Unexpected master subrequest")});
const domain="customer.example.test",origin="https://"+domain;
const licenseKey="JOS-"+randomBytes(32).toString("base64url");
const client=instance({ERP_INSTALL_ORIGIN:origin,LICENSE_STORAGE_SECRET:fresh(),PAYMENT_POLICY_MODE:"owner_standalone",PAYMENT_POLICY_TENANT_ID:"isp-one"},async r=>{
  assert.equal(r.url,authority+"/api/license/verify");
  assert.equal(r.headers.get("Cookie"),null);
  return master.dispatchFetch(r.url,{method:"POST",headers:{"Content-Type":"application/json"},body:await r.text()});
});
(async()=>{
 try {
   const [db,customer]=await Promise.all([master.getD1Database("DB"),client.getD1Database("DB")]);
   await db.prepare(readFileSync("migrations/2026-12-12-commercial-licenses.sql","utf8")).run();
   await db.prepare("INSERT INTO commercial_licenses(domain,id,customer_name,key_hash,expiry_date,status,revision) VALUES(?,?,?,?,?,?,?)")
     .bind(domain,crypto.randomUUID(),"Fixture",createHash("sha256").update(licenseKey).digest("hex"),"2099-12-01","active",crypto.randomUUID()).run();
   await db.prepare(readFileSync("migrations/2026-12-31-commercial-license-scopes.sql","utf8")).run();
   const bind=tenant=>db.prepare("INSERT OR REPLACE INTO commercial_license_scopes(domain,tenant_id,modules_json,client_limit) VALUES(?,?,?,300)")
     .bind(domain,tenant,JSON.stringify(["dashboard","clients"])).run();
   await bind("isp-two");
   await customer.prepare("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)").run();
   const headers={"Content-Type":"application/json"};
   const issue=await master.dispatchFetch(authority+"/api/license/verify",{method:"POST",headers,body:JSON.stringify({licenseKey,domain})});
   assert.equal(issue.status,200);
   assert.equal((await issue.json()).token.split(".").length,3);
   const activate=()=>client.dispatchFetch(origin+"/api/license/activate",{
     method:"POST",headers:{...headers,Origin:origin},body:JSON.stringify({licenseKey})
   });
   assert.equal((await client.dispatchFetch(origin+"/login")).status,403);
   assert.equal((await activate()).status,403,"a licence for another tenant");
   await bind("isp-one");
   assert.equal((await activate()).status,200);
   assert.equal((await client.dispatchFetch(origin+"/customers")).status,200);
   assert.equal((await client.dispatchFetch(origin+"/hrm")).status,403,"a module outside the licence");
   assert.equal((await client.dispatchFetch(origin+"/api/license/status")).status,200);
   await db.prepare("UPDATE commercial_licenses SET status='suspended'").run();
   assert.equal((await activate()).status,403);
   console.log("PASS workerd with separate master/customer D1 stores, crypto, tenant and module binding, verification and activation");
 }finally{await Promise.all([master.dispose(),client.dispose()])}
})().catch(error=>{console.error(error);process.exitCode=1});
