import { buildMappedSmsRequest, classifyMappedSmsResponse, classifySmsBangladeshResponse, normalizeSmsBangladeshRecipient, smsBangladeshResponseCode, validateMappedSmsCredentials } from "./sms-http-mapping.server";
import { isCustomSmsProvider, isSmsGatewayProvider, type SmsPresetProvider, isSmsModuleEnabled, smsVaultLiveAllowed, SMS_DISABLED_RESULT, SMS_GATEWAY_PRESETS, SMS_OFFICIAL_ENDPOINTS, SMS_PENDING_NATIVE_CONTRACT, SMS_PORTAL_PRESETS, SMS_SERVICE_LABELS, smsServiceAvailable, smsServiceDefault, smsMessagingProvider, smsCatalogRelay, type SmsService, type SmsGatewayControls, type SmsGatewayProvider, type SmsResult } from "./sms";
import { smsRequestPreview, smsResponsePreview } from "./sms-diagnostics.server";
import { encryptMerchant, decryptMerchant } from "./payment-merchant-vault.server";

/** Outbound messaging only. MFS receipt listeners never use this vault.
 * The caller must supply the verified installation identity and secret from
 * trusted server bindings, not request data. This API is not an HTTP endpoint.
 * Provider endpoints must be independently approved by deployment configuration.
 */
export type SmsVaultContext={
  db:D1Database;
  tenantId:string;
  rootSecret:string;
  /** Trusted deployment setting; explicit 0 always prevents delivery. */
  deploymentLiveSetting?:string;
  /** Exact HTTPS endpoint, independently provisioned per provider. */
  approvedEndpoints:Readonly<Partial<Record<SmsGatewayProvider,string>>>;
};
export type SmsGatewayCredentials=Record<string,string>;
type SmsVaultEnvelope={encrypted_credentials:string;encryption_iv:string};
const smsProvider=isSmsGatewayProvider;
function smsVaultPrefix(ctx:SmsVaultContext){
  if(!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(ctx.tenantId)||!/^[a-f0-9]{64}$/i.test(ctx.rootSecret))
    throw new Error("SMS vault context unavailable");
  return "sms_vault:"+ctx.tenantId+":";
}
function smsVaultKey(ctx:SmsVaultContext,provider:SmsGatewayProvider){
  if(!smsProvider(provider))throw new Error("Invalid SMS provider");
  return smsVaultPrefix(ctx)+provider;
}
function smsPortalKey(ctx:SmsVaultContext,provider:SmsGatewayProvider){return smsVaultKey(ctx,provider)+":portal";}
function smsServiceKey(ctx:SmsVaultContext,provider:SmsGatewayProvider,service:SmsService){return smsVaultKey(ctx,provider)+":service:"+service;}
function validPortalUrl(raw:string){
 if(!raw)return "";
 return validateSmsEndpoint(raw).href; // HTTPS, no credentials/query/fragment/private hostname.
}
function sendService(provider:SmsGatewayProvider,credentials:SmsGatewayCredentials):SmsService{
 return smsMessagingProvider(provider)?"messaging":credentials.smsType==="masking"?"masking":"non_masking";
}
function serviceAvailableForProfile(provider:SmsGatewayProvider,service:SmsService,mapped:boolean){
 return provider==="sms_bangladesh"&&mapped ? service==="non_masking"||service==="masking" : smsServiceAvailable(provider,service);
}
async function mappedBangladeshProfile(ctx:SmsVaultContext,provider:SmsGatewayProvider){
 if(provider!=="sms_bangladesh")return false;
 try{return mappedBangladeshReady(ctx,await openSmsGatewayCredentials(ctx,provider));}catch{return false;}
}
export async function smsGatewayServiceEnabled(ctx:SmsVaultContext,provider:SmsGatewayProvider,service:SmsService){
 const mapped=await mappedBangladeshProfile(ctx,provider);
 if(!serviceAvailableForProfile(provider,service,mapped))return false;
 const row=await ctx.db.prepare("SELECT value FROM settings WHERE key=?").bind(smsServiceKey(ctx,provider,service)).first<{value:string}>();
 return row?row.value==="1":mapped?serviceAvailableForProfile(provider,service,mapped):smsServiceDefault(provider,service);
}
export async function readSmsGatewayControls(ctx:SmsVaultContext,provider:SmsGatewayProvider):Promise<SmsGatewayControls>{
 const ids=Object.keys(SMS_SERVICE_LABELS) as SmsService[];
 const keys=[smsPortalKey(ctx,provider),...ids.map(id=>smsServiceKey(ctx,provider,id))];
 const {results}=await ctx.db.prepare("SELECT key,value FROM settings WHERE key IN ("+keys.map(()=>"?").join(",")+")").bind(...keys).all<{key:string;value:string}>();
 const rows=Object.fromEntries((results||[]).map(row=>[row.key,row.value]));
 let activeService:SmsService|null=null,mapped=false;
 try{const credentials=await openSmsGatewayCredentials(ctx,provider);activeService=sendService(provider,credentials);mapped=provider==="sms_bangladesh"&&mappedBangladeshReady(ctx,credentials);}catch{/* No readable profile. */}
 return smsControls(ctx,provider,rows,activeService,mapped);
}
function smsControls(ctx:SmsVaultContext,provider:SmsGatewayProvider,rows:Record<string,string>,activeService:SmsService|null,mapped=false):SmsGatewayControls{
 const ids=Object.keys(SMS_SERVICE_LABELS) as SmsService[];
 let portal="";try{portal=validPortalUrl(rows[smsPortalKey(ctx,provider)]??SMS_PORTAL_PRESETS[provider]??"");}catch{/* malformed stored portal stays hidden */}
 const services=Object.fromEntries(ids.map(id=>{
   const available=serviceAvailableForProfile(provider,id,mapped),value=rows[smsServiceKey(ctx,provider,id)];
   return [id,{available,enabled:available&&(value===undefined?(mapped||smsServiceDefault(provider,id)):value==="1")}];
 })) as SmsGatewayControls["services"];
 return {portal,services,activeService};
}
/** One tenant-scoped read for the catalog, including portals and service switches.
 * The validated prefix has no GLOB metacharacters. Only public status leaves this module. */
export async function readSmsGatewayCatalog(ctx:SmsVaultContext){
 const {results}=await ctx.db.prepare("SELECT key,value FROM settings WHERE key GLOB ?")
   .bind(smsVaultPrefix(ctx)+"*").all<{key:string;value:string}>();
 const rows:Record<string,string>=Object.fromEntries(results.map(({key,value})=>[key,value]));
 const ids=(Object.keys(SMS_GATEWAY_PRESETS) as SmsGatewayProvider[]).concat(Object.keys(rows).map(k=>k.slice(smsVaultPrefix(ctx).length)).filter(isCustomSmsProvider));
 return Promise.all(ids.filter(provider=>rows[smsVaultKey(ctx,provider)+":deleted"]!=="1").map(async provider=>{
   const key=smsVaultKey(ctx,provider);let endpoint=smsGatewayEndpoint(ctx,provider);
   const relay=smsCatalogRelay(provider);
   let credentials:SmsGatewayCredentials|null=null;
   if(rows[key]){
     try{
       credentials=await decryptMerchant({...smsVaultScope(ctx,provider),...parseSmsEnvelope(rows[key])},ctx.rootSecret);
     }catch{/* A corrupt or unreadable profile must never be offered for sending. */}
   }
   const configured=!!credentials;
   if(isCustomSmsProvider(provider)&&credentials){try{endpoint=validateSmsEndpoint(credentials.approvedEndpoint).href;}catch{endpoint="";}}
   const mapped=provider==="sms_bangladesh"&&!!credentials&&mappedBangladeshReady(ctx,credentials);
   let customReady=false;if(isCustomSmsProvider(provider)&&credentials){try{validateMappedSmsCredentials(credentials);customReady=credentials.transport===MAPPED_HTTP;}catch{/* invalid saved definition */}}
   const approved=!!endpoint&&(customReady||mapped||!isCustomSmsProvider(provider)&&!SMS_PENDING_NATIVE_CONTRACT[provider]&&
     (!relay||credentials?.transport===CATALOG_RELAY&&credentials.approvedEndpoint===endpoint));
   const flag=rows[key+":enabled"];
   const enabled=configured&&(flag==="1"||(!relay&&!isCustomSmsProvider(provider)&&flag===undefined));
   const controls=smsControls(ctx,provider,rows,credentials?sendService(provider,credentials):null,mapped);
   const connected=approved&&enabled&&await smsGatewayConnectionConfirmed(ctx,provider);
   return {provider,configured,approved,enabled,endpoint,connected,controls,
     ...(isCustomSmsProvider(provider)?{label:credentials?.name||provider,priority:credentials?.priority||"100",balanceConfigured:Boolean(credentials?.balanceEndpoint&&credentials?.balanceField)}:{})};
 }));
}

export async function saveSmsGatewayPortal(ctx:SmsVaultContext,provider:SmsGatewayProvider,raw:string,staffId:number){
 const url=validPortalUrl(raw.trim());
 await ctx.db.batch([
  ctx.db.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(smsPortalKey(ctx,provider),url),
  ctx.db.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms-settings',?,?)").bind(JSON.stringify({action:"portal_saved",provider,tenant:ctx.tenantId}),staffId)
 ]);
}
export async function setSmsGatewayService(ctx:SmsVaultContext,provider:SmsGatewayProvider,service:SmsService,enabled:boolean,staffId:number){
 if(!Object.hasOwn(SMS_SERVICE_LABELS,service)||enabled&&!serviceAvailableForProfile(provider,service,await mappedBangladeshProfile(ctx,provider)))throw new Error("Service adapter unavailable");
 await ctx.db.batch([
  ctx.db.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(smsServiceKey(ctx,provider,service),enabled?"1":"0"),
  ctx.db.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms-settings',?,?)").bind(JSON.stringify({action:"service_switch",provider,service,enabled,tenant:ctx.tenantId}),staffId)
 ]);
}
function smsVaultScope(ctx:SmsVaultContext,provider:SmsGatewayProvider){
  return {provider:"sms:"+provider,branch_id:0,pop_id:null,environment:"outbound",account_name:ctx.tenantId};
}
function validateSmsCredentials(value:SmsGatewayCredentials){
  const entries=Object.entries(value);
  if(!entries.length||entries.length>48||entries.some(([k,v])=>!/^([a-zA-Z][a-zA-Z0-9_]{0,39})$/.test(k)||typeof v!=="string"||v.length>2048||/[\r\n\u0000]/.test(v)))
    throw new Error("Invalid SMS credentials");
}
async function readSmsVaultEnvelope(ctx:SmsVaultContext,provider:SmsGatewayProvider):Promise<SmsVaultEnvelope|null>{
  const row=await ctx.db.prepare("SELECT value FROM settings WHERE key=?").bind(smsVaultKey(ctx,provider)).first<{value:string}>();
  if(!row)return null;
  return parseSmsEnvelope(row.value);
}
function parseSmsEnvelope(raw:string):SmsVaultEnvelope{
  const envelope:unknown=JSON.parse(raw);
  if(!envelope||typeof envelope!=="object"||!("encrypted_credentials" in envelope)||!("encryption_iv" in envelope)||
    typeof envelope.encrypted_credentials!=="string"||typeof envelope.encryption_iv!=="string")throw new Error("Invalid SMS vault envelope");
  return {encrypted_credentials:envelope.encrypted_credentials,encryption_iv:envelope.encryption_iv};
}
/** Server-only persistence. Caller must enforce admin re-authentication and RBAC.
 * The audit entry and encrypted upsert are atomic. No plaintext in settings or logs.
 */
export async function saveSmsGatewayCredentials(ctx:SmsVaultContext,provider:SmsGatewayProvider,credentials:SmsGatewayCredentials,staffId:number,initialOff=false,resetOff=false){
  if(!Number.isSafeInteger(staffId)||staffId<1)throw new Error("Invalid audit actor");
  validateSmsCredentials(credentials);
  const key=smsVaultKey(ctx,provider),scope=smsVaultScope(ctx,provider);
  const envelope=await encryptMerchant(credentials,ctx.rootSecret,[scope.provider,scope.branch_id,scope.pop_id,scope.environment,scope.account_name]);
  await ctx.db.batch([
    ctx.db.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(key,JSON.stringify(envelope)),
    ...(isCustomSmsProvider(provider)?[ctx.db.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(key+":priority",credentials.priority||"100")]:[]),
    ...(resetOff?[ctx.db.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,'0',datetime('now')) ON CONFLICT(key) DO UPDATE SET value='0',updated_at=excluded.updated_at").bind(key+":enabled")]:initialOff?[ctx.db.prepare("INSERT OR IGNORE INTO settings(key,value,updated_at) VALUES(?,'0',datetime('now'))").bind(key+":enabled")]:[]),
    ctx.db.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms-settings',?,?)").bind(JSON.stringify({action:"gateway_vault_saved",tenant:ctx.tenantId,provider}),staffId)
  ]);
}
async function openSmsGatewayCredentials(ctx:SmsVaultContext,provider:SmsGatewayProvider):Promise<SmsGatewayCredentials>{
  const envelope=await readSmsVaultEnvelope(ctx,provider);
  if(!envelope)throw new Error("SMS gateway not configured");
  return decryptMerchant({...smsVaultScope(ctx,provider),...envelope},ctx.rootSecret);
}
/** Metadata only; never serialize the encrypted envelope or root key. */
export async function smsGatewayConfigured(ctx:SmsVaultContext,provider:SmsGatewayProvider):Promise<boolean>{
  try{return Boolean(await readSmsVaultEnvelope(ctx,provider));}catch{return false;}
}
export function smsGatewayEndpoint(ctx:SmsVaultContext,provider:SmsGatewayProvider):string{
  const raw=ctx.approvedEndpoints[provider]||SMS_OFFICIAL_ENDPOINTS[provider]||"";
  if(!raw)return "";
  try{return validateSmsEndpoint(raw).href;}catch{return "";}
}
function approvedSmsEndpoint(ctx:SmsVaultContext,provider:SmsGatewayProvider):URL{
  const raw=smsGatewayEndpoint(ctx,provider);
  if(!raw)throw new Error("Unapproved SMS endpoint");
  return validateSmsEndpoint(raw);
}
function validateSmsEndpoint(raw:string):URL{
  const url=new URL(raw);
  if(url.protocol!=="https:"||url.username||url.password||url.hash||url.search||url.port&&url.port!=="443"||
     !url.hostname.includes(".")||url.hostname.endsWith(".")||/^[\d.]+$/.test(url.hostname)||/\.(localhost|local|internal|test|invalid|lan|home|onion)$/.test(url.hostname))
    throw new Error("Invalid SMS endpoint");
  return url;
}
function requiredSmsField(c:SmsGatewayCredentials,key:string):string{
  const value=c[key];
  if(!value||!value.trim())throw new Error("Missing SMS gateway field");
  return value;
}
function smsBasic(user:string,secret:string){return "Basic "+btoa(user+":"+secret);}
// Khudebarta portal SMS API v5.4.0 describes JSON but no verified HTTPS origin.
const KHUDE_NATIVE="khudebarta_json";
const PENDING_NATIVE="pending_native";
const BULK24_NATIVE="bulk24_post";
const CATALOG_RELAY="catalog_relay";
const MAPPED_HTTP="mapped_http";
function mappedBangladeshReady(ctx:SmsVaultContext,c:SmsGatewayCredentials){
  if(c.transport!==MAPPED_HTTP||!["POST_FORM","POST_JSON"].includes(c.requestMethod))return false;
  try {
    const endpoint=approvedSmsEndpoint(ctx,"sms_bangladesh");
    if(endpoint.href!==c.approvedEndpoint||endpoint.href!==SMS_OFFICIAL_ENDPOINTS.sms_bangladesh)return false;
    if(c.smsType!=="masking"&&c.smsType!=="non_masking")return false;
    validateMappedSmsCredentials(c,["user","password",...(c.smsType==="masking"?["senderId"]:[])],{omitBlankBangladeshFrom:true});
    return true;
  }catch{return false;}
}
function validateCatalogRelay(c:SmsGatewayCredentials){
  if(c.smsType!=="masking"&&c.smsType!=="non_masking")throw new Error("Select SMS type");
  requiredSmsField(c,"apiKey");
  requiredSmsField(c,"senderId");
}
function validatePendingProfile(provider:SmsGatewayProvider,c:SmsGatewayCredentials){
  if(c.smsType!=="masking"&&c.smsType!=="non_masking")throw new Error("Select SMS type");
  if(provider==="sms_bangladesh"){
    requiredSmsField(c,"apiKey");requiredSmsField(c,"apiSecret");
    if(c.smsType==="masking")requiredSmsField(c,"senderId");
  }else if(provider==="bulk24_sms_bd"){
    requiredSmsField(c,"accountSid");requiredSmsField(c,"apiKey");
  }else throw new Error("Unsupported draft gateway");
}
function bulk24Json(c:SmsGatewayCredentials){
  return {customer_id:requiredSmsField(c,"accountSid"),api_key:requiredSmsField(c,"apiKey")};
}
function bulk24Endpoint(ctx:SmsVaultContext,c:SmsGatewayCredentials){
  const endpoint=approvedSmsEndpoint(ctx,"bulk24_sms_bd");
  if(c.transport!==BULK24_NATIVE||endpoint.href!==SMS_OFFICIAL_ENDPOINTS.bulk24_sms_bd||c.approvedEndpoint!==endpoint.href)throw new Error("Save the official 24BulkSMSBD profile first");
  validatePendingProfile("bulk24_sms_bd",c);
  return endpoint;
}
function khudeAuthentication(c:SmsGatewayCredentials){
  return {apikey:requiredSmsField(c,"apiKey"),secretkey:requiredSmsField(c,"apiSecret")};
}
function khudeEndpoint(ctx:SmsVaultContext,c:SmsGatewayCredentials){
  const endpoint=approvedSmsEndpoint(ctx,"khudebarta_v2");
  if(c.transport!==KHUDE_NATIVE||endpoint.pathname!=="/sendtext"||c.approvedEndpoint!==endpoint.href||
     !/^[a-f0-9-]{36}$/i.test(c.profileId||""))throw new Error("Save the approved Khudebarta HTTPS profile first");
  return endpoint;
}
function khudeJson(body:Record<string,string>){
  return {method:"POST",headers:new Headers({"Content-Type":"application/json","Accept":"application/json"}),body:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(10_000)} satisfies RequestInit;
}
function khudeAccepted(value:unknown):string|undefined{
  if(!value||typeof value!=="object")return;
  const row=value as Record<string,unknown>;
  if((row.Status==="0"||row.Status===0)&&row.Text==="ACCEPTD"&&typeof row.Message_ID==="string"&&/^[1-9][0-9]{0,31}$/.test(row.Message_ID))return row.Message_ID;
}
function khudeRejected(value:unknown):boolean{
  if(!value||typeof value!=="object")return false;
  const row=value as Record<string,unknown>;
  return row.Text==="REJECTD"&&/^-?[1-9][0-9]{0,5}$/.test(String(row.Status));
}
/** Native adapters are candidate contracts until provider acceptance tests pass.
 * Regional/QR/SIM presets intentionally use a tenant-approved normalized HTTPS
 * relay, not guessed proprietary APIs. No automatic failover after uncertain I/O.
 */
function makeSmsGatewayRequest(ctx:SmsVaultContext,provider:SmsGatewayProvider,c:SmsGatewayCredentials,to:string,message:string,notificationId?:string){
  if(isCustomSmsProvider(provider)){
    if(c.transport!=="mapped_http")throw new Error("Configure custom HTTP profile");
    return buildMappedSmsRequest(validateSmsEndpoint(c.approvedEndpoint),c,to,message,notificationId);
  }
  if(provider==="sms_bangladesh"&&mappedBangladeshReady(ctx,c))return buildMappedSmsRequest(approvedSmsEndpoint(ctx,provider),c,to,message,notificationId,{omitBlankBangladeshFrom:true});
  if(SMS_PENDING_NATIVE_CONTRACT[provider])throw new Error("Provider contract not verified; sending remains OFF");
  const url=approvedSmsEndpoint(ctx,provider);
  if(smsCatalogRelay(provider)){
    if(c.transport!==CATALOG_RELAY||c.approvedEndpoint!==url.href)throw new Error("Save the approved relay profile first");
    validateCatalogRelay(c);
  }
  const headers=new Headers({"Content-Type":"application/json","Accept":"application/json"});
  let body:string;
  if(provider==="bulk24_sms_bd"&&c.transport===BULK24_NATIVE){
    const endpoint=bulk24Endpoint(ctx,c);
    endpoint.pathname=c.smsType==="masking"?"/api/sendMaskingApi":"/api/smsSendApi";
    headers.set("Content-Type","application/x-www-form-urlencoded");
    body=new URLSearchParams({...bulk24Json(c),mobile_no:to.replace(/^8801/,"01"),message}).toString();
    return {url:endpoint,init:{method:"POST",headers,body,redirect:"error",signal:AbortSignal.timeout(10_000)} satisfies RequestInit};
  }
  if(provider==="khudebarta_v2"&&c.transport===KHUDE_NATIVE){
    return {url:khudeEndpoint(ctx,c),init:khudeJson({...khudeAuthentication(c),callerID:requiredSmsField(c,"senderId"),toUser:to,messageContent:message})};
  }
  // Existing encrypted relay profiles are never silently reinterpreted.
  // Explicitly saving a default-only profile sets the encrypted transport flag.
  if(c.transport==="official"){
    if(url.href!==SMS_OFFICIAL_ENDPOINTS[provider])throw new Error("Official destination changed");
    headers.set("Content-Type","application/x-www-form-urlencoded");
    switch(provider){
      case "ssl_wireless":body=new URLSearchParams({api_token:requiredSmsField(c,"apiKey"),sid:requiredSmsField(c,"senderId"),msisdn:to,sms:message,csms_id:notificationId||crypto.randomUUID()}).toString();break;
      case "bulksmsbd":body=new URLSearchParams({api_key:requiredSmsField(c,"apiKey"),senderid:requiredSmsField(c,"senderId"),number:to,message,type:"text"}).toString();break;
      case "greenweb":url.search="?json";body=new URLSearchParams({token:requiredSmsField(c,"apiKey"),to,message}).toString();break;
      case "alpha_sms":body=new URLSearchParams({api_key:requiredSmsField(c,"apiKey"),sender_id:c.senderId||"",to,msg:message}).toString();break;
      case "meta_whatsapp_cloud":
        if(!/^v[1-9][0-9]*\.[0-9]+$/.test(requiredSmsField(c,"apiVersion"))||!/^\d{5,24}$/.test(requiredSmsField(c,"receiverId")))throw new Error("Invalid Graph account configuration");
        url.pathname="/"+c.apiVersion+"/"+c.receiverId+"/messages";
        headers.set("Authorization","Bearer "+requiredSmsField(c,"apiKey"));
        headers.set("Content-Type","application/json");
        body=JSON.stringify({messaging_product:"whatsapp",to,type:"text",text:{body:message}});break;
      case "telegram_bot":
        if(!/^[0-9]+:[A-Za-z0-9_-]+$/.test(requiredSmsField(c,"apiKey")))throw new Error("Invalid bot token");
        url.pathname="/bot"+c.apiKey+"/sendMessage";
        headers.set("Content-Type","application/json");
        body=JSON.stringify({chat_id:requiredSmsField(c,"chatId"),text:message});break;
      default:throw new Error("Unsupported official contract");
    }
    return {url,init:{method:"POST",headers,body,redirect:"error",signal:AbortSignal.timeout(10_000)} satisfies RequestInit};
  }
  // Missing deployment approval never turns an older relay into a native profile.
  if(!ctx.approvedEndpoints[provider])throw new Error("Save the official gateway configuration first");
  switch(SMS_GATEWAY_PRESETS[provider as SmsPresetProvider]){
    case "twilio":
      headers.set("Authorization",smsBasic(requiredSmsField(c,"accountSid"),requiredSmsField(c,"apiKey")));
      headers.set("Content-Type","application/x-www-form-urlencoded");
      body=new URLSearchParams({To:"+"+to,From:requiredSmsField(c,"senderId"),Body:message}).toString();break;
    case "vonage":
      body=JSON.stringify({api_key:requiredSmsField(c,"apiKey"),api_secret:requiredSmsField(c,"apiSecret"),from:requiredSmsField(c,"senderId"),to,text:message});break;
    case "infobip":
      headers.set("Authorization","App "+requiredSmsField(c,"apiKey"));
      body=JSON.stringify({messages:[{from:requiredSmsField(c,"senderId"),destinations:[{to}],text:message}]});break;
    case "meta":
      headers.set("Authorization","Bearer "+requiredSmsField(c,"apiKey"));
      body=JSON.stringify({messaging_product:"whatsapp",to,type:"text",text:{body:message}});break;
    case "telegram":
      // Telegram authenticates via token in its path. Append only to the
      // approved base endpoint; never accept a URL from the credential object.
      if(!/^[0-9]+:[A-Za-z0-9_-]+$/.test(requiredSmsField(c,"apiKey")))throw new Error("Invalid bot token");
      url.pathname=url.pathname.replace(/\/$/,"")+"/bot"+c.apiKey+"/sendMessage";
      body=JSON.stringify({chat_id:requiredSmsField(c,"chatId"),text:message});break;
    case "viber":
      headers.set("X-Viber-Auth-Token",requiredSmsField(c,"apiKey"));
      body=JSON.stringify({receiver:requiredSmsField(c,"receiverId"),type:"text",sender:{name:requiredSmsField(c,"senderId")},text:message});break;
    case "relay":
      headers.set("Authorization","Bearer "+requiredSmsField(c,"apiKey"));
      body=JSON.stringify({provider,to,message,sender:requiredSmsField(c,"senderId")});break;
  }
  return {url,init:{method:"POST",headers,body,redirect:"error",signal:AbortSignal.timeout(10_000)} satisfies RequestInit};
}
function smsProviderAccepted(provider:SmsGatewayProvider,value:unknown,official=false):boolean{
  if(official){
    if(!value||typeof value!=="object")return false;
    const row=value as Record<string,unknown>;
    switch(provider){
      case "ssl_wireless":{const item=Array.isArray(row.smsinfo)?row.smsinfo[0]:null;return row.status==="SUCCESS"&&item?.sms_status==="SUCCESS"&&typeof item.reference_id==="string"&&item.reference_id.length>0;}
      case "bulksmsbd":return Number(row.response_code)===202;
      case "greenweb":return Array.isArray(value)&&value.length===1&&value[0]?.status==="SENT";
      case "alpha_sms":{const data=row.data as {request_id?:unknown}|undefined;return row.error===0&&!!data&&((typeof data.request_id==="string"&&data.request_id.length>0)||(typeof data.request_id==="number"&&Number.isSafeInteger(data.request_id)&&data.request_id>0));}
      case "meta_whatsapp_cloud":{const item=Array.isArray(row.messages)?row.messages[0]:null;return !!item&&typeof item.id==="string"&&item.id.length>0;}
      case "telegram_bot":return row.ok===true;
      default:return false;
    }
  }
  if(!value||typeof value!=="object")return false;
  const v=value as Record<string,unknown>;
  const first=Array.isArray(v.messages)?v.messages[0]:null;
  switch(SMS_GATEWAY_PRESETS[provider as SmsPresetProvider]){
    case "twilio":return typeof v.sid==="string"&&["accepted","queued","sending","sent"].includes(String(v.status));
    case "vonage":return Boolean(first&&typeof first==="object"&&first.status==="0"&&typeof first["message-id"]==="string");
    case "infobip":return Boolean(first&&typeof first==="object"&&typeof first.messageId==="string"&&first.status&&[1,3].includes(Number(first.status.groupId)));
    case "meta":return Boolean(first&&typeof first==="object"&&typeof first.id==="string");
    case "telegram":return v.ok===true;
    case "viber":return v.status===0&&v.message_token!=null;
    case "relay":return v.accepted===true&&typeof v.message_id==="string"&&v.message_id.length>0;
  }
}
/** Only explicit provider rejections are classified as failed. An unknown
 * or malformed response remains unconfirmed, not an automatic retry. */
function smsOfficialRejected(provider:SmsGatewayProvider,value:unknown):boolean{
 if(!value||typeof value!=="object")return false;
 const row=value as Record<string,unknown>;
 switch(provider){
  case "ssl_wireless":return row.status==="FAILED"||Array.isArray(row.smsinfo)&&["INVALID","BLOCKED","DUPLICATE"].includes(String(row.smsinfo[0]?.sms_status));
  case "bulksmsbd":return [1002,1003,1005,1006,1007,1011,1012,1013,1014,1015].includes(Number(row.response_code));
  case "greenweb":return Array.isArray(value)&&value.length===1&&value[0]?.status==="FAILED";
  case "alpha_sms":return typeof row.error==="number"&&row.error>0;
  default:return false;
 }
}
/** Explicit server-side opt-in to a selected encrypted gateway.
 * Existing sendSms callers retain their legacy contract until securely wired.
 * The trusted caller owns recipient authorization and idempotency.
 */
export async function sendSmsViaVault(ctx:SmsVaultContext,provider:SmsGatewayProvider,phone:string,message:string,notificationId?:string):Promise<SmsResult>{
  if(!await isSmsModuleEnabled(ctx.db)||!await smsGatewayEnabled(ctx,provider)||!await smsVaultLiveAllowed(ctx.db,ctx.deploymentLiveSetting))return {...SMS_DISABLED_RESULT,error:"Live SMS delivery or gateway is OFF"};
  let to=provider==="sms_bangladesh"?(normalizeSmsBangladeshRecipient(String(phone||""))||""):String(phone||"").replace(/\D/g,"");
  if(/^01[3-9]\d{8}$/.test(to))to="88"+to;
  if(!/^[1-9]\d{7,14}$/.test(to)||!message.trim()||message.length>640)return {success:false,error:"Invalid SMS recipient or message"};
  try{
    if(provider==="telegram_bot"||provider==="viber")return {success:false,error:"Verified recipient mapping required"};
    const readRevision=()=>ctx.db.prepare("SELECT value FROM settings WHERE key=?").bind(smsVaultKey(ctx,provider)).first<{value:string}>();
    const revision=(await readRevision())?.value;
    if(!revision)return {success:false,error:"Gateway configuration unavailable"};
    const credentials=await openSmsGatewayCredentials(ctx,provider);
    const service=sendService(provider,credentials);
    if(!await smsGatewayServiceEnabled(ctx,provider,service))return {...SMS_DISABLED_RESULT,error:"Selected gateway service is OFF"};
    const request=makeSmsGatewayRequest(ctx,provider,credentials,to,message,notificationId);
    if(notificationId && (provider==="android_sim_gateway"||provider==="whatsapp_qr_api")){
      if(!/^[a-zA-Z0-9._:-]{1,128}$/.test(notificationId))return {success:false,error:"Invalid notification identity"};
      request.init.headers.set("Idempotency-Key",notificationId);
    }
    if(!await isSmsModuleEnabled(ctx.db)||!await smsGatewayEnabled(ctx,provider)||!await smsGatewayServiceEnabled(ctx,provider,service)||!await smsVaultLiveAllowed(ctx.db,ctx.deploymentLiveSetting))return {...SMS_DISABLED_RESULT,error:"Live SMS delivery or gateway service is OFF"};
    if(credentials.transport===MAPPED_HTTP&&(!credentials.profileId||(await openSmsGatewayCredentials(ctx,provider)).profileId!==credentials.profileId))return {...SMS_DISABLED_RESULT,error:"Gateway configuration changed before submission"};
    if((await readRevision())?.value!==revision)return {...SMS_DISABLED_RESULT,error:"Gateway configuration changed before submission"};
    const requestPreview=smsRequestPreview(request.url,request.init);
    const {enterSmsCircuit,recordSmsCircuit,CircuitOpen}=await import("../../src/core/circuitBreaker");
    // Ciphertext digest is a non-reversible profile revision, not a credential
    // hash, and never leaves the private operational settings namespace.
    const keyBytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([provider,revision])));
    const profileRevision=Array.from(new Uint8Array(keyBytes),v=>v.toString(16).padStart(2,"0")).join("");
    let permit;
    try{permit=await enterSmsCircuit(ctx.db,ctx.tenantId,profileRevision)}
    catch(error){return {success:false,error:error instanceof CircuitOpen?"[CIRCUIT_OPEN]":"Gateway circuit unavailable"}}
    // Policy can be turned OFF while a half-open slot is being claimed. Do not
    // send; a reserved probe expires naturally without changing delivery state.
    if(!await isSmsModuleEnabled(ctx.db)||!await smsGatewayEnabled(ctx,provider)||!await smsGatewayServiceEnabled(ctx,provider,service)||!await smsVaultLiveAllowed(ctx.db,ctx.deploymentLiveSetting)||(await readRevision())?.value!==revision)return {...SMS_DISABLED_RESULT,error:"Gateway configuration changed before submission"};
    const send=async():Promise<SmsResult>=>{
    let response:Response;
    try{response=await fetch(request.url.href,request.init);}catch{return {success:false,error:"Gateway request outcome unknown",requestPreview};}
    if((isCustomSmsProvider(provider)||provider==="sms_bangladesh")&&credentials.transport===MAPPED_HTTP){
      let data:unknown=null;
      let providerResponseShape:"json_object"|"json_array"|"other"="other";
      try{data=await response.json();if(Array.isArray(data))providerResponseShape="json_array";else if(data&&typeof data==="object")providerResponseShape="json_object";}catch{/* safe unknown response */}
      const bangladesh=provider==="sms_bangladesh";
      const outcome=bangladesh?classifySmsBangladeshResponse(credentials,data):classifyMappedSmsResponse(credentials,data);
      const code=bangladesh?smsBangladeshResponseCode(data):null;
      const preview=code===null?data:{...(data as Record<string,unknown>),response_code:code};
      const reason=outcome==="rejected"?"Gateway rejected message":"Gateway acceptance unconfirmed";
      const detail=code===null?"":` (SMSBangladesh response code ${code}${outcome==="rejected"&&code===103?": recipient number missing":outcome==="rejected"&&code===105?": invalid credentials":""})`;
      if(response.ok&&outcome==="accepted")return {success:true,requestPreview,responsePreview:smsResponsePreview(preview),providerHttpStatus:response.status,providerResponseShape};
      return {success:false,error:reason+detail,definiteRejection:outcome==="rejected",requestPreview,responsePreview:smsResponsePreview(preview),providerHttpStatus:response.status,providerResponseShape};
    }
    if(provider==="bulk24_sms_bd"&&credentials.transport===BULK24_NATIVE){
      // POST is documented; successful receipt and DLR schema are not. A real
      // owner-confirmed submission can be tested but never declared accepted or retried.
      let providerResponseShape:"json_object"|"json_array"|"other"="other";
      try{const value:unknown=await response.json();if(Array.isArray(value))providerResponseShape="json_array";else if(value&&typeof value==="object")providerResponseShape="json_object";}catch{/* no raw provider response */}
      return {success:false,error:"Gateway acceptance unconfirmed",requestPreview,providerHttpStatus:response.status,providerResponseShape};
    }
    if(!response.ok)return {success:false,error:"Gateway HTTP "+response.status,requestPreview,providerHttpStatus:response.status};
    const data:unknown=await response.json();
    const diagnostics={requestPreview,responsePreview:smsResponsePreview(data),providerHttpStatus:response.status};
    if(provider==="khudebarta_v2"&&credentials.transport===KHUDE_NATIVE){
      const messageId=khudeAccepted(data);
      return messageId?{success:true,...diagnostics,providerMessageId:messageId,providerProfileId:credentials.profileId}:{success:false,...diagnostics,definiteRejection:khudeRejected(data),error:khudeRejected(data)?"Gateway rejected message":"Gateway acceptance unconfirmed"};
    }
    return smsProviderAccepted(provider,data,credentials.transport==="official")?{success:true,...diagnostics}:{success:false,...diagnostics,definiteRejection:credentials.transport==="official"&&smsOfficialRejected(provider,data),error:credentials.transport==="official"&&smsOfficialRejected(provider,data)?"Gateway rejected message":"Gateway acceptance unconfirmed"};
    };
    let outcome:SmsResult;
    try{outcome=await send()}catch{outcome={success:false,error:"Gateway acceptance unconfirmed",requestPreview}}
    // A valid provider rejection still proves connectivity. Transport/unknown
    // failures open the breaker but never gain automatic failover/replay safety.
    await recordSmsCircuit(ctx.db,ctx.tenantId,permit,outcome.success||outcome.definiteRejection===true&&Number(outcome.providerHttpStatus)<500&&outcome.providerHttpStatus!==429).catch(()=>console.error("[SMS_SWITCH]"));
    return outcome;
  }catch{return {success:false,error:"Gateway configuration or delivery unconfirmed"};}
}


/** Server-only reveal primitive. The HTTP caller MUST authenticate the admin,
 * verify the current password, enforce tenant scope and rate-limit attempts
 * before invoking this helper. Audit storage failure prevents disclosure.
 * Never use this helper in a loader, log, or cached response.
 */
export async function revealSmsGatewayCredentials(
  ctx:SmsVaultContext,provider:SmsGatewayProvider,staffId:number
):Promise<SmsGatewayCredentials>{
  if(!Number.isSafeInteger(staffId)||staffId<1)throw new Error("Invalid audit actor");
  const credentials=await openSmsGatewayCredentials(ctx,provider);
  const audit=await ctx.db.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms-settings',?,?)")
    .bind(JSON.stringify({action:"gateway_vault_revealed",tenant:ctx.tenantId,provider}),staffId).run();
  if(!audit.success||Number(audit.meta.changes)!==1)throw new Error("SMS reveal audit unavailable");
  return credentials;
}


/** Only legacy providers may inherit an absent switch. Catalog relays must
 * have an explicit ON setting as well as an approved, saved endpoint. */
export async function smsGatewayEnabled(ctx:SmsVaultContext,provider:SmsGatewayProvider){
 const row=await ctx.db.prepare("SELECT value FROM settings WHERE key=?").bind(smsVaultKey(ctx,provider)+":enabled").first<{value:string}>();
 return row===null?!smsCatalogRelay(provider)&&!isCustomSmsProvider(provider):row.value==="1";
}
export async function setSmsGatewayEnabled(ctx:SmsVaultContext,provider:SmsGatewayProvider,enabled:boolean,staffId:number){
 if(enabled){if(isCustomSmsProvider(provider)&&await ctx.db.prepare("SELECT 1 FROM settings WHERE key=? AND value='1'").bind(smsVaultKey(ctx,provider)+":deleted").first())throw new Error("Custom profile retired");if(SMS_PENDING_NATIVE_CONTRACT[provider]&&!await mappedBangladeshProfile(ctx,provider))throw new Error("Provider contract not verified");if(!isCustomSmsProvider(provider))approvedSmsEndpoint(ctx,provider);if(!await smsGatewayConfigured(ctx,provider))throw new Error("Gateway not configured");
  makeSmsGatewayRequest(ctx,provider,await openSmsGatewayCredentials(ctx,provider),"0","configuration check","configuration-check");}
 if(isCustomSmsProvider(provider)){
  const key=smsVaultKey(ctx,provider);
  const result=await ctx.db.batch([
   ctx.db.prepare("INSERT INTO settings(key,value,updated_at) SELECT ?,?,datetime('now') WHERE NOT EXISTS(SELECT 1 FROM settings WHERE key=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(key+":enabled",enabled?"1":"0",key+":deleted"),
   ctx.db.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','sms-settings',?,? WHERE NOT EXISTS(SELECT 1 FROM settings WHERE key=?)").bind(JSON.stringify({action:"gateway_switch",provider,enabled,tenant:ctx.tenantId}),staffId,key+":deleted")
  ]);
  if(!result[0]?.meta.changes)throw new Error("Gateway retired");
  return;
 }
 await ctx.db.batch([
 ctx.db.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(smsVaultKey(ctx,provider)+":enabled",enabled?"1":"0"),
 ctx.db.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms-settings',?,?)").bind(JSON.stringify({action:"gateway_switch",provider,enabled}),staffId)
 ]);
}
/** The caller has reauthenticated. Blank fields retain existing values;
 * the URL must match the independently approved provider destination. */
export async function updateSmsGatewayCredentials(ctx:SmsVaultContext,provider:SmsGatewayProvider,patch:SmsGatewayCredentials,endpoint:string,staffId:number){
 const configured=smsCatalogRelay(provider)||provider==="khudebarta_v2"||provider==="bulk24_sms_bd"||SMS_PENDING_NATIVE_CONTRACT[provider]?Boolean(await readSmsVaultEnvelope(ctx,provider)):await smsGatewayConfigured(ctx,provider);
 const previous:SmsGatewayCredentials=configured?await openSmsGatewayCredentials(ctx,provider):{};
 const credentials={...previous,...patch};
 if(isCustomSmsProvider(provider)){
   if(await ctx.db.prepare("SELECT 1 FROM settings WHERE key=? AND value='1'").bind(smsVaultKey(ctx,provider)+":deleted").first())throw new Error("Custom profile retired");
   if(configured&&await smsGatewayEnabled(ctx,provider))throw new Error("Turn gateway OFF before editing");
   if(!credentials.name?.trim()||credentials.name.length>100||! /^[1-9]\d{0,3}$/.test(credentials.priority||"100"))throw new Error("Invalid custom gateway name or priority");
   if(credentials.smsType!=="masking"&&credentials.smsType!=="non_masking")throw new Error("Select SMS type");
   credentials.transport="mapped_http";credentials.approvedEndpoint=validateSmsEndpoint(endpoint||previous.approvedEndpoint||"").href;
   credentials.priority=credentials.priority||"100";credentials.profileId=crypto.randomUUID();
   delete credentials.endpoint;
   if(credentials.balanceEndpoint){
      const balance=validateSmsEndpoint(credentials.balanceEndpoint);
      if(balance.origin!==new URL(credentials.approvedEndpoint).origin||balance.href===credentials.approvedEndpoint)throw new Error("Separate balance endpoint on same HTTPS origin required");
      if(!/^[a-zA-Z0-9_]{1,40}$/.test(credentials.balanceField||""))throw new Error("Invalid balance field");
      credentials.balanceEndpoint=balance.href;
      buildMappedSmsRequest(balance,{...credentials,requestMethod:credentials.balanceMethod,parameterMap:credentials.balanceParameterMap||"{}",headerMap:credentials.balanceHeaderMap||"{}"},"","",undefined,{balance:true});
   }
   makeSmsGatewayRequest(ctx,provider,credentials,"0","configuration check","configuration-check");
   await saveSmsGatewayCredentials(ctx,provider,credentials,staffId,true,true);
   return;
 }
 if(provider==="sms_bangladesh"&&(Object.hasOwn(patch,"requestMethod")||Object.hasOwn(patch,"parameterMap")||previous.transport===MAPPED_HTTP)){
   if(configured&&![PENDING_NATIVE,MAPPED_HTTP].includes(previous.transport||""))throw new Error("Existing profile must be preserved");
   const approved=approvedSmsEndpoint(ctx,provider);
   if(approved.href!==SMS_OFFICIAL_ENDPOINTS[provider]||endpoint&&new URL(endpoint).href!==approved.href)throw new Error("Official HTTPS endpoint required");
   if(Object.keys(patch).some(key=>!["user","password","apiKey","apiSecret","senderId","smsType","requestMethod","parameterMap","headerMap","acceptanceRule","rejectionRule","allowSecretQuery"].includes(key)&&!/^credential_[a-zA-Z0-9_]{1,28}$/.test(key)))throw new Error("Unexpected mapped SMS field");
   credentials.transport=MAPPED_HTTP;credentials.approvedEndpoint=approved.href;
   if(!mappedBangladeshReady(ctx,credentials))throw new Error("Invalid SMSBangladesh parameter mapping");
   makeSmsGatewayRequest(ctx,provider,credentials,"0","configuration check","configuration-check");
   const unchanged=Object.keys(credentials).every(key=>previous[key]===credentials[key])&&Object.keys(previous).length===Object.keys(credentials).length;
   credentials.profileId=unchanged&&previous.profileId?previous.profileId:crypto.randomUUID();
   // Configuration changes atomically place this profile OFF for fresh approval.
   // The owner can immediately switch it ON in the UI without a live test.
   await saveSmsGatewayCredentials(ctx,provider,credentials,staffId,!configured,!unchanged);
   return;
 }
 if(smsCatalogRelay(provider)){
   // An empty destination is an encrypted OFF draft. Deployment changes must
   // never redirect an existing token without a new, reauthenticated save.
   if(configured&&previous.transport!==CATALOG_RELAY)throw new Error("Existing profile must be preserved");
   if(Object.keys(patch).some(key=>!["apiKey","senderId","smsType"].includes(key)))throw new Error("Unexpected relay field");
   if(configured&&await smsGatewayEnabled(ctx,provider))throw new Error("Turn the gateway OFF before editing");
   const approved=smsGatewayEndpoint(ctx,provider);
   if(endpoint!==approved)throw new Error("Relay endpoint changed");
   validateCatalogRelay(credentials);
   credentials.transport=CATALOG_RELAY;
   credentials.approvedEndpoint=approved;
   if(approved)makeSmsGatewayRequest(ctx,provider,credentials,"0","configuration check");
   await saveSmsGatewayCredentials(ctx,provider,credentials,staffId,false,true);
   return;
 }
 if(provider==="bulk24_sms_bd"&&(!configured||previous.transport===BULK24_NATIVE)){
   const official=SMS_OFFICIAL_ENDPOINTS[provider]!;
   const approved=smsGatewayEndpoint(ctx,provider);
   if(approved!==official||endpoint&&new URL(endpoint).href!==official)throw new Error("Official HTTPS endpoint required");
   validatePendingProfile(provider,credentials);
   credentials.transport=BULK24_NATIVE;credentials.approvedEndpoint=official;
   const unchanged=previous.approvedEndpoint===official&&["accountSid","apiKey","smsType"].every(key=>previous[key]===credentials[key]);
   if(configured&&!unchanged&&await smsGatewayEnabled(ctx,provider))throw new Error("Turn the gateway OFF before changing the profile");
   makeSmsGatewayRequest(ctx,provider,credentials,"0","configuration check");
   await saveSmsGatewayCredentials(ctx,provider,credentials,staffId,!configured,!unchanged);
   return;
 }
 if(SMS_PENDING_NATIVE_CONTRACT[provider]){
   // Owner approved credential-only OFF drafts. Do not overwrite any existing
   // non-draft profile or silently reinterpret it as a native provider.
   if(configured&&previous.transport!==PENDING_NATIVE)throw new Error("Existing profile must be preserved");
   const official=SMS_OFFICIAL_ENDPOINTS[provider];
   if(!official||endpoint&&new URL(endpoint).href!==official)throw new Error("Endpoint not approved");
   validatePendingProfile(provider,credentials);
   credentials.transport=PENDING_NATIVE;
   await saveSmsGatewayCredentials(ctx,provider,credentials,staffId,!configured,true);
   return;
 }
 // Unconfigured Khudebarta can save an encrypted draft while OFF. Existing
 // relay profiles are never reinterpreted. Rebind only on reauthenticated Save.
 if(provider==="khudebarta_v2"&&(!configured||previous.transport===KHUDE_NATIVE)){
   const approved=smsGatewayEndpoint(ctx,provider);
   if(endpoint&&(!approved||new URL(endpoint).href!==approved))throw new Error("Endpoint not approved");
   khudeAuthentication(credentials);requiredSmsField(credentials,"senderId");
   if(approved&&new URL(approved).pathname!=="/sendtext")throw new Error("Khudebarta HTTPS sendtext endpoint required");
   credentials.transport=KHUDE_NATIVE;
   credentials.approvedEndpoint=approved;
   const unchanged=previous.approvedEndpoint===approved&&["apiKey","apiSecret","senderId","smsType"].every(key=>previous[key]===credentials[key]);
   credentials.profileId=unchanged&&previous.profileId?previous.profileId:crypto.randomUUID();
   if(configured&&!unchanged&&await smsGatewayEnabled(ctx,provider))throw new Error("Turn the gateway OFF before changing the profile");
   if(approved)makeSmsGatewayRequest(ctx,provider,credentials,"0","configuration check","configuration-check");
   await saveSmsGatewayCredentials(ctx,provider,credentials,staffId,!configured,!unchanged);
   return;
 }
 const approved=approvedSmsEndpoint(ctx,provider);
 if(endpoint&&new URL(endpoint).href!==approved.href)throw new Error("Endpoint not approved");
 // New native profiles require explicit Save; do not touch an existing relay
 // if its independently approved URL still exists.
 if(!ctx.approvedEndpoints[provider]&&SMS_OFFICIAL_ENDPOINTS[provider])credentials.transport="official";
 else if(credentials.transport==="official"&&approved.href!==SMS_OFFICIAL_ENDPOINTS[provider])delete credentials.transport;
 validateSmsCredentials(credentials);
 // Validate the actual adapter contract without contacting the provider.
 makeSmsGatewayRequest(ctx,provider,credentials,"0","configuration check","configuration-check");
 await saveSmsGatewayCredentials(ctx,provider,credentials,staffId,!configured);
}

/** Connection evidence is a successful, tracked submission after the last
 * credential save. It is not delivery confirmation or a provider health probe. */
export async function smsGatewayConnectionConfirmed(ctx:SmsVaultContext,provider:SmsGatewayProvider){
 const row=await ctx.db.prepare(`SELECT 1 AS connected FROM system_logs s JOIN settings cfg ON cfg.key=?
 WHERE s.category='sms' AND s.created_at>cfg.updated_at
 AND json_extract(CASE WHEN json_valid(s.message) THEN s.message ELSE '{}' END,'$.provider')=?
 AND json_extract(CASE WHEN json_valid(s.message) THEN s.message ELSE '{}' END,'$.status')='accepted' LIMIT 1`).bind(smsVaultKey(ctx,provider),provider).first();
 return !!row;
}

/** Alpha's documented non-sending balance endpoint. Credentials travel in the
 * form body, not the URL; unsupported responses fail closed to manual balance. */
export async function refreshSmsGatewayBalance(ctx:SmsVaultContext,provider:SmsGatewayProvider){
 if(isCustomSmsProvider(provider)){
   if(!await smsGatewayEnabled(ctx,provider))throw new Error("Gateway is OFF");
   const c=await openSmsGatewayCredentials(ctx,provider),endpoint=validateSmsEndpoint(c.balanceEndpoint||"");
   if(endpoint.origin!==validateSmsEndpoint(c.approvedEndpoint).origin||endpoint.href===c.approvedEndpoint||!c.balanceField)throw new Error("Balance endpoint unavailable");
   const req=buildMappedSmsRequest(endpoint,{...c,requestMethod:c.balanceMethod,parameterMap:c.balanceParameterMap||"{}",headerMap:c.balanceHeaderMap||"{}"},"","",undefined,{balance:true});
   const response=await fetch(req.url.href,req.init);
   if(!response.ok)throw new Error("Balance unavailable");
   const data=await response.json() as Record<string,unknown>;
   const value=data?.[c.balanceField];
   if(!data||!Object.hasOwn(data,c.balanceField)||![ "string","number"].includes(typeof value)||!/^\d{1,9}(?:\.\d{1,4})?$/.test(String(value)))throw new Error("Balance unavailable");
   return Number(value);
 }
 if(provider==="khudebarta_v2"){
   const credentials=await openSmsGatewayCredentials(ctx,provider);
   const endpoint=khudeEndpoint(ctx,credentials);
   // Balance check is non-sending, including for a saved OFF native profile.
   const result=await fetch(new URL("/api/v3/balance",endpoint).href,khudeJson(khudeAuthentication(credentials)));
   if(!result.ok)throw new Error("Balance unavailable");
   const data=await result.json() as {statusInfo?:{statusCode?:unknown;errordescription?:unknown;availablebalance?:unknown}};
   const row=data.statusInfo;
   if(!row||!(row.statusCode==="0"||row.statusCode===0)||row.errordescription!=="ACCEPTD"||
      !(typeof row.availablebalance==="string"||typeof row.availablebalance==="number")||!/^\d{1,9}(?:\.\d{1,4})?$/.test(String(row.availablebalance)))throw new Error("Balance unavailable");
   return Number(row.availablebalance);
 }
 if(provider!=="alpha_sms"||!await smsGatewayEnabled(ctx,provider))throw new Error("Live balance not supported");
 const credentials=await openSmsGatewayCredentials(ctx,provider),endpoint=approvedSmsEndpoint(ctx,provider);
 if(credentials.transport!=="official"||endpoint.href!==SMS_OFFICIAL_ENDPOINTS[provider])throw new Error("Live balance requires the official gateway");
 const url=new URL("/user/balance/",endpoint);
 const result=await fetch(url,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded","Accept":"application/json"},body:new URLSearchParams({api_key:requiredSmsField(credentials,"apiKey")}),redirect:"error",signal:AbortSignal.timeout(10000)});
 if(!result.ok)throw new Error("Balance unavailable");
 const data=await result.json() as {error?:unknown;data?:{balance?:unknown}};
 if(data.error!==0||!(typeof data.data?.balance==="string"||typeof data.data?.balance==="number")||!/^\d{1,9}(?:\.\d{1,4})?$/.test(String(data.data.balance)))throw new Error("Balance unavailable");
 return Number(data.data.balance);
}

/** Query only a caller-authorized submission tied to this unchanged native
 * encrypted profile. Never accept an arbitrary provider URL or ID from UI. */
export async function checkKhudebartaDelivery(ctx:SmsVaultContext,messageId:string,profileId:string):Promise<"delivered"|"sent"|"pending"|"failed">{
 if(!/^[1-9][0-9]{0,31}$/.test(messageId)||!profileId)throw new Error("Invalid delivery identity");
 const credentials=await openSmsGatewayCredentials(ctx,"khudebarta_v2"),endpoint=khudeEndpoint(ctx,credentials);
 if(credentials.profileId!==profileId)throw new Error("Gateway profile changed");
 const result=await fetch(new URL("/getstatus",endpoint).href,khudeJson({...khudeAuthentication(credentials),messageid:messageId}));
 if(!result.ok)throw new Error("Delivery report unavailable");
 const row=await result.json() as {Status?:unknown;Text?:unknown;Message_ID?:unknown};
 if(row.Message_ID!==messageId)throw new Error("Delivery identity unconfirmed");
 switch(String(row.Status)+":"+String(row.Text)){
   case "0:DELIVRD":return "delivered";
   case "4:SENT":return "sent";
   case "2:PENDING":return "pending";
   case "1:REJECTD":return "failed";
   default:throw new Error("Delivery report unavailable");
 }
}

/** 24BulkSMSBD documents POST balance with customer_id and api_key. No
 * positive response format is published. A non-sending probe reports only
 * whether the HTTP service responded; never claims authentication/balance. */
export async function probeBulk24Gateway(ctx:SmsVaultContext):Promise<{httpStatus:number;responseShape:"json_object"|"json_array"|"other"}>{
 const provider="bulk24_sms_bd";
 const credentials=await openSmsGatewayCredentials(ctx,provider);
 const endpoint=bulk24Endpoint(ctx,credentials);
 const body=new URLSearchParams(bulk24Json(credentials));
 const response=await fetch(new URL("/api/balance",endpoint).href,{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded","Accept":"application/json"},body,redirect:"error",signal:AbortSignal.timeout(10000)});
 let responseShape:"json_object"|"json_array"|"other"="other";
 try{const value:unknown=await response.json();if(Array.isArray(value))responseShape="json_array";else if(value&&typeof value==="object")responseShape="json_object";}catch{/* Unknown body, no raw response retained. */}
 return {httpStatus:response.status,responseShape};
}

/** Retire only a disabled user-created profile. Retain its encrypted historical
 * configuration and audit record; the tombstone prevents id reuse. */
export async function retireCustomSmsGateway(ctx:SmsVaultContext,provider:SmsGatewayProvider,staffId:number){
 if(!isCustomSmsProvider(provider)||!await smsGatewayConfigured(ctx,provider)||await smsGatewayEnabled(ctx,provider))throw new Error("Turn custom gateway OFF before removal");
 const key=smsVaultKey(ctx,provider);
 // Atomically guard against a concurrent enable.
 const guard="EXISTS(SELECT 1 FROM settings WHERE key=? AND value='0') AND NOT EXISTS(SELECT 1 FROM settings WHERE key=?)";
 const result=await ctx.db.batch([
  ctx.db.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','sms-settings',?,? WHERE "+guard).bind(JSON.stringify({action:"custom_gateway_retired",provider,tenant:ctx.tenantId}),staffId,key+":enabled",key+":deleted"),
  ctx.db.prepare("INSERT INTO settings(key,value,updated_at) SELECT ?,'1',datetime('now') WHERE "+guard+" ON CONFLICT(key) DO NOTHING").bind(key+":deleted",key+":enabled",key+":deleted")
 ]);
 if(!result[1]?.meta.changes)throw new Error("Gateway changed or already removed");
}

/** Replay data remains encrypted and tenant/provider/request-bound. Never
 * reveal it via the report loader. The caller enforces TTL, RBAC and claim. */
function smsRetryScope(ctx:SmsVaultContext,provider:SmsGatewayProvider,requestId:string){
 return {provider:"sms-retry:"+provider,branch_id:0,pop_id:null,environment:"retry",account_name:ctx.tenantId+":"+requestId};
}
export async function sealSmsRetry(ctx:SmsVaultContext,provider:SmsGatewayProvider,requestId:string,phone:string,message:string){
 const scope=smsRetryScope(ctx,provider,requestId);
 return encryptMerchant({phone,message},ctx.rootSecret,[scope.provider,scope.branch_id,scope.pop_id,scope.environment,scope.account_name]);
}
export async function openSmsRetry(ctx:SmsVaultContext,provider:SmsGatewayProvider,requestId:string,envelope:SmsVaultEnvelope){
 return decryptMerchant({...smsRetryScope(ctx,provider,requestId),...envelope},ctx.rootSecret);
}
/** Server-only: the saved custom HTTP gateway that points at a JOSLink SMS
 * host, for the ISP's balance and report page. Returns the account and its
 * token for an outgoing call only; callers must never send them to a browser. */
export async function joslinkSmsLink(ctx:SmsVaultContext):Promise<{provider:SmsGatewayProvider;origin:string;account:string;token:string}|null>{
 const {results}=await ctx.db.prepare("SELECT key FROM settings WHERE key GLOB ?").bind(smsVaultPrefix(ctx)+"custom_*").all<{key:string}>();
 for(const {key} of results??[]){
  const provider=key.slice(smsVaultPrefix(ctx).length);
  if(!isCustomSmsProvider(provider)||provider.includes(":"))continue;
  try{
   const c=await openSmsGatewayCredentials(ctx,provider);
   const endpoint=new URL(validateSmsEndpoint(c.approvedEndpoint).href);
   if(endpoint.protocol==="https:"&&endpoint.pathname==="/api/joslink-sms/send"&&/^[a-z0-9-]{2,63}$/.test(c.user||"")&&/^[A-Za-z0-9_-]{43}$/.test(c.apiKey||""))
    return {provider,origin:endpoint.origin,account:c.user,token:c.apiKey};
  }catch{/* unreadable or unrelated profile */}
 }
 return null;
}
