import {getStaffSession,hasPermission,isSameOrigin} from "./auth.server";
import {requireLicensedAction} from "./commercial-license.server";
import {paymentBranchScope} from "./payment-settings-access.server";
import {paymentPortalTenant,permitsFeature,permitsGateway,readPaymentPolicy} from "./payment-tenant-policy.server";
import {listGlobalProfiles,loadGlobalProfile,saveGlobalProfile,type GlobalMerchantDraft} from "./payment-global-profile.server";
import {encryptMerchant,decryptMerchantScoped} from "./payment-merchant-vault.server";
import {UPAY_CREDENTIAL_FIELDS,upayBaseUrl,upayProfileCredentials,upayAuthCredentials,upayCredentials,upayCheckoutUrl,upayAuth,upayInit,upayStatus,upayMoney,upayError,UpayError,UPAY_PROVIDER,UPAY_SANDBOX_BASE,type UpayEvidence,type UpayMode} from "./upay-provider.server";
import {controlDefault,readUpay,upayControl,upayControlKey,upayPrefix,upayRunKey,upayOrderId,validUpayId,upayCohortCount,upayCohortAvailable,upayTestInvoices,UPAY_TEST_LEDGER,type UpayEnv,type UpayControl,type UpayRun} from "./upay-sandbox-model.server";
const response=(value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer"}});
const err=(code:string):never=>{throw new UpayError(code)};
const now=()=>new Date().toISOString();
const revision=(p:GlobalMerchantDraft)=>p.updatedAt??p.createdAt;
const connectionKey=(t:string,id:string)=>upayPrefix(t)+"connection:"+id;
const runPrefix=(t:string)=>upayPrefix(t)+"run:";
const validProfile=(x:unknown):x is string=>typeof x==="string"&&/^[a-f0-9-]{36}$/.test(x);
type Connection={status:"connected"|"not_connected";checkedAt:string;detail:string;revision:string;steps:UpayEvidence[]};
async function put(e:UpayEnv,key:string,value:unknown){await e.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(key,JSON.stringify(value)).run();}
async function audit(e:UpayEnv,actor:number,op:string,id:string,data:unknown){await e.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'payments','upay_profile',?,?)").bind(actor,"payments.upay."+op,id,JSON.stringify(data)).run();}
async function claim(e:UpayEnv,key:string,minSpacing=30000){
 const ms=Date.now();const result=await e.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE CAST(settings.value AS INTEGER)<=?").bind(key,String(ms),ms-minSpacing).run();
 if(result.meta.changes!==1)err("UPAY_TEST_RATE_LIMIT");
}
const transport=(e:UpayEnv,t:string)=>(url:string,init:RequestInit)=>import("./payment-gateway-relay.server").then(m=>m.gatewayRelayFetch(e,t,"upay","sandbox",url,init));
async function profile(e:UpayEnv,t:string,id:unknown,environment:UpayMode){
 if(!validProfile(id))return err("UPAY_PROFILE_REQUIRED");
 return loadGlobalProfile(e,t,id,UPAY_PROVIDER,environment);
}
async function snapshot(e:UpayEnv,t:string){
 const control=await upayControl(e,t);
 const all=(await listGlobalProfiles(e,t)).filter(p=>p.provider===UPAY_PROVIDER&&(p.environment==="sandbox"||p.environment==="live"));
 const profiles=await Promise.all(all.map(async p=>{
  const observation=(await readUpay<Connection>(e,connectionKey(t,p.id)))?.value;
  let configured=false,checkoutReady=false,apiBaseUrl=p.environment==="sandbox"?UPAY_SANDBOX_BASE:"";
  let fieldConfigured:Record<string,boolean>={};
  try{
   const saved=(await profile(e,t,p.id,p.environment as UpayMode)).values;
   fieldConfigured=Object.fromEntries(UPAY_CREDENTIAL_FIELDS.map(k=>[k,!!saved[k]?.trim()]));
   apiBaseUrl=upayBaseUrl(saved.apiBaseUrl,p.environment as UpayMode);
   const credentials=upayProfileCredentials(saved,p.environment as UpayMode);
   configured=true;checkoutReady=UPAY_CREDENTIAL_FIELDS.every(k=>!!credentials[k])&&!!apiBaseUrl;
  }catch{/* Preserve encrypted profile and expose only safe field-presence flags. */}
  return {...p,configured,checkoutReady,apiBaseUrl,fieldConfigured,connection:configured&&observation?.revision===revision(p)?observation:undefined};
 }));
 return {control,profiles,cohortCount:await upayCohortCount(e,t)};
}
const checkoutScope=(t:string,id:string)=>["upay-sandbox-checkout",t,id] as const;
async function publicRun(e:UpayEnv,t:string,r:UpayRun){
 let checkoutUrl:string|undefined;
 if(r.checkout&&r.status==="checkout_ready"&&e.PAYMENT_CREDENTIAL_ENCRYPTION_KEY)try{
  checkoutUrl=upayCheckoutUrl((await decryptMerchantScoped(r.checkout,e.PAYMENT_CREDENTIAL_ENCRYPTION_KEY,checkoutScope(t,r.id))).url);
 }catch{/* never redirect to an unverified URL */}
 let receiptId:number|undefined;
 if(r.status==="settled"&&r.paymentKey)receiptId=(await e.DB.prepare("SELECT id FROM payments WHERE transaction_id=? AND payment_method='upay'").bind(r.paymentKey).first<{id:number}>())?.id;
 return {provider:"upay",environment:"sandbox",txnId:r.id,invoiceId:r.invoiceRef,amount:upayMoney(r.amountMinor),currency:"BDT",kind:r.kind,status:r.status,createdAt:r.createdAt,updatedAt:r.updatedAt,sessionId:r.sessionId,error:r.error,steps:r.steps,settlement:r.kind==="erp"?(r.status==="settled"?"ERP Sandbox — approved test invoice paid":"ERP Sandbox — not settled"):"Synthetic — no ERP bill changed",receiptId,checkoutUrl};
}
async function listRuns(e:UpayEnv,t:string,before:unknown){
 if(before!==undefined&&!validUpayId(before))return err("UPAY_INVALID_HISTORY_CURSOR");
 const prefix=runPrefix(t);
 const rows=(await e.DB.prepare("SELECT value FROM settings WHERE substr(key,1,?)=? AND length(key)=? AND key<? ORDER BY key DESC LIMIT 51").bind(prefix.length,prefix,prefix.length+24,prefix+(before??"999999999999999999999999")).all<{value:string}>()).results;
 const runs=rows.slice(0,50).map(r=>JSON.parse(r.value) as UpayRun);
 return {runs:await Promise.all(runs.map(r=>publicRun(e,t,r))),nextBefore:rows.length>50?runs.at(-1)?.id:null};
}
async function activeSandbox(e:UpayEnv,t:string){
 const ctrl=await upayControl(e,t);
 if(ctrl.environment!=="sandbox"||!ctrl.enabled||!validProfile(ctrl.profileId))return err("UPAY_SANDBOX_DISABLED");
 const p=await profile(e,t,ctrl.profileId,"sandbox");
 if(revision(p.metadata)!==ctrl.revision)return err("UPAY_PROFILE_CHANGED");
 return {ctrl,p,c:upayCredentials(p.values,"sandbox")};
}
async function begin(e:UpayEnv,t:string,origin:string,body:Record<string,unknown>){
 const {ctrl,p,c}=await activeSandbox(e,t);
 const kind=body.kind==="erp"?"erp":"synthetic";
 if(kind==="erp"&&!ctrl.erpEnabled)return err("UPAY_ERP_SANDBOX_OFF");
 let amountMinor=1000,customerId:number|undefined,customerCode:string|undefined,invoiceId:number|undefined;
 if(kind==="erp"){
  const v=await upayTestInvoices(e,t,body.customerCode);
  const found=v.invoices.find(i=>i.id===body.invoiceId);
  if(!found)return err("UPAY_TEST_INVOICE_NOT_FOUND");
  amountMinor=found.due;customerId=v.customerId;customerCode=v.customerCode;invoiceId=found.id;
  // Reject currently active live/other test checkout reservations. The final
  // atomic settlement also re-checks the exact remaining due and pending cash.
  const other=await e.DB.prepare("SELECT 1 AS busy WHERE EXISTS(SELECT 1 FROM payment_checkout_attempts WHERE invoice_id=? AND status IN ('creating','initiated','executing','verified','pending')) OR EXISTS(SELECT 1 FROM bkash_v2_erp_test_orders o JOIN bkash_v2_transactions b ON b.merchant_invoice_number=o.merchant_invoice_number WHERE o.invoice_id=? AND b.status NOT IN ('settled','cancelled','failed','retryable')) OR EXISTS(SELECT 1 FROM settings WHERE substr(key,1,?)=? AND json_valid(value) AND json_extract(value,'$.invoiceId')=? AND json_extract(value,'$.status') IN ('creating','checkout_ready','verifying','verified','review'))").bind(invoiceId,invoiceId,runPrefix(t).length,runPrefix(t),invoiceId).first();
  if(other)return err("UPAY_INVOICE_PAYMENT_PENDING");
 }
 if(!origin.startsWith("https://"))return err("UPAY_HTTPS_REQUIRED");
 if(!e.PAYMENT_CREDENTIAL_ENCRYPTION_KEY)return err("UPAY_VAULT_UNAVAILABLE");
 // Cross-isolate admission protects double-clicks without a new schema.
 await claim(e,upayPrefix(t)+"start:"+p.metadata.id,60000);
 const id=upayOrderId(),r:UpayRun={id,invoiceRef:id,profileId:p.metadata.id,revision:revision(p.metadata),createdAt:now(),updatedAt:now(),kind,amountMinor,status:"creating",customerId,customerCode,invoiceId,steps:[]};
 const encoded=JSON.stringify(r);
 const reserved=kind==="erp"?await e.DB.prepare("INSERT INTO settings(key,value,updated_at) SELECT ?,?,datetime('now') WHERE NOT EXISTS(SELECT 1 FROM settings WHERE substr(key,1,?)=? AND json_valid(value) AND json_extract(value,'$.invoiceId')=? AND json_extract(value,'$.status') IN ('creating','checkout_ready','verifying','verified','review'))").bind(upayRunKey(t,id),encoded,runPrefix(t).length,runPrefix(t),invoiceId).run():await e.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now'))").bind(upayRunKey(t,id),encoded).run();
 if(reserved.meta.changes!==1)return err("UPAY_INVOICE_PAYMENT_PENDING");
 try{
  const fetcher=transport(e,t),token=await upayAuth(c,fetcher,r.steps);
  // Recheck mode/profile before initiating the payment.
  const active=await activeSandbox(e,t);
  if(active.ctrl.profileId!==r.profileId||active.ctrl.revision!==r.revision||(kind==="erp"&&!active.ctrl.erpEnabled))return err("UPAY_SANDBOX_DISABLED");
  // The guide documents a browser redirect, not signed callback proof. Return
  // to the authenticated ERP screen and verify explicitly server-to-server.
  const result=await upayInit(c,token,{txnId:id,invoiceId:r.invoiceRef,amountMinor},origin+"/payments?provider=UPAY_CHECKOUT",fetcher,r.steps);
  r.sessionId=result.sessionId;
  r.checkout=await encryptMerchant({url:result.checkoutUrl},e.PAYMENT_CREDENTIAL_ENCRYPTION_KEY,checkoutScope(t,id));
  r.status="checkout_ready";
 }catch(error){r.error=upayError(error);r.status=r.steps.some(x=>x.step==="Merchant Payment Init")?"review":"failed";}
 r.updatedAt=now();await put(e,upayRunKey(t,id),r);
 return publicRun(e,t,r);
}
async function verify(e:UpayEnv,t:string,id:unknown){
 if(!validUpayId(id))return err("UPAY_TEST_ORDER_REQUIRED");
 const key=upayRunKey(t,id),stored=await readUpay<UpayRun>(e,key);
 if(!stored)return err("UPAY_TEST_NOT_FOUND");
 const r=stored.value;
 if(r.status==="settled"||r.kind==="synthetic"&&r.status==="verified")return publicRun(e,t,r);
 const {ctrl,p,c}=await activeSandbox(e,t);
 if(ctrl.profileId!==r.profileId||revision(p.metadata)!==r.revision)return err("UPAY_TEST_PROFILE_CHANGED");
 if(r.kind==="erp"&&!ctrl.erpEnabled)return err("UPAY_ERP_SANDBOX_OFF");
 if(r.status==="verified"&&r.kind==="erp"){
  await (await import("./payment-settlement.server")).processUpaySandboxPayment(e,t,id);
  return publicRun(e,t,(await readUpay<UpayRun>(e,key))!.value);
 }
 if(!r.sessionId||!["checkout_ready","review","verifying"].includes(r.status))return err("UPAY_TEST_NOT_VERIFIABLE");
 if(r.lastVerify&&Date.now()-r.lastVerify<90000)return err("UPAY_TEST_RATE_LIMIT");
 r.status="verifying";r.lastVerify=Date.now();r.updatedAt=now();
 const claimValue=JSON.stringify(r);const claimed=await e.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=?").bind(claimValue,key,stored.raw).run();
 if(claimed.meta.changes!==1)return err("UPAY_TEST_BUSY");
 try{
  const fetcher=transport(e,t),token=await upayAuth(c,fetcher,r.steps);
  await upayStatus(c,token,{txnId:r.id,invoiceId:r.invoiceRef,amountMinor:r.amountMinor,sessionId:r.sessionId},fetcher,r.steps);
  r.status="verified";delete r.error;
 }catch(error){r.status="review";r.error=upayError(error);}
 r.updatedAt=now();r.steps=r.steps.slice(-24);const saved=await e.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=?").bind(JSON.stringify(r),key,claimValue).run();if(saved.meta.changes!==1)return err("UPAY_TEST_BUSY");
 if(r.status==="verified"&&r.kind==="erp"){
  try{await (await import("./payment-settlement.server")).processUpaySandboxPayment(e,t,id);}
  catch{return {...await publicRun(e,t,r),error:"UPAY_SETTLEMENT_PENDING_REVIEW"};}
  return publicRun(e,t,(await readUpay<UpayRun>(e,key))!.value);
 }
 return publicRun(e,t,r);
}
function mode(v:unknown):UpayMode{if(v!=="sandbox"&&v!=="live")return err("UPAY_INVALID_ENVIRONMENT");return v;}
function value(body:Record<string,unknown>,name:string,max=150){
 const x=body[name];if(x===undefined)return "";
 if(typeof x!=="string")return err("UPAY_INVALID_FIELD");
 const clean=x.trim();if(clean.length>max||/[\x00-\x1f\x7f]/.test(clean))return err("UPAY_INVALID_FIELD");return clean;
}
function selectedControl(previous:UpayControl,environment:UpayMode,p:GlobalMerchantDraft):UpayControl{
 // Re-selecting the exact same verified revision must not turn payments OFF.
 if(previous.environment===environment&&previous.profileId===p.id&&previous.revision===revision(p))return previous;
 return {environment,profileId:p.id,revision:revision(p),enabled:false,erpEnabled:false};
}
async function writeControl(e:UpayEnv,t:string,previous:UpayControl,next:UpayControl){
 const priorRaw=await readUpay<UpayControl>(e,upayControlKey(t));
 if(JSON.stringify(priorRaw?.value??controlDefault)!==JSON.stringify(previous))return err("UPAY_CONTROL_CHANGED");
 const changed=priorRaw?await e.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=?").bind(JSON.stringify(next),upayControlKey(t),priorRaw.raw).run():await e.DB.prepare("INSERT OR IGNORE INTO settings(key,value,updated_at) VALUES(?,?,datetime('now'))").bind(upayControlKey(t),JSON.stringify(next)).run();
 if(changed.meta.changes!==1)return err("UPAY_CONTROL_CHANGED");
}
export async function upayAction(e:UpayEnv,request:Request,op:string){
 try{
  if(request.method!=="POST"||!isSameOrigin(request))return response({error:"Same origin POST required"},403);
  const s=await getStaffSession(e,request),t=paymentPortalTenant(e);
  if(!s||!t||!["admin","super_admin"].includes(s.role)||!hasPermission(s,"payment.configure")||!hasPermission(s,"payments.settlement.settings")||await paymentBranchScope(e,s)!==null)return response({error:"Payment administration required"},403);
  const policy=await readPaymentPolicy(e);
  if(!permitsGateway(policy,UPAY_PROVIDER)||!permitsFeature(policy,"configure_credentials"))return response({error:"Gateway denied"},403);
  if(!request.body||!request.headers.get("content-type")?.startsWith("application/json"))return response({error:"JSON required"},400);
  const reader=request.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});let raw="",size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>16384){await reader.cancel();return response({error:"Invalid request size"},413);}raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();}finally{reader.releaseLock();}
  const body=JSON.parse(raw) as Record<string,unknown>;
  if(!body||typeof body!=="object"||Array.isArray(body))return response({error:"Invalid request"},400);
  if(op==="upay-state")return response({...await snapshot(e,t),canReveal:hasPermission(s,"payment.reveal_secret")});
  if(op==="upay-history")return response(await listRuns(e,t,body.before));
  const blocked=await requireLicensedAction(e,request);if(blocked)return blocked;
  if(op==="upay-profile-save"){
   const environment=mode(body.environment);
   if(environment==="live"&&!permitsFeature(policy,"live_mode"))return err("UPAY_LIVE_POLICY_DENIED");
   const control=await upayControl(e,t);
   if(control.enabled&&environment===control.environment)return err("UPAY_DISABLE_BEFORE_EDIT");
   const existing=body.profileId?await profile(e,t,body.profileId,environment):null;
   const values={...existing?.values,...Object.fromEntries(UPAY_CREDENTIAL_FIELDS.map(k=>[k,value(body,k,k==="apiKey"?4096:150)]).filter(([,v])=>v))};
   // Normalize every merchant field, including older saved credentials, and keep
   // the editable endpoint in the same scoped encrypted vault.
   const apiBaseUrl=upayBaseUrl(body.apiBaseUrl===undefined?values.apiBaseUrl:body.apiBaseUrl,environment);
   const credentials=upayProfileCredentials({...values,apiBaseUrl},environment);
   const saved=await saveGlobalProfile(e,t,{id:existing?.metadata.id??"",provider:UPAY_PROVIDER,environment,accountName:credentials.merchantName||"upay merchant",desiredEnabled:false,values:{...values,...credentials}},s.staffId);
   return response({...await snapshot(e,t),savedProfileId:saved.id,message:"Encrypted profile saved. Test Connection is ready."});
  }
  if(op==="upay-test"){
   const environment=mode(body.environment),p=await profile(e,t,body.profileId,environment);
   if(environment==="live"&&!permitsFeature(policy,"live_mode"))return err("UPAY_LIVE_POLICY_DENIED");
   const previous=await upayControl(e,t);
   const steps:UpayEvidence[]=[];const connection:Connection={status:"not_connected",checkedAt:now(),detail:"UPAY_PRODUCTION_ENDPOINT_NOT_CONFIRMED",revision:revision(p.metadata),steps};
   if(environment==="sandbox"){
    await claim(e,upayPrefix(t)+"connection-gate:"+p.metadata.id);
    try{await upayAuth(upayAuthCredentials(p.values,environment),transport(e,t),steps);connection.status="connected";connection.detail="Authenticated merchant identity confirmed."; }
    catch(error){connection.detail=upayError(error);}
   }
   await put(e,connectionKey(t,p.metadata.id),connection);await audit(e,s.staffId,"connection_test",p.metadata.id,{environment,status:connection.status,checkedAt:connection.checkedAt,detail:connection.detail});await e.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.global_profile.connection_test','payments','global_merchant_profile',?,?)").bind(s.staffId,p.metadata.id,JSON.stringify({provider:UPAY_PROVIDER,environment,revision:connection.revision,connection:{status:connection.status,checkedAt:connection.checkedAt,detail:connection.detail}})).run();
   let message=connection.detail;
   if(connection.status==="connected"){
    // A successful authenticated MAS2001 selects the exact tested profile.
    // Never activate a profile edited or switched by another request meanwhile.
    const current=await profile(e,t,p.metadata.id,environment);
    if(revision(current.metadata)!==connection.revision)return err("UPAY_PROFILE_CHANGED_RETEST");
    const next=selectedControl(previous,environment,current.metadata);
    await writeControl(e,t,previous,next);
    await audit(e,s.staffId,"upay-test-selected",next.profileId,next);
    message="Connected · selected environment is active. "+(next.enabled?"Payment remains enabled.":"Payment can now be enabled after all checkout fields are configured.");
   }else if(connection.detail==="UPAY_DVE4001")message="UPAY_DVE4001 — provider rejected the data. Check Merchant ID and Merchant Key against the issued upay credentials.";
   return response({...await snapshot(e,t),message});
  }
  if(op==="upay-mode"||op==="upay-master"||op==="upay-erp-control"){
   const previous=await upayControl(e,t);
   let next:UpayControl={...previous};
   if(op==="upay-mode"){
    const environment=mode(body.environment);
    if(environment==="live"&&!permitsFeature(policy,"live_mode"))return err("UPAY_LIVE_POLICY_DENIED");
    const p=await profile(e,t,body.profileId,environment);
    next=selectedControl(previous,environment,p.metadata);
   }else if(op==="upay-master"){
    if(body.enabled!==true&&body.enabled!==false)return err("UPAY_INVALID_SWITCH");
    if(body.enabled){
     if((body.profileId!==undefined&&body.profileId!==previous.profileId)||(body.environment!==undefined&&body.environment!==previous.environment))return err("UPAY_SELECT_TESTED_PROFILE");
     if(previous.environment!=="sandbox")return err("UPAY_PRODUCTION_ENDPOINT_NOT_CONFIRMED");
     const p=await profile(e,t,previous.profileId,"sandbox"),observation=(await readUpay<Connection>(e,connectionKey(t,p.metadata.id)))?.value;
     upayCredentials(p.values,"sandbox");
     if(observation?.status!=="connected"||observation.revision!==revision(p.metadata)||previous.revision!==revision(p.metadata))return err("UPAY_TEST_CONNECTION_REQUIRED");
    }
    next={...previous,enabled:body.enabled,erpEnabled:body.enabled&&previous.erpEnabled};
   }else{
    if(body.enabled!==true&&body.enabled!==false)return err("UPAY_INVALID_SWITCH");
    if(body.enabled){
     if(!upayCohortAvailable(e,t)||!previous.enabled||previous.environment!=="sandbox"||!await upayCohortCount(e,t)||!permitsFeature(policy,"auto_settlement_renewal")||body.confirmation!=="APPROVE EXISTING TEST CLIENTS")return err("UPAY_ERP_TEST_APPROVAL_REQUIRED");
     await e.DB.prepare("INSERT INTO finance_accounts(account_name,account_type,status,created_by) SELECT ?,'cash','active',? WHERE NOT EXISTS(SELECT 1 FROM finance_accounts WHERE account_name=? COLLATE NOCASE)").bind(UPAY_TEST_LEDGER,s.staffId,UPAY_TEST_LEDGER).run();
    }
    next={...previous,erpEnabled:body.enabled};
   }
   // Preserve the prior provider data; only upay-specific control is changed.
   await writeControl(e,t,previous,next);
   await audit(e,s.staffId,op,next.profileId||"upay",next);
   return response({...await snapshot(e,t),message:"upay control updated."});
  }
  if(op==="upay-test-invoices")return response(await upayTestInvoices(e,t,body.customerCode));
  if(op==="upay-start")return response({run:await begin(e,t,new URL(request.url).origin,body)});
  if(op==="upay-verify")return response({run:await verify(e,t,body.txnId)});
  return response({error:"Invalid upay action"},400);
 }catch(error){return response({error:error instanceof UpayError?error.code:error instanceof Error&&/^UPAY_[A-Z0-9_]+$/.test(error.message)?error.message:"UPAY_REQUEST_FAILED"},409);}
}
