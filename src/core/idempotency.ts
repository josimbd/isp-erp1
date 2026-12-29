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

/** Client-create receipt deliberately stores only row identity and completion
 * state. Raw onboarding details, document bytes and credentials are never
 * persisted here. The primary insert and receipt must use the same D1 batch. */
export async function customerCreationReceipt(env:PaymentPolicyEnv,staff:number,requestKey:string,input:unknown){
  if(!/^[a-zA-Z0-9:_./-]{1,128}$/.test(requestKey))throw reply({success:false,error:"Invalid customer submission key"},400)
  const tenant=await installationTenant(env)
  const key=await digest(["customer-create",requestKey])
  // Including the opaque request key prevents comparing predictable field hashes.
  const signature=await digest([requestKey,staff,input])
  const where="tenant_id=? AND kind='receipt' AND event_key=?"
  async function replay(){
    const row=await env.DB.prepare("SELECT revision,data FROM erp_reliability_state WHERE "+where)
      .bind(tenant,key).first<{revision:string;data:string}>()
    if(!row)return null
    if(row.revision!==signature)throw reply({success:false,error:"Customer submission key already used"},409)
    const saved=JSON.parse(row.data) as {customer_id:number;completed:boolean|number}
    if(!Number.isSafeInteger(saved.customer_id)||saved.customer_id<1)throw reply({success:false,error:"Customer receipt unavailable"},503)
    return {customerId:saved.customer_id,completed:saved.completed===true||saved.completed===1}
  }
  // WITHOUT ROWID receipt table preserves last_insert_rowid() for existing
  // customer extension writes. WHERE changes() ties it to the preceding insert.
  function stamp(){
    return env.DB.prepare("INSERT INTO erp_reliability_state(tenant_id,kind,event_key,revision,data) SELECT ?,'receipt',?,?,json_object('customer_id',last_insert_rowid(),'completed',0) WHERE changes()=1")
      .bind(tenant,key,signature)
  }
  async function complete(customerId:number){
    await env.DB.prepare("UPDATE erp_reliability_state SET data=json_set(data,'$.completed',1) WHERE "+where+" AND revision=? AND json_extract(data,'$.customer_id')=?")
      .bind(tenant,key,signature,customerId).run()
  }
  // Appended last in the same create batch: the receipt refers to the new
  // customer even after earlier extension inserts alter the SQLite rowid.
  function leftHistory(){
    return env.DB.prepare(`INSERT INTO customer_left_history(customer_id,left_at) VALUES(
      (SELECT c.id FROM erp_reliability_state r JOIN customers c ON c.id=json_extract(r.data,'$.customer_id')
       WHERE r.tenant_id=? AND r.kind='receipt' AND r.event_key=? AND r.revision=?
       AND json_extract(r.data,'$.completed')=0 AND c.archived_at IS NULL
       AND c.status='left' AND c.billing_status='left'),datetime('now'))`).bind(tenant,key,signature)
  }
  return {replay,stamp,complete,leftHistory}
}

/** Hash validated upload content, not its filename alone; bound unknown
 * uploaded fields so an idempotency lookup is never an unbounded allocation. */
export async function customerFormSignature(form:FormData){
  const entries:unknown[]=[]
  let total=0
  for(const [name,value] of form.entries()){
    if(name==="request_id")continue
    if(typeof value==="string")entries.push([name,value])
    else{
      total+=value.size
      if(value.size>5*1024*1024||total>22*1024*1024)throw reply({success:false,error:"Invalid customer submission attachments"},400)
      const hash=await crypto.subtle.digest("SHA-256",await value.arrayBuffer())
      entries.push([name,value.type,value.size,Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join("")])
    }
  }
  return entries
}

/** Existing durable receipt namespace, used before an external PPPoE mutation.
 * Exact-key retry never enters the transport. If an outcome was lost, the
 * claim remains unknown and the operator must verify state, not auto-replay. */
export async function connectionActionReceipt(db:D1Database,tenant:string,staff:number,customer:number,desired:"on"|"off",version:number,requestKey:string|null,work:()=>Promise<Response>){
  if(requestKey!==null&&!/^[a-zA-Z0-9:_./-]{1,128}$/.test(requestKey))return reply({success:false,error:"Invalid connection operation key"},400)
  const key=await digest(requestKey===null?["connection-legacy",staff,customer,desired,version]:["connection",requestKey])
  const signature=await digest([staff,customer,desired,version])
  const where="tenant_id=? AND kind='receipt' AND event_key=?"
  const values=[tenant,key]
  const claim=await db.prepare("INSERT OR IGNORE INTO erp_reliability_state(tenant_id,kind,event_key,revision,data) VALUES(?,'receipt',?,?,?)")
    .bind(...values,signature,JSON.stringify({state:"claimed"})).run()
  if(claim.meta.changes!==1){
    const prior=await db.prepare("SELECT revision,data FROM erp_reliability_state WHERE "+where).bind(...values).first<{revision:string;data:string}>()
    if(!prior||prior.revision!==signature)return reply({success:false,error:"Connection operation key conflict. Refresh before retrying."},409)
    const saved=JSON.parse(prior.data) as {state:string;version:number}
    if(saved.state!=="confirmed")return reply({success:false,error:"Previous connection operation is unconfirmed. Refresh and verify before a new request."},409)
    const current=await db.prepare("SELECT version,desired_state,sync_state FROM customer_connection_control WHERE customer_id=?").bind(customer)
      .first<{version:number;desired_state:string;sync_state:string}>()
    if(!current||current.version!==saved.version||current.desired_state!==desired||!["pending","synced","failed"].includes(current.sync_state))
      return reply({success:false,error:"Connection state changed. Refresh before retrying."},409)
    return reply({success:true,replayed:true,desired_state:desired,version:current.version,sync_state:current.sync_state},200)
  }
  const response=await work()
  if(response.ok){
    const result=await response.clone().json<{success?:boolean;version?:number}>().catch(()=>null)
    if(result?.success===true&&Number.isSafeInteger(result.version)){
      // A failed receipt write after a real mutation must not become a
      // retryable transport failure; 'claimed' safely blocks exact replays.
      await Promise.resolve().then(()=>db.prepare("UPDATE erp_reliability_state SET data=? WHERE "+where+" AND revision=?")
        .bind(JSON.stringify({state:"confirmed",version:result.version}),...values,signature).run()).catch(()=>{})
    }
  }
  return response
}
