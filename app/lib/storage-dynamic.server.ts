import { installationTenant } from "./installation-identity.server";
import { verifyPassword, type AuthEnv, type StaffSession } from "./auth.server";
import { encryptMerchant, decryptMerchant } from "./payment-merchant-vault.server";
import { createNativeStorageAdapter, makeStorageRecord, openStorageRecord, type StorageRecord, type ArchiveAdmission } from "./storage-provider-native.server.mjs";
import { canWriteD1Telemetry, readD1BindingBytes, D1_TELEMETRY_ADMISSION_BYTES } from "./storage-governance.server";
import { readStorageRoutingJson } from "./storage-routing-draft.server";

export const dynamicFamilies = ["backup","telemetry","snapshots","media"] as const;
export type DynamicFamily = typeof dynamicFamilies[number];
export const dynamicKinds = ["cloudflare_r2","cloudflare_d1_backup","cloudflare_kv","firebase_rtdb","firebase_storage","firebase_firestore","s3_compatible","backblaze_b2","supabase_storage","cloudinary","github_private_vault","custom_rest","webdav","gitlab_private_vault"] as const;
type Kind=typeof dynamicKinds[number];
const allowed:Record<Kind,readonly DynamicFamily[]>={
 cloudflare_r2:dynamicFamilies,cloudflare_d1_backup:["backup"],cloudflare_kv:dynamicFamilies,
 firebase_rtdb:["telemetry"],firebase_storage:dynamicFamilies,firebase_firestore:dynamicFamilies,
 s3_compatible:dynamicFamilies,backblaze_b2:["backup","media"],supabase_storage:["backup","media"],cloudinary:["media"],github_private_vault:["backup"],custom_rest:dynamicFamilies,webdav:["backup","media"],gitlab_private_vault:["backup"],
};
const fields:Record<Kind,readonly string[]>={
 cloudflare_r2:["token"],cloudflare_d1_backup:["token"],cloudflare_kv:["token"],firebase_rtdb:["clientEmail","privateKey"],
 firebase_storage:["clientEmail","privateKey"],firebase_firestore:["clientEmail","privateKey"],s3_compatible:["endpoint","accessKeyId","secretAccessKey"],
 backblaze_b2:["region","keyId","applicationKey"],supabase_storage:["token"],cloudinary:["apiKey","apiSecret"],github_private_vault:["token","branch"],custom_rest:["readToken","writeToken"],webdav:["username","password"],gitlab_private_vault:["token","branch"],
};
type Vault={encrypted_credentials:string;encryption_iv:string};
type Profile={id:string;revision:string;kind:Kind;label:string;enabled:boolean;box:Vault};
type RouteMode="failover"|"mirror";
type Rule={family:DynamicFamily;enabled:boolean;providerIds:string[];revision:string|null;mode?:RouteMode};
type Quota={usedBytes:number;limitBytes:number;checkedAtMs:number;metrics:{used:number;limit:number}[]};
type Config={providers:Profile[];rules:Rule[]};
type Stored={accountRef:string;resourceRef:string;usageEndpoint:string;usageToken:string}&Record<string,string>;
export type DynamicStorageEnv=AuthEnv&{STORAGE_VAULT_ROOT_KEY?:string;STORAGE_DYNAMIC_ROUTING_ENABLED?:string;STORAGE_DYNAMIC_ADMISSIONS_JSON?:string;STORAGE_DYNAMIC_OUTBOX?:D1Database;STORAGE_PROVIDER_EGRESS?:Fetcher};
const err=(message:string,status=400)=>new Response(JSON.stringify({ok:false,error:message}),{status,headers:{"Content-Type":"application/json","Cache-Control":"private, no-store"}});
const obj=(o:unknown):o is Record<string,unknown>=>!!o&&typeof o==="object"&&!Array.isArray(o);
const member=<T extends string>(values:readonly T[],x:unknown):x is T=>typeof x==="string"&&values.includes(x as T);
const uuid=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const trim=(x:unknown,max:number)=>{if(typeof x!=="string"||x!==x.trim()||!x.length||x.length>max||/[\x00-\x1f\x7f]/.test(x))throw err("Invalid configuration");return x;};
const secret=(x:unknown,max:number)=>{if(typeof x!=="string"||x.trim().length<1||x.length>max||x.includes("\0"))throw err("Invalid credentials");return x;};
const freshMs=120_000;
const safeSize=(x:unknown):x is number=>typeof x==="number"&&Number.isSafeInteger(x)&&x>=0;
const cfgKey=(t:string)=>"storage.dynamic.v1."+t;
const envReady=(e:DynamicStorageEnv)=>typeof e.STORAGE_VAULT_ROOT_KEY==="string"&&/^[a-f0-9]{64}$/i.test(e.STORAGE_VAULT_ROOT_KEY);
function scope(tenant:string,p:Pick<Profile,"id"|"revision"|"kind">){
 return {provider:"erp-storage-dynamic-v1:"+p.kind,branch_id:0,pop_id:null,environment:tenant,account_name:JSON.stringify([p.id,p.revision])};
}
const keyFor=(e:DynamicStorageEnv)=>{if(!envReady(e))throw err("Storage credential vault is not configured",503);return e.STORAGE_VAULT_ROOT_KEY!;};
function base():Config{return {providers:[],rules:dynamicFamilies.map(family=>({family,enabled:false,providerIds:[],revision:null,mode:"failover"}))};}
async function config(e:DynamicStorageEnv,t:string){
 const row=await e.DB.prepare("SELECT value FROM settings WHERE key=?").bind(cfgKey(t)).first<{value:string}>();
 if(!row)return {raw:null,value:base()};
 const value=JSON.parse(row.value) as Config;
 if(!Array.isArray(value.providers)||value.providers.length>24||!Array.isArray(value.rules)||value.rules.length!==4||
    value.rules.some(r=>!r||!member(dynamicFamilies,r.family)||r.mode!==undefined&&r.mode!=="failover"&&(r.mode!=="mirror"||(r.family!=="backup"&&r.family!=="media"))))throw err("Storage configuration unavailable",503);
 return {raw:row.value,value};
}
function activeTargets(rule:Rule,providers:readonly Profile[]){
 if(!rule.enabled)return [];
 return rule.providerIds.flatMap(id=>{
  const p=providers.find(x=>x.id===id&&x.enabled&&allowed[x.kind]?.includes(rule.family));
  return p?[p]:[];
 });
}
const safeState=(e:DynamicStorageEnv,c:Config)=>({
 ready:envReady(e),
 providers:c.providers.map(({id,kind,label,enabled,revision})=>({id,kind,label,enabled,revision,families:[...allowed[kind]],configured:true})),
 rules:c.rules.map(r=>{
  const providerIds=r.providerIds.filter(id=>c.providers.some(p=>p.id===id&&p.enabled&&allowed[p.kind]?.includes(r.family)));
  return {...r,mode:r.mode==="mirror"?"mirror" as const:"failover" as const,enabled:r.enabled&&providerIds.length>0,providerIds};
 }),
});
export async function loadDynamicStorage(env:DynamicStorageEnv){
 const t=await installationTenant(env),state=safeState(env,(await config(env,t)).value);
 const db=env.STORAGE_DYNAMIC_OUTBOX;
 const queue=dynamicProducerEnabled(env)&&db?await (async()=>{
  await ensureOutbox(db,t);
  const rows=await db.prepare("SELECT state,count(*) AS n FROM storage_dynamic_outbox_v1 WHERE tenant_id=? GROUP BY state").bind(t).all<{state:string;n:number}>();
  const n=(state:string)=>rows.results.find(r=>r.state===state)?.n??0;
  return {pending:n("pending"),dispatching:n("dispatching"),review:n("review_required"),verified:n("verified")};
 })().catch(()=>null):null;
 const alerts=db&&dynamicProducerEnabled(env)?await (async()=>{
  // This optional, bounded latest-observation table is in the isolated archive
  // queue. OFF profiles and stale revisions are excluded, not "offline".
  const enabled=state.providers.filter(p=>p.enabled),ids=enabled.map(p=>p.id);
  if(!ids.length)return [];
  const slots=ids.map(()=>"?").join(",");
  const [rows,reviews]=await Promise.all([
   db.prepare("SELECT provider_id,revision,status,checked_ms FROM storage_dynamic_provider_health_v1 WHERE tenant_id=? AND provider_id IN ("+slots+")").bind(t,...ids).all<{provider_id:string;revision:string;status:ProviderHealthStatus;checked_ms:number}>(),
   db.prepare("SELECT provider_id,max(created_at_ms) AS latest_ms FROM storage_dynamic_outbox_v1 WHERE tenant_id=? AND state='review_required' AND provider_id IN ("+slots+") GROUP BY provider_id").bind(t,...ids).all<{provider_id:string;latest_ms:number}>(),
  ]);
  return enabled.flatMap(p=>{
   const review=reviews.results.find(r=>r.provider_id===p.id);
   if(review)return [{id:p.id,label:p.label,revision:p.revision,status:"write_review" as const,checkedAtMs:review.latest_ms}];
   const r=rows.results.find(r=>r.provider_id===p.id&&r.revision===p.revision);
   if(!r||(r.status!=="unavailable"&&r.status!=="quota_blocked"&&r.status!=="write_review"))return [];
   return [{id:p.id,label:p.label,revision:p.revision,status:r.status,checkedAtMs:r.checked_ms}];
  });
 })().catch(()=>null):null;
 return {...state,queue,alerts};
}
export type DynamicStorageState=Awaited<ReturnType<typeof loadDynamicStorage>>;
async function readBox(e:DynamicStorageEnv,t:string,p:Profile){return await decryptMerchant({...scope(t,p),...p.box},keyFor(e)) as Stored;}
async function sealBox(e:DynamicStorageEnv,t:string,p:Profile,s:Stored){p.box=await encryptMerchant(s,keyFor(e),Object.values(scope(t,p)));}
function httpsEndpoint(raw:string){
 try{
  const u=new URL(raw);
  if(u.protocol!=="https:"||u.username||u.password||u.port||u.search||u.hash||
     !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]+$/.test(u.hostname)||
     /(?:^|\.)(?:local|localhost|internal|test|invalid|onion)$/.test(u.hostname)||u.href!==raw)throw Error();
  return u;
 }catch{throw err("A canonical HTTPS endpoint is required");}
}
type Admission={tenant:string;kind:Kind;accountRef:string;resourceRef:string;usageEndpoint:string;origin?:string};
function admitted(e:DynamicStorageEnv,t:string,p:Profile,s:Stored){
 // The platform provisions this independently of tenant-facing writes.
 // Dynamic origins require an egress gateway that verifies public DNS at connection time.
 let all:unknown;try{const raw=e.STORAGE_DYNAMIC_ADMISSIONS_JSON??"";if(raw.length>65_536)throw Error();all=JSON.parse(raw);}catch{throw err("Provider admission unavailable",409);}
 if(!Array.isArray(all)||all.length>250)throw err("Provider admission unavailable",409);
 const origin=(p.kind==="custom_rest"||p.kind==="webdav")?httpsEndpoint(s.resourceRef).origin:p.kind==="s3_compatible"?httpsEndpoint(s.endpoint).origin:p.kind==="gitlab_private_vault"?httpsEndpoint(s.accountRef).origin:undefined;
 const matches=all.filter((a:Admission)=>a&&a.tenant===t&&a.kind===p.kind&&a.accountRef===s.accountRef&&a.resourceRef===s.resourceRef&&a.usageEndpoint===s.usageEndpoint&&a.origin===origin);
 if(matches.length!==1)throw err("Provider not admitted",409);
 return origin;
}
function inputSettings(input:Record<string,unknown>,k:Kind,previous?:Stored):Stored{
 const p=input.profile,c=input.credentials,u=input.usageProfile;
 const out={...previous} as Stored;
 if(p!==null&&p!==undefined){
  if(!obj(p))throw err("Provider resources required");
  out.accountRef=typeof p.accountRef==="string"&&p.accountRef===""?"":trim(p.accountRef,256);
  out.resourceRef=trim(p.resourceRef,500);
 }
 if(c!==null&&c!==undefined){
  if(!obj(c)||Object.keys(c).length!==fields[k].length)throw err("Provider credentials required");
  for(const kf of fields[k])out[kf]=secret(c[kf],kf==="privateKey"?20000:8192);
 }
 if(u!==null&&u!==undefined){
  if(!obj(u))throw err("Usage feed required");
  out.usageEndpoint=httpsEndpoint(trim(u.endpoint,500)).href;
  out.usageToken=trim(u.token,2048);
  if(/\s/.test(out.usageToken)||out.usageToken.length<16)throw err("Invalid usage token");
 }
 if(typeof out.accountRef!=="string"||!out.resourceRef||!out.usageEndpoint||!out.usageToken||fields[k].some(f=>!out[f]))throw err("Required settings missing");
 return out;
}
async function bodyBounded(r:Response){
 const len=r.headers.get("content-length");if(len!==null&&(!/^\d+$/.test(len)||Number(len)>8192))throw err("Usage feed unavailable",409);
 const reader=r.body?.getReader();if(!reader)throw err("Usage feed unavailable",409);
 let size=0,txt="";const dec=new TextDecoder("utf-8",{fatal:true});
 try{for(;;){const x=await reader.read();if(x.done)break;size+=x.value.byteLength;if(size>8192){await reader.cancel();throw Error();}txt+=dec.decode(x.value,{stream:true});}
 return JSON.parse(txt+dec.decode()) as unknown;
 }finally{reader.releaseLock();}
}
export function validDynamicQuota(v:unknown,now:number):Quota|null{
 if(!obj(v)||v.zeroOverage!==true||!safeSize(v.usedBytes)||!safeSize(v.limitBytes)||v.limitBytes===0||
    !safeSize(v.checkedAtMs)||v.checkedAtMs>now||now-v.checkedAtMs>freshMs||
    !Array.isArray(v.metrics)||v.metrics.length>16||v.metrics.some(x=>!obj(x)||!safeSize(x.used)||!safeSize(x.limit)||x.limit===0))return null;
 return {usedBytes:v.usedBytes,limitBytes:v.limitBytes,checkedAtMs:v.checkedAtMs,metrics:v.metrics};
}
export function canRouteDynamicQuota(q:Quota,size:number){
 if(!safeSize(size))return false;
 return BigInt(q.usedBytes)*5n+BigInt(size)*5n<BigInt(q.limitBytes)*4n&&
   q.metrics.every(x=>(BigInt(x.used)+1n)*5n<BigInt(x.limit)*4n);
}
function envFetch(service:Fetcher|undefined):typeof fetch{
 if(!service)throw err("Approved outbound storage gateway is unavailable",503);
 return (input,init)=>service.fetch(new Request(input,init));
}
function wireFamily(f:DynamicFamily){return ({backup:"backup",telemetry:"graph",snapshots:"monitoring",media:"media"} as const)[f];}
async function connect(e:DynamicStorageEnv,t:string,p:Profile,s:Stored,fetcher:typeof fetch,authorize?:()=>Promise<void>){
 const origin=admitted(e,t,p,s);
 const u=httpsEndpoint(s.usageEndpoint);
 // Re-read the saved configuration before each outbound operation. A request
 // already dispatched when an admin disables a profile cannot be recalled.
 const guard=(driver:typeof fetch):typeof fetch=>authorize?async(input,init)=>{await authorize();return driver(input,init);}:driver;
 const restricted=guard(fetcher===fetch?envFetch(e.STORAGE_PROVIDER_EGRESS):fetcher);
 // Sensitive URLs and credentials are neither returned nor recorded on errors.
 const usage=await restricted(u,{method:"GET",headers:{Authorization:"Bearer "+s.usageToken,"X-Storage-Profile":p.id,"X-Storage-Tenant":t},redirect:"error",signal:AbortSignal.timeout(4500)});
 if(!usage.ok)throw err("Usage feed unavailable",409);
 const val=await bodyBounded(usage);
 if(!obj(val)||val.tenant!==t||val.profileId!==p.id)throw err("Usage feed identity mismatch",409);
 const quota=validDynamicQuota(val,Date.now());if(!quota)throw err("No fresh verified free quota",409);
 const admissions:ArchiveAdmission[]=origin?[{tenant:t,profileId:p.id,kind:p.kind,origin,archive:(p.kind==="s3_compatible"||p.kind==="webdav"||p.kind==="gitlab_private_vault")?s.resourceRef:s.accountRef}]:[];
 // The native contract is key-addressed, read-back verified, and rejects redirects.
 const profile={id:p.id,kind:p.kind,accountRef:s.accountRef,resourceRef:s.resourceRef,label:p.label,credentialRef:""} as Parameters<typeof createNativeStorageAdapter>[0];
 const adapter=await createNativeStorageAdapter(profile,Object.fromEntries(fields[p.kind].map(k=>[k,s[k]])),t,origin?restricted:guard(fetcher),admissions);
 return {quota,adapter};
}
async function verifyRemoval(e:DynamicStorageEnv,actor:StaffSession,pw:unknown){
 if(typeof pw!=="string"||pw.length===0||pw.length>1024)throw err("Current password required",403);
 const rate=await e.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','storage-dynamic-reauth','storage administration attempt',? WHERE (SELECT count(*) FROM system_logs WHERE category='storage-dynamic-reauth' AND staff_id=? AND created_at>=datetime('now','-10 minutes'))<12").bind(actor.staffId,actor.staffId).run();
 if(rate.meta.changes!==1)throw err("Too many attempts",429);
 const row=await e.DB.prepare("SELECT a.* FROM staff_auth a JOIN staff s ON s.id=a.staff_id WHERE s.id=? AND s.is_active=1").bind(actor.staffId).first<Record<string,unknown>>();
 const iter=row?.password_iterations??row?.iterations;
 if(!row||typeof row.password_hash!=="string"||typeof row.password_salt!=="string"||typeof iter!=="number"||
    !await verifyPassword(pw,row.password_hash,row.password_salt,iter))throw err("Current password not verified",403);
 return row.password_hash;
}
async function verifyActor(e:DynamicStorageEnv,actor:StaffSession){
 const row=await e.DB.prepare("SELECT a.* FROM staff_auth a JOIN staff s ON s.id=a.staff_id WHERE s.id=? AND s.is_active=1").bind(actor.staffId).first<Record<string,unknown>>();
 if(!row||typeof row.password_hash!=="string")throw err("Active administrator required",403);
 return row.password_hash;
}
export async function dynamicStorageAction(env:DynamicStorageEnv,request:Request,actor:StaffSession,fetcher:typeof fetch=fetch){
 const t=await installationTenant(env);
 keyFor(env);
 const b=await readStorageRoutingJson(request);
 const {raw,value}=await config(env,t);
 const p=value.providers.find(x=>x.id===b.id);let who:string|null=null,subject="";
 const unchanged=async()=>{if((await config(env,t)).raw!==raw)throw err("Storage configuration changed; reload",409);};
 if(b.op==="probe"){
  // OFF is a hard boundary, not a failed provider. No credentials are opened,
  // provider reads attempted, quota observations or audit attempts emitted.
  if(!p||!p.enabled||p.revision!==b.revision)throw err("Enabled provider not found or changed",409);
  const rate=await env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','storage-dynamic-probe','storage read-only probe',? WHERE (SELECT count(*) FROM system_logs WHERE category='storage-dynamic-probe' AND staff_id=? AND created_at>=datetime('now','-1 minute'))<24").bind(actor.staffId,actor.staffId).run();
  if(rate.meta.changes!==1)throw err("Too many provider tests",429);
  const started=performance.now();
  try{await unchanged();const {adapter,quota}=await connect(env,t,p,await readBox(env,t,p),fetcher,unchanged);
   if((await adapter.test()).state!=="verified_read")throw Error();
   await unchanged();
   if(!validDynamicQuota({...quota,zeroOverage:true},Date.now()))throw Error();
   await providerObservation(env,t,p,canRouteDynamicQuota(quota,0)?"verified_read":"quota_blocked",unchanged);
   await unchanged();
   // Authenticated read + meter verification latency, not ICMP ping. Workers
   // fetch does not attest the connected server IP; saved private endpoints
   // remain encrypted. Do not claim an IP or expose a secret-bearing URL.
   return {ok:true,status:"working",revision:p.revision,latencyMs:Math.max(0,Math.round(performance.now()-started)),endpointOrigin:null,resolvedIp:null,usedBytes:quota.usedBytes,limitBytes:quota.limitBytes,checkedAtMs:quota.checkedAtMs,source:"Verified quota feed",eligible:canRouteDynamicQuota(quota,0)};
  }catch{
   await unchanged();
   await providerObservation(env,t,p,"unavailable",unchanged);
   await unchanged();
   return {ok:false,status:"unavailable",revision:p.revision,latencyMs:null,endpointOrigin:null,resolvedIp:null,usedBytes:null,limitBytes:null,checkedAtMs:null};
  }
 }
 if(b.op==="save_provider"){
  if(!member(dynamicKinds,b.kind))throw err("Invalid storage provider");
  if(b.id!==null&&(!p||p.revision!==b.revision||b.kind!==p.kind))throw err("Provider not found or changed",409);
  if(b.id===null&&(b.revision!==null||value.providers.length>=24))throw err("Provider limit reached or invalid configuration",409);
  who=await verifyActor(env,actor);
  const settings=inputSettings(b,b.kind,p?await readBox(env,t,p):undefined);
  for(const old of value.providers){if(old.id===p?.id||old.kind!==b.kind)continue;const v=await readBox(env,t,old);
   const sameResource=b.kind==="cloudinary"?v.accountRef===settings.accountRef:
    b.kind==="github_private_vault"?v.resourceRef.toLowerCase()===settings.resourceRef.toLowerCase():
    b.kind==="webdav"?v.resourceRef===settings.resourceRef:
    v.accountRef===settings.accountRef&&v.resourceRef===settings.resourceRef&&(v.endpoint??"")===(settings.endpoint??"");
   if(sameResource)throw err("Storage resource already configured",409);}
  const next:Profile={id:p?.id??crypto.randomUUID(),kind:b.kind,label:trim(b.label,80),enabled:false,revision:crypto.randomUUID(),box:{encrypted_credentials:"",encryption_iv:""}};
  // Any endpoint/credential replacement requires a fresh explicit enable.
  await sealBox(env,t,next,settings);subject=next.id;
  value.providers=[...value.providers.filter(x=>x.id!==next.id),next];
 }else if(b.op==="set_enabled"){
  if(!p||p.revision!==b.revision||typeof b.enabled!=="boolean")throw err("Provider not found or changed",409);
  who=await verifyActor(env,actor);
  const settings=await readBox(env,t,p);if(b.enabled){
   // Explicit administrator enable is an admission test, not background
   // monitoring of an OFF profile. The profile remains OFF on any failure.
   const {adapter,quota}=await connect(env,t,p,settings,fetcher,unchanged);
   if(!canRouteDynamicQuota(quota,0)||(await adapter.test()).state!=="verified_read")throw err("Provider verification failed",409);
   await unchanged();
  }
  p.enabled=b.enabled;p.revision=crypto.randomUUID();await sealBox(env,t,p,settings);subject=p.id;
 }else if(b.op==="delete_provider"){
  if(!p||p.enabled||p.revision!==b.revision||value.rules.some(r=>r.providerIds.includes(p.id)))throw err("Only an unused disabled profile can be removed",409);
  who=await verifyRemoval(env,actor,b.password);
  // Never delete provider archives, credentials needed for a recovery copy,
  // or records with any attempted delivery. Fail closed if history is absent.
  const db=env.STORAGE_DYNAMIC_OUTBOX;
  if(!db||db===env.DB)throw err("Archive history unavailable",409);
  await ensureOutbox(db,t);
  const [outbox,spend]=await Promise.all([
   db.prepare("SELECT 1 FROM storage_dynamic_outbox_v1 WHERE tenant_id=? AND provider_id=? LIMIT 1").bind(t,p.id).first(),
   db.prepare("SELECT 1 FROM storage_dynamic_spend_v1 WHERE tenant_id=? AND provider_id=? LIMIT 1").bind(t,p.id).first(),
  ]);
  const mirrorExists=await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='storage_dynamic_mirror_targets_v1'").first();
  const mirror=mirrorExists?await db.prepare("SELECT 1 FROM storage_dynamic_mirror_targets_v1 WHERE tenant_id=? AND target_provider_id=? LIMIT 1").bind(t,p.id).first():null;
  if(outbox||spend||mirror)throw err("Profile has archive history and cannot be removed",409);
  value.providers=value.providers.filter(x=>x.id!==p.id);subject=p.id;
 }else if(b.op==="save_rule"){
  if(!member(dynamicFamilies,b.family)||typeof b.enabled!=="boolean"||!Array.isArray(b.providerIds)||b.providerIds.length>8||
    !b.providerIds.every(uuid)||new Set(b.providerIds).size!==b.providerIds.length||(b.enabled&&!b.providerIds.length))throw err("Invalid routing priorities");
  const family=b.family,rule=value.rules.find(x=>x.family===family)!;
  if(rule.revision!==b.revision)throw err("Rule changed; reload",409);
  const mode=b.mode===undefined?(rule.mode??"failover"):b.mode;
  if((mode!=="failover"&&mode!=="mirror")||(mode==="mirror"&&family!=="backup"&&family!=="media"))throw err("Invalid routing mode");
  if(mode==="mirror"&&b.enabled){
   if(!dynamicProducerEnabled(env)||!env.STORAGE_DYNAMIC_OUTBOX)throw err("Multi-save archive queue not provisioned",409);
   await ensureOutbox(env.STORAGE_DYNAMIC_OUTBOX,t);
   await ensureMirrorOutbox(env.STORAGE_DYNAMIC_OUTBOX);
  }
  if(b.providerIds.some(id=>!value.providers.some(x=>x.id===id&&x.enabled&&allowed[x.kind].includes(family))))throw err("Destination unavailable for this family",409);
  Object.assign(rule,{enabled:b.enabled,mode,providerIds:b.providerIds,revision:crypto.randomUUID()});subject=family;
 }else throw err("Unknown storage action");
 const state=await env.DB.batch([
  env.DB.prepare(`INSERT INTO settings(key,value) SELECT ?,?
   WHERE (SELECT value FROM settings WHERE key=?) IS ?
   AND EXISTS (SELECT 1 FROM staff WHERE id=? AND is_active=1 AND role IN ('admin','super_admin'))
   AND (? IS NULL OR EXISTS (SELECT 1 FROM staff_auth WHERE staff_id=? AND password_hash=?))
   AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=?)
   AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?)
   ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP`)
  .bind(cfgKey(t),JSON.stringify(value),cfgKey(t),raw,actor.staffId,who,actor.staffId,who,actor.staffId,actor.staffId),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'storage.dynamic.change','storage','storage_dynamic',?,? WHERE changes()=1")
  .bind(actor.staffId,subject,JSON.stringify({tenant:t,op:b.op})),
 ]);
 if(!state[0]?.success||state[0].meta.changes!==1)throw err("Storage configuration or authorization changed",409);
 return {ok:true,state:safeState(env,value)};
}

type ProviderHealthStatus="verified_read"|"unavailable"|"quota_blocked"|"write_review"|"verified_write";
async function providerObservation(e:DynamicStorageEnv,t:string,p:Profile,status:ProviderHealthStatus,authorize:()=>Promise<void>){
 const db=e.STORAGE_DYNAMIC_OUTBOX;
 if(!db||!dynamicProducerEnabled(e))return;
 const checked=Date.now();
 try{
  await authorize();
  await ensureOutbox(db,t);
  await authorize();
  await db.prepare(`INSERT INTO storage_dynamic_provider_health_v1(tenant_id,provider_id,revision,status,checked_ms)
 VALUES(?,?,?,?,?) ON CONFLICT(tenant_id,provider_id) DO UPDATE SET revision=excluded.revision,status=excluded.status,checked_ms=excluded.checked_ms
 WHERE excluded.checked_ms>=storage_dynamic_provider_health_v1.checked_ms`)
  .bind(t,p.id,p.revision,status,checked).run();
 }catch{/* optional evidence cannot change the actual storage receipt */}
}
export type DynamicAdapters={open(p:Profile):Promise<{quota:Quota;adapter:{test():Promise<{state:string}>;put(record:StorageRecord):Promise<{state:string;digest:string;key:string}>}}>; beforePut(p:Profile,quota:Quota):Promise<boolean>;observe?(p:Profile,status:ProviderHealthStatus):Promise<void>};
// Fail over before the PUT (definitely not committed), never across an ambiguous write.
export async function deliverDynamic(rule:Rule,providers:readonly Profile[],record:StorageRecord,ports:DynamicAdapters){
 const targets=activeTargets(rule,providers);
 if(!targets.length)return {state:"disabled" as const};
 const size=new TextEncoder().encode(record.wire).length;
 for(const p of targets){
  const id=p.id;
  let driver:Awaited<ReturnType<DynamicAdapters["open"]>>;
  try{
   driver=await ports.open(p);
   if(!canRouteDynamicQuota(driver.quota,size)){await ports.observe?.(p,"quota_blocked");continue;}
   if((await driver.adapter.test()).state!=="verified_read"){await ports.observe?.(p,"unavailable");continue;}
  }catch{await ports.observe?.(p,"unavailable");continue;}
  if(!await ports.beforePut(p,driver.quota))continue;
  try{
   const receipt=await driver.adapter.put(record);
   if(receipt.state==="verified"&&receipt.digest===record.digest&&receipt.key.length<768){
    await ports.observe?.(p,"verified_write");
    return {state:"verified" as const,id,key:receipt.key};
   }
  }catch{/* A lost response may follow a successful remote write. */}
  await ports.observe?.(p,"write_review");
  return {state:"review_required" as const,id};
 }
 return {state:"pending" as const};
}

// Internal producers only. Existing authoritative writes remain in their original stores.
export function dynamicProducerEnabled(env:DynamicStorageEnv){
 return env.STORAGE_DYNAMIC_ROUTING_ENABLED==="1"&&!!env.STORAGE_DYNAMIC_OUTBOX&&env.STORAGE_DYNAMIC_OUTBOX!==env.DB&&envReady(env);
}
async function ensureOutbox(db:D1Database,t:string){
 const rows=await db.prepare("SELECT tenant_id FROM storage_dynamic_installation_v1 LIMIT 2").all<{tenant_id:string}>();
 if(rows.results.length!==1||rows.results[0].tenant_id!==t)throw Error("Storage outbox not assigned to this installation");
}
async function ensureMirrorOutbox(db:D1Database){
 const row=await db.prepare(`SELECT count(*) AS n FROM sqlite_master
 WHERE (type='table' AND name IN ('storage_dynamic_mirror_targets_v1','storage_dynamic_provider_health_v1'))
 OR (type='index' AND name='storage_dynamic_mirror_provider_v1' AND tbl_name='storage_dynamic_mirror_targets_v1')`).first<{n:number}>();
 if(row?.n!==3)throw err("Multi-save archive queue not provisioned",409);
}
const mirrorPrefix="mirror1-";
async function mirrorId(id:string,provider:string){
 const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([id,provider])));
 return mirrorPrefix+Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,"0")).join("");
}
type ArchivePart={id:string;logical:string;record:StorageRecord;target?:string};
// One group is a durable idempotency fence for every selected copy. Each
// target has its own pending/dispatching/verified/review status; no multi-save
// is claimed complete just because a different target was verified.
async function enqueueArchiveGroup(db:D1Database,t:string,family:DynamicFamily,id:string,digest:string,createdAt:number,records:readonly ArchivePart[]){
 const qid=crypto.randomUUID();
 const sql=`INSERT INTO storage_dynamic_group_v1(tenant_id,family,object_id,digest,receipt,created_at_ms)
 SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM storage_dynamic_outbox_v1 WHERE tenant_id=? AND state<>'verified')+?<=1000
 AND NOT EXISTS(SELECT 1 FROM storage_dynamic_outbox_v1 WHERE tenant_id=? AND family=? AND object_id=?)
 ON CONFLICT(tenant_id,family,object_id) DO NOTHING`;
 const statements=[db.prepare(sql).bind(t,family,id,digest,qid,createdAt,t,records.length,t,family,id)];
 for(const p of records){
  statements.push(db.prepare(`INSERT INTO storage_dynamic_outbox_v1(tenant_id,family,object_id,logical_digest,record_json,created_at_ms,next_ms)
 SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM storage_dynamic_group_v1 WHERE tenant_id=? AND family=? AND object_id=? AND receipt=?)`)
  .bind(t,family,p.id,p.logical,JSON.stringify(p.record),createdAt,createdAt,t,family,id,qid));
  if(p.target)statements.push(db.prepare(`INSERT INTO storage_dynamic_mirror_targets_v1(tenant_id,family,object_id,source_id,target_provider_id)
 SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM storage_dynamic_group_v1 WHERE tenant_id=? AND family=? AND object_id=? AND receipt=?)`)
  .bind(t,family,p.id,id,p.target,t,family,id,qid));
 }
 const results=await db.batch(statements);
 if(results[0]?.meta.changes===1)return "queued" as const;
 const [prior,direct]=await Promise.all([
  db.prepare("SELECT digest FROM storage_dynamic_group_v1 WHERE tenant_id=? AND family=? AND object_id=?").bind(t,family,id).first<string>("digest"),
  db.prepare("SELECT logical_digest FROM storage_dynamic_outbox_v1 WHERE tenant_id=? AND family=? AND object_id=?").bind(t,family,id).first<string>("logical_digest"),
 ]);
 if(prior!==digest&&direct!==digest)throw Error("Storage queue full or record conflict");
 return "duplicate" as const;
}
export async function enqueueDynamicStorage(env:DynamicStorageEnv,family:DynamicFamily,id:string,payload:unknown){
 const db=env.STORAGE_DYNAMIC_OUTBOX;
 if(!db||!dynamicProducerEnabled(env))return "disabled";
 const t=await installationTenant(env), {value,raw:configuration}=await config(env,t);
 const rule=value.rules.find(r=>r.family===family),targets=rule?activeTargets(rule,value.providers):[];
 if(!rule||!targets.length)return "disabled";
 await ensureOutbox(db,t);
 if(!await canWriteD1Telemetry(db))throw Error("Storage outbox capacity guard");
 if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,100}$/.test(id)||id.startsWith(mirrorPrefix))throw Error("Invalid storage record ID");
 const createdAt=Date.now();
 const raw=typeof payload==="string"?payload:JSON.stringify(payload);
 if(typeof raw!=="string"||new TextEncoder().encode(raw).length>48_000)throw Error("Storage record too large");
 const payloadHash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(raw));
 const logicalHash=Array.from(new Uint8Array(payloadHash),x=>x.toString(16).padStart(2,"0")).join("");
 // Telemetry also stays encrypted, while retaining its existing family protocol.
 const wrapped=family==="telemetry"?await encryptMerchant({payload:raw},keyFor(env),["dynamic-storage-telemetry-v1",0,null,t,id]):raw;
 if(rule.mode==="mirror"){
  await ensureMirrorOutbox(db);
  const observed=await readD1BindingBytes(db);
  if(observed===null||observed+new TextEncoder().encode(raw).length*3*targets.length+100_000>=D1_TELEMETRY_ADMISSION_BYTES)throw Error("Storage outbox capacity guard");
  const parts:ArchivePart[]=[];
  for(const p of targets){
   const copyId=await mirrorId(id,p.id);
   const record=await makeStorageRecord({tenant:t,family:wireFamily(family),id:copyId,payload:wrapped,createdAt,keyHex:keyFor(env)});
   parts.push({id:copyId,logical:logicalHash,record,target:p.id});
  }
  if((await config(env,t)).raw!==configuration)return "disabled";
  return enqueueArchiveGroup(db,t,family,id,logicalHash,createdAt,parts);
 }
 const record=await makeStorageRecord({tenant:t,family:wireFamily(family),id,payload:wrapped,createdAt,keyHex:keyFor(env)});
 if((await config(env,t)).raw!==configuration)return "disabled";
 const w=await db.prepare(`INSERT INTO storage_dynamic_outbox_v1(tenant_id,family,object_id,logical_digest,record_json,created_at_ms,next_ms)
 SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM storage_dynamic_outbox_v1 WHERE tenant_id=? AND state<>'verified')<1000
 AND NOT EXISTS(SELECT 1 FROM storage_dynamic_group_v1 WHERE tenant_id=? AND family=? AND object_id=?)
 ON CONFLICT(tenant_id,family,object_id) DO NOTHING`).bind(t,family,id,logicalHash,JSON.stringify(record),createdAt,createdAt,t,t,family,id).run();
 if(w.meta.changes===1)return "queued";
 const [same,group]=await Promise.all([
  db.prepare("SELECT logical_digest FROM storage_dynamic_outbox_v1 WHERE tenant_id=? AND family=? AND object_id=?").bind(t,family,id).first<string>("logical_digest"),
  db.prepare("SELECT digest FROM storage_dynamic_group_v1 WHERE tenant_id=? AND family=? AND object_id=?").bind(t,family,id).first<string>("digest"),
 ]);
 if(same===logicalHash||group===logicalHash)return "duplicate";
 throw Error("Storage queue full or record conflict");
}
export async function drainDynamicStorage(env:DynamicStorageEnv,fetcher:typeof fetch=fetch){
 const db=env.STORAGE_DYNAMIC_OUTBOX;
 if(!db||!dynamicProducerEnabled(env))return;
 const t=await installationTenant(env), now=Date.now(), nonce=crypto.randomUUID();
 await ensureOutbox(db,t);
 const lock=await db.prepare(`INSERT INTO storage_dynamic_lock_v1(tenant_id,nonce,until_ms) VALUES(?,?,?)
 ON CONFLICT(tenant_id) DO UPDATE SET nonce=excluded.nonce,until_ms=excluded.until_ms WHERE until_ms<?`).bind(t,nonce,now+180000,now).run();
 if(lock.meta.changes!==1)return;
 try{
  // An expired execution that reached dispatch is always a reconciliation case.
  await db.prepare("UPDATE storage_dynamic_outbox_v1 SET state='review_required' WHERE tenant_id=? AND state='dispatching' AND claim_until_ms<?").bind(t,now).run();
  const job=await db.prepare("SELECT family,object_id,record_json FROM storage_dynamic_outbox_v1 WHERE tenant_id=? AND state='pending' AND next_ms<=? ORDER BY created_at_ms LIMIT 1").bind(t,now).first<{family:DynamicFamily;object_id:string;record_json:string}>();
  if(!job)return;
  const record=JSON.parse(job.record_json) as StorageRecord;
  if(record.tenant!==t||record.id!==job.object_id||record.family!==wireFamily(job.family))throw Error("Storage outbox scope mismatch");
  const {raw,value}=await config(env,t), storedRule=value.rules.find(r=>r.family===job.family);
  let rule=storedRule;
  if(job.object_id.startsWith(mirrorPrefix)){
   // Mirror copies never fall back to a different target. The operator chose
   // independent destinations; a disabled or removed target receives zero I/O.
   await ensureMirrorOutbox(db);
   const target=await db.prepare("SELECT target_provider_id FROM storage_dynamic_mirror_targets_v1 WHERE tenant_id=? AND family=? AND object_id=?").bind(t,job.family,job.object_id).first<string>("target_provider_id");
   if(!target)throw Error("Multi-save target missing");
   rule=storedRule?.mode==="mirror"&&storedRule.providerIds.includes(target)?{...storedRule,providerIds:[target]}:undefined;
  }
  if(!rule||!activeTargets(rule,value.providers).length){await db.prepare("UPDATE storage_dynamic_outbox_v1 SET next_ms=? WHERE tenant_id=? AND family=? AND object_id=? AND state='pending'").bind(now+5*60_000,t,job.family,job.object_id).run();return;}
  const unchanged=async()=>{if((await config(env,t)).raw!==raw)throw err("Storage configuration changed",409);};
  const result=await deliverDynamic(rule,value.providers,record,{
   open:async p=>{await unchanged();return connect(env,t,p,await readBox(env,t,p),fetcher,unchanged);},
   observe:(p,status)=>providerObservation(env,t,p,status,unchanged),
   beforePut:async(p,q)=>{
    if(Date.now()>now+90000||!validDynamicQuota({...q,zeroOverage:true},Date.now())||(await config(env,t)).raw!==raw)return false;
    const size=new TextEncoder().encode(record.wire).length;
    // Trust only a quota observation after our last admitted write. This limits
    // each provider to one write per fresh meter observation (even after timeouts).
    const last=await db.prepare("SELECT attempted_at_ms FROM storage_dynamic_spend_v1 WHERE tenant_id=? AND provider_id=?").bind(t,p.id).first<number>("attempted_at_ms");
    if(last!==null&&q.checkedAtMs<=last)return false;
    const claim=await db.batch([
     db.prepare("UPDATE storage_dynamic_outbox_v1 SET state='dispatching',provider_id=?,claim_token=?,claim_until_ms=? WHERE tenant_id=? AND family=? AND object_id=? AND state='pending' AND EXISTS (SELECT 1 FROM storage_dynamic_lock_v1 WHERE tenant_id=? AND nonce=? AND until_ms>?)")
       .bind(p.id,nonce,now+180000,t,job.family,job.object_id,t,nonce,Date.now()),
     db.prepare(`INSERT INTO storage_dynamic_spend_v1(tenant_id,provider_id,attempted_at_ms,reserved_bytes) SELECT ?,?,?,? WHERE changes()=1
       ON CONFLICT(tenant_id,provider_id) DO UPDATE SET attempted_at_ms=excluded.attempted_at_ms,reserved_bytes=excluded.reserved_bytes`)
       .bind(t,p.id,Date.now(),size)
    ]);
    return claim[0]?.success&&claim[0].meta.changes===1;
   }
  });
  if(result.state==="verified"||result.state==="review_required"){
   const ok=result.state==="verified";
   await db.prepare("UPDATE storage_dynamic_outbox_v1 SET state=?,verified_key=?,record_json=CASE WHEN ?=1 THEN NULL ELSE record_json END WHERE tenant_id=? AND family=? AND object_id=? AND state='dispatching' AND claim_token=?")
    .bind(result.state,ok?result.key:null,ok?1:0,t,job.family,job.object_id,nonce).run();
  }else{
   await db.prepare("UPDATE storage_dynamic_outbox_v1 SET next_ms=? WHERE tenant_id=? AND family=? AND object_id=? AND state='pending'").bind(now+60000,t,job.family,job.object_id).run();
  }
 }finally{await db.prepare("DELETE FROM storage_dynamic_lock_v1 WHERE tenant_id=? AND nonce=?").bind(t,nonce).run();}
}

// Queue a complete set of bounded encrypted archival fragments; the manifest is
// identified by the immutable source digest. The source remains authoritative.
export async function enqueueDynamicBinary(env:DynamicStorageEnv,family:"backup"|"media"|"snapshots",id:string,bytes:Uint8Array,format:string){
 if(!dynamicProducerEnabled(env))return;
 if(!/^[a-zA-Z0-9_-]{1,64}$/.test(id)||id.startsWith(mirrorPrefix)||!bytes.length||bytes.length>8*1024*1024||format.length>128)throw Error("Invalid storage object");
 const t=await installationTenant(env), {value,raw:configuration}=await config(env,t), db=env.STORAGE_DYNAMIC_OUTBOX!;
 const rule=value.rules.find(r=>r.family===family),targets=rule?activeTargets(rule,value.providers):[];
 if(!rule||!targets.length)return;
 await ensureOutbox(db,t);
 const mirror=rule.mode==="mirror";
 if(mirror)await ensureMirrorOutbox(db);
 const observed=await readD1BindingBytes(db);
 if(observed===null||observed+bytes.length*3*(mirror?targets.length:1)+100_000>=D1_TELEMETRY_ADMISSION_BYTES)throw Error("Storage outbox capacity guard");
 const records:ArchivePart[]=[];
 const chunkBytes=30_000,total=Math.ceil(bytes.length/chunkBytes),createdAt=Date.now();
 const whole=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new Uint8Array(bytes))),x=>x.toString(16).padStart(2,"0")).join("");
 // Bound the total number of copies before allocating/encrypting any chunks.
 if(total*(mirror?targets.length:1)>1000)throw Error("Storage queue capacity guard");
 // Hard ceiling above plus per-tenant queue capacity bounds memory/operations.
 for(let i=0;i<total;i++){
  const body=bytes.subarray(i*chunkBytes,(i+1)*chunkBytes);let binary="";
  for(let j=0;j<body.length;j+=8192)binary+=String.fromCharCode(...body.subarray(j,j+8192));
  const idPart=id+"-p"+i, raw=JSON.stringify({kind:"storage-fragment-v1",source:id,index:i,total,format,sha256:whole,bytes:bytes.length,data:btoa(binary)});
  const logical=whole+":"+i+":"+total;
  for(const target of mirror?targets:[undefined]){
   const partId=target?await mirrorId(idPart,target.id):idPart;
   const record=await makeStorageRecord({tenant:t,family:wireFamily(family),id:partId,payload:raw,createdAt,keyHex:keyFor(env)});
   records.push({id:partId,logical,record,target:target?.id});
  }
 }
 // A single batch reserves capacity and writes all fragments and target pins.
 // The original source is retained, even if an entire target is unavailable.
 if((await config(env,t)).raw!==configuration)return;
 await enqueueArchiveGroup(db,t,family,id,whole,createdAt,records);
}

// A complete immutable binary group's verified fragments must all match
// the exact source hash, byte count and currently enabled destinations.
// Queue acceptance alone is never a release/pruning receipt.
export async function verifiedDynamicBinaryReceipt(env:DynamicStorageEnv,family:"backup",id:string,digest:string,bytes:number,readback=false,fetcher:typeof fetch=fetch){
 if(!dynamicProducerEnabled(env)||!env.STORAGE_DYNAMIC_OUTBOX)return false;
 if(!/^[a-zA-Z0-9_-]{1,64}$/.test(id)||! /^[a-f0-9]{64}$/.test(digest)||!Number.isSafeInteger(bytes)||bytes<1||bytes>8*1024*1024)return false;
 const tenant=await installationTenant(env),db=env.STORAGE_DYNAMIC_OUTBOX;
 await ensureOutbox(db,tenant);
 const {raw,value}=await config(env,tenant),rule=value.rules.find(r=>r.family===family);
 if(!rule?.enabled)return false;
 const group=await db.prepare("SELECT digest FROM storage_dynamic_group_v1 WHERE tenant_id=? AND family=? AND object_id=?").bind(tenant,family,id).first<{digest:string}>();
 if(group?.digest!==digest)return false;
 const total=Math.ceil(bytes/30000);
 const rows=(await db.prepare("SELECT object_id,logical_digest,provider_id,verified_key,state FROM storage_dynamic_outbox_v1 WHERE tenant_id=? AND family=? AND substr(object_id,1,?)=?").bind(tenant,family,id.length+2,id+"-p").all<{object_id:string;logical_digest:string;provider_id:string;verified_key:string;state:string}>()).results;
 if(rows.length!==total)return false;
 for(let i=0;i<total;i++){
  const row=rows.find(r=>r.object_id===id+"-p"+i);
  if(!row||row.logical_digest!==digest+":"+i+":"+total||row.state!=="verified"||!row.verified_key||!rule.providerIds.includes(row.provider_id)||!value.providers.some(p=>p.id===row.provider_id&&p.enabled&&allowed[p.kind]?.includes(family)))return false;
 }
 if(readback){
  // Restore every fragment from its verified destination. Neither historical
  // acceptance nor a missing/expired/corrupt provider object permits pruning.
  const output=new Uint8Array(bytes),drivers=new Map<string,Awaited<ReturnType<typeof connect>>>();
  for(let i=0;i<total;i++){
   const row=rows.find(r=>r.object_id===id+"-p"+i)!;
   const provider=value.providers.find(p=>p.id===row.provider_id&&p.enabled)!;
   let driver=drivers.get(provider.id);
   if(!driver){driver=await connect(env,tenant,provider,await readBox(env,tenant,provider),fetcher);drivers.set(provider.id,driver);}
   const record=await driver.adapter.readVerifiedKey("backup",row.object_id,row.verified_key);
   if(record.expiresAt!==0)return false;
   const data=JSON.parse(await openStorageRecord(record,keyFor(env)));
   if(data.kind!=="storage-fragment-v1"||data.source!==id||data.index!==i||data.total!==total||data.sha256!==digest||data.bytes!==bytes||data.format!=="portable-raw-syslog-jsonl-gzip"||typeof data.data!=="string")return false;
   const fragment=Uint8Array.from(atob(data.data),c=>c.charCodeAt(0));
   if(fragment.length!==Math.min(30000,bytes-i*30000))return false;
   output.set(fragment,i*30000);
  }
  const verified=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",output)),n=>n.toString(16).padStart(2,"0")).join("");
  if(verified!==digest||(await config(env,tenant)).raw!==raw)return false;
 }
 return true;
}
