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
    const body=row.channel==="sms"&&row.recipient_type==="customer"
      ?await import("../../src/core/noticeDispatch.server").then(m=>m.queuedBody(env,"TICKET_UPDATE_QUEUED",row.id,row.recipient_phone)).catch(()=>null)
      :undefined;
    const sent=body===null?{success:false,skipped:true,error:"Customer notification suppressed"}:
      await sendSmsViaVault(ctx,provider,row.recipient_phone,body??row.message_text,"support:"+row.id);
    await env.DB.prepare("UPDATE notification_outbox SET status=?,sent_at=CASE WHEN ?=1 THEN datetime('now') ELSE NULL END,error_message=? WHERE id=? AND support_tenant=? AND status='processing'")
      .bind(sent.success?"sent":sent.skipped?"skipped":"failed",sent.success?1:0,sent.error??null,row.id,tenant).run();
  }
}
