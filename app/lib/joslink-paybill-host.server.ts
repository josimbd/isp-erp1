import {HostError} from "./joslink-sms-host.server";
import {sharedEnabled,modeFor,routeSingleCode,recordCollection,type SharedEnv,type CodeMatch} from "./joslink-shared-channels.server";
import {signForward,type ForwardSignEnv} from "./joslink-paybill-forward.server";
import {boundedPaybillBody,credentialInput,generatePaybillCredential,paybillSourceAllowed,paybillSourceEntry,parseV14Body} from "./bkash-paybill-v14.server";
import {encryptMerchant,decryptMerchantScoped} from "./payment-merchant-vault.server";

/** JOSLink bKash PayBill, host side (the owner installation).
 *
 * bKash calls one of the owner's billers: "shared" (one biller for every ISP on
 * the "one shared" option, which finds the ISP by its own client code) or a
 * client ISP's account ID (that ISP's "separate" biller). The owner checks
 * bKash's login and source address, then passes the call on, signed, to the
 * ISP's own PayBill receiver, which posts the payment to the customer's bill
 * exactly as if bKash had called it. The client code is never changed.
 *
 * A payBill is answered only after the ISP answered; money the owner took is
 * then recorded once for that ISP in the collection ledger. Anything unclear
 * (an ISP that does not answer, a code two ISPs know) is refused, never guessed.
 * Logins are stored encrypted and never shown after they are made or set. */
export type PaybillHostEnv=SharedEnv&ForwardSignEnv&{JOSLINK_PAYBILL_VAULT_KEY?:string};
type Op="queryBill"|"payBill"|"searchTransaction";
type Fetcher=(input:Request)=>Promise<Response>;
type Answer={status:number;body:Record<string,string>}|null;
type IspLink={account_id:string;origin:string;encrypted_credentials:string;encryption_iv:string};
type Route={trx_ref:string;biller_id:string;account_id:string;amount_minor:number;state:string};

export const PAYBILL_SOURCES_KEY="joslink_paybill_host.source-ips";
export const PAYBILL_FANOUT_LIMIT=25;
const OPS:ReadonlySet<string>=new Set(["queryBill","payBill","searchTransaction"]);
const BILLER=/^(?:shared|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)$/;
const TRX=/^[A-Za-z0-9_-]{4,100}$/;
const TIMEOUT_MS=8000;
const AUTH=["UserName","Password","keyValue"];
const headers={"Cache-Control":"private, no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"};
const answer=(body:Record<string,string>,status=200)=>Response.json(body,{status,headers});
const error=(code:string,msg:string,status=200)=>answer({ErrorCode:code,ErrorMsg:msg},status);
const notReady=()=>error("503","PayBill unavailable",503);
const vaultReady=(e:PaybillHostEnv)=>/^[a-f0-9]{64}$/i.test(e.JOSLINK_PAYBILL_VAULT_KEY||"");
const billerScope=(id:string)=>["joslink-paybill-biller",0,null,"receiver",id];
const ispScope=(id:string)=>["joslink-paybill-isp",0,null,"forward",id];
const now=()=>Date.now();
const encoder=new TextEncoder();

function moneyMinor(s:string|undefined){
 if(!s||!/^[0-9]{1,8}(?:\.[0-9]{1,2})?$/.test(s))return null;
 const [a,b=""]=s.split(".");const n=Number(a)*100+Number(b.padEnd(2,"0"));
 return n>0&&Number.isSafeInteger(n)?n:null;
}
async function same(a:string,b:string){
 const [x,y]=await Promise.all([crypto.subtle.digest("SHA-256",encoder.encode(a)),crypto.subtle.digest("SHA-256",encoder.encode(b))]);
 const p=new Uint8Array(x),q=new Uint8Array(y);let d=0;for(let i=0;i<p.length;i++)d|=p[i]^q[i];return d===0;
}
export async function paybillHostSources(e:PaybillHostEnv):Promise<string[]>{
 const row=await e.DB.prepare("SELECT value FROM settings WHERE key=?").bind(PAYBILL_SOURCES_KEY).first<{value:string}>();
 try{const a:unknown=JSON.parse(row?.value||"[]");return Array.isArray(a)?a.map(paybillSourceEntry).filter((x):x is string=>!!x).slice(0,32):[];}catch{return [];}
}
function httpsOrigin(v:unknown){
 if(typeof v!=="string"||v.length>200)return null;
 try{const u=new URL(v);return u.protocol==="https:"&&u.origin===v&&!u.username&&!u.password&&u.hostname.includes(".")?v:null;}catch{return null;}
}
/** ISPs on the "one shared" option that have a linked receiver. */
async function sharedIsps(e:PaybillHostEnv){
 const rows=(await e.DB.prepare(`SELECT i.account_id,i.origin,i.encrypted_credentials,i.encryption_iv FROM joslink_paybill_isps i
  JOIN joslink_channel_modes m ON m.account_id=i.account_id AND m.channel='bkash_paybill' AND m.mode='single'
  JOIN joslink_sms_accounts a ON a.account_id=i.account_id AND a.enabled=1 AND a.parent_account_id IS NULL
  ORDER BY i.account_id LIMIT ?`).bind(PAYBILL_FANOUT_LIMIT+1).all<IspLink>()).results??[];
 const out:IspLink[]=[];for(const r of rows)if(await modeFor(e,r.account_id,"bkash_paybill")==="single")out.push(r);
 return out;
}
async function ispLink(e:PaybillHostEnv,account:string){
 return e.DB.prepare("SELECT account_id,origin,encrypted_credentials,encryption_iv FROM joslink_paybill_isps WHERE account_id=?").bind(account).first<IspLink>();
}
/** Pass one call on to an ISP's own receiver with the ISP's login in place of
 * the owner's. null means no clear answer (network, timeout, server error). */
async function forward(e:PaybillHostEnv,link:IspLink,op:Op,fields:Record<string,string>,fetcher:Fetcher):Promise<Answer>{
 try{
  const login=await decryptMerchantScoped(link,e.JOSLINK_PAYBILL_VAULT_KEY!,ispScope(link.account_id));
  const body=JSON.stringify({...Object.fromEntries(Object.entries(fields).filter(([k])=>!AUTH.includes(k))),UserName:login.username,Password:login.password,keyValue:login.keyValue});
  const path="/api/"+op,signed=await signForward(e,link.account_id,path,body);
  const r=await fetcher(new Request(link.origin+path,{method:"POST",redirect:"error",signal:AbortSignal.timeout(TIMEOUT_MS),headers:{"Content-Type":"application/json",...signed},body}));
  if(r.status>=500)return null;
  const parsed:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await boundedPaybillBody(r)));
  if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))return null;
  const out:Record<string,string>={};for(const [k,v] of Object.entries(parsed))if(typeof v==="string"&&/^[A-Za-z]{2,32}$/.test(k)&&v.length<=256)out[k]=v;
  return typeof out.ErrorCode==="string"?{status:r.status,body:out}:null;
 }catch{return null;}
}
/** Does this ISP's answer show that it has the customer? */
function holdsCustomer(a:Answer){
 if(!a)return false;const c=a.body.ErrorCode;
 return c==="200"||c==="436"||c==="439"||(c==="404"&&a.body.ErrorMsg==="No outstanding bill matches");
}
/** Find the one ISP on the shared biller that has this client code. */
async function findIsp(e:PaybillHostEnv,fields:Record<string,string>,fetcher:Fetcher){
 const isps=await sharedIsps(e);
 if(isps.length>PAYBILL_FANOUT_LIMIT)return {kind:"busy" as const};
 const query:Record<string,string>={CustomerNo:fields.CustomerNo,...(fields.BillMonth?{BillMonth:fields.BillMonth}:{}),...(fields.Amount?{Amount:fields.Amount}:{})};
 const answers=await Promise.all(isps.map(async link=>({link,a:await forward(e,link,"queryBill",query,fetcher)})));
 const matches:CodeMatch[]=answers.filter(x=>holdsCustomer(x.a)).map(x=>({account_id:x.link.account_id}));
 // An ISP that did not answer could hold the same code: never pick around it.
 if(answers.some(x=>x.a===null))return {kind:"unclear" as const};
 const r=routeSingleCode(matches);
 if(!r.ok)return {kind:r.reason};
 const hit=answers.find(x=>x.link.account_id===r.account_id)!;
 return {kind:"found" as const,link:hit.link,answer:hit.a!};
}
async function route(e:PaybillHostEnv,trx:string){
 return e.DB.prepare("SELECT trx_ref,biller_id,account_id,amount_minor,state FROM joslink_paybill_routes WHERE trx_ref=?").bind(trx.toLowerCase()).first<Route>();
}
async function setState(e:PaybillHostEnv,trx:string,state:string){
 await e.DB.prepare("UPDATE joslink_paybill_routes SET state=?,updated_at_ms=? WHERE trx_ref=? AND state<>'completed'").bind(state,now(),trx.toLowerCase()).run();
}
/** After the ISP posted it: record the money once for that ISP. */
async function completed(e:PaybillHostEnv,r:Route,trx:string){
 try{
  await recordCollection(e,{account_id:r.account_id,channel:"bkash_paybill",provider_reference:trx,amount_paisa:r.amount_minor});
  await setState(e,trx,"completed");
 }catch{/* Ledger conflict stays open for review; the ISP's answer still stands. */}
}

export async function handlePaybillHost(e:PaybillHostEnv,request:Request,billerParam:unknown,opParam:unknown,fetcher:Fetcher=r=>fetch(r)){
 if(typeof opParam!=="string"||!OPS.has(opParam))return error("404","Data not found",404);
 const op=opParam as Op;
 if(request.method!=="POST")return error("406","POST required",405);
 if(new URL(request.url).search)return error("435","Unexpected query fields",400);
 if(!sharedEnabled(e))return error("404","Data not found",404);
 if(!vaultReady(e)||!e.JOSLINK_PAYBILL_FORWARD_KEY)return notReady();
 if(typeof billerParam!=="string"||!BILLER.test(billerParam))return error("403","Authentication failed",403);
 const biller=billerParam;
 try{
  // Only bKash's listed addresses may call; an empty list lets no one in.
  const sources=await paybillHostSources(e);
  if(!paybillSourceAllowed(sources,request.headers.get("CF-Connecting-IP")))return error("403","Authentication failed",403);
  const row=await e.DB.prepare("SELECT encrypted_credentials,encryption_iv FROM joslink_paybill_billers WHERE biller_id=? AND enabled=1").bind(biller).first<{encrypted_credentials:string;encryption_iv:string}>();
  if(!row)return error("403","Authentication failed",403);
  let f:Record<string,string>;
  try{f=await parseV14Body(request,op);}catch{return error("406","Mandatory field missing or malformed",400);}
  if(AUTH.some(k=>!f[k]))return error("406","Mandatory field missing",400);
  const login=await decryptMerchantScoped(row,e.JOSLINK_PAYBILL_VAULT_KEY!,billerScope(biller));
  const ok=await Promise.all([same(f.UserName,login.username||""),same(f.Password,login.password||""),same(f.keyValue,login.keyValue||"")]);
  if(ok.includes(false))return error("403","Authentication failed",403);
  if(op!=="queryBill"&&!TRX.test(f.TrxId||""))return error("406","Valid TrxId required",400);
  if(op!=="searchTransaction"&&!/^[A-Za-z0-9._-]{1,64}$/.test(f.CustomerNo||""))return error("406","Valid CustomerNo required",400);
  const separate=biller!=="shared";
  if(separate&&await modeFor(e,biller,"bkash_paybill")!=="separate")return error("404","Data not found",404);

  if(op==="searchTransaction"){
   const r=await route(e,f.TrxId);
   if(!r||r.biller_id!==biller)return error("404","Transaction not found");
   const link=await ispLink(e,r.account_id);if(!link)return notReady();
   const a=await forward(e,link,op,{TrxId:f.TrxId},fetcher);
   if(!a)return notReady();
   if(a.body.ErrorCode==="200"&&r.state!=="completed")await completed(e,r,f.TrxId);
   return answer(a.body,a.status);
  }

  // Which ISP: the separate biller's own, a transaction seen before, or the one
  // shared ISP that has this client code.
  let link:IspLink|null=null,found:Answer=null;
  const prior=op==="payBill"?await route(e,f.TrxId):null;
  if(prior&&prior.biller_id!==biller)return error("435","Routing conflict; review prior payment",409);
  if(separate)link=await ispLink(e,biller);
  else if(prior)link=await ispLink(e,prior.account_id);
  else{
   const hit=await findIsp(e,f,fetcher);
   if(hit.kind==="found"){link=hit.link;found=hit.answer;}
   else if(hit.kind==="NOT_FOUND")return error("404","Customer not found");
   else if(hit.kind==="AMBIGUOUS")return error("404","Customer code is not unique");
   else return notReady();
  }
  if(!link)return notReady();
  if(op==="queryBill"){
   const a=found??await forward(e,link,op,f,fetcher);
   return a?answer(a.body,a.status):notReady();
  }
  const minor=moneyMinor(f.Amount);if(minor===null)return error("435","Invalid Amount");
  const trx=f.TrxId.toLowerCase();
  await e.DB.prepare("INSERT INTO joslink_paybill_routes(trx_ref,biller_id,account_id,amount_minor,state,created_at_ms,updated_at_ms) VALUES(?,?,?,?,'sent',?,?) ON CONFLICT(trx_ref) DO NOTHING")
   .bind(trx,biller,link.account_id,minor,now(),now()).run();
  const r=await route(e,trx);
  if(!r||r.biller_id!==biller||r.account_id!==link.account_id||r.amount_minor!==minor)return error("435","Routing conflict; review prior payment",409);
  const a=await forward(e,link,op,f,fetcher);
  if(!a){await setState(e,trx,"unknown");return notReady();}
  if(a.body.ErrorCode==="200")await completed(e,r,f.TrxId);
  else if(r.state!=="completed")await setState(e,trx,"failed");
  return answer(a.body,a.status);
 }catch(x){return x instanceof Response?x:notReady();}
}

/** System Hub: billers, linked ISPs and bKash source addresses. Logins are
 * written only; a new biller login is shown once, when it is made. */
export async function paybillOverview(e:PaybillHostEnv){
 if(!sharedEnabled(e))return {paybill:{enabled:false}};
 const [billers,isps,sources,open]=await Promise.all([
  e.DB.prepare("SELECT biller_id,enabled,updated_at_ms FROM joslink_paybill_billers ORDER BY biller_id LIMIT 500").all(),
  e.DB.prepare("SELECT account_id,origin,updated_at_ms FROM joslink_paybill_isps ORDER BY account_id LIMIT 500").all(),
  paybillHostSources(e),
  e.DB.prepare("SELECT trx_ref,biller_id,account_id,amount_minor,state,updated_at_ms FROM joslink_paybill_routes WHERE state IN('sent','unknown','failed') ORDER BY updated_at_ms DESC LIMIT 50").all(),
 ]);
 return {paybill:{enabled:true,vault_ready:vaultReady(e),signing_ready:!!e.JOSLINK_PAYBILL_FORWARD_KEY,billers:billers.results??[],isps:isps.results??[],sources,open_routes:open.results??[]}};
}
export async function paybillChange(e:PaybillHostEnv,input:Record<string,unknown>,staffId:number,origin:string){
 if(!sharedEnabled(e))throw new HostError("SHARED_CHANNELS_OFF",404);
 const op=input.op;
 if(op==="paybill-sources"){
  const list=input.sources;
  if(!Array.isArray(list)||list.length>32)throw new HostError("INVALID_SOURCES");
  const clean=list.map(paybillSourceEntry);if(clean.some(x=>!x))throw new HostError("INVALID_SOURCES");
  await e.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(PAYBILL_SOURCES_KEY,JSON.stringify(clean)).run();
  return {sources:clean};
 }
 if(!vaultReady(e))throw new HostError("VAULT_NOT_READY",503);
 const biller=input.biller_id;
 if(op==="paybill-biller-create"){
  if(typeof biller!=="string"||!BILLER.test(biller))throw new HostError("INVALID_BILLER");
  if(biller!=="shared"&&!await e.DB.prepare("SELECT 1 FROM joslink_sms_accounts WHERE account_id=? AND parent_account_id IS NULL").bind(biller).first())throw new HostError("ACCOUNT_NOT_FOUND",404);
  if(await e.DB.prepare("SELECT 1 FROM joslink_paybill_billers WHERE biller_id=?").bind(biller).first())throw new HostError("BILLER_EXISTS",409);
  const made=generatePaybillCredential(),box=await encryptMerchant(made,e.JOSLINK_PAYBILL_VAULT_KEY!,billerScope(biller));
  await e.DB.prepare("INSERT INTO joslink_paybill_billers(biller_id,encrypted_credentials,encryption_iv,enabled,updated_at_ms,updated_by) VALUES(?,?,?,1,?,?)").bind(biller,box.encrypted_credentials,box.encryption_iv,now(),staffId).run();
  const base=origin+"/api/joslink-paybill/"+biller+"/";
  return {biller_id:biller,credentials:made,endpoints:{queryBill:base+"queryBill",payBill:base+"payBill",searchTransaction:base+"searchTransaction"},shown_once:true};
 }
 if(op==="paybill-biller-enabled"){
  if(typeof biller!=="string"||!BILLER.test(biller)||typeof input.enabled!=="boolean")throw new HostError("INVALID_BILLER");
  const r=await e.DB.prepare("UPDATE joslink_paybill_billers SET enabled=?,updated_at_ms=?,updated_by=? WHERE biller_id=?").bind(input.enabled?1:0,now(),staffId,biller).run();
  if(!r.meta.changes)throw new HostError("BILLER_NOT_FOUND",404);
  return {biller_id:biller,enabled:input.enabled};
 }
 if(op==="paybill-isp-link"){
  const account=input.account_id,o=httpsOrigin(input.origin),login=credentialInput(input.login);
  if(typeof account!=="string"||!await e.DB.prepare("SELECT 1 FROM joslink_sms_accounts WHERE account_id=? AND parent_account_id IS NULL").bind(account).first())throw new HostError("ACCOUNT_NOT_FOUND",404);
  if(!o)throw new HostError("INVALID_ORIGIN");
  if(!login)throw new HostError("INVALID_LOGIN");
  const box=await encryptMerchant(login,e.JOSLINK_PAYBILL_VAULT_KEY!,ispScope(account));
  await e.DB.prepare(`INSERT INTO joslink_paybill_isps(account_id,origin,encrypted_credentials,encryption_iv,updated_at_ms,updated_by) VALUES(?,?,?,?,?,?)
   ON CONFLICT(account_id) DO UPDATE SET origin=excluded.origin,encrypted_credentials=excluded.encrypted_credentials,encryption_iv=excluded.encryption_iv,updated_at_ms=excluded.updated_at_ms,updated_by=excluded.updated_by`)
   .bind(account,o,box.encrypted_credentials,box.encryption_iv,now(),staffId).run();
  return {account_id:account,origin:o,linked:true};
 }
 throw new HostError("INVALID_OP");
}
