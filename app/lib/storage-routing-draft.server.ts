import type { AuthEnv } from "./auth.server";
import { installationTenant } from "./installation-identity.server";

// This is a desired-policy draft, not an active writer or reader configuration.
// Runtime activation must use the existing qualified storage adapters and a
// revision-bound handoff. No routing, retention purge or credential changes here.
export const storageRoutingFamilies = ["ping", "graph", "monitoring", "btrc"] as const;
export type StorageRoutingFamily = typeof storageRoutingFamilies[number];
export type StorageDestination = { id: string; label: string; kind: "cloudflare" | "collector" | "log"; online: boolean | null };
export type StorageRule = { enabled: boolean; mode: "failover" | "mirror"; destinations: string[] };
export type StorageRules = Record<StorageRoutingFamily, StorageRule>;
export type StorageRoutingDraft = { revision: string | null; rules: StorageRules };
const revisionPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const destinationPattern = /^(?:cf:d1|cf:r2|(?:collector|log):[A-Za-z0-9_-]{1,128})$/;
const own = (v: object, key: string) => Object.prototype.hasOwnProperty.call(v, key);
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
export function defaultStorageRoutingDraft(): StorageRoutingDraft {
  const empty = (): StorageRule => ({ enabled: false, mode: "failover", destinations: [] });
  return { revision: null, rules: { ping: empty(), graph: empty(), monitoring: empty(), btrc: empty() } };
}
export function destinationAllowed(family: StorageRoutingFamily, destination: StorageDestination) {
  return destination.kind !== "log" || family === "monitoring" || family === "btrc";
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
    {id:"cf:r2",label:"Cloudflare R2 (dedicated history binding required)",kind:"cloudflare",online:null},
    ...hosts.results.map(h => ({id:"collector:"+h.id,label:h.name,kind:"collector" as const,online:h.online===1})),
    ...logs.results.map(h => ({id:"log:"+h.id,label:h.server_name,kind:"log" as const,online:h.online===1})),
  ];
  return catalog.filter(d => destinationPattern.test(d.id));
}
function key(tenant: string) { return "storage.history-routing-draft.v1."+tenant; }
export async function readStorageRoutingDraft(env: AuthEnv, tenant: string) {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key(tenant)).first<{value:string|null}>();
  if (!row) return {raw:null,draft:defaultStorageRoutingDraft()};
  if (typeof row.value !== "string" || row.value.length > 16384) throw new Error("Stored storage draft is invalid");
  const parsed: unknown = JSON.parse(row.value);
  if (!object(parsed) || Object.keys(parsed).length !== 3 || parsed.version !== 1 ||
      typeof parsed.revision !== "string" || !revisionPattern.test(parsed.revision)) throw new Error("Stored storage draft is invalid");
  return {raw:row.value,draft:{revision:parsed.revision,rules:parseStorageRoutingRules(parsed.rules)}};
}
export async function loadStorageRoutingDraft(env: AuthEnv) {
  const tenant = await installationTenant(env);
  const [saved, destinations] = await Promise.all([readStorageRoutingDraft(env,tenant),readStorageRoutingCatalog(env,tenant)]);
  return {draft:saved.draft,destinations,applied:false as const};
}
export async function parseStorageRoutingRequest(request: Request): Promise<Record<string,unknown>> {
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
      if (size>16384) { await reader.cancel(); throw new Error("Payload too large"); }
      raw += decoder.decode(chunk.value,{stream:true});
    }
    raw += decoder.decode();
  } finally { reader.releaseLock(); }
  const body: unknown = JSON.parse(raw);
  if (!object(body) || Object.keys(body).length!==2 || !own(body,"revision") || !own(body,"rules") ||
      (body.revision!==null && (typeof body.revision!=="string" || !revisionPattern.test(body.revision)))) throw new Error("Invalid draft request");
  return body;
}
export async function saveStorageRoutingDraft(env: AuthEnv, staffId: number, input: Record<string,unknown>) {
  const tenant = await installationTenant(env);
  const [saved,catalog] = await Promise.all([readStorageRoutingDraft(env,tenant),readStorageRoutingCatalog(env,tenant)]);
  if (saved.draft.revision !== input.revision) return {success:false as const,conflict:true as const};
  const rules = parseStorageRoutingRules(input.rules,catalog);
  const revision = crypto.randomUUID();
  const value = JSON.stringify({version:1,revision,rules});
  const setting = key(tenant);
  const [write] = await env.DB.batch([
    env.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE (SELECT value FROM settings WHERE key=?) IS ? ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP")
      .bind(setting,value,setting,saved.raw),
    env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'storage.routing.draft.save','storage','routing_draft',?,? WHERE changes()=1")
      .bind(staffId,tenant,JSON.stringify({tenant_id:tenant,revision,rules,applied:false})),
  ]);
  if (!write.success || write.meta.changes !== 1) return {success:false as const,conflict:true as const};
  return {success:true as const,draft:{revision,rules},applied:false as const};
}
