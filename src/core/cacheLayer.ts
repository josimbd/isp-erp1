import {installationTenant} from "../../app/lib/installation-identity.server"
import type {PaymentPolicyEnv} from "../../app/lib/payment-tenant-policy.server"
import {createEventBus, report, failure} from "./eventBus"

const fields = {
  presence:["online","offline","total","unknown","available"],
  network:["olts","routers","switches","onlineSwitches","offlineSwitches","pops","online","offline","onlineOlts",
    "offlineOlts","onlineRouters","offlineRouters","onlineLinks","offlineLinks","total"],
  optical:["sampled","weak"],
  packageMetadata:["total","active"],
  settingsMetadata:["total","active"],
  menuMetadata:["publishedRevision"],
}
type Name = keyof typeof fields
// No generic request cache. Reject IDs, strings, arbitrary metadata, partial
// or unavailable results on both sides of the KV boundary.
export function countersOnly(name:Name,value:unknown){
  const rows=Array.isArray(value)?value:[value]
  if(Array.isArray(value)||!Object.hasOwn(fields,name))return false
  return rows.every(row=>row && typeof row==="object" && !Array.isArray(row)
    && fields[name].every(k=>Object.hasOwn(row,k))
    && Object.entries(row).every(([key,n])=>fields[name].includes(key) &&
      (key==="available"?n===true:typeof n==="number"&&Number.isSafeInteger(n)&&n>=0)))
}

export function summaryRevisionStatement(db:D1Database,tenant:string,revision:string,fence?:{eventKey:string;revision:string}) {
  if(fence)return db.prepare(`INSERT INTO erp_reliability_state(tenant_id,kind,event_key,revision)
    SELECT ?,'summary','dashboard',? WHERE EXISTS(SELECT 1 FROM erp_reliability_state WHERE tenant_id=? AND kind='summary' AND event_key=? AND revision=?)
    ON CONFLICT(tenant_id,kind,event_key) DO UPDATE SET revision=excluded.revision`).bind(tenant,revision,tenant,fence.eventKey,fence.revision)
  return db.prepare(`INSERT INTO erp_reliability_state(tenant_id,kind,event_key,revision)
    VALUES(?,'summary','dashboard',?) ON CONFLICT(tenant_id,kind,event_key)
    DO UPDATE SET revision=excluded.revision`).bind(tenant,revision)
}
export async function invalidateSummary(db:D1Database,tenant:string) {
  await summaryRevisionStatement(db,tenant,crypto.randomUUID()).run()
}

export function summaryEvents(db:D1Database,tenant:string){
  const bus=createEventBus(tenant)
  bus.on("OLT_TELEMETRY_UPDATED","UI_PORTAL",()=>invalidateSummary(db,tenant))
  bus.on("CLIENT_UPDATED","UI_PORTAL",()=>invalidateSummary(db,tenant))
  bus.on("CLIENT_CREATED","UI_PORTAL",()=>invalidateSummary(db,tenant))
  bus.on("BILL_PAID","UI_PORTAL",()=>invalidateSummary(db,tenant))
  bus.on("PPPOE_EXPIRED","UI_PORTAL",()=>invalidateSummary(db,tenant))
  bus.on("SETTINGS_SAVED","UI_PORTAL",()=>invalidateSummary(db,tenant))
  bus.on("PACKAGE_UPDATED","UI_PORTAL",()=>invalidateSummary(db,tenant))
  bus.on("MENU_PUBLISHED","UI_PORTAL",()=>invalidateSummary(db,tenant))
  return bus
}

/** No actor or payload is stored in a shared cache-generation event. The
 * verified installation and committed mutation own the call. A failed
 * invalidation never makes the client repeat a successful mutation. */
export async function committedSummaryChange(env:PaymentPolicyEnv,event:"CLIENT_CREATED"|"CLIENT_UPDATED"|"SETTINGS_SAVED"|"PACKAGE_UPDATED"|"MENU_PUBLISHED"){
  try{
    const tenant=await installationTenant(env)
    const bus=summaryEvents(env.DB,tenant)
    if(event==="CLIENT_CREATED")await bus.publish(tenant,event,{phase:"record_committed"})
    else await bus.publish(tenant,event,{})
  }catch{report(failure("UI_PORTAL"))}
}

/** Check raw assignments as well as the read view; partial/stale schema fails closed. */
export async function unrestrictedDashboardScope(db:D1Database,actor:{staffId:number;role:string}){
  if(!["admin","super_admin"].includes(actor.role))return false
  try{return !await db.prepare(`SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?
    UNION ALL SELECT 1 FROM staff_branch_scopes WHERE staff_id=?
    UNION ALL SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=? LIMIT 1`)
    .bind(actor.staffId,actor.staffId,actor.staffId).first()}catch{return false}
}

export async function dashboardCounters(env:PaymentPolicyEnv & {CACHE?:KVNamespace},unrestricted:boolean,actor?:{staffId:number;role:string}){
  const live=<T>(_name:Name,query:()=>Promise<T>)=>query()
  // Branch/POP assignments may change between requests. Never share a cache
  // entry with scoped staff. The loader enforces each read permission first.
  if(!unrestricted||!actor||!await unrestrictedDashboardScope(env.DB,actor)||!env.CACHE||!env.PAYMENT_POLICY_MODE)return live
  const kv=env.CACHE
  let prefix:string
  try{
    const tenant=await installationTenant(env)
    const state=await env.DB.prepare(`SELECT revision FROM erp_reliability_state
      WHERE tenant_id=? AND kind='summary' AND event_key='dashboard'`).bind(tenant).first<{revision:string}>()
    prefix="erp:counters:v2:"+encodeURIComponent(tenant)+":"+(state?.revision??"initial")+":"
  }catch{return live}
  // A strong D1 generation read fences eventual consistency and a concurrent
  // stale fill. Old generations expire naturally without a KV list operation.
  return async function read<T>(name:Name,query:()=>Promise<T>):Promise<T>{
    const key=prefix+name
    const now=Date.now()
    try{
      const entry=await kv.get<{stored:number,value:T}>(key,"json")
      if(entry&&Number.isSafeInteger(entry.stored)&&now>=entry.stored&&now-entry.stored<45_000
          &&countersOnly(name,entry.value))return entry.value
    }catch{/* KV outages always go to the live aggregate. */}
    const value=await query()
    if(countersOnly(name,value))try{
      await kv.put(key,JSON.stringify({stored:now,value}),{expirationTtl:60})
    }catch{/* A failed cache fill does not affect the authoritative result. */}
    return value
  }
}
