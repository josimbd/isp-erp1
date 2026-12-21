/** Tenant-scoped, explicitly requested Sandbox-only evidence. Never touches
 * customer invoices, production checkout attempts, ledger or renewal. */
import {getStaffSession,hasPermission,isSameOrigin} from "./auth.server";
import {requireLicensedAction} from "./commercial-license.server";
import {paymentBranchScope} from "./payment-settings-access.server";
import {paymentPortalTenant,permitsFeature,permitsGateway,readPaymentPolicy} from "./payment-tenant-policy.server";
import {loadGlobalProfile,listGlobalProfiles,type GlobalEnv} from "./payment-global-profile.server";
import {nagadCredentials,nagadOrderId,nagadInitialize,nagadComplete,nagadVerify,nagadCheckoutUrl,NagadError} from "./nagad-checkout-provider.server";
import {nagadProxyRoute} from "./nagad-proxy.server";
import {parseProviderObject,malformedResponsePreview} from "./payment-provider-transport.server";
const prefix=(t:string)=>"payments:nagad-sandbox:v1:"+t+":run:";
const key=(t:string,id:string)=>prefix(t)+id;
const amountMinor=1000;
type Evidence={at:string;step:string;method:string;request:Record<string,unknown>;httpStatus:number|null;response:unknown};
type Run={id:string;profileId:string;revision:string;createdAt:string;updatedAt:string;status:string;paymentReferenceId?:string;checkoutUrl?:string;trxId?:string;error?:string;steps:Evidence[];lastVerify?:number};
const safeCode=(e:unknown)=>e instanceof NagadError?e.code:"NAGAD_SANDBOX_UNAVAILABLE";
const now=()=>new Date().toISOString();
const validId=(id:unknown):id is string=>typeof id==="string"&&/^NG[A-Z0-9]{18}$/.test(id);
// Never persist full signed/encrypted envelopes, redirect URLs, keys, PINs,
// OTPs, challenge, mobile numbers, arbitrary provider messages or headers.
export function sanitizeNagadEvidence(value:unknown){
 const safe:Record<string,unknown>={};
 if(!value||typeof value!=="object"||Array.isArray(value))return safe;
 const v=value as Record<string,unknown>;
 for(const field of ["sensitiveData","signature","accountNumber","merchantCallbackURL","callBackUrl","random","challenge","merchantMobileNo","userMobileNo"])
  if(Object.hasOwn(v,field))safe[field]="[REDACTED]";
 for(const field of ["merchantId","orderId","paymentRefId","paymentReferenceId","issuerPaymentRefNo","statusCode","status","error","amount","currencyCode","currency","dateTime","acceptDateTime","paymentDateTime","paymentDate"]){
  const x=v[field];
  if(field==="error"&&typeof x==="string"&&!/^NAGAD_[A-Z0-9_]{1,60}$/.test(x))continue;
  if(field==="status"&&typeof x==="string"&&!["Success","Cancelled","Aborted","Pending","Failed","Initiated","Processing","Completed"].includes(x))continue;
  if(typeof x==="string"&&x.length<=256&&/^[A-Za-z0-9_.+\/=-]+$/.test(x))safe[field]=x;
  else if(typeof x==="number"&&Number.isFinite(x))safe[field]=x;
 }
 return safe;
}
export function report(run:Run){
 const {id,createdAt,updatedAt,status,paymentReferenceId,trxId,error,steps}=run;
 return {provider:"Nagad",environment:"sandbox",orderId:id,amount:"10.00",currency:"BDT",createdAt,updatedAt,status,paymentReferenceId,trxId,error,steps,settlement:"None — dedicated test"};
}
const publicRun=(run:Run)=>({...report(run),checkoutUrl:run.status==="checkout_ready"&&run.checkoutUrl?nagadCheckoutUrl(run.checkoutUrl,"sandbox"):undefined});
async function save(e:GlobalEnv,t:string,run:Run){
 run.updatedAt=now();
 await e.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=?").bind(JSON.stringify(run),key(t,run.id)).run();
}
async function read(e:GlobalEnv,t:string,id:string){
 const row=await e.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key(t,id)).first<{value:string}>();
 return row?{raw:row.value,run:JSON.parse(row.value) as Run}:null;
}
async function profile(e:GlobalEnv,t:string,id:string){
 const p=await loadGlobalProfile(e,t,id,"nagad","sandbox");
 return {c:nagadCredentials(p.values,"sandbox"),revision:p.metadata.updatedAt??p.metadata.createdAt};
}
function observed(transport:typeof fetch,run:Run,step:string){
 const adapter:typeof fetch=async(input,init)=>{
  const entry:Evidence={at:now(),step,method:init?.method??"GET",request:{orderId:run.id,...(step==="Complete"?{amount:"10.00",currencyCode:"050"}:{}),...(run.paymentReferenceId?{paymentReferenceId:run.paymentReferenceId}:{})},httpStatus:null,response:null};
  if(typeof init?.body==="string")try{Object.assign(entry.request,sanitizeNagadEvidence(JSON.parse(init.body)));}catch{entry.request={body:"[REDACTED]"};}
  try{
   const r=await transport(input,init);
   entry.httpStatus=r.status;
   const raw=await r.clone().text();
   try{entry.response=sanitizeNagadEvidence(parseProviderObject(raw).data);}catch{entry.response=malformedResponsePreview(raw);}
   return r;
  }catch(e){entry.response={error:safeCode(e)};throw e;}
  finally{run.steps.push(entry);run.steps=run.steps.slice(-15);}
 };
 return adapter;
}
async function begin(e:GlobalEnv,t:string,profileId:string,origin:string,clientIP:string){
 const p=await profile(e,t,profileId);
 if(!origin.startsWith("https://"))throw new NagadError("NAGAD_HTTPS_REQUIRED");
 // Atomic 60-second admission; double-click cannot issue multiple test checkouts.
 const gate=prefix(t)+"gate:"+profileId,ms=Date.now();
 const admitted=await e.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at WHERE CAST(settings.value AS INTEGER)<=?").bind(gate,String(ms),ms-60000).run();
 if(admitted.meta.changes!==1)throw new NagadError("NAGAD_TEST_RATE_LIMIT");
 const run:Run={id:nagadOrderId(),profileId,revision:p.revision,createdAt:now(),updatedAt:now(),status:"initializing",steps:[]};
 await e.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now'))").bind(key(t,run.id),JSON.stringify(run)).run();
 try{
  const route=await nagadProxyRoute(e,t,clientIP,"sandbox");
  if(!route.transport)throw new NagadError("NAGAD_SANDBOX_PROXY_REQUIRED");
  const initialized=await nagadInitialize(p.c,route.ip,run.id,observed(route.transport,run,"Initialize"));
  run.paymentReferenceId=initialized.paymentReferenceId;run.status="completing";await save(e,t,run);
  run.checkoutUrl=await nagadComplete(p.c,route.ip,run.id,amountMinor,initialized,origin+"/api/payments/nagad/callback/sandbox",observed(route.transport,run,"Complete"));
  run.status="checkout_ready";
 }catch(e){run.error=safeCode(e);run.status=run.status==="completing"?"review":"failed";}
 await save(e,t,run);
 return publicRun(run);
}
async function finish(e:GlobalEnv,t:string,id:string,clientIP:string){
 const saved=await read(e,t,id);if(!saved)throw new NagadError("NAGAD_TEST_NOT_FOUND");
 const run=saved.run;
 if(run.status==="verified")return publicRun(run);
 if(!run.paymentReferenceId||!["checkout_ready","review","verifying"].includes(run.status))throw new NagadError("NAGAD_TEST_NOT_VERIFIABLE");
 if(run.lastVerify&&Date.now()-run.lastVerify<60000)throw new NagadError("NAGAD_TEST_VERIFY_RATE_LIMIT");
 const p=await profile(e,t,run.profileId);
 if(p.revision!==run.revision)throw new NagadError("NAGAD_TEST_PROFILE_CHANGED");
 run.status="verifying";run.lastVerify=Date.now();
 const claimed=await e.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=?").bind(JSON.stringify(run),key(t,id),saved.raw).run();
 if(claimed.meta.changes!==1)throw new NagadError("NAGAD_TEST_BUSY");
 try{
  const route=await nagadProxyRoute(e,t,clientIP,"sandbox");if(!route.transport)throw new NagadError("NAGAD_SANDBOX_PROXY_REQUIRED");
  const result=await nagadVerify(p.c,route.ip,{orderId:run.id,paymentReferenceId:run.paymentReferenceId,amountMinor},observed(route.transport,run,"Verify"));
  run.trxId=result.transactionId;run.status="verified";delete run.error;
 }catch(e){run.error=safeCode(e);run.status=run.error.startsWith("NAGAD_PAYMENT_TERMINAL_")?"cancelled":"review";}
 await save(e,t,run);return publicRun(run);
}
export async function listNagadSandbox(e:GlobalEnv,t:string){
 const rows=(await e.DB.prepare("SELECT value FROM settings WHERE substr(key,1,?)=? AND length(key)=? AND json_valid(value) ORDER BY json_extract(value,'$.createdAt') DESC LIMIT 50").bind(prefix(t).length,prefix(t),prefix(t).length+20).all<{value:string}>()).results;
 return rows.map(x=>JSON.parse(x.value) as Run).filter(x=>validId(x.id)).map(publicRun);
}
export async function sandboxAccess(e:GlobalEnv,request:Request){
 const s=await getStaffSession(e,request),t=paymentPortalTenant(e);
 if(!s||!t||!["admin","super_admin"].includes(s.role)||!hasPermission(s,"payment.configure")||!hasPermission(s,"payments.settlement.settings")||await paymentBranchScope(e,s)!==null)return null;
 const policy=await readPaymentPolicy(e);
 return permitsFeature(policy,"configure_credentials")?{tenant:t,policy}:null;
}
const response=(data:unknown,status=200)=>Response.json(data,{status,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
export async function nagadSandboxAction(e:GlobalEnv,request:Request,op:string){
 if(request.method!=="POST"||!isSameOrigin(request))return response({error:"Same origin POST required"},403);
 const access=await sandboxAccess(e,request);if(!access)return response({error:"Permission required"},403);
 const t=access.tenant;
 // Collection history has read-only, minimal evidence for both provider
 // families; it cannot be used to initiate/settle any order.
 if(op==="sandbox-collection-history"){
  const bkash=permitsGateway(access.policy,"BKASH_TOKENIZED_CHECKOUT")?(await e.DB.prepare("SELECT merchant_invoice_number AS orderId,amount_minor AS amountMinor, status,trx_id AS trxId,created_at_ms AS createdAt FROM bkash_v2_transactions WHERE tenant_id=? AND environment='sandbox' ORDER BY created_at_ms DESC LIMIT 100").bind(t).all()).results:[];
  const archive=permitsGateway(access.policy,"BKASH_TOKENIZED_CHECKOUT")?(await e.DB.prepare("SELECT source_ref AS orderId, json_extract(record_json,'$.amountMinor') AS amountMinor, json_extract(record_json,'$.status') AS status, json_extract(record_json,'$.trxId') AS trxId, created_at_ms AS createdAt FROM bkash_v2_sandbox_history_archive WHERE tenant_id=? AND kind='transaction' AND json_valid(record_json) ORDER BY created_at_ms DESC LIMIT 100").bind(t).all()).results:[];
  const nagad=permitsGateway(access.policy,"nagad")?(await listNagadSandbox(e,t)).map(({orderId,amount,status,trxId,createdAt})=>({orderId,amountMinor:Number(amount)*100,status,trxId,createdAt:Date.parse(createdAt)})):[];
  return response({bkash,nagad,archive});
 }
 if(!permitsGateway(access.policy,"nagad"))return response({error:"Gateway denied"},403);
 try{
  if(op==="sandbox-history")return response({runs:await listNagadSandbox(e,t),profiles:(await listGlobalProfiles(e,t)).filter(p=>p.provider==="nagad"&&p.environment==="sandbox").map(p=>({id:p.id,name:p.accountName}))});
  const block=await requireLicensedAction(e,request);if(block)return block;
  if(!request.headers.get("content-type")?.startsWith("application/json"))return response({error:"JSON required"},400);
  if(!request.body)return response({error:"JSON required"},400);
  const reader=request.body.getReader(),decoder=new TextDecoder("utf-8",{fatal:true});let raw="",size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>1024){await reader.cancel();return response({error:"Request too large"},413);}raw+=decoder.decode(value,{stream:true});}raw+=decoder.decode();}finally{reader.releaseLock();}
  const body=JSON.parse(raw) as {profileId?:unknown;orderId?:unknown};
  if(op==="sandbox-start"&&typeof body.profileId==="string"&&/^[a-f0-9-]{36}$/.test(body.profileId))return response({run:await begin(e,t,body.profileId,new URL(request.url).origin,request.headers.get("CF-Connecting-IP")??"")});
  if(op==="sandbox-verify"&&validId(body.orderId))return response({run:await finish(e,t,body.orderId,request.headers.get("CF-Connecting-IP")??"")});
  return response({error:"Invalid Sandbox request"},400);
 }catch(e){return response({error:safeCode(e)},409);}
}
