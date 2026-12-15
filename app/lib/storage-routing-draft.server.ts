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
export async function readStorageRoutingCatalog(env: AuthEnv, tenant: string) {
  // Optional host registries must not hide provider setup on an installation
  // that has not connected collectors or log servers. Failed registries add no
  // selectable destinations; identity, saved drafts and authorization still fail closed.
  const [hosts, logs] = await Promise.allSettled([
    Promise.resolve().then(() => env.DB.prepare("SELECT id,name,last_seen_at>=datetime('now','-5 minutes') AS online FROM collector_hosts WHERE tenant_id=? AND enabled=1 AND token_hash IS NOT NULL ORDER BY name,id LIMIT 200")
      .bind(tenant).all<{id:string;name:string;online:number|null}>()),
    Promise.resolve().then(() => env.DB.prepare("SELECT id,server_name,status IN ('online','degraded') AND last_heartbeat_at>=datetime('now','-5 minutes') AS online FROM tenant_log_servers WHERE tenant_id=? AND pairing_token_digest IS NOT NULL ORDER BY server_name,id LIMIT 200")
      .bind(tenant).all<{id:string;server_name:string;online:number|null}>()),
  ]);
  const catalog: StorageDestination[] = [
    {id:"cf:d1",label:"Cloudflare D1 (bounded storage)",kind:"cloudflare",online:null},
    {id:"cf:r2",label:"Cloudflare R2 (provisioned binding; verification required)",kind:"cloudflare",online:null},
    ...(hosts.status === "fulfilled" ? hosts.value.results : []).map(h => ({id:"collector:"+h.id,label:h.name,kind:"collector" as const,online:h.online===1})),
    ...(logs.status === "fulfilled" ? logs.value.results : []).map(h => ({id:"log:"+h.id,label:h.server_name,kind:"log" as const,online:h.online===1})),
  ];
  const unavailable: ("collector" | "log")[] = [];
  if (hosts.status === "rejected") unavailable.push("collector");
  if (logs.status === "rejected") unavailable.push("log");
  return {destinations:catalog.filter(d => destinationPattern.test(d.id)),unavailable};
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
  const [saved, catalog] = await Promise.all([readStorageRoutingDraft(env,tenant),readStorageRoutingCatalog(env,tenant)]);
  return {draft:saved.draft,destinations:[...catalog.destinations,...providerDestinations(saved.draft.profiles)],unavailableCatalog:catalog.unavailable,applied:false as const};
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
  const rules = parseStorageRoutingRules(input.rules,[...catalog.destinations,...providerDestinations(profiles)]);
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
