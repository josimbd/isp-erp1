/** Sends a one-time code. Channels are tried in cost order: Telegram is free, email
 * has a free allowance, WhatsApp and SMS are paid per message. */
export type CodeEnv={RESEND_API_KEY?:string;EMAIL_FROM?:string;OTP_WHATSAPP_TOKEN?:string;OTP_WHATSAPP_PHONE_ID?:string;OTP_WHATSAPP_TEMPLATE?:string;SMS_GATEWAY_URL?:string;SMS_GATEWAY_TOKEN?:string;TELEGRAM_BOT_TOKEN?:string;TELEGRAM_BOT_NAME?:string};
export type Channel="telegram"|"email"|"whatsapp"|"sms";

export function channels(env:CodeEnv):Channel[]{
 return [env.TELEGRAM_BOT_TOKEN?"telegram":null,
  env.RESEND_API_KEY&&env.EMAIL_FROM?"email":null,
  env.OTP_WHATSAPP_TOKEN&&/^\d{5,20}$/.test(env.OTP_WHATSAPP_PHONE_ID??"")&&env.OTP_WHATSAPP_TEMPLATE?"whatsapp":null,
  env.SMS_GATEWAY_URL&&env.SMS_GATEWAY_TOKEN?"sms":null].filter((item):item is Channel=>item!==null);
}
export type Recipient={email?:string|null;mobile?:string|null;telegram?:string|null};
async function deliver(env:CodeEnv,channel:Channel,to:Recipient,code:string,transport:typeof fetch,purpose:string){
 if(!(channel==="email"?to.email:channel==="telegram"?to.telegram:to.mobile))return false;
 const mobile=String(to.mobile??"").replace(/\D/g,"").replace(/^(?:00)?88(?=01)/,"");
 const post=async(url:string,token:string,body:unknown)=>(await transport(url,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(8_000)})).ok;
 const text=purpose+" "+code+". Do not share it.";
 if(channel==="telegram")return (await transport("https://api.telegram.org/bot"+env.TELEGRAM_BOT_TOKEN+"/sendMessage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:to.telegram,text}),signal:AbortSignal.timeout(8_000)})).ok;
 if(channel==="email")return post("https://api.resend.com/emails",env.RESEND_API_KEY!,{from:env.EMAIL_FROM,to:[to.email],subject:"Your verification code: "+code,text});
 if(channel==="whatsapp")return post("https://graph.facebook.com/v22.0/"+env.OTP_WHATSAPP_PHONE_ID+"/messages",env.OTP_WHATSAPP_TOKEN!,{messaging_product:"whatsapp",to:"88"+mobile,type:"template",
  template:{name:env.OTP_WHATSAPP_TEMPLATE,language:{code:"en_US"},components:[{type:"body",parameters:[{type:"text",text:code}]},{type:"button",sub_type:"url",index:"0",parameters:[{type:"text",text:code}]}]}});
 return post(env.SMS_GATEWAY_URL!,env.SMS_GATEWAY_TOKEN!,{to:mobile,message:text});
}
/** Starts at `from` and moves on when a channel fails. */
export async function sendCode(env:CodeEnv,from:number,to:Recipient,code:string,transport:typeof fetch,purpose:string,only?:Channel[]){
 const list=channels(env).filter(item=>!only||only.includes(item));
 for(let step=0;step<list.length;step++){
  const at=(from+step)%list.length;
  try{if(await deliver(env,list[at],to,code,transport,purpose))return {channel:list[at],next:at+1};}catch{}
 }
 return null;
}
