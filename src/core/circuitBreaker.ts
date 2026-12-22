export type Device = "router"|"olt"
const coolDown = 60_000
type Gate = {failures:number, expires_ms:number, revision:string}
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
    ok:boolean,lease:string|null=null,now=Date.now()) {
  const keys=[tenant,kind,String(id)]
  if(ok){
    await db.prepare(`UPDATE erp_reliability_state SET failures=0,expires_ms=0,revision=?
      WHERE tenant_id=? AND kind=? AND event_key=? AND failures>0
      AND (failures<3 OR ? IS NULL OR revision=?)`)
      .bind(crypto.randomUUID(),...keys,lease,lease).run()
    return
  }
  await db.prepare(`INSERT INTO erp_reliability_state(tenant_id,kind,event_key,revision,failures)
    VALUES(?,?,?,?,1) ON CONFLICT(tenant_id,kind,event_key) DO UPDATE SET
    failures=min(3,failures+1),revision=excluded.revision,
    expires_ms=CASE WHEN failures>=2 THEN ? ELSE 0 END
    WHERE failures<3 OR ? IS NULL OR revision=?`)
    .bind(...keys,crypto.randomUUID(),now+coolDown,lease,lease).run()
}

export async function guardedPoll<T>(db:D1Database,tenant:string,id:number,
    read:(signal:AbortSignal)=>Promise<T>,parent?:AbortSignal,preview=false,timeout=12_000):Promise<T>{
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
  let result:T
  try{
    const {signal}=controller
    parent?.throwIfAborted()
    result=await Promise.race([read(signal),new Promise<never>((_,reject)=>
      signal.addEventListener("abort",()=>reject(Error("Device poll timed out")),{once:true}))])
  }catch(error){
    if(!preview&&!parent?.aborted)await recordPoll(db,tenant,"router",id,false,lease)
    throw error
  }finally{
    clearTimeout(timer)
    parent?.removeEventListener("abort",abort)
  }
  if(!preview)await recordPoll(db,tenant,"router",id,result!=null,lease)
  return result
}

export async function openCircuits(db:D1Database,tenant:string){
  const rows=await db.prepare(`SELECT kind,event_key,expires_ms FROM erp_reliability_state
    WHERE tenant_id=? AND kind IN ('router','olt') AND failures=3 AND expires_ms>? ORDER BY expires_ms DESC LIMIT 50`)
    .bind(tenant,Date.now()).all<{kind:Device,event_key:string,expires_ms:number}>()
  return rows.results.map(row=>({tag:"[CIRCUIT_OPEN]",device:row.kind,id:row.event_key,until:new Date(row.expires_ms).toISOString()}))
}
