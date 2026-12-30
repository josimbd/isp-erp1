import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
import worker from "../apps/control-plane/worker.mjs";
const load=(file,imports={})=>{const mod={exports:{}};new Function("exports","module","require",ts.transpileModule(readFileSync(file,"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(mod.exports,mod,name=>{if(!Object.hasOwn(imports,name))throw Error("Unexpected import "+name);return imports[name]});return mod.exports;};
const auth=load("app/lib/auth.server.ts"),policy=load("app/lib/payment-tenant-policy.server.ts"),license=load("app/lib/commercial-license-config.server.ts",{"../config/license-authority.json":{default:{authority:"https://erp.owner.invalid",website:"https://owner.invalid"}}}),identity=load("app/lib/installation-identity.server.ts",{"./payment-tenant-policy.server":policy}),master=load("app/lib/master-settings-access.server.ts",{"./payment-tenant-policy.server":policy,"./enterprise-controls.server":{centralControls:async()=>null},"./master-settings-groups":load("app/lib/master-settings-groups.ts")}),vault=load("app/lib/payment-merchant-vault.server.ts"),paymentScope=load("app/lib/payment-settings-access.server.ts",{"./auth.server":auth,"./payment-tenant-policy.server":policy});
const bridge=load("app/lib/joslink-commercial-provisioning.server.ts",{"./auth.server":auth,"./commercial-license-config.server":license,"./installation-identity.server":identity,"./master-settings-access.server":master,"./payment-merchant-vault.server":vault,"./payment-settings-access.server":paymentScope,"./payment-tenant-policy.server":policy});
function d1(sqlite){
 class Statement{constructor(sql,args=[]){this.sql=sql;this.args=args}bind(...args){return new Statement(this.sql,args)}async all(){return {results:sqlite.prepare(this.sql).all(...this.args)}}async first(){return sqlite.prepare(this.sql).get(...this.args)??null}async run(){return {meta:sqlite.prepare(this.sql).run(...this.args)}}}
 return {prepare:q=>new Statement(q),batch:async ss=>{sqlite.exec("BEGIN");try{const r=[];for(const s of ss)r.push(await s.run());sqlite.exec("COMMIT");return r}catch(e){sqlite.exec("ROLLBACK");throw e}}};
}
const db=new DatabaseSync(":memory:"),buyerA=new DatabaseSync(":memory:"),buyerB=new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys=ON; CREATE TABLE old_broker_fixture(value TEXT); INSERT INTO old_broker_fixture VALUES('preserved');");
const migration=readFileSync("apps/control-plane/migrations/joslink-license/0001_license_control.sql","utf8");
db.exec(migration);db.exec(migration);
const random=()=>Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
const authority="https://license.fixture.invalid",masterOrigin="https://master.fixture.invalid",control={CONTROL_DB:d1(db),MASTER_ORIGIN:masterOrigin,MASTER_ACCESS_AUD:"fixture-aud",MASTER_EMAIL_ALLOWLIST:"owner@example.invalid",JOSLINK_LICENSE_MODE:"isolated-license-v1",JOSLINK_LICENSE_API_ORIGIN:authority,JOSLINK_LICENSE_CORS_ORIGINS:"https://buyer-a.invalid,https://buyer-b.invalid",SIGNING_SECRET:random(),JOSLINK_LICENSE_RATE_LIMIT:{limit:async()=>({success:true})}};
const ctx={access:{aud:"fixture-aud",getIdentity:async()=>({email:"owner@example.invalid"})}};
const admin=(form,c=ctx)=>worker.fetch(new Request(masterOrigin+"/saas/joslink-license-payment",form?{method:"POST",headers:{Origin:masterOrigin,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams(form)}:{}),control,c);
const publicAPI=(body,origin)=>worker.fetch(new Request(authority+"/api/v1/verify",{method:"POST",headers:{"Content-Type":"application/json",...(origin?{Origin:origin}:{})},body:JSON.stringify(body)}),control,{});
const a={installation_id:"install-fixture-a",tenant_id:"tenant-a",domain_or_ip:"buyer-a.invalid"},b={installation_id:"install-fixture-b",tenant_id:"tenant-b",domain_or_ip:"buyer-b.invalid"};
const keyFrom=async result=>{assert.equal(result.status,200);const key=(await result.text()).match(/<code>([A-Za-z0-9_-]{43})<\/code>/)?.[1];assert.ok(key);return key;};
const enroll=info=>({intent:"enroll",...info,identity_evidence:"synthetic-domain-verified",confirmed:"yes"});
const keyA=await keyFrom(await admin(enroll(a))),keyB=await keyFrom(await admin(enroll(b)));
assert.equal((await admin(enroll(a),{})).status,403);
const settings={intent:"settings",revision:"1",bkash_number:"+1 202 555 0100",nagad_number:"",gateway_url:"https://pay.example.invalid/",hello_email:"sales@example.invalid",support_email:"help@example.invalid",support_phone:"+1 202 555 0101"};
assert.equal((await admin(settings)).status,200);
function installation(sqlite,info,key){
 sqlite.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);CREATE TABLE tenant_installation_state(tenant_id TEXT);CREATE TABLE enterprise_staff_scopes(staff_id INTEGER);CREATE TABLE staff_branch_scopes(staff_id INTEGER);CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER);");sqlite.prepare("INSERT INTO tenant_installation_state VALUES(?)").run(info.tenant_id);
 return {DB:d1(sqlite),CACHE:{},PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:info.tenant_id,PAYMENT_POLICY_DB:{},JOSLINK_COMMERCIAL_PROVISIONING:"true",ERP_INSTALL_ORIGIN:"https://"+info.domain_or_ip,JOSLINK_INSTALLATION_ID:info.installation_id,JOSLINK_API_ORIGIN:authority,LICENSE_SERVER_URL:authority,LICENSE_KEY:key,JOSLINK_LICENSE_STORAGE_KEY:Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex")};
}
const envA=installation(buyerA,a,keyA),envB=installation(buyerB,b,keyB),actor={role:"admin",staffId:1,email:"admin@example.invalid",permissions:[],name:"Fixture"};
const req=(env,body)=>new Request(env.ERP_INSTALL_ORIGIN+"/api/joslink-license",{method:body?"POST":"GET",headers:body?{"Content-Type":"application/json",Origin:env.ERP_INSTALL_ORIGIN}:{},...(body?{body:JSON.stringify(body)}:{})});
let urls=[],proofs=[];const originalFetch=globalThis.fetch;
globalThis.fetch=async(url,init)=>{
 assert.match(url,/^https:\/\/license\.fixture\.invalid\/api\/v1\/(verify|submit-payment)$/);assert.equal(init.credentials,"omit");assert.equal(init.redirect,"error");assert.equal(Object.hasOwn(envA,"SIGNING_SECRET"),false);
 urls.push(url);const res=await worker.fetch(new Request(url,init),control,{});
 if(url.endsWith("/verify")&&res.status===200)proofs.push(await res.clone().json());
 return res;
};
try{
 const first=await bridge.joslinkLicenseAction(envA,req(envA),actor);
 assert.equal(first.status,200);const status=await first.json();assert.equal(status.active,false);assert.equal(status.payment.bkash_number,settings.bkash_number);
 assert.ok(!Object.hasOwn(status,"submission_token")&&!Object.hasOwn(status,"token")&&!JSON.stringify(status).includes(keyA));
 assert.equal((await bridge.requireJoslinkProvisioning(envA,req(envA))).status,402);
 const wrong=await bridge.joslinkLicenseAction({...envB,LICENSE_KEY:keyA},req(envB),actor);assert.equal((await wrong.json()).payment,null);
 const cross={...envB,ERP_INSTALL_ORIGIN:envA.ERP_INSTALL_ORIGIN};assert.equal((await bridge.requireJoslinkProvisioning(cross,req(cross))).status,402);
 const submitted={operation:"submit",method:"bkash",trx_id:"FIXTURE_E2E_001",contact:"buyer@example.invalid"};
 assert.deepEqual(await (await bridge.joslinkLicenseAction(envA,req(envA,submitted),actor)).json(),{ok:true,status:"pending"});
 assert.deepEqual(await (await bridge.joslinkLicenseAction(envA,req(envA,submitted),actor)).json(),{ok:true,status:"pending"});
 assert.equal(db.prepare("SELECT count(*) n FROM joslink_payment_requests").get().n,1);
 assert.equal(db.prepare("SELECT state FROM joslink_licenses WHERE installation_id=?").get(a.installation_id).state,"pending");
 assert.equal((await bridge.requireJoslinkProvisioning(envA,req(envA))).status,402);
 const receipt=db.prepare("SELECT request_id FROM joslink_payment_requests").get().request_id,end=new Date(Date.now()+7*86400000).toISOString().slice(0,10);
 assert.equal((await admin({intent:"approve",request_id:receipt,review_evidence:"synthetic-owner-proof",expires_at:end,confirmed:"no"})).status,400);
 const issued=await keyFrom(await admin({intent:"approve",request_id:receipt,review_evidence:"synthetic-owner-proof",expires_at:end,confirmed:"yes"}));
 assert.notEqual(issued,keyA);
 assert.equal((await bridge.requireJoslinkProvisioning(envA,req(envA))).status,402);
 const activated=await bridge.joslinkLicenseAction(envA,req(envA,{operation:"activate",license_key:issued}),actor);const projection=await activated.json();assert.equal(projection.active,true);assert.ok(!JSON.stringify(projection).includes(issued)&&!Object.hasOwn(projection,"token"));
 assert.equal(await bridge.requireJoslinkProvisioning(envA,req(envA)),null);
 const proof=proofs.at(-1),[body,signature]=proof.token.split("."),key=await crypto.subtle.importKey("raw",Buffer.from(control.SIGNING_SECRET,"base64url"),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
 assert.equal(await crypto.subtle.verify("HMAC",key,Buffer.from(signature,"base64url"),new TextEncoder().encode("joslink-proof-v1."+body)),true);
 assert.equal(proof.tenant_id,a.tenant_id);assert.equal(proof.installation_id,a.installation_id);assert.equal(proof.domain_or_ip,a.domain_or_ip);assert.ok(proof.expires_at<=Date.now()+86400000&&proof.expires_at<=proof.license_expires_at);
 const browserCall=await publicAPI({...a,license_key:issued,nonce:random(),issued_at:Date.now()},envA.ERP_INSTALL_ORIGIN);assert.equal(browserCall.status,200);assert.equal(browserCall.headers.get("Access-Control-Allow-Origin"),envA.ERP_INSTALL_ORIGIN);
 assert.equal((await publicAPI({...a,license_key:issued,nonce:random(),issued_at:Date.now()},"https://other.invalid")).status,403);
 const replay={...a,license_key:issued,nonce:random(),issued_at:Date.now()};assert.equal((await publicAPI(replay)).status,200);assert.equal((await publicAPI(replay)).status,409);
 let row=db.prepare("SELECT revision FROM joslink_licenses WHERE installation_id=?").get(a.installation_id);
 assert.equal((await admin({intent:"suspend",installation_id:a.installation_id,revision:String(row.revision),reason:"synthetic-hold"})).status,200);
 assert.equal((await bridge.requireJoslinkProvisioning(envA,req(envA))).status,402);
 row=db.prepare("SELECT revision FROM joslink_licenses WHERE installation_id=?").get(a.installation_id);
 assert.equal((await admin({intent:"resume",installation_id:a.installation_id,revision:String(row.revision),reason:"synthetic-resume"})).status,200);
 assert.equal(await bridge.requireJoslinkProvisioning(envA,req(envA)),null);
 db.prepare("UPDATE joslink_licenses SET expires_at=? WHERE installation_id=?").run(Date.now()-1000,a.installation_id);
 assert.equal((await bridge.requireJoslinkProvisioning(envA,req(envA))).status,402);
 assert.equal((await bridge.requireJoslinkProvisioning(envB,req(envB))).status,402);
 assert.equal(db.prepare("SELECT value FROM old_broker_fixture").get().value,"preserved");
 assert.equal(buyerB.prepare("SELECT count(*) n FROM settings").get().n,0);
 assert.ok(!buyerA.prepare("SELECT value FROM settings").get().value.includes(issued));
 assert.ok(urls.length>0);
 console.log("PASS real standalone control Worker + actual ERP bridge: scoped pending, formatted dynamic payment, duplicate receipt, manual approval/rotation, HMAC proof cap, online suspension/expiry, replay/CORS and cross-tenant denial; isolated synthetic databases only.");
}finally{globalThis.fetch=originalFetch;db.close();buyerA.close();buyerB.close();}
