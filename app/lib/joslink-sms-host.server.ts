import {countSmsMessage,isSmsGatewayProvider,SMS_GATEWAY_PRESETS,type SmsGatewayProvider,type SmsResult} from "./sms";
import {sendSmsViaVault,type SmsVaultContext} from "./sms-vault.server";

/** JOSLink SMS resale, host side (the owner's installation).
 *
 * The owner's SMS gateway credentials stay in this installation's SMS vault.
 * Client ISPs (and their branches or POPs, as child accounts) hold only an
 * account token. Each send is charged in paisa from an append-only ledger:
 * the sending account at its own rate, and every parent account above it at
 * that parent's rate, all in one transaction. A definite provider rejection
 * refunds every charge; an uncertain result stays charged and is shown as
 * unknown for the owner to review. Off unless JOSLINK_SMS_HOST is "on". */
export type HostEnv={DB:D1Database;JOSLINK_SMS_HOST?:string;PAYMENT_POLICY_MODE?:string;PAYMENT_POLICY_TENANT_ID?:string;PAYMENT_POLICY_DB?:unknown;SMS_VAULT_ROOT_KEY?:string;SMS_APPROVED_ENDPOINTS_JSON?:string;SMS_VAULT_LIVE_ENABLED?:string};
export type SmsType="masking"|"non_masking";
export class HostError extends Error{constructor(readonly code:string,readonly status=400){super(code);}}
type Account={account_id:string;label:string;parent_account_id:string|null;public_key:string|null;enabled:number;low_balance_paisa:number;revision:number};

export const HOST_PROVIDER_KEY="joslink_sms_host.provider";
const MAX_DEPTH=3;
const SIGNATURE_WINDOW_MS=300000;
const ACCOUNT_ID=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const REQUEST_ID=/^[A-Za-z0-9:._-]{8,80}$/;
const TOKEN=/^[A-Za-z0-9_-]{43}$/;
const now=()=>Date.now();
const b64url=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
const fromB64url=(v:string)=>Uint8Array.from(atob(v.replaceAll("-","+").replaceAll("_","/")),c=>c.charCodeAt(0));
export async function sha256Hex(text:string){return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text))),b=>b.toString(16).padStart(2,"0")).join("");}
export const newToken=()=>b64url(crypto.getRandomValues(new Uint8Array(32)));
const smsType=(v:unknown):SmsType=>v==="masking"?"masking":v==="non_masking"||v===undefined?"non_masking":(()=>{throw new HostError("INVALID_SMS_TYPE");})();
const maskPhone=(digits:string)=>"***"+digits.slice(-4);
function phoneDigits(raw:unknown){
 let d=String(raw??"").replace(/\D/g,"");
 if(/^01[3-9]\d{8}$/.test(d))d="88"+d;
 if(!/^8801[3-9]\d{8}$/.test(d))throw new HostError("INVALID_RECIPIENT");
 return d;
}

export function hostEnabled(e:HostEnv){
 return e.JOSLINK_SMS_HOST==="on"&&e.PAYMENT_POLICY_MODE==="owner_standalone"&&!e.PAYMENT_POLICY_TENANT_ID&&!e.PAYMENT_POLICY_DB;
}
function requireHost(e:HostEnv){if(!hostEnabled(e))throw new HostError("SMS_RESALE_OFF",404);}

async function account(e:HostEnv,id:string){
 if(!ACCOUNT_ID.test(id))throw new HostError("INVALID_ACCOUNT");
 const row=await e.DB.prepare("SELECT account_id,label,parent_account_id,public_key,enabled,low_balance_paisa,revision FROM joslink_sms_accounts WHERE account_id=?").bind(id).first<Account>();
 if(!row)throw new HostError("ACCOUNT_NOT_FOUND",404);
 return row;
}
/** The account and its parents, nearest first. Every one must be enabled. */
async function chain(e:HostEnv,id:string){
 const out:Account[]=[];let next:string|null=id;
 while(next){
  if(out.length>=MAX_DEPTH)throw new HostError("ACCOUNT_CHAIN_TOO_DEEP",409);
  const a=await account(e,next);if(out.some(x=>x.account_id===a.account_id))throw new HostError("ACCOUNT_CHAIN_LOOP",409);
  out.push(a);next=a.parent_account_id;
 }
 return out;
}
export async function balance(e:HostEnv,id:string){
 return (await e.DB.prepare("SELECT COALESCE(SUM(amount_paisa),0) AS n FROM joslink_sms_ledger WHERE account_id=?").bind(id).first<{n:number}>())?.n??0;
}
async function rate(e:HostEnv,id:string,type:SmsType){
 const r=await e.DB.prepare("SELECT rate_paisa FROM joslink_sms_rates WHERE account_id=? AND sms_type=?").bind(id,type).first<{rate_paisa:number}>();
 if(!r)throw new HostError("RATE_NOT_SET",409);
 return r.rate_paisa;
}

/** Bearer token (or X-JOSLink-Token, for the ERP's mapped HTTP SMS gateway;
 * only its digest is stored) plus, when the account has a public key, an
 * Ed25519 signature over the exact body. Replays are harmless: a request ID is
 * charged and sent at most once. */
export async function authenticate(e:HostEnv,request:Request,body:string){
 requireHost(e);
 const id=request.headers.get("X-JOSLink-Account")??"",token=request.headers.get("Authorization")?.match(/^Bearer (\S+)$/)?.[1]??request.headers.get("X-JOSLink-Token")??"";
 if(!ACCOUNT_ID.test(id)||!TOKEN.test(token))throw new HostError("UNAUTHORIZED",401);
 const a=await e.DB.prepare("SELECT account_id,label,parent_account_id,public_key,enabled,low_balance_paisa,revision FROM joslink_sms_accounts WHERE account_id=? AND token_digest=?").bind(id,await sha256Hex(token)).first<Account>();
 if(!a)throw new HostError("UNAUTHORIZED",401);
 if(a.public_key){
  const at=request.headers.get("X-JOSLink-Signed-At")??"",sig=request.headers.get("X-JOSLink-Signature")??"";
  if(!/^\d{13}$/.test(at)||Math.abs(now()-Number(at))>SIGNATURE_WINDOW_MS||!/^[A-Za-z0-9_-]{86}$/.test(sig))throw new HostError("SIGNATURE_REQUIRED",401);
  const key=await crypto.subtle.importKey("raw",fromB64url(a.public_key),"Ed25519",false,["verify"]);
  const ok=await crypto.subtle.verify("Ed25519",key,fromB64url(sig),new TextEncoder().encode(["JOSLINK-SMS-V1",id,at,await sha256Hex(body)].join("\n")));
  if(!ok)throw new HostError("UNAUTHORIZED",401);
 }
 if(a.enabled!==1)throw new HostError("ACCOUNT_DISABLED",403);
 return a;
}
/** A caller acts for itself or for one of its own descendants. */
async function actingFor(e:HostEnv,caller:Account,target:unknown){
 if(target===undefined||target===caller.account_id)return caller;
 const c=await chain(e,String(target));
 if(!c.slice(1).some(a=>a.account_id===caller.account_id))throw new HostError("NOT_YOUR_ACCOUNT",403);
 return c[0];
}

/** The owner's own SMS vault context, for the host relays only. */
export function hostSmsContext(e:HostEnv):SmsVaultContext{
 if(!/^[a-f0-9]{64}$/i.test(e.SMS_VAULT_ROOT_KEY||""))throw new HostError("HOST_SMS_UNAVAILABLE",503);
 let parsed:unknown;try{parsed=JSON.parse(e.SMS_APPROVED_ENDPOINTS_JSON||"{}");}catch{throw new HostError("HOST_SMS_UNAVAILABLE",503);}
 if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw new HostError("HOST_SMS_UNAVAILABLE",503);
 const approvedEndpoints:Partial<Record<SmsGatewayProvider,string>>={};
 for(const key of Object.keys(SMS_GATEWAY_PRESETS) as SmsGatewayProvider[]){const v=(parsed as Record<string,unknown>)[key];if(typeof v==="string")approvedEndpoints[key]=v;}
 return {db:e.DB,tenantId:"owner_standalone",rootSecret:e.SMS_VAULT_ROOT_KEY!,approvedEndpoints,deploymentLiveSetting:e.SMS_VAULT_LIVE_ENABLED};
}
async function hostProvider(e:HostEnv){
 const v=(await e.DB.prepare("SELECT value FROM settings WHERE key=?").bind(HOST_PROVIDER_KEY).first<{value:string}>())?.value;
 if(!v||!isSmsGatewayProvider(v))throw new HostError("HOST_GATEWAY_NOT_SELECTED",503);
 return v as SmsGatewayProvider;
}
export type Sender=(ctx:SmsVaultContext,provider:SmsGatewayProvider,phone:string,message:string,id:string)=>Promise<SmsResult>;

/** Charge, send once, and refund on a definite rejection. */
export async function sendForAccount(e:HostEnv,caller:Account,input:Record<string,unknown>,send:Sender=sendSmsViaVault){
 const target=await actingFor(e,caller,input.account_id);
 const requestId=String(input.request_id??"");if(!REQUEST_ID.test(requestId))throw new HostError("INVALID_REQUEST_ID");
 const type=smsType(input.sms_type),to=phoneDigits(input.to),message=typeof input.message==="string"?input.message:"";
 if(!message.trim()||message.length>640)throw new HostError("INVALID_MESSAGE");
 let parts:number;try{parts=countSmsMessage(message).parts;}catch{throw new HostError("INVALID_MESSAGE");}
 const previous=await e.DB.prepare("SELECT status FROM joslink_sms_dispatch WHERE account_id=? AND request_id=?").bind(target.account_id,requestId).first<{status:string}>();
 if(previous)return {request_id:requestId,status:previous.status,parts,replay:true};
 const accounts=await chain(e,target.account_id);
 if(accounts.some(a=>a.enabled!==1))throw new HostError("ACCOUNT_DISABLED",403);
 const charges=await Promise.all(accounts.map(async a=>({id:a.account_id,cost:(await rate(e,a.account_id,type))*parts})));
 const provider=await hostProvider(e),t=now(),recipient=maskPhone(to);
 // One transaction: a short balance anywhere turns its amount into 0, which
 // the ledger CHECK rejects, so nothing is charged and nothing is sent.
 try{
  await e.DB.batch([
   e.DB.prepare("INSERT INTO joslink_sms_dispatch(account_id,request_id,status,updated_at_ms) VALUES(?,?,'sending',?)").bind(target.account_id,requestId,t),
   ...charges.map(c=>e.DB.prepare("INSERT INTO joslink_sms_ledger(account_id,kind,amount_paisa,request_id,sms_type,parts,recipient,created_at_ms) SELECT ?,'debit',CASE WHEN COALESCE((SELECT SUM(amount_paisa) FROM joslink_sms_ledger WHERE account_id=?),0)>=? THEN -? ELSE 0 END,?,?,?,?,?")
    .bind(c.id,c.id,c.cost,c.cost,target.account_id+":"+requestId,type,parts,recipient,t)),
  ]);
 }catch{
  const again=await e.DB.prepare("SELECT status FROM joslink_sms_dispatch WHERE account_id=? AND request_id=?").bind(target.account_id,requestId).first<{status:string}>();
  if(again)return {request_id:requestId,status:again.status,parts,replay:true};
  const short=[];for(const c of charges)if(await balance(e,c.id)<c.cost)short.push(c.id);
  throw new HostError(short.length?"INSUFFICIENT_BALANCE":"CHARGE_FAILED",short.length?402:409);
 }
 let outcome:SmsResult;
 try{outcome=await send(hostSmsContext(e),provider,to,message,"joslink:"+target.account_id+":"+requestId);}
 catch{outcome={success:false,error:"Host gateway unavailable"};}
 const status=outcome.success?"accepted":outcome.definiteRejection||outcome.skipped?"rejected":"unknown";
 const writes=[e.DB.prepare("UPDATE joslink_sms_dispatch SET status=?,provider_http_status=?,updated_at_ms=? WHERE account_id=? AND request_id=? AND status='sending'").bind(status,outcome.providerHttpStatus??null,now(),target.account_id,requestId)];
 if(status==="rejected")for(const c of charges)writes.push(e.DB.prepare("INSERT OR IGNORE INTO joslink_sms_ledger(account_id,kind,amount_paisa,request_id,sms_type,parts,recipient,created_at_ms) VALUES(?,'refund',?,?,?,?,?,?)").bind(c.id,c.cost,target.account_id+":"+requestId,type,parts,recipient,now()));
 await e.DB.batch(writes);
 return {request_id:requestId,status,parts,charged_paisa:status==="rejected"?0:charges[0].cost};
}

/** What an account (and its own children) may see: never the host gateway. */
export async function accountView(e:HostEnv,caller:Account,target?:unknown){
 const a=await actingFor(e,caller,target);
 const rates=(await e.DB.prepare("SELECT sms_type,rate_paisa FROM joslink_sms_rates WHERE account_id=?").bind(a.account_id).all<{sms_type:SmsType;rate_paisa:number}>()).results??[];
 const report=(await e.DB.prepare("SELECT d.request_id,d.status,d.updated_at_ms,l.parts,l.sms_type,l.recipient,-l.amount_paisa AS cost_paisa FROM joslink_sms_dispatch d LEFT JOIN joslink_sms_ledger l ON l.account_id=d.account_id AND l.request_id=d.account_id||':'||d.request_id AND l.kind='debit' WHERE d.account_id=? ORDER BY d.updated_at_ms DESC LIMIT 100").bind(a.account_id).all()).results??[];
 const topups=(await e.DB.prepare("SELECT kind,amount_paisa,reference,created_at_ms FROM joslink_sms_ledger WHERE account_id=? AND kind IN('topup','adjust') ORDER BY entry_id DESC LIMIT 20").bind(a.account_id).all()).results??[];
 const children=(await e.DB.prepare("SELECT account_id,label,enabled FROM joslink_sms_accounts WHERE parent_account_id=? ORDER BY account_id").bind(a.account_id).all<{account_id:string;label:string;enabled:number}>()).results??[];
 const bal=await balance(e,a.account_id);
 return {account_id:a.account_id,label:a.label,balance_paisa:bal,low_balance:bal<=a.low_balance_paisa,rates,report,topups,
  children:await Promise.all(children.map(async c=>({...c,balance_paisa:await balance(e,c.account_id)})))};
}

/** Account creation and rates for a caller's own children (ISP -> branch/POP)
 * or, with caller null, by the owner. Returns the new token once. */
export async function createAccount(e:HostEnv,parent:Account|null,input:Record<string,unknown>,staffId:number|null){
 requireHost(e);
 const id=String(input.account_id??"").toLowerCase(),label=String(input.label??"").trim();
 if(!ACCOUNT_ID.test(id)||!label||label.length>120)throw new HostError("INVALID_ACCOUNT");
 if(parent&&(await chain(e,parent.account_id)).length>=MAX_DEPTH)throw new HostError("ACCOUNT_CHAIN_TOO_DEEP",409);
 const token=newToken(),t=now();
 const r=await e.DB.prepare("INSERT OR IGNORE INTO joslink_sms_accounts(account_id,label,parent_account_id,token_digest,enabled,created_at_ms,updated_at_ms,updated_by) VALUES(?,?,?,?,1,?,?,?)").bind(id,label,parent?.account_id??null,await sha256Hex(token),t,t,staffId).run();
 if(r.meta.changes!==1)throw new HostError("ACCOUNT_EXISTS",409);
 return {account_id:id,token};
}
export async function setRate(e:HostEnv,manager:Account|null,input:Record<string,unknown>,staffId:number|null){
 requireHost(e);
 const a=manager?await actingFor(e,manager,input.account_id):await account(e,String(input.account_id??""));
 if(manager&&a.account_id===manager.account_id)throw new HostError("OWNER_SETS_YOUR_RATE",403);
 const type=smsType(input.sms_type),paisa=Number(input.rate_paisa);
 if(!Number.isSafeInteger(paisa)||paisa<1||paisa>100000)throw new HostError("INVALID_RATE");
 await e.DB.prepare("INSERT INTO joslink_sms_rates(account_id,sms_type,rate_paisa,updated_at_ms,updated_by) VALUES(?,?,?,?,?) ON CONFLICT(account_id,sms_type) DO UPDATE SET rate_paisa=excluded.rate_paisa,updated_at_ms=excluded.updated_at_ms,updated_by=excluded.updated_by").bind(a.account_id,type,paisa,now(),staffId).run();
 return {account_id:a.account_id,sms_type:type,rate_paisa:paisa};
}
/** Credit an account once per reference. The owner credits ISPs; an ISP
 * credits only its own branches or POPs (for money it collected itself). */
export async function credit(e:HostEnv,manager:Account|null,input:Record<string,unknown>,staffId:number|null){
 requireHost(e);
 const a=manager?await actingFor(e,manager,input.account_id):await account(e,String(input.account_id??""));
 if(manager&&a.account_id===manager.account_id)throw new HostError("NOT_YOUR_ACCOUNT",403);
 const paisa=Number(input.amount_paisa),reference=String(input.reference??"").trim(),kind=input.kind==="adjust"?"adjust":"topup";
 if(!Number.isSafeInteger(paisa)||paisa===0||Math.abs(paisa)>100000000||(kind==="topup"&&paisa<0))throw new HostError("INVALID_AMOUNT");
 if(!reference||reference.length>120)throw new HostError("REFERENCE_REQUIRED");
 if(kind==="adjust"&&manager)throw new HostError("OWNER_ONLY",403);
 const scoped=(manager?manager.account_id+":":"owner:")+reference;
 const r=await e.DB.prepare("INSERT OR IGNORE INTO joslink_sms_ledger(account_id,kind,amount_paisa,reference,created_at_ms,actor_staff_id) VALUES(?,?,?,?,?,?)").bind(a.account_id,kind,paisa,scoped,now(),staffId).run();
 if(r.meta.changes!==1)throw new HostError("REFERENCE_ALREADY_USED",409);
 return {account_id:a.account_id,balance_paisa:await balance(e,a.account_id)};
}

/** Owner-only reads and changes; the caller has already passed the System Hub PIN. */
export async function ownerOverview(e:HostEnv){
 requireHost(e);
 const provider=(await e.DB.prepare("SELECT value FROM settings WHERE key=?").bind(HOST_PROVIDER_KEY).first<{value:string}>())?.value??null;
 const rows=(await e.DB.prepare("SELECT a.account_id,a.label,a.parent_account_id,a.enabled,a.low_balance_paisa,a.public_key IS NOT NULL AS signed,m.customer_id AS topup_customer_id FROM joslink_sms_accounts a LEFT JOIN joslink_sms_topup_customers m ON m.account_id=a.account_id ORDER BY coalesce(a.parent_account_id,a.account_id),a.parent_account_id IS NOT NULL,a.account_id").all<Record<string,unknown>>()).results??[];
 const rates=(await e.DB.prepare("SELECT account_id,sms_type,rate_paisa FROM joslink_sms_rates").all<{account_id:string;sms_type:string;rate_paisa:number}>()).results??[];
 return {provider,accounts:await Promise.all(rows.map(async r=>({...r,balance_paisa:await balance(e,String(r.account_id)),rates:Object.fromEntries(rates.filter(x=>x.account_id===r.account_id).map(x=>[x.sms_type,x.rate_paisa]))})))};
}
export async function ownerChange(e:HostEnv,input:Record<string,unknown>,staffId:number){
 requireHost(e);
 const op=String(input.op??"");
 if(op==="create")return createAccount(e,input.parent_account_id?await account(e,String(input.parent_account_id)):null,input,staffId);
 if(op==="rate")return setRate(e,null,input,staffId);
 if(op==="credit")return credit(e,null,input,staffId);
 const a=await account(e,String(input.account_id??""));
 if(op==="rotate"){const token=newToken();await e.DB.prepare("UPDATE joslink_sms_accounts SET token_digest=?,revision=revision+1,updated_at_ms=?,updated_by=? WHERE account_id=?").bind(await sha256Hex(token),now(),staffId,a.account_id).run();return {account_id:a.account_id,token};}
 if(op==="enabled"){if(typeof input.enabled!=="boolean")throw new HostError("INVALID_SWITCH");await e.DB.prepare("UPDATE joslink_sms_accounts SET enabled=?,revision=revision+1,updated_at_ms=?,updated_by=? WHERE account_id=?").bind(input.enabled?1:0,now(),staffId,a.account_id).run();return {account_id:a.account_id,enabled:input.enabled};}
 if(op==="public-key"){const k=input.public_key;if(k!==null&&(typeof k!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(k)))throw new HostError("INVALID_PUBLIC_KEY");await e.DB.prepare("UPDATE joslink_sms_accounts SET public_key=?,revision=revision+1,updated_at_ms=?,updated_by=? WHERE account_id=?").bind(k,now(),staffId,a.account_id).run();return {account_id:a.account_id,signed:k!==null};}
 if(op==="link-customer"){
  if(a.parent_account_id)throw new HostError("ISP_ACCOUNT_ONLY");
  const customer=Number(input.customer_id);if(!Number.isSafeInteger(customer)||customer<1)throw new HostError("INVALID_CUSTOMER");
  if(!await e.DB.prepare("SELECT 1 FROM customers WHERE id=? AND archived_at IS NULL").bind(customer).first())throw new HostError("CUSTOMER_NOT_FOUND",404);
  const start=(await e.DB.prepare("SELECT COALESCE(MAX(id),0) AS n FROM payments WHERE customer_id=?").bind(customer).first<{n:number}>())?.n??0;
  const r=await e.DB.prepare("INSERT INTO joslink_sms_topup_customers(account_id,customer_id,start_payment_id,linked_at_ms,linked_by) VALUES(?,?,?,?,?) ON CONFLICT(account_id) DO UPDATE SET customer_id=excluded.customer_id,start_payment_id=excluded.start_payment_id,linked_at_ms=excluded.linked_at_ms,linked_by=excluded.linked_by").bind(a.account_id,customer,start,now(),staffId).run().catch(()=>null);
  if(!r)throw new HostError("CUSTOMER_ALREADY_LINKED",409);
  return {account_id:a.account_id,customer_id:customer,counts_payments_after:start};
 }
 if(op==="low-balance"){const p=Number(input.low_balance_paisa);if(!Number.isSafeInteger(p)||p<0)throw new HostError("INVALID_AMOUNT");await e.DB.prepare("UPDATE joslink_sms_accounts SET low_balance_paisa=?,updated_at_ms=?,updated_by=? WHERE account_id=?").bind(p,now(),staffId,a.account_id).run();return {account_id:a.account_id,low_balance_paisa:p};}
 throw new HostError("UNKNOWN_OPERATION");
}
export async function setHostProvider(e:HostEnv,provider:unknown){
 requireHost(e);
 if(!isSmsGatewayProvider(provider))throw new HostError("INVALID_GATEWAY");
 await e.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(HOST_PROVIDER_KEY,provider).run();
 return {provider};
}

const TOPUP_BATCH=50;
/** Scheduled: each completed payment of a linked customer credits its account
 * once; a payment that later stops being completed is taken back once. */
export async function reconcileTopups(e:HostEnv){
 if(!hostEnabled(e))return {credited:0,reversed:0};
 const t=now();
 const credit=await e.DB.prepare("INSERT OR IGNORE INTO joslink_sms_ledger(account_id,kind,amount_paisa,reference,created_at_ms) SELECT m.account_id,'topup',CAST(ROUND(p.amount*100) AS INTEGER),'auto:payment:'||p.id,? FROM joslink_sms_topup_customers m JOIN payments p ON p.customer_id=m.customer_id AND p.id>m.start_payment_id WHERE p.payment_status='completed' AND ROUND(p.amount*100)>=1 AND NOT EXISTS(SELECT 1 FROM joslink_sms_ledger l WHERE l.reference='auto:payment:'||p.id) ORDER BY p.id LIMIT ?").bind(t,TOPUP_BATCH).run();
 const reverse=await e.DB.prepare("INSERT OR IGNORE INTO joslink_sms_ledger(account_id,kind,amount_paisa,reference,created_at_ms) SELECT l.account_id,'adjust',-l.amount_paisa,'auto:reversal:'||substr(l.reference,14),? FROM joslink_sms_ledger l JOIN payments p ON 'auto:payment:'||p.id=l.reference WHERE l.kind='topup' AND l.reference LIKE 'auto:payment:%' AND p.payment_status<>'completed' AND NOT EXISTS(SELECT 1 FROM joslink_sms_ledger r WHERE r.reference='auto:reversal:'||substr(l.reference,14)) LIMIT ?").bind(t,TOPUP_BATCH).run();
 return {credited:credit.meta.changes??0,reversed:reverse.meta.changes??0};
}
