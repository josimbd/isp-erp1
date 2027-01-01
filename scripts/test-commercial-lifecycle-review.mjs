import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {DatabaseSync} from "node:sqlite";
import ts from "typescript";
const load=(file,imports={})=>{const mod={exports:{}};new Function("exports","module","require",ts.transpileModule(readFileSync(file,"utf8"),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText)(mod.exports,mod,name=>{if(!Object.hasOwn(imports,name))throw Error("Unexpected import "+name);return imports[name]});return mod.exports;};
const auth=load("app/lib/auth.server.ts"),passkey=load("app/lib/staff-webauthn.server.ts",{"./auth.server":auth});
const groups=load("app/lib/master-settings-groups.ts"),policy=load("app/lib/payment-tenant-policy.server.ts");
const owner=load("app/lib/master-settings-access.server.ts",{"./payment-tenant-policy.server":policy,"./enterprise-controls.server":{centralControls:async()=>null},"./master-settings-groups":groups});
// The installation check has its own tests in test-system-hub.mjs.
const hubOwner=load("app/lib/system-hub-owner.server.ts",{"./commercial-license-config.server":{isLicenseAuthority:()=>true},"./master-settings-access.server":owner});
const access=load("app/lib/system-hub-access.server.ts",{"./auth.server":auth,"./system-hub-owner.server":hubOwner,"./payment-tenant-policy.server":policy,"./staff-webauthn.server":passkey});
let projectionReads=0,auditReads=0,backupReads=0;
const primitives=load("workers/lib/backup-crypto.ts");
const safety=load("app/lib/platform-backup-review.server.ts",{"../../workers/lib/backup-crypto":primitives});
const realProjection=load("app/lib/system-hub-projections.server.ts",{"./auth.server":auth,"./master-settings-access.server":owner,"./storage-governance.server":{},"./storage-routing-draft.server":{},"./platform-backup-review.server":safety});
const projection={hubProjection:async(c,section)=>{projectionReads++;return section==="backup"?realProjection.hubProjection(c,section):{source:"synthetic-safe"};},hubSection:realProjection.hubSection,hubAuditReview:async()=>{auditReads++;return [{source:"synthetic-safe"}];}};
const api=load("app/routes/api.system-hub.ts",{"../lib/system-hub-access.server":access,"../lib/system-hub-projections.server":projection});
const db=new DatabaseSync(":memory:");
db.exec("PRAGMA foreign_keys=ON; CREATE TABLE staff(id INTEGER PRIMARY KEY,name TEXT,email TEXT,role TEXT,is_active INTEGER);CREATE TABLE staff_auth(staff_id INTEGER PRIMARY KEY,password_hash TEXT,password_salt TEXT,iterations INTEGER);CREATE TABLE hrm_staff_account_controls(staff_id INTEGER PRIMARY KEY,login_enabled INTEGER DEFAULT 1,revoked_after_ms INTEGER DEFAULT 0);CREATE TABLE staff_geo_active_sessions(session_digest TEXT PRIMARY KEY,staff_id INTEGER,last_verified_ms INTEGER);CREATE TABLE enterprise_staff_scopes(staff_id INTEGER);CREATE TABLE staff_branch_scopes(staff_id INTEGER);CREATE TABLE staff_direct_pop_scopes(staff_id INTEGER);CREATE TABLE erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id);INSERT INTO staff VALUES(1,'Synthetic Owner','fixture@example.invalid','super_admin',1),(2,'Synthetic Admin','fixture2@example.invalid','admin',1),(3,'Synthetic Scoped','fixture3@example.invalid','super_admin',1);INSERT INTO staff_branch_scopes VALUES(3);");
for(const name of ["2026-11-29-staff-session-d1-authority.sql","2026-11-29-staff-passkey-recovery.sql","2026-12-24-system-hub-security.sql","2026-12-24-system-hub-security.sql"])db.exec(readFileSync("migrations/"+name,"utf8"));
function stmt(sql,args=[]){return {bind(...values){return stmt(sql,values)},async first(column){const row=db.prepare(sql).get(...args)??null;return column?row?.[column]??null:row;},async all(){return {results:db.prepare(sql).all(...args)}},async run(){return {meta:{changes:Number(db.prepare(sql).run(...args).changes)}}}}}
const D1={prepare:stmt,async batch(stmts){db.exec("BEGIN");try{const result=[];for(const s of stmts)result.push(await s.run());db.exec("COMMIT");return result;}catch(e){db.exec("ROLLBACK");throw e;}}};
const scope={tenantId:"owner_standalone",staffId:1,origin:"https://erp.example.invalid",rpId:"erp.example.invalid"};
const pepper=Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
const env={DB:D1,CACHE:{},STAFF_SESSION_D1_MODE:"authoritative",PAYMENT_POLICY_MODE:"owner_standalone",STAFF_WEBAUTHN_ORIGIN:scope.origin,SYSTEM_HUB_PIN_PEPPER:pepper};
const password=["synthetic","credential",crypto.randomUUID()].join("-"),pin="31415926",pin2="27182818",hashed=await auth.hashPassword(password);
db.prepare("INSERT INTO staff_auth VALUES(?,?,?,?)").run(1,hashed.passwordHash,hashed.passwordSalt,hashed.iterations);
db.prepare("INSERT INTO hrm_staff_account_controls(staff_id,staff_passkey_required) VALUES(1,1)").run();
const {publicKey,privateKey}=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
const jwk=await crypto.subtle.exportKey("jwk",publicKey),id=passkey.toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
db.prepare("INSERT INTO staff_passkey_credentials VALUES(?,?,?,?,?,?,?,?,?)").run(scope.tenantId,1,id,scope.origin,jwk.x,jwk.y,0,crypto.randomUUID(),Date.now());
const token=await auth.createAdminSession(env,1),token2=await auth.createAdminSession(env,1),admin=await auth.createAdminSession(env,2),scoped=await auth.createAdminSession(env,3);
const request=(body,sessionToken=token,grant="",origin=scope.origin)=>new Request(scope.origin+"/api/system-hub",{method:body?"POST":"GET",headers:{Cookie:"jupiter_session="+sessionToken+(grant?"; "+grant:""),...(body?{"Content-Type":"application/json",Origin:origin}:{})},...(body?{body:JSON.stringify(body)}:{})});
const call=(body,sessionToken=token,grant="",e=env,origin=scope.origin)=>api.action({context:{cloudflare:{env:e}},request:request(body,sessionToken,grant,origin)});
const read=(sessionToken=token,grant="",e=env)=>api.loader({context:{cloudflare:{env:e}},request:request(null,sessionToken,grant)});
const count=(t)=>db.prepare("SELECT count(*) n FROM "+t).get().n;
assert.equal((await read(admin)).status,403);assert.equal((await read(scoped)).status,403);
assert.equal((await read(token,"",{...env,PAYMENT_POLICY_MODE:"central_managed",PAYMENT_POLICY_TENANT_ID:"fixture",PAYMENT_POLICY_DB:{}})).status,401);
assert.equal((await read()).status,403);assert.equal(projectionReads,0);
assert.equal((await call({op:"unlock",pin})).status,403);
assert.equal((await call({op:"setup-begin",password},token,"",env,"https://other.invalid")).status,403);
assert.equal((await call({op:"setup-begin",password},token,"",{...env,SYSTEM_HUB_PIN_PEPPER:undefined})).status,503);
db.prepare("UPDATE hrm_staff_account_controls SET staff_passkey_required=0 WHERE staff_id=1").run();
assert.equal((await call({op:"setup-begin",password})).status,503);
db.prepare("UPDATE hrm_staff_account_controls SET staff_passkey_required=1 WHERE staff_id=1").run();
const start=await (await call({op:"setup-begin",password})).json();assert.ok(start.challenge);
const text=s=>Buffer.from(s,"utf8"),concat=(...args)=>Buffer.concat(args.map(Buffer.from));
const rpHash=Buffer.from(await crypto.subtle.digest("SHA-256",text(scope.rpId)));
function der(raw){const parts=[raw.slice(0,32),raw.slice(32,64)].map(v=>{let p=0;while(p<v.length-1&&v[p]===0)p++;v=v.slice(p);if(v[0]&128)v=concat(Buffer.from([0]),v);return concat(Buffer.from([2,v.length]),v)});const body=concat(...parts);return concat(Buffer.from([48,body.length]),body);}
async function assertion(challenge,counter=1,origin=scope.origin){
 const payload=text(JSON.stringify({type:"webauthn.get",challenge,origin,crossOrigin:false})),flags=Buffer.alloc(5);flags[0]=5;flags.writeUInt32BE(counter,1);
 const header=concat(rpHash,flags),digest=Buffer.from(await crypto.subtle.digest("SHA-256",payload));
 const signature=new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},privateKey,concat(header,digest)));
 return {id,rawId:id,type:"public-key",response:{clientDataJSON:passkey.toBase64Url(payload),authenticatorData:passkey.toBase64Url(header),signature:passkey.toBase64Url(der(signature)),userHandle:await passkey.passkeyUserHandle(scope)}};
}
const finish={op:"setup-finish",password,pin,confirmPin:pin,challenge:start.challenge,assertion:await assertion(start.challenge)};
assert.equal((await call(finish,token2)).status,409);
assert.equal((await call({...finish,assertion:await assertion(start.challenge,1,"https://other.invalid")})).status,403);
assert.equal((await call(finish)).status,200);assert.equal(count("system_hub_pin_credentials"),1);
const stored=db.prepare("SELECT * FROM system_hub_pin_credentials").get();assert.equal(stored.revision,1);assert.equal(stored.pin_hash.length,64);assert.ok(!JSON.stringify(stored).includes(pin));assert.ok(!JSON.stringify(stored).includes(pepper));
assert.equal((await call(finish)).status,409);
const unlock=await call({op:"unlock",pin});assert.equal(unlock.status,200);
const header=unlock.headers.get("set-cookie");assert.match(header,/HttpOnly/);assert.match(header,/Secure/);assert.match(header,/SameSite=Strict/);
const grant=header.split(";")[0];
assert.equal((await read(token,grant)).status,200);assert.equal(projectionReads,1);
assert.equal((await read(token2,grant)).status,403);assert.equal(projectionReads,1);
const backupEnv={...env,D1_SAFETY_BACKUP_MODE:"review-v1",D1_SAFETY_TENANT_ID:"owner_standalone",D1_SAFETY_ACCOUNT_ID:"a".repeat(32),D1_SAFETY_DATABASE_ID:crypto.randomUUID(),
 D1_SAFETY_BUCKET:"synthetic-private-backups",D1_SAFETY_INSTALLATION_REVISION:"b".repeat(64),D1_SAFETY_PUBLIC_KEY:"c".repeat(43),D1_SAFETY_CAPACITY_BYTES:"10000",
 D1_SAFETY_BACKUPS:{get:async key=>{backupReads++;assert.equal(key,"backups/tenant-owner_standalone/review-v1.json");return null;}}};
const readBackup=(who,entry,e=backupEnv)=>api.loader({context:{cloudflare:{env:e}},request:new Request(scope.origin+"/api/system-hub?section=backup",{headers:{Cookie:"jupiter_session="+who+(entry?"; "+entry:"")}})});
for(const [who,entry] of [[token,""],[token2,grant],[admin,grant],[scoped,grant]])assert.equal((await readBackup(who,entry)).status,403);
assert.equal(backupReads,0);
const backupReply=await readBackup(token,grant);
assert.equal(backupReply.status,200);assert.match(backupReply.headers.get("Cache-Control"),/no-store/);
const backupData=(await backupReply.json()).projection.safetyBackup;
assert.equal(backupData.status,"HOLD");assert.equal(backupData.reason,"evidence_unavailable");assert.equal(backupData.destructiveAction,false);
assert.equal(backupReads,1);assert.equal((await readBackup(token,grant,env)).status,200);assert.equal(backupReads,1);
console.log("PASS actual System Hub backup API: PIN/session/owner/scope fence before any signed metadata read; missing provider evidence HOLD");
// Continue using the real existing System Hub PIN + signed WebAuthn session
// fixture; only the domain authority origin is synthetic. No remote calls.
Object.assign(env,{MASTER_INSTALLATION:"true",ERP_INSTALL_ORIGIN:scope.origin});
const config=load("app/lib/commercial-license-config.server.ts",{"../config/license-authority.json":{default:{authority:scope.origin,website:"https://fixture.invalid"}}});
const grace=load("app/lib/customer-grace.ts");
const lifecycle=load("app/lib/commercial-lifecycle/review.server.ts",{"../auth.server":auth,"../commercial-license-config.server":config,"../customer-grace":grace,"../system-hub-access.server":access});
const lifecycleApi=load("app/routes/api.system-hub.commercial-lifecycle.ts",{"../lib/commercial-lifecycle/review.server":lifecycle});
const lc=async(body,options={})=>{
 const req=new Request(scope.origin+"/api/system-hub/commercial-lifecycle"+(options.query??""),{
  method:body===undefined?"GET":"POST",headers:{Cookie:"jupiter_session="+(options.session??token)+(options.grant===false?"":"; "+(options.grant??grant)),
   ...(body===undefined?{}:{"Content-Type":"application/json",Origin:options.origin??scope.origin})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const r=await lifecycleApi[body===undefined?"loader":"action"]({request:req,context:{cloudflare:{env:options.env??env}}});
 return {status:r.status,data:await r.json()};
};
assert.ok(groups.protectedPlatformRequest("/api/system-hub/commercial-lifecycle","POST",new URLSearchParams()));
let passed=0;const check=async(name,fn)=>{await fn();passed++;console.log("PASS "+name)};
const today=n=>new Date(Date.now()+6*3600000+n*86400000).toISOString().slice(0,10);
await check("PIN entry authorization, same origin, exact authority, missing migration fail closed",async()=>{
 assert.equal((await lc(undefined,{grant:false})).status,403);
 assert.equal((await lc(undefined,{session:admin})).status,403);
 assert.equal((await lc(undefined,{session:scoped})).status,403);
 assert.equal((await lc(undefined,{session:token2})).status,403);
 assert.equal((await lc(undefined,{env:{...env,MASTER_INSTALLATION:"false"}})).status,403);
 assert.equal((await lc({op:"settings",revision:0,enabled:1},{origin:"https://other.invalid"})).status,403);
 const read=await lc();assert.equal(read.status,200);assert.equal(read.data.installed,false);assert.equal(read.data.enabled,false);assert.deepEqual(read.data.tenants,[]);
 assert.equal((await lc({op:"settings",revision:0,enabled:1})).status,503);
});
db.exec(readFileSync("migrations/2026-12-12-commercial-licenses.sql","utf8"));
const migration=readFileSync("migrations/2026-12-28-commercial-lifecycle-review.sql","utf8");db.exec(migration);db.exec(migration);
const fixtureDomains=["active.fixture.net","expired.fixture.net","suspended.fixture.net","future.fixture.net"];
fixtureDomains.forEach((domain,n)=>db.prepare("INSERT INTO commercial_licenses(domain,id,customer_name,key_hash,expiry_date,status,revision) VALUES(?,?,?,?,?,?,?)")
 .run(domain,crypto.randomUUID(),"Fixture ISP "+n,Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"),today([5,-1,30,100][n]),n===2?"suspended":"active",crypto.randomUUID()));
const licenseBefore=JSON.stringify(db.prepare("SELECT * FROM commercial_licenses ORDER BY domain").all());
await check("default OFF, enabling review is metadata-only; expiry counts authoritative",async()=>{
 let r=await lc();assert.equal(r.status,200);assert.equal(r.data.enabled,false);assert.deepEqual(r.data.tenants,[]);
 r=await lc({op:"settings",revision:0,enabled:true,expiringWithinDays:7});assert.equal(r.status,200,JSON.stringify(r.data));assert.equal(r.data.enabled,true);
 assert.equal(r.data.summary.registered,4);assert.equal(r.data.summary.active,2);assert.equal(r.data.summary.expired,1);assert.equal(r.data.summary.suspended,1);assert.equal(r.data.summary.expiring,1);
 assert.equal(r.data.summary.networkHealth,null);assert.equal(r.data.summary.storageHealth,null);
 assert(!JSON.stringify(r.data).includes("key_hash"));
 assert.equal(r.data.tenants.find(t=>t.domain===fixtureDomains[1]).accessStatus,"EXPIRED");
 assert.equal(r.data.tenants.find(t=>t.domain===fixtureDomains[2]).accessStatus,"SUSPENDED");
 assert.equal((await lc({op:"settings",revision:0,enabled:true})).status,409);
});
await check("configured grace/reminders are review-only, evidence cannot claim native verification",async()=>{
 const prefs={op:"preferences",domain:fixtureDomains[0],revision:0,graceDays:3,reminderOffsets:[5,0],planReference:"starter-review"};
 let r=await lc(prefs);assert.equal(r.status,200,JSON.stringify(r.data));
 let row=r.data.tenants.find(t=>t.domain===fixtureDomains[0]);
 assert.equal(row.tracker.graceReviewOnly,true);assert.equal(row.tracker.reviewGraceUntil,today(8));assert.equal(row.reminderDrafts.length,1);assert.equal(row.reminderDrafts[0].status,"DRAFT_NOT_SENT");
 assert.equal(row.renewalEvidence,null);assert.equal(row.plan,null);assert.equal(row.networkHealth,null);assert.equal(row.setupReachability,"UNKNOWN");
 assert.equal((await lc(prefs)).status,409);
 assert.equal((await lc({...prefs,domain:"other.fixture.net"})).status,404);
 const ev={op:"evidence",domain:fixtureDomains[0],step:"MIKROTIK",revision:0,status:"OWNER_REPORTED",reference:"QA-case-001",observedAt:new Date().toISOString()};
 r=await lc(ev);assert.equal(r.status,200,JSON.stringify(r.data));row=r.data.tenants.find(t=>t.domain===fixtureDomains[0]);
 assert.equal(row.steps.find(s=>s.key==="MIKROTIK").status,"OWNER_REPORTED");assert.equal(row.steps.find(s=>s.key==="MIKROTIK").nativeVerified,false);
 assert.equal((await lc({...ev,step:"PAYMENT",status:"NATIVE_VERIFIED"})).status,400);
 assert.equal((await lc({...ev,step:"CREDENTIAL_HANDOVER",reference:"https://secret.invalid/password"})).status,400);
 assert.equal((await lc({...ev,step:"SMS",reference:"JOS-"+"x".repeat(43)})).status,400);
 assert.equal((await lc({...ev,step:"SMS",observedAt:new Date(Date.now()+86400000).toISOString()})).status,400);
 assert.equal((await lc(ev)).status,409);
 assert.equal(JSON.stringify(db.prepare("SELECT * FROM commercial_licenses ORDER BY domain").all()),licenseBefore);
});
const central=new DatabaseSync(":memory:");central.exec("PRAGMA foreign_keys=ON");central.exec(readFileSync("apps/control-plane/schema.sql","utf8"));
function centralStmt(sql,args=[]){return {bind(...v){return centralStmt(sql,v)},async first(){return central.prepare(sql).get(...args)??null},async all(){return {results:central.prepare(sql).all(...args)}}};}
const centralD1={prepare:centralStmt};
const now=Date.now(),future=now+86400000;
central.exec(`INSERT INTO saas_tenants(tenant_id,display_name,state) VALUES('issuer','Fixture issuer','active'),('tenant-a','A','active'),('tenant-b','B','active'),('other-issuer','Other issuer','active');
 INSERT INTO saas_services(tenant_id,service_id,name_en,name_bn,enabled) VALUES('issuer','service','ERP','ERP',1),('other-issuer','service','Other ERP','Other ERP',1);
 INSERT INTO saas_service_plans(tenant_id,service_id,plan_id,name_en,name_bn,billing_cycle,currency,price_minor,enabled) VALUES('issuer','service','starter','Starter','Starter','monthly','BDT',20000,1),('other-issuer','service','secret','Foreign','Foreign','monthly','BDT',99999,1);
 INSERT INTO saas_client_businesses(tenant_id,business_id,display_name,slug) VALUES('tenant-a','business-a','Private A','business-a'),('tenant-b','business-b','Private B','business-b');
 INSERT INTO saas_paybill_gateways(issuer_tenant_id,provider,merchant_account_id,biller_label,verification_contract,enabled) VALUES('issuer','bkash',1,'Fixture biller','approved_authenticated_callback',1);
`);
central.prepare("INSERT INTO saas_domains(hostname,tenant_id,verified_at_ms) VALUES(?,?,?)").run(fixtureDomains[0],"tenant-a",now-1000);
central.prepare("INSERT INTO saas_domains(hostname,tenant_id,verified_at_ms) VALUES(?,?,?)").run(fixtureDomains[1],"tenant-b",now-1000);
central.prepare("INSERT INTO saas_subscriptions(tenant_id,subscription_id,business_id,catalog_tenant_id,service_id,plan_id,status,valid_until_ms) VALUES('tenant-a','sub-a','business-a','issuer','service','starter','active',?)").run(future);
central.prepare("INSERT INTO saas_subscriptions(tenant_id,subscription_id,business_id,catalog_tenant_id,service_id,plan_id,status,valid_until_ms) VALUES('tenant-b','sub-b','business-b','other-issuer','service','secret','active',?)").run(future);
central.exec("INSERT INTO saas_isp_license_terms(tenant_id,pop_limit,auto_renew,subscription_id,issuer_tenant_id,updated_by) VALUES('tenant-a',1,1,'sub-a','issuer','fixture'),('tenant-b',1,1,'sub-b','other-issuer','fixture');");
central.prepare("INSERT INTO saas_invoices(tenant_id,invoice_id,subscription_id,amount_minor,currency,billing_cycle,period_start_ms,period_end_ms,due_at_ms) VALUES('tenant-a','invoice-a','sub-a',20000,'BDT','monthly',?,?,?)").run(future,future+30*86400000,now);
const order="SAAS-"+ "A".repeat(32),receiptId=crypto.randomUUID(),privateTransaction="fixture-private-transaction";
central.prepare("INSERT INTO saas_paybill_orders(order_code,tenant_id,invoice_id,issuer_tenant_id,provider,merchant_account_id,biller_label,amount_minor,currency,created_at_ms) VALUES(?,'tenant-a','invoice-a','issuer','bkash',1,'Fixture',20000,'BDT',?)").run(order,now-1000);
// Synthetic fixture invokes existing immutable receipt guard/apply triggers. No
// real provider, merchant, payment credential, invoice or external action.
central.prepare("INSERT INTO saas_payment_receipts(receipt_id,tenant_id,invoice_id,order_code,issuer_tenant_id,provider,merchant_account_id,transaction_id,normalized_reference,amount_minor,currency,evidence_kind,paid_at_ms,previous_valid_until_ms,valid_until_ms,business_label,service_label) VALUES(?,'tenant-a','invoice-a',?,'issuer','bkash',1,?,?,20000,'BDT','live_verified',?,?,?,'Fixture business','Fixture service')").run(receiptId,order,privateTransaction,privateTransaction,now-100,future,future+30*86400000);
await check("existing central plan and immutable verified receipt read only, issuer/domain isolation",async()=>{
 const commercialEnv={...env,SAAS_COMMERCE_DB:centralD1,SAAS_PAYBILL_MODE:"explicit-merchant-v1",SAAS_CATALOG_TENANT_ID:"issuer",SAAS_LICENSE_SYNC_ORIGIN:"https://central.fixture.net"};
 const before=JSON.stringify(central.prepare("SELECT * FROM saas_payment_receipts").all());
 const r=await lc(undefined,{env:commercialEnv});assert.equal(r.status,200,JSON.stringify(r.data));
 const a=r.data.tenants.find(t=>t.domain===fixtureDomains[0]),b=r.data.tenants.find(t=>t.domain===fixtureDomains[1]);
 assert.equal(a.plan.planId,"starter");assert.equal(a.plan.priceMinor,20000);assert.equal(a.renewalEvidence.receiptId,receiptId);assert.equal(a.renewalEvidence.accessEffect,"NOT_APPLIED_BY_REVIEW");assert.equal(a.steps.find(s=>s.key==="PACKAGE").nativeVerified,false);assert.equal(a.steps.find(s=>s.key==="PACKAGE").nativeEvidence,"CENTRAL_PLAN_MAPPING_ONLY");
 assert.equal(b.plan,null);assert.equal(b.renewalEvidence,null);assert.equal(b.centralTenantId,null);
 assert(!JSON.stringify(r.data).includes(privateTransaction));assert(!JSON.stringify(r.data).includes("Foreign"));
 assert.equal(r.data.links.centralCatalog,"https://central.fixture.net/saas");assert.equal(a.centralLicenseTerms,"https://central.fixture.net/saas/license-terms?tenant_id=tenant-a");
 assert.equal(JSON.stringify(central.prepare("SELECT * FROM saas_payment_receipts").all()),before);
 assert.equal(JSON.stringify(db.prepare("SELECT * FROM commercial_licenses ORDER BY domain").all()),licenseBefore);
 const denied=await lc(undefined,{env:{...commercialEnv,SAAS_COMMERCE_DB:env.DB}});assert.equal(denied.data.tenants.find(t=>t.domain===fixtureDomains[0]).renewalEvidence,null);
});
await check("unknown payment/access actions denied; OFF hides data, audit remains immutable",async()=>{
 for(const op of ["mark-paid","suspend","extend","send-reminder","restore-access","create-tenant"]){const r=await lc({op,domain:fixtureDomains[0],revision:0});assert.equal(r.status,400,JSON.stringify(r.data));}
 let r=await lc({op:"settings",revision:1,enabled:false});assert.equal(r.status,200);assert.deepEqual(r.data.tenants,[]);assert.deepEqual(r.data.events,[]);assert.equal(r.data.summary,null);
 assert.equal((await lc({op:"preferences",domain:fixtureDomains[0],revision:1,graceDays:9,reminderOffsets:[],planReference:null})).status,403);
 assert.throws(()=>db.prepare("DELETE FROM commercial_lifecycle_events").run(),/append-only/);
 assert.equal(JSON.stringify(db.prepare("SELECT * FROM commercial_licenses ORDER BY domain").all()),licenseBefore);
 await call({op:"lock"},token,grant);assert.equal((await lc()).status,403);
});
console.log(passed+" lifecycle review cases PASS; real Hub PIN/session/WebAuthn + isolated SQLite native licensing/commerce schema only; no production action.");
central.close();db.close();
