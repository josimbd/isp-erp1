export interface SmsConfig { apiUrl: string; apiKey: string; senderId: string; }

export const SMS_MODULE_SETTING = "sms_module_enabled";
export const SMS_VAULT_LIVE_SETTING = "sms_vault_live_enabled";
/** Explicit deployment kill-switch always vetoes owner-controlled delivery. */
export function smsVaultLiveLocked(deploymentSetting?:string):boolean {
  return deploymentSetting!==undefined&&deploymentSetting!==""&&deploymentSetting!=="1";
}
export async function smsVaultLiveAllowed(db:D1Database,deploymentSetting?:string):Promise<boolean> {
  return readLivePolicy(db,deploymentSetting,false);
}
// Only a pre-vault composer with no Live row or deployment policy inherits Master.
export async function smsManualLiveAllowed(db:D1Database,deploymentSetting?:string,vaultPresent=false):Promise<boolean>{
  return readLivePolicy(db,deploymentSetting,!vaultPresent&&(deploymentSetting===undefined||deploymentSetting===""));
}
async function readLivePolicy(db:D1Database,deploymentSetting:string|undefined,legacyDefault:boolean):Promise<boolean>{
  if(smsVaultLiveLocked(deploymentSetting))return false;
  try {
    const row=await db.prepare("SELECT value FROM settings WHERE key=?").bind(SMS_VAULT_LIVE_SETTING).first<{value:string|null}>();
    return row?row.value==="1":legacyDefault||deploymentSetting==="1";
  } catch {return false;}
}
export const SMS_DISABLED_RESULT = { success: false, skipped: true, error: "SMS module is disabled" } as const;
export type SmsResult = { requestPreview?:string; responsePreview?:string; definiteRejection?:boolean; success: boolean; skipped?: boolean; error?: string; providerMessageId?:string; providerProfileId?:string; providerHttpStatus?:number; providerResponseShape?:"json_object"|"json_array"|"other" };

/** Settings are installation-scoped; only the explicit persisted value 1 enables delivery. */
export async function isSmsModuleEnabled(db: D1Database, deploymentSetting?:string): Promise<boolean> {
  if(smsVaultLiveLocked(deploymentSetting))return false;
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

export async function sendSms(db: D1Database, phone: string, message: string, notificationId?:string,
  policy?:Readonly<{deploymentLiveSetting?:string;manual?:boolean;vaultPresent?:boolean}>): Promise<SmsResult> {
  // Transactional notifications preserve Master semantics. An explicit deployment veto covers both transports.
  const allowed=async()=>await isSmsModuleEnabled(db,policy?.deploymentLiveSetting)&&
    (!policy?.manual||await smsManualLiveAllowed(db,policy.deploymentLiveSetting,policy.vaultPresent));
  if (!await allowed()) return SMS_DISABLED_RESULT;
  const config = await getSmsConfig(db);
  if (!config) return await isSmsModuleEnabled(db) ? { success: false, error: "SMS gateway not configured" } : SMS_DISABLED_RESULT;
  let phoneDigits = String(phone || "").replace(/\D/g, "");
  if (/^01[3-9]\d{8}$/.test(phoneDigits)) phoneDigits = "88" + phoneDigits;
  if (!/^[1-9]\d{7,14}$/.test(phoneDigits) || !message.trim() || message.length > 640)
    return {success:false,error:"Invalid SMS recipient or message"};

  // Final fail-closed read before external I/O. Disable cannot recall a provider request already in flight.
  if (!await allowed()) return SMS_DISABLED_RESULT;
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
export async function notifySuspension(db: D1Database, name: string, phone: string, deploymentLiveSetting?:string) { return sendSms(db, phone, "Dear "+name+", your connection has been suspended due to unpaid bill.",undefined,{deploymentLiveSetting}); }
export async function notifyPaymentConfirm(db: D1Database, name: string, phone: string, amount: number, inv: string, deploymentLiveSetting?:string) { return sendSms(db, phone, "Dear "+name+", payment of BDT "+amount+" received for "+inv+". Thank you!",undefined,{deploymentLiveSetting}); }


// Client-safe provider identifiers; a preset is not evidence of provider acceptance.
export const SMS_GATEWAY_PRESETS = {
  khudebarta_v2:"relay", ssl_wireless:"relay", bulksmsbd:"relay", greenweb:"relay", elitbuzz:"relay", robi_mreach:"relay", grameenphone:"relay", banglalink:"relay",
  mimsms:"relay", alpha_sms:"relay", adn_digital:"relay", sms_bangladesh:"relay", bulk24_sms_bd:"relay", custom_bd_http:"relay",
  khudebarta_v1:"relay", sys_sms:"relay", automass_sms:"relay", anbernet_sms:"relay", lsms_bd:"relay",
  blastsms:"relay", chithi_sms:"relay", bartabohok_v2:"relay", digitalsquare_bulk_sms:"relay",
  smsnet_24:"relay", boomcast:"relay", smart_lab_bulk_sms:"relay", sys_solution_bulk_sms:"relay", icombd:"relay",
  twilio:"twilio", vonage:"vonage", infobip:"infobip", meta_whatsapp_cloud:"meta",
  whatsapp_qr_api:"relay", telegram_bot:"telegram", viber:"viber", android_sim_gateway:"relay"
} as const;
export type SmsPresetProvider=keyof typeof SMS_GATEWAY_PRESETS;
export type SmsGatewayProvider=SmsPresetProvider|`custom_${string}`;
export function isCustomSmsProvider(provider:unknown):provider is `custom_${string}` {
 return typeof provider==="string"&&/^custom_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(provider);
}
export function isSmsGatewayProvider(provider:unknown):provider is SmsGatewayProvider {
 return typeof provider==="string"&&(isCustomSmsProvider(provider)||Object.hasOwn(SMS_GATEWAY_PRESETS,provider));
}

// These providers use independent ERP relay profiles. A portal is never an API endpoint.
export const SMS_BD_RELAY_LABELS = {
  khudebarta_v1:"Khudebarta (v1.0)", sys_sms:"SYS SMS", automass_sms:"Automass SMS",
  anbernet_sms:"Anbernet SMS", lsms_bd:"LSMS BD", blastsms:"BlastSMS", chithi_sms:"Chithi SMS",
  bartabohok_v2:"Bartabohok (v2.0)", digitalsquare_bulk_sms:"DigitalSquare Bulk SMS",
  smsnet_24:"SMSNET 24 SMS", boomcast:"BoomCast", smart_lab_bulk_sms:"Smart-Lab Bulk SMS",
  sys_solution_bulk_sms:"SYS Solution Bulk SMS", icombd:"IComBD"
} as const satisfies Partial<Record<SmsGatewayProvider,string>>;
export function smsCatalogRelay(provider:SmsGatewayProvider):boolean {
  return Object.hasOwn(SMS_BD_RELAY_LABELS,provider);
}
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
  return countSmsMessage(message);
}
export function countSmsMessage(message:string):SmsTemplateResult{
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


/** Public provider protocol defaults, never tenant-specific URLs or credentials.
 * A saved deployment-specific relay takes precedence. Unknown/native account
 * contracts require an independently verified HTTPS destination. */
export const SMS_OFFICIAL_ENDPOINTS:Readonly<Partial<Record<SmsGatewayProvider,string>>>={
 ssl_wireless:"https://smsplus.sslwireless.com/api/v3/send-sms",
 bulksmsbd:"https://bulksmsbd.net/api/smsapi",
 greenweb:"https://api.bdbulksms.net/api.php",
 alpha_sms:"https://api.sms.net.bd/sendsms",
 telegram_bot:"https://api.telegram.org/",
 meta_whatsapp_cloud:"https://graph.facebook.com/",
 sms_bangladesh:"https://panel.smsbangladesh.com/api",
 bulk24_sms_bd:"https://www.24bulksmsbd.com/api/smsSendApi"
};
export const SMS_PROVIDER_HINTS:Readonly<Partial<Record<SmsGatewayProvider,string>>>={
 ssl_wireless:"api_token · sid · msisdn · sms · csms_id",
 bulksmsbd:"api_key · senderid · number · message · type",
 greenweb:"token · to · message · json",
 alpha_sms:"api_key · sender_id · to · msg",
 telegram_bot:"bot token · verified chat ID",
 meta_whatsapp_cloud:"Graph API · account-specific phone number ID · access token",
 khudebarta_v2:"JSON POST · apikey · secretkey · callerID · toUser · messageContent · verified HTTPS required",
 sms_bangladesh:"Editable user · password · from (masking) · to · text mapping; verify response contract",
 bulk24_sms_bd:"POST · customer_id · api_key · mobile_no · message; masking via provider account. Unverified response is not delivery proof."
};
/** Provider-specific readiness, not a permanent activation policy. No invented success schemas or secret-bearing GET URLs. */
export const SMS_PENDING_NATIVE_CONTRACT:Readonly<Partial<Record<SmsGatewayProvider,string>>>={
 sms_bangladesh:"Configure the provider-confirmed HTTPS POST body and parameter/response mapping to enable. SMSBangladesh credentials must not be sent in a URL."
};
/** Official public provider sites/portals. Generic QR/SIM/custom gateways
 * have no universal portal: the operator can save its own HTTPS link. */
export const SMS_PORTAL_PRESETS:Readonly<Partial<Record<SmsGatewayProvider,string>>>={
 khudebarta_v2:"https://portal.khudebarta.com/Softifybd/",
 sms_bangladesh:"https://panel.smsbangladesh.com/",
 bulk24_sms_bd:"https://www.24bulksmsbd.com/user_dashboard",
 ssl_wireless:"https://ismsplus.sslwireless.com/",
 bulksmsbd:"https://www.bulksmsbd.com/",
 greenweb:"https://sms.greenweb.com.bd/",
 elitbuzz:"https://elitbuzz-bd.com/bulk-sms/",
 mimsms:"https://sms.mimsms.com/",
 alpha_sms:"https://sms.dev.alpha.net.bd/login/",
 adn_digital:"https://adndiginet.com/products/sms",
 robi_mreach:"https://www.robi.com.bd/",
 grameenphone:"https://www.grameenphone.com/business-products/corporate-messaging",
 banglalink:"https://www.banglalink.net/business/business-solution",
 twilio:"https://console.twilio.com/",
 vonage:"https://dashboard.nexmo.com/",
 infobip:"https://www.infobip.com/",
 meta_whatsapp_cloud:"https://business.facebook.com/",
 telegram_bot:"https://t.me/BotFather",
 viber:"https://partners.viber.com/"
};
export const SMS_SERVICE_LABELS={non_masking:"Non-Masking SMS",masking:"Masking / Brand Sender",voice:"Voice Call / OBD",otp:"OTP / Priority API",balance:"Live Balance Sync",dlr:"Delivery Report (DLR)",messaging:"Messaging"} as const;
export type SmsService=keyof typeof SMS_SERVICE_LABELS;
export type SmsGatewayControls={portal:string;services:Record<SmsService,{available:boolean;enabled:boolean}>;activeService:SmsService|null};
export function smsMessagingProvider(provider:SmsGatewayProvider){return ["meta_whatsapp_cloud","whatsapp_qr_api","telegram_bot","viber"].includes(provider);}
export function smsServiceAvailable(provider:SmsGatewayProvider,service:SmsService){
 if(service==="voice"||service==="otp")return false; // No verified Voice/priority adapter yet.
 if(service==="balance")return provider==="alpha_sms"||provider==="khudebarta_v2";
 if(service==="dlr")return provider==="khudebarta_v2";
 if(SMS_PENDING_NATIVE_CONTRACT[provider])return false;
 if(service==="messaging")return smsMessagingProvider(provider);
 return !smsMessagingProvider(provider)&&(service!=="masking"||provider!=="android_sim_gateway");
}
export function smsServiceDefault(provider:SmsGatewayProvider,service:SmsService){
 return smsServiceAvailable(provider,service)&&service!=="balance";
}
export type SmsLibraryTemplate={id:string;name:string;enabled:boolean;language:"bn"|"en";bn:string;en:string};
const template=(id:string,name:string,bn:string):SmsLibraryTemplate=>({id,name,bn,en:"",enabled:false,language:"bn"});
/** The established event keys are reused when their meaning matches. All
 * defaults are disabled. A missing setting displays a seed, never writes D1. */
export const SMS_STANDARD_TEMPLATES:readonly SmsLibraryTemplate[]=[
 template("sales_service_receipt","Sales & Service Money Receipt","প্রিয় {CustomerName}, আপনার {PaidAmount} টাকা গ্রহণ করা হয়েছে। রসিদ: {ReceiptNo}, বকেয়া: {Due} টাকা। ধন্যবাদ, {CompanyName}"),
 template("mac_reseller_receipt","MAC Reseller Fund Receipt","প্রিয় {ResellerName}, আপনার তহবিলে {PaidAmount} টাকা যোগ হয়েছে। রসিদ: {ReceiptNo}। {CompanyName}"),
 template("greetings_client","Greetings To Client","প্রিয় {CustomerName}, {CompanyName}-এর পক্ষ থেকে শুভেচ্ছা। সহায়তা: {CompanyMobile}।"),
 template("employee_salary","Employee Salary Payment","প্রিয় {EmployeeName}, {MonthName} মাসের বেতন বাবদ {PaidAmount} টাকা প্রদান করা হয়েছে। {CompanyName}"),
 template("verification_otp","Verification Code OTP","{CompanyName}-এর আপনার যাচাইকরণ কোড: {VerificationCode}। কোডটি কাউকে জানাবেন না।"),
 template("clientcode_update","ClientCode Update","প্রিয় {CustomerName}, আপনার নতুন গ্রাহক কোড: {ClientID}। বিস্তারিত: {BaseSiteURL}। {CompanyName}"),
 template("client_registration","Client Registration","প্রিয় {CustomerName}, নিবন্ধনের জন্য ধন্যবাদ। গ্রাহক কোড: {ClientID}। লগইন: {BaseSiteURL}। {CompanyName}"),
 template("bandwidth_receipt","Bandwidth Sale Receipt","প্রিয় {CustomerName}, ব্যান্ডউইথ বিলের {PaidAmount} টাকা গ্রহণ করা হয়েছে। রসিদ: {ReceiptNo}। {CompanyName}"),
 template("bandwidth_invoice","Bandwidth Sale Invoice","প্রিয় {CustomerName}, {MonthName} মাসের বিল {TotalAmount} টাকা। শেষ তারিখ: {BillingLastDate}। {CompanyName}"),
 template("password_regenerator","Password Regenerator","প্রিয় {CustomerName}, নিরাপদে পাসওয়ার্ড পুনর্নির্ধারণ করুন: {BaseSiteURL}। সহায়তা: {CompanyMobile}। {CompanyName}"),
 template("new_client_employee","New Client Request For Employee","{EmployeeName}, নতুন সংযোগের আবেদন: {CustomerName}, প্যাকেজ: {Package}। অনুগ্রহ করে যাচাই করুন। {CompanyName}"),
 template("new_client_welcome","New Client Request Welcome","প্রিয় {CustomerName}, আপনার নতুন সংযোগের আবেদন পেয়েছি। সহায়তা: {CompanyMobile}। {CompanyName}"),
 template("new_connection","Client Created","প্রিয় {CustomerName}, আপনার সংযোগ তৈরি হয়েছে। কোড: {ClientID}, প্যাকেজ: {Package}। পোর্টাল: {BaseSiteURL}। {CompanyName}"),
 template("todo_assigned","Todo Assigned","প্রিয় {EmployeeName}, আপনাকে নতুন কাজ বরাদ্দ করা হয়েছে: {TaskName}। {CompanyName}"),
 template("auto_expire","Client Disable","প্রিয় {CustomerName}, আপনার সংযোগ সাময়িক বন্ধ। বকেয়া: {Due} টাকা। সহায়তা: {CompanyMobile}। {CompanyName}"),
 template("client_enable","Client Enable","প্রিয় {CustomerName}, আপনার ইন্টারনেট সংযোগ পুনরায় চালু হয়েছে। ধন্যবাদ, {CompanyName}"),
 template("payment_confirmation","Money Receipt Monthly Bill","প্রিয় {CustomerName}, মাসিক বিল বাবদ {PaidAmount} টাকা গ্রহণ করা হয়েছে। বকেয়া: {Due} টাকা। রসিদ: {ReceiptNo}। {CompanyName}"),
 template("due_reminder","Due Reminder","প্রিয় {CustomerName}, আপনার বকেয়া {Due} টাকা। শেষ তারিখ {BillingLastDate}। বিকাশ: {BkashNumber}। {CompanyName}"),
 template("lineman_support","Line Man Support Notification","{EmployeeName}, সাপোর্ট টিকিট {TicketNo} সমাধানের জন্য আপনাকে বরাদ্দ করা হয়েছে। {CompanyName}"),
 template("support_solved","Support Solved","প্রিয় {CustomerName}, আপনার সাপোর্ট টিকিট {TicketNo} সমাধান করা হয়েছে। {CompanyName}"),
 template("ticket_update","Support Token Created","প্রিয় {CustomerName}, আপনার সাপোর্ট টিকিট {TicketNo} গ্রহণ করা হয়েছে। সহায়তা: {CompanyMobile}। {CompanyName}")
];
export const SMS_VARIABLE_CHIPS=["CustomerName","ClientID","PaidAmount","Due","BillingLastDate","Package","TicketNo","CompanyMobile","CompanyName","BkashNumber","BaseSiteURL","ReceiptNo","TotalAmount","MonthName","ResellerName","EmployeeName","TaskName","VerificationCode","Password"] as const;
/** A preview uses literal, clearly synthetic values, never actual credentials. */
export function previewSmsBody(body:string):SmsTemplateResult{
 const safe=body.replace(/\{\{?\s*([A-Za-z][A-Za-z0-9_]{0,63})\s*\}\}?/g,(_match,key:string)=>"["+key+"]");
 return countSmsMessage(safe);
}
export function smsTemplateKey(id:string){return "sms_event_template:"+id;}
export async function readSmsTemplateLibrary(db:D1Database):Promise<SmsLibraryTemplate[]>{
 const defaults=[...SMS_STANDARD_TEMPLATES,template("monthly_bill","Monthly Bill Generated","প্রিয় {CustomerName}, আপনার মাসিক বিল {TotalAmount} টাকা। শেষ তারিখ: {BillingLastDate}। {CompanyName}")];
 const {results}=await db.prepare("SELECT key,value FROM settings WHERE key LIKE 'sms_event_template:%'").all<{key:string;value:string}>();
 const entries=new Map(defaults.map(row=>[row.id,row]));
 for(const row of results){
  const id=row.key.slice("sms_event_template:".length),base=entries.get(id);
  if(!base&&!/^custom_[a-f0-9-]{36}$/i.test(id))continue;
  try{
   const stored=JSON.parse(row.value) as Partial<SmsLibraryTemplate>;
   if(typeof stored.enabled!=="boolean"||typeof stored.bn!=="string"||typeof stored.en!=="string"||!(stored.language==="bn"||stored.language==="en"))continue;
   entries.set(id,{id,name:typeof stored.name==="string"&&stored.name.trim()?stored.name:base?.name||"Custom SMS",enabled:stored.enabled,bn:stored.bn,en:stored.en,language:stored.language});
  }catch{/* Never replace a malformed stored row during a read. */}
 }
 return [...entries.values()];
}

// Client-safe optional delivery report contract. No provider, database or server module runtime import.
export type {SmsReportProps} from "./sms-report-contract";
export const smsReportPackagePresent=(readers:object,views:object)=>Object.keys(readers).length===1&&Object.keys(views).length===1;
