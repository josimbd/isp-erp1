import {sendSmsViaVault,type SmsVaultContext} from "./sms-vault.server";
import {assistantConfig,supportTenant,type SupportEnv} from "./support-assistant.server";

// Only the installation's own relay adapters participate in support delivery.
type DeliveryEnv=SupportEnv & {SMS_VAULT_LIVE_ENABLED?:string;SMS_VAULT_ROOT_KEY?:string;SMS_APPROVED_ENDPOINTS_JSON?:string};
export async function deliverSupportNotifications(env:DeliveryEnv) {
  if(env.SMS_VAULT_LIVE_ENABLED!=="1" || !env.SMS_VAULT_ROOT_KEY || !env.SMS_APPROVED_ENDPOINTS_JSON)return;
  const tenant=await supportTenant(env);
  if(tenant!=="owner_standalone")return; // Current relay vault is provisioned only for isolated owner installations.
  const config=await assistantConfig(env.DB,tenant);
  if(!config.portal_enabled&&!config.app_enabled||!config.notify_sms&&!config.notify_whatsapp)return;
  const endpoints=JSON.parse(env.SMS_APPROVED_ENDPOINTS_JSON) as SmsVaultContext["approvedEndpoints"];
  const ctx={db:env.DB,tenantId:tenant,rootSecret:env.SMS_VAULT_ROOT_KEY,approvedEndpoints:endpoints};
  const rows=await env.DB.prepare("SELECT id,recipient_phone,channel,message_text,recipient_type FROM notification_outbox WHERE support_tenant=? AND support_stage IS NOT NULL AND status='pending' AND ((channel='sms' AND ?=1) OR (channel='whatsapp' AND ?=1)) ORDER BY id LIMIT 12")
    .bind(tenant,config.notify_sms,config.notify_whatsapp).all<{id:number;recipient_phone:string;channel:string;message_text:string;recipient_type:string}>();
  for(const row of rows.results){
    const provider=row.channel==="sms"?"android_sim_gateway":"whatsapp_qr_api";
    if(!endpoints[provider])continue;
    const claimed=await env.DB.prepare("UPDATE notification_outbox SET status='processing',attempts=attempts+1 WHERE id=? AND support_tenant=? AND status='pending'").bind(row.id,tenant).run();
    if(!claimed.meta.changes)continue;
    let consentCurrent=row.recipient_type==="staff";
    if(row.recipient_type==="customer"){
      try{
        const field=row.channel==="sms"?"sms_opt_in":"whatsapp_opt_in";
        consentCurrent=Boolean(await env.DB.prepare(`SELECT 1 FROM notification_outbox q JOIN tickets t ON t.id=q.entity_id
          JOIN customers c ON c.id=t.customer_id AND CAST(c.id AS TEXT)=q.recipient_ref
          JOIN customer_notification_consent n ON n.customer_id=c.id
          WHERE q.id=? AND q.support_tenant=? AND q.recipient_type='customer' AND q.channel=? AND q.status='processing'
          AND q.entity_type IN ('ticket','ticket_assignment') AND q.support_stage IN ('created','claimed','closed')
          AND c.archived_at IS NULL AND lower(trim(coalesce(c.billing_status,'')))<>'left'
          AND n.${field}=1 AND n.opted_out_at IS NULL AND coalesce(nullif(trim(c.mobile_number),''),c.phone)=q.recipient_phone`)
          .bind(row.id,tenant,row.channel).first());
      }catch{/* Unknown consent or identity must not reach a provider. */}
    }
    // A phone adapter does not prove a group identity or membership. Never
    // reinterpret an old group row as an individual recipient.
    const body=consentCurrent&&row.channel==="sms"&&row.recipient_type==="customer"
      ?await import("../../src/core/noticeDispatch.server").then(m=>m.queuedBody(env,"TICKET_UPDATE_QUEUED",row.id,row.recipient_phone)).catch(()=>null)
      :undefined;
    const sent=!consentCurrent||body===null?{success:false,skipped:true,error:row.recipient_type==="group"?"Verified group adapter required":"Customer notification suppressed"}:
      await sendSmsViaVault(ctx,provider,row.recipient_phone,body??row.message_text,"support:"+row.id);
    await env.DB.prepare("UPDATE notification_outbox SET status=?,sent_at=CASE WHEN ?=1 THEN datetime('now') ELSE NULL END,error_message=? WHERE id=? AND support_tenant=? AND status='processing'")
      .bind(sent.success?"sent":sent.skipped?"skipped":"failed",sent.success?1:0,sent.error??null,row.id,tenant).run();
  }
}
