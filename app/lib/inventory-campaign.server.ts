import {cleanField} from "./enterprise-inventory.server";
import {isSmsModuleEnabled} from "./sms";
import {sendSmsViaVault,smsGatewayConfigured} from "./sms-vault.server";
import type {AuthEnv} from "./auth.server";

type CampaignEnv=AuthEnv & {SMS_VAULT_ROOT_KEY?:string;SMS_VAULT_LIVE_ENABLED?:string;SMS_APPROVED_ENDPOINTS_JSON?:string};
type Target={id:string;phone:string};
export async function campaignPreview(db:D1Database,tenant:string,form:FormData){
 const channel=form.get("channel"),audience=form.get("audience"),provider=form.get("provider");
 const message=cleanField(form,"message",640,true,true),id=cleanField(form,"campaign",36),after=cleanField(form,"after",36,false);
 const product=Number(form.get("product")??0);
 if((channel!=="sms"&&channel!=="whatsapp")||!/^[-a-f0-9]{36}$/.test(id)||(after&&!/^[-a-f0-9]{36}$/.test(after))||
  (audience!=="all"&&audience!=="product"&&audience!=="due")||(audience==="product"&&(!Number.isSafeInteger(product)||product<1))||
  (channel==="sms"?provider!=="custom_bd_http":provider!=="whatsapp_qr_api"))throw new Response("Invalid campaign selection",{status:400});
 const consent=channel==="sms"?"sms_consent":"whatsapp_consent";
 const filter=audience==="due"?"AND c.total_due>0":audience==="product"?`AND EXISTS(SELECT 1 FROM inv_customer_sales x
   JOIN inventory_pos_documents d ON d.id=x.document_id AND d.tenant_id=x.tenant_id
   JOIN inventory_pos_lines l ON l.document_id=d.id WHERE x.tenant_id=c.tenant_id AND x.customer_id=c.id AND l.item_id=?)`:"";
 const eligible=(await db.prepare(`SELECT c.id,c.phone FROM inv_customers c WHERE c.tenant_id=? AND c.id>? AND c.${consent}=1 ${filter} ORDER BY c.id LIMIT 6`)
  .bind(tenant,after,...(audience==="product"?[product]:[])).all<Target>()).results;
 const targets=eligible.slice(0,5);
 const payload=JSON.stringify([tenant,id,channel,provider,audience,product,message,after,targets.map(t=>[t.id,t.phone])]);
 const snapshot=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(payload))),b=>b.toString(16).padStart(2,"0")).join("");
 return {channel,audience,provider:provider as "custom_bd_http"|"whatsapp_qr_api",message,id,after,product,targets,snapshot,hasNext:eligible.length>5,consent};
}

export async function sendCampaign(env:CampaignEnv,tenant:string,actor:number,form:FormData){
 const batch=await campaignPreview(env.DB,tenant,form);
 if(form.get("snapshot")!==batch.snapshot||form.get("confirm")!=="on")throw new Response("Preview the current recipient batch and confirm first.",{status:409});
 if(env.PAYMENT_POLICY_MODE!=="owner_standalone"||env.PAYMENT_POLICY_TENANT_ID||env.PAYMENT_POLICY_DB)throw new Response("Live campaigns require an isolated installation",{status:403});
 if(env.SMS_VAULT_LIVE_ENABLED!=="1"||!env.SMS_VAULT_ROOT_KEY||!await isSmsModuleEnabled(env.DB))throw new Response("Live messaging is not enabled",{status:503});
 let endpoint:unknown;
 try{endpoint=JSON.parse(env.SMS_APPROVED_ENDPOINTS_JSON??"{}")[batch.provider];}catch{throw new Response("Gateway unavailable",{status:503});}
 if(typeof endpoint!=="string")throw new Response("Gateway unavailable",{status:503});
 const ctx={db:env.DB,tenantId:tenant,rootSecret:env.SMS_VAULT_ROOT_KEY,approvedEndpoints:{[batch.provider]:endpoint}};
 if(!await smsGatewayConfigured(ctx,batch.provider))throw new Response("Configure the approved gateway before sending",{status:503});
 let accepted=0,unknown=0,skipped=0;
 for(const target of batch.targets){
   if(!await isSmsModuleEnabled(env.DB)){skipped++;continue;}
   const claim=await env.DB.prepare(`INSERT INTO inv_campaign_deliveries(tenant_id,campaign_id,customer_id,actor_id,status)
     SELECT tenant_id,?,id,?,'claimed' FROM inv_customers WHERE tenant_id=? AND id=? AND phone=? AND ${batch.consent}=1
     ON CONFLICT(tenant_id,campaign_id,customer_id) DO NOTHING`).bind(batch.id,actor,tenant,target.id,target.phone).run();
   if(claim.meta.changes!==1){skipped++;continue;}
   let status="unknown";
   try{const consent=await env.DB.prepare(`SELECT 1 FROM inv_customers WHERE tenant_id=? AND id=? AND phone=? AND ${batch.consent}=1`).bind(tenant,target.id,target.phone).first();
     if(!consent)status="skipped";
     else {const outcome=await sendSmsViaVault(ctx,batch.provider,target.phone,batch.message,`${batch.id}:${target.id}`);status=outcome.success?"accepted":outcome.skipped?"skipped":"unknown";}
   }catch{/* Ambiguous provider outcome: never automatically retry a claim. */}
   await env.DB.prepare("UPDATE inv_campaign_deliveries SET status=? WHERE tenant_id=? AND campaign_id=? AND customer_id=? AND status='claimed'").bind(status,tenant,batch.id,target.id).run();
   if(status==="accepted")accepted++;else if(status==="skipped")skipped++;else unknown++;
 }
 return {accepted,unknown,skipped,next:batch.hasNext?batch.targets.at(-1)?.id??"":""};
}