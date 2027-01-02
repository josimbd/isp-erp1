import {suiteSettings,suiteChannelAllowed} from "./payments-suite-policy.server";
import {forwardLegacy} from "./payments-suite-proxy.server";
import {digestHex} from "./auth.server";
import {decryptMerchant, encryptMerchant} from "./payment-merchant-vault.server";
import {installationTenant} from "./installation-identity.server";
import {merchantWithinValidity, permitsFeature, permitsGateway, permitsMerchantPortal, readPaymentPolicy, type PaymentPolicyEnv} from "./payment-tenant-policy.server";
import {getPaymentSettlementScope, resolvePaybillCustomerCode, resolvePaybillOutstandingInvoices} from "./payment-settlement.server";
import {settleMatchedProviderPayment,settleMatchedProviderPaymentParts} from "./payment-unmatched-provider.server";
import {verifyProviderPayment,type InquiryResult} from "./payment-provider-verification.server";

export type V14Env = PaymentPolicyEnv & {
 BKASH_V14_VAULT_KEY?:string;
 BKASH_V14_INGRESS?:string;
 BKASH_V14_ORIGINS?:string;
 BKASH_V14_ENVIRONMENT?:string;
 BKASH_V14_MERCHANT_ACCOUNT_ID?:string;
 BKASH_V14_ISOLATED_SANDBOX?:string;
 BKASH_V14_VERIFIER?:Fetcher;
};
type Op="queryBill"|"payBill"|"searchTransaction";
type Credential={username:string;password:string;keyValue:string};
type Merchant={id:number;branch_id:number;pop_id:number|null;environment:"live"|"sandbox";activation_at_ms:number|null;expiry_at_ms:number|null};
type Profile={encrypted_credentials:string;encryption_iv:string};
type Invoice={id:number;billing_period:string|null;due_date:string|null};
type ScopedCustomer={id:number;name:string;code:string};
const provider="BKASH_PAYBILL";
const credentialPattern=/^[^\u0000-\u001f\u007f]+$/u;
const routes:ReadonlyMap<string,Op>=new Map([["/api/queryBill","queryBill"],["/api/payBill","payBill"],["/api/searchTransaction","searchTransaction"]]);
const authFields=["UserName","Password","keyValue"];
// Guide v1.4 §1.1/§1.2: the bill reference may arrive as AccNo, MeterNo,
// CustomerNo, BillNo or RefID (bKash fixes one name per biller). Exactly one
// is accepted and it is read as CustomerNo.
const referenceFields=["CustomerNo","AccNo","MeterNo","BillNo","RefID"];
const fields:Record<Op,ReadonlySet<string>>={
 queryBill:new Set([...authFields,...referenceFields,"BillMonth","Amount"]),
 payBill:new Set([...authFields,...referenceFields,"BillMonth","Amount","TrxId","PayTime","UserMobileNumber"]),
 searchTransaction:new Set([...authFields,"TrxId"]),
};
const transactionPattern=/^[A-Za-z0-9_-]{4,100}$/;
const monthPattern=/^(0[1-9]|1[0-2])((?:19|20)\d{2})$/;
const encoder=new TextEncoder();
const jsonType=(r:Request)=>r.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
const safeHeaders={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"};
const error=(code:string,msg:string,status=200,headers:HeadersInit={})=>Response.json({ErrorCode:code,ErrorMsg:msg},{status,headers:{...safeHeaders,...headers}});
const success=(data:Record<string,string>)=>Response.json({ErrorCode:"200",ErrorMsg:"Successful",...data},{headers:safeHeaders});
const notReady=()=>error("503","PayBill verification unavailable",503);
export const bkashV14Path=(path:string)=>routes.has(path);
export const bkashV14VaultReady=(env:V14Env)=>/^[a-f0-9]{64}$/i.test(env.BKASH_V14_VAULT_KEY||"");
const contract=(tenant:string)=>({provider:"bkash-paybill-v14-profile",branch_id:0,pop_id:null,environment:"receiver",account_name:tenant});
export function credentialInput(v:unknown):Credential|null{
 if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).sort().join(",")!=="keyValue,password,username")return null;
 const x=v as Credential;
 for(const k of ["username","password","keyValue"] as const)if(typeof x[k]!=="string"||x[k]!==x[k].trim()||!credentialPattern.test(x[k])||x[k].length>(k==="username"?128:256)||x[k].length<(k==="username"?1:8))return null;
 return x;
}
export async function saveBkashV14Profile(env:V14Env,tenant:string,staffId:number,data:Credential){
 if(!bkashV14VaultReady(env))throw Error("Vault not provisioned");
 const e=contract(tenant);
 const box=await encryptMerchant(data,env.BKASH_V14_VAULT_KEY!,[e.provider,e.branch_id,e.pop_id,e.environment,e.account_name]);
 await env.DB.prepare(`INSERT INTO bkash_paybill_v14_profiles (tenant_id,encrypted_credentials,encryption_iv,updated_ms,updated_by)
  VALUES(?,?,?,?,?) ON CONFLICT(tenant_id) DO UPDATE SET encrypted_credentials=excluded.encrypted_credentials,encryption_iv=excluded.encryption_iv,updated_ms=excluded.updated_ms,updated_by=excluded.updated_by`)
  .bind(tenant,box.encrypted_credentials,box.encryption_iv,Date.now(),staffId).run();
}
async function readProfile(env:V14Env,tenant:string){
 return env.DB.prepare("SELECT encrypted_credentials,encryption_iv FROM bkash_paybill_v14_profiles WHERE tenant_id=?").bind(tenant).first<Profile>();
}
function configuredOrigins(env:V14Env){
 try{
  const a:unknown=JSON.parse(env.BKASH_V14_ORIGINS||"null");
  if(!Array.isArray(a)||a.length<1||a.length>2)return [];
  return a.every(s=>{if(typeof s!=="string")return false;const u=new URL(s);return u.protocol==="https:"&&u.origin===s&&!u.username&&!u.password;})?a as string[]:[];
 }catch{return [];}
}
/** Guide v1.4: UserName/Password(/keyValue) are OUR login that we hand to
 * bKash, so bKash can call this ERP. The ERP makes them; nothing comes from bKash. */
export function generatePaybillCredential():Credential{
 // Rejection sampling keeps every character equally likely.
 const pick=(n:number,alphabet:string)=>{let out="";while(out.length<n){for(const x of crypto.getRandomValues(new Uint8Array(n*2))){if(x<256-256%alphabet.length&&out.length<n)out+=alphabet[x%alphabet.length];}}return out;};
 const safe="ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
 return {username:"bkpb"+pick(8,"abcdefghijkmnopqrstuvwxyz23456789"),password:pick(24,safe),keyValue:pick(32,safe)};
}
/** The three addresses to register with bKash for this installation. */
export function paybillEndpoints(env:V14Env,requestOrigin:string){
 const origins=configuredOrigins(env),base=origins[0]??requestOrigin;
 return {origin:base,configured:origins.length>0,queryBill:base+"/api/queryBill",payBill:base+"/api/payBill",searchTransaction:base+"/api/searchTransaction"};
}
function merchantId(env:V14Env){
 const id=env.BKASH_V14_MERCHANT_ACCOUNT_ID||"";
 return /^\d{1,12}$/.test(id)&&Number(id)>0?Number(id):null;
}
export const paybillSwitchKey=(tenant:string)=>"payments:paybill-v14:accept:"+tenant;
// Reply fields each operation returns on success (see success() calls below),
// published so the owner can share the exact contract with the gateway.
const replyFields:Record<Op,readonly string[]>={
 queryBill:["ErrorCode","ErrorMsg","ConsumerName","BillAmount","BillMonth","QueryTime","BillDueDate"],
 payBill:["ErrorCode","ErrorMsg","TrxId","TotalAmount","MiddlewarePayTime","RefNumber","ConsumerName"],
 searchTransaction:["ErrorCode","ErrorMsg","TrxId","TotalAmount","MiddlewarePayTime","RefNumber"],
};
/** Public receiver contract of this installation: addresses, formats and
 * field names only. Never includes the saved UserName, Password or keyValue. */
export function bkashV14Contract(env:V14Env){
 return {environment:env.BKASH_V14_ENVIRONMENT==="live"?"live":env.BKASH_V14_ENVIRONMENT==="sandbox"?"sandbox":null,intake:env.BKASH_V14_INGRESS==="explicit-v1",
  origins:configuredOrigins(env),formats:["application/json","multipart/form-data"],referenceFields,
  operations:[...routes].map(([path,op])=>({op,path,requestFields:[...fields[op]],replyFields:[...replyFields[op]]}))};
}
/** Per-tenant list of bKash PayBill source addresses (IPv4, IPv4/CIDR or
 * exact IPv6). Guide v1.4 has no biller-side inquiry API, so when no separate
 * verifier is bound, a payBill is accepted as proof only if its credentials
 * match AND it comes from one of these addresses. Empty list: no such trust. */
export const paybillSourceKey=(tenant:string)=>"payments:paybill-v14:source-ips:"+tenant;
const v4=(ip:string)=>{const p=ip.split(".");if(p.length!==4||p.some(x=>!/^\d{1,3}$/.test(x)||Number(x)>255))return null;return p.reduce((n,x)=>n*256+Number(x),0);};
const v6=(ip:string)=>/^[0-9a-f:]{2,39}$/i.test(ip)&&ip.includes(":")?ip.toLowerCase():null;
export function paybillSourceEntry(raw:unknown):string|null{
 if(typeof raw!=="string")return null;const x=raw.trim();
 const [ip,bits]=x.split("/");
 if(bits!==undefined){const b=Number(bits);if(!/^\d{1,2}$/.test(bits)||b<8||b>32||v4(ip)===null)return null;return ip+"/"+b;}
 return v4(x)!==null?x:v6(x);
}
export function paybillSourceAllowed(list:readonly string[],ip:string|null){
 if(!ip)return false;const a=v4(ip.trim()),six=v6(ip.trim());
 return list.some(entry=>{
  const [base,bits]=entry.split("/");
  if(bits!==undefined){if(a===null)return false;const size=Math.pow(2,32-Number(bits));return Math.floor(a/size)===Math.floor(v4(base)!/size);}
  return a!==null?v4(entry)===a:six!==null&&entry===six;
 });
}
export async function paybillSources(env:V14Env,tenant:string):Promise<string[]>{
 const row=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(paybillSourceKey(tenant)).first<{value:string}>();
 try{const a:unknown=JSON.parse(row?.value||"[]");return Array.isArray(a)?a.map(paybillSourceEntry).filter((x):x is string=>!!x).slice(0,32):[];}catch{return [];}
}
export async function acceptingPaybill(env:V14Env,tenant:string){
 const row=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(paybillSwitchKey(tenant)).first<{value:string}>();
 // Existing installations inherit the explicit ingress, never enable a new deployment.
 return row?row.value==="1":env.BKASH_V14_INGRESS==="explicit-v1";
}
export async function bkashV14SettingsStatus(env:V14Env,tenant:string){
 const configured=!!await readProfile(env,tenant);
 // "ready" is for credential storage: first-time setup must be writable
 // before a profile exists. It is deliberately not a merchant-activation badge.
 return {configured,ready:bkashV14VaultReady(env)};
}
export async function boundedPaybillBody(request:Request|Response,limit=16384){
 const header=request.headers.get("content-length");
 if(header!==null&&(!/^\d+$/.test(header)||Number(header)>limit))throw Error("Invalid length");
 const reader=request.body?.getReader();if(!reader)throw Error("Body required");
 const chunks:Uint8Array[]=[];let length=0;
 try{for(;;){const part=await reader.read();if(part.done)break; length+=part.value.byteLength;if(length>limit){await reader.cancel();throw Error("Oversize body");}chunks.push(part.value);}}
 finally{reader.releaseLock();}
 const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}
 return bytes;
}
export async function parseV14Body(request:Request,op:Op){
 const type=jsonType(request);if(!["application/json","multipart/form-data"].includes(type||""))throw Error("Unsupported content type");
 const data=await boundedPaybillBody(request);
 const out:Record<string,string>=Object.create(null);
 function add(k:string,v:unknown){
  if(!fields[op].has(k)||Object.hasOwn(out,k)||typeof v!=="string"||v.length>256)throw Error("Invalid field");
  out[k]=v;
 }
 if(type==="application/json"){
  const raw=new TextDecoder("utf-8",{fatal:true}).decode(data);
  // Only an object of flat JSON strings. Parse each member before construction
  // so duplicate credential/transaction keys are never silently collapsed.
  const body=raw.trim();if(!body.startsWith("{")||!body.endsWith("}"))throw Error("Object required");
  const members=body.slice(1,-1);
  const member=/\s*("(?:[^"\\\u0000-\u001f]|\\["\\/bfnrt]|\\u[0-9a-fA-F]{4})*")\s*:\s*("(?:[^"\\\u0000-\u001f]|\\["\\/bfnrt]|\\u[0-9a-fA-F]{4})*")\s*(,|$)/gy;
  let offset=0;while(offset<members.length){
   if(!members.slice(offset).trim()){if(offset!==0)throw Error("Trailing comma");break;}
   member.lastIndex=offset;const m=member.exec(members);if(!m)throw Error("Invalid JSON member");
   add(JSON.parse(m[1]),JSON.parse(m[2]));offset=member.lastIndex;
   if(m[3]===","&&offset>=members.length)throw Error("Trailing comma");
  }
 }else{
  const form=await new Response(data,{headers:{"content-type":request.headers.get("content-type")!}}).formData();
  for(const [k,v] of form)add(k,v);
 }
 const refs=referenceFields.filter(k=>Object.hasOwn(out,k));
 if(refs.length>1)throw Error("More than one bill reference");
 if(refs.length===1){const v=out[refs[0]].trim();delete out[refs[0]];out.CustomerNo=v;}
 return out;
}
async function same(a:string,b:string){
 const [ad,bd]=await Promise.all([crypto.subtle.digest("SHA-256",encoder.encode(a)),crypto.subtle.digest("SHA-256",encoder.encode(b))]);
 const aa=new Uint8Array(ad),bb=new Uint8Array(bd);let d=0;for(let i=0;i<aa.length;i++)d|=aa[i]^bb[i];return d===0;
}
function moneyMinor(s:string){
 if(!/^[0-9]{1,8}(?:\.[0-9]{1,2})?$/.test(s))return null;
 const [a,b=""]=s.split(".");const n=Number(a)*100+Number(b.padEnd(2,"0"));
 return n>0&&Number.isSafeInteger(n)?n:null;
}
const textMoney=(minor:number)=>(minor/100).toFixed(2);
const toProviderMonth=(iso:string|null)=>iso&&/^\d{4}-(?:0[1-9]|1[0-2])$/.test(iso)?iso.slice(5,7)+iso.slice(0,4):"";
const stamp=(ms=Date.now())=>new Date(ms+21600000).toISOString().slice(0,19).replace(/[-:T]/g,"");
function savedStamp(s:string){
 const raw=s.includes("T")?s:s.replace(" ","T")+"Z";const n=Date.parse(raw);
 return Number.isFinite(n)?stamp(n):null;
}
async function scopedCustomer(env:V14Env,merchant:Merchant,code:string):Promise<ScopedCustomer|null>{
 const match=await resolvePaybillCustomerCode(env.DB,code);
 if(!match.matched)return null;
 const scope=await getPaymentSettlementScope(env.DB,match.customerId,null);
 if(!scope.branch_id||scope.branch_id!==merchant.branch_id||merchant.pop_id!==null&&scope.pop_id!==merchant.pop_id)return null;
 const allow=await env.DB.prepare("SELECT enabled FROM payment_gateway_scopes WHERE provider=? AND branch_id=? AND portal='customer' AND (pop_id IS NULL OR pop_id=?) ORDER BY CASE WHEN pop_id IS NULL THEN 1 ELSE 0 END LIMIT 1").bind(provider,scope.branch_id,scope.pop_id).first<{enabled:number}>();
 if(allow?.enabled!==1||!await permitsMerchantPortal(env,merchant.id,"customer_portal",scope.branch_id,scope.pop_id,null))return null;
 const c=await env.DB.prepare("SELECT name,client_code FROM customers WHERE id=? AND archived_at IS NULL AND lower(trim(status))='active' AND lower(trim(billing_status))='active'").bind(match.customerId).first<{name:string;client_code:string}>();
 return c?{id:match.customerId,name:c.name,code:c.client_code}:null;
}
async function invoiceQuote(env:V14Env,c:ScopedCustomer,month:string){
 const result=await resolvePaybillOutstandingInvoices(env.DB,c.code);
 if(!result.matched||result.customerId!==c.id)return null;
 // Owner choice 2027-01-02: the customer pays the total due, and one payment
 // settles every open bill, oldest first. Never guess: every open bill needs a
 // billing month and a positive balance, and at most 12 bills are combined.
 const rows=(await env.DB.prepare("SELECT id,billing_period,due_date FROM invoices WHERE customer_id=? AND archived_at IS NULL AND status IN ('unpaid','overdue','partial') ORDER BY billing_period,id LIMIT 13").bind(c.id).all<Invoice>()).results||[];
 if(!rows.length||rows.length>12||new Set(rows.map(x=>x.id)).size!==rows.length)return null;
 const parts:{invoice:Invoice;minor:number}[]=[];
 for(const invoice of rows){
  const due=result.invoices.find(x=>x.invoiceId===invoice.id),minor=Math.round((due?.outstandingAmount??0)*100);
  if(minor<=0||!invoice.billing_period||!toProviderMonth(invoice.billing_period))return null;
  parts.push({invoice,minor});
 }
 // A BillMonth, when sent, must be the oldest open month that queryBill shows.
 if(month&&parts[0].invoice.billing_period!==month)return null;
 return {invoice:parts[0].invoice,minor:parts.reduce((t,x)=>t+x.minor,0),parts};
}
async function billAlreadyPaid(env:V14Env,customerId:number,month:string){
 const open=await env.DB.prepare("SELECT 1 FROM invoices WHERE customer_id=? AND archived_at IS NULL AND status IN ('unpaid','overdue','partial') AND (?='' OR billing_period=?) LIMIT 1").bind(customerId,month,month).first();
 if(open)return false;
 const paid=await env.DB.prepare("SELECT status FROM invoices WHERE customer_id=? AND archived_at IS NULL AND billing_period IS NOT NULL AND (?='' OR billing_period=?) ORDER BY billing_period DESC,id DESC LIMIT 1").bind(customerId,month,month).first<{status:string}>();
 return paid?.status==="paid";
}
type Receipt={customer_id:number;client_code:string;trx:string;amount_minor:number;billing_period:string;approved_at:string;reference_number:number};
// ERP generates a bookkeeping key only after independent verification.
async function inboundOrderKey(tenant:string,merchantId:number,trx:string){
 const bytes=new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(JSON.stringify([tenant,merchantId,trx.toLowerCase()]))));
 return "PAYBILL-V14-"+Array.from(bytes,x=>x.toString(16).padStart(2,"0")).join("");
}
/** Part n (n>=2) of a multi-bill payment; part 1 keeps the provider TrxId. */
const partId=(base:string,n:number)=>n<2?base:base+"-P"+n;
/** Receipt for the whole provider payment: every part of one TrxId summed. */
async function verifiedReceipt(env:V14Env,m:Merchant,trx:string,key:string){
 const first=await verifiedPartReceipt(env,m,trx,key);
 if(!first)return null;
 let total=first.receipt.amount_minor;
 for(let n=2;n<=12;n++){
  const next=await verifiedPartReceipt(env,m,partId(trx,n),partId(key,n));
  if(!next)break;
  if(next.c.id!==first.c.id)return null;
  total+=next.receipt.amount_minor;
 }
 return {...first,receipt:{...first.receipt,amount_minor:total}};
}
async function verifiedPartReceipt(env:V14Env,m:Merchant,trx:string,key:string){
 const rs=await env.DB.prepare(`SELECT a.customer_id,c.client_code,s.transaction_id AS trx,a.amount_minor,
   i.billing_period, s.approved_at,s.id AS reference_number
   FROM payment_checkout_attempts a JOIN payment_settlements s ON s.invoice_id=a.invoice_id AND s.customer_id=a.customer_id AND s.transaction_id=a.provider_transaction_id
   JOIN invoices i ON i.id=a.invoice_id AND i.customer_id=a.customer_id AND i.archived_at IS NULL AND i.status IN ('paid','partial')
   JOIN payments p ON p.id=s.payment_id AND p.customer_id=a.customer_id AND p.invoice_id=i.id AND p.payment_status='completed'
   JOIN customers c ON c.id=a.customer_id AND c.archived_at IS NULL
   WHERE a.status='settled' AND a.verified_at IS NOT NULL AND a.environment='live' AND a.currency='BDT'
   AND a.gateway='bkash' AND a.merchant_account_id=? AND a.provider_transaction_id=? AND a.internal_order_id=?
   AND s.gateway='bkash' AND s.status='auto_settled' AND s.verified_at IS NOT NULL AND s.verification_source='provider-server-verify:inquiry'
   AND ROUND(s.amount*100)=a.amount_minor AND ROUND(p.amount*100)=a.amount_minor LIMIT 2`)
   .bind(m.id,trx,key).all<Receipt>();
 if(rs.results.length!==1)return null;
 const receipt=rs.results[0],c=await scopedCustomer(env,m,receipt.client_code);
 const paidAt=savedStamp(receipt.approved_at);
 return c?.id===receipt.customer_id&&paidAt&&receipt.trx===trx&&toProviderMonth(receipt.billing_period)?{receipt,c,paidAt}:null;
}
const receiptFields=(receipt:Receipt,paidAt:string)=>({TrxId:receipt.trx,TotalAmount:textMoney(receipt.amount_minor),MiddlewarePayTime:paidAt,RefNumber:String(receipt.reference_number)});

type ReviewReason="verification_unavailable"|"verification_mismatch"|"settlement_not_confirmed";
type ReviewInput={key:string;tenant:string;merchantId:number;trx:string;customerId:number;invoiceId:number;minor:number;month:string;};
type ReviewRow={trx_id:string;customer_id:number;invoice_id:number;amount_minor:number;billing_period:string;reason:ReviewReason;received_at:string};
async function sameReview(env:V14Env,x:ReviewInput){
 const row=await env.DB.prepare("SELECT trx_id,customer_id,invoice_id,amount_minor,billing_period FROM bkash_paybill_v14_review WHERE evidence_key=? AND tenant_id=? AND merchant_account_id=?").bind(x.key,x.tenant,x.merchantId).first<ReviewRow>();
 return !row||(row.trx_id===x.trx&&row.customer_id===x.customerId&&row.invoice_id===x.invoiceId&&row.amount_minor===x.minor&&row.billing_period===x.month);
}
async function queueReview(env:V14Env,x:ReviewInput,reason:ReviewReason){
 await env.DB.prepare(`INSERT INTO bkash_paybill_v14_review(evidence_key,tenant_id,merchant_account_id,trx_id,customer_id,invoice_id,amount_minor,billing_period,reason)
   VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`).bind(x.key,x.tenant,x.merchantId,x.trx,x.customerId,x.invoiceId,x.minor,x.month,reason).run();
 return await sameReview(env,x)?error("503","Payment awaiting review",503):error("435","Transaction does not match bill");
}
export async function bkashV14ReviewQueue(env:V14Env,tenant:string){
 return (await env.DB.prepare(`SELECT r.trx_id,r.customer_id,r.invoice_id,r.amount_minor,r.billing_period,r.reason,r.received_at
  FROM bkash_paybill_v14_review r WHERE r.tenant_id=?
  AND NOT EXISTS (SELECT 1 FROM payment_checkout_attempts a WHERE a.internal_order_id=r.evidence_key AND a.status='settled')
  ORDER BY r.received_at DESC,r.evidence_key LIMIT 100`).bind(tenant).all<ReviewRow>()).results;
}

export async function handleBkashPaybillV14(env:V14Env,request:Request){
 const url=new URL(request.url),op=routes.get(url.pathname);
 if(!op)return error("404","Data not found",404);
 if(request.method!=="POST")return error("406","POST required",405,{Allow:"POST"});
 if(url.search)return error("435","Unexpected query fields",400);
 const live=env.BKASH_V14_ENVIRONMENT==="live";
 if(env.BKASH_V14_INGRESS!=="explicit-v1"||!bkashV14VaultReady(env)||!configuredOrigins(env).includes(url.origin)||
  (!live&&(env.BKASH_V14_ENVIRONMENT!=="sandbox"||env.BKASH_V14_ISOLATED_SANDBOX!=="yes")))return notReady();
 const id=merchantId(env);
 if(!id)return notReady();
 try{
  const tenant=await installationTenant(env),policy=await readPaymentPolicy(env);
  if(!permitsGateway(policy,provider)||(live&&!permitsFeature(policy,"live_mode")))return error("403","Authentication failed",403);
  // When the owner has listed bKash's source addresses, nothing else may call.
  const sources=await paybillSources(env,tenant),fromBkash=sources.length>0&&paybillSourceAllowed(sources,request.headers.get("CF-Connecting-IP"));
  if(sources.length&&!fromBkash)return error("403","Authentication failed",403);
  // Fixed per-installation cap; unlike a caller-controlled key it cannot grow
  // without bound. Deploy ingress IP/WAF controls before exposing this route.
  const bucket=Math.floor(Date.now()/60000);
  const stats=await env.DB.prepare("INSERT INTO bkash_paybill_v14_ingress_rate(tenant_id,bucket,burst_count) VALUES(?,?,1) ON CONFLICT(tenant_id,bucket) DO UPDATE SET burst_count=burst_count+1 WHERE burst_count<120").bind(tenant,bucket).run();
  if(stats.meta.changes!==1)return error("403","Try again shortly",429,{"Retry-After":"60"});
  await env.DB.prepare("DELETE FROM bkash_paybill_v14_ingress_rate WHERE tenant_id=? AND bucket<?").bind(tenant,bucket-60).run();
  const routeCfg=live?await suiteSettings(env):null;
  const copy=routeCfg?.routing_enabled?request.clone():null;
  let b:Record<string,string>;
  try{b=await parseV14Body(request,op);}catch{return error("406","Mandatory field missing or malformed",400);}
  if(authFields.some(k=>!b[k]))return error("406","Mandatory field missing",400);
  const profile=await readProfile(env,tenant);if(!profile)return notReady();
  const secret=await decryptMerchant({...contract(tenant),...profile},env.BKASH_V14_VAULT_KEY!);
  const equality=await Promise.all([same(b.UserName,secret.username||""),same(b.Password,secret.password||""),same(b.keyValue,secret.keyValue||"")]);
  if(equality.includes(false))return error("403","Authentication failed",403);
  const m=await env.DB.prepare("SELECT id,branch_id,pop_id,environment,activation_at_ms,expiry_at_ms FROM payment_merchant_accounts WHERE id=? AND provider=? AND environment=? AND status='verified'").bind(id,provider,env.BKASH_V14_ENVIRONMENT).first<Merchant>();
  if(!m||!merchantWithinValidity(m))return notReady();
  if(op!=="queryBill"&&!transactionPattern.test(b.TrxId||""))return error("406","Valid TrxId required",400);
  const key=op==="queryBill"?"":await inboundOrderKey(tenant,m.id,b.TrxId);
  if(op==="searchTransaction"){
   if(!live)return notReady();
   if(copy&&await env.DB.prepare("SELECT 1 FROM paybill_routing_log WHERE tenant_id=? AND trx_ref=? AND destination=\'legacy\'").bind(tenant,b.TrxId.toLowerCase()).first())return forwardLegacy(env,tenant,copy);
   const known=await verifiedReceipt(env,m,b.TrxId,key);
   return known?success(receiptFields(known.receipt,known.paidAt)):error("404","Transaction not found");
  }
  const accepting=await acceptingPaybill(env,tenant);
  if(!accepting&&(op==="queryBill"||!live||!await verifiedReceipt(env,m,b.TrxId,key)))return notReady();
  if(!/^[A-Za-z0-9._-]{1,64}$/.test(b.CustomerNo||""))return error("406","Valid CustomerNo required",400);
  const monthMatch=b.BillMonth?monthPattern.exec(b.BillMonth):null;
  if(b.BillMonth&&!monthMatch)return error("435","BillMonth must be MMYYYY");
  const month=monthMatch?monthMatch[2]+"-"+monthMatch[1]:"";
  if(b.PayTime&&!/^\d{14}$/.test(b.PayTime))return error("435","Invalid PayTime");
  const minor=b.Amount?moneyMinor(b.Amount):null;
  if(op==="payBill"&&!b.Amount)return error("406","Amount required",400);
  if(b.Amount&&minor===null)return error("435","Invalid Amount");
  const c=await scopedCustomer(env,m,b.CustomerNo);
  if(copy&&accepting){
   const raw=b.CustomerNo.trim(),known=await env.DB.prepare("SELECT 1 FROM customers WHERE trim(client_code)=? COLLATE NOCASE OR trim(username)=? COLLATE NOCASE OR replace(replace(replace(trim(phone),' ',''),'-',''),'+','') IN (?,?) UNION ALL SELECT 1 FROM legacy_client_codes WHERE client_code=? COLLATE NOCASE LIMIT 1").bind(raw,raw,raw,raw.startsWith("01")?"88"+raw:raw,raw).first();
   const match=await resolvePaybillCustomerCode(env.DB,raw);
   const route=(!c&&!known&&!match.matched&&match.reason==="unknown_code")?"legacy":"local";
   if(op==="queryBill"&&route==="legacy")return forwardLegacy(env,tenant,copy);
   if(op==="payBill"){
    const ref=b.TrxId.toLowerCase(),hash=await digestHex(raw+":"+month+":"+b.Amount);
    const recorded=await env.DB.prepare("INSERT INTO paybill_routing_log(tenant_id,trx_ref,destination,customer_hash,state,created_ms,updated_ms) VALUES(?,?,?,?,'reserved',?,?) ON CONFLICT DO NOTHING").bind(tenant,ref,route,hash,Date.now(),Date.now()).run();
    const prior=await env.DB.prepare("SELECT destination,customer_hash FROM paybill_routing_log WHERE tenant_id=? AND trx_ref=?").bind(tenant,ref).first<{destination:string;customer_hash:string}>();
    if(!prior||prior.destination!==route||prior.customer_hash!==hash)return error("435","Routing conflict; review prior payment",409);
    if(route==="legacy"){
     if(!recorded.meta.changes)return error("435","Legacy payment already submitted; search transaction",409);
     await env.DB.prepare("UPDATE paybill_routing_log SET state='sent',updated_ms=? WHERE tenant_id=? AND trx_ref=?").bind(Date.now(),tenant,ref).run();
     const response=await forwardLegacy(env,tenant,copy);
     await env.DB.prepare("UPDATE paybill_routing_log SET state=?,updated_ms=? WHERE tenant_id=? AND trx_ref=?").bind(response.ok?"sent":"unknown",Date.now(),tenant,ref).run();
     return response;
    }
   }
  }
  if(!c)return error("404","Customer not found");
  if(!await suiteChannelAllowed(env,c.id,"paybill"))return error("403","Payment channel disabled",403);
  if(op==="payBill"){
   if(!live)return notReady(); // Never post sandbox callbacks into any ledger.
   const existing=await verifiedReceipt(env,m,b.TrxId,key);
   if(existing)return existing.c.id===c.id&&existing.receipt.amount_minor===minor&&(!month||existing.receipt.billing_period===month)
    ?success({...receiptFields(existing.receipt,existing.paidAt),ConsumerName:c.name}):error("435","Transaction does not match bill");
  }
  if(!accepting)return notReady();
  const quote=await invoiceQuote(env,c,month);
  if(!quote){
   if(op==="payBill"){
    const concurrent=await verifiedReceipt(env,m,b.TrxId,key);
    if(concurrent)return concurrent.c.id===c.id&&concurrent.receipt.amount_minor===minor&&(!month||concurrent.receipt.billing_period===month)
     ?success({...receiptFields(concurrent.receipt,concurrent.paidAt),ConsumerName:c.name}):error("435","Transaction does not match bill");
   }
   // Guide v1.4 §2: 436 when the bill is already paid. Only when nothing is
   // open for that month (or at all) and the month's bill, or the latest bill,
   // is paid; otherwise the lookup stays 404.
   if(await billAlreadyPaid(env,c.id,month))return error("436","Already paid");
   return error("404","No outstanding bill matches");
  }
  if(minor!==null&&minor!==quote.minor)return error("439","Amount does not match bill");
  if(op==="queryBill")return success({ConsumerName:c.name,BillAmount:textMoney(quote.minor),BillMonth:toProviderMonth(quote.invoice.billing_period),QueryTime:stamp(),...(quote.invoice.due_date&&/^\d{4}-\d{2}-\d{2}$/.test(quote.invoice.due_date)?{BillDueDate:quote.invoice.due_date.replaceAll("-","")}:{})});
  const review={key,tenant,merchantId:m.id,trx:b.TrxId,customerId:c.id,invoiceId:quote.invoice.id,minor:quote.minor,month:quote.invoice.billing_period!};
  const proofRequest={tenantId:tenant,merchantId:m.id,transactionId:b.TrxId,customerId:c.id,customerCode:c.code,invoiceId:quote.invoice.id,amountMinor:quote.minor,currency:"BDT",billingPeriod:quote.invoice.billing_period};
  let proof:typeof proofRequest & {verified?:boolean;creditShortCode?:string;transactionStatus?:string};
  if(!env.BKASH_V14_VERIFIER){
   // Guide v1.4 model (owner's choice): bKash's authenticated payBill from a
   // listed bKash address is the proof. Credentials were already checked above.
   if(!fromBkash)return await queueReview(env,review,"verification_unavailable");
   proof={...proofRequest,verified:true,transactionStatus:"Completed",creditShortCode:"PAYBILL-V14-GUIDE:"+m.id};
   await env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(NULL,'payments.paybill_v14.guide_proof','payments','merchant_account',?,?)").bind(String(m.id),JSON.stringify({trx:b.TrxId,invoiceId:quote.invoice.id,amountMinor:quote.minor})).run().catch(()=>{});
  }else try{
   // The binding must independently verify a completed bKash PayBill payment,
   // not merely echo the callback or supply a checkout order.
   const verification=await env.BKASH_V14_VERIFIER.fetch(new Request("https://bkash-paybill-verifier.invalid/verify",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(proofRequest),redirect:"error",signal:AbortSignal.timeout(5000)}));
   if(!verification.ok)return await queueReview(env,review,"verification_unavailable");
   proof=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await boundedPaybillBody(verification)));
  }catch{return await queueReview(env,review,"verification_unavailable");}
  if(!proof||proof.verified!==true||proof.transactionStatus!=="Completed"||Object.entries(proofRequest).some(([k,value])=>proof[k as keyof typeof proofRequest]!==value)||
    typeof proof.creditShortCode!=="string"||!proof.creditShortCode||proof.creditShortCode.length>128)return await queueReview(env,review,"verification_mismatch");
  const inquiry:InquiryResult={provider:"bkash",merchantId:m.id,transaction_id:b.TrxId,creditShortCode:proof.creditShortCode,amount:textMoney(quote.minor),currency:"BDT",client_code:c.code,transaction_status:"Completed"};
  const input={claim:inquiry,merchant:{provider:"bkash" as const,merchantId:m.id,creditShortCode:proof.creditShortCode,authorizationToken:secret.keyValue!,environment:"live" as const},authorization:b.keyValue,inquiry:async()=>inquiry,internalOrderId:key};
  if((await verifyProviderPayment({...input,mode:"inquiry"})).kind!=="live_verified")return await queueReview(env,review,"verification_mismatch");
  if(!permitsFeature(policy,"auto_settlement_renewal"))return await queueReview(env,review,"settlement_not_confirmed");
  try{
   // The existing engine still checks the live order, merchant and scope.
   // No pre-created order or provider-supplied ERP order ID is accepted.
   const parts=quote.parts.map((x,i)=>({internalOrderId:partId(key,i+1),transactionId:partId(b.TrxId,i+1),invoiceId:x.invoice.id,amountMinor:x.minor}));
   let exact=true;
   for(const part of parts){
    await env.DB.prepare(`INSERT INTO payment_checkout_attempts(internal_order_id,merchant_account_id,gateway,customer_id,invoice_id,amount_minor,currency,environment,status,provider_transaction_id,verified_at)
     VALUES (?,?,'bkash',?,?,?,'BDT','live','verified',?,datetime('now')) ON CONFLICT DO NOTHING`).bind(part.internalOrderId,m.id,c.id,part.invoiceId,part.amountMinor,part.transactionId).run();
    exact=exact&&!!await env.DB.prepare(`SELECT id FROM payment_checkout_attempts
     WHERE internal_order_id=? AND merchant_account_id=? AND customer_id=? AND invoice_id=? AND amount_minor=?
     AND gateway='bkash' AND environment='live' AND currency='BDT' AND status='verified' AND provider_transaction_id=?`)
     .bind(part.internalOrderId,m.id,c.id,part.invoiceId,part.amountMinor,part.transactionId).first<{id:number}>();
   }
   if(exact)await(parts.length===1?settleMatchedProviderPayment(env,input):settleMatchedProviderPaymentParts(env,input,parts));
  }catch{/* Race, manual-mode gate or existing payment: confirm durable readback. */}
  const posted=await verifiedReceipt(env,m,b.TrxId,key);
  if(copy&&posted)await env.DB.prepare("UPDATE paybill_routing_log SET state=\'completed\',updated_ms=? WHERE tenant_id=? AND trx_ref=? AND destination=\'local\'").bind(Date.now(),tenant,b.TrxId.toLowerCase()).run();
  return posted&&posted.c.id===c.id&&posted.receipt.amount_minor===quote.minor&&posted.receipt.billing_period===quote.invoice.billing_period
   ?success({...receiptFields(posted.receipt,posted.paidAt),ConsumerName:c.name}):await queueReview(env,review,"settlement_not_confirmed");
 }catch{return notReady();}
}
