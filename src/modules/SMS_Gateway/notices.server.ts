import {isSmsModuleEnabled, readSmsEventTemplate, renderSmsTemplate, smsVaultLiveAllowed,
  SMS_GATEWAY_PRESETS, SMS_PENDING_NATIVE_CONTRACT, smsMessagingProvider,
  type SmsGatewayProvider, type SmsTemplateSetting} from "../../../app/lib/sms"
import {sendSmsViaVault} from "../../../app/lib/sms-vault.server"
import {smsFailure} from "../../core/retryQueue"

export type NoticeEnv = {
  DB:D1Database,
  SMS_VAULT_LIVE_ENABLED?:string, SMS_VAULT_ROOT_KEY?:string,
  SMS_APPROVED_ENDPOINTS_JSON?:string, PUBLIC_APP_URL?:string
}
export type Queued = "MONTHLY_BILL_QUEUED" | "TICKET_UPDATE_QUEUED"
export type Automatic = "CLIENT_CONNECTED" | "BILLING_DUE" | "CLIENT_EXPIRED"
const ids = {
  MONTHLY_BILL_QUEUED:"monthly_bill", TICKET_UPDATE_QUEUED:"ticket_update",
  CLIENT_CONNECTED:"new_connection", BILLING_DUE:"due_reminder", CLIENT_EXPIRED:"auto_expire"
} as const

export async function live(env:NoticeEnv) {
  return await isSmsModuleEnabled(env.DB,env.SMS_VAULT_LIVE_ENABLED)
    && await smsVaultLiveAllowed(env.DB,env.SMS_VAULT_LIVE_ENABLED)
}

export type Contact = {
  name:string, code:string|null, phone:string|null, brand:string|null,
  packageName?:string, total?:number, dueDate?:string, ticket?:string, stage?:string, due?:number
}
export const contact = `c.name,c.client_code code,
  (SELECT json_extract(r.config_json,'$.branding') FROM erp_ui_revisions r JOIN erp_ui_publication u ON u.revision_id=r.id
   WHERE u.singleton=1) brand`
export const consent = `c.archived_at IS NULL AND lower(trim(coalesce(c.billing_status,'')))<>'left'
  AND EXISTS (SELECT 1 FROM customer_notification_consent n WHERE n.customer_id=c.id
    AND n.sms_opt_in=1 AND n.opted_out_at IS NULL)`
export const phone = "coalesce(nullif(trim(c.phone),''),nullif(trim(c.mobile_number),''))"

function render(env:NoticeEnv, template:SmsTemplateSetting, row:Contact) {
  const vars:Record<string,string|number>={CustomerName:row.name}
  const branding=JSON.parse(row.brand||"{}")
  if (branding?.companyName) vars.CompanyName=branding.companyName
  if (branding?.helpline) vars.CompanyMobile=branding.helpline
  if (row.code) vars.ClientID=row.code
  if (row.packageName) vars.Package=row.packageName
  if (row.total!=null) vars.TotalAmount=row.total
  if (row.dueDate) vars.BillingLastDate=row.dueDate
  if (row.due!=null) vars.Due=row.due
  if (row.ticket) vars.TicketNo=row.ticket
  if (row.stage) vars.TicketStatus=row.stage
  if (env.PUBLIC_APP_URL&&URL.canParse(env.PUBLIC_APP_URL)) {
    const url=new URL(env.PUBLIC_APP_URL)
    if (url.protocol==="https:"&&!url.username&&!url.password) vars.BaseSiteURL=new URL("/client/login",url).href
  }
  const body=template[template.language].replace(/\{\{?\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}?/g,"{{$1}}")
  const {message}=renderSmsTemplate(body,vars)
  if (!message.trim()||message.length>640||/[{}]/.test(message)) throw Error("Invalid notification")
  return message
}

// Only the original consumer submits. Undefined means an unconfigured existing
// transactional body. An explicit OFF, bad record or policy failure never falls back.
export async function renderQueued(env:NoticeEnv, tenant:string, kind:Queued, id:number, recipient:string|null) {
  const db=env.DB
  const template=await readSmsEventTemplate(db,ids[kind])
  if (!template) return undefined
  if (!template.enabled||!recipient||!await live(env)) return null
  const row=kind==="MONTHLY_BILL_QUEUED"
    ? await db.prepare(`SELECT ${contact},${phone} phone,i.amount total,i.due_date dueDate
        FROM invoice_notification_queue q JOIN invoices i ON i.id=q.invoice_id
        JOIN customers c ON c.id=i.customer_id
        WHERE q.id=? AND q.status='sending' AND q.channel='sms' AND i.archived_at IS NULL
          AND i.status IN ('unpaid','overdue','partial') AND ${consent}`).bind(id).first<Contact>()
    : await db.prepare(`SELECT ${contact},coalesce(nullif(trim(c.mobile_number),''),c.phone) phone,
          t.ticket_number ticket,q.support_stage stage
        FROM notification_outbox q JOIN tickets t ON t.id=q.entity_id
        JOIN customers c ON c.id=t.customer_id AND CAST(c.id AS TEXT)=q.recipient_ref
        WHERE q.id=? AND q.support_tenant=? AND q.recipient_type='customer' AND q.recipient_phone=?
          AND q.status='processing' AND q.channel='sms' AND q.support_stage IN ('created','claimed','closed')
          AND q.entity_type IN ('ticket','ticket_assignment') AND ${consent}`).bind(id,tenant,recipient).first<Contact>()
  if (!row||row.phone!==recipient) return null
  // The standard ticket text says "received". Preserve distinct later-stage text
  // unless the owner explicitly authored a stage-aware template.
  if (row.stage&&row.stage!=="created"&&!/\{\s*TicketStatus\s*\}/.test(template[template.language])) return undefined
  return render(env,template,row)
}

export async function enabled(env:NoticeEnv, kind:Automatic) {
  return (await readSmsEventTemplate(env.DB,ids[kind]))?.enabled===true
}

// Same single-provider rule as receipts. Do not guess a gateway or use legacy fallback.
export async function submit(env:NoticeEnv,tenant:string,kind:Automatic,identity:string,
    read:()=>Promise<Contact|null>,claim:(recipient:string)=>Promise<boolean>) {
  if (tenant!=="owner_standalone"||!env.SMS_VAULT_ROOT_KEY) return
  const prefix="sms_vault:"+tenant+":"
  const active=(await env.DB.prepare("SELECT key FROM settings WHERE key GLOB ? AND value='1'")
    .bind(prefix+"*:enabled").all<{key:string}>()).results
  const providers=(Object.keys(SMS_GATEWAY_PRESETS) as SmsGatewayProvider[]).filter(p=>
    !smsMessagingProvider(p)&&!SMS_PENDING_NATIVE_CONTRACT[p]&&active.some(r=>r.key===prefix+p+":enabled"))
  if (providers.length!==1) throw Error("Gateway unavailable")
  const approvedEndpoints=JSON.parse(env.SMS_APPROVED_ENDPOINTS_JSON||"{}")
  const template=await readSmsEventTemplate(env.DB,ids[kind])
  if (!template?.enabled||!await live(env)) return
  const row=await read()
  if (!row) return
  const to=String(row.phone||"").replace(/[()\s+-]/g,"")
  if (!/^(?:88)?01[3-9]\d{8}$/.test(to)) throw Error("Invalid contact")
  const body=render(env,template,row)
  if (!row.phone||!await claim(row.phone)) return
  const result=await sendSmsViaVault({db:env.DB,tenantId:tenant,rootSecret:env.SMS_VAULT_ROOT_KEY,
    approvedEndpoints,deploymentLiveSetting:env.SMS_VAULT_LIVE_ENABLED},providers[0],to,body,identity)
  if (!result.success) {
    const reason=result.skipped?"suppressed":smsFailure(result.error)
    await env.DB.prepare("INSERT INTO system_logs(level,category,message,entity_type) VALUES('warning',?,?,?)")
      .bind("sms-outcome:"+tenant,reason,identity).run()
    throw Error(reason)
  }
}
