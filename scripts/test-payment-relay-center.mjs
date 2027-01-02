import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {runInNewContext} from "node:vm";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";

// Synthetic data only. Never contacts a provider, a proxy, Cloudflare or production D1.
const require=createRequire(import.meta.url);
const sent=[];
let network=async(url)=>{sent.push(String(url));return new Response("{}",{status:200});};
function load(file,imports={}){
 const code=ts.transpileModule(readFileSync(file,"utf8"),{fileName:file,compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,exports={};
 runInNewContext(code,{exports,Date,Intl,crypto,URL,Request,Response,Headers,TextEncoder,TextDecoder,AbortSignal,Promise,JSON,Map,Set,Array,Object,String,Number,Boolean,Error,Uint8Array,fetch:(...a)=>network(...a),require:k=>{if(k in imports)return imports[k];if(k.startsWith("."))throw Error("Unmapped "+k+" in "+file);return require(k);}});return exports;
}
const sql=new DatabaseSync(":memory:");
const db={prepare(q){const stmt=sql.prepare(q);let args=[];return {bind(...v){args=v;return this},async first(column){const row=stmt.get(...args)||null;return column&&row?row[column]:row},async all(){return {results:stmt.all(...args)}},async run(){return {meta:stmt.run(...args),success:true}}}}};
sql.exec(`CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT);INSERT INTO staff VALUES(7,'Owner');
CREATE TABLE erp_audit_logs(id INTEGER PRIMARY KEY AUTOINCREMENT,actor_staff_id INTEGER,action TEXT,module TEXT,entity_type TEXT,entity_id TEXT,before_json TEXT,after_json TEXT,created_at TEXT DEFAULT (datetime('now')));`);
// Only the two tables this view reads, taken from the real migration.
const suite=readFileSync("migrations/2026-12-20-payment-suite.sql","utf8");
sql.exec(readFileSync("migrations/2027-01-02-payment-egress-log.sql","utf8"));
for(const name of ["payment_suite_settings","payment_suite_proxies"])sql.exec(suite.match(new RegExp("CREATE TABLE IF NOT EXISTS "+name+" \\([\\s\\S]*?\\n\\);"))[0]);

const tenant="owner_standalone",nodeA="11111111-1111-4111-8111-111111111111",nodeB="22222222-2222-4222-8222-222222222222";
const now=Date.now();
sql.prepare("INSERT INTO payment_suite_proxies(tenant_id,node_id,name,origin,enabled,secret_cipher,secret_iv,heartbeat_ms,exit_ip,latency_ms) VALUES(?,?,?,?,?,?,?,?,?,?)").run(tenant,nodeA,"BD proxy","https://proxy-a.example.com",1,"CIPHER-SECRET","IV-SECRET",now,"8.8.8.8",42);
sql.prepare("INSERT INTO payment_suite_proxies(tenant_id,node_id,name,origin,enabled,secret_cipher,secret_iv,heartbeat_ms) VALUES(?,?,?,?,?,?,?,?)").run(tenant,nodeB,"Spare","https://proxy-b.example.com",1,"CIPHER-SECRET-2","IV-SECRET-2",now-600000);
sql.prepare("INSERT INTO payment_suite_settings(tenant_id,primary_proxy,secondary_proxy) VALUES(?,?,?)").run(tenant,nodeA,nodeB);

const tenantPolicy={paymentPortalTenant:e=>e.PAYMENT_POLICY_MODE==="owner_standalone"?tenant:null,permitsFeature:()=>true,permitsGateway:()=>true,readPaymentPolicy:async()=>({})};
const policy=load("app/lib/payments-suite-policy.server.ts",{"./payment-settlement.server":{getPaymentSettlementScope:async()=>({})},"./payment-tenant-policy.server":tenantPolicy});
const statusOf=(p,at=Date.now())=>!p.enabled?{online:false,reason:"Disabled"}:!p.heartbeat_ms||at-p.heartbeat_ms>120000?{online:false,reason:"Heartbeat missed >2 min"}:p.last_error?{online:false,reason:p.last_error}:{online:true,reason:"Heartbeat current"};
const audits=[];
let manage=true;
const control={jsonHeaders:{},randomToken:()=>"c".repeat(64),openSecret:async()=>{throw Error("secret opened in test");},statusOf,
 access:async()=>({a:{staffId:7},tenant,manage,edit:true,policy:{}}),
 audit:async(e,a,entity,id,info)=>{audits.push({entity,id,info});await e.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.suite.updated','payments',?,?,?)").bind(a.staffId,entity,id,JSON.stringify(info)).run();}};
const ipPool=raw=>{const ips=[...new Set(String(raw).split(/[\s,;]+/).filter(Boolean))];if(!ips.length||!ips.every(x=>/^(?:\d{1,3}\.){3}\d{1,3}$/.test(x)))throw Error("NAGAD_INVALID_PUBLIC_IPV4_POOL");return ips;};
const nagadProxy={parseNagadPool:ipPool,nagadPool:async()=>["8.8.4.4"]};
const ssl=load("app/lib/sslcommerz-sandbox.server.ts",{"./payment-gateway-relay.server":{},"./payment-provider-transport.server":{}});
const egress=load("app/lib/payment-egress-log.server.ts");
let relay;
const center=load("app/lib/payment-relay-center.server.ts",{"./payments-suite-policy.server":policy,"./payments-suite-control.server":control,"./nagad-checkout.constants":load("app/lib/nagad-checkout.constants.ts"),"./sslcommerz-sandbox.server":ssl,"./nagad-proxy.server":nagadProxy,"./payment-egress-log.server":egress});
relay=load("app/lib/payment-gateway-relay.server.ts",{"./payments-suite-policy.server":policy,"./payment-tenant-policy.server":tenantPolicy,"./payments-suite-control.server":control,"./nagad-proxy.server":nagadProxy,"./payment-relay-center.server":center,"./payment-egress-log.server":egress});

const env={DB:db,PAYMENT_POLICY_MODE:"owner_standalone",PAYMENT_SUITE_PROXY_ORIGINS:"https://proxy-a.example.com",PAYMENT_SUITE_TUNNEL_PROXY_ORIGINS:"",BKASH_V2_ENVIRONMENT:"sandbox",BKASH_V2_BASE_URL:"https://tokenized.sandbox.bka.sh/v2/"};
const call=async(op,body)=>{const r=await relay.relayAction(env,new Request("https://erp.example.com/api/payments/provider-profile/"+op,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}),op);return {status:r.status,body:await r.json()};};

// Adapter catalogue: addresses come from the adapters' own settings, not the page.
const adapters=center.relayAdapters(env),find=(p,m)=>adapters.find(a=>a.provider===p&&a.environment===m);
assert.equal(find("bkash","sandbox").expectedOrigin,"https://tokenized.sandbox.bka.sh");
assert.equal(find("bkash","live").expectedOrigin,null,"bKash live address is unknown while the server runs Sandbox");
assert.equal(find("nagad","live").support,"relay");assert.equal(find("nagad","sandbox").support,"dedicated");
assert.equal(find("nagad","live").expectedOrigin,"https://api.mynagad.com");
assert.equal(find("sslcommerz","live").expectedOrigin,ssl.sslOrigins.live);
assert.equal(find("bkash_paybill","live").support,"inbound");assert.equal(find("upay","live").support,"route-only");
console.log("PASS every gateway and mode is listed with how it connects");

// Save a route, then read the overview the System Hub shows.
let out=await call("relay-save",{provider:"sslcommerz",environment:"sandbox",origin:"https://sandbox.sslcommerz.com",prefix:"/",healthPath:"/",ips:"8.8.8.8",nodes:[nodeA],enabled:false,methods:["GET","POST"]});
assert.equal(out.status,200,JSON.stringify(out.body));
out=await call("relay-overview",{});
assert.equal(out.status,200);
const view=out.body,raw=JSON.stringify(view);
assert.ok(!raw.includes("CIPHER-SECRET")&&!raw.includes("IV-SECRET"),"proxy secrets never leave the server");
assert.equal(view.profiles.length,1);assert.equal(view.adapters.length,adapters.length);
const a=view.proxies.find(p=>p.node_id===nodeA),b=view.proxies.find(p=>p.node_id===nodeB);
assert.deepEqual([a.online,a.approval,a.exitIp,a.latencyMs],[true,"deployment","8.8.8.8",42]);
assert.deepEqual([b.online,b.approval],[false,"none"]);
assert.deepEqual(view.deployment.proxyOrigins,["https://proxy-a.example.com"]);
assert.deepEqual(view.nagadEgress,["8.8.4.4"]);
assert.equal(view.audit[0].actor,"Owner");assert.equal(view.audit[0].target,"sslcommerz:sandbox");assert.match(view.audit[0].change,/Saved · OFF/);
console.log("PASS overview shows routes, proxy health and the change log without secrets");

// Quick switch.
out=await call("relay-toggle",{provider:"sslcommerz",environment:"sandbox",enabled:true});
assert.equal(out.status,200,JSON.stringify(out.body));
const saved=()=>JSON.parse(sql.prepare("SELECT value FROM settings WHERE key=?").get("payment-relay:profiles:"+tenant).value);
assert.equal(saved()[0].enabled,true);
assert.equal(JSON.stringify(audits.at(-1).info),JSON.stringify({origin:"https://sandbox.sslcommerz.com",enabled:true,was:false}));
out=await call("relay-toggle",{provider:"sslcommerz",environment:"sandbox",enabled:false});
assert.equal(saved()[0].enabled,false);assert.equal(saved()[0].origin,"https://sandbox.sslcommerz.com","switching keeps the saved route");
out=await call("relay-overview",{});assert.match(out.body.audit[0].change,/Switched OFF/);
console.log("PASS relay switches ON and OFF, keeps the route and logs who changed it");

// Switching ON re-checks the proxy: a proxy that lost approval cannot be enabled.
const list=saved();list[0].nodes=[nodeB];sql.prepare("UPDATE settings SET value=? WHERE key=?").run(JSON.stringify(list),"payment-relay:profiles:"+tenant);
out=await call("relay-toggle",{provider:"sslcommerz",environment:"sandbox",enabled:true});
assert.equal(out.status,400);assert.equal(out.body.error,"RELAY_PROXY_NOT_APPROVED");assert.equal(saved()[0].enabled,false);
out=await call("relay-toggle",{provider:"nagad",environment:"live",enabled:true});
assert.equal(out.body.error,"RELAY_SAVE_PROFILE_FIRST");
out=await call("relay-toggle",{provider:"sslcommerz",environment:"sandbox",enabled:"yes"});
assert.equal(out.body.error,"RELAY_INVALID_PROFILE");
manage=false;out=await call("relay-overview",{});assert.equal(out.status,403);manage=true;
console.log("PASS switching ON re-checks approval; unknown routes and non-administrators are refused");

// Each outbound request records its route and IPv4, never the query, body or references.
out=await relay.gatewayRelayFetch(env,tenant,"bkash","sandbox","https://tokenized.sandbox.bka.sh/v2/tokenized-checkout/payment/status/TR0011ABCD123456?app_secret=never",{method:"POST",body:'{"amount":"10"}'});
assert.equal(out.status,200);assert.equal(sent.length,1);
network=async()=>{throw Error("TIMEOUT");};
await assert.rejects(relay.gatewayRelayFetch(env,tenant,"nagad","live","https://api.mynagad.com/api/dfs/verify/payment/2701021234567",{method:"GET"}),/TIMEOUT/);
const rows=JSON.parse(JSON.stringify(await egress.egressLog(env,tenant)));
assert.equal(rows.length,2);
assert.deepEqual([rows[1].provider,rows[1].route,rows[1].ip,rows[1].http,rows[1].outcome],["bkash","direct",null,200,"ok"]);
assert.equal(rows[1].path,"/v2/tokenized-checkout/payment/status/*");
assert.deepEqual([rows[0].provider,rows[0].environment,rows[0].outcome,rows[0].path],["nagad","live","TIMEOUT","/api/dfs/verify/payment/*"]);
const stored=JSON.stringify(sql.prepare("SELECT * FROM payment_egress_log").all());
assert.ok(!stored.includes("never")&&!stored.includes("amount")&&!stored.includes("2701021234567"),"no query, body or reference is stored");
out=await call("relay-overview",{});assert.equal(out.body.egress.length,2);
sql.exec("DROP TABLE payment_egress_log");network=async()=>new Response("{}",{status:201});
assert.equal((await relay.gatewayRelayFetch(env,tenant,"bkash","sandbox","https://tokenized.sandbox.bka.sh/v2/x",{method:"POST"})).status,201,"a missing log table never blocks a payment request");
console.log("PASS each gateway request logs its route and IPv4 without payment details");
