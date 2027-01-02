/** An installation's own channels for one-time codes, typed in the ERP and kept
 * encrypted in its own database. On the shared JOSLink Worker the main
 * installation's saved channels are the default for ISPs that add none. */
import type {CodeEnv} from "./send-code.server";

export type OtpEnv={DB:D1Database;SMS_VAULT_ROOT_KEY?:string};
export const otpKinds={
 email:{RESEND_API_KEY:"apiKey",EMAIL_FROM:"from"},
 whatsapp:{OTP_WHATSAPP_TOKEN:"token",OTP_WHATSAPP_PHONE_ID:"phoneId",OTP_WHATSAPP_TEMPLATE:"template"},
 sms:{SMS_GATEWAY_URL:"url",SMS_GATEWAY_TOKEN:"token"},
 telegram:{TELEGRAM_BOT_TOKEN:"botToken",TELEGRAM_BOT_NAME:"botName"}
} as const;
export type OtpKind=keyof typeof otpKinds;
type Saved=Partial<Record<OtpKind,Record<string,string>>>;
const row="otp_channels_v1";
const valid:Record<string,(value:string)=>boolean>={
 apiKey:v=>/^[\x21-\x7e]{8,200}$/.test(v),token:v=>/^[\x21-\x7e]{8,600}$/.test(v),
 from:v=>v.length<=200&&/^[^\r\n]*[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}>?$/i.test(v),
 botToken:v=>/^\d{5,20}:[A-Za-z0-9_-]{30,100}$/.test(v),botName:v=>/^[A-Za-z0-9_]{5,32}$/.test(v),
 phoneId:v=>/^\d{5,20}$/.test(v),template:v=>/^[a-z0-9_]{1,128}$/.test(v),
 url:v=>{try{const u=new URL(v);return u.protocol==="https:"&&!u.username&&!u.password&&v.length<=500;}catch{return false;}}
};
export const canKeepChannels=(env:OtpEnv)=>/^[a-f0-9]{64}$/i.test(env.SMS_VAULT_ROOT_KEY??"");
async function cipherKey(env:OtpEnv){
 const raw=Uint8Array.from(env.SMS_VAULT_ROOT_KEY!.match(/../g)!,part=>parseInt(part,16));
 const base=await crypto.subtle.importKey("raw",raw,"HKDF",false,["deriveKey"]);
 return crypto.subtle.deriveKey({name:"HKDF",hash:"SHA-256",salt:new Uint8Array(0),info:new TextEncoder().encode(row)},base,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
}
const encode=(bytes:Uint8Array)=>btoa(String.fromCharCode(...bytes)),decode=(text:string)=>Uint8Array.from(atob(text),c=>c.charCodeAt(0));

async function read(env:OtpEnv):Promise<Saved>{
 if(!canKeepChannels(env))return {};
 const found=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(row).first<{value:string}>();
 if(!found)return {};
 const {iv,data}=JSON.parse(found.value) as {iv:string;data:string};
 const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:decode(iv)},await cipherKey(env),decode(data));
 return JSON.parse(new TextDecoder().decode(plain)) as Saved;
}
/** The saved channels as the settings the sender reads. Unreadable means none. */
export async function savedChannels(env:OtpEnv):Promise<CodeEnv>{
 const out:Record<string,string>={};
 try{
  const saved=await read(env);
  for(const [kind,fields] of Object.entries(otpKinds))if(saved[kind as OtpKind])
   for(const [name,field] of Object.entries(fields))out[name]=saved[kind as OtpKind]![field];
 }catch{}
 return out as CodeEnv;
}
/** Which channels are saved. Values never leave the server. */
export async function channelStatus(env:OtpEnv){
 const saved=await read(env);
 return {email:!!saved.email,whatsapp:!!saved.whatsapp,sms:!!saved.sms,telegram:!!saved.telegram};
}
/** Saves or, with null, removes one channel. Returns an HTTP status. */
export async function saveChannel(env:OtpEnv,actor:number,kind:unknown,values:unknown):Promise<number>{
 if(typeof kind!=="string"||!Object.hasOwn(otpKinds,kind))return 400;
 if(!canKeepChannels(env))return 503;
 const saved=await read(env),fields=Object.values(otpKinds[kind as OtpKind]);
 if(values===null)delete saved[kind as OtpKind];
 else{
  const input=values&&typeof values==="object"?values as Record<string,unknown>:{};
  const next:Record<string,string>={};
  for(const field of fields){
   const value=typeof input[field]==="string"?(input[field] as string).trim():"";
   const prior=saved[kind as OtpKind]?.[field];
   if(input[field]===""&&prior&&valid[field](prior)&&!["apiKey","token","botToken"].includes(field)){next[field]=prior;continue;}
   if(!valid[field](value))return 400;
   next[field]=value;
  }
  saved[kind as OtpKind]=next;
 }
 const iv=crypto.getRandomValues(new Uint8Array(12));
 const data=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},await cipherKey(env),new TextEncoder().encode(JSON.stringify(saved))));
 await env.DB.batch([
  env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP").bind(row,JSON.stringify({iv:encode(iv),data:encode(data)})),
  env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) VALUES(?,?,'otp_channels','configuration',?)").bind(actor,values===null?"otp_channel.removed":"otp_channel.saved",kind)
 ]);
 return 200;
}
