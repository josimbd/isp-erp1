/** Lets a staff member receive password-reset codes on Telegram. They open the
 * installation's bot from My Profile and press Start; the bot sees a one-time
 * word and that private chat is saved for them. Telegram charges nothing. */
import {savedChannels,type OtpEnv} from "./otp-settings.server";
import type {CodeEnv} from "./send-code.server";

export type TelegramEnv=OtpEnv&CodeEnv&{OTP_DEFAULT?:CodeEnv};
const chat=(id:number)=>"telegram_staff_"+id,wait=(id:number)=>"telegram_link_"+id;
const row=(env:TelegramEnv,key:string)=>env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key).first<{value:string}>();
const write=(env:TelegramEnv,key:string,value:string)=>env.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP").bind(key,value);
const drop=(env:TelegramEnv,key:string)=>env.DB.prepare("DELETE FROM settings WHERE key=?").bind(key);
const audit=(env:TelegramEnv,staff:number,action:string)=>env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) VALUES(?,?,'account_security','staff',?)").bind(staff,action,String(staff));

export async function telegramBot(env:TelegramEnv){
 const merged={...env.OTP_DEFAULT,...env,...await savedChannels(env)};
 return merged.TELEGRAM_BOT_TOKEN&&merged.TELEGRAM_BOT_NAME?{token:merged.TELEGRAM_BOT_TOKEN,name:merged.TELEGRAM_BOT_NAME}:null;
}
export async function telegramChat(env:TelegramEnv,staff:number){return (await row(env,chat(staff)).catch(()=>null))?.value??null;}
export async function startTelegramLink(env:TelegramEnv,staff:number){
 const bot=await telegramBot(env);
 if(!bot)return null;
 const word=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("");
 await write(env,wait(staff),JSON.stringify({word,until:Date.now()+600000})).run();
 return "https://t.me/"+bot.name+"?start="+word;
}
export async function finishTelegramLink(env:TelegramEnv,staff:number,transport:typeof fetch=fetch){
 const bot=await telegramBot(env),pending=await row(env,wait(staff));
 if(!bot||!pending)return false;
 const {word,until}=JSON.parse(pending.value) as {word:string;until:number};
 if(until<Date.now())return false;
 const response=await transport("https://api.telegram.org/bot"+bot.token+"/getUpdates?offset=-100&allowed_updates=%5B%22message%22%5D",{signal:AbortSignal.timeout(8_000)});
 if(!response.ok)return false;
 const data=await response.json() as {result?:{message?:{text?:string;chat?:{id?:number;type?:string}}}[]};
 const found=data.result?.find(item=>item.message?.text==="/start "+word&&item.message.chat?.type==="private")?.message?.chat?.id;
 if(!found)return false;
 await env.DB.batch([write(env,chat(staff),String(found)),drop(env,wait(staff)),audit(env,staff,"telegram.linked")]);
 return true;
}
export async function unlinkTelegram(env:TelegramEnv,staff:number){
 await env.DB.batch([drop(env,chat(staff)),drop(env,wait(staff)),audit(env,staff,"telegram.unlinked")]);
}
