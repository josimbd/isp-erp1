import {installationTenant} from "../../app/lib/installation-identity.server"
import type {PaymentPolicyEnv} from "../../app/lib/payment-tenant-policy.server"

function canonical(value:unknown):string{
  if(Array.isArray(value))return "["+value.map(canonical).join(",")+"]"
  if(value && typeof value==="object")return "{"+Object.keys(value).sort().map(k=>
    JSON.stringify(k)+":"+canonical((value as Record<string,unknown>)[k])).join(",")+"}"
  return JSON.stringify(value)
}

async function digest(value:unknown){
  const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonical(value)))
  return [...new Uint8Array(bytes)].map(n=>n.toString(16).padStart(2,"0")).join("")
}

type Receipt={success:true;receipt_id:string;message:string;receipt_ids?:string[];unmatched?:boolean;
    applied?:number;advance?:number;remaining?:number|null;due?:number}
const reply=(body:unknown,status:number)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store"}})

// Call only after the current actor, customer scope, payment permissions and
// receiver have been checked. Never persist a provider verification or balance.
export async function paymentReceipt(env:PaymentPolicyEnv,staff:number,customer:number|null,
    requestKey:string,input:Record<string,unknown>){
  if(!/^[a-zA-Z0-9:_./-]{1,128}$/.test(requestKey))throw reply({success:false,error:"Invalid event key"},400)
  const tenant=await installationTenant(env)
  const key=await digest(["collection",requestKey])
  const signature=await digest([staff,customer,input])
  async function replay(){
    const prior=await env.DB.prepare(`SELECT revision,data FROM erp_reliability_state
      WHERE tenant_id=? AND kind='receipt' AND event_key=?`).bind(tenant,key).first<{revision:string,data:string}>()
    if(!prior)return null
    if(prior.revision!==signature)return reply({success:false,error:"Payment event already belongs to another submission"},409)
    return reply(JSON.parse(prior.data),201)
  }
  // The receipt and the financial statements use one atomic D1 batch. A
  // simultaneous replay loses the unique insert and rolls its entire batch back.
  function stamp(body:Receipt){
    return env.DB.prepare(`INSERT INTO erp_reliability_state(tenant_id,kind,event_key,revision,data)
      VALUES(?,'receipt',?,?,?)`).bind(tenant,key,signature,JSON.stringify(body))
  }
  return {replay,stamp}
}

// Always consult the authoritative ledger. No wallet value is stored or replayed.
export async function walletReplay(db:D1Database,tenant:string,wallet:number,reference:string,
    actor:number,kind:string,amount:number){
  const row=await db.prepare(`SELECT e.delta_minor,e.kind,e.actor_id FROM reseller_wallet_entries e
    JOIN reseller_wallets w ON w.id=e.wallet_id WHERE w.tenant_id=? AND w.id=? AND w.enabled=1 AND e.ref=?`)
    .bind(tenant,wallet,"operator:"+reference).first<{delta_minor:number,kind:string,actor_id:number}>()
  if(!row)return null
  return row.actor_id===actor&&row.kind===kind&&row.delta_minor===amount
}
