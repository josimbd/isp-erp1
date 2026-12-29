import {isSmsGatewayProvider,isCustomSmsProvider,smsMessagingProvider,SMS_PENDING_NATIVE_CONTRACT,type SmsGatewayProvider,type SmsResult} from "../../../app/lib/sms"
import {projectSmsLog} from "../../../app/lib/sms-log.server"
import {sendSmsViaVault,type SmsVaultContext} from "../../../app/lib/sms-vault.server"

/** Preserve single explicitly enabled legacy route. Multiple pre-existing
 * unranked legacy gateways still fail closed. Custom rank must be unique;
 * an old native route stays the primary unless explicitly switched OFF. */
export async function activeSmsRoutes(db:D1Database,tenant:string):Promise<SmsGatewayProvider[]>{
 if(tenant!=="owner_standalone")return []
 const prefix="sms_vault:"+tenant+":"
 const rows=(await db.prepare("SELECT key,value FROM settings WHERE key GLOB ? AND value='1'").bind(prefix+"*:enabled").all<{key:string;value:string}>()).results
 const ids=rows.map(row=>row.key.slice(prefix.length,-8)).filter(isSmsGatewayProvider).filter(p=>!smsMessagingProvider(p)&&(!SMS_PENDING_NATIVE_CONTRACT[p]||p==="sms_bangladesh"))
 if(ids.length<=1)return ids
 const ranked=await Promise.all(ids.map(async provider=>{
   if(!isCustomSmsProvider(provider))return {provider,rank:0}
   const row=await db.prepare("SELECT value FROM settings WHERE key=?").bind(prefix+provider+":priority").first<{value:string}>()
   return {provider,rank:row&&/^[1-9]\d{0,3}$/.test(row.value)?Number(row.value):NaN}
 }))
 if(ranked.some(row=>!Number.isFinite(row.rank))||new Set(ranked.map(row=>row.rank)).size!==ranked.length)throw Error("SMS route priority ambiguous")
 return ranked.sort((a,b)=>a.rank-b.rank).map(row=>row.provider)
}
/** Never fail over on timeout, unknown receipt, an OFF policy or successful
 * acceptance. Limit automatic fallback attempts to three per event. */
export async function submitSmsRoutes(ctx:SmsVaultContext,providers:SmsGatewayProvider[],phone:string,message:string,identity:string):Promise<SmsResult>{
 const receiptPrefix="receipt:"+ctx.tenantId+":"
 const receiptId=identity.startsWith(receiptPrefix)&&/^[1-9]\d{0,15}$/.test(identity.slice(receiptPrefix.length))?Number(identity.slice(receiptPrefix.length)):0
 const receipt=ctx.tenantId==="owner_standalone"&&Number.isSafeInteger(receiptId)&&receiptId>0?{payment_id:receiptId}:{}
 let last:SmsResult={success:false,error:"Gateway unavailable"}
 for(const provider of providers.slice(0,3)){
   last=await sendSmsViaVault(ctx,provider,phone,message,identity)
   // Event ownership/idempotency is held by the existing queue. Supplemental
   // diagnostic storage may fail without re-submitting an accepted delivery.
   {
     try{const audit=await ctx.db.prepare("INSERT INTO system_logs(level,category,message) VALUES(?,'sms-auto-diagnostic',?)").bind(last.success?"info":"warning",JSON.stringify({tenant:ctx.tenantId,provider,...receipt,phone:/^\d{4}$/.test(phone.slice(-4))?"***"+phone.slice(-4):undefined,status:last.success?"accepted":last.skipped?"skipped_off":last.definiteRejection?"rejected":"unknown",provider_http_status:last.providerHttpStatus,provider_response_shape:last.providerResponseShape,request_preview:last.requestPreview,response_preview:last.responsePreview,failure_reason:last.error})).run();await projectSmsLog(ctx.db,ctx.tenantId,audit.meta.last_row_id,"automatic_api")}catch{/* Never turn accepted into retryable failure. */}
   }
   if(last.success||last.skipped||!last.definiteRejection)return last
 }
 return last
}
