import {installationTenant} from "../../app/lib/installation-identity.server"
import type {PaymentPolicyEnv} from "../../app/lib/payment-tenant-policy.server"
import {createEventBus} from "./eventBus"

const fields = {
  presence:["online","offline","total","unknown","available"],
  network:["olts","routers","switches","onlineSwitches","offlineSwitches","pops","online","offline","onlineOlts",
    "offlineOlts","onlineRouters","offlineRouters","onlineLinks","offlineLinks","total"],
  optical:["sampled","weak"],
  monthly:["month","billed","collected","due"],
}
type Name = keyof typeof fields
// No generic request cache. Reject IDs, strings, arbitrary metadata, partial
// or unavailable results on both sides of the KV boundary.
export function countersOnly(name:Name,value:unknown){
  const rows=Array.isArray(value)?value:[value]
  if((name==="monthly")!==Array.isArray(value)||rows.length>120||!Object.hasOwn(fields,name))return false
  return rows.every(row=>row && typeof row==="object" && !Array.isArray(row)
    && fields[name].every(k=>Object.hasOwn(row,k))
    && Object.entries(row).every(([key,n])=>fields[name].includes(key) &&
      (key==="month"?typeof n==="string"&&/^\d{4}-\d{2}$/.test(n):
       key==="available"?n===true:n===null||typeof n==="number"&&Number.isFinite(n))))
}

export async function invalidateSummary(db:D1Database,tenant:string) {
  await db.prepare(`INSERT INTO erp_reliability_state(tenant_id,kind,event_key,revision)
    VALUES(?,'summary','dashboard',?) ON CONFLICT(tenant_id,kind,event_key)
    DO UPDATE SET revision=excluded.revision`).bind(tenant,crypto.randomUUID()).run()
}

export function summaryEvents(db:D1Database,tenant:string){
  const bus=createEventBus(tenant)
  bus.on("OLT_TELEMETRY_UPDATED","UI_PORTAL",()=>invalidateSummary(db,tenant))
  return bus
}

export async function dashboardCounters(env:PaymentPolicyEnv & {CACHE?:KVNamespace},unrestricted:boolean){
  const live=<T>(_name:Name,query:()=>Promise<T>)=>query()
  // Branch/POP assignments may change between requests. Never share a cache
  // entry with scoped staff. The loader enforces each read permission first.
  if(!unrestricted||!env.CACHE||!env.PAYMENT_POLICY_MODE)return live
  const kv=env.CACHE
  let prefix:string
  try{
    const tenant=await installationTenant(env)
    const state=await env.DB.prepare(`SELECT revision FROM erp_reliability_state
      WHERE tenant_id=? AND kind='summary' AND event_key='dashboard'`).bind(tenant).first<{revision:string}>()
    prefix="erp:counters:v1:"+encodeURIComponent(tenant)+":"+(state?.revision??"initial")+":"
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
