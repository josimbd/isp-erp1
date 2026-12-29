import {hasPermission,isSameOrigin} from "./auth.server";
import {authority,isLicenseAuthority,normalizeLicenseDomain,readLicenseJSON,type LicenseEnv} from "./commercial-license-config.server";
import {hubStatus,hubUnlocked,hubHeaders,hubFleetPin,type HubContext,type HubEnv} from "./system-hub-access.server";
import {validCalendarDate} from "./customer-grace";
import {fleetModules,fleetResourceNames,type FleetRegistration,type FleetPlan,type FleetView,type FleetInstall} from "./dedicated-fleet";

type Env=HubEnv&LicenseEnv&{DEDICATED_FLEET_REVIEW_ENABLED?:string;FLEET_CONTROL_DB?:D1Database;FLEET_VAULT_KEY?:string;FLEET_CONTROL_INSTANCE?:string;FLEET_FORBIDDEN_ACCOUNTS?:string;FLEET_FORBIDDEN_DOMAINS?:string;SAAS_COMMERCE_DB?:D1Database};
const headers={...hubHeaders,"Referrer-Policy":"no-referrer"};
export const reply=(value:unknown,status=200)=>Response.json(value,{status,headers});
const deny=(status:number,message:string):never=>{throw reply({ok:false,message},status);};
const hex=(n:number)=>new RegExp("^[a-f0-9]{"+n+"}$");
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const required=(raw:unknown,re:RegExp):string=>typeof raw==="string"&&re.test(raw)?raw:deny(400,"Invalid fleet field");
const keys=(raw:Record<string,unknown>,fields:string[])=>{if(Object.keys(raw).some(k=>!fields.includes(k)))deny(400,"Unsupported fleet field");};
const text=(s:unknown,max:number):string=>typeof s==="string"&&s.trim()===s&&s.length>0&&s.length<=max&&!/[\u0000-\u001f\u007f]/.test(s)?s:deny(400,"Invalid company");
const digest=async(value:unknown)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(value)))),x=>x.toString(16).padStart(2,"0")).join("");
const b64=(v:Uint8Array)=>btoa(String.fromCharCode(...v));
const failClosed=(env:Env)=>env.DEDICATED_FLEET_REVIEW_ENABLED==="true"&&!!env.FLEET_CONTROL_DB&&env.FLEET_CONTROL_DB!==env.DB&&env.FLEET_CONTROL_DB!==env.PAYMENT_POLICY_DB&&env.FLEET_CONTROL_DB!==env.SAAS_COMMERCE_DB
 &&typeof env.FLEET_CONTROL_INSTANCE==="string"&&uuid.test(env.FLEET_CONTROL_INSTANCE)
 &&typeof env.FLEET_VAULT_KEY==="string"&&hex(64).test(env.FLEET_VAULT_KEY)&&typeof env.FLEET_FORBIDDEN_ACCOUNTS==="string"&&env.FLEET_FORBIDDEN_ACCOUNTS.split(",").every(v=>hex(32).test(v))&&new Set(env.FLEET_FORBIDDEN_ACCOUNTS.split(",")).size>=2
 &&typeof env.FLEET_FORBIDDEN_DOMAINS==="string"&&env.FLEET_FORBIDDEN_DOMAINS.split(",").every(v=>normalizeLicenseDomain(v)===v);
export async function fleetVisible(env:Env,request:Request,c:HubContext){
 if(!failClosed(env)||!isLicenseAuthority(env,request)||!hasPermission(c.actor,"*")||!await hubUnlocked(c,request))return false;
 return !!await env.FLEET_CONTROL_DB!.prepare("SELECT 1 FROM fleet_control_identity WHERE instance_id=? AND purpose='dedicated-fleet-review'").bind(env.FLEET_CONTROL_INSTANCE).first().catch(()=>null);
}
async function fleetContext(env:Env,request:Request){
 if(!failClosed(env))deny(404,"Fleet unavailable");
 const {c,status}=await hubStatus(env,request);
 if(!status.unlocked||!await fleetVisible(env,request,c))deny(403,"Unlocked owner required");
 return {c,db:env.FLEET_CONTROL_DB!};
}
export function registration(raw:Record<string,unknown>,forbidden:string[],forbiddenDomains:string[]):FleetRegistration{
 const company=text(raw.company,120),domain=normalizeLicenseDomain(raw.domain);
 if(!domain||domain!==raw.domain||domain===new URL(authority).hostname||domain.endsWith(".localhost")||domain.endsWith(".workers.dev")||domain.endsWith(".pages.dev")||forbiddenDomains.some(d=>domain===d||domain.endsWith("."+d)))return deny(400,"Dedicated custom domain required");
 const accountId=required(raw.accountId,hex(32)),zoneId=required(raw.zoneId,hex(32));
 if(forbidden.includes(accountId))deny(403,"Existing protected account cannot host this installation");
 const consentRef=required(raw.consentRef,/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/);
 if(typeof raw.expiresOn!=="string"||!validCalendarDate(raw.expiresOn)||raw.expiresOn<=new Date().toISOString().slice(0,10))return deny(400,"Future expiry required");
 if(!object(raw.moduleLimits)||typeof raw.autoUpdate!=="boolean")return deny(400,"Module limits and update consent required");
 const moduleLimits:FleetRegistration["moduleLimits"]={};
 for(const [key,value] of Object.entries(raw.moduleLimits).sort()){
  if(!fleetModules.includes(key as typeof fleetModules[number])||typeof value!=="number"||!Number.isSafeInteger(value)||value<0||value>1000000)return deny(400,"Unsupported module limit");
  moduleLimits[key as typeof fleetModules[number]]=value;
 }
 return {company,domain,accountId,zoneId,consentRef,expiresOn:raw.expiresOn,moduleLimits,autoUpdate:raw.autoUpdate};
}
export async function sealCredential(key:string,scope:readonly string[],value:string){
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const root=await crypto.subtle.importKey("raw",Uint8Array.from(key.match(/../g)!,v=>parseInt(v,16)),"AES-GCM",false,["encrypt"]);
 const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:new TextEncoder().encode(JSON.stringify(["fleet-v1",...scope]))},root,new TextEncoder().encode(value));
 return {iv:b64(iv),ciphertext:b64(new Uint8Array(cipher))};
}
const planColumns="plan_id AS id,install_id AS installId,source_sha AS sourceSha,source_tree AS sourceTree,manifest_sha256 AS manifestSha256,plan_digest AS digest,status";
export async function fleetProjection(env:Env,request:Request):Promise<FleetView>{
 const {c,db}=await fleetContext(env,request);
 const rows=await db.prepare("SELECT install_id AS id,company,domain,account_id AS accountId,zone_id AS zoneId,consent_ref AS consentRef,expires_on AS expiresOn,module_limits AS modules,auto_update AS auto,credential_state AS credential FROM fleet_installations WHERE owner_tenant=? ORDER BY created_ms DESC LIMIT 100").bind(c.tenant).all<Omit<FleetInstall,"moduleLimits"|"autoUpdate"|"license"|"version"|"state">&{modules:string;auto:number}>();
 const plans=await db.prepare("SELECT "+planColumns+" FROM fleet_plans WHERE owner_tenant=? ORDER BY created_ms DESC LIMIT 100").bind(c.tenant).all<FleetPlan>();
 const events=await db.prepare("SELECT install_id AS installId,stage,created_ms AS createdMs FROM fleet_events WHERE owner_tenant=? ORDER BY event_id DESC LIMIT 100").bind(c.tenant).all<FleetView["events"][number]>();
 const installations=await Promise.all(rows.results.map(async ({modules,auto,...row})=>{
  // Existing license registry is read-only; this describes a local record, not remote access.
  const lic=await c.env.DB.prepare("SELECT status,expiry_date FROM commercial_licenses WHERE domain=?").bind(row.domain).first<{status:string;expiry_date:string}>().catch(()=>null);
  return {...row,moduleLimits:JSON.parse(modules) as FleetRegistration["moduleLimits"],autoUpdate:auto===1,
   license:lic?.status==="active"&&lic.expiry_date>=new Date().toISOString().slice(0,10)?"LOCAL_RECORD_ACTIVE":lic?.status==="suspended"?"LOCAL_RECORD_SUSPENDED":lic?"LOCAL_RECORD_EXPIRED":"UNVERIFIED",
   version:null,state:"HOLD_NOT_PROVISIONED"};
 }));
 return {enabled:true,installations,plans:plans.results,events:events.results};
}
export async function fleetAction(env:Env,request:Request){
 if(request.method!=="POST"||!isSameOrigin(request))deny(403,"Invalid fleet request");
 const {c,db}=await fleetContext(env,request),raw=await readLicenseJSON(request,16384).catch(()=>deny(400,"Invalid request"));
 const pin=raw.pin;
 await hubFleetPin(c,request,pin);
 const now=Date.now(),staff=c.actor.staffId;
 if(raw.op==="register"){
  keys(raw,["op","pin","requestKey","company","domain","accountId","zoneId","consentRef","expiresOn","moduleLimits","autoUpdate","token","consentConfirmed"]);
  if(raw.consentConfirmed!==true)return deny(400,"Recorded customer authorization required");
  const input=registration(raw,env.FLEET_FORBIDDEN_ACCOUNTS!.split(","),env.FLEET_FORBIDDEN_DOMAINS!.split(",")),requestKey=required(raw.requestKey,uuid),token=required(raw.token,/^[A-Za-z0-9_-]{20,256}$/);
  if(JSON.stringify(input).includes(token))return deny(400,"Credential must only be entered in the write-only field");
  const hash=await digest(input),prior=await db.prepare("SELECT install_id AS id,request_digest AS digest FROM fleet_installations WHERE owner_tenant=? AND request_key=?").bind(c.tenant,requestKey).first<{id:string;digest:string}>();
  if(prior){if(prior.digest!==hash)return deny(409,"Request key already used");return reply({ok:true,id:prior.id,status:"REGISTERED_UNVERIFIED"});}
  const id=crypto.randomUUID(),box=await sealCredential(env.FLEET_VAULT_KEY!,[c.tenant,id,input.accountId,input.zoneId,input.domain],token);
  if(!await hubUnlocked(c,request))return deny(403,"Owner authority changed");
  const results=await db.batch([
   db.prepare("INSERT OR IGNORE INTO fleet_installations(owner_tenant,install_id,request_key,company,domain,account_id,zone_id,consent_ref,expires_on,module_limits,auto_update,request_digest,registered_by,created_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(c.tenant,id,requestKey,input.company,input.domain,input.accountId,input.zoneId,input.consentRef,input.expiresOn,JSON.stringify(input.moduleLimits),Number(input.autoUpdate),hash,staff,now),
   db.prepare("INSERT INTO fleet_vault(owner_tenant,install_id,iv,ciphertext) SELECT ?,?,?,? WHERE changes()=1").bind(c.tenant,id,box.iv,box.ciphertext)
  ]);
  if(results.some(r=>r.meta.changes!==1))return deny(409,"Registration already exists or changed; reload");
  return reply({ok:true,id,status:"REGISTERED_UNVERIFIED"},201);
 }
 const installId=required(raw.installId,uuid);
 const install=await db.prepare("SELECT install_id AS id,domain,account_id AS accountId,zone_id AS zoneId,request_digest AS requestDigest FROM fleet_installations WHERE owner_tenant=? AND install_id=?").bind(c.tenant,installId).first<{id:string;domain:string;accountId:string;zoneId:string;requestDigest:string}>();
 if(!install)return deny(404,"Installation unavailable");
 if(raw.op==="preview"){
  keys(raw,["op","pin","installId","sourceSha","sourceTree","manifestSha256"]);
  const sourceSha=required(raw.sourceSha,hex(40)),sourceTree=required(raw.sourceTree,hex(40)),manifestSha256=required(raw.manifestSha256,hex(64));
  const resources=fleetResourceNames(installId),hash=await digest([c.tenant,install,sourceSha,sourceTree,manifestSha256,resources]);
  if(!await hubUnlocked(c,request))return deny(403,"Owner authority changed");
  await db.prepare("INSERT OR IGNORE INTO fleet_plans(owner_tenant,install_id,plan_id,source_sha,source_tree,manifest_sha256,plan_digest,created_ms) VALUES(?,?,?,?,?,?,?,?)").bind(c.tenant,installId,crypto.randomUUID(),sourceSha,sourceTree,manifestSha256,hash,now).run();
  const plan=await db.prepare("SELECT "+planColumns+" FROM fleet_plans WHERE owner_tenant=? AND install_id=? AND plan_digest=?").bind(c.tenant,installId,hash).first<FleetPlan>();
  if(!plan)return deny(409,"Plan unavailable");
  return reply({ok:true,plan,resources,verified:false,providerMutation:false,blockers:["CUSTOMER_AUTHORIZATION_UNVERIFIED","ACCOUNT_ZONE_TOKEN_SCOPE_UNVERIFIED","PRIMARY_RELEASE_PROOF_REQUIRED","FRESH_SCHEMA_AND_RECOVERY_NOT_QUALIFIED","PRIVATE_OIDC_BROKER_NOT_QUALIFIED"]});
 }
 if(raw.op==="approve"){
  keys(raw,["op","pin","installId","planId","planDigest","confirm"]);
  if(raw.confirm!==true)return deny(400,"Explicit approval required");
  const planId=required(raw.planId,uuid),planDigest=required(raw.planDigest,hex(64));
  if(!await hubUnlocked(c,request))return deny(403,"Owner authority changed");
  const result=await db.prepare("UPDATE fleet_plans SET status='APPROVED_HOLD',approved_by=?,approved_ms=? WHERE owner_tenant=? AND install_id=? AND plan_id=? AND plan_digest=? AND status='PREVIEW_HOLD'").bind(staff,now,c.tenant,installId,planId,planDigest).run();
  if(result.meta.changes!==1&&!await db.prepare("SELECT 1 FROM fleet_plans WHERE owner_tenant=? AND install_id=? AND plan_id=? AND plan_digest=? AND status='APPROVED_HOLD'").bind(c.tenant,installId,planId,planDigest).first())return deny(409,"Plan changed or unavailable");
  return reply({ok:true,status:"APPROVED_HOLD",provisioned:false,deployed:false});
 }
 return deny(400,"Unsupported fleet operation");
}
