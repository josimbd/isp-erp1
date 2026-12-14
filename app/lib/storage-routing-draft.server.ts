import type { AuthEnv } from "./auth.server";
import { installationTenant } from "./installation-identity.server";

// This is a desired-policy draft, not an active writer or reader configuration.
// Runtime activation must use the existing qualified storage adapters and a
// revision-bound handoff. No routing, retention purge or credential changes here.
export const storageRoutingFamilies = ["ping", "graph", "monitoring", "btrc", "media", "backup"] as const;
export type StorageRoutingFamily = typeof storageRoutingFamilies[number];
export const storageProviderKinds = ["oracle_storage","external_storage","prometheus_grafana","firebase_rtdb","upstash_redis","supabase_storage","backblaze_b2","cloudinary","cloudflare_r2","cloudflare_d1_backup","github_private_vault","telegram_backup"] as const;
export type StorageProviderKind = typeof storageProviderKinds[number];
export type StorageProviderProfile = {id:string;kind:StorageProviderKind;label:string;accountRef:string;resourceRef:string;credentialRef:string};
export type StorageDestination = { id: string; label: string; kind: "cloudflare" | "collector" | "log" | "external"; online: boolean | null; provider?:StorageProviderKind };
const providerFamilies:Record<StorageProviderKind,readonly StorageRoutingFamily[]> = {
 oracle_storage:["ping","graph","monitoring","btrc","media","backup"],external_storage:["monitoring","btrc"],
 prometheus_grafana:["ping","graph"],firebase_rtdb:["ping","graph"],upstash_redis:["ping","graph"],
 supabase_storage:["media","backup"],backblaze_b2:["media","backup"],cloudinary:["media"],cloudflare_r2:["media","backup","monitoring","btrc","ping","graph"],
 cloudflare_d1_backup:["backup"],github_private_vault:["backup"],telegram_backup:["backup"],
};
export type StorageRule = { enabled: boolean; mode: "failover" | "mirror"; destinations: string[] };
export type StorageRules = Record<StorageRoutingFamily, StorageRule>;
export type StorageRoutingDraft = { revision: string | null; rules: StorageRules; profiles:StorageProviderProfile[] };
const revisionPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const destinationPattern = /^(?:cf:d1|cf:r2|(?:collector|log|external):[A-Za-z0-9_-]{1,128})$/;
const own = (v: object, key: string) => Object.prototype.hasOwnProperty.call(v, key);
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export function defaultStorageRoutingDraft(): StorageRoutingDraft {
  const empty = (): StorageRule => ({ enabled: false, mode: "failover", destinations: [] });
  return { revision: null, rules: { ping: empty(), graph: empty(), monitoring: empty(), btrc: empty(), media:empty(),backup:empty() },profiles:[] };
}
export function destinationAllowed(family: StorageRoutingFamily, destination: StorageDestination) {
  if(destination.kind==="external")return !!destination.provider&&providerFamilies[destination.provider]?.includes(family);
  if(destination.kind==="log")return family==="monitoring"||family==="btrc";
  if(destination.id==="cf:d1")return family!=="media";
  if(destination.kind==="collector")return family!=="media"&&family!=="backup";
  return true;
}
// Only nonsecret resource identifiers and provisioner-owned credential references.
// Never accept or persist tokens, URLs with credentials, or raw authorization headers.
// Profiles remain unverified until an independent adapter admission protocol exists.
export function parseStorageProviderProfiles(raw:unknown):StorageProviderProfile[]{
 if(!Array.isArray(raw)||raw.length>24)throw Error("Invalid storage provider profiles");
 const result:StorageProviderProfile[]=[];
 const ref=(v:unknown,max:number,optional=false):v is string=>typeof v==="string"&&v.length<=max&&
  ((optional&&v==="")||/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(v));
 for(const p of raw){
  if(!object(p)||Object.keys(p).length!==6||
   typeof p.id!=="string"||!revisionPattern.test(p.id)||
   typeof p.kind!=="string"||!storageProviderKinds.includes(p.kind as StorageProviderKind)||
   typeof p.label!=="string"||p.label.trim()!==p.label||!p.label.length||p.label.length>80||/[\x00-\x1f\x7f]/.test(p.label)||
   !ref(p.accountRef,128,true)||!ref(p.resourceRef,256)||!ref(p.credentialRef,80,true)||
   (p.credentialRef!==""&&!/^vault:[A-Za-z0-9._-]{1,64}$/.test(p.credentialRef)))
    throw Error("Invalid nonsecret provider metadata");
  const kind=p.kind as StorageProviderKind;
  if((kind==="cloudflare_r2"||kind==="cloudflare_d1_backup")&&!/^[a-f0-9]{32}$/i.test(p.accountRef))
   throw Error("Cloudflare account ID required");
  if(kind==="cloudflare_r2"&&!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(p.resourceRef))
   throw Error("R2 bucket name required");
  if(kind==="cloudflare_d1_backup"&&!revisionPattern.test(p.resourceRef))
   throw Error("D1 database UUID required");
  if(kind==="github_private_vault"&&!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(p.resourceRef))
   throw Error("Private repository owner/name required");
  result.push({id:p.id,kind,label:p.label,accountRef:p.accountRef,resourceRef:p.resourceRef,credentialRef:p.credentialRef});
 }
 if(new Set(result.map(p=>p.id)).size!==result.length)throw Error("Duplicate provider identity");
 return result;
}
export function providerDestinations(profiles:readonly StorageProviderProfile[]):StorageDestination[]{
 return profiles.map(p=>({id:"external:"+p.id,label:p.label+" ("+p.kind+") — unverified",kind:"external",provider:p.kind,online:null}));
}
export function parseStorageRoutingRules(raw: unknown, catalog?: readonly StorageDestination[]): StorageRules {
  if (!object(raw) || Object.keys(raw).length !== storageRoutingFamilies.length) throw new Error("Invalid storage families");
  const result = {} as StorageRules;
  for (const family of storageRoutingFamilies) {
    const rule = raw[family];
    if (!own(raw, family) || !object(rule) || Object.keys(rule).length !== 3 ||
        typeof rule.enabled !== "boolean" || (rule.mode !== "mirror" && rule.mode !== "failover") ||
        !Array.isArray(rule.destinations) || rule.destinations.length > 8 ||
        !rule.destinations.every(id => typeof id === "string" && destinationPattern.test(id)) ||
        new Set(rule.destinations).size !== rule.destinations.length ||
        (rule.enabled && !rule.destinations.length)) throw new Error("Invalid destination selection");
    const destinations = rule.destinations as string[];
    if (catalog && destinations.some(id => !catalog.some(d => d.id === id && destinationAllowed(family, d))))
      throw new Error("Destination is not registered for this installation or data family");
    result[family] = { enabled: rule.enabled, mode: rule.mode, destinations: [...destinations] };
  }
  return result;
}
export async function readStorageRoutingCatalog(env: AuthEnv, tenant: string): Promise<StorageDestination[]> {
  const [hosts, logs] = await Promise.all([
    env.DB.prepare("SELECT id,name,last_seen_at>=datetime('now','-5 minutes') AS online FROM collector_hosts WHERE tenant_id=? AND enabled=1 AND token_hash IS NOT NULL ORDER BY name,id LIMIT 200")
      .bind(tenant).all<{id:string;name:string;online:number|null}>(),
    env.DB.prepare("SELECT id,server_name,status IN ('online','degraded') AND last_heartbeat_at>=datetime('now','-5 minutes') AS online FROM tenant_log_servers WHERE tenant_id=? AND pairing_token_digest IS NOT NULL ORDER BY server_name,id LIMIT 200")
      .bind(tenant).all<{id:string;server_name:string;online:number|null}>(),
  ]);
  const catalog: StorageDestination[] = [
    {id:"cf:d1",label:"Cloudflare D1 (bounded storage)",kind:"cloudflare",online:null},
    {id:"cf:r2",label:"Cloudflare R2 (provisioned binding; verification required)",kind:"cloudflare",online:null},
    ...hosts.results.map(h => ({id:"collector:"+h.id,label:h.name,kind:"collector" as const,online:h.online===1})),
    ...logs.results.map(h => ({id:"log:"+h.id,label:h.server_name,kind:"log" as const,online:h.online===1})),
  ];
  return catalog.filter(d => destinationPattern.test(d.id));
}
function key(tenant: string) { return "storage.history-routing-draft.v1."+tenant; }
export async function readStorageRoutingDraft(env: AuthEnv, tenant: string) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key(tenant)).first<{value:string|null}>();
  if (!row) return {raw:null,draft:defaultStorageRoutingDraft()};
  if (typeof row.value !== "string" || row.value.length > 32768) throw new Error("Stored storage draft is invalid");
  const parsed: unknown = JSON.parse(row.value);
  if (!object(parsed) || typeof parsed.revision !== "string" || !revisionPattern.test(parsed.revision))
    throw new Error("Stored storage draft is invalid");
  if(parsed.version===1&&Object.keys(parsed).length===3&&object(parsed.rules)&&Object.keys(parsed.rules).length===4&&
    ["ping","graph","monitoring","btrc"].every(k=>own(parsed.rules as object,k))){
    const rules={...defaultStorageRoutingDraft().rules,...parsed.rules};
    return {raw:row.value,draft:{revision:parsed.revision,rules:parseStorageRoutingRules(rules),profiles:[] as StorageProviderProfile[]}};
  }
  if(parsed.version!==2||Object.keys(parsed).length!==4)throw Error("Stored storage draft is invalid");
  return {raw:row.value,draft:{revision:parsed.revision,rules:parseStorageRoutingRules(parsed.rules),profiles:parseStorageProviderProfiles(parsed.profiles)}};
}
export async function loadStorageRoutingDraft(env: AuthEnv) {
  const tenant = await installationTenant(env);
  const [saved, destinations] = await Promise.all([readStorageRoutingDraft(env,tenant),readStorageRoutingCatalog(env,tenant)]);
  return {draft:saved.draft,destinations:[...destinations,...providerDestinations(saved.draft.profiles)],applied:false as const};
}
export async function readStorageRoutingJson(request:Request):Promise<Record<string,unknown>> {
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) throw new Error("JSON required");
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Body required");
  const decoder = new TextDecoder("utf-8",{fatal:true});
  let size=0, raw="";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size>32768) { await reader.cancel(); throw new Error("Payload too large"); }
      raw += decoder.decode(chunk.value,{stream:true});
    }
    raw += decoder.decode();
  } finally { reader.releaseLock(); }
  const body:unknown=JSON.parse(raw);
  if(!object(body))throw Error("JSON object required");
  return body;
}
export async function parseStorageRoutingRequest(request:Request):Promise<Record<string,unknown>> {
  const body=await readStorageRoutingJson(request);
  if (![2,3].includes(Object.keys(body).length) || !own(body,"revision") || !own(body,"rules") || (Object.keys(body).length===3&&!own(body,"profiles")) ||
      (body.revision!==null && (typeof body.revision!=="string" || !revisionPattern.test(body.revision)))) throw new Error("Invalid draft request");
  return body;
}
export async function saveStorageRoutingDraft(env: AuthEnv, staffId: number, input: Record<string,unknown>) {
  const tenant = await installationTenant(env);
  const [saved,catalog] = await Promise.all([readStorageRoutingDraft(env,tenant),readStorageRoutingCatalog(env,tenant)]);
  if (saved.draft.revision !== input.revision) return {success:false as const,conflict:true as const};
  const profiles = input.profiles===undefined?saved.draft.profiles:parseStorageProviderProfiles(input.profiles);
  const rules = parseStorageRoutingRules(input.rules,[...catalog,...providerDestinations(profiles)]);
  const revision = crypto.randomUUID();
  const value = JSON.stringify({version:2,revision,rules,profiles});
  const setting = key(tenant);
  const [write] = await env.DB.batch([
    env.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE (SELECT value FROM settings WHERE key=?) IS ? ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP")
      .bind(setting,value,setting,saved.raw),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'storage.routing.draft.save','storage','routing_draft',?,? WHERE changes()=1")
      .bind(staffId,tenant,JSON.stringify({tenant_id:tenant,revision,rules,provider_profiles:profiles.map(p=>({id:p.id,kind:p.kind})),applied:false})),
  ]);
  if (!write.success || write.meta.changes !== 1) return {success:false as const,conflict:true as const};
  return {success:true as const,draft:{revision,rules,profiles},applied:false as const};
}

// This server-owned secret maps provisioner-approved references to exactly one
// tenant, provider, account and resource. The draft cannot change the secret,
// supply a bearer token, choose an arbitrary URL, or authorize any writes.
type StorageProbeEnv=AuthEnv&{STORAGE_PROVIDER_CONNECTIONS_JSON?:string};
export async function parseStorageProbeRequest(request:Request){
 const v=await readStorageRoutingJson(request);
 if(Object.keys(v).length!==2||typeof v.revision!=="string"||!revisionPattern.test(v.revision)||
    typeof v.profileId!=="string"||!revisionPattern.test(v.profileId))throw Error("Invalid storage probe request");
 return {revision:v.revision,profileId:v.profileId};
}
export async function testCloudflareStorageProfile(env:StorageProbeEnv,input:{revision:string;profileId:string},fetcher:typeof fetch=fetch){
 const result=(state:"not_configured"|"unsupported"|"unavailable"|"verified_read"|"stale")=>({state,applied:false as const,write_verified:false as const});
 const tenant=await installationTenant(env),saved=await readStorageRoutingDraft(env,tenant);
 if(saved.draft.revision!==input.revision)return result("stale");
 const p=saved.draft.profiles.find(x=>x.id===input.profileId);
 if(!p)return result("not_configured");
 if(p.kind!=="cloudflare_r2"&&p.kind!=="cloudflare_d1_backup")return result("unsupported");
 if(!p.credentialRef||!env.STORAGE_PROVIDER_CONNECTIONS_JSON||env.STORAGE_PROVIDER_CONNECTIONS_JSON.length>65536)return result("not_configured");
 let list:unknown;
 try{list=JSON.parse(env.STORAGE_PROVIDER_CONNECTIONS_JSON);}catch{return result("not_configured");}
 if(!Array.isArray(list)||list.length>100)return result("not_configured");
 const matches=list.filter(x=>object(x)&&x.tenant===tenant&&x.credentialRef===p.credentialRef&&
  x.kind===p.kind&&x.accountRef===p.accountRef&&x.resourceRef===p.resourceRef);
 if(matches.length!==1)return result("not_configured");
 const token=matches[0].readToken;
 if(typeof token!=="string"||!/^[A-Za-z0-9_-]{20,200}$/.test(token))return result("not_configured");
 // The official provider API origin is a protocol constant, not a tenant URL.
 // Only GET metadata on the exact admitted resource; never list object contents.
 const segment=p.kind==="cloudflare_r2"?"r2/buckets/":"d1/database/";
 const url="https://api.cloudflare.com/client/v4/accounts/"+encodeURIComponent(p.accountRef)+"/"+segment+encodeURIComponent(p.resourceRef);
 try{
  const response=await fetcher(url,{method:"GET",headers:{Authorization:"Bearer "+token,Accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(8000)});
  if(!response.ok)return result("unavailable");
  const reader=response.body?.getReader();if(!reader)return result("unavailable");
  const decoder=new TextDecoder("utf-8",{fatal:true});let raw="",size=0;
  try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;
   if(size>65536){await reader.cancel();return result("unavailable");}raw+=decoder.decode(part.value,{stream:true});}raw+=decoder.decode();}
  finally{reader.releaseLock();}
  const v:unknown=JSON.parse(raw);
  if(!object(v)||v.success!==true||!object(v.result))return result("unavailable");
  if(p.kind==="cloudflare_r2"?v.result.name!==p.resourceRef:v.result.uuid!==p.resourceRef)return result("unavailable");
  if((await readStorageRoutingDraft(env,tenant)).draft.revision!==input.revision)return result("stale");
  return result("verified_read");
 }catch{return result("unavailable");}
}
