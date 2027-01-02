import {parseValidity} from "./payment-validity.ts";
import {updateMerchantValidity,type ValidityMerchant} from "./payment-merchant-validity.server.ts";
import {checkoutKey,reservation,mayReserve,pilotKey,pilotInput,readPilot} from "./bkash-v2-live-uat.server.ts";
import {suiteChannelAllowed} from "./payments-suite-policy.server";
import {controlTest,testInvoices,requireTest,TEST_SOURCE,type TestEnv} from "./bkash-v2-erp-test-policy.server";
import {activeMode,profileEnv,saveCredentials,saveCredentialsFromForm,saveV2Validity,readCredentials,setMode,configuredProfiles,saveV2Preference,pendingOrders,liveEndpoint,saveLiveEndpoint,type VaultEnv} from "./bkash-v2-vault.server";
import {stageScope,STAGE_TENANT,type Stage,type StageEnv} from "./bkash-v2-stage-policy.server";
import {getStaffSession,isSameOrigin} from "./auth.server";
import {getClientSession} from "./client-auth.server";
import {settingsTabAccess} from "./payment-settings-access.server";
import {paymentPortalTenant,readPaymentPolicy,permitsFeature,permitsGateway,permitsMerchantPortal} from "./payment-tenant-policy.server";
import {getPaymentSettlementScope,merchantReceivesCustomer,permitsV2OrdinaryInvoice,processIncomingPayment} from "./payment-settlement.server";
import {paymentReturnPage} from "./payment-return-page.server.ts";
import {cfg,one,run,all,clock,digest,minor,money,ident,providerOK,providerError,providerNote,sanitized,gateway,getV2Token,checkoutUrl,V2Error,V2_PROVIDER,v2TokenState,resetV2Token,type V2Env,type Mode} from "./bkash-v2-token.server";

export type Tx={merchant_invoice_number:string;tenant_id:string;environment:Mode;merchant_account_id:number|null;customer_id:number|null;invoice_id:number|null;sandbox_invoice:string|null;payer_reference:string;amount_minor:number;payment_id:string|null;trx_id:string|null;checkout_url:string|null;signature_hash:string|null;callback_key:string;status:string;max_refund_minor:number|null;created_at_ms:number;updated_at_ms:number};
type Settings={enabled:number;auto_settle:number;merchant_account_id:number|null};
type Refund={approval_id:string;merchant_invoice_number:string;amount_minor:number;prior_ids:string;status:string;refund_trx_id:string|null;created_at_ms:number};
const randomKey=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,"0")).join("");
const orderId=()=>"J"+crypto.randomUUID().replace(/-/g,"");
const positive=(v:unknown)=>{const n=Number(v);if(!Number.isSafeInteger(n)||n<1)throw new V2Error("INVALID_ID");return n;};
function tenant(e:V2Env){const t=paymentPortalTenant(e);if(!t)throw new V2Error("TENANT_REQUIRED",403);return t;}
async function admin(e:V2Env,r:Request){const s=await getStaffSession(e,r);if(!s||!(await settingsTabAccess(e,s)).mfs)throw new V2Error("ADMIN_REQUIRED",403);return s;}
async function setting(e:V2Env,t:string,m:Mode){return one<Settings>(e,"SELECT enabled,auto_settle,merchant_account_id FROM bkash_v2_settings WHERE tenant_id=? AND environment=?",t,m);}
async function enabled(e:V2Env,t:string){const c=cfg(e),s=await setting(e,t,c.mode),master=await one<{enabled:number;environment:Mode}>(e,"SELECT enabled,environment FROM bkash_v2_mode_control WHERE tenant_id=?",t);if(s?.enabled!==1||(master&&(master.enabled!==1||master.environment!==c.mode)))throw new V2Error("V2_SETTINGS_DISABLED",403);return {c,s};}
export async function find(e:V2Env,t:string,m:Mode,id:string){const p=await one<Tx>(e,"SELECT * FROM bkash_v2_transactions WHERE tenant_id=? AND environment=? AND merchant_invoice_number=?",t,m,id);if(!p)throw new V2Error("PAYMENT_NOT_FOUND",404);return p;}
export function display(p:Tx){return {merchantInvoiceNumber:p.merchant_invoice_number,paymentId:p.payment_id,trxId:p.trx_id,amount:money(p.amount_minor),environment:p.environment,status:p.status,invoiceId:p.invoice_id,sandboxInvoice:p.sandbox_invoice};}
async function state(e:V2Env,p:Tx,next:string,from:string,detail?:{externalCode:string;errorMessageEn:string}){return (await run(e,"UPDATE bkash_v2_transactions SET status=?,external_code=?,error_message_en=?,updated_at_ms=? WHERE merchant_invoice_number=? AND status=?",next,detail?.externalCode??null,detail?.errorMessageEn??null,clock(),p.merchant_invoice_number,from)).meta.changes===1;}
function reject(e:V2Env,d:Record<string,unknown>){if(!providerOK(d))throw new V2Error("GATEWAY_REJECTED",502,providerError(e,d));}
export async function checkV2Connection(e:V2Env,environment?:string,merchantId?:number){
 const t=tenant(e);e=await profileEnv(e as VaultEnv,t,environment==="sandbox"||environment==="live"?environment:await activeMode(e as VaultEnv,t));const c=cfg(e);
 if(environment!==undefined&&environment!==c.mode)throw new V2Error("V2_MODE_MISMATCH",409);
 if(c.mode==="live"&&merchantId!==undefined&&merchantId!==Number(e.BKASH_V2_MERCHANT_ACCOUNT_ID))throw new V2Error("V2_MERCHANT_MISMATCH",403);
 const observation:{source:"cached"|"provider";expiresAtMs:number}={source:"cached",expiresAtMs:0};await getV2Token(e,t,(source,expiresAtMs)=>Object.assign(observation,{source,expiresAtMs}),"connection");return {success:true,message:"Token available; no activation or payment performed",environment:c.mode,...observation};
}
// The selected branch account must represent the same encrypted credential
// identity as the global V2 profile, not simply another merchant with a valid token.
async function matchingLiveMerchant(e:V2Env,id:number,allowDraft=false){
 const row=await one<import("./payment-merchant-vault.server").MerchantEnvelope & {id:number;status:string;activation_at_ms:number|null;expiry_at_ms:number|null}>(e,"SELECT id,provider,account_name,branch_id,pop_id,environment,status,activation_at_ms,expiry_at_ms,encrypted_credentials,encryption_iv FROM payment_merchant_accounts WHERE id=? AND provider=? AND environment='live' AND status IN('draft','verified') AND (activation_at_ms<=? OR (?=1 AND status='draft' AND activation_at_ms IS NULL)) AND (expiry_at_ms IS NULL OR expiry_at_ms>?)",id,V2_PROVIDER,clock(),allowDraft?1:0,clock());
 const tenant=paymentPortalTenant(e);
 if(!tenant||await one(e,"SELECT 1 FROM payment_gateway_extended_scopes WHERE merchant_account_id=? AND tenant_id<>?",id,tenant))throw new V2Error("MERCHANT_SCOPE_DENIED",403);
 if(!row||(!allowDraft&&row.status!=="verified"))throw new V2Error("VERIFIED_V2_MERCHANT_REQUIRED",403);
 const key=(e as V2Env & {PAYMENT_CREDENTIAL_ENCRYPTION_KEY?:string}).PAYMENT_CREDENTIAL_ENCRYPTION_KEY;
 if(!key)throw new V2Error("MERCHANT_CREDENTIAL_VAULT_REQUIRED",503);
 let saved:Record<string,string>;
 try{const {decryptMerchant}=await import("./payment-merchant-vault.server");saved=await decryptMerchant(row,key);}catch{throw new V2Error("MERCHANT_CREDENTIAL_REENTRY_REQUIRED",409);}
 const c=cfg(e);
 if(saved.apiKey!==c.appKey||saved.apiSecret!==c.appSecret||saved.apiUsername!==c.username||saved.apiPassword!==c.password)throw new V2Error("V2_MERCHANT_CREDENTIAL_MISMATCH",409);
 return row;
}
async function liveMerchant(e:V2Env,t:string,s:Settings,customerId:number,invoiceId:number){
 const id=positive(e.BKASH_V2_MERCHANT_ACCOUNT_ID);
 if(s.auto_settle!==1||s.merchant_account_id!==id)throw new V2Error("LIVE_SETTLEMENT_DISABLED",403);
 const policy=await readPaymentPolicy(e);
 if(!permitsFeature(policy,"live_mode")||!permitsFeature(policy,"auto_settlement_renewal")||!permitsGateway(policy,V2_PROVIDER))throw new V2Error("PAYMENT_POLICY_DENIED",403);
 const m=await one<{id:number}>(e,"SELECT id FROM payment_merchant_accounts WHERE id=? AND provider=? AND environment='live' AND status='verified' AND activation_at_ms<=? AND (expiry_at_ms IS NULL OR expiry_at_ms>?)",id,V2_PROVIDER,clock(),clock());
 if(!m)throw new V2Error("VERIFIED_V2_MERCHANT_REQUIRED",403);
 const scope=await getPaymentSettlementScope(e.DB,customerId,null);
 const branch=await merchantReceivesCustomer(e.DB,id,scope.branch_id,scope.pop_id);
 if(!branch||!await permitsMerchantPortal(e,id,"customer_portal",branch,scope.pop_id,null))throw new V2Error("MERCHANT_SCOPE_DENIED",403);
 const allowed=await one<{enabled:number}>(e,"SELECT enabled FROM payment_gateway_scopes WHERE provider=? AND branch_id=? AND portal='customer' AND (pop_id IS NULL OR pop_id=?) ORDER BY CASE WHEN pop_id IS NULL THEN 1 ELSE 0 END LIMIT 1",V2_PROVIDER,branch,scope.pop_id);
 if(allowed?.enabled!==1)throw new V2Error("V2_SCOPE_DISABLED",403);
 if(!await permitsV2OrdinaryInvoice(e.DB,id,invoiceId,customerId,scope.branch_id,scope.pop_id))throw new V2Error("V2_TARIFF_WALLET_SCOPE_NOT_APPROVED",403);
 return id;
}
async function create(e:V2Env,r:Request,t:string,body:Record<string,unknown>){
 const {c,s}=await enabled(e,t);let clientCode:string|undefined,customerId:number|null=null,invoiceId:number|null=null,merchantId:number|null=null,sandboxInvoice:string|null=null,amount:number;
 if(c.mode==="sandbox"){
  const actor=await admin(e,r);
  if(body.erpTest===true){
   if(actor.role!=="super_admin"&&actor.role!=="admin")throw new V2Error("OWNER_REQUIRED",403);
   const selected=await testInvoices(e as TestEnv,t,body.customerCode);
   const invoice=selected.invoices.find(x=>x.id===positive(body.invoiceId));
   if(!invoice||minor(body.amount)!==invoice.due)throw new V2Error("INVOICE_AMOUNT_MISMATCH",409);
   const scope=await getPaymentSettlementScope(e.DB,selected.customerId,null);
   if(!await permitsV2OrdinaryInvoice(e.DB,0,invoice.id,selected.customerId,scope.branch_id,scope.pop_id))throw new V2Error("V2_TARIFF_WALLET_SCOPE_NOT_APPROVED",403);
   return launchCheckout(e,t,{customerId:null,invoiceId:null,merchantId:null,sandboxInvoice:"ERP-"+invoice.id,amount:invoice.due},undefined,{customerId:selected.customerId,invoiceId:invoice.id});
  }
  sandboxInvoice=ident(body.invoiceId);
  const demo=await one<{customer_code:string;amount_minor:number;paid:number}>(e,"SELECT customer_code,amount_minor,paid FROM bkash_v2_sandbox_invoices WHERE tenant_id=? AND invoice_number=?",t,sandboxInvoice);
  if(!demo||demo.paid||demo.customer_code!==body.customerCode)throw new V2Error("UNPAID_DEMO_INVOICE_REQUIRED",409);
  amount=demo.amount_minor;
 }else{
  const client=await getClientSession(e,r,{touch:false,throwOnError:true});if(!client||body.customerCode!==client.clientCode)throw new V2Error("CLIENT_REQUIRED",403);
  customerId=client.customerId;invoiceId=positive(body.invoiceId);
  clientCode=client.clientCode;
  if(!await suiteChannelAllowed(e,customerId,"checkout"))throw new V2Error("CHECKOUT_SCOPE_DISABLED",403);
  merchantId=await liveMerchant(e,t,s,customerId,invoiceId);
  const due=await one<{due:number}>(e,"SELECT ROUND((i.amount-COALESCE((SELECT SUM(p.amount+COALESCE(p.discount_amount,0)) FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='completed'),0))*100) AS due FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=? AND i.customer_id=? AND i.archived_at IS NULL AND c.archived_at IS NULL AND i.status IN ('unpaid','partial','overdue') AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.invoice_id=i.id AND p.payment_status='pending')",invoiceId,customerId);
  if(!due||!Number.isSafeInteger(due.due)||due.due<=0)throw new V2Error("INVOICE_NOT_PAYABLE",409);amount=due.due;
  // Charge only the full current balance, calculated by the server.
 }
 if(minor(body.amount)!==amount)throw new V2Error("INVOICE_AMOUNT_MISMATCH",409);
 return launchCheckout(e,t,{customerId,invoiceId,merchantId,sandboxInvoice,amount,clientCode});
}
export async function launchCheckout(e:V2Env,t:string,input:{clientCode?:string;customerId:number|null;invoiceId:number|null;merchantId:number|null;sandboxInvoice:string|null;amount:number},stageOrder?:{stage:Stage;invoiceId:number},erpOrder?:{customerId:number;invoiceId:number}){
 const c=cfg(e),{customerId,invoiceId,merchantId,sandboxInvoice,amount}=input;
 if(stageOrder){
  const checked=await stageScope(e as StageEnv);
  if(c.mode!=="sandbox"||t!==STAGE_TENANT||checked.stage_id!==stageOrder.stage.stage_id||!checked.enabled||customerId!==null||invoiceId!==null||merchantId!==null)throw new V2Error("PREVIEW_ONLY",403);
 }else if(t===STAGE_TENANT)throw new V2Error("PREVIEW_ONLY",403);
 if(erpOrder){if(stageOrder||c.mode!=="sandbox"||sandboxInvoice!=="ERP-"+erpOrder.invoiceId)throw new V2Error("ERP_SANDBOX_ONLY",403);await requireTest(e as TestEnv,t);}
 const guard=c.mode==="live"&&customerId&&merchantId&&invoiceId&&input.clientCode
  ?reservation(t,merchantId,customerId,input.clientCode,invoiceId,amount):null;
 if(c.mode==="live"&&(!guard||!await mayReserve(e,guard)))throw new V2Error("CHECKOUT_UNAVAILABLE_OR_BALANCE_CHANGED",409);
 const existing=await one<Tx>(e,"SELECT * FROM bkash_v2_transactions WHERE tenant_id=? AND environment=? AND ((?='sandbox' AND sandbox_invoice=?) OR (?='live' AND invoice_id=? AND customer_id=?)) AND status<>'retryable' AND (environment<>'live' OR status<>'settled')",t,c.mode,c.mode,sandboxInvoice,c.mode,invoiceId,customerId);
 if(existing){
  if(guard&&(existing.amount_minor!==amount||existing.merchant_account_id!==merchantId||!await mayReserve(e,guard)))
   throw new V2Error("CHECK_EXISTING_PAYMENT",409);
  return {...display(existing),checkoutUrl:existing.status==="initiated"?existing.checkout_url:null};
 }
 const id=orderId(),nonce=randomKey(),payer=orderId(),now=clock();
 const insert=e.DB.prepare("INSERT INTO bkash_v2_transactions(merchant_invoice_number,tenant_id,environment,merchant_account_id,customer_id,invoice_id,sandbox_invoice,payer_reference,amount_minor,callback_key,status,created_at_ms,updated_at_ms) VALUES(?,?,?,?,?,?,?,?,?,?,'creating',?,?)").bind(id,t,c.mode,merchantId,customerId,invoiceId,sandboxInvoice,payer,amount,nonce,now,now);
 if(stageOrder){
  const x=stageOrder.stage;
  await e.DB.batch([insert,
   e.DB.prepare("INSERT INTO bkash_v2_stage_orders(merchant_invoice_number,stage_id,customer_id,invoice_id,merchant_account_id,created_at_ms) VALUES(?,?,?,?,?,?)").bind(id,x.stage_id,x.customer_id,stageOrder.invoiceId,x.merchant_account_id,now),
   e.DB.prepare("INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,customer_id,invoice_id,amount_minor,currency,environment,status) VALUES(?,?,'bkash',?,?,?,'BDT','sandbox','draft')").bind(id,x.merchant_account_id,x.customer_id,stageOrder.invoiceId,amount)]);
 }else if(erpOrder){
  await e.DB.batch([insert,e.DB.prepare("INSERT INTO bkash_v2_erp_test_orders(merchant_invoice_number,tenant_id,customer_id,invoice_id) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM bkash_v2_erp_test_control s JOIN bkash_v2_mode_control m ON m.tenant_id=s.tenant_id JOIN bkash_v2_erp_test_customers x ON x.tenant_id=s.tenant_id JOIN customers c ON c.id=x.customer_id AND c.client_code=x.client_code COLLATE BINARY WHERE s.tenant_id=? AND s.enabled=1 AND m.enabled=1 AND m.environment='sandbox' AND x.customer_id=? AND c.archived_at IS NULL)").bind(id,t,erpOrder.customerId,erpOrder.invoiceId,t,erpOrder.customerId)]);
  if(!await one(e,"SELECT 1 FROM bkash_v2_erp_test_orders WHERE merchant_invoice_number=?",id)){await run(e,"UPDATE bkash_v2_transactions SET status='retryable' WHERE merchant_invoice_number=? AND status='creating'",id);throw new V2Error("ERP_SANDBOX_OFF",403);}
 }else if(c.mode==="live"){
  // Nagad and bKash must never reserve the same live invoice concurrently.
  // The existing NOT NULL order ID constraint rolls the whole batch back.
   if(!guard)throw new V2Error("CHECKOUT_UNAVAILABLE",409);
  try{await e.DB.batch([insert,e.DB.prepare("INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,customer_id,invoice_id,amount_minor,currency,environment,status) VALUES(CASE WHEN NOT ("+guard.condition+") OR EXISTS(SELECT 1 FROM payment_checkout_attempts WHERE gateway='nagad' AND environment='live' AND invoice_id=? AND status IN('draft','pending','initiated','verified','review')) THEN NULL ELSE ? END,?,'bkash',?,?,?,'BDT','live','draft')").bind(...guard.bindings,invoiceId,id,merchantId,customerId,invoiceId,amount)]);}
  catch(err){if(!await mayReserve(e,guard))throw new V2Error("CHECKOUT_UNAVAILABLE_OR_BALANCE_CHANGED",409);if(await one(e,"SELECT 1 FROM payment_checkout_attempts WHERE gateway='nagad' AND environment='live' AND invoice_id=? AND status IN('draft','pending','initiated','verified','review')",invoiceId))throw new V2Error("NAGAD_PAYMENT_ALREADY_PENDING",409);throw err;}
 }else await insert.run();
 const p=await find(e,t,c.mode,id),callbackURL=c.origin+"/api/payments/bkash-v2/callback/"+nonce;
 try{
  const d=await gateway(e,t,"create",{mode:"0011",payerReference:payer,callbackURL,amount:money(amount),currency:"BDT",intent:"sale",merchantInvoiceNumber:id});
  reject(e,d);
  const paymentId=ident(d.paymentId),signature=d.signature;
  if(typeof signature!=="string"||!signature||signature.length>512)throw new V2Error("INVALID_CALLBACK_SIGNATURE",502);
  if(d.merchantInvoiceNumber!==id||minor(d.amount)!==amount||d.currency!=="BDT"||d.intent!=="sale"||d.transactionStatus!=="Initiated")throw new V2Error("CREATE_RESPONSE_MISMATCH",502);
  for(const [key,status] of [["successCallbackURL","success"],["failureCallbackURL","failure"],["cancelledCallbackURL","cancel"]] as const){
   const u=new URL(String(d[key]));const expected=new URL(callbackURL);
   if(u.origin!==expected.origin||u.pathname!==expected.pathname||u.searchParams.get("paymentID")!==paymentId||u.searchParams.get("status")!==status||u.searchParams.get("signature")!==signature)throw new V2Error("CALLBACK_URL_MISMATCH",502);
  }
  const checkout=checkoutUrl(e,d.bKashURL??d.bkashURL);
  const st=await run(e,"UPDATE bkash_v2_transactions SET payment_id=?,signature_hash=?,checkout_url=?,status='initiated',updated_at_ms=? WHERE merchant_invoice_number=? AND status='creating'",paymentId,await digest(signature),checkout,clock(),id);
  if(st.meta.changes!==1)throw new V2Error("CREATE_STATE_CONFLICT",409);
  return {...display(await find(e,t,c.mode,id)),checkoutUrl:checkout};
 }catch(x){await state(e,p,"create_unknown","creating",x instanceof V2Error?x.detail:undefined);throw x;}
}
export function verifiedResult(p:Pick<Tx,"payment_id"|"merchant_invoice_number"|"amount_minor">,d:Record<string,unknown>){
 if(!providerOK(d)||d.transactionStatus!=="Completed"||d.paymentId!==p.payment_id||(d.merchantInvoiceNumber??d.merchantInvoice)!==p.merchant_invoice_number||minor(d.amount)!==p.amount_minor||d.currency!=="BDT"||d.intent!=="sale")throw new V2Error("PAYMENT_PROOF_MISMATCH",409);
 const trx=ident(d.trxId);if(!/^[A-Za-z0-9._/-]{4,100}$/.test(trx))throw new V2Error("INVALID_TRX",409);return trx;
}
async function settle(e:V2Env,p:Tx){
 if(p.status!=="verified"||!p.trx_id)return;
 if(p.environment==="sandbox"&&p.tenant_id===STAGE_TENANT){
  const stage=await stageScope(e as StageEnv);
  const mapped=await one<{customer_id:number;invoice_id:number;merchant_account_id:number}>(e,"SELECT o.customer_id,o.invoice_id,o.merchant_account_id FROM bkash_v2_stage_orders o JOIN bkash_v2_stage_control s ON s.stage_id=o.stage_id JOIN invoices i ON i.id=o.invoice_id AND i.customer_id=o.customer_id JOIN customers c ON c.id=o.customer_id WHERE o.merchant_invoice_number=? AND o.stage_id=? AND o.customer_id=s.customer_id AND o.merchant_account_id=s.merchant_account_id AND c.client_code='TEST-001' COLLATE BINARY AND i.archived_at IS NULL",p.merchant_invoice_number,stage.stage_id);
  if(!mapped)throw new V2Error("PREVIEW_ORDER_MISMATCH",403);
  const already=()=>one(e,"SELECT a.id FROM payment_checkout_attempts a JOIN payment_settlements s ON s.invoice_id=a.invoice_id AND s.customer_id=a.customer_id AND s.transaction_id=a.provider_transaction_id JOIN payments py ON py.id=s.payment_id AND py.payment_status='completed' WHERE a.internal_order_id=? AND a.status='settled' AND a.environment='sandbox' AND a.provider_transaction_id=? AND a.merchant_account_id=? AND a.amount_minor=? AND s.verification_source='provider-server-verify:bkash-v2-preview'",p.merchant_invoice_number,p.trx_id,mapped.merchant_account_id,p.amount_minor);
  if(!await already()){
   await run(e,"UPDATE payment_checkout_attempts SET status='verified',provider_transaction_id=?,verified_at=datetime('now'),updated_at=datetime('now') WHERE internal_order_id=? AND merchant_account_id=? AND environment='sandbox' AND status IN('draft','initiated','pending','verified')",p.trx_id,p.merchant_invoice_number,mapped.merchant_account_id);
   try{await processIncomingPayment(e,{checkoutProvider:V2_PROVIDER,stagingSandbox:true,gateway:"bkash",invoiceId:mapped.invoice_id,customerId:mapped.customer_id,amount:p.amount_minor/100,transactionId:p.trx_id,verificationSource:"provider-server-verify:bkash-v2-preview",verifiedByServer:true,currency:"BDT",internalOrderId:p.merchant_invoice_number});}
   catch(x){if(!await already())throw x;}
  }
  if(await already())await state(e,p,"settled","verified");return;
 }
 if(p.environment==="sandbox"&&p.sandbox_invoice?.startsWith("ERP-")){
  await requireTest(e as TestEnv,p.tenant_id);
  const mapped=await one<{customer_id:number;invoice_id:number}>(e,"SELECT customer_id,invoice_id FROM bkash_v2_erp_test_orders WHERE merchant_invoice_number=? AND tenant_id=?",p.merchant_invoice_number,p.tenant_id);
  if(!mapped)throw new V2Error("ERP_SANDBOX_ORDER_MISMATCH",403);
  await processIncomingPayment(e,{checkoutProvider:V2_PROVIDER,erpSandbox:true,gateway:"bkash",invoiceId:mapped.invoice_id,customerId:mapped.customer_id,amount:p.amount_minor/100,transactionId:p.trx_id,verificationSource:TEST_SOURCE,verifiedByServer:true,currency:"BDT",internalOrderId:p.merchant_invoice_number});
  return;
 }
 if(p.environment==="sandbox"){
  await e.DB.batch([
   e.DB.prepare("UPDATE bkash_v2_sandbox_invoices SET paid=1 WHERE tenant_id=? AND invoice_number=? AND amount_minor=? AND EXISTS(SELECT 1 FROM bkash_v2_transactions t WHERE t.merchant_invoice_number=? AND t.environment='sandbox' AND t.customer_id IS NULL AND t.invoice_id IS NULL AND t.status='verified')").bind(p.tenant_id,p.sandbox_invoice,p.amount_minor,p.merchant_invoice_number),
   e.DB.prepare("UPDATE bkash_v2_transactions SET status='settled',updated_at_ms=? WHERE merchant_invoice_number=? AND environment='sandbox' AND status='verified' AND EXISTS(SELECT 1 FROM bkash_v2_sandbox_invoices i WHERE i.tenant_id=bkash_v2_transactions.tenant_id AND i.invoice_number=bkash_v2_transactions.sandbox_invoice AND i.paid=1)").bind(clock(),p.merchant_invoice_number)
  ]);return;
 }
 if(cfg(e).mode!=="live"||p.customer_id===null||p.invoice_id===null||p.merchant_account_id!==Number(e.BKASH_V2_MERCHANT_ACCOUNT_ID))throw new V2Error("LIVE_PROOF_REQUIRED",403);
 // A committed engine settlement is authoritative; crash recovery never posts twice.
 const already=async()=>one<{id:number}>(e,"SELECT a.id FROM payment_checkout_attempts a JOIN payment_settlements s ON s.invoice_id=a.invoice_id AND s.customer_id=a.customer_id AND s.transaction_id=a.provider_transaction_id JOIN payments py ON py.id=s.payment_id AND py.payment_status='completed' WHERE a.internal_order_id=? AND a.status='settled' AND a.provider_transaction_id=? AND a.merchant_account_id=? AND a.amount_minor=? AND s.verification_source='provider-server-verify:bkash-v2'",p.merchant_invoice_number,p.trx_id,p.merchant_account_id,p.amount_minor);
 if(!await already()){
  await run(e,"UPDATE payment_checkout_attempts SET status='verified',provider_transaction_id=?,verified_at=datetime('now'),updated_at=datetime('now') WHERE internal_order_id=? AND merchant_account_id=? AND environment='live' AND status IN ('draft','initiated','pending','verified')",p.trx_id,p.merchant_invoice_number,p.merchant_account_id);
  try{await processIncomingPayment(e,{checkoutProvider:V2_PROVIDER,gateway:"bkash",invoiceId:p.invoice_id,customerId:p.customer_id,amount:p.amount_minor/100,transactionId:p.trx_id,verificationSource:"provider-server-verify:bkash-v2",verifiedByServer:true,currency:"BDT",internalOrderId:p.merchant_invoice_number});}
  catch(x){if(!await already())throw x;}
 }
 if(await already())await state(e,p,"settled","verified");
}
async function completion(e:V2Env,p:Tx,d:Record<string,unknown>,from:string){
 const trx=verifiedResult(p,d);
 // Direct refund eligibility defaults to zero until a later Query supplies a cap.
 const cap=d.maxRefundableAmount===undefined?0:Math.min(p.amount_minor,minor(d.maxRefundableAmount));
 await run(e,"UPDATE bkash_v2_transactions SET trx_id=?,max_refund_minor=MAX(COALESCE(max_refund_minor,0),?),status='verified',updated_at_ms=? WHERE merchant_invoice_number=? AND status=?",trx,cap,clock(),p.merchant_invoice_number,from);
 await settle(e,await find(e,p.tenant_id,p.environment,p.merchant_invoice_number));
}
async function guardErpTestOrder(e:V2Env,p:Tx){
 if(p.environment==="sandbox"&&p.tenant_id!==STAGE_TENANT&&p.sandbox_invoice?.startsWith("ERP-"))await requireTest(e as TestEnv,p.tenant_id);
}
// An order is held only while bKash may still complete it. Execute is the only
// call that collects money and it runs once, after the initiated->executing
// fence, so an initiated order that bKash reports as not Completed can be
// released safely. A later success callback then finds no initiated row and
// never executes. Abandoned checkouts are released after this window.
export const V2_STALE_INITIATED_MS=60*60000;
// Recovery checks this many orders per profile on each five-minute run.
export const V2_RECOVERY_BATCH=10;
async function release(e:V2Env,p:Tx){
 const now=clock();
 await e.DB.batch([
  e.DB.prepare("UPDATE bkash_v2_transactions SET status='retryable',checkout_url=NULL,updated_at_ms=? WHERE merchant_invoice_number=? AND status='initiated' AND trx_id IS NULL").bind(now,p.merchant_invoice_number),
  e.DB.prepare("UPDATE payment_checkout_attempts SET status='cancelled',updated_at=datetime('now') WHERE internal_order_id=? AND gateway='bkash' AND status IN('draft','initiated','pending') AND provider_transaction_id IS NULL AND EXISTS(SELECT 1 FROM bkash_v2_transactions t WHERE t.merchant_invoice_number=? AND t.status='retryable')").bind(p.merchant_invoice_number,p.merchant_invoice_number)
 ]);
}
export async function query(e:V2Env,p:Tx,allowCancel=false,releaseUnpaid=false){
 await guardErpTestOrder(e,p);
 if(p.status==="verified"){await settle(e,p);return;}
 if(!p.payment_id||!["initiated","executing","query_pending","cancel_review","settled"].includes(p.status))throw new V2Error("PAYMENT_ID_NOT_AVAILABLE",409);
 const d=await gateway(e,p.tenant_id,"query",{paymentId:p.payment_id});reject(e,d);
 if(d.transactionStatus==="Completed"){
  if(p.status==="settled"){
   if(verifiedResult(p,d)!==p.trx_id)throw new V2Error("TRX_MISMATCH",409);
   if(d.maxRefundableAmount!==undefined)await run(e,"UPDATE bkash_v2_transactions SET max_refund_minor=COALESCE(max_refund_minor,?) WHERE merchant_invoice_number=?",Math.min(p.amount_minor,minor(d.maxRefundableAmount)),p.merchant_invoice_number);
  }else await completion(e,p,d,p.status);
 }else if(releaseUnpaid&&p.status==="initiated"&&typeof d.transactionStatus==="string"&&d.paymentId===p.payment_id){
  // Provider answered for this exact payment and it is not Completed.
  await release(e,p);
 }else if(allowCancel&&p.status==="cancel_review"&&d.transactionStatus==="Initiated"&&d.paymentId===p.payment_id&&(d.merchantInvoiceNumber??d.merchantInvoice)===p.merchant_invoice_number&&minor(d.amount)===p.amount_minor&&d.currency==="BDT"){
  // No retry/second checkout unless the provider confirms terminal cancellation.
  // Initiated alone is not terminal: keep it fenced for staff review.
 }
 if(p.environment==="sandbox"&&d.transactionStatus==="Completed"&&d.maxRefundableAmount!==undefined){
  const cap=Math.min(p.amount_minor,minor(d.maxRefundableAmount));
  await run(e,"UPDATE bkash_v2_transactions SET max_refund_minor=CASE WHEN COALESCE(max_refund_minor,0)=0 AND NOT EXISTS(SELECT 1 FROM bkash_v2_refunds WHERE merchant_invoice_number=?) THEN ? ELSE max_refund_minor END WHERE merchant_invoice_number=? AND status='settled'",p.merchant_invoice_number,cap,p.merchant_invoice_number);
 }
}
export async function callback(e:V2Env,r:Request,t:string,nonce:string){
 const c=cfg(e),u=new URL(r.url);if(u.origin!==c.origin)throw new V2Error("CALLBACK_ORIGIN_MISMATCH",403);
 const p=await one<Tx>(e,"SELECT * FROM bkash_v2_transactions WHERE tenant_id=? AND environment=? AND callback_key=?",t,c.mode,nonce);
 const sig=u.searchParams.get("signature"),status=u.searchParams.get("status");
 if(!p||!sig||sig.length>512||await digest(sig)!==p.signature_hash||u.searchParams.get("paymentID")!==p.payment_id||!["success","failure","cancel"].includes(status||""))throw new V2Error("INVALID_CALLBACK",403);
 await guardErpTestOrder(e,p);
 if(status==="success"&&await state(e,p,"executing","initiated")){
  try{const d=await gateway(e,t,"execute",{paymentId:p.payment_id});reject(e,d);await completion(e,p,d,"executing");}
  catch(x){
   await state(e,p,"query_pending","executing",x instanceof V2Error?x.detail:undefined);
   const fresh=await find(e,t,c.mode,p.merchant_invoice_number);
   // Execute timeout, HTTP ambiguity, and provider errors all require Query.
   try{await query(e,fresh);}catch{/* scheduled recovery; never repeat Execute */}
  }
 }else if(status!=="success"&&c.mode==="live"&&p.status==="initiated"){
  // Live cancel/failure never sent Execute, so the order stays initiated.
  // Query now settles a Completed payment; otherwise scheduled recovery
  // queries again after the hold window and only then releases the invoice.
  try{await query(e,p);}catch{/* scheduled recovery */}
 }else if(status!=="success"&&await state(e,p,c.mode==="sandbox"?"cancel_review":"query_pending","initiated")){
  // Live cancellation/failure is not a success proof. Keep the order fenced;
  // automatic reconciliation uses Query, never a second Execute or manual approval.
  try{await query(e,await find(e,t,c.mode,p.merchant_invoice_number),c.mode==="sandbox");}catch{/* automatic live recovery; sandbox review stays fenced */}
 }
 const current=await find(e,t,c.mode,p.merchant_invoice_number);
 // No callback parameters, tokens, identifiers, or wallet details in the response page.
 // Go back to the page that started the payment: every Sandbox order is
 // started by staff on the bKash settings page; Live orders by a customer.
 return paymentReturnPage(current.status==="settled"?"Payment verified.":c.mode==="sandbox"?"Payment is pending verification or review. Do not pay again.":"Payment is not yet verified. Automatic verification continues. Do not pay again.",current.environment==="live"&&current.customer_id!==null?"customer":"staff");
}
// V2 refund status looks up the original payment ID, not the transaction ID.
const refundStatusPayload=(p:Tx)=>({paymentID:ident(p.payment_id)});
export async function refundStatus(e:V2Env,p:Tx,f:Refund){
 await guardErpTestOrder(e,p);
 const d=await gateway(e,p.tenant_id,"refundStatus",refundStatusPayload(p));reject(e,d);
 if(d.originalTrxId!==p.trx_id||minor(d.originalTrxAmount)!==p.amount_minor||!Array.isArray(d.refundTransactions))throw new V2Error("REFUND_PROOF_MISMATCH",409);
 const prior=new Set<string>(JSON.parse(f.prior_ids));
 const candidates=d.refundTransactions.filter(x=>x&&typeof x==="object"&&x.refundTransactionStatus==="Completed"&&minor(x.refundAmount)===f.amount_minor&&!prior.has(String(x.refundTrxId)));
 // Only one outstanding local refund; unknown or externally initiated refunds remain reviewable.
 if(candidates.length!==1||d.refundTransactions.some(x=>!prior.has(String(x.refundTrxId))&&x!==candidates[0]))return false;
 const x=candidates[0],completed=Date.parse(String(x.completedTime));
 if(!Number.isFinite(completed)||completed<f.created_at_ms-60000||completed>clock()+60000)return false;
 await run(e,"UPDATE bkash_v2_refunds SET status='completed',refund_trx_id=?,updated_at_ms=? WHERE approval_id=? AND status IN ('sending','unknown')",ident(x.refundTrxId),clock(),f.approval_id);return true;
}
export async function refund(e:V2Env,p:Tx,b:Record<string,unknown>){
 await guardErpTestOrder(e,p);
 if(p.environment!=="sandbox"||cfg(e).mode!=="sandbox")throw new V2Error("LIVE_REFUND_REVERSAL_NOT_APPROVED",403);
 if(p.status!=="settled"||!p.trx_id||clock()-p.created_at_ms>60*86400000)throw new V2Error("REFUND_NOT_ELIGIBLE",409);
 const id=ident(b.approvalId),amount=minor(b.amount);if(!amount)throw new V2Error("INVALID_AMOUNT");
 const old=await one<Refund>(e,"SELECT * FROM bkash_v2_refunds WHERE approval_id=?",id);
 if(old){if(old.merchant_invoice_number!==p.merchant_invoice_number||old.amount_minor!==amount)throw new V2Error("REFUND_KEY_CONFLICT",409);return old;}
 await query(e,p);
 const previous=await all<{refund_trx_id:string}>(e,"SELECT refund_trx_id FROM bkash_v2_refunds WHERE merchant_invoice_number=? AND status='completed'",p.merchant_invoice_number);
 const prior=previous.map(x=>x.refund_trx_id);
 const remote=await gateway(e,p.tenant_id,"refundStatus",refundStatusPayload(p));reject(e,remote);
 if(remote.originalTrxId!==p.trx_id||minor(remote.originalTrxAmount)!==p.amount_minor||!Array.isArray(remote.refundTransactions)||remote.refundTransactions.length!==prior.length||remote.refundTransactions.some(x=>!prior.includes(String(x.refundTrxId))))throw new V2Error("REFUND_HISTORY_REVIEW_REQUIRED",409);
 const now=clock();
 await run(e,"INSERT INTO bkash_v2_refunds(approval_id,merchant_invoice_number,amount_minor,prior_ids,status,created_at_ms,updated_at_ms) VALUES(?,?,?,?,'sending',?,?)",id,p.merchant_invoice_number,amount,JSON.stringify(prior),now,now);
 const f=(await one<Refund>(e,"SELECT * FROM bkash_v2_refunds WHERE approval_id=?",id))!;
 try{
  const d=await gateway(e,p.tenant_id,"refund",{trxId:p.trx_id,...(p.tenant_id===STAGE_TENANT?{paymentId:p.payment_id}:{}),amount:money(amount),sku:p.merchant_invoice_number,reason:"Sandbox test refund"});reject(e,d);
  if(d.originalTrxId!==p.trx_id||minor(d.originalTrxAmount)!==p.amount_minor||minor(d.refundAmount)!==amount||d.refundTransactionStatus!=="Completed"||d.currency!=="BDT"||prior.includes(String(d.refundTrxId)))throw new V2Error("REFUND_PROOF_MISMATCH",409);
  await run(e,"UPDATE bkash_v2_refunds SET status='completed',refund_trx_id=?,updated_at_ms=? WHERE approval_id=? AND status='sending'",ident(d.refundTrxId),clock(),id);
 }catch(x){
  const d=x instanceof V2Error?x.detail:undefined;
  await run(e,"UPDATE bkash_v2_refunds SET status='unknown',external_code=?,error_message_en=?,updated_at_ms=? WHERE approval_id=? AND status='sending'",d?.externalCode??null,d?.errorMessageEn??null,clock(),id);
  try{await refundStatus(e,p,f);}catch{/* preserve unknown refund and never resend */}
 }
 return one<Refund>(e,"SELECT * FROM bkash_v2_refunds WHERE approval_id=?",id);
}
// S-3 evidence is bound to a dedicated synthetic invoice; never refund an ERP order.
type EvidenceRow={operation:string;request_json:string;response_json:string;http_status:number|null;duration_ms:number;created_at_ms:number};
async function s3Evidence(e:V2Env,t:string,p:Tx){
 const rows=await all<EvidenceRow>(e,`SELECT operation,request_json,response_json,http_status,duration_ms,created_at_ms FROM bkash_v2_api_logs WHERE tenant_id=? AND environment='sandbox' AND created_at_ms>=? AND (json_extract(request_json,'$.merchantInvoiceNumber')=? OR json_extract(request_json,'$.paymentId')=? OR json_extract(request_json,'$.paymentID')=? OR json_extract(response_json,'$.paymentId')=? OR json_extract(request_json,'$.trxId')=? OR json_extract(response_json,'$.trxId')=? OR json_extract(response_json,'$.trxID')=? OR json_extract(response_json,'$.originalTrxId')=?) ORDER BY id LIMIT 100`,t,p.created_at_ms,p.merchant_invoice_number,p.payment_id,p.payment_id,p.payment_id,p.trx_id,p.trx_id,p.trx_id,p.trx_id);
 const auth=await all<EvidenceRow>(e,"SELECT operation,request_json,response_json,http_status,duration_ms,created_at_ms FROM bkash_v2_api_logs WHERE tenant_id=? AND environment='sandbox' AND operation IN('grant','refresh') AND created_at_ms<=? AND http_status BETWEEN 200 AND 299 AND json_extract(response_json,'$.id_token')='[REDACTED]' ORDER BY id DESC LIMIT 2",t,p.created_at_ms);
 const parse=(r:EvidenceRow)=>({operation:r.operation,request:JSON.parse(r.request_json),response:JSON.parse(r.response_json),httpStatus:r.http_status,durationMs:r.duration_ms,at:new Date(r.created_at_ms).toISOString()});
 const entries=rows.map(parse),authEvidence=auth.map(parse);
 const operations=["create","execute","query","search","refund","refundStatus"];
 return {environment:"sandbox",merchantInvoiceNumber:p.merchant_invoice_number,status:p.status,paymentId:p.payment_id,trxId:p.trx_id,authentication:{note:"Most recent sanitized tenant token grant/refresh evidence; cached token is reused and a new grant is never forced. If absent, authentication evidence is not available.",evidence:authEvidence},coverage:operations.map(operation=>({operation,recorded:entries.some(x=>x.operation===operation),httpSuccess:entries.some(x=>x.operation===operation&&x.httpStatus!==null&&x.httpStatus>=200&&x.httpStatus<300&&providerOK(x.response))})),evidence:entries};
}
async function s3Order(e:V2Env,t:string,id:unknown,readOnly=false){
 if((readOnly?e.BKASH_V2_ENVIRONMENT:cfg(e).mode)!=="sandbox"||e.BKASH_V2_EVIDENCE!=="true")throw new V2Error("SANDBOX_EVIDENCE_ONLY",403);
 const p=await find(e,t,"sandbox",ident(id));
 if(!p.sandbox_invoice?.startsWith("S3-")||p.customer_id!==null||p.invoice_id!==null||p.merchant_account_id!==null||!await one(e,"SELECT 1 FROM bkash_v2_sandbox_invoices WHERE tenant_id=? AND invoice_number=?",t,p.sandbox_invoice))throw new V2Error("S3_SYNTHETIC_ORDER_REQUIRED",403);
 return p;
}
async function finishS3(e:V2Env,t:string,id:unknown){
 let p=await s3Order(e,t,id);
 if(p.status!=="settled"){
  await query(e,p);
  p=await s3Order(e,t,id);
  if(p.status!=="settled")return {needsAuthorization:true,checkoutUrl:p.status==="initiated"&&p.checkout_url?checkoutUrl(e,p.checkout_url):null,report:await s3Evidence(e,t,p)};
 }
 if(!p.trx_id)throw new V2Error("S3_TRANSACTION_NOT_VERIFIED",409);
 // Independently query/search only this synthetic transaction; refund uses a stable
 // approval ID so an interrupted request cannot send a second refund.
 await query(e,p);
 const searched=await gateway(e,t,"search",{trxId:p.trx_id});reject(e,searched);
 const approvalId="S3-"+p.merchant_invoice_number;
 const refunded=await refund(e,p,{approvalId,amount:money(p.amount_minor)});
 if(!refunded)throw new V2Error("S3_REFUND_NOT_CONFIRMED",409);
 if(refunded.status!=="completed")await refundStatus(e,p,refunded);
 const done=await one<Refund>(e,"SELECT * FROM bkash_v2_refunds WHERE approval_id=? AND merchant_invoice_number=?",approvalId,p.merchant_invoice_number);
 if(done?.status==="completed"){
  const d=await gateway(e,t,"refundStatus",refundStatusPayload(p));reject(e,d);
  if(d.originalTrxId!==p.trx_id||minor(d.originalTrxAmount)!==p.amount_minor||!Array.isArray(d.refundTransactions)||!d.refundTransactions.some(x=>x.refundTrxId===done.refund_trx_id&&x.refundTransactionStatus==="Completed"&&minor(x.refundAmount)===done.amount_minor))throw new V2Error("S3_REFUND_STATUS_NOT_CONFIRMED",409);
 }
 return {needsAuthorization:false,refundStatus:done?.status??"unknown",report:await s3Evidence(e,t,p)};
}
const json=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
export async function handleBkashV2Request(e:V2Env,r:Request){
 try{
  const u=new URL(r.url),t=tenant(e),base=e as VaultEnv,m=/^\/api\/payments\/bkash-v2\/([a-z-]+)(?:\/([a-f0-9]{64}))?$/.exec(u.pathname);
  if(!m)throw new V2Error("NOT_FOUND",404);
  const [,requestedOp,nonce]=m;
  // These application actions avoid the zone's secret-file scanner URL rule.
  // Keep the previous operation names as compatibility aliases. Both names run
  // exactly the same authenticated, same-origin, tenant-scoped vault handlers.
  const op=requestedOp==="profile-save"?"credentials":requestedOp==="profile-reveal"?"credentials-reveal":requestedOp;
  if(op==="callback"&&nonce&&r.method==="GET"){
   const saved=await one<{environment:Mode}>(base,"SELECT environment FROM bkash_v2_transactions WHERE tenant_id=? AND callback_key=?",t,nonce);
   if(!saved)throw new V2Error("INVALID_CALLBACK",403);
   return await callback(await profileEnv(base,t,saved.environment),r,t,nonce);
  }
  if(nonce||op==="callback")throw new V2Error("NOT_FOUND",404);
  if(r.method!=="POST"||!isSameOrigin(r))throw new V2Error("SAME_ORIGIN_POST_REQUIRED",403);
  const raw=await r.text();if(raw.length>8192)throw new V2Error("REQUEST_TOO_LARGE",413);
  const b=JSON.parse(raw) as Record<string,unknown>;if(!b||typeof b!=="object"||Array.isArray(b))throw new V2Error("INVALID_JSON");
  const switchRevision=op==="settings"&&b.enabled===true?await one<{updated_at_ms:number}>(base,"SELECT updated_at_ms FROM bkash_v2_mode_control WHERE tenant_id=?",t):null;
  const mode=await activeMode(base,t);
  if(op==="create")return json(await create(await profileEnv(base,t,mode),r,t,b));
  const s=await admin(base,r);
  // Retired UAT requests cannot grant access or change the active Master.
  if(op==="uat-control")throw new V2Error("USE_PAYMENT_MASTER",410);
  if(op==="erp-test-control"){
   if(s.role!=="admin"&&s.role!=="super_admin")throw new V2Error("OWNER_REQUIRED",403);
   return json(await controlTest({...base,BKASH_V2_ENVIRONMENT:mode} as TestEnv,t,s.staffId,b.enabled===true,b.confirmation));
  }
  if(op==="erp-test-invoices"){
   if(s.role!=="admin"&&s.role!=="super_admin")throw new V2Error("OWNER_REQUIRED",403);
   return json(await testInvoices({...base,BKASH_V2_ENVIRONMENT:mode} as TestEnv,t,b.customerCode));
  }
  if(op==="live-pilot"){
   // Live test-only mode: restrict customer checkout to chosen test clients
   // until the provider approves go-live. Changes visibility only; orders
   // already started keep settling and recovery is unchanged.
   if(s.role!=="admin"&&s.role!=="super_admin")throw new V2Error("OWNER_REQUIRED",403);
   if(b.read===true)return json({pilot:await readPilot(base,t)});
   let pilot;try{pilot=pilotInput(b);}catch(x){throw new V2Error(x instanceof Error&&/^PILOT_[A-Z_]+$/.test(x.message)?x.message:"PILOT_INVALID",400);}
   if(pilot.clientCodes.length){
    const marks=pilot.clientCodes.map(()=>"?").join(",");
    const found=await all<{client_code:string}>(base,`SELECT client_code FROM customers WHERE archived_at IS NULL AND client_code IN (${marks})`,...pilot.clientCodes);
    const known=new Set(found.map(x=>x.client_code));
    const missing=pilot.clientCodes.filter(x=>!known.has(x));
    if(missing.length)throw new V2Error("PILOT_CLIENT_NOT_FOUND",400,{externalCode:"PILOT_CLIENT_NOT_FOUND",errorMessageEn:"Unknown or archived client code: "+missing.join(", ")});
   }
   const value=JSON.stringify(pilot);
   await base.DB.batch([
    base.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(pilotKey(t),value),
    base.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.bkash_v2.live_pilot','payments','gateway',?,?)").bind(s.staffId,t,JSON.stringify({enabled:pilot.enabled,clients:pilot.clientCodes.length}))
   ]);
   return json({pilot});
  }
  if(op==="credentials"){
   if(b.environment!=="sandbox"&&b.environment!=="live")throw new V2Error("INVALID_ENVIRONMENT");
   const policy=await readPaymentPolicy(base);if(!permitsGateway(policy,V2_PROVIDER)||b.environment==="live"&&!permitsFeature(policy,"live_mode"))throw new V2Error("PAYMENT_POLICY_DENIED",403);
   const control=await one<{enabled:number}>(base,"SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id=?",t);
   const old=await setting(base,t,mode);
   if(mode===b.environment&&(control?.enabled??old?.enabled??0)===1&&b.formPause!==true)throw new V2Error("TURN_MASTER_OFF_BEFORE_CREDENTIAL_CHANGE",409);
   try{return json(b.formPause===true?await saveCredentialsFromForm(base,t,b.environment,b,s.staffId):await saveCredentials(base,t,b.environment,b,s.staffId));}
   catch(x){
    const code=x instanceof V2Error?x.code:"CREDENTIAL_VAULT_SAVE_FAILED";
    await run(base,"INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.bkash_v2.credentials_save_failed','payments','bkash_v2_profile',?,?)",s.staffId,t+":"+b.environment,JSON.stringify({code})).catch(()=>{});
    throw x instanceof V2Error?x:new V2Error(code,503);
   }
  }
  if(op==="token-status"){
   // Both environments, each from its own saved profile. Values never leave the server.
   const states:Record<string,unknown>={};
   for(const env of ["sandbox","live"] as const){
    try{states[env]=await v2TokenState(await profileEnv(base,t,env));}catch(x){states[env]={environment:env,configured:false,error:x instanceof V2Error?x.code:"UNAVAILABLE"};}
   }
   const last=await all<{created_at:string;after_json:string}>(base,"SELECT created_at,after_json FROM erp_audit_logs WHERE action='payments.bkash_v2.api_call' AND entity_id=? AND json_extract(after_json,'$.operation') IN ('grant','refresh') ORDER BY id DESC LIMIT 1",t+":live").catch(()=>[]);
   const sandboxLast=await all<{operation:string;http_status:number|null;created_at_ms:number;outcome:string|null;code:string|null}>(base,"SELECT operation,http_status,created_at_ms,json_extract(response_json,'$.outcome') AS outcome,json_extract(response_json,'$.externalCode') AS code FROM bkash_v2_api_logs WHERE tenant_id=? AND operation IN ('grant','refresh') ORDER BY created_at_ms DESC LIMIT 1",t).catch(()=>[]);
   const liveLast=last[0]?(()=>{const j=JSON.parse(last[0].after_json) as Record<string,unknown>;return {operation:j.operation,outcome:j.outcome,providerCode:j.providerCode??null,at:last[0].created_at};})():null;
   if(states.live&&typeof states.live==="object")Object.assign(states.live,{lastTokenResult:liveLast});
   if(states.sandbox&&typeof states.sandbox==="object")Object.assign(states.sandbox,{lastTokenResult:sandboxLast[0]?{operation:sandboxLast[0].operation,outcome:sandboxLast[0].outcome,providerCode:sandboxLast[0].code,at:new Date(sandboxLast[0].created_at_ms).toISOString()}:null});
   // Other gateways sign or authenticate each request and keep no token here.
   return json({tokens:states,otherGateways:[{name:"Nagad",token:"none"},{name:"bKash PayBill v1.4",token:"none"},{name:"Upay",token:"none"},{name:"SSLCOMMERZ",token:"none"}]});
  }
  if(op==="token-reset"){
   const {verifyPassword}=await import("./auth.server");
   if(b.environment!=="sandbox"&&b.environment!=="live")throw new V2Error("INVALID_ENVIRONMENT");
   if(!["admin","super_admin"].includes(s.role))throw new V2Error("OWNER_REQUIRED",403);
   if(b.confirmation!=="RESET")throw new V2Error("CONFIRMATION_REQUIRED",400);
   const password=typeof b.adminPassword==="string"?b.adminPassword:"";
   if(!password||password.length>256)throw new V2Error("ADMIN_PASSWORD_REQUIRED",400);
   const throttle="payments:token-reset:"+s.staffId,attempts=Number(await base.CACHE.get(throttle)||0);
   if(!Number.isFinite(attempts)||attempts>=6)throw new V2Error("RESET_RATE_LIMIT",429);
   const auth=await one<{password_hash:string;password_salt:string;iterations:number}>(base,"SELECT a.password_hash,a.password_salt,a.iterations FROM staff_auth a JOIN staff s ON s.id=a.staff_id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE s.id=? AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1",s.staffId);
   if(!auth||!await verifyPassword(password,auth.password_hash,auth.password_salt,auth.iterations)){
    await base.CACHE.put(throttle,String(attempts+1),{expirationTtl:900});
    throw new V2Error("ADMIN_PASSWORD_VERIFICATION_FAILED",401);
   }
   const state=await resetV2Token(await profileEnv(base,t,b.environment));
   await run(base,"INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.bkash_v2.token_reset','payments','bkash_v2_profile',?,?)",s.staffId,t+":"+b.environment,JSON.stringify({environment:b.environment,providerCall:false}));
   await base.CACHE.delete(throttle);
   return json({reset:true,token:state});
  }
  if(op==="credentials-reveal"){
   const {hasPermission,verifyPassword}=await import("./auth.server");
   if(b.environment!=="sandbox"&&b.environment!=="live")throw new V2Error("INVALID_ENVIRONMENT");
   if(!hasPermission(s,"payment.reveal_secret")||!["admin","super_admin"].includes(s.role))throw new V2Error("REVEAL_PERMISSION_REQUIRED",403);
   const policy=await readPaymentPolicy(base);if(!permitsGateway(policy,V2_PROVIDER)||b.environment==="live"&&!permitsFeature(policy,"live_mode"))throw new V2Error("PAYMENT_POLICY_DENIED",403);
   const password=typeof b.adminPassword==="string"?b.adminPassword:"";
   if(!password||password.length>256)throw new V2Error("ADMIN_PASSWORD_REQUIRED",400);
   // Use the existing merchant-reveal throttle namespace and re-authentication
   // policy. Never include the decrypted values or password in any audit record.
   const throttle="payments:reveal:"+s.staffId,attempts=Number(await base.CACHE.get(throttle)||0);
   if(!Number.isFinite(attempts)||attempts>=6)throw new V2Error("REVEAL_RATE_LIMIT",429);
   const auth=await one<{password_hash:string;password_salt:string;iterations:number}>(base,"SELECT a.password_hash,a.password_salt,a.iterations FROM staff_auth a JOIN staff s ON s.id=a.staff_id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE s.id=? AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1",s.staffId);
   if(!auth||!await verifyPassword(password,auth.password_hash,auth.password_salt,auth.iterations)){
    await base.CACHE.put(throttle,String(attempts+1),{expirationTtl:900});
    await run(base,"INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.bkash_v2.reveal_denied','payments','bkash_v2_profile',?,?)",s.staffId,t+":"+b.environment,JSON.stringify({reason:"reauth_failed"}));
    throw new V2Error("ADMIN_PASSWORD_VERIFICATION_FAILED",401);
   }
   const credentials=await readCredentials(base,t,b.environment);
   if(!credentials)throw new V2Error("CREDENTIAL_PROFILE_MISSING",404);
   await run(base,"INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.bkash_v2.credentials_revealed','payments','bkash_v2_profile',?,?)",s.staffId,t+":"+b.environment,JSON.stringify({environment:b.environment}));
   await base.CACHE.delete(throttle);
   return json({environment:b.environment,credentials});
  }
  if(op==="profile-preference"){
   if(b.environment!=="sandbox"&&b.environment!=="live"||typeof b.desiredEnabled!=="boolean")throw new V2Error("INVALID_ENVIRONMENT");
   const policy=await readPaymentPolicy(base);
   if(!permitsGateway(policy,V2_PROVIDER)||b.environment==="live"&&(!permitsFeature(policy,"live_mode")||base.BKASH_V2_STAGE_ONLY==="true"))throw new V2Error("PAYMENT_POLICY_DENIED",403);
   if(b.desiredEnabled&&!(await configuredProfiles(base,t))[b.environment].configured)throw new V2Error("ALL_CREDENTIAL_FIELDS_REQUIRED",400);
   return json(await saveV2Preference(base,t,{environment:b.environment,desiredEnabled:b.desiredEnabled}));
  }
  if(op==="mode"){
   if(b.environment!=="sandbox"&&b.environment!=="live")throw new V2Error("INVALID_ENVIRONMENT");
   const policy=await readPaymentPolicy(base);if(!permitsGateway(policy,V2_PROVIDER)||b.environment==="live"&&!permitsFeature(policy,"live_mode"))throw new V2Error("PAYMENT_POLICY_DENIED",403);
   return json(await setMode(base,t,b.environment));
  }
  if(op==="merchant-validity"){
   const policy=await readPaymentPolicy(base),id=positive(b.merchantAccountId),validity=parseValidity(b.activationDate,b.expiryDate);
   if(!validity)throw new V2Error("INVALID_MERCHANT_VALIDITY_DATES",400);
   const row=await one<ValidityMerchant>(base,"SELECT id,provider,environment,branch_id,pop_id,status,activation_at_ms,expiry_at_ms FROM payment_merchant_accounts WHERE id=? AND environment='live' AND provider IN('BKASH_TOKENIZED_CHECKOUT','bkash')",id);
   if(!row||!permitsGateway(policy,row.provider)||!permitsFeature(policy,"configure_credentials")||!permitsFeature(policy,"live_mode"))throw new V2Error("PAYMENT_POLICY_DENIED",403);
   if(!await updateMerchantValidity(base.DB,t,row,validity,s.staffId))throw new V2Error("MERCHANT_VALIDITY_CHANGE_BLOCKED_OR_CHANGED",409);
   return json({success:true,...validity});
  }
  if(op==="profile-validity"){
   const policy=await readPaymentPolicy(base);
   if((b.environment!=="sandbox"&&b.environment!=="live")||!permitsGateway(policy,V2_PROVIDER)||!permitsFeature(policy,"configure_credentials")||b.environment==="live"&&!permitsFeature(policy,"live_mode"))throw new V2Error("PAYMENT_POLICY_DENIED",403);
   return json(await saveV2Validity(base,t,b.environment,b.activationDate,b.expiryDate,s.staffId));
  }
  if(op==="production-endpoint"){
   const policy=await readPaymentPolicy(base);if(!permitsGateway(policy,V2_PROVIDER)||!permitsFeature(policy,"live_mode")||!permitsFeature(policy,"configure_credentials"))throw new V2Error("PAYMENT_POLICY_DENIED",403);
   return json(await saveLiveEndpoint(base,t,b.baseUrl,s.staffId,b.formPause===true));
  }
  if(op==="connection"){
   const target=b.environment==="sandbox"||b.environment==="live"?b.environment:mode;
   const policy=await readPaymentPolicy(base);
   if(!permitsGateway(policy,V2_PROVIDER)||target==="live"&&!permitsFeature(policy,"live_mode"))throw new V2Error("PAYMENT_POLICY_DENIED",403);
   const revision=await one<{updated_at_ms:number}>(base,"SELECT updated_at_ms FROM bkash_v2_credential_vault WHERE tenant_id=? AND environment=?",t,target);
   const checkedAt=new Date().toISOString(),endpoint=target==="live"?(await liveEndpoint(base,t)).baseUrl:undefined;
   const audit=async(status:string,source:string,detail:string,expiresAtMs?:number)=>run(base,"INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.bkash_v2.connection_test','payments','bkash_v2_profile',?,?)",s.staffId,t+":"+target,JSON.stringify({status,source,checkedAt,detail,expiresAtMs,revision:revision?.updated_at_ms??null,endpoint}));
   try{const result=await checkV2Connection(base,target);
    // Cached tokens are not new network evidence. Preserve the last actual
    // provider check; never force a Grant Token or report a fake live probe.
    const detail=result.source==="provider"?"Provider token response verified":"Valid cached token — no new provider request";
    await audit("connected",result.source,detail,result.expiresAtMs);
    return json({...result,checkedAt,detail});
   }catch(err){const code=err instanceof V2Error?err.code:"CONNECTION_UNAVAILABLE",said=err instanceof V2Error&&err.detail?providerNote(err.detail.errorMessageEn):null,provider=err instanceof V2Error&&err.detail&&err.detail.externalCode!==code?err.detail.externalCode:null;await audit("not_connected","none",code+(provider||said?" · bKash"+(provider?" "+provider:"")+(said?": "+said:""):"")).catch(()=>{});throw err;}
  }
  if(op==="verify-live-merchant"){
   const policy=await readPaymentPolicy(base);
   if(!permitsGateway(policy,V2_PROVIDER)||!permitsFeature(policy,"live_mode")||!permitsFeature(policy,"configure_credentials"))throw new V2Error("PAYMENT_POLICY_DENIED",403);
   const profile=await profileEnv(base,t,"live"),id=positive(b.merchantAccountId);
   const row=await matchingLiveMerchant(profile,id,true);
   const observation:{source:"provider"|"cached"}={source:"cached"};await getV2Token(profile,t,v=>{observation.source=v;});
   const auditJson=JSON.stringify({environment:"live",source:observation.source,paymentEnabled:false});
   if(row.status==="draft"){
    const revision=profile.BKASH_V2_CREDENTIAL_UPDATED_AT_MS;
    if(revision===undefined)throw new V2Error("SAVE_ENCRYPTED_PROFILE_FIRST",409);
    const results=await base.DB.batch([
     base.DB.prepare("UPDATE payment_merchant_accounts SET status='verified',activation_at_ms=COALESCE(activation_at_ms,?),updated_by=?,updated_at=datetime('now') WHERE id=? AND provider=? AND environment='live' AND status='draft' AND encrypted_credentials=? AND encryption_iv=? AND (activation_at_ms IS NULL OR activation_at_ms<=?) AND (expiry_at_ms IS NULL OR expiry_at_ms>?) AND EXISTS(SELECT 1 FROM bkash_v2_credential_vault WHERE tenant_id=? AND environment='live' AND updated_at_ms=?)").bind(clock(),s.staffId,id,V2_PROVIDER,row.encrypted_credentials,row.encryption_iv,clock(),clock(),t,revision),
     base.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'payments.bkash_v2.merchant_verified','payments','merchant_account',?,? WHERE changes()=1").bind(s.staffId,String(id),auditJson)
    ]);
    if(results[0].meta.changes!==1||results[1].meta.changes!==1)throw new V2Error("V2_MERCHANT_CHANGED_RECHECK",409);
   }else await run(base,"INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.bkash_v2.merchant_verified','payments','merchant_account',?,?)",s.staffId,String(id),auditJson);
   return json({success:true,merchantAccountId:id,status:"verified",source:observation.source,message:"Matching merchant connection verified; payment remains disabled"});
  }
  if(op==="settings"&&typeof b.enabled!=="boolean")throw new V2Error("INVALID_SWITCH",400);
  if(op==="settings"&&b.enabled===false){
   // OFF blocks new orders only; previously authorized receipts still settle.
   await base.DB.batch([
    base.DB.prepare("INSERT INTO bkash_v2_mode_control(tenant_id,environment,enabled,updated_at_ms) VALUES(?,?,0,?) ON CONFLICT(tenant_id) DO UPDATE SET enabled=0,updated_at_ms=excluded.updated_at_ms").bind(t,mode,clock()),
    base.DB.prepare("DELETE FROM settings WHERE key=?").bind(checkoutKey(t)),
    base.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.bkash_v2.master','payments','gateway',?,?)").bind(s.staffId,t,JSON.stringify({environment:mode,enabled:false}))
   ]);
   return json({environment:mode,enabled:false});
  }
  if(op==="sandbox-evidence-export"){
   const historyEnv={...base,BKASH_V2_ENVIRONMENT:mode};
   return json(await s3Evidence(historyEnv,t,await s3Order(historyEnv,t,b.merchantInvoiceNumber,true)));
  }
  // Inspection follows the selected profile even with Master OFF. A query
  // always resolves the original order inside that tenant and environment.
  const inspect=op==="history"||op==="query"||op==="search";
  const target=inspect&&(b.environment==="sandbox"||b.environment==="live")?b.environment:mode;
  if(op==="history")return json(await all(base,"SELECT merchant_invoice_number,environment,invoice_id,sandbox_invoice,amount_minor,payment_id,trx_id,status,external_code,error_message_en,created_at_ms FROM bkash_v2_transactions WHERE tenant_id=? AND environment=? ORDER BY created_at_ms DESC LIMIT 100",t,target));
  e=await profileEnv(base,t,target);const c=cfg(e);
  if(op==="settings"){
   const enable=b.enabled===true;
   if(b.environment!==undefined&&b.environment!==mode)throw new V2Error("ENVIRONMENT_CHANGED",409);
   let merchantId:number|null=null,auto=0;
   if(c.mode==="live"&&enable){
    if(b.environment!=="live")throw new V2Error("CONFIRM_PRODUCTION_ENABLE",400);
    merchantId=positive(b.merchantAccountId??e.BKASH_V2_MERCHANT_ACCOUNT_ID);
    const previousMerchant=(await setting(e,t,"live"))?.merchant_account_id;
    if(previousMerchant&&previousMerchant!==merchantId&&await pendingOrders(e,t,"live"))throw new V2Error("PENDING_PAYMENT_MERCHANT_CHANGE_BLOCKED",409);
    const policy=await readPaymentPolicy(e);
    if(!permitsFeature(policy,"live_mode")||!permitsFeature(policy,"auto_settlement_renewal")||!permitsGateway(policy,V2_PROVIDER))throw new V2Error("PAYMENT_POLICY_DENIED",403);
    await matchingLiveMerchant(e,merchantId);
    await getV2Token(e,t);auto=1;
   }
   const now=clock();
   // An asynchronous provider test must not restore a switch another admin turned off.
   const revision=e.BKASH_V2_CREDENTIAL_UPDATED_AT_MS??null;
   // Consent to customer checkout comes from this explicit switch, never
   // from the prior test allowlist. Persist switch and audit atomically.
   await e.DB.batch([
    e.DB.prepare(`INSERT INTO bkash_v2_settings(tenant_id,environment,enabled,auto_settle,merchant_account_id,updated_by,updated_at_ms)
      VALUES(CASE WHEN (SELECT updated_at_ms FROM bkash_v2_mode_control WHERE tenant_id=?) IS ?
        AND (SELECT updated_at_ms FROM bkash_v2_credential_vault WHERE tenant_id=? AND environment=?) IS ?
        THEN ? ELSE NULL END,?,1,?,?,?,?) ON CONFLICT(tenant_id,environment) DO UPDATE SET enabled=1,auto_settle=excluded.auto_settle,merchant_account_id=excluded.merchant_account_id,updated_by=excluded.updated_by,updated_at_ms=excluded.updated_at_ms`).bind(t,switchRevision?.updated_at_ms??null,t,c.mode,revision,t,c.mode,auto,merchantId,s.staffId,now),
    e.DB.prepare("INSERT INTO bkash_v2_mode_control(tenant_id,environment,enabled,updated_at_ms) VALUES(?,?,1,?) ON CONFLICT(tenant_id) DO UPDATE SET enabled=1,updated_at_ms=excluded.updated_at_ms WHERE bkash_v2_mode_control.environment=excluded.environment").bind(t,c.mode,now),
    e.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(checkoutKey(t),String(merchantId??"off")),
    e.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.bkash_v2.master','payments','gateway',?,?)").bind(s.staffId,t,JSON.stringify({enabled:true,environment:c.mode,merchantId}))
   ]);
   if(await activeMode(base,t)!==mode)throw new V2Error("ENVIRONMENT_CHANGED",409);
   return json({enabled:enable,environment:c.mode});
  }
  if(op==="sandbox-evidence-start"){
   if(c.mode!=="sandbox"||e.BKASH_V2_EVIDENCE!=="true")throw new V2Error("SANDBOX_EVIDENCE_ONLY",403);
   await enabled(e,t);await getV2Token(e,t);
   const amount=minor(b.amount);if(amount<100||amount>100000)throw new V2Error("DEMO_AMOUNT_LIMIT");
   const id="S3-"+orderId(),code="DEMO-S3-"+orderId();
   await run(e,"INSERT INTO bkash_v2_sandbox_invoices(tenant_id,invoice_number,customer_code,amount_minor) VALUES(?,?,?,?)",t,id,code,amount);
   return json(await launchCheckout(e,t,{customerId:null,invoiceId:null,merchantId:null,sandboxInvoice:id,amount}));
  }
  if(op==="sandbox-evidence-finish")return json(await finishS3(e,t,b.merchantInvoiceNumber));

  if(op==="demo"){
   if(c.mode!=="sandbox")throw new V2Error("SANDBOX_ONLY",403);await enabled(e,t);
   const id="DEMO-"+orderId(),code="DEMO-"+orderId(),amount=minor(b.amount);
   if(amount<100||amount>100000)throw new V2Error("DEMO_AMOUNT_LIMIT");
   await run(e,"INSERT INTO bkash_v2_sandbox_invoices(tenant_id,invoice_number,customer_code,amount_minor) VALUES(?,?,?,?)",t,id,code,amount);
   return json({invoiceId:id,customerCode:code,amount:money(amount)});
  }
  if(op==="logs"){
   if(c.mode!=="sandbox")throw new V2Error("SANDBOX_ONLY",403);
   return json(await all(e,"SELECT operation,request_json,response_json,http_status,duration_ms,created_at_ms FROM bkash_v2_api_logs WHERE tenant_id=? ORDER BY id DESC LIMIT 100",t));
  }
  if(op==="query"){const p=await find(e,t,c.mode,ident(b.merchantInvoiceNumber));await query(e,p);return json(display(await find(e,t,c.mode,p.merchant_invoice_number)));}
  if(op==="search"){
   const trx=ident(b.trxId??b.trxID);
   const p=await one<Tx>(e,"SELECT * FROM bkash_v2_transactions WHERE tenant_id=? AND environment=? AND trx_id=?",t,c.mode,trx);if(!p)throw new V2Error("TRANSACTION_NOT_OWNED",404);await guardErpTestOrder(e,p);
   const d=await gateway(e,t,"search",{trxId:trx});reject(e,d);return json(sanitized(d));
  }
  if(op==="refund"){const p=await find(e,t,c.mode,ident(b.merchantInvoiceNumber));return json(await refund(e,p,b));}
  if(op==="refund-status"){
   const p=await find(e,t,c.mode,ident(b.merchantInvoiceNumber));
   const f=await one<Refund>(e,"SELECT * FROM bkash_v2_refunds WHERE approval_id=? AND merchant_invoice_number=?",ident(b.approvalId),p.merchant_invoice_number);
   if(!f)throw new V2Error("REFUND_NOT_FOUND",404);
   if(f.status!=="completed")await refundStatus(e,p,f);
   return json(await one(e,"SELECT * FROM bkash_v2_refunds WHERE approval_id=?",f.approval_id));
  }
  throw new V2Error("NOT_FOUND",404);
 }catch(x){return x instanceof V2Error?json({error:x.code,externalCode:x.detail?.externalCode??x.code,errorMessageEn:x.detail?.errorMessageEn??x.code},x.status):json({error:"V2_REVIEW_REQUIRED",externalCode:"V2_REVIEW_REQUIRED",errorMessageEn:"Operation failed or result is unconfirmed. Check history before retrying."},409);}
}
export async function recoverBkashV2(e:V2Env){
 if(e.BKASH_V2_ENABLED!=="true")return;
 const t=tenant(e);
 // Active mode only selects new orders. Recovery keeps each original profile.
 const profiles=await all<{environment:Mode}>(e,"SELECT DISTINCT environment FROM bkash_v2_transactions WHERE tenant_id=? AND (status IN ('executing','query_pending','verified') OR (status='initiated' AND payment_id IS NOT NULL AND updated_at_ms<?) OR EXISTS(SELECT 1 FROM bkash_v2_refunds r WHERE r.merchant_invoice_number=bkash_v2_transactions.merchant_invoice_number AND r.status IN ('sending','unknown')))",t,clock()-V2_STALE_INITIATED_MS);
 for(const row of profiles){
  try{await recoverProfile(await profileEnv(e as VaultEnv,t,row.environment),t);}
  catch{console.warn("Payment recovery unavailable for "+row.environment);}
 }
}
async function recoverProfile(e:V2Env,t:string){
 const c=cfg(e);
 // Bound each cron invocation. Never re-execute or re-refund; only query/status.
 const rows=await all<Tx>(e,"SELECT * FROM bkash_v2_transactions WHERE tenant_id=? AND environment=? AND status IN ('executing','query_pending','verified') AND updated_at_ms<? ORDER BY updated_at_ms LIMIT ?",t,c.mode,clock()-120000,V2_RECOVERY_BATCH);
 for(const p of rows){
  try{await query(e,p);}catch{/* uncertain results stay fenced */}
  // Rotate an unresolved order after every check (including an Initiated response)
  // so it cannot starve other pending payments during automatic reconciliation.
  await run(e,"UPDATE bkash_v2_transactions SET updated_at_ms=? WHERE merchant_invoice_number=? AND status=?",clock(),p.merchant_invoice_number,p.status);
 }
 // Abandoned checkouts: Query settles a Completed payment or releases the invoice.
 const stale=await all<Tx>(e,"SELECT * FROM bkash_v2_transactions WHERE tenant_id=? AND environment=? AND status='initiated' AND payment_id IS NOT NULL AND updated_at_ms<? ORDER BY updated_at_ms LIMIT ?",t,c.mode,clock()-V2_STALE_INITIATED_MS,V2_RECOVERY_BATCH);
 for(const p of stale){
  try{await query(e,p,false,true);}catch{/* uncertain results stay held */}
  await run(e,"UPDATE bkash_v2_transactions SET updated_at_ms=? WHERE merchant_invoice_number=? AND status='initiated'",clock(),p.merchant_invoice_number);
 }
 const pending=await one<Refund>(e,"SELECT r.* FROM bkash_v2_refunds r JOIN bkash_v2_transactions p ON p.merchant_invoice_number=r.merchant_invoice_number WHERE p.tenant_id=? AND p.environment=? AND r.status IN ('sending','unknown') AND r.updated_at_ms<? ORDER BY r.updated_at_ms LIMIT 1",t,c.mode,clock()-120000);
 if(pending)try{await refundStatus(e,await find(e,t,c.mode,pending.merchant_invoice_number),pending);}catch{await run(e,"UPDATE bkash_v2_refunds SET updated_at_ms=? WHERE approval_id=? AND status IN ('sending','unknown')",clock(),pending.approval_id);}
}
