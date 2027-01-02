import {isSmsGatewayProvider,type SmsGatewayProvider,type SmsResult} from "./sms";
import {sendSmsViaVault} from "./sms-vault.server";
import {HostError,balance,hostSmsContext,type HostEnv} from "./joslink-sms-host.server";
import {modeFor,sharedEnabled,type SharedEnv} from "./joslink-shared-channels.server";

/** JOSLink message relay, host side (the owner's installation).
 *
 * A client ISP whose WhatsApp or Email is set to the owner's setup in System
 * Hub sends through the owner's gateway. Each message is charged once from
 * the ISP's JOSLink wallet at its rate for that channel, within a daily cap,
 * and refunded on a definite rejection. Only the ISP's own top-level account
 * may send; the owner's credentials and sender settings never leave here. */
export type RelayEnv=SharedEnv&{RESEND_API_KEY?:string;JOSLINK_EMAIL_FROM?:string};
export type RelayChannel="whatsapp"|"telegram"|"email";
type Caller={account_id:string;label:string;parent_account_id:string|null;enabled:number};
type Rate={rate_paisa:number;daily_cap:number};
export type VaultSender=(ctx:ReturnType<typeof hostSmsContext>,provider:SmsGatewayProvider,phone:string,message:string,id:string)=>Promise<SmsResult>;
export type EmailSender=(env:RelayEnv,mail:{from:string;to:string;replyTo?:string;subject:string;text:string;idempotencyKey:string})=>Promise<{accepted:boolean;definite:boolean;status?:number}>;

const REQUEST_ID=/^[A-Za-z0-9:._-]{8,80}$/;
const EMAIL=/^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
const DAY_MS=86400000;
const WHATSAPP_PROVIDERS=["meta_whatsapp_cloud","whatsapp_qr_api"];
const providerKey=(channel:RelayChannel)=>"joslink_message_host.provider."+channel;
const isRelayChannel=(v:unknown):v is RelayChannel=>v==="whatsapp"||v==="telegram"||v==="email";
const now=()=>Date.now();
const maskPhone=(digits:string)=>"***"+digits.slice(-4);

function requireRelay(e:RelayEnv){if(!sharedEnabled(e))throw new HostError("SHARED_CHANNELS_OFF",404);}
function relayChannel(v:unknown){if(!isRelayChannel(v))throw new HostError("INVALID_CHANNEL");return v;}
function phone(raw:unknown){
 let d=String(raw??"").replace(/\D/g,"");
 if(/^01[3-9]\d{8}$/.test(d))d="88"+d;
 if(!/^8801[3-9]\d{8}$/.test(d))throw new HostError("INVALID_RECIPIENT");
 return d;
}
function email(raw:unknown){
 const v=typeof raw==="string"?raw.trim():"";
 if(!EMAIL.test(v)||v.includes(".."))throw new HostError("INVALID_RECIPIENT");
 return v;
}
async function whatsappProvider(e:RelayEnv){
 const v=(await e.DB.prepare("SELECT value FROM settings WHERE key=?").bind(providerKey("whatsapp")).first<{value:string}>())?.value;
 if(!v||!WHATSAPP_PROVIDERS.includes(v)||!isSmsGatewayProvider(v))throw new HostError("HOST_GATEWAY_NOT_SELECTED",503);
 return v as SmsGatewayProvider;
}
/** The owner's sender address and display name. The ISP's name is shown, the
 * owner's verified address sends. Header-breaking characters are dropped. */
function emailSender(e:RelayEnv,ispLabel:string){
 const from=e.JOSLINK_EMAIL_FROM?.trim()??"";
 if(!EMAIL.test(from)||!e.RESEND_API_KEY?.trim())throw new HostError("HOST_EMAIL_UNAVAILABLE",503);
 const name=ispLabel.replace(/[\r\n"<>\\]/g," ").replace(/\s+/g," ").trim().slice(0,80)||"JOSLink";
 return `"${name}" <${from}>`;
}

const escapeHtml=(v:string)=>v.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"} as Record<string,string>)[c]);
/** Plain text only, sent as text and as escaped HTML. */
export const sendResendEmail:EmailSender=async(env,mail)=>{
 const html="<!doctype html><html><body><div style=\"white-space:pre-wrap;font-family:Arial,sans-serif;line-height:1.6\">"+escapeHtml(mail.text)+"</div></body></html>";
 try{
  const r=await fetch("https://api.resend.com/emails",{method:"POST",redirect:"manual",signal:AbortSignal.timeout(20000),
   headers:{"Authorization":"Bearer "+env.RESEND_API_KEY!.trim(),"Content-Type":"application/json","Idempotency-Key":mail.idempotencyKey},
   body:JSON.stringify({from:mail.from,to:[mail.to],subject:mail.subject,text:mail.text,html,...(mail.replyTo?{reply_to:mail.replyTo}:{})})});
  await r.body?.cancel();
  // 4xx other than rate limits means the provider refused this message.
  return {accepted:r.ok,definite:r.status>=400&&r.status<500&&r.status!==429,status:r.status};
 }catch{return {accepted:false,definite:false};}
};

export async function sendMessage(e:RelayEnv,caller:Caller,input:Record<string,unknown>,deps:{vault?:VaultSender;email?:EmailSender}={}){
 requireRelay(e);
 if(caller.parent_account_id)throw new HostError("ISP_ACCOUNT_REQUIRED",403);
 if(caller.enabled!==1)throw new HostError("ACCOUNT_DISABLED",403);
 const channel=relayChannel(input.channel);
 if(await modeFor(e,caller.account_id,channel)!=="separate")throw new HostError("CHANNEL_NOT_SHARED",403);
 // The owner's Telegram bot can only reach chats that started it; no ISP
 // customer has, so nothing is charged or sent until such a link exists.
 if(channel==="telegram")throw new HostError("TELEGRAM_NEEDS_CHAT_LINK",409);
 const requestId=String(input.request_id??"");if(!REQUEST_ID.test(requestId))throw new HostError("INVALID_REQUEST_ID");
 const message=typeof input.message==="string"?input.message:"";
 const limit=channel==="email"?5000:1000;
 if(!message.trim()||message.length>limit)throw new HostError("INVALID_MESSAGE");
 const subject=channel==="email"?(typeof input.subject==="string"?input.subject.replace(/[\r\n]+/g," ").trim():""):"";
 if(channel==="email"&&(!subject||subject.length>150))throw new HostError("INVALID_SUBJECT");
 const to=channel==="email"?email(input.to):phone(input.to);
 const replyTo=channel==="email"&&input.reply_to!==undefined&&input.reply_to!==""?email(input.reply_to):undefined;

 const previous=await e.DB.prepare("SELECT status FROM joslink_message_dispatch WHERE account_id=? AND request_id=?").bind(caller.account_id,requestId).first<{status:string}>();
 if(previous)return {request_id:requestId,status:previous.status,replay:true};
 const rate=await e.DB.prepare("SELECT rate_paisa,daily_cap FROM joslink_message_rates WHERE account_id=? AND channel=?").bind(caller.account_id,channel).first<Rate>();
 if(!rate)throw new HostError("RATE_NOT_SET",409);
 const sent=(await e.DB.prepare("SELECT COUNT(*) AS n FROM joslink_message_dispatch WHERE account_id=? AND channel=? AND created_at_ms>? AND status<>'rejected'").bind(caller.account_id,channel,now()-DAY_MS).first<{n:number}>())?.n??0;
 if(sent>=rate.daily_cap)throw new HostError("DAILY_CAP_REACHED",429);
 const from=channel==="email"?emailSender(e,caller.label):"";
 const provider=channel==="whatsapp"?await whatsappProvider(e):null;
 const key=caller.account_id+":"+requestId,recipient=channel==="email"?null:maskPhone(to),t=now();
 // A short balance turns the debit into 0, which the ledger CHECK rejects, so
 // nothing is charged and nothing is sent.
 try{
  await e.DB.batch([
   e.DB.prepare("INSERT INTO joslink_message_dispatch(account_id,request_id,channel,status,created_at_ms,updated_at_ms) VALUES(?,?,?,'sending',?,?)").bind(caller.account_id,requestId,channel,t,t),
   e.DB.prepare("INSERT INTO joslink_sms_ledger(account_id,kind,amount_paisa,request_id,parts,recipient,created_at_ms) SELECT ?,'debit',CASE WHEN COALESCE((SELECT SUM(amount_paisa) FROM joslink_sms_ledger WHERE account_id=?),0)>=? THEN -? ELSE 0 END,?,1,?,?")
    .bind(caller.account_id,caller.account_id,rate.rate_paisa,rate.rate_paisa,key,recipient,t),
  ]);
 }catch{
  const again=await e.DB.prepare("SELECT status FROM joslink_message_dispatch WHERE account_id=? AND request_id=?").bind(caller.account_id,requestId).first<{status:string}>();
  if(again)return {request_id:requestId,status:again.status,replay:true};
  const short=await balance(e,caller.account_id)<rate.rate_paisa;
  throw new HostError(short?"INSUFFICIENT_BALANCE":"CHARGE_FAILED",short?402:409);
 }
 let status:"accepted"|"rejected"|"unknown",http:number|null=null;
 if(channel==="email"){
  const r=await (deps.email??sendResendEmail)(e,{from,to,replyTo,subject,text:message,idempotencyKey:"joslink:"+key});
  status=r.accepted?"accepted":r.definite?"rejected":"unknown";http=r.status??null;
 }else{
  let r:SmsResult;
  try{const ctx=hostSmsContext(e),id="joslink:"+key;r=deps.vault?await deps.vault(ctx,provider!,to,message,id):await sendSmsViaVault(ctx,provider!,to,message,id);}
  catch{r={success:false,error:"Host gateway unavailable"};}
  status=r.success?"accepted":r.definiteRejection||r.skipped?"rejected":"unknown";http=r.providerHttpStatus??null;
 }
 const writes=[e.DB.prepare("UPDATE joslink_message_dispatch SET status=?,provider_http_status=?,updated_at_ms=? WHERE account_id=? AND request_id=? AND status='sending'").bind(status,http,now(),caller.account_id,requestId)];
 if(status==="rejected")writes.push(e.DB.prepare("INSERT OR IGNORE INTO joslink_sms_ledger(account_id,kind,amount_paisa,request_id,parts,recipient,created_at_ms) VALUES(?,'refund',?,?,1,?,?)").bind(caller.account_id,rate.rate_paisa,key,recipient,now()));
 await e.DB.batch(writes);
 return {request_id:requestId,status,charged_paisa:status==="rejected"?0:rate.rate_paisa};
}

/** The same send, answered in the request and reply format of the ERP's own
 * WhatsApp relay gateway, so an ISP switches without code changes. Its
 * Idempotency-Key is the request ID; a message without one is refused. */
export async function whatsappGatewaySend(e:RelayEnv,caller:Caller,body:Record<string,unknown>,idempotencyKey:string|null,deps:{vault?:VaultSender}={}){
 const out=await sendMessage(e,caller,{channel:"whatsapp",request_id:idempotencyKey??"",to:body.to,message:body.message},deps);
 return out.status==="accepted"?{accepted:true,message_id:out.request_id}:{accepted:false,status:out.status};
}

/** Owner settings from System Hub: which saved WhatsApp gateway sends, and each
 * ISP's rate and daily cap per channel. */
export async function relayChange(e:RelayEnv,input:Record<string,unknown>,staffId:number){
 requireRelay(e);
 if(input.op==="message-provider"){
  const p=input.provider;
  if(typeof p!=="string"||!WHATSAPP_PROVIDERS.includes(p)||!isSmsGatewayProvider(p))throw new HostError("INVALID_GATEWAY");
  await e.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(providerKey("whatsapp"),p).run();
  return {channel:"whatsapp",provider:p};
 }
 if(input.op==="message-rate"){
  const channel=relayChannel(input.channel),id=input.account_id;
  if(typeof id!=="string"||!await e.DB.prepare("SELECT 1 AS ok FROM joslink_sms_accounts WHERE account_id=? AND parent_account_id IS NULL").bind(id).first())throw new HostError("ACCOUNT_NOT_FOUND",404);
  const rate=input.rate_paisa,cap=input.daily_cap;
  if(!Number.isSafeInteger(rate)||(rate as number)<1||(rate as number)>100000)throw new HostError("INVALID_RATE");
  if(!Number.isSafeInteger(cap)||(cap as number)<1||(cap as number)>100000)throw new HostError("INVALID_CAP");
  await e.DB.prepare("INSERT INTO joslink_message_rates(account_id,channel,rate_paisa,daily_cap,updated_at_ms,updated_by) VALUES(?,?,?,?,?,?) ON CONFLICT(account_id,channel) DO UPDATE SET rate_paisa=excluded.rate_paisa,daily_cap=excluded.daily_cap,updated_at_ms=excluded.updated_at_ms,updated_by=excluded.updated_by").bind(id,channel,rate,cap,now(),staffId).run();
  return {account_id:id,channel};
 }
 throw new HostError("UNKNOWN_OPERATION");
}

export async function relayOverview(e:RelayEnv){
 requireRelay(e);
 const [provider,rates,today]=await Promise.all([
  e.DB.prepare("SELECT value FROM settings WHERE key=?").bind(providerKey("whatsapp")).first<{value:string}>(),
  e.DB.prepare("SELECT account_id,channel,rate_paisa,daily_cap FROM joslink_message_rates").all<Rate&{account_id:string;channel:RelayChannel}>(),
  e.DB.prepare("SELECT account_id,channel,COUNT(*) AS sent FROM joslink_message_dispatch WHERE created_at_ms>? AND status<>'rejected' GROUP BY account_id,channel").bind(now()-DAY_MS).all<{account_id:string;channel:RelayChannel;sent:number}>(),
 ]);
 return {
  whatsapp_provider:provider?.value??null,
  // Presence only, never the value.
  email_ready:!!e.RESEND_API_KEY?.trim()&&EMAIL.test(e.JOSLINK_EMAIL_FROM?.trim()??""),
  rates:rates.results.map(r=>({...r,sent_today:today.results.find(x=>x.account_id===r.account_id&&x.channel===r.channel)?.sent??0})),
 };
}
