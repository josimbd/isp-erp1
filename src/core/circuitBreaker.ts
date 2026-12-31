import {createEventBus,report,failure,type Events} from "./eventBus"
export type Device = "router"|"olt"
const coolDown = 60_000
type Gate = {failures:number, expires_ms:number, revision:string}
type PollFence = {sql:string;args:(string|number|null)[]}
export class CircuitOpen extends Error {
  constructor() { super("[CIRCUIT_OPEN]") }
}

// Only authenticated reads reach this guard. D1 arbitrates the single recovery
// probe across isolates. Do not put any command, credential or device address here.
export async function enterPoll(db:D1Database,tenant:string,kind:Device,id:string|number,now=Date.now()) {
  const keys=[tenant,kind,String(id)]
  const row=await db.prepare("SELECT failures,expires_ms,revision FROM erp_reliability_state WHERE tenant_id=? AND kind=? AND event_key=?")
    .bind(...keys).first<Gate>()
  if(!row || row.failures<3)return ""
  if(row.expires_ms>now)throw new CircuitOpen()
  const lease=crypto.randomUUID()
  const claim=await db.prepare(`UPDATE erp_reliability_state SET expires_ms=?,revision=?
    WHERE tenant_id=? AND kind=? AND event_key=? AND revision=? AND failures=3 AND expires_ms<=?`)
    .bind(now+coolDown,lease,...keys,row.revision,now).run()
  if(claim.meta.changes!==1)throw new CircuitOpen()
  return lease
}

// A response from a previous attempt cannot close a newer open circuit.
// A collector ACK has already been checked against its own server-issued lease.
export async function recordPoll(db:D1Database,tenant:string,kind:Device,id:string|number,
    ok:boolean,lease:string|null=null,now=Date.now(),fence?:PollFence) {
  const keys=[tenant,kind,String(id)]
  if(ok){
    await db.prepare(`UPDATE erp_reliability_state SET failures=0,expires_ms=0,revision=?
      WHERE tenant_id=? AND kind=? AND event_key=? AND failures>0
      AND (failures<3 OR ? IS NULL OR revision=?) ${fence?"AND ("+fence.sql+")":""}`)
      .bind(crypto.randomUUID(),...keys,lease,lease,...(fence?.args??[])).run()
    return
  }
  const previous=await db.prepare("SELECT failures FROM erp_reliability_state WHERE tenant_id=? AND kind=? AND event_key=?").bind(...keys).first<{failures:number}>()
  const recorded=await db.prepare(`INSERT INTO erp_reliability_state(tenant_id,kind,event_key,revision,failures)
    ${fence?"SELECT ?,?,?,?,1 WHERE ("+fence.sql+")":"VALUES(?,?,?,?,1)"} ON CONFLICT(tenant_id,kind,event_key) DO UPDATE SET
    failures=min(3,failures+1),revision=excluded.revision,
    expires_ms=CASE WHEN failures>=2 THEN ? ELSE 0 END
    WHERE failures<3 OR ? IS NULL OR revision=? RETURNING failures`)
    .bind(...keys,crypto.randomUUID(),...(fence?.args??[]),now+coolDown,lease,lease).first<{failures:number}>()
  if(recorded?.failures===3&&(previous?.failures??0)<3)await circuitAlert(db,tenant,kind==="router"?"MIKROTIK_API":"OLT_SNMP")
}

export async function guardedPoll<T>(db:D1Database,tenant:string,id:number,
    read:(signal:AbortSignal)=>Promise<T>,parent?:AbortSignal,preview=false,timeout=12_000,fence?:PollFence & {isCurrent:()=>Promise<boolean>}):Promise<T>{
  parent?.throwIfAborted()
  // A manual live preview is read-only. It may consult the breaker but must
  // neither write a health observation nor acquire a collector lease.
  if(preview){
    const open=await db.prepare("SELECT expires_ms FROM erp_reliability_state WHERE tenant_id=? AND kind='router' AND event_key=? AND failures=3")
      .bind(tenant,String(id)).first<{expires_ms:number}>()
    if(open&&open.expires_ms>Date.now())throw new CircuitOpen()
  }
  const lease=preview?"":await enterPoll(db,tenant,"router",id)
  const controller=new AbortController()
  const abort=()=>controller.abort()
  parent?.addEventListener("abort",abort,{once:true})
  const timer=setTimeout(abort,timeout)
  const {signal}=controller
  let rejectAbort:()=>void=()=>{}
  let result:T
  try{
    // Subscribe before invoking an adapter: synchronous cancellation must not be lost.
    const deadline=new Promise<never>((_,reject)=>{
      rejectAbort=()=>reject(Error("Device poll timed out"))
      signal.addEventListener("abort",rejectAbort,{once:true})
      if(signal.aborted)rejectAbort()
    })
    if(parent?.aborted)abort()
    const work=Promise.resolve().then(()=>{signal.throwIfAborted();return read(signal)})
    result=await Promise.race([deadline,work])
    signal.throwIfAborted()
  }catch(error){
    if(!preview&&!parent?.aborted&&(!fence||await fence.isCurrent()))await recordPoll(db,tenant,"router",id,false,lease,undefined,fence)
    throw error
  }finally{
    clearTimeout(timer)
    signal.removeEventListener("abort",rejectAbort)
    parent?.removeEventListener("abort",abort)
  }
  if(fence&&!await fence.isCurrent())throw Error("Device poll configuration changed")
  parent?.throwIfAborted()
  if(!preview)await recordPoll(db,tenant,"router",id,result!=null,lease,undefined,fence)
  return result
}

async function circuitAlert(db:D1Database,tenant:string,module:Events["CIRCUIT_OPEN"]["module"]){
  const bus=createEventBus(tenant)
  bus.on("CIRCUIT_OPEN","UI_PORTAL",async event=>{
    report(failure(event.module))
    // Existing operational log, sanitized and bounded to module + timestamp.
    // Alert failure must not change the transport outcome.
    const category="reliability-circuit:"+tenant+":"+event.module
    await db.prepare("INSERT INTO system_logs(level,category,message) SELECT 'warning',?,'Circuit opened; inspect module health' WHERE NOT EXISTS(SELECT 1 FROM system_logs WHERE category=? AND created_at>=datetime('now',?))")
      .bind(category,category,"-"+Math.ceil(coolDown/1000)+" seconds").run()
  })
  await bus.publish(tenant,"CIRCUIT_OPEN",{module})
}
export async function openCircuits(db:D1Database,tenant:string){
  const rows=await db.prepare(`SELECT kind,event_key,expires_ms FROM erp_reliability_state
    WHERE tenant_id=? AND kind IN ('router','olt') AND failures=3 AND expires_ms>? ORDER BY expires_ms DESC LIMIT 50`)
    .bind(tenant,Date.now()).all<{kind:Device,event_key:string,expires_ms:number}>()
  // SMS is surfaced through sanitized historical alerts only; an OFF or
  // reconfigured gateway must never appear as an active open circuit.
  return rows.results.map(row=>({tag:"[CIRCUIT_OPEN]",device:row.kind,id:row.event_key,until:new Date(row.expires_ms).toISOString()}))
}

// The reliability table's CHECK does not admit SMS. Use an isolated existing
// settings PK namespace, bound to the verified tenant and exact saved profile
// revision. Never place recipients, responses, credentials or URLs here.
const smsPrefix=(tenant:string)=>"erp.reliability.sms.v1:"+tenant+":"
type SmsGate={failures:number;until:number;epoch:string}
type SmsPermit={key:string;epoch:string;probe:boolean}
const randomEpoch=()=>crypto.randomUUID()
function parseSmsGate(raw:string):SmsGate{
  const v:unknown=JSON.parse(raw)
  if(!v||typeof v!=="object")throw Error("SMS circuit unavailable")
  const g=v as SmsGate
  if(!Number.isInteger(g.failures)||g.failures<0||g.failures>3||!Number.isSafeInteger(g.until)||g.until<0||
      !/^[a-f0-9-]{36}$/i.test(g.epoch)||(g.failures<3&&g.until!==0))throw Error("SMS circuit unavailable")
  return g
}
async function smsKey(tenant:string,profileRevision:string){
  if(!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(tenant)||!/^[a-f0-9]{64}$/.test(profileRevision))throw Error("SMS profile unavailable")
  return smsPrefix(tenant)+profileRevision
}
async function smsGate(db:D1Database,key:string){
  return (await db.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<{value:string}>())?.value??null
}
export async function enterSmsCircuit(db:D1Database,tenant:string,profileRevision:string,now=Date.now()):Promise<SmsPermit>{
  const key=await smsKey(tenant,profileRevision)
  for(let tries=0;tries<4;tries++){
    let raw=await smsGate(db,key)
    if(raw===null){
      const initial:SmsGate={failures:0,until:0,epoch:randomEpoch()}
      await db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)").bind(key,JSON.stringify(initial)).run()
      raw=await smsGate(db,key)
      if(raw===null)throw Error("SMS circuit unavailable")
    }
    const state=parseSmsGate(raw)
    if(state.failures<3)return {key,epoch:state.epoch,probe:false}
    if(state.until>now)throw new CircuitOpen()
    const epoch=randomEpoch()
    // Exactly one half-open reservation, even between Worker instances.
    const result=await db.prepare("UPDATE settings SET value=? WHERE key=? AND value=?")
      .bind(JSON.stringify({failures:3,until:now+coolDown,epoch}),key,raw).run()
    if(result.meta.changes===1)return {key,epoch,probe:true}
  }
  throw new CircuitOpen()
}

export async function recordSmsCircuit(db:D1Database,tenant:string,permit:SmsPermit,healthy:boolean,now=Date.now()){
  if(!permit.key.startsWith(smsPrefix(tenant)))throw Error("SMS circuit scope mismatch")
  for(let tries=0;tries<4;tries++){
    const raw=await smsGate(db,permit.key)
    if(raw===null)return
    const state=parseSmsGate(raw)
    // Late completions cannot close a circuit opened by newer failures.
    if(state.epoch!==permit.epoch||(state.failures===3&&!permit.probe))return
    const failures=healthy?0:Math.min(3,state.failures+1)
    const next:SmsGate={failures,until:failures===3?now+coolDown:0,epoch:failures===3||permit.probe?randomEpoch():state.epoch}
    if(healthy&&state.failures===0)return
    const result=await db.prepare("UPDATE settings SET value=? WHERE key=? AND value=?")
      .bind(JSON.stringify(next),permit.key,raw).run()
    if(result.meta.changes!==1)continue
    if(failures===3&&state.failures<3)await circuitAlert(db,tenant,"SMS_SWITCH")
    return
  }
  // No blind retry of the gateway. A later new delivery can inspect the state.
  throw Error("SMS circuit changed")
}
