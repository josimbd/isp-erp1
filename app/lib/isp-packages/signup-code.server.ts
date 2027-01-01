/** Sends the registration code. Channels are tried in cost order: email has a
 * free allowance, WhatsApp and SMS are paid per message. */
export type CodeEnv={RESEND_API_KEY?:string;EMAIL_FROM?:string;JOSLINK_WHATSAPP_TOKEN?:string;JOSLINK_WHATSAPP_PHONE_ID?:string;JOSLINK_WHATSAPP_TEMPLATE?:string;SMS_GATEWAY_URL?:string;SMS_GATEWAY_TOKEN?:string};
export type Channel="email"|"whatsapp"|"sms";

export function channels(env:CodeEnv):Channel[]{
 return [env.RESEND_API_KEY&&env.EMAIL_FROM?"email":null,
  env.JOSLINK_WHATSAPP_TOKEN&&/^\d{5,20}$/.test(env.JOSLINK_WHATSAPP_PHONE_ID??"")&&env.JOSLINK_WHATSAPP_TEMPLATE?"whatsapp":null,
  env.SMS_GATEWAY_URL&&env.SMS_GATEWAY_TOKEN?"sms":null].filter((item):item is Channel=>item!==null);
}
async function deliver(env:CodeEnv,channel:Channel,to:{email:string;mobile:string},code:string,transport:typeof fetch){
 const post=async(url:string,token:string,body:unknown)=>(await transport(url,{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(8_000)})).ok;
 const text="JOSLink: your registration code is "+code+". It works for 10 minutes. Do not share it.";
 if(channel==="email")return post("https://api.resend.com/emails",env.RESEND_API_KEY!,{from:env.EMAIL_FROM,to:[to.email],subject:"JOSLink registration code: "+code,text});
 if(channel==="whatsapp")return post("https://graph.facebook.com/v22.0/"+env.JOSLINK_WHATSAPP_PHONE_ID+"/messages",env.JOSLINK_WHATSAPP_TOKEN!,{messaging_product:"whatsapp",to:"88"+to.mobile,type:"template",
  template:{name:env.JOSLINK_WHATSAPP_TEMPLATE,language:{code:"en_US"},components:[{type:"body",parameters:[{type:"text",text:code}]},{type:"button",sub_type:"url",index:"0",parameters:[{type:"text",text:code}]}]}});
 return post(env.SMS_GATEWAY_URL!,env.SMS_GATEWAY_TOKEN!,{to:to.mobile,message:text});
}
/** Starts at `from` and moves on when a channel fails. */
export async function sendCode(env:CodeEnv,from:number,to:{email:string;mobile:string},code:string,transport:typeof fetch){
 const list=channels(env);
 for(let step=0;step<list.length;step++){
  const at=(from+step)%list.length;
  try{if(await deliver(env,list[at],to,code,transport))return {channel:list[at],next:at+1};}catch{}
 }
 return null;
}
