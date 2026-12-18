import { installationTenant } from "./installation-identity.server";
import { type AuthEnv, type StaffSession, verifyPassword } from "./auth.server";
import { encryptMerchant, decryptMerchant } from "./payment-merchant-vault.server";
import { createNativeStorageAdapter, makeStorageRecord, storageRecordObjectKey, type StorageRecord, type StorageRecordLocator, type ArchiveAdmission } from "./storage-provider-native.server.mjs";
import { canWriteD1Telemetry, readD1BindingBytes, D1_TELEMETRY_ADMISSION_BYTES } from "./storage-governance.server";
import { readStorageRoutingJson } from "./storage-routing-draft.server";

export const dynamicFamilies = ["backup","telemetry","snapshots","media"] as const;
export type DynamicFamily = typeof dynamicFamilies[number];
export const dynamicKinds = ["cloudflare_r2","cloudflare_d1_backup","cloudflare_kv","firebase_rtdb","firebase_storage","firebase_firestore","s3_compatible","backblaze_b2","supabase_storage","custom_rest"] as const;
type Kind=typeof dynamicKinds[number];
const allowed:Record<Kind,readonly DynamicFamily[]>={
 cloudflare_r2:dynamicFamilies,cloudflare_d1_backup:["backup"],cloudflare_kv:dynamicFamilies,
 firebase_rtdb:["telemetry"],firebase_storage:dynamicFamilies,firebase_firestore:dynamicFamilies,
 s3_compatible:dynamicFamilies,backblaze_b2:["backup","media"],supabase_storage:["backup","media"],custom_rest:dynamicFamilies,
};
const fields:Record<Kind,readonly string[]>={
 cloudflare_r2:["token"],cloudflare_d1_backup:["token"],cloudflare_kv:["token"],firebase_rtdb:["clientEmail","privateKey"],
 firebase_storage:["clientEmail","privateKey"],firebase_firestore:["clientEmail","privateKey"],s3_compatible:["endpoint","accessKeyId","secretAccessKey"],
 backblaze_b2:["region","keyId","applicationKey"],supabase_storage:["token"],custom_rest:["readToken","writeToken"],
};
const optionalField=(kind:Kind)=>kind==="s3_compatible"?"sessionToken":kind==="supabase_storage"?"apiKey":null;
type Vault={encrypted_credentials:string;encryption_iv:string};
type Profile={id:string;revision:string;kind:Kind;label:string;enabled:boolean;box:Vault};
type Rule={family:DynamicFamily;enabled:boolean;providerIds:string[];revision:string|null};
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
function base():Config{return {providers:[],rules:dynamicFamilies.map(family=>({family,enabled:false,providerIds:[],revision:null}))};}
async function config(e:DynamicStorageEnv,t:string){
 const row=await e.DB.prepare("SELECT value FROM settings WHERE key=?").bind(cfgKey(t)).first<{value:string}>();
 if(!row)return {raw:null,value:base()};
 const value=JSON.parse(row.value) as Config;
 if(!Array.isArray(value.providers)||value.providers.length>24||!Array.isArray(value.rules)||value.rules.length!==4)throw err("Storage configuration unavailable",503);
 return {raw:row.value,value};
}
const safeState=(e:DynamicStorageEnv,c:Config)=>({
 ready:envReady(e),
 providers:c.providers.map(({id,kind,label,enabled,revision})=>({id,kind,label,enabled,revision,families:[...allowed[kind]],configured:true})),
 rules:c.rules.map(r=>({...r,providerIds:r.providerIds.filter(id=>c.providers.some(p=>p.id===id&&p.enabled))})),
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
 return {...state,queue};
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
 const origin=p.kind==="custom_rest"?httpsEndpoint(s.resourceRef).origin:p.kind==="s3_compatible"?httpsEndpoint(s.endpoint).origin:undefined;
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
  const optional=optionalField(k);
  if(!obj(c)||Object.keys(c).some(f=>!fields[k].includes(f)&&f!==optional))throw err("Provider credentials required");
  for(const kf of fields[k])out[kf]=secret(c[kf],kf==="privateKey"?20000:8192);
  // A new key pair must not inherit the previous session's token.
  if(k==="s3_compatible"){
   delete out.sessionToken;
   if(Object.hasOwn(c,"sessionToken")){
    const token=secret(c.sessionToken,8192);
    if(token.length<16||!/^[A-Za-z0-9_=+./-]+$/.test(token))throw err("Invalid credentials");
    out.sessionToken=token;
   }
  }
  if(k==="supabase_storage"){
   delete out.apiKey;
   if(Object.hasOwn(c,"apiKey")){
    const apiKey=secret(c.apiKey,8192);
    if(!/^sb_publishable_[A-Za-z0-9_-]+$/.test(apiKey))throw err("Invalid credentials");
    out.apiKey=apiKey;
   }
  }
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
async function connect(e:DynamicStorageEnv,t:string,p:Profile,s:Stored,fetcher:typeof fetch){
 const origin=admitted(e,t,p,s);
 const u=httpsEndpoint(s.usageEndpoint);
 const restricted:typeof fetch=fetcher===fetch?(envFetch(e.STORAGE_PROVIDER_EGRESS)):fetcher;
 // Sensitive URLs and credentials are neither returned nor recorded on errors.
 const usage=await restricted(u,{method:"GET",headers:{Authorization:"Bearer "+s.usageToken,"X-Storage-Profile":p.id,"X-Storage-Tenant":t},redirect:"error",signal:AbortSignal.timeout(4500)});
 if(!usage.ok)throw err("Usage feed unavailable",409);
 const val=await bodyBounded(usage);
 if(!obj(val)||val.tenant!==t||val.profileId!==p.id)throw err("Usage feed identity mismatch",409);
 const quota=validDynamicQuota(val,Date.now());if(!quota)throw err("No fresh verified free quota",409);
 const admissions:ArchiveAdmission[]=origin?[{tenant:t,profileId:p.id,kind:p.kind,origin,archive:p.kind==="s3_compatible"?s.resourceRef:s.accountRef}]:[];
 // The native contract is key-addressed, read-back verified, and rejects redirects.
 const profile={id:p.id,kind:p.kind,accountRef:s.accountRef,resourceRef:s.resourceRef,label:p.label,credentialRef:""} as Parameters<typeof createNativeStorageAdapter>[0];
 const credentials=Object.fromEntries(fields[p.kind].map(k=>[k,s[k]]));
 const extra=optionalField(p.kind);
 if(extra&&s[extra]!==undefined)credentials[extra]=s[extra];
 const adapter=await createNativeStorageAdapter(profile,credentials,t,origin?restricted:fetcher,admissions);
 return {quota,adapter};
}
async function verifyActor(e:DynamicStorageEnv,actor:StaffSession,pw:unknown){
 if(typeof pw!=="string"||pw.length===0||pw.length>1024)throw err("Current password required",403);
 const rate=await e.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','storage-dynamic-reauth','storage administration attempt',? WHERE (SELECT count(*) FROM system_logs WHERE category='storage-dynamic-reauth' AND staff_id=? AND created_at>=datetime('now','-10 minutes'))<12").bind(actor.staffId,actor.staffId).run();
 if(rate.meta.changes!==1)throw err("Too many attempts",429);
 const row=await e.DB.prepare("SELECT a.* FROM staff_auth a JOIN staff s ON s.id=a.staff_id WHERE s.id=? AND s.is_active=1").bind(actor.staffId).first<Record<string,unknown>>();
 const iter=row?.password_iterations??row?.iterations;
 if(!row||typeof row.password_hash!=="string"||typeof row.password_salt!=="string"||typeof iter!=="number"||
    !await verifyPassword(pw,row.password_hash,row.password_salt,iter))throw err("Current password not verified",403);
 return row.password_hash;
}
export async function dynamicStorageAction(env:DynamicStorageEnv,request:Request,actor:StaffSession,fetcher:typeof fetch=fetch){
 const t=await installationTenant(env);
 keyFor(env);
 const b=await readStorageRoutingJson(request);
 const {raw,value}=await config(env,t);
 const p=value.providers.find(x=>x.id===b.id);let who:string|null=null,subject="";
 if(b.op==="probe"){
  if(!p||p.revision!==b.revision)throw err("Provider not found or changed",409);
  const rate=await env.DB.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','storage-dynamic-probe','storage read-only probe',? WHERE (SELECT count(*) FROM system_logs WHERE category='storage-dynamic-probe' AND staff_id=? AND created_at>=datetime('now','-1 minute'))<24").bind(actor.staffId,actor.staffId).run();
  if(rate.meta.changes!==1)throw err("Too many provider tests",429);
  try{const {adapter,quota}=await connect(env,t,p,await readBox(env,t,p),fetcher);
   if((await adapter.test()).state!=="verified_read")throw Error();
   return {ok:true,usedBytes:quota.usedBytes,limitBytes:quota.limitBytes,checkedAtMs:quota.checkedAtMs,source:"Verified quota feed",eligible:canRouteDynamicQuota(quota,0)};
  }catch{return {ok:false,usedBytes:null,limitBytes:null,checkedAtMs:null};}
 }
 if(b.op==="save_provider"){
  if(!member(dynamicKinds,b.kind)||b.freeTierConfirmed!==true)throw err("Confirm a no-overage account");
  if(b.id!==null&&(!p||p.revision!==b.revision||b.kind!==p.kind))throw err("Provider not found or changed",409);
  if(b.id===null&&(b.revision!==null||value.providers.length>=24))throw err("Provider limit reached or invalid configuration",409);
  who=await verifyActor(env,actor,b.password);
  const settings=inputSettings(b,b.kind,p?await readBox(env,t,p):undefined);
  for(const old of value.providers){if(old.id===p?.id||old.kind!==b.kind)continue;const v=await readBox(env,t,old);
   if(v.accountRef===settings.accountRef&&v.resourceRef===settings.resourceRef&&(v.endpoint??"")===(settings.endpoint??""))throw err("Storage resource already configured",409);}
  const next:Profile={id:p?.id??crypto.randomUUID(),kind:b.kind,label:trim(b.label,80),enabled:false,revision:crypto.randomUUID(),box:{encrypted_credentials:"",encryption_iv:""}};
  // Any endpoint/credential replacement requires a fresh explicit enable.
  await sealBox(env,t,next,settings);subject=next.id;
  value.providers=[...value.providers.filter(x=>x.id!==next.id),next];
 }else if(b.op==="set_enabled"){
  if(!p||p.revision!==b.revision||typeof b.enabled!=="boolean")throw err("Provider not found or changed",409);
  who=await verifyActor(env,actor,b.password);
  const settings=await readBox(env,t,p);if(b.enabled){
   const {adapter,quota}=await connect(env,t,p,settings,fetcher);
   if(!canRouteDynamicQuota(quota,0)||(await adapter.test()).state!=="verified_read")throw err("Provider verification failed",409);
  }
  p.enabled=b.enabled;p.revision=crypto.randomUUID();await sealBox(env,t,p,settings);subject=p.id;
 }else if(b.op==="save_rule"){
  if(!member(dynamicFamilies,b.family)||typeof b.enabled!=="boolean"||!Array.isArray(b.providerIds)||b.providerIds.length>8||
    !b.providerIds.every(uuid)||new Set(b.providerIds).size!==b.providerIds.length||(b.enabled&&!b.providerIds.length))throw err("Invalid routing priorities");
  const family=b.family,rule=value.rules.find(x=>x.family===family)!;
  if(rule.revision!==b.revision)throw err("Rule changed; reload",409);
  if(b.providerIds.some(id=>!value.providers.some(x=>x.id===id&&x.enabled&&allowed[x.kind].includes(family))))throw err("Destination unavailable for this family",409);
  Object.assign(rule,{enabled:b.enabled,providerIds:b.providerIds,revision:crypto.randomUUID()});subject=family;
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

export type DynamicAdapters={open(p:Profile):Promise<{quota:Quota;adapter:{test():Promise<{state:string}>;put(record:StorageRecord):Promise<{state:string;digest:string;key:string}>}}>; beforePut(p:Profile,quota:Quota):Promise<boolean>};
// Fail over before the PUT (definitely not committed), never across an ambiguous write.
export async function deliverDynamic(rule:Rule,providers:readonly Profile[],record:StorageRecord,ports:DynamicAdapters){
 if(!rule.enabled)return {state:"disabled" as const};
 const size=new TextEncoder().encode(record.wire).length;
 for(const id of rule.providerIds){
  const p=providers.find(x=>x.id===id&&x.enabled&&allowed[x.kind]?.includes(rule.family));
  if(!p)continue;
  let driver:Awaited<ReturnType<DynamicAdapters["open"]>>;
  try{driver=await ports.open(p);if(!canRouteDynamicQuota(driver.quota,size)||(await driver.adapter.test()).state!=="verified_read")continue;}
  catch{continue;}
  if(!await ports.beforePut(p,driver.quota))continue;
  try{
   const receipt=await driver.adapter.put(record);
   if(receipt.state==="verified"&&receipt.digest===record.digest&&receipt.key.length<768)return {state:"verified" as const,id,key:receipt.key};
  }catch{/* A lost response may follow a successful remote write. */}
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
export async function enqueueDynamicStorage(env:DynamicStorageEnv,family:DynamicFamily,id:string,payload:unknown){
 const db=env.STORAGE_DYNAMIC_OUTBOX;
 if(!db||!dynamicProducerEnabled(env))return "disabled";
 const t=await installationTenant(env), {value}=await config(env,t);
 if(!value.rules.some(r=>r.family===family&&r.enabled))return "disabled";
 await ensureOutbox(db,t);
 if(!await canWriteD1Telemetry(db))throw Error("Storage outbox capacity guard");
 if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,100}$/.test(id))throw Error("Invalid storage record ID");
 const createdAt=Date.now();
 const raw=typeof payload==="string"?payload:JSON.stringify(payload);
 if(typeof raw!=="string"||new TextEncoder().encode(raw).length>48_000)throw Error("Storage record too large");
 const payloadHash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(raw));
 const logicalHash=Array.from(new Uint8Array(payloadHash),x=>x.toString(16).padStart(2,"0")).join("");
 // Telemetry also stays encrypted, while retaining its existing family protocol.
 const wrapped=family==="telemetry"?await encryptMerchant({payload:raw},keyFor(env),["dynamic-storage-telemetry-v1",0,null,t,id]):raw;
 const record=await makeStorageRecord({tenant:t,family:wireFamily(family),id,payload:wrapped,createdAt,keyHex:keyFor(env)});
 const w=await db.prepare(`INSERT INTO storage_dynamic_outbox_v1(tenant_id,family,object_id,logical_digest,record_json,created_at_ms,next_ms)
 SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM storage_dynamic_outbox_v1 WHERE tenant_id=? AND state<>'verified')<1000
 ON CONFLICT(tenant_id,family,object_id) DO NOTHING`).bind(t,family,id,logicalHash,JSON.stringify(record),createdAt,createdAt,t).run();
 if(w.meta.changes===1)return "queued";
 const same=await db.prepare("SELECT logical_digest FROM storage_dynamic_outbox_v1 WHERE tenant_id=? AND family=? AND object_id=?").bind(t,family,id).first<string>("logical_digest");
 if(same===logicalHash)return "duplicate";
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
  const {raw,value}=await config(env,t), rule=value.rules.find(r=>r.family===job.family);
  if(!rule?.enabled){await db.prepare("UPDATE storage_dynamic_outbox_v1 SET next_ms=? WHERE tenant_id=? AND family=? AND object_id=? AND state='pending'").bind(now+5*60_000,t,job.family,job.object_id).run();return;}
  const result=await deliverDynamic(rule,value.providers,record,{
   open:async p=>connect(env,t,p,await readBox(env,t,p),fetcher),
   beforePut:async(p,q)=>{
    if(Date.now()>now+90000||!validDynamicQuota({...q,zeroOverage:true},Date.now())||(await config(env,t)).raw!==raw)return false;
    const size=new TextEncoder().encode(record.wire).length;
    if(!await canWriteD1Telemetry(db))return false;
    // Trust only a quota observation after our last admitted write. This limits
    // each provider to one write per fresh meter observation (even after timeouts).
    const last=await db.prepare("SELECT attempted_at_ms FROM storage_dynamic_spend_v1 WHERE tenant_id=? AND provider_id=?").bind(t,p.id).first<number>("attempted_at_ms");
    if(last!==null&&q.checkedAtMs<=last)return false;
    const claim=await db.batch([
     db.prepare("UPDATE storage_dynamic_outbox_v1 SET state='dispatching',provider_id=?,claim_token=?,claim_until_ms=? WHERE tenant_id=? AND family=? AND object_id=? AND state='pending' AND EXISTS (SELECT 1 FROM storage_dynamic_lock_v1 WHERE tenant_id=? AND nonce=? AND until_ms>?)")
       .bind(p.id,nonce,now+180000,t,job.family,job.object_id,t,nonce,Date.now()),
     db.prepare(`INSERT INTO storage_dynamic_attempt_v1(tenant_id,family,object_id,provider_id,provider_revision,claim_token,wire_digest,wire_created_at_ms,wire_expires_at_ms)
       SELECT ?,?,?,?,?,?,?,?,? WHERE changes()=1`).bind(t,job.family,job.object_id,p.id,p.revision,nonce,record.digest,record.createdAt,record.expiresAt),
     db.prepare(`INSERT INTO storage_dynamic_spend_v1(tenant_id,provider_id,attempted_at_ms,reserved_bytes) SELECT ?,?,?,? WHERE changes()=1
       ON CONFLICT(tenant_id,provider_id) DO UPDATE SET attempted_at_ms=excluded.attempted_at_ms,reserved_bytes=excluded.reserved_bytes`)
       .bind(t,p.id,Date.now(),size)
    ]);
    return claim.length===3&&claim.every(x=>x.success&&x.meta.changes===1);
   }
  });
  if(result.state==="verified"||result.state==="review_required"){
   const ok=result.state==="verified"&&result.key===storageRecordObjectKey(record);
   await db.prepare(`UPDATE storage_dynamic_outbox_v1 SET state=?,verified_key=?,record_json=CASE WHEN ?=1 THEN NULL ELSE record_json END
     WHERE tenant_id=? AND family=? AND object_id=? AND state='dispatching' AND claim_token=?
     AND EXISTS(SELECT 1 FROM storage_dynamic_attempt_v1 a WHERE a.tenant_id=? AND a.family=? AND a.object_id=? AND a.claim_token=? AND a.provider_id=?)`)
    .bind(ok?"verified":"review_required",ok?result.key:null,ok?1:0,t,job.family,job.object_id,nonce,t,job.family,job.object_id,nonce,result.id).run();
  }else{
   await db.prepare("UPDATE storage_dynamic_outbox_v1 SET next_ms=? WHERE tenant_id=? AND family=? AND object_id=? AND state='pending'").bind(now+60000,t,job.family,job.object_id).run();
  }
 }finally{await db.prepare("DELETE FROM storage_dynamic_lock_v1 WHERE tenant_id=? AND nonce=?").bind(t,nonce).run();}
}

// Queue a complete set of bounded encrypted archival fragments; the manifest is
// identified by the immutable source digest. The source remains authoritative.
export async function enqueueDynamicBinary(env:DynamicStorageEnv,family:"backup"|"media"|"snapshots",id:string,bytes:Uint8Array,format:string){
 if(!dynamicProducerEnabled(env))return;
 if(!/^[a-zA-Z0-9_-]{1,64}$/.test(id)||!bytes.length||bytes.length>8*1024*1024||format.length>128)throw Error("Invalid storage object");
 const t=await installationTenant(env), {value}=await config(env,t), db=env.STORAGE_DYNAMIC_OUTBOX!;
 if(!value.rules.some(r=>r.family===family&&r.enabled))return;
 await ensureOutbox(db,t);
 const observed=await readD1BindingBytes(db);
 if(observed===null||observed+bytes.length*3+100_000>=D1_TELEMETRY_ADMISSION_BYTES)throw Error("Storage outbox capacity guard");
 const records:{id:string;logical:string;record:StorageRecord}[]=[];
 const chunkBytes=30_000,total=Math.ceil(bytes.length/chunkBytes),createdAt=Date.now();
 const whole=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new Uint8Array(bytes))),x=>x.toString(16).padStart(2,"0")).join("");
 // Hard ceiling above plus per-tenant queue capacity bounds memory/operations.
 for(let i=0;i<total;i++){
  const body=bytes.subarray(i*chunkBytes,(i+1)*chunkBytes);let binary="";
  for(let j=0;j<body.length;j+=8192)binary+=String.fromCharCode(...body.subarray(j,j+8192));
  const idPart=id+"-p"+i, raw=JSON.stringify({kind:"storage-fragment-v1",source:id,index:i,total,format,sha256:whole,bytes:bytes.length,data:btoa(binary)});
  const logical=whole+":"+i+":"+total;
  const record=await makeStorageRecord({tenant:t,family:wireFamily(family),id:idPart,payload:raw,createdAt,keyHex:keyFor(env)});
  records.push({id:idPart,logical,record});
 }
 const qid=crypto.randomUUID();
 // A single batch reserves capacity and writes all the fragments; competing
 // writers cannot partially enqueue a multipart object under the row cap.
 const sql=`INSERT INTO storage_dynamic_group_v1(tenant_id,family,object_id,digest,receipt,created_at_ms)
 SELECT ?,?,?,?,?,? WHERE (SELECT count(*) FROM storage_dynamic_outbox_v1 WHERE tenant_id=? AND state<>'verified')+?<=1000
 ON CONFLICT(tenant_id,family,object_id) DO NOTHING`;
 const statements=[db.prepare(sql).bind(t,family,id,whole,qid,createdAt,t,total)];
 for(const p of records)statements.push(db.prepare(`INSERT INTO storage_dynamic_outbox_v1(tenant_id,family,object_id,logical_digest,record_json,created_at_ms,next_ms)
 SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM storage_dynamic_group_v1 WHERE tenant_id=? AND family=? AND object_id=? AND receipt=?)`)
 .bind(t,family,p.id,p.logical,JSON.stringify(p.record),createdAt,createdAt,t,family,id,qid));
 const results=await db.batch(statements);
 if(results[0]?.meta.changes!==1){
  const prior=await db.prepare("SELECT digest FROM storage_dynamic_group_v1 WHERE tenant_id=? AND family=? AND object_id=?").bind(t,family,id).first<string>("digest");
  if(prior!==whole)throw Error("Storage queue full or fragment conflict");
 }
}

type DurableStorageAttempt={
 state:string; provider_id:string; provider_revision:string; claim_token:string; record_json:string|null;
 wire_digest:string; wire_created_at_ms:number; wire_expires_at_ms:number;
};
async function pinnedStorageAttempt(env:DynamicStorageEnv,family:DynamicFamily,id:string){
 const db=env.STORAGE_DYNAMIC_OUTBOX;
 if(!db||!dynamicProducerEnabled(env)||!member(dynamicFamilies,family)||typeof id!=="string"||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id))return null;
 const tenant=await installationTenant(env);
 await ensureOutbox(db,tenant);
 const row=await db.prepare(`SELECT o.state,o.record_json,a.provider_id,a.provider_revision,a.claim_token,a.wire_digest,
     a.wire_created_at_ms,a.wire_expires_at_ms
   FROM storage_dynamic_outbox_v1 o JOIN storage_dynamic_attempt_v1 a USING(tenant_id,family,object_id)
   WHERE o.tenant_id=? AND o.family=? AND o.object_id=? AND o.claim_token=a.claim_token AND o.provider_id=a.provider_id`)
  .bind(tenant,family,id).first<DurableStorageAttempt>();
 if(!row||!uuid(row.provider_id)||!uuid(row.provider_revision)||!uuid(row.claim_token)||
    !/^[a-f0-9]{64}$/.test(row.wire_digest)||!safeSize(row.wire_created_at_ms)||!safeSize(row.wire_expires_at_ms))return null;
 const locator:StorageRecordLocator={tenant,family:wireFamily(family),id,digest:row.wire_digest,
  createdAt:row.wire_created_at_ms,expiresAt:row.wire_expires_at_ms};
 return {db,row,tenant,locator};
}

/** Server-only verified delivery locator. Absent for unpinned historical rows. */
export async function verifiedDynamicStorageLocator(env:DynamicStorageEnv,family:DynamicFamily,id:string){
 const pinned=await pinnedStorageAttempt(env,family,id);
 if(pinned?.row.state!=="verified")return null;
 return {providerId:pinned.row.provider_id,providerRevision:pinned.row.provider_revision,locator:pinned.locator};
}

/**
 * Explicit single-record reconciliation; no scheduler or public action invokes it.
 * Once dispatch may have started, only exact positive readback can settle it;
 * unavailable, missing, disabled, moved or changed destinations remain held.
 */
export async function reconcileDynamicStorageAttempt(env:DynamicStorageEnv,family:DynamicFamily,id:string,fetcher:typeof fetch=fetch){
 const pinned=await pinnedStorageAttempt(env,family,id);
 if(!pinned)return "not_pinned" as const;
 const {db,row,tenant,locator}=pinned;
 if(row.state==="verified")return "verified" as const;
 if(row.state!=="review_required"||!row.record_json)return "held" as const;
 let expected:StorageRecord;
 try{expected=JSON.parse(row.record_json);}
 catch{return "held" as const;}
 if(!obj(expected)||Object.entries(locator).some(([k,v])=>expected[k as keyof StorageRecord]!==v)||typeof expected.wire!=="string")return "held" as const;
 const current=await config(env,tenant);
 const profile=current.value.providers.find(p=>p.id===row.provider_id&&p.enabled&&p.revision===row.provider_revision&&allowed[p.kind]?.includes(family));
 if(!profile)return "held" as const;
 try{
  const {adapter}=await connect(env,tenant,profile,await readBox(env,tenant,profile),fetcher);
  const actual=await adapter.readVerified(locator);
  if(!actual||actual.wire!==expected.wire)return "held" as const;
 }catch{return "held" as const;}
 if((await config(env,tenant)).raw!==current.raw)return "held" as const;
 const result=await db.prepare(`UPDATE storage_dynamic_outbox_v1 SET state='verified',verified_key=?,record_json=NULL
   WHERE tenant_id=? AND family=? AND object_id=? AND state='review_required' AND provider_id=? AND claim_token=?
   AND record_json=? AND EXISTS(SELECT 1 FROM storage_dynamic_attempt_v1 a WHERE
    a.tenant_id=? AND a.family=? AND a.object_id=? AND a.provider_id=? AND a.provider_revision=? AND a.claim_token=? AND a.wire_digest=?)`)
  .bind(storageRecordObjectKey(locator),tenant,family,id,row.provider_id,row.claim_token,row.record_json,
    tenant,family,id,row.provider_id,row.provider_revision,row.claim_token,row.wire_digest).run();
 return result.success&&result.meta.changes===1?"verified" as const:"held" as const;
}
