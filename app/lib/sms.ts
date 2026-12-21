export interface SmsConfig { apiUrl: string; apiKey: string; senderId: string; }

export const SMS_MODULE_SETTING = "sms_module_enabled";
export const SMS_DISABLED_RESULT = { success: false, skipped: true, error: "SMS module is disabled" } as const;
export type SmsResult = { success: boolean; skipped?: boolean; error?: string };

/** Settings are installation-scoped; only the explicit persisted value 1 enables delivery. */
export async function isSmsModuleEnabled(db: D1Database): Promise<boolean> {
  try {
    const config = await db.prepare("SELECT value FROM settings WHERE key=?").bind(SMS_MODULE_SETTING).first<{value:string|null}>();
    return config?.value === "1";
  } catch {
    return false;
  }
}

export async function getSmsConfig(db: D1Database): Promise<SmsConfig | null> {
  try {
    // Read the switch and API configuration as a single snapshot to avoid partial configuration.
    const { results } = await db.prepare("SELECT key, value FROM settings WHERE key IN ('sms_module_enabled','sms_api_url','sms_api_key','sms_sender_id')").all<{key:string;value:string|null}>();
    const cfg = Object.fromEntries((results || []).map(r => [r.key,r.value]));
    if (cfg[SMS_MODULE_SETTING] !== "1" || !cfg.sms_api_url || !cfg.sms_api_key || !cfg.sms_sender_id) return null;
    const url = new URL(cfg.sms_api_url);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) return null;
    return { apiUrl: url.href, apiKey: cfg.sms_api_key, senderId: cfg.sms_sender_id };
  } catch {
    return null;
  }
}

export async function sendSms(db: D1Database, phone: string, message: string, notificationId?:string): Promise<SmsResult> {
  if (!await isSmsModuleEnabled(db)) return SMS_DISABLED_RESULT;
  const config = await getSmsConfig(db);
  if (!config) return await isSmsModuleEnabled(db) ? { success: false, error: "SMS gateway not configured" } : SMS_DISABLED_RESULT;
  let phoneDigits = String(phone || "").replace(/\D/g, "");
  if (/^01[3-9]\d{8}$/.test(phoneDigits)) phoneDigits = "88" + phoneDigits;
  if (!/^[1-9]\d{7,14}$/.test(phoneDigits) || !message.trim() || message.length > 640)
    return {success:false,error:"Invalid SMS recipient or message"};

  // Final fail-closed read before external I/O. Disable cannot recall a provider request already in flight.
  if (!await isSmsModuleEnabled(db)) return SMS_DISABLED_RESULT;
  let outcome:SmsResult;
  try {
    const response = await fetch(config.apiUrl, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
      headers: {"Content-Type":"application/json","Authorization":"Bearer "+config.apiKey,...(notificationId&&/^[a-zA-Z0-9._:-]{1,128}$/.test(notificationId)?{"Idempotency-Key":notificationId}:{})},
      body: JSON.stringify({to:phoneDigits,message,sender:config.senderId}),
    });
    outcome = response.ok ? {success:true} : {success:false,error:"HTTP "+response.status};
  } catch {
    outcome = {success:false,error:"SMS gateway request failed"};
  }
  // Never put provider responses, full phone numbers, credentials or message content in logs.
  try {
    await db.prepare("INSERT INTO system_logs (level, category, message) VALUES (?,'system',?)")
      .bind(outcome.success?"info":"warning",(outcome.success?"SMS submitted: ":"SMS failed: ")+"***"+phoneDigits.slice(-4)).run();
  } catch {/* A successful provider submission must not become a failed/retryable send because audit storage failed. */}
  return outcome;
}
export async function notifySuspension(db: D1Database, name: string, phone: string) { return sendSms(db, phone, "Dear "+name+", your connection has been suspended due to unpaid bill."); }
export async function notifyPaymentConfirm(db: D1Database, name: string, phone: string, amount: number, inv: string) { return sendSms(db, phone, "Dear "+name+", payment of BDT "+amount+" received for "+inv+". Thank you!"); }


// Client-safe provider identifiers; a preset is not evidence of provider acceptance.
export const SMS_GATEWAY_PRESETS = {
  ssl_wireless:"relay", bulksmsbd:"relay", greenweb:"relay", elitbuzz:"relay", robi_mreach:"relay", grameenphone:"relay", banglalink:"relay",
  mimsms:"relay", alpha_sms:"relay", adn_digital:"relay", custom_bd_http:"relay",
  twilio:"twilio", vonage:"vonage", infobip:"infobip", meta_whatsapp_cloud:"meta",
  whatsapp_qr_api:"relay", telegram_bot:"telegram", viber:"viber", android_sim_gateway:"relay"
} as const;
export type SmsGatewayProvider=keyof typeof SMS_GATEWAY_PRESETS;
export type SmsTemplateResult={
  message:string;
  characterCount:number;
  encoding:"GSM-7"|"UCS-2";
  encodedUnits:number;
  parts:number;
};

/** Render literal {{variable_name}} chips once; never evaluate code or recurse.
 * Count GSM 03.38 extension characters as two septets and Unicode as UTF-16
 * units (including surrogate pairs). Provider-specific segmentation may differ.
 */
export function renderSmsTemplate(template:string,variables:Readonly<Record<string,string|number>>):SmsTemplateResult{
  if(typeof template!=="string"||template.length>4096)throw new Error("Invalid SMS template");
  const message=template.replace(/\{\{\s*([a-zA-Z][a-zA-Z0-9_]{0,63})\s*\}\}/g,(_match,key:string)=>{
    if(!Object.prototype.hasOwnProperty.call(variables,key))throw new Error("Missing SMS template variable: "+key);
    const value=variables[key];
    if(typeof value!=="string"&&(typeof value!=="number"||!Number.isFinite(value)))throw new Error("Invalid SMS template variable");
    if(String(value).length>4096)throw new Error("SMS template variable too long");
    return String(value);
  });
  if(message.length>4096||/[\u0000-\u0009\u000b\u000c\u000e-\u001f]/.test(message))throw new Error("Invalid rendered SMS template");
  const basic=new Set(Array.from("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"));
  const extension=new Set(Array.from("^{}\\[~]|€"));
  let septets=0,gsm=true;
  for(const char of message){
    if(basic.has(char))septets++;
    else if(extension.has(char))septets+=2;
    else{gsm=false;break;}
  }
  const encodedUnits=gsm?septets:message.length;
  const single=gsm?160:70,multipart=gsm?153:67;
  // An extension escape or Unicode surrogate pair cannot straddle segments.
  let parts=encodedUnits===0?0:1;
  if(encodedUnits>single){
    let used=0;
    for(const char of message){
      const units=gsm?(extension.has(char)?2:1):char.length;
      if(used+units>multipart){parts++;used=0;}
      used+=units;
    }
  }
  return {message,characterCount:Array.from(message).length,encoding:gsm?"GSM-7":"UCS-2",encodedUnits,parts};
}

export const SMS_EVENT_TEMPLATES = ["new_connection","monthly_bill","due_reminder","payment_confirmation","auto_expire","ticket_update"] as const;
export type SmsEventTemplate=typeof SMS_EVENT_TEMPLATES[number];
export type SmsTemplateSetting={enabled:boolean;language:"bn"|"en";bn:string;en:string};
export async function readSmsEventTemplate(db:D1Database,event:SmsEventTemplate):Promise<SmsTemplateSetting|null>{
 const row=await db.prepare("SELECT value FROM settings WHERE key=?").bind("sms_event_template:"+event).first<{value:string}>();
 if(!row)return null;
 const value=JSON.parse(row.value);
 if(!value||typeof value.enabled!=="boolean"||!["bn","en"].includes(value.language)||typeof value.bn!=="string"||typeof value.en!=="string")throw new Error("Invalid SMS event configuration");
 return value;
}
