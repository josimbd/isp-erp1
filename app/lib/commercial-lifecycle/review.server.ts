import {isSameOrigin} from "../auth.server";
import {isLicenseAuthority,normalizeLicenseDomain,readLicenseJSON,type LicenseEnv} from "../commercial-license-config.server";
import {validCalendarDate} from "../customer-grace";
import {hubStatus,hubUnlocked,hubHeaders,type HubContext,type HubEnv} from "../system-hub-access.server";

type LifecycleEnv=HubEnv&LicenseEnv&{
 SAAS_PAYBILL_MODE?:string;SAAS_CATALOG_TENANT_ID?:string;SAAS_COMMERCE_DB?:D1Database;SAAS_LICENSE_SYNC_ORIGIN?:string;
};
const headers={...hubHeaders,"Referrer-Policy":"no-referrer","Cross-Origin-Resource-Policy":"same-origin"};
export const lifecycleReply=(body:unknown,status=200)=>Response.json(body,{status,headers});
export const lifecycleFail=(status:number,error:string)=>lifecycleReply({ok:false,error},status);
const fail=(status:number,error:string):never=>{throw lifecycleFail(status,error);};
const tables=["commercial_lifecycle_settings","commercial_lifecycle_preferences","commercial_lifecycle_evidence","commercial_lifecycle_events","commercial_licenses"];
const dayMs=86400000,dhakaOffset=6*3600000; // Existing commercial_licenses authority uses whole Dhaka expiry dates.
const steps=["BRANDING","PACKAGE","MIKROTIK","PPPOE","PAYMENT","SMS","CREDENTIAL_HANDOVER","SETUP_ACCESS"] as const;
type Step=typeof steps[number];
type ReviewStatus="PENDING"|"OWNER_REPORTED"|"FAILED";
type Settings={enabled:number;revision:number;expiringWithinDays:number|null};
type Preferences={domain:string;planReference:string|null;graceDays:number;reminderOffsetsJson:string;revision:number};
type Evidence={domain:string;step:Step;status:ReviewStatus;reference:string|null;observedAtMs:number|null;revision:number};
type License={domain:string;customerName:string;expiryDate:string;licenseStatus:"active"|"suspended";licenseRevision:string};
const defaults:Settings={enabled:0,revision:0,expiringWithinDays:null};
const slug=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
function known(raw:Record<string,unknown>,fields:string[]){if(Object.keys(raw).some(k=>!fields.includes(k)))fail(400,"Unsupported lifecycle field");}
function int(raw:unknown,min=0,max=Number.MAX_SAFE_INTEGER):number{
 if(typeof raw!=="number"||!Number.isSafeInteger(raw)||raw<min||raw>max)return fail(400,"Invalid lifecycle numeric field");return raw;
}
function reference(raw:unknown,optional=true):string|null{
 if(optional&&(raw===null||raw===undefined||raw===""))return null;
 if(typeof raw!=="string"||! /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/.test(raw)||
  /(?:JOS-|cache_|enroll_|sk-|ghp_|github_pat_|AKIA)[A-Za-z0-9_-]{8,}/i.test(raw))return fail(400,"Use an opaque case or plan reference, not credentials or a URL");
 return raw;
}
function offsets(raw:unknown):number[]{
 if(!Array.isArray(raw)||raw.length>16)return fail(400,"Invalid reminder offsets");
 const arr=raw.map(v=>int(v,0,366));if(new Set(arr).size!==arr.length)return fail(400,"Duplicate reminder offset");
 return arr.sort((a,b)=>b-a);
}
function observed(raw:unknown):number{
 if(typeof raw!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(raw))return fail(400,"UTC evidence timestamp required");
 const ms=Date.parse(raw);
 if(!Number.isSafeInteger(ms)||ms<=0||ms>Date.now()||new Date(ms).toISOString().slice(0,19)!==raw.slice(0,19))return fail(400,"Invalid evidence timestamp");
 return ms;
}
const iso=(ms:number|null)=>ms===null?null:new Date(ms).toISOString();
const calendar=(ms:number)=>new Date(ms+dhakaOffset).toISOString().slice(0,10);
const dayStart=(v:string)=>Date.parse(v+"T00:00:00+06:00");
export async function lifecycleContext(env:LifecycleEnv,request:Request){
 // Reuse the native authoritative owner + passkey-backed Hub entry grant.
 // No tenant header, role wildcard, new PIN or cross-plane credential.
 const {c,status}=await hubStatus(env,request);
 if(!status.unlocked||!isLicenseAuthority(env,request))return fail(403,"Unlocked Master System Hub and license authority required");
 return c;
}
async function installed(c:HubContext){
 const t=await c.env.DB.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name IN (${tables.map(()=>"?").join(",")})`).bind(...tables).all<{name:string}>();
 return tables.every(k=>t.results.some(row=>row.name===k));
}
async function settings(c:HubContext):Promise<Settings>{
 return await c.env.DB.prepare("SELECT enabled,revision,expiring_within_days AS expiringWithinDays FROM commercial_lifecycle_settings WHERE owner_tenant_id=?").bind(c.tenant).first<Settings>()??defaults;
}
function centralOrigin(c:HubContext){
 const raw=(c.env as LifecycleEnv).SAAS_LICENSE_SYNC_ORIGIN;
 if(!raw)return null;try{const u=new URL(raw);return u.protocol==="https:"&&u.origin===raw&&!u.username&&!u.password&&!u.port&&normalizeLicenseDomain(u.hostname)===u.hostname?u.origin:null;}catch{return null;}
}
type CentralEvidence={
 tenantId:string;tenantState:string;planId:string;serviceId:string;planNameEn:string;planNameBn:string;priceMinor:number;currency:string;billingCycle:string;
 receiptId:string|null;evidenceKind:string|null;paidAtMs:number|null;validUntilMs:number|null;amountMinor:number|null;receiptCurrency:string|null;autoRenew:number;
};
async function centralProjection(c:HubContext,domains:string[]):Promise<Map<string,CentralEvidence>>{
 const env=c.env as LifecycleEnv,db=env.SAAS_COMMERCE_DB,issuer=env.SAAS_CATALOG_TENANT_ID;
 // Existing dedicated commercial catalog binding only; never reuse local ERP
 // DB or borrow PAYMENT_POLICY_DB. This is a read-only issuer-scoped join.
 if(!db||db===env.DB||db===env.PAYMENT_POLICY_DB||env.SAAS_PAYBILL_MODE!=="explicit-merchant-v1"||typeof issuer!=="string"||!slug.test(issuer)||!domains.length)return new Map();
 const now=Date.now();
 try{
  const rows=await db.prepare(`SELECT d.hostname AS domain,t.tenant_id AS tenantId,t.state AS tenantState,p.plan_id AS planId,p.service_id AS serviceId,p.name_en AS planNameEn,p.name_bn AS planNameBn,p.price_minor AS priceMinor,p.currency,p.billing_cycle AS billingCycle,
   r.receipt_id AS receiptId,r.evidence_kind AS evidenceKind,r.paid_at_ms AS paidAtMs,r.valid_until_ms AS validUntilMs,r.amount_minor AS amountMinor,r.currency AS receiptCurrency,terms.auto_renew AS autoRenew
   FROM saas_domains d JOIN saas_tenants t ON t.tenant_id=d.tenant_id
   JOIN saas_isp_license_terms terms ON terms.tenant_id=t.tenant_id AND terms.issuer_tenant_id=?
   JOIN saas_subscriptions s ON s.tenant_id=t.tenant_id AND s.subscription_id=terms.subscription_id AND s.catalog_tenant_id=terms.issuer_tenant_id
   JOIN saas_service_plans p ON p.tenant_id=s.catalog_tenant_id AND p.service_id=s.service_id AND p.plan_id=s.plan_id
   LEFT JOIN saas_payment_receipts r ON r.tenant_id=t.tenant_id AND r.issuer_tenant_id=terms.issuer_tenant_id AND r.receipt_id=(
    SELECT rr.receipt_id FROM saas_payment_receipts rr JOIN saas_invoices i ON i.tenant_id=rr.tenant_id AND i.invoice_id=rr.invoice_id
    WHERE rr.tenant_id=t.tenant_id AND rr.issuer_tenant_id=terms.issuer_tenant_id AND i.subscription_id=s.subscription_id AND i.status='paid' AND rr.paid_at_ms<=? AND rr.evidence_kind IN('live_verified','callback_authenticated')
    ORDER BY rr.valid_until_ms DESC,rr.paid_at_ms DESC,rr.receipt_id DESC LIMIT 1)
   WHERE d.verified_at_ms IS NOT NULL AND d.verified_at_ms<=? AND d.hostname IN (${domains.map(()=>"?").join(",")})`).bind(issuer,now,now,...domains).all<CentralEvidence&{domain:string}>();
  const result=new Map<string,CentralEvidence>();
  for(const r of rows.results){
   if(normalizeLicenseDomain(r.domain)!==r.domain||!slug.test(r.tenantId)||!slug.test(r.planId)||!slug.test(r.serviceId)||!Number.isSafeInteger(r.priceMinor)||r.priceMinor<0||! /^[A-Z]{3}$/.test(r.currency)||!["monthly","yearly"].includes(r.billingCycle)||!["pending","active","suspended"].includes(r.tenantState))continue;
   if(r.receiptId&&(!/^[a-f0-9-]{36}$/.test(r.receiptId)||!["live_verified","callback_authenticated"].includes(r.evidenceKind??"")||!Number.isSafeInteger(r.paidAtMs)||!Number.isSafeInteger(r.validUntilMs)||!Number.isSafeInteger(r.amountMinor)||r.amountMinor!<=0||r.validUntilMs!<=r.paidAtMs!))continue;
   result.set(r.domain,r);
  }
  return result;
 }catch{return new Map();}
}
function licenseState(row:License,today:string){
 return row.licenseStatus==="suspended"?"SUSPENDED":row.expiryDate<today?"EXPIRED":"ACTIVE";
}
function reminderDrafts(row:License,p:Preferences|undefined,today:string){
 const configured=p?JSON.parse(p.reminderOffsetsJson) as number[]:[];
 const remaining=Math.round((dayStart(row.expiryDate)-dayStart(today))/dayMs);
 // No sends, addresses or queue. Drafts are generated only when an owner
 // configured offset matches the registered actual expiry relative to today.
 if(row.licenseStatus!=="active"||!configured.includes(remaining))return [];
 return [{daysBeforeExpiry:remaining,status:"DRAFT_NOT_SENT",textEn:`ERP license for ${row.domain} is due on ${row.expiryDate}. Please review your subscription renewal.`,textBn:`${row.domain}-এর ERP লাইসেন্সের মেয়াদ ${row.expiryDate}। অনুগ্রহ করে নবায়ন যাচাই করুন।`}];
}
export async function lifecycleProjection(c:HubContext,url:URL){
 const ready=await installed(c),pref=ready?await settings(c):defaults,enabled=ready&&pref.enabled===1;
 const links={nativeLicenseManager:"/settings/software-subscription#license-manager",centralCatalog:centralOrigin(c)?centralOrigin(c)+"/saas":null};
 if(!enabled)return {ok:true,installed:ready,enabled:false,settings:pref,summary:null,tenants:[],events:[],next:null,links};
 const today=calendar(Date.now()),cursor=url.searchParams.get("after");
 if(cursor!==null&&normalizeLicenseDomain(cursor)!==cursor||[...url.searchParams.keys()].some(k=>k!=="after")||url.searchParams.getAll("after").length>1)fail(400,"Invalid lifecycle cursor");
 const db=c.env.DB,cutoff=pref.expiringWithinDays===null?null:calendar(Date.now()+pref.expiringWithinDays*dayMs);
 const [aggregate,licenseRows,eventRows]=await Promise.all([
  db.prepare(`SELECT COUNT(*) AS registered,COALESCE(SUM(CASE WHEN status='active' AND expiry_date>=? THEN 1 ELSE 0 END),0) AS active,
   COALESCE(SUM(CASE WHEN status='active' AND expiry_date<? THEN 1 ELSE 0 END),0) AS expired,
   COALESCE(SUM(CASE WHEN status='suspended' THEN 1 ELSE 0 END),0) AS suspended,
   CASE WHEN ? IS NULL THEN NULL ELSE COALESCE(SUM(CASE WHEN status='active' AND expiry_date>=? AND expiry_date<=? THEN 1 ELSE 0 END),0) END AS expiring
   FROM commercial_licenses`).bind(today,today,cutoff,today,cutoff).first<Record<string,number|null>>(),
  db.prepare("SELECT domain,customer_name AS customerName,expiry_date AS expiryDate,status AS licenseStatus,revision AS licenseRevision FROM commercial_licenses WHERE domain>? ORDER BY domain LIMIT 51").bind(cursor??"").all<License>(),
  db.prepare("SELECT event_type AS eventType,domain,actor_staff_id AS actorId,step,revision,created_at_ms AS createdAtMs FROM commercial_lifecycle_events WHERE owner_tenant_id=? ORDER BY created_at_ms DESC LIMIT 100").bind(c.tenant).all<{eventType:string;domain:string|null;actorId:number;step:string|null;revision:number;createdAtMs:number}>(),
 ]);
 const page=licenseRows.results.slice(0,50).filter(r=>normalizeLicenseDomain(r.domain)===r.domain&&validCalendarDate(r.expiryDate)&&typeof r.customerName==="string"&&r.customerName.length<=160&&!/[\u0000-\u001f\u007f]|JOS-[A-Za-z0-9_-]{43}/u.test(r.customerName)&&["active","suspended"].includes(r.licenseStatus));
 const domains=page.map(r=>r.domain);
 const [preferences,evidence,central]=domains.length?await Promise.all([
  db.prepare(`SELECT domain,plan_reference AS planReference,grace_days AS graceDays,reminder_offsets_json AS reminderOffsetsJson,revision FROM commercial_lifecycle_preferences WHERE owner_tenant_id=? AND domain IN (${domains.map(()=>"?").join(",")})`).bind(c.tenant,...domains).all<Preferences>(),
  db.prepare(`SELECT domain,step,status,evidence_ref AS reference,observed_at_ms AS observedAtMs,revision FROM commercial_lifecycle_evidence WHERE owner_tenant_id=? AND domain IN (${domains.map(()=>"?").join(",")})`).bind(c.tenant,...domains).all<Evidence>(),
  centralProjection(c,domains),
 ]):[{results:[] as Preferences[]},{results:[] as Evidence[]},new Map<string,CentralEvidence>()];
 const tenantRows=page.map(row=>{
  const p=preferences.results.find(x=>x.domain===row.domain),ce=central.get(row.domain),plan=ce?{source:"EXISTING_CENTRAL_CATALOG",planId:ce.planId,serviceId:ce.serviceId,nameEn:ce.planNameEn,nameBn:ce.planNameBn,priceMinor:ce.priceMinor,currency:ce.currency,billingCycle:ce.billingCycle}:null;
  const renewalEvidence=ce?.receiptId?{source:"EXISTING_VERIFIED_COMMERCIAL_RECEIPT",receiptId:ce.receiptId,evidenceKind:ce.evidenceKind,paidAt:iso(ce.paidAtMs),validUntil:iso(ce.validUntilMs),amountMinor:ce.amountMinor,currency:ce.receiptCurrency,autoRenew:ce.autoRenew===1,accessEffect:"NOT_APPLIED_BY_REVIEW"}:null;
  return {...row,accessStatus:licenseState(row,today),accessEvidence:"LOCAL_LICENSE_AUTHORITY_RECORD_NOT_REMOTE_PROBE",setupUrl:"https://"+row.domain,setupReachability:"UNKNOWN",
   tracker:{revision:p?.revision??0,graceDays:p?.graceDays??0,reminderOffsets:p?JSON.parse(p.reminderOffsetsJson):[],planReference:p?.planReference??null,reviewGraceUntil:calendar(dayStart(row.expiryDate)+(p?.graceDays??0)*dayMs),graceReviewOnly:true},
   steps:steps.map(key=>{const e=evidence.results.find(x=>x.domain===row.domain&&x.step===key);return {key,status:e?.status??"PENDING",reference:e?.reference??null,observedAt:iso(e?.observedAtMs??null),revision:e?.revision??0,nativeVerified:false,nativeEvidence:key==="PACKAGE"&&!!plan?"CENTRAL_PLAN_MAPPING_ONLY":null};}),
   plan,renewalEvidence,reminderDrafts:reminderDrafts(row,p,today),centralTenantId:ce?.tenantId??null,centralTenantState:ce?.tenantState??null,
   centralLicenseTerms:ce&&centralOrigin(c)?centralOrigin(c)+"/saas/license-terms?tenant_id="+encodeURIComponent(ce.tenantId):null,
   networkHealth:null,storageHealth:null,healthStatus:"NOT_OBSERVED"};
 });
 return {ok:true,installed:true,enabled:true,settings:pref,summary:{...aggregate,scope:"REGISTERED_LOCAL_LICENSE_DOMAINS",networkHealth:null,storageHealth:null,healthStatus:"NO_CROSS_TENANT_TELEMETRY"},tenants:tenantRows,events:eventRows.results.map(e=>({...e,createdAt:iso(e.createdAtMs)})),next:licenseRows.results.length>50?licenseRows.results[49].domain:null,links};
}
// Mutation admission repeats the current authoritative owner/session/passkey,
// PIN revision and active Hub entry grant in the actual D1 write. The native
// Hub service already validated the exact entry cookie HMAC before this gate.
function writeFence(c:HubContext,now:number){
 if(!c.pin||!c.credential)return fail(403,"Hub authorization unavailable");
 const sql=`EXISTS(SELECT 1 FROM staff_auth_session_records ss JOIN staff s ON s.id=ss.staff_id JOIN staff_auth a ON a.staff_id=s.id LEFT JOIN hrm_staff_account_controls ctrl ON ctrl.staff_id=s.id
 WHERE ss.tenant_id=? AND ss.staff_id=? AND ss.session_digest=? AND ss.revoked_at_ms IS NULL AND ss.expires_at_ms>? AND ss.created_at_ms>COALESCE(ctrl.revoked_after_ms,0)
 AND s.role='super_admin' AND s.is_active=1 AND COALESCE(ctrl.login_enabled,1)=1 AND a.password_hash=? AND COALESCE(ctrl.staff_passkey_required,0)=1
 AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=s.id) AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=s.id) AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=s.id)
 AND EXISTS(SELECT 1 FROM staff_passkey_credentials p WHERE p.tenant_id=ss.tenant_id AND p.staff_id=s.id AND p.credential_id=? AND p.origin=? AND p.public_key_x=? AND p.public_key_y=?))
 AND EXISTS(SELECT 1 FROM system_hub_pin_credentials p WHERE p.tenant_id=? AND p.staff_id=? AND p.revision=?)
 AND EXISTS(SELECT 1 FROM system_hub_unlock_grants g WHERE g.tenant_id=? AND g.staff_id=? AND g.session_digest=? AND g.purpose='entry' AND g.pin_revision=? AND g.account_fence=? AND g.expires_at_ms>? AND g.consumed_at_ms IS NULL)`;
 const args=[c.tenant,c.actor.staffId,c.sessionDigest,now,c.auth.password_hash,c.credential.credential_id,c.credential.origin,c.credential.public_key_x,c.credential.public_key_y,
 c.tenant,c.actor.staffId,c.pin.revision,c.tenant,c.actor.staffId,c.sessionDigest,c.pin.revision,c.accountFence,now];
 return {sql,args};
}
function eventWrite(c:HubContext,eventType:string,domain:string|null,step:string|null,revision:number,now:number){
 return c.env.DB.prepare("INSERT INTO commercial_lifecycle_events(owner_tenant_id,event_id,domain,actor_staff_id,event_type,step,revision,created_at_ms) VALUES(CASE WHEN changes()=1 THEN ? ELSE NULL END,?,?,?,?,?,?,?)")
  .bind(c.tenant,crypto.randomUUID(),domain,c.actor.staffId,eventType,step,revision,now);
}
function checkDomain(raw:unknown){const domain=normalizeLicenseDomain(raw);if(!domain||domain!==raw)return fail(400,"Registered license domain required");return domain;}
const changed=(r:D1Result)=>{if(r.meta.changes!==1)fail(409,"Lifecycle metadata changed; refresh");};
export async function lifecycleMutation(c:HubContext,request:Request,input:Record<string,unknown>){
 if(!await installed(c))return fail(503,"Lifecycle review schema not installed");
 if(!await hubUnlocked(c,request))return fail(403,"Master Hub lock or session changed");
 const db=c.env.DB,old=await settings(c),op=input.op;
 if(op==="settings"){
  known(input,["op","revision","enabled","expiringWithinDays"]);
  const rev=int(input.revision);if(rev!==old.revision)return fail(409,"Lifecycle settings changed");
  const enabled=input.enabled===undefined?old.enabled:input.enabled===true||input.enabled===1?1:input.enabled===false||input.enabled===0?0:fail(400,"Invalid lifecycle switch");
  const expiring=Object.hasOwn(input,"expiringWithinDays")?(input.expiringWithinDays===null?null:int(input.expiringWithinDays,0,366)):old.expiringWithinDays;
  const now=Date.now(),fence=writeFence(c,now);
  const writes=await db.batch([
   db.prepare(`INSERT INTO commercial_lifecycle_settings(owner_tenant_id,enabled,expiring_within_days,revision,updated_at_ms,updated_by)
    SELECT ?,?,?,?,?,? WHERE ${fence.sql} AND COALESCE((SELECT revision FROM commercial_lifecycle_settings WHERE owner_tenant_id=?),0)=?
    ON CONFLICT(owner_tenant_id) DO UPDATE SET enabled=excluded.enabled,expiring_within_days=excluded.expiring_within_days,revision=excluded.revision,updated_at_ms=excluded.updated_at_ms,updated_by=excluded.updated_by`)
    .bind(c.tenant,enabled,expiring,rev+1,now,c.actor.staffId,...fence.args,c.tenant,rev),
   eventWrite(c,"SETTINGS_REVIEW",null,null,rev+1,now),
  ]);changed(writes[0]);return;
 }
 if(old.enabled!==1)return fail(403,"Lifecycle review is disabled");
 const domain=checkDomain(input.domain);
 if(!await db.prepare("SELECT 1 FROM commercial_licenses WHERE domain=?").bind(domain).first())return fail(404,"Registered license unavailable");
 const now=Date.now(),fence=writeFence(c,now);
 const gate=`${fence.sql} AND EXISTS(SELECT 1 FROM commercial_lifecycle_settings WHERE owner_tenant_id=? AND enabled=1 AND revision=?) AND EXISTS(SELECT 1 FROM commercial_licenses WHERE domain=?)`;
 const gateArgs=[...fence.args,c.tenant,old.revision,domain];
 if(op==="preferences"){
  known(input,["op","domain","revision","graceDays","reminderOffsets","planReference"]);
  const before=await db.prepare("SELECT domain,plan_reference AS planReference,grace_days AS graceDays,reminder_offsets_json AS reminderOffsetsJson,revision FROM commercial_lifecycle_preferences WHERE owner_tenant_id=? AND domain=?").bind(c.tenant,domain).first<Preferences>();
  const rev=int(input.revision);if(rev!==(before?.revision??0))return fail(409,"Lifecycle preferences changed");
  const grace=int(input.graceDays,0,366),reminders=offsets(input.reminderOffsets),plan=reference(input.planReference);
  const writes=await db.batch([
   db.prepare(`INSERT INTO commercial_lifecycle_preferences(owner_tenant_id,domain,plan_reference,grace_days,reminder_offsets_json,revision,updated_at_ms,updated_by)
    SELECT ?,?,?,?,?,?,?,? WHERE ${gate} AND COALESCE((SELECT revision FROM commercial_lifecycle_preferences WHERE owner_tenant_id=? AND domain=?),0)=?
    ON CONFLICT(owner_tenant_id,domain) DO UPDATE SET plan_reference=excluded.plan_reference,grace_days=excluded.grace_days,reminder_offsets_json=excluded.reminder_offsets_json,revision=excluded.revision,updated_at_ms=excluded.updated_at_ms,updated_by=excluded.updated_by`)
    .bind(c.tenant,domain,plan,grace,JSON.stringify(reminders),rev+1,now,c.actor.staffId,...gateArgs,c.tenant,domain,rev),
   eventWrite(c,"PREFERENCES_REVIEW",domain,null,rev+1,now),
  ]);changed(writes[0]);return;
 }
 if(op==="evidence"){
  known(input,["op","domain","step","revision","status","reference","observedAt"]);
  if(!steps.includes(input.step as Step))return fail(400,"Unknown onboarding step");
  const step=input.step as Step,status=input.status;
  if(status!=="PENDING"&&status!=="OWNER_REPORTED"&&status!=="FAILED")return fail(400,"Evidence can only be pending, owner-reported or failed");
  const before=await db.prepare("SELECT revision FROM commercial_lifecycle_evidence WHERE owner_tenant_id=? AND domain=? AND step=?").bind(c.tenant,domain,step).first<{revision:number}>();
  const rev=int(input.revision);if(rev!==(before?.revision??0))return fail(409,"Onboarding evidence changed");
  const evidenceRef=status==="PENDING"?null:reference(input.reference,false),observedAt=status==="PENDING"?null:observed(input.observedAt);
  if(status==="PENDING"&&(input.reference||input.observedAt))return fail(400,"Pending evidence must not retain a reference");
  const writes=await db.batch([
   db.prepare(`INSERT INTO commercial_lifecycle_evidence(owner_tenant_id,domain,step,status,evidence_ref,observed_at_ms,revision,updated_at_ms,updated_by)
    SELECT ?,?,?,?,?,?,?,?,? WHERE ${gate} AND COALESCE((SELECT revision FROM commercial_lifecycle_evidence WHERE owner_tenant_id=? AND domain=? AND step=?),0)=?
    ON CONFLICT(owner_tenant_id,domain,step) DO UPDATE SET status=excluded.status,evidence_ref=excluded.evidence_ref,observed_at_ms=excluded.observed_at_ms,revision=excluded.revision,updated_at_ms=excluded.updated_at_ms,updated_by=excluded.updated_by`)
    .bind(c.tenant,domain,step,status,evidenceRef,observedAt,rev+1,now,c.actor.staffId,...gateArgs,c.tenant,domain,step,rev),
   eventWrite(c,"EVIDENCE_REVIEW",domain,step,rev+1,now),
  ]);changed(writes[0]);return;
 }
 return fail(400,"Unrecognized lifecycle review operation");
}
export async function lifecycleAction(env:LifecycleEnv,request:Request){
 if(request.method!=="POST")return fail(405,"POST required");
 if(!isSameOrigin(request))return fail(403,"Same-origin request required");
 const c=await lifecycleContext(env,request);
 const input=await readLicenseJSON(request,8192).catch(()=>fail(400,"Invalid lifecycle JSON"));
 await lifecycleMutation(c,request,input);
 if(!await hubUnlocked(c,request))return fail(403,"Master Hub lock or session changed");
 return lifecycleReply(await lifecycleProjection(c,new URL(request.url)));
}
