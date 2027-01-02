import type {HubContext} from "./system-hub-access.server";
import {hasPermission} from "./auth.server";
import {checkoutKey,pilotKey} from "./bkash-v2-live-uat.server";
import {upayPrefix} from "./upay-sandbox-model.server";

/** Read-only Gateway Center projection for the System Hub.
 * It reports state that the payment and SMS modules already own: the active
 * mode, whether a profile is saved, the newest test or API result and recent
 * errors. It never decrypts a profile, never returns a credential, token,
 * phone number, reference ID or payload, and changes nothing. Mode switches
 * and test runs stay in each module, behind that module's own permission. */
export type GatewayRow={id:string;group:"payment"|"sms";label:string;mode:string;setup:string;lastActivity:string|null;lastResult:string|null;errors7d:number|null;held:number|null;manage:string|null};
export type GatewayError={at:string;gateway:string;environment:string;operation:string;code:string;http:number|null};
export type ServerSetting={name:string;purpose:string;present:boolean};
export type GatewayCenter={rows:GatewayRow[];errors:GatewayError[];serverSettings:ServerSetting[];generatedAt:string};

type Env=HubContext["env"]&Record<string,unknown>;
const DAY=86400000;
const WINDOW_DAYS=7;
const ERROR_LIMIT=100;
const safeCode=(v:unknown)=>typeof v==="string"&&/^[A-Za-z0-9_.:-]{1,64}$/.test(v)?v:typeof v==="number"&&Number.isSafeInteger(v)?String(v):"other";
const safeHttp=(v:unknown)=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=100&&v<=599?v:null;
const iso=(v:unknown)=>{
 if(typeof v==="number"&&Number.isSafeInteger(v)&&v>0&&v<=8640000000000000)return new Date(v).toISOString();
 if(typeof v==="string"&&/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/.test(v))return new Date(v.replace(" ","T")+(/Z$/.test(v)?"":"Z")).toISOString();
 return null;
};
const env=(c:HubContext)=>c.env as Env;
const present=(c:HubContext,name:string)=>{const v=env(c)[name];return typeof v==="string"?v.length>0:v!==undefined&&v!==null;};

// Optional tables may not be migrated everywhere; a missing table means "no data".
async function first<T>(c:HubContext,sql:string,...args:(string|number)[]):Promise<T|null>{
 try{return await c.env.DB.prepare(sql).bind(...args).first<T>();}catch{return null;}
}
async function rows<T>(c:HubContext,sql:string,...args:(string|number)[]):Promise<T[]>{
 try{return (await c.env.DB.prepare(sql).bind(...args).all<T>()).results??[];}catch{return [];}
}
async function n(c:HubContext,sql:string,...args:(string|number)[]){
 const row=await first<{n:number}>(c,sql,...args);
 return row&&Number.isSafeInteger(row.n)?row.n:null;
}
async function setting(c:HubContext,key:string){return (await first<{value:string}>(c,"SELECT value FROM settings WHERE key=?",key))?.value??null;}
function parse(raw:string|null):Record<string,unknown>|null{
 if(!raw)return null;
 try{const v=JSON.parse(raw);return v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;}catch{return null;}
}
const modeLabel=(environment:unknown,enabled=true)=>!enabled?"Off":environment==="live"?"Live":environment==="sandbox"?"Sandbox":"Not set";

const canPayments=(c:HubContext)=>hasPermission(c.actor,"payment.view")||hasPermission(c.actor,"payments.settlement.view");
const canSms=(c:HubContext)=>hasPermission(c.actor,"roles.manage");

async function merchantSetup(c:HubContext,providers:string[]){
 const marks=providers.map(()=>"?").join(",");
 const live=await n(c,`SELECT count(*) n FROM payment_merchant_accounts WHERE provider IN (${marks}) AND environment='live' AND status='verified' AND activation_at_ms IS NOT NULL AND activation_at_ms<=? AND (expiry_at_ms IS NULL OR expiry_at_ms>?)`,...providers,Date.now(),Date.now());
 const saved=await n(c,`SELECT count(*) n FROM payment_merchant_accounts WHERE provider IN (${marks})`,...providers);
 return {live:live??0,saved:saved??0};
}
const setupText=(m:{live:number;saved:number},profile:boolean)=>m.live>0?"Live merchant verified":m.saved>0||profile?"Saved, not verified":"Not set up";

async function bkashCheckout(c:HubContext):Promise<GatewayRow>{
 const t=c.tenant,since=Date.now()-WINDOW_DAYS*DAY;
 const master=await first<{environment:string;enabled:number}>(c,"SELECT environment,enabled FROM bkash_v2_mode_control WHERE tenant_id=?",t);
 const environment=master?.environment??env(c).BKASH_V2_ENVIRONMENT;
 const enabled=env(c).BKASH_V2_ENABLED==="true"&&(master?master.enabled===1:true);
 // Live customer checkout is open only while the module's switch names a merchant.
 const customerSwitch=await setting(c,checkoutKey(t));
 const customersOn=!!customerSwitch&&customerSwitch!=="{}";
 // Test-only mode: anything but a saved {"enabled":false} limits live checkout to test clients.
 const pilotRaw=await setting(c,pilotKey(t));
 const pilotOn=pilotRaw!==null&&pilotRaw!==undefined&&(()=>{try{return JSON.parse(pilotRaw).enabled!==false;}catch{return true;}})();
 const vault=await rows<{environment:string}>(c,"SELECT environment FROM bkash_v2_credential_vault WHERE tenant_id=? ORDER BY environment='live'",t);
 const liveMerchant=await n(c,"SELECT count(*) n FROM bkash_v2_settings s JOIN payment_merchant_accounts m ON m.id=s.merchant_account_id WHERE s.tenant_id=? AND s.environment='live' AND s.enabled=1 AND m.status='verified'",t);
 const last=await first<{at:number;status:string}>(c,"SELECT updated_at_ms at,status FROM bkash_v2_transactions WHERE tenant_id=? ORDER BY updated_at_ms DESC LIMIT 1",t);
 const apiLast=await first<{at:number;operation:string;http:number|null}>(c,"SELECT created_at_ms at,operation,http_status http FROM bkash_v2_api_logs WHERE tenant_id=? ORDER BY id DESC LIMIT 1",t);
 const apiErrors=await n(c,"SELECT count(*) n FROM bkash_v2_api_logs WHERE tenant_id=? AND created_at_ms>=? AND (http_status IS NULL OR http_status>=400 OR (json_valid(response_json) AND coalesce(json_extract(response_json,'$.statusCode'),'0000')<>'0000'))",t,since);
 const txErrors=await n(c,"SELECT count(*) n FROM bkash_v2_transactions WHERE tenant_id=? AND updated_at_ms>=? AND external_code IS NOT NULL",t,since);
 const held=await n(c,"SELECT count(*) n FROM bkash_v2_transactions WHERE tenant_id=? AND status IN ('creating','create_unknown','initiated','executing','query_pending','cancel_review','verified')",t);
 const newest=[last&&{at:last.at,text:"Order "+safeCode(last.status)},apiLast&&{at:apiLast.at,text:"API "+safeCode(apiLast.operation)+(apiLast.http?" · HTTP "+safeHttp(apiLast.http):"")}].filter(Boolean).sort((a,b)=>b!.at-a!.at)[0]||null;
 const setup=(liveMerchant??0)>0?"Live merchant verified":vault.length?"Saved: "+[...new Set(vault.map(v=>v.environment==="live"?"Live":"Sandbox"))].join(" + "):present(c,"BKASH_V2_APP_KEY")?"Saved in server settings":"Not set up";
 return {id:"bkash-checkout",group:"payment",label:"bKash Checkout",mode:environment==="live"&&enabled&&!customersOn?"Live (customers off)":environment==="live"&&enabled&&pilotOn?"Live (test clients only)":modeLabel(environment,enabled),setup,lastActivity:newest?iso(newest.at):null,lastResult:newest?.text??null,
  errors7d:apiErrors===null&&txErrors===null?null:(apiErrors??0)+(txErrors??0),held,manage:canPayments(c)?"/settings/payments/bkash-v2":null};
}

async function globalMode(c:HubContext,provider:string){
 const v=parse(await setting(c,"payments:global-mode:v2:"+c.tenant+":"+provider));
 return v&&(v.environment==="live"||v.environment==="sandbox")?String(v.environment):null;
}
async function globalProfiles(c:HubContext,provider:string){
 return (await n(c,"SELECT count(*) n FROM settings WHERE substr(key,1,?)=?",("payments:global-vault:v2:"+c.tenant+":"+provider+":").length,"payments:global-vault:v2:"+c.tenant+":"+provider+":"))??0;
}
async function uniformReport(c:HubContext,provider:string){
 const prefix="payments:uniform-test:v1:"+c.tenant+":"+provider+":";
 const row=await first<{value:string;updated_at:string}>(c,"SELECT value,updated_at FROM settings WHERE substr(key,1,?)=? AND key NOT LIKE '%:gate' ORDER BY updated_at DESC LIMIT 1",prefix.length,prefix);
 const report=parse(row?.value??null)?.report as Record<string,unknown>|undefined;
 return row?{at:iso(row.updated_at),status:report?safeCode(report.status):"other"}:null;
}

async function nagadCheckout(c:HubContext):Promise<GatewayRow>{
 const t=c.tenant,since=Date.now()-WINDOW_DAYS*DAY;
 const mode=await globalMode(c,"nagad")??await globalMode(c,"NAGAD_CHECKOUT");
 const merchants=await merchantSetup(c,["nagad","NAGAD_CHECKOUT"]);
 const profiles=await globalProfiles(c,"nagad")+await globalProfiles(c,"NAGAD_CHECKOUT");
 const last=await first<{at:number;operation:string;outcome:string;environment:string}>(c,"SELECT created_at_ms at,operation,outcome,environment FROM nagad_api_logs WHERE tenant_id=? ORDER BY id DESC LIMIT 1",t);
 const errors=await n(c,"SELECT count(*) n FROM nagad_api_logs WHERE tenant_id=? AND created_at_ms>=? AND outcome NOT IN ('http_ok_unverified','verified','success')",t,since);
 const held=await n(c,"SELECT count(*) n FROM payment_checkout_attempts WHERE gateway='nagad' AND environment='live' AND status IN ('draft','pending','initiated','review','verified')");
 return {id:"nagad-checkout",group:"payment",label:"Nagad Checkout",mode:modeLabel(mode),setup:setupText(merchants,profiles>0),
  lastActivity:last?iso(last.at):null,lastResult:last?safeCode(last.operation)+" · "+safeCode(last.outcome):null,errors7d:errors,held,manage:canPayments(c)?"/payments?provider=nagad":null};
}

async function globalGateway(c:HubContext,id:string,label:string,provider:string,merchantProviders:string[]):Promise<GatewayRow>{
 const mode=await globalMode(c,provider);
 const merchants=await merchantSetup(c,merchantProviders);
 const profiles=await globalProfiles(c,provider);
 const report=await uniformReport(c,provider);
 const failed=report&&/fail|error|reject|invalid|mismatch|denied/i.test(report.status)?1:0;
 return {id,group:"payment",label,mode:modeLabel(mode),setup:setupText(merchants,profiles>0),lastActivity:report?.at??null,lastResult:report?"Test "+report.status:null,
  errors7d:report?failed:null,held:null,manage:canPayments(c)?"/payments?provider="+encodeURIComponent(provider):null};
}

async function upay(c:HubContext):Promise<GatewayRow>{
 const base=await globalGateway(c,"upay","UPay","upay",["upay","UPAY_CHECKOUT"]);
 const prefix=upayPrefix(c.tenant)+"run:";
 const run=await first<{value:string;updated_at:string}>(c,"SELECT value,updated_at FROM settings WHERE substr(key,1,?)=? ORDER BY updated_at DESC LIMIT 1",prefix.length,prefix);
 const v=parse(run?.value??null);
 return run?{...base,lastActivity:iso(run.updated_at),lastResult:"Test "+safeCode(v?.status)}:base;
}

async function paybillV14(c:HubContext):Promise<GatewayRow>{
 const profiles=await n(c,"SELECT count(*) n FROM bkash_paybill_v14_profiles");
 const review=await n(c,"SELECT count(*) n FROM bkash_paybill_v14_review");
 const on=present(c,"BKASH_V14_INGRESS")&&present(c,"BKASH_V14_ENVIRONMENT");
 const environment=env(c).BKASH_V14_ENVIRONMENT;
 return {id:"bkash-paybill-v14",group:"payment",label:"bKash PayBill v1.4",mode:on?modeLabel(environment):"Off",setup:(profiles??0)>0?"Saved, not verified":"Not set up",
  lastActivity:null,lastResult:null,errors7d:null,held:review,manage:canPayments(c)?"/settings/payments/bkash-paybill-v14":null};
}

async function personalMfs(c:HubContext):Promise<GatewayRow>{
 const configs=await n(c,"SELECT count(*) n FROM mfs_personal_webhook_configs");
 const last=await first<{at:string}>(c,"SELECT max(created_at) at FROM mfs_personal_sms_logs");
 return {id:"personal-mfs",group:"payment",label:"Personal bKash/Nagad SMS match",mode:env(c).MFS_SMS_INGEST_MODE==="review-only"?"Review only":"Off",setup:(configs??0)>0?"Saved":"Not set up",
  lastActivity:iso(last?.at),lastResult:null,errors7d:null,held:null,manage:canPayments(c)?"/payments":null};
}

async function smsGateways(c:HubContext):Promise<GatewayRow[]>{
 const prefix="sms_vault:"+c.tenant+":";
 const keys=await rows<{key:string;value:string}>(c,"SELECT key,value FROM settings WHERE substr(key,1,?)=?",prefix.length,prefix);
 const state=new Map<string,{saved:boolean;enabled:string|null;deleted:boolean}>();
 for(const {key,value} of keys){
  const [provider,suffix]=key.slice(prefix.length).split(":");
  if(!/^[a-z0-9_-]{1,64}$/.test(provider))continue;
  const s=state.get(provider)??{saved:false,enabled:null,deleted:false};
  if(suffix===undefined)s.saved=true;else if(suffix==="enabled")s.enabled=value;else if(suffix==="deleted")s.deleted=value==="1";
  state.set(provider,s);
 }
 const since=new Date(Date.now()-WINDOW_DAYS*DAY).toISOString().replace("T"," ").slice(0,19);
 const out:GatewayRow[]=[];
 for(const [provider,s] of state){
  if(s.deleted||!s.saved)continue;
  const last=await first<{at:string;status:string;http:number|null}>(c,"SELECT created_at at,status,provider_http_status http FROM sms_logs WHERE tenant_id=? AND provider=? ORDER BY created_at DESC LIMIT 1",c.tenant,provider);
  const errors=await n(c,"SELECT count(*) n FROM sms_logs WHERE tenant_id=? AND provider=? AND created_at>=? AND status IN ('rejected','failed','invalid','unknown')",c.tenant,provider,since);
  out.push({id:"sms-"+provider,group:"sms",label:"SMS · "+provider,mode:s.enabled==="0"?"Off":"On",setup:"Saved",lastActivity:iso(last?.at),lastResult:last?safeCode(last.status)+(last.http?" · HTTP "+safeHttp(last.http):""):null,
   errors7d:errors,held:null,manage:canSms(c)?"/settings/sms-management":null});
 }
 return out.sort((a,b)=>a.label.localeCompare(b.label));
}

async function errorLog(c:HubContext):Promise<GatewayError[]>{
 const t=c.tenant,since=Date.now()-WINDOW_DAYS*DAY,sinceText=new Date(since).toISOString().replace("T"," ").slice(0,19),out:GatewayError[]=[];
 for(const r of await rows<{at:number;operation:string;http:number|null;code:unknown}>(c,"SELECT created_at_ms at,operation,http_status http,CASE WHEN json_valid(response_json) THEN coalesce(json_extract(response_json,'$.statusCode'),json_extract(response_json,'$.errorCode')) END code FROM bkash_v2_api_logs WHERE tenant_id=? AND created_at_ms>=? AND (http_status IS NULL OR http_status>=400 OR (json_valid(response_json) AND coalesce(json_extract(response_json,'$.statusCode'),'0000')<>'0000')) ORDER BY id DESC LIMIT ?",t,since,ERROR_LIMIT))
  out.push({at:iso(r.at)!,gateway:"bKash Checkout",environment:"Sandbox",operation:safeCode(r.operation),code:r.code==null?(r.http?"HTTP_"+r.http:"NO_RESPONSE"):safeCode(r.code),http:safeHttp(r.http)});
 for(const r of await rows<{at:number;environment:string;status:string;code:unknown}>(c,"SELECT updated_at_ms at,environment,status,external_code code FROM bkash_v2_transactions WHERE tenant_id=? AND updated_at_ms>=? AND external_code IS NOT NULL ORDER BY updated_at_ms DESC LIMIT ?",t,since,ERROR_LIMIT))
  out.push({at:iso(r.at)!,gateway:"bKash Checkout",environment:modeLabel(r.environment),operation:"order "+safeCode(r.status),code:safeCode(r.code),http:null});
 for(const r of await rows<{at:number;environment:string;operation:string;outcome:string;http:number|null;code:unknown}>(c,"SELECT created_at_ms at,environment,operation,outcome,http_status http,CASE WHEN json_valid(response_json) THEN coalesce(json_extract(response_json,'$.errorCode'),json_extract(response_json,'$.statusCode')) END code FROM nagad_api_logs WHERE tenant_id=? AND created_at_ms>=? AND outcome NOT IN ('http_ok_unverified','verified','success') ORDER BY id DESC LIMIT ?",t,since,ERROR_LIMIT))
  out.push({at:iso(r.at)!,gateway:"Nagad Checkout",environment:modeLabel(r.environment),operation:safeCode(r.operation),code:r.code==null?safeCode(r.outcome):safeCode(r.code),http:safeHttp(r.http)});
 for(const r of await rows<{at:string;gateway:string;environment:string;status:string}>(c,"SELECT updated_at at,gateway,environment,status FROM payment_checkout_attempts WHERE status IN ('review','failed') AND updated_at>=? ORDER BY updated_at DESC LIMIT ?",sinceText,ERROR_LIMIT))
  out.push({at:iso(r.at)!,gateway:r.gateway==="nagad"?"Nagad Checkout":r.gateway==="bkash"?"bKash Checkout":safeCode(r.gateway),environment:modeLabel(r.environment),operation:"checkout",code:r.status==="review"?"NEEDS_REVIEW":"FAILED",http:null});
 for(const r of await rows<{at:string;provider:string;status:string;http:number|null}>(c,"SELECT created_at at,provider,status,provider_http_status http FROM sms_logs WHERE tenant_id=? AND created_at>=? AND status IN ('rejected','failed','invalid','unknown') ORDER BY created_at DESC LIMIT ?",t,sinceText,ERROR_LIMIT))
  out.push({at:iso(r.at)!,gateway:"SMS · "+safeCode(r.provider),environment:"Live",operation:"send",code:safeCode(r.status).toUpperCase(),http:safeHttp(r.http)});
 return out.filter(e=>e.at).sort((a,b)=>b.at.localeCompare(a.at)).slice(0,ERROR_LIMIT);
}

// Names only: whether each optional server setting exists. Values are never read out.
const SERVER_SETTINGS:readonly [string,string][]=[
 ["PAYMENT_CREDENTIAL_ENCRYPTION_KEY","Payment profile encryption"],
 ["BKASH_V2_CREDENTIAL_VAULT_KEY","bKash Checkout profile encryption"],
 ["BKASH_V2_TOKEN_ENCRYPTION_KEY","bKash Checkout token cache"],
 ["PAYBILL_PAYMENT_ORIGIN","bKash/Nagad PayBill callback address"],
 ["PAYBILL_PAYMENT_AUTH_CONTRACT","bKash/Nagad PayBill callback check"],
 ["PAYBILL_PAYMENT_ENVIRONMENT","bKash/Nagad PayBill mode"],
 ["PAYBILL_PAYMENT_VERIFICATION_MODE","bKash/Nagad PayBill verification"],
 ["BKASH_V14_INGRESS","bKash PayBill v1.4 intake"],
 ["BKASH_V14_ENVIRONMENT","bKash PayBill v1.4 mode"],
 ["BKASH_V14_VAULT_KEY","bKash PayBill v1.4 encryption"],
 ["MFS_SMS_INGEST_MODE","Personal number SMS match"],
 ["SMS_VAULT_ROOT_KEY","SMS gateway encryption"],
];

export async function gatewayCenter(c:HubContext):Promise<GatewayCenter>{
 const payment=await Promise.all([
  bkashCheckout(c),nagadCheckout(c),
  globalGateway(c,"bkash-paybill","bKash PayBill","BKASH_PAYBILL",["BKASH_PAYBILL"]),
  globalGateway(c,"nagad-paybill","Nagad PayBill","NAGAD_PAYBILL",["NAGAD_PAYBILL"]),
  paybillV14(c),upay(c),
  globalGateway(c,"sslcommerz","SSLCommerz","sslcommerz",["sslcommerz"]),
  globalGateway(c,"rocket","Rocket","rocket",["rocket","ROCKET_CHECKOUT"]),
  personalMfs(c),
 ]);
 return {rows:[...payment,...await smsGateways(c)],errors:await errorLog(c),serverSettings:SERVER_SETTINGS.map(([name,purpose])=>({name,purpose,present:present(c,name)})),generatedAt:new Date().toISOString()};
}
