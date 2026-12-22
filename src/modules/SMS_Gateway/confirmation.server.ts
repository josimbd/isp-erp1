import {isSmsModuleEnabled, readSmsTemplateLibrary, renderSmsTemplate, smsMessagingProvider,
  smsVaultLiveAllowed, SMS_GATEWAY_PRESETS, SMS_PENDING_NATIVE_CONTRACT, type SmsGatewayProvider} from "../../../app/lib/sms"
import {sendSmsViaVault} from "../../../app/lib/sms-vault.server"
import {DeliveryIssue,smsFailure} from "../../core/retryQueue"
import type {Events} from "../../core/eventBus"

type Context = {DB:D1Database, SMS_VAULT_LIVE_ENABLED?:string, SMS_VAULT_ROOT_KEY?:string,
  SMS_APPROVED_ENDPOINTS_JSON?:string}
type Recipient = {name:string, phone:string, client_code:string, amount:number, due:number, company:string|null}

/** Isolated installation only. Never choose between competing gateways or fall back to legacy SMS. */
export async function confirmPayment(env:Context, tenant:string, event:Events["BILLING_PAYMENT_SUCCESS"]) {
  const db=env.DB, deploymentLiveSetting=env.SMS_VAULT_LIVE_ENABLED
  if (tenant !== "owner_standalone" || !await isSmsModuleEnabled(db,deploymentLiveSetting)
      || !await smsVaultLiveAllowed(db,deploymentLiveSetting)) return
  const template=(await readSmsTemplateLibrary(db)).find(t=>t.id==="payment_confirmation" && t.enabled)
  if (!template) return
  // Only an explicitly enabled vault profile qualifies for automatic delivery.
  const prefix="sms_vault:"+tenant+":"
  const active=(await db.prepare("SELECT key FROM settings WHERE key GLOB ? AND value='1'")
    .bind(prefix+"*:enabled").all<{key:string}>()).results
  const providers=(Object.keys(SMS_GATEWAY_PRESETS) as SmsGatewayProvider[]).filter(p=>
    !smsMessagingProvider(p) && !SMS_PENDING_NATIVE_CONTRACT[p] && active.some(r=>r.key===prefix+p+":enabled"))
  if (providers.length!==1 || !env.SMS_VAULT_ROOT_KEY) throw new DeliveryIssue("failed")
  const approvedEndpoints=JSON.parse(env.SMS_APPROVED_ENDPOINTS_JSON || "{}")
  const provider=providers[0]
  const recipient=await db.prepare(
    "SELECT c.name,c.client_code,coalesce(nullif(c.phone,''),c.mobile_number) phone,p.amount,"+
    "(SELECT json_extract(r.config_json,'$.branding.companyName') FROM erp_ui_revisions r "+
    "JOIN erp_ui_publication u ON u.revision_id=r.id WHERE u.singleton=1) company, "+
    "(SELECT coalesce(sum(max(0,j.amount-coalesce((SELECT sum(x.amount+coalesce(x.discount_amount,0)) "+
    "FROM payments x WHERE x.invoice_id=j.id AND x.customer_id=c.id AND x.payment_status='completed'),0))),0) "+
    "FROM invoices j WHERE j.customer_id=c.id AND j.archived_at IS NULL AND j.status IN ('unpaid','overdue','partial')) due "+
    "FROM customers c JOIN customer_notification_consent n ON n.customer_id=c.id "+
    "JOIN payments p ON p.customer_id=c.id JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=c.id "+
    "WHERE c.id=? AND p.id=? AND i.id=? AND p.payment_status='completed' AND i.status='paid' "+
    "AND n.sms_opt_in=1 AND n.opted_out_at IS NULL AND c.archived_at IS NULL AND i.archived_at IS NULL "+
    "AND lower(coalesce(c.billing_status,''))<>'left'"
  ).bind(event.customerId,event.paymentId,event.invoiceId).first<Recipient>()
  if (!recipient) return
  const phone=String(recipient.phone||"").replace(/[()\s+-]/g,"")
  if (!/^(?:88)?01[3-9]\d{8}$/.test(phone)) throw new DeliveryIssue("failed")
  const body=template[template.language].replace(/\{\{?\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}?/g,"{{$1}}")
  const variables:Record<string,string|number>={CustomerName:recipient.name,ClientID:recipient.client_code,
    PaidAmount:recipient.amount,ReceiptNo:event.paymentId, Due:recipient.due}
  if (recipient.company) variables.CompanyName=recipient.company
  const {message}=renderSmsTemplate(body,variables)
  if (!message.trim() || /[{}]/.test(message)) throw new DeliveryIssue("failed")
  // The durable job claim is already held. Record the masked attempt before
  // calling the gateway; no credentials, message, balance or raw response is stored.
  const attempt=await db.prepare(`INSERT INTO sms_logs(tenant_id,event_type,payment_id,provider,recipient,status)
    VALUES(?,'payment_confirmation',?,?,?,'sending') RETURNING id`)
    .bind(tenant,event.paymentId,provider,"***"+phone.slice(-4)).first<{id:number}>()
  if(!attempt?.id)throw new DeliveryIssue("failed")
  const result=await sendSmsViaVault({db,tenantId:tenant,rootSecret:env.SMS_VAULT_ROOT_KEY,
    approvedEndpoints,deploymentLiveSetting},provider,phone,message,"receipt:"+tenant+":"+event.paymentId)
  const problem=result.success||result.skipped?null:smsFailure(result.error)
  const state=result.success?"accepted":result.skipped?"skipped_off":problem==="temporary"?"queued":problem==="review"?"review":"failed"
  const http=Number.isInteger(result.providerHttpStatus)&&result.providerHttpStatus!>=100&&result.providerHttpStatus!<=599
    ?result.providerHttpStatus:null
  const saved=await db.prepare("UPDATE sms_logs SET status=?,provider_http_status=? WHERE tenant_id=? AND id=? AND status='sending'")
    .bind(state,http,tenant,attempt.id).run()
  // A lost acknowledgement of the audit update is uncertain delivery; never
  // resend on this condition. The job's existing review disposition handles it.
  if(saved.meta.changes!==1)throw new DeliveryIssue("review")
  if(problem)throw new DeliveryIssue(problem)
}
