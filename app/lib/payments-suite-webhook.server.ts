import {paymentPortalTenant,readPaymentPolicy,permitsGateway,permitsFeature} from "./payment-tenant-policy.server";
import {digestHex,safeSecretEqual} from "./auth.server";
import {processIncomingPayment,resolvePaybillCustomerCode,getSettlementMode,getPaymentSettlementScope} from "./payment-settlement.server";
import {suiteSettings,suiteChannelAllowed,minorAmount,type SuiteEnv} from "./payments-suite-policy.server";
import {openSecret,jsonHeaders} from "./payments-suite-control.server";
import {profileEnv,configuredProfiles} from "./bkash-v2-vault.server";
import {cfg,gateway,providerOK,minor} from "./bkash-v2-token.server";
import {parseProviderObject} from "./payment-provider-transport.server";
// Search is an investigative aid only. The direct Make Payment merchant/reference
// proof contract is not established by the Tokenized Checkout documentation.
export async function searchReviewAvailable(e:SuiteEnv,t:string){
 try{
  const policy=await readPaymentPolicy(e);
  if(!permitsFeature(policy,"paybill_webhook")||!permitsFeature(policy,"live_mode")||!permitsGateway(policy,"BKASH_TOKENIZED_CHECKOUT")||!permitsGateway(policy,"BKASH_PAYBILL")||!(await configuredProfiles(e,t)).live.configured)return false;
  return cfg(await profileEnv(e,t,"live")).mode==="live";
 }catch{return false;}
}
type Claim={trx_id:string;merchant_id:number;customer_code:string;customer_id:number;invoice_id:number;amount_minor:number};
const reply=(message:string,status=200)=>Response.json({message},{status,headers:jsonHeaders});
async function readBounded(r:Request|Response){
 if(!r.body)throw Error("Missing body");const reader=r.body.getReader(),bytes=new Uint8Array(16384);let n=0;
 try{for(;;){const part=await reader.read();if(part.done)break;if(n+part.value.byteLength>bytes.length){await reader.cancel();throw Error("Payload too big");}bytes.set(part.value,n);n+=part.value.byteLength;}return new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,n));}finally{reader.releaseLock();}
}
async function signature(secret:string,time:string,body:string){
 const enc=new TextEncoder(),key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC",key,enc.encode(time+"."+body))),x=>x.toString(16).padStart(2,"0")).join("");
}
async function settle(e:SuiteEnv,t:string,c:Claim){
 const s=await suiteSettings(e),policy=await readPaymentPolicy(e);
 if(!s?.webhook_enabled||!e.PAYMENT_SUITE_MERCHANT_VERIFIER||!permitsFeature(policy,"paybill_webhook")||!permitsFeature(policy,"live_mode")||!permitsFeature(policy,"auto_settlement_renewal")||!permitsGateway(policy,"BKASH_PAYBILL")||!await suiteChannelAllowed(e,c.customer_id,"webhook"))throw Error("Webhook settlement disabled");
 const ref=c.trx_id.toLowerCase();
 const already=await e.DB.prepare("SELECT 1 FROM payment_reference_registry WHERE normalized_reference=?").bind(ref).first();
 if(already){
  const found=await e.DB.prepare("SELECT 1 FROM payment_settlements WHERE transaction_id=? AND customer_id=? AND invoice_id=? AND ROUND(amount*100)=? AND verification_source='provider-server-verify:merchant-webhook' AND status='auto_settled'").bind(c.trx_id,c.customer_id,c.invoice_id,c.amount_minor).first();
  if(found)return;throw Error("Reference already reserved by another payment");
 }
 const verified=await e.DB.prepare("SELECT 1 FROM payment_merchant_accounts WHERE id=? AND provider='BKASH_PAYBILL' AND environment='live' AND status='verified' AND activation_at_ms<=? AND (expiry_at_ms IS NULL OR expiry_at_ms>?)").bind(c.merchant_id,Date.now(),Date.now()).first();
 if(!verified)throw Error("Verified live merchant required");
 const proof={tenantId:t,merchantId:c.merchant_id,transactionId:c.trx_id,customerId:c.customer_id,customerCode:c.customer_code,invoiceId:c.invoice_id,amountMinor:c.amount_minor,currency:"BDT"};
 const res=await e.PAYMENT_SUITE_MERCHANT_VERIFIER.fetch(new Request("https://merchant-verifier.invalid/verify",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(proof),redirect:"error",signal:AbortSignal.timeout(30000)}));
 if(!res.ok)throw Error("Independent provider verification unavailable");
 const check=parseProviderObject(await readBounded(res)).data;
 if(check.verified!==true||check.transactionStatus!=="Completed"||Object.entries(proof).some(([k,v])=>check[k]!==v))throw Error("Provider proof mismatch");
 // Do not override the canonical gateway mode: the distinct manual queue
 // requires admin approval AND the existing canonical engine's auto-post permission.
 if(await getSettlementMode(e.DB,"bkash")!=="auto")throw Error("Canonical bKash settlement mode requires review");
 const order="MW-"+await digestHex(t+":"+ref);
 await e.DB.prepare("INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,customer_id,invoice_id,amount_minor,currency,environment,status,provider_transaction_id,verified_at) VALUES(?,?,'bkash',?,?,?,'BDT','live','verified',?,datetime('now')) ON CONFLICT DO NOTHING").bind(order,c.merchant_id,c.customer_id,c.invoice_id,c.amount_minor,c.trx_id).run();
 await processIncomingPayment(e,{gateway:"bkash",invoiceId:c.invoice_id,customerId:c.customer_id,amount:c.amount_minor/100,transactionId:c.trx_id,verificationSource:"provider-server-verify:merchant-webhook",verifiedByServer:true,currency:"BDT",internalOrderId:order});
}
async function update(e:SuiteEnv,t:string,ref:string,status:string,detail:string){
 await e.DB.prepare("UPDATE payment_suite_webhook_queue SET status=?,detail=?,updated_ms=? WHERE tenant_id=? AND trx_ref=? AND status<>'settled'").bind(status,detail,Date.now(),t,ref).run();
}
export async function approveWebhook(e:SuiteEnv,t:string,trx:string,staffId:number){
 const ref=trx.toLowerCase(),c=await e.DB.prepare("SELECT trx_id,merchant_id,customer_code,customer_id,invoice_id,amount_minor FROM payment_suite_webhook_queue WHERE tenant_id=? AND trx_ref=? AND status IN ('pending','review','received')").bind(t,ref).first<Claim>();
 if(!c)return "No pending matching transaction";
 if(!e.PAYMENT_SUITE_MERCHANT_VERIFIER){
  let detail="Independent merchant/reference verification unavailable; no bill posted";
  try{
   const settings=await suiteSettings(e);
   if(!settings?.webhook_enabled||settings.webhook_mode!=="manual"||!await searchReviewAvailable(e,t)||!await suiteChannelAllowed(e,c.customer_id,"webhook"))throw Error("Review disabled");
   const scope=await getPaymentSettlementScope(e.DB,c.customer_id,null);
   const account=await e.DB.prepare("SELECT 1 FROM payment_merchant_accounts WHERE id=? AND provider='BKASH_PAYBILL' AND environment='live' AND status<>'disabled' AND branch_id=? AND (pop_id IS NULL OR pop_id=?)").bind(c.merchant_id,scope.branch_id,scope.pop_id).first();
   if(!account)throw Error("Merchant scope mismatch");
   const result=await gateway(await profileEnv(e,t,"live"),t,"search",{trxId:c.trx_id});
   const matched=providerOK(result)&&(result.trxID??result.trxId)===c.trx_id&&result.transactionStatus==="Completed"&&result.currency==="BDT"&&minor(result.amount)===c.amount_minor;
   detail=matched?"Search matched TrxID, amount, currency and Completed; direct merchant/reference proof still required; no bill posted":"Search did not confirm required transaction fields; no bill posted";
  }catch{detail="Search unavailable or scope mismatch; independent verification required; no bill posted";}
  await update(e,t,ref,"review",detail);
  await e.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.webhook.search_review','payments','merchant_webhook',?,?)").bind(staffId,ref,JSON.stringify({detail,settled:false})).run();
  return detail;
 }

 try{await settle(e,t,c);await update(e,t,ref,"settled","Verified and approved");await e.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.webhook.approved','payments','merchant_webhook',?,?)").bind(staffId,ref,JSON.stringify({status:"settled"})).run();return "Verified settlement completed";}
 catch{await update(e,t,ref,"review","Verification or settlement not confirmed");return "Review retained; verification or settlement not confirmed";}
}
export async function merchantWebhook(e:SuiteEnv,r:Request){
 if(r.method!=="POST")return reply("POST required",405);
 const t=paymentPortalTenant(e),s=await suiteSettings(e);
 if(!t||!s?.webhook_secret_cipher||!s.webhook_secret_iv)return reply("Webhook unavailable",404);
 try{
  const time=r.headers.get("x-jupiter-timestamp")??"",sig=r.headers.get("x-jupiter-signature")??"";
  if(!/^\d{10}$/.test(time)||Math.abs(Date.now()-Number(time)*1000)>300000||! /^[a-f0-9]{64}$/i.test(sig))return reply("Unauthorized",401);
  const raw=await readBounded(r),secret=await openSecret(e,t,"webhook",s.webhook_secret_cipher,s.webhook_secret_iv);
  if(!safeSecretEqual(sig.toLowerCase(),await signature(secret,time,raw)))return reply("Unauthorized",401);
  const b=JSON.parse(raw) as Record<string,unknown>;
  // A signed, non-monetary health ping is safe while real webhook settlement is OFF.
  if(b.type==="test_ping"&&Object.keys(b).length===1&&s.webhook_mode==="manual")return reply("Signed test ping verified — no payment or queue entry",200);
  if(!s.webhook_enabled||(!e.PAYMENT_SUITE_MERCHANT_VERIFIER&&(s.webhook_mode!=="manual"||!await searchReviewAvailable(e,t))))return reply("Webhook unavailable",404);
  const trx=String(b.TrxID??""),code=String(b.customerCode??""),merchant=Number(b.merchantId),invoice=Number(b.invoiceId),amount=minorAmount(b.amount);
  if(!/^[A-Za-z0-9._/-]{4,100}$/.test(trx)||! /^[A-Za-z0-9._-]{1,64}$/.test(code)||!Number.isSafeInteger(merchant)||merchant<1||!Number.isSafeInteger(invoice)||invoice<1||amount===null||b.currency!=="BDT")return reply("Invalid claim",400);
  const match=await resolvePaybillCustomerCode(e.DB,code,"reference");
  if(!match.matched||!await suiteChannelAllowed(e,match.customerId,"webhook")||!await e.DB.prepare("SELECT 1 FROM invoices WHERE id=? AND customer_id=? AND archived_at IS NULL").bind(invoice,match.customerId).first())return reply("Payment scope not available",403);
  const ref=trx.toLowerCase(),c={trx_id:trx,merchant_id:merchant,customer_code:match.customerCode,customer_id:match.customerId,invoice_id:invoice,amount_minor:amount};
  const inserted=await e.DB.prepare("INSERT INTO payment_suite_webhook_queue(tenant_id,trx_ref,trx_id,merchant_id,customer_id,invoice_id,amount_minor,customer_code,status,detail,created_ms,updated_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING").bind(t,ref,trx,merchant,c.customer_id,invoice,amount,c.customer_code,s.webhook_mode==="manual"?"pending":"received","Authenticated delivery; independent verification required",Date.now(),Date.now()).run();
  if(!inserted.meta.changes){const old=await e.DB.prepare("SELECT trx_id,merchant_id,customer_id,invoice_id,amount_minor,status FROM payment_suite_webhook_queue WHERE tenant_id=? AND trx_ref=?").bind(t,ref).first<Claim&{status:string}>();if(!old||old.trx_id!==trx||old.merchant_id!==merchant||old.customer_id!==c.customer_id||old.invoice_id!==invoice||old.amount_minor!==amount)return reply("Reference conflict",409);return reply(old.status,old.status==="settled"?200:202);}
  if(s.webhook_mode==="manual")return reply("Pending approval",202);
  try{await settle(e,t,c);await update(e,t,ref,"settled","Provider verified");return reply("Settled");}
  catch{await update(e,t,ref,"review","Verification or settlement not confirmed");return reply("Pending review",202);}
 }catch{return reply("Invalid or unavailable webhook",400);}
}

export async function testWebhookPing(e:SuiteEnv,t:string){
 const s=await suiteSettings(e);
 if(s?.webhook_mode!=="manual"||!s.webhook_secret_cipher||!s.webhook_secret_iv||!await readPaymentPolicy(e).then(p=>permitsFeature(p,"paybill_webhook")))throw new Response("Save a signing secret in Manual Approval mode first",{status:409,headers:jsonHeaders});
 const secret=await openSecret(e,t,"webhook",s.webhook_secret_cipher,s.webhook_secret_iv),time=String(Math.floor(Date.now()/1000)),body=JSON.stringify({type:"test_ping"});
 const response=await merchantWebhook(e,new Request("https://webhook-test.invalid/api/webhooks/bkash-merchant",{method:"POST",headers:{"x-jupiter-timestamp":time,"x-jupiter-signature":await signature(secret,time,body),"Content-Type":"application/json"},body}));
 if(!response.ok)throw new Response("Signed test ping failed",{status:409,headers:jsonHeaders});
 return "Signed test ping PASS (internal handler; no payment or queue entry). Real settlement remains independently gated.";
}
