import type {Events} from "./eventBus"

type Payment = Events["BILLING_PAYMENT_SUCCESS"]
type Task = "receipt_sms" | "renewal"
type Failure = "temporary" | "failed" | "review"
export class DeliveryIssue extends Error {
  constructor(readonly disposition:Failure){super("Delivery "+disposition)}
}

// A lost reply can also mean that delivery already occurred.
export function smsFailure(error?:string):Failure {
  if(error==="[CIRCUIT_OPEN]"||/^(?:Gateway )?HTTP 429$/.test(error||""))return "temporary"
  if(/^(?:(?:Gateway )?HTTP 4(?!08)\d\d|Gateway rejected message|Customer phone missing|SMS gateway not configured|Invalid SMS recipient or message)$/.test(error||""))return "failed"
  return "review"
}

// One D1 batch commits the verified checkpoint and both jobs atomically.
export function receiptJobs(db:D1Database,tenant:string,p:Payment){
  return db.prepare(`INSERT INTO failed_jobs(tenant_id,job_id,kind,payment_id,customer_id,invoice_id,status,due_ms,ticket)
    SELECT ?,kind||':'||?,kind,?,?,?,'queued',?,? FROM
      (SELECT 'receipt_sms' kind UNION ALL SELECT 'renewal') WHERE changes()=1`)
    .bind(tenant,String(p.paymentId),p.paymentId,p.customerId,p.invoiceId,Date.now(),crypto.randomUUID())
}

export async function dueReceipts(db:D1Database,tenant:string,now=Date.now()){
  // A terminated worker cannot prove it did not submit the SMS.
  await db.prepare(`UPDATE failed_jobs SET status=CASE WHEN kind='renewal' AND attempts<4 THEN 'queued'
      WHEN kind='renewal' THEN 'failed' ELSE 'review' END,last_error='lease_expired',ticket=lower(hex(randomblob(16)))
    WHERE tenant_id=? AND status='running' AND kind IN ('receipt_sms','renewal') AND due_ms<=?`)
    .bind(tenant,now).run()
  return (await db.prepare(`SELECT DISTINCT payment_id AS paymentId,customer_id AS customerId,invoice_id AS invoiceId
    FROM failed_jobs WHERE tenant_id=? AND kind IN ('receipt_sms','renewal') AND status='queued' AND due_ms<=?
    ORDER BY due_ms LIMIT 25`).bind(tenant,now).all<Payment>()).results
}

export async function runJob(db:D1Database,tenant:string,kind:Task,p:Payment,
    work:(attempt:number,manual:boolean)=>Promise<void>,now=Date.now()){
  const id=kind+":"+p.paymentId,ticket=crypto.randomUUID()
  const claim=await db.prepare(`UPDATE failed_jobs SET status='running',attempts=attempts+1,ticket=?,due_ms=?
    WHERE tenant_id=? AND job_id=? AND kind=? AND payment_id=? AND customer_id=? AND invoice_id=?
      AND status='queued' AND due_ms<=? AND attempts<4 RETURNING attempts,requested_by`)
    .bind(ticket,now+300_000,tenant,id,kind,p.paymentId,p.customerId,p.invoiceId,now).first<{attempts:number,requested_by:number|null}>()
  if(!claim)return
  let status="done",due=now,issue:string|null=null
  try{
    await work(claim.attempts,claim.requested_by!==null)
  }catch(error){
    const result=error instanceof DeliveryIssue?error.disposition:kind==="renewal"?"temporary":"review"
    if(result==="temporary"&&claim.attempts<4){
      status="queued"
      due=now+300_000*2**(claim.attempts-1)
    }else status=result==="review"?"review":"failed"
    issue=result==="review"?"verify_delivery":kind==="renewal"?"renewal_unconfirmed":"sms_rejected"
  }
  await db.prepare(`UPDATE failed_jobs SET status=?,due_ms=?,last_error=?
    WHERE tenant_id=? AND job_id=? AND status='running' AND ticket=?`)
    .bind(status,due,issue,tenant,id,ticket).run()
  if(issue)throw Error(issue) // The event bus records only a module tag and timestamp.
}

// Monthly SMS already has a durable queue, a stable provider key and 1/6/24h
// backoff. Record outcomes without creating a competing dispatcher.
export function invoiceOutcome(db:D1Database,tenant:string,row:{id:number,invoice_id:number},
    attempts:number,problem:Failure|null){
  const status=problem==="review"?"review":problem?"failed":"done"
  const id="invoice_sms:"+row.id
  if(!problem)return db.prepare(`UPDATE failed_jobs SET status='done',last_error=NULL WHERE
    tenant_id=? AND job_id=? AND invoice_id=? AND status='queued'`).bind(tenant,id,row.invoice_id)
  return db.prepare(`INSERT INTO failed_jobs(tenant_id,job_id,kind,invoice_id,status,attempts,due_ms,ticket,last_error)
    VALUES(?,?,'invoice_sms',?,?,?,?,?,?) ON CONFLICT(tenant_id,job_id) DO UPDATE SET
    status=excluded.status,attempts=excluded.attempts,due_ms=excluded.due_ms,ticket=excluded.ticket,last_error=excluded.last_error`)
    .bind(tenant,id,row.invoice_id,status,Math.min(4,attempts),Date.now(),crypto.randomUUID(),
      status==="review"?"verify_delivery":"sms_rejected")
}

export async function listJobs(db:D1Database,tenant:string){
  return (await db.prepare(`SELECT job_id AS id,kind,status,attempts,last_error AS reason,ticket,due_ms AS time
    FROM failed_jobs WHERE tenant_id=? AND status IN ('failed','review') ORDER BY due_ms DESC LIMIT 50`)
    .bind(tenant).all()).results
}

export async function retryOnce(db:D1Database,tenant:string,actor:number,id:string,ticket:string){
  const invoice=id.startsWith("invoice_sms:")
  const reset=db.prepare(`UPDATE failed_jobs SET status='queued',attempts=0,due_ms=?,ticket=?,requested_by=?,last_error=NULL
    WHERE tenant_id=? AND job_id=? AND ticket=? AND status='failed'`+(invoice?" AND changes()=1":""))
    .bind(Date.now(),crypto.randomUUID(),actor,tenant,id,ticket)
  if(!invoice)return (await reset.run()).meta.changes===1
  const notice=db.prepare(`UPDATE invoice_notification_queue SET status='queued',attempts=0,
    updated_at=datetime('now'),next_attempt_at=NULL,last_error=NULL WHERE channel='sms'
    AND status IN ('failed','not_configured') AND 'invoice_sms:'||id=?
    AND EXISTS(SELECT 1 FROM failed_jobs f WHERE f.tenant_id=? AND f.job_id=? AND f.kind='invoice_sms'
      AND f.ticket=? AND f.status='failed' AND f.invoice_id=invoice_notification_queue.invoice_id)`)
    .bind(id,tenant,id,ticket)
  return (await db.batch([notice,reset]))[1].meta.changes===1
}
