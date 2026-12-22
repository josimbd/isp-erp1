import type {AuthEnv} from "../../app/lib/auth.server"
import {installationTenant} from "../../app/lib/installation-identity.server"
import {ACTIVE_BILLING_CUSTOMER_SQL} from "../../app/lib/billing-eligibility"
import {remainingBalance} from "../../app/lib/daily-billing-preflight"
import {customerGraceSql} from "../../app/lib/customer-grace"
import {createEventBus, failure, report} from "./eventBus"
import {recorder} from "./health.server"
import {consent,contact,enabled,live,phone,renderQueued,submit,
  type NoticeEnv,type Queued,type Automatic,type Contact} from "../modules/SMS_Gateway/notices.server"

// The queue has already won the claim. Return a body to that same sender.
// Only an intentional undefined from a successful listener can preserve old copy.
export async function queuedBody(env:AuthEnv&NoticeEnv,kind:Queued,noticeId:number,recipient:string|null) {
  try {
    const tenant=await installationTenant(env)
    const bus=createEventBus(tenant,recorder(env,tenant))
    const output:{body:string|null|undefined}={body:null}
    bus.on(kind,"SMS_SWITCH",async event=>{
      output.body=await renderQueued(env,tenant,kind,event.noticeId,recipient)
    })
    const [result]=await bus.publish(tenant,kind,{noticeId})
    return result?.ok?output.body:null
  } catch { report(failure("SMS_SWITCH")); return null }
}

const today="date('now','+6 hours')"
const active=`${ACTIVE_BILLING_CUSTOMER_SQL} AND coalesce(c.is_vip,0)=0
  AND coalesce(${customerGraceSql},'')<${today}`
const open=`i.customer_id=c.id AND i.archived_at IS NULL
  AND i.status IN ('unpaid','overdue','partial') AND ${remainingBalance}>0`
const balance=`(SELECT round(sum(${remainingBalance}),2) FROM invoices i WHERE ${open} AND i.due_date<=${today})`
const sources={
  CLIENT_CONNECTED:{
    id:"c.id", data:"p.name packageName", start:"SELECT max(id) FROM customers",
    from:`FROM customers c JOIN packages p ON p.id=c.package_id
      WHERE lower(trim(c.status))='active' AND lower(trim(c.billing_status))='active'
        AND c.created_at BETWEEN datetime('now','-15 minutes') AND datetime('now')`
  },
  BILLING_DUE:{
    id:"i.id",data:`i.due_date dueDate,${balance} due`,start:null,
    from:`FROM invoices i JOIN customers c ON c.id=i.customer_id
      JOIN monthly_billing_settings b ON b.id=1 AND b.enabled=1 AND b.notify_sms=1
      WHERE ${active} AND ${open} AND i.due_date=${today}
        AND i.id=(SELECT min(i.id) FROM invoices i WHERE ${open} AND i.due_date=${today})
        AND time('now','+6 hours')>=printf('%02d:%02d:00',b.billing_hour,b.billing_minute)
        AND NOT EXISTS (SELECT 1 FROM invoice_notification_queue q
          JOIN invoices j ON j.id=q.invoice_id
          WHERE j.customer_id=c.id AND j.due_date=i.due_date AND q.channel='sms' AND
            (q.status IN ('queued','sending') OR date(q.updated_at,'+6 hours')=${today}))`
  },
  CLIENT_EXPIRED:{
    id:"a.id",data:`${balance} due`,start:"SELECT max(id) FROM customer_connection_control_audit",
    // restrictExpired publishes an intent. Only the matched successful ACK is customer-visible.
    from:`FROM customer_connection_control_audit a
      JOIN customer_connection_control x ON x.customer_id=a.customer_id AND x.version=a.version
      JOIN customers c ON c.id=x.customer_id
      WHERE a.action='synced' AND a.desired_state='off' AND x.sync_state='synced'
        AND x.desired_state='off' AND x.last_synced_state='off' AND x.requested_by_staff_id IS NULL
        AND lower(trim(c.protocol_type))='pppoe' AND x.requested_pppoe_username=trim(c.username) AND x.last_attempt_router_id=a.router_id
        AND a.created_at BETWEEN datetime('now','-15 minutes') AND datetime('now')
        AND EXISTS (SELECT 1 FROM settings WHERE key='auto_off_enabled' AND value='true')
        AND ${active} AND date(c.expire_date)<=${today}
        AND EXISTS (SELECT 1 FROM invoices i WHERE ${open} AND i.due_date<${today})`
  }
} as const

// The three new events have no compatible failed_jobs kind. Use a bounded
// at-most-once claim in the existing operational log, never a fake payment job.
// First activation starts above the existing customer / OFF audit high-water mark.
async function poll(env:AuthEnv&NoticeEnv,tenant:string,kind:Automatic) {
  if (!await enabled(env,kind)) return
  const db=env.DB, source=sources[kind], category="sms-event:"+tenant+":"+kind
  let floor=0
  if (source.start) {
    const marker=category+":start"
    const start=await db.prepare("SELECT entity_id FROM system_logs WHERE category=? ORDER BY id DESC LIMIT 1")
      .bind(marker).first<{entity_id:number}>()
    if (!start) {
      await db.prepare(`INSERT INTO system_logs(level,category,message,entity_id)
        SELECT 'info',?,'Initial checkpoint',coalesce((${source.start}),0)
        WHERE NOT EXISTS (SELECT 1 FROM system_logs WHERE category=?)`).bind(marker,marker).run()
      return
    }
    floor=start.entity_id
  }
  const dedup=kind==="BILLING_DUE"?"c.id":source.id
  const bucket=kind==="BILLING_DUE"?"?||':'||"+today:"?"
  const eligible=`${source.from} AND ${consent} AND ${phone} IS NOT NULL AND ${source.id}>?
    AND NOT EXISTS (SELECT 1 FROM system_logs l WHERE l.category=${bucket} AND l.entity_id=${dedup})`
  const rows=await db.prepare(`SELECT ${source.id} eventId,c.id customerId ${eligible}
    ORDER BY ${source.id} LIMIT 5`).bind(floor,category).all<{eventId:number,customerId:number}>()
  for (const {eventId,customerId} of rows.results) {
    const bus=createEventBus(tenant,recorder(env,tenant))
    const match=`${eligible} AND ${source.id}=? AND c.id=?`
    const args=[floor,category,eventId,customerId]
    const identity=category+":"+eventId
    bus.on(kind,"SMS_SWITCH",async event=>{
      if (event.customerId!==customerId||("invoiceId" in event&&event.invoiceId!==eventId)) return
      await submit(env,tenant,kind,identity,
        ()=>db.prepare(`SELECT ${contact},${phone} phone,${source.data} ${match}`).bind(...args)
          .first<Contact>(),
        async recipient=> (await db.prepare(`INSERT INTO system_logs(level,category,message,entity_type,entity_id)
          SELECT 'info',${bucket},'Notification claimed',?,${dedup} ${match} AND ${phone}=?`)
          .bind(category,kind,...args,recipient).run()).meta.changes===1)
    })
    if (kind==="BILLING_DUE") await bus.publish(tenant,kind,{customerId,invoiceId:eventId})
    else await bus.publish(tenant,kind,{customerId})
  }
}

export async function pollNotices(env:AuthEnv&NoticeEnv) {
  const tenant=await installationTenant(env)
  if (tenant!=="owner_standalone"||!env.SMS_VAULT_ROOT_KEY||!await live(env)) return
  for (const kind of ["CLIENT_CONNECTED","BILLING_DUE","CLIENT_EXPIRED"] as const) {
    try { await poll(env,tenant,kind) }
    catch { await recorder(env,tenant)(failure("SMS_SWITCH")).catch(()=>report(failure("SMS_SWITCH"))) }
  }
}
