import { allowsLegacySmsInstallation, normalizeSmsBangladeshMobile, isValidSmsMessage, isSmsModuleEnabled, SMS_DISABLED_RESULT, SMS_MODULE_SETTING, SMS_GATEWAY_PRESETS, type SmsGatewayProvider, type SmsResult } from "./sms";
import { encryptMerchant, decryptMerchant } from "./payment-merchant-vault.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";
import { readListPolicyGuard } from "./ui-table.server";

/** Outbound messaging only. MFS receipt listeners never use this vault.
 * The caller must supply the verified installation identity and secret from
 * trusted server bindings, not request data. This API is not an HTTP endpoint.
 * Provider endpoints must be independently approved by deployment configuration.
 */
export type SmsVaultContext={
  db:D1Database;
  tenantId:string;
  rootSecret:string;
  /** Exact HTTPS endpoint, independently provisioned per provider. */
  approvedEndpoints:Readonly<Partial<Record<SmsGatewayProvider,string>>>;
};
type SmsVaultBindingEnv=Parameters<typeof allowsLegacySmsInstallation>[0]&{DB:D1Database;SMS_VAULT_ROOT_KEY?:string;SMS_APPROVED_ENDPOINTS_JSON?:string};
/** One trusted binding parser for interactive and future scheduled callers.
 * This validates configuration shape only, never provider acceptance or send permission.
 */
export function resolveSmsVaultContext(env:SmsVaultBindingEnv):
  {status:"ready";ctx:SmsVaultContext}|{status:"isolated_required"|"vault_unavailable"|"configuration_unavailable"}{
  if(!allowsLegacySmsInstallation(env))return {status:"isolated_required"};
  const db=env.DB,root=env.SMS_VAULT_ROOT_KEY,raw=env.SMS_APPROVED_ENDPOINTS_JSON;
  if(typeof root!=="string"||root.length!==64||!/^[a-f0-9]{64}$/i.test(root))return {status:"vault_unavailable"};
  let parsed:unknown;
  try{parsed=JSON.parse(raw||"{}");}catch{return {status:"configuration_unavailable"};}
  if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))return {status:"configuration_unavailable"};
  const approvedEndpoints:Partial<Record<SmsGatewayProvider,string>>={};
  for(const key of Object.keys(SMS_GATEWAY_PRESETS) as SmsGatewayProvider[]){
    if(!Object.prototype.hasOwnProperty.call(parsed,key))continue;
    const value=(parsed as Record<string,unknown>)[key];
    if(typeof value==="string")approvedEndpoints[key]=value;
  }
  return {status:"ready",ctx:{db,tenantId:"owner_standalone",rootSecret:root,approvedEndpoints:Object.freeze(approvedEndpoints)}};
}
export type SmsGatewayCredentials=Record<string,string>;
type SmsVaultEnvelope={encrypted_credentials:string;encryption_iv:string};
const smsProvider=(p:unknown):p is SmsGatewayProvider=>typeof p==="string"&&Object.prototype.hasOwnProperty.call(SMS_GATEWAY_PRESETS,p);
function smsVaultKey(ctx:SmsVaultContext,provider:SmsGatewayProvider){
  if(typeof ctx.tenantId!=="string"||!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(ctx.tenantId)||!smsProvider(provider)||typeof ctx.rootSecret!=="string"||!/^[a-f0-9]{64}$/i.test(ctx.rootSecret))
    throw new Error("SMS vault context unavailable");
  return "sms_vault:"+ctx.tenantId+":"+provider;
}
function smsVaultScope(ctx:SmsVaultContext,provider:SmsGatewayProvider){
  return {provider:"sms:"+provider,branch_id:0,pop_id:null,environment:"outbound",account_name:ctx.tenantId};
}
function validateSmsCredentials(value:unknown):asserts value is SmsGatewayCredentials{
  if(!value||typeof value!=="object"||Array.isArray(value))throw new Error("Invalid SMS credentials");
  const entries=Object.entries(value);
  if(!entries.length||entries.length>20||entries.some(([k,v])=>!/^([a-zA-Z][a-zA-Z0-9_]{0,39})$/.test(k)||typeof v!=="string"||v.length>2048||/[\u0000-\u001f\u007f]/.test(v)))
    throw new Error("Invalid SMS credentials");
}
function parseSmsVaultEnvelope(value:string):SmsVaultEnvelope{
  const envelope:unknown=JSON.parse(value);
  if(!envelope||typeof envelope!=="object"||!("encrypted_credentials" in envelope)||!("encryption_iv" in envelope)||
    typeof envelope.encrypted_credentials!=="string"||typeof envelope.encryption_iv!=="string")throw new Error("Invalid SMS vault envelope");
  return {encrypted_credentials:envelope.encrypted_credentials,encryption_iv:envelope.encryption_iv};
}
async function readSmsVaultValue(ctx:SmsVaultContext,provider:SmsGatewayProvider,requireEnabled=false):Promise<string|null>{
  const key=smsVaultKey(ctx,provider);
  const statement=requireEnabled
    ?ctx.db.prepare("SELECT value FROM settings WHERE key=? AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value='1')").bind(key,SMS_MODULE_SETTING)
    :ctx.db.prepare("SELECT value FROM settings WHERE key=?").bind(key);
  const row=await statement.first<{value:string}>();
  if(row===null)return null;
  if(!row||typeof row.value!=="string")throw new Error("SMS vault read unavailable");
  return row.value;
}
async function readSmsVaultEnvelope(ctx:SmsVaultContext,provider:SmsGatewayProvider):Promise<SmsVaultEnvelope|null>{
  const value=await readSmsVaultValue(ctx,provider);
  return value===null?null:parseSmsVaultEnvelope(value);
}
async function smsVaultRevision(ctx:SmsVaultContext,provider:SmsGatewayProvider,value:string):Promise<string>{
  // Bind the exact encrypted row (including its save receipt) to tenant and
  // provider. A revision is only an optimistic concurrency marker, not auth.
  const envelope=parseSmsVaultEnvelope(value);
  if(!envelope.encrypted_credentials||!envelope.encryption_iv)throw new Error("Invalid SMS vault envelope");
  const bytes=new TextEncoder().encode(JSON.stringify(["sms-vault-revision-v1",smsVaultKey(ctx,provider),value]));
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),b=>b.toString(16).padStart(2,"0")).join("");
}
function smsVaultPreflightFence(ctx:SmsVaultContext,provider:SmsGatewayProvider){
  const db=ctx.db,tenant=ctx.tenantId,root=ctx.rootSecret;
  const hasEndpoint=()=>!!ctx.approvedEndpoints&&Object.prototype.hasOwnProperty.call(ctx.approvedEndpoints,provider);
  const present=hasEndpoint(),endpoint=ctx.approvedEndpoints?.[provider];
  return ()=>{
    if(ctx.db!==db||ctx.tenantId!==tenant||ctx.rootSecret!==root||hasEndpoint()!==present||ctx.approvedEndpoints?.[provider]!==endpoint)
      throw new Error("SMS vault context changed");
  };
}
/** Dormant server-only replacement preflight. Call only after admin and
 * tenant authorization; no ciphertext or plaintext is returned to callers. */
export async function readSmsGatewayRevision(ctx:SmsVaultContext,provider:SmsGatewayProvider,stillAuthorized:()=>Promise<boolean>):Promise<string|null>{
  const db=ctx.db,assertContext=smsVaultPreflightFence(ctx,provider);
  if(!await isSmsModuleEnabled(db))throw new Error("SMS vault authorization changed");
  assertContext();
  if(!await stillAuthorized())throw new Error("SMS vault authorization changed");
  assertContext();
  const value=await readSmsVaultValue(ctx,provider);
  assertContext();
  const revision=value===null?null:await smsVaultRevision(ctx,provider,value);
  assertContext();
  if(!await stillAuthorized())throw new Error("SMS vault authorization changed");
  assertContext();
  if(!await isSmsModuleEnabled(db))throw new Error("SMS vault authorization changed");
  assertContext();
  return revision;
}
/** Server-only persistence. Caller must enforce admin re-authentication and RBAC.
 * The audit entry and encrypted upsert are atomic. No plaintext in settings or logs.
 * expectedValue is a server-read raw stored value, never a client-provided credential.
 * Default null is create-only; replacement requires the exact trusted prior value.
 */
export async function saveSmsGatewayCredentials(ctx:SmsVaultContext,provider:SmsGatewayProvider,credentials:SmsGatewayCredentials,staffId:number,stillAuthorized:()=>Promise<boolean>,passwordProof:Readonly<{hash:string;salt:string;iterations:number;sessionDigest:string}>,expectedValue:string|null=null){
  if(!Number.isSafeInteger(staffId)||staffId<1)throw new Error("Invalid audit actor");
  if(!passwordProof||typeof passwordProof.hash!=="string"||!passwordProof.hash||typeof passwordProof.salt!=="string"||!passwordProof.salt||!Number.isSafeInteger(passwordProof.iterations)||passwordProof.iterations<1)throw new Error("Invalid SMS password proof");
  if(typeof passwordProof.sessionDigest!=="string"||!/^[a-f0-9]{64}$/.test(passwordProof.sessionDigest))throw new Error("Invalid SMS session proof");
  validateSmsCredentials(credentials);
  const key=smsVaultKey(ctx,provider),scope=smsVaultScope(ctx,provider);
  // Keep the installation and approved endpoint used for validation, encryption
  // and the guarded write identical across asynchronous authorization checks.
  const db=ctx.db,tenant=ctx.tenantId,root=ctx.rootSecret;
  const endpoint=ctx.approvedEndpoints?.[provider];
  const contextCurrent=()=>ctx.db===db&&ctx.tenantId===tenant&&ctx.rootSecret===root&&
    !!ctx.approvedEndpoints&&Object.prototype.hasOwnProperty.call(ctx.approvedEndpoints,provider)&&ctx.approvedEndpoints[provider]===endpoint;
  const assertContext=()=>{if(!contextCurrent())throw new Error("SMS vault context changed");};
  if(provider==="telegram_bot"||provider==="viber")throw new Error("Verified recipient mapping required");
  makeSmsGatewayRequest(ctx,provider,credentials,"","",true);
  assertContext();
  if(!await isSmsModuleEnabled(db))throw new Error("SMS module is disabled");
  assertContext();
  if(!await stillAuthorized())throw new Error("SMS vault authorization changed");
  assertContext();
  const envelope=await encryptMerchant(credentials,root,[scope.provider,scope.branch_id,scope.pop_id,scope.environment,scope.account_name]);
  assertContext();
  if(!await stillAuthorized())throw new Error("SMS vault authorization changed");
  assertContext();
  // Both statements run in a single D1 batch transaction. Authorize the
  // encrypted upsert once, at the write, using the exact prior value,
  // password, active administrator, switch and D1-authoritative session.
  // The subsequent audit is tied to this unique persisted operation rather
  // than re-evaluating time-sensitive authorization at a different instant.
  // Existing readers ignore the non-secret save receipt; legacy envelopes
  // remain readable. Use database time rounded to the end of the second.
  const saveId=crypto.randomUUID();
  const storedValue=JSON.stringify({...envelope,save_id:saveId});
  const guard="EXISTS(SELECT 1 FROM settings WHERE key=? AND value='1') AND ((? IS NULL AND NOT EXISTS(SELECT 1 FROM settings WHERE key=?)) OR EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)) AND EXISTS(SELECT 1 FROM staff_auth a JOIN staff s ON s.id=a.staff_id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE a.staff_id=? AND s.is_active=1 AND s.role IN ('admin','super_admin') AND COALESCE(c.login_enabled,1)=1 AND a.password_hash=? AND a.password_salt=? AND a.iterations=? AND EXISTS(SELECT 1 FROM staff_auth_session_records r WHERE r.tenant_id=? AND r.session_digest=? AND r.staff_id=s.id AND r.revoked_at_ms IS NULL AND r.created_at_ms>COALESCE(c.revoked_after_ms,0) AND r.expires_at_ms>CAST(strftime('%s','now') AS INTEGER)*1000+999))";
  const args=[SMS_MODULE_SETTING,expectedValue,key,key,expectedValue,staffId,passwordProof.hash,passwordProof.salt,passwordProof.iterations,tenant,passwordProof.sessionDigest] as const;
  const results=await db.batch([
    db.prepare(`INSERT INTO settings(key,value,updated_at) SELECT ?,?,datetime('now') WHERE ${guard} ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`).bind(key,storedValue,...args),
    db.prepare("INSERT INTO system_logs(level,category,message,staff_id) SELECT 'info','sms-settings',?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?)").bind(JSON.stringify({action:"gateway_vault_saved",tenant,provider,save_id:saveId}),staffId,key,storedValue)
  ]);
  assertContext();
  // Require both indexed receipts; Array.some on the returned array would
  // silently skip holes and could acknowledge an unconfirmed write or audit.
  if(!Array.isArray(results)||results.length!==2||[0,1].some(index=>
    !Object.prototype.hasOwnProperty.call(results,index)||results[index]?.success!==true||results[index]?.meta?.changes!==1
  ))throw new Error("SMS vault save not confirmed");
}
/** Dormant replacement primitive. Never trust client-supplied ciphertext.
 * The existing atomic save guard still compares the exact server-read value
 * at write time, so a change after revision validation cannot be overwritten.
 * No HTTP route or UI is enabled by this helper. */
export async function replaceSmsGatewayCredentials(ctx:SmsVaultContext,provider:SmsGatewayProvider,credentials:SmsGatewayCredentials,staffId:number,stillAuthorized:()=>Promise<boolean>,passwordProof:Parameters<typeof saveSmsGatewayCredentials>[5],expectedRevision:string){
  if(typeof expectedRevision!=="string"||!/^[a-f0-9]{64}$/.test(expectedRevision)||expectedRevision.length!==64)throw new Error("Invalid SMS vault revision");
  const db=ctx.db,assertContext=smsVaultPreflightFence(ctx,provider);
  if(!await isSmsModuleEnabled(db))throw new Error("SMS vault authorization changed");
  assertContext();
  if(!await stillAuthorized())throw new Error("SMS vault authorization changed");
  assertContext();
  const value=await readSmsVaultValue(ctx,provider);
  assertContext();
  if(value===null||await smsVaultRevision(ctx,provider,value)!==expectedRevision)throw new Error("SMS vault revision changed");
  assertContext();
  await saveSmsGatewayCredentials(ctx,provider,credentials,staffId,stillAuthorized,passwordProof,value);
  assertContext();
}
async function openSmsGatewayCredentials(ctx:SmsVaultContext,provider:SmsGatewayProvider,snapshot?:SmsVaultEnvelope):Promise<SmsGatewayCredentials>{
  const envelope=snapshot??await readSmsVaultEnvelope(ctx,provider);
  if(!envelope)throw new Error("SMS gateway not configured");
  const credentials=await decryptMerchant({...smsVaultScope(ctx,provider),...envelope},ctx.rootSecret);
  validateSmsCredentials(credentials);
  return credentials;
}
/** Presence is separate from local adapter readiness. An unreadable or
 * malformed existing vault must never be presented as an empty slot. */
export async function smsGatewayStorageState(ctx:SmsVaultContext,provider:SmsGatewayProvider):Promise<"absent"|"stored"|"unavailable">{
  try{
    const assertContext=smsVaultPreflightFence(ctx,provider);
    const row=await ctx.db.prepare("SELECT 1 AS present FROM settings WHERE key=?").bind(smsVaultKey(ctx,provider)).first<{present:number}>();
    assertContext();
    return row===null?"absent":row?.present===1?"stored":"unavailable";
  }catch{return "unavailable";}
}

/** Local readiness only: never serialize secrets or claim provider acceptance.
 * Check the existing adapter contract without submitting an external request.
 */
export async function smsGatewayConfigured(ctx:SmsVaultContext,provider:SmsGatewayProvider):Promise<boolean>{
  try{
    if(provider==="telegram_bot"||provider==="viber")return false;
    const assertContext=smsVaultPreflightFence(ctx,provider);
    const value=await readSmsVaultValue(ctx,provider);
    assertContext();
    if(value===null)return false;
    const credentials=await openSmsGatewayCredentials(ctx,provider,parseSmsVaultEnvelope(value));
    assertContext();
    // Use the canonical request builder with empty synthetic payload fields.
    // This checks the approved URL, required fields and header construction;
    // it does not call fetch and never proves external provider acceptance.
    makeSmsGatewayRequest(ctx,provider,credentials,"","");
    const current=await readSmsVaultValue(ctx,provider);
    assertContext();
    // Compare the entire stored revision, including the non-secret save ID.
    return current===value;
  }catch{return false;}
}
function approvedSmsEndpoint(ctx:SmsVaultContext,provider:SmsGatewayProvider):URL{
  const endpoints=ctx.approvedEndpoints;
  if(!endpoints||!Object.prototype.hasOwnProperty.call(endpoints,provider))throw new Error("Unapproved SMS endpoint");
  const raw=endpoints[provider];
  if(typeof raw!=="string"||!raw)throw new Error("Unapproved SMS endpoint");
  // WHATWG URL normalizes whitespace and backslashes. Reject ambiguous
  // approvals rather than silently reinterpret the configured endpoint.
  if(/[\u0000-\u0020\u007f\\]/.test(raw))throw new Error("Invalid SMS endpoint");
  // Require an explicit HTTPS authority, not a URL repaired by the parser.
  // Reject empty userinfo, encoded authority aliases, noncanonical ports,
  // and even empty query/fragment delimiters. Encoded path characters remain valid.
  if(!/^https:\/\/[^/?#@%:]+(?::443)?(?:\/|$)/i.test(raw)||/[?#]/.test(raw))throw new Error("Invalid SMS endpoint");
  const url=new URL(raw);
  if(url.protocol!=="https:"||url.username||url.password||url.hash||url.search||url.port&&url.port!=="443"||
     !url.hostname.includes(".")||url.hostname.endsWith(".")||/^[\d.]+$/.test(url.hostname)||/\.(localhost|local|internal|test|invalid)$/.test(url.hostname))
    throw new Error("Invalid SMS endpoint");
  return url;
}
function requiredSmsField(c:SmsGatewayCredentials,key:string):string{
  const value=c[key];
  if(!value||!value.trim())throw new Error("Missing SMS gateway field");
  return value;
}
function smsBasic(user:string,secret:string){return "Basic "+btoa(user+":"+secret);}
/** Native adapters are candidate contracts until provider acceptance tests pass.
 * Regional/QR/SIM presets intentionally use a tenant-approved normalized HTTPS
 * relay, not guessed proprietary APIs. No automatic failover after uncertain I/O.
 */
function makeSmsGatewayRequest(ctx:SmsVaultContext,provider:SmsGatewayProvider,c:SmsGatewayCredentials,to:string,message:string,strictFields=false){
  const url=approvedSmsEndpoint(ctx,provider);
  const headers=new Headers({"Content-Type":"application/json","Accept":"application/json"});
  let body:string;
  // Save accepts exactly the credentials consumed by the canonical adapter.
  // Existing encrypted records keep their previous read/send compatibility.
  const used=new Set<string>();
  const field=(key:string)=>{
    if(strictFields&&!Object.prototype.hasOwnProperty.call(c,key))throw new Error("Missing SMS gateway field");
    if(strictFields)used.add(key);
    return requiredSmsField(c,key);
  };
  switch(SMS_GATEWAY_PRESETS[provider]){
    case "twilio":
      headers.set("Authorization",smsBasic(field("accountSid"),field("apiKey")));
      headers.set("Content-Type","application/x-www-form-urlencoded");
      body=new URLSearchParams({To:"+"+to,From:field("senderId"),Body:message}).toString();break;
    case "vonage":
      body=JSON.stringify({api_key:field("apiKey"),api_secret:field("apiSecret"),from:field("senderId"),to,text:message});break;
    case "infobip":
      headers.set("Authorization","App "+field("apiKey"));
      body=JSON.stringify({messages:[{from:field("senderId"),destinations:[{to}],text:message}]});break;
    case "meta":
      headers.set("Authorization","Bearer "+field("apiKey"));
      body=JSON.stringify({messaging_product:"whatsapp",to,type:"text",text:{body:message}});break;
    case "telegram":
      // Telegram authenticates via token in its path. Append only to the
      // approved base endpoint; never accept a URL from the credential object.
      if(!/^[0-9]+:[A-Za-z0-9_-]+$/.test(field("apiKey")))throw new Error("Invalid bot token");
      url.pathname=url.pathname.replace(/\/$/,"")+"/bot"+c.apiKey+"/sendMessage";
      body=JSON.stringify({chat_id:field("chatId"),text:message});break;
    case "viber":
      headers.set("X-Viber-Auth-Token",field("apiKey"));
      body=JSON.stringify({receiver:field("receiverId"),type:"text",sender:{name:field("senderId")},text:message});break;
    case "relay":
      headers.set("Authorization","Bearer "+field("apiKey"));
      body=JSON.stringify({provider,to,message,sender:field("senderId")});break;
  }
  if(strictFields&&Object.keys(c).some(key=>!used.has(key)))throw new Error("Unexpected SMS gateway field");
  return {url,init:{method:"POST",headers,body,redirect:"error",signal:AbortSignal.timeout(10_000)} satisfies RequestInit};
}
function validSmsReceiptId(id:unknown):id is string{
  return typeof id==="string"&&id.length>=1&&id.length<=256&&!/[^\x21-\x7e]/.test(id);
}
function smsProviderAccepted(provider:SmsGatewayProvider,value:unknown):boolean{
  if(!value||typeof value!=="object"||Array.isArray(value))return false;
  const v=value as Record<string,unknown>;
  // One outbound recipient: ambiguous/multiple receipts are not proof of acceptance.
  const first=Array.isArray(v.messages)&&v.messages.length===1?v.messages[0]:null;
  switch(SMS_GATEWAY_PRESETS[provider]){
    case "twilio":return validSmsReceiptId(v.sid)&&typeof v.status==="string"&&["accepted","queued","sending","sent"].includes(v.status);
    case "vonage":return Boolean(first&&typeof first==="object"&&first.status==="0"&&validSmsReceiptId(first["message-id"]));
    case "infobip":return Boolean(first&&typeof first==="object"&&validSmsReceiptId(first.messageId)&&first.status&&[1,3,"1","3"].includes(first.status.groupId));
    case "meta":return Boolean(first&&typeof first==="object"&&validSmsReceiptId(first.id));
    case "telegram":return v.ok===true;
    case "viber":return v.status===0&&v.message_token!=null;
    case "relay":return v.accepted===true&&validSmsReceiptId(v.message_id);
  }
}

/** Explicit server-side opt-in to a selected encrypted gateway.
 * Existing sendSms callers retain their legacy contract until securely wired.
 * The trusted caller owns recipient authorization and idempotency.
 */
export async function sendSmsViaVault(ctx:SmsVaultContext,provider:SmsGatewayProvider,phone:string,message:string,notificationId?:string):Promise<SmsResult>{
  // Keep the exact trusted installation and endpoint across asynchronous reads.
  // A changed caller context must not redirect a prepared credential or bypass OFF.
  const endpoints=ctx.approvedEndpoints;
  const hasEndpoint=Boolean(endpoints&&Object.prototype.hasOwnProperty.call(endpoints,provider));
  const endpoint=hasEndpoint?endpoints[provider]:undefined;
  const pinned:SmsVaultContext={db:ctx.db,tenantId:ctx.tenantId,rootSecret:ctx.rootSecret,
    approvedEndpoints:Object.freeze(hasEndpoint?{[provider]:endpoint}:{})};
  const contextCurrent=()=>ctx.db===pinned.db&&ctx.tenantId===pinned.tenantId&&ctx.rootSecret===pinned.rootSecret&&
    Boolean(ctx.approvedEndpoints&&Object.prototype.hasOwnProperty.call(ctx.approvedEndpoints,provider))===hasEndpoint&&
    (!hasEndpoint||ctx.approvedEndpoints[provider]===endpoint);
  const contextChanged={success:false,error:"SMS gateway context changed"};
  if(!await isSmsModuleEnabled(pinned.db))return SMS_DISABLED_RESULT;
  if(!contextCurrent())return contextChanged;
  // Reject malformed input before opening the credential vault or contacting a provider.
  const invalid={success:false,error:"Invalid SMS recipient or message"};
  if(typeof phone!=="string"||/[\u0000-\u001f\u007f]/.test(phone)||!isValidSmsMessage(message))return invalid;
  // Validate every supplied request identity before touching the vault. Only
  // adapters with the existing idempotency contract forward the header.
  if(notificationId!==undefined&&(typeof notificationId!=="string"||!/^[a-zA-Z0-9._:-]{1,128}$/.test(notificationId)))
    return {success:false,error:"Invalid notification identity"};
  const raw=phone.trim();
  if(!/^(?:\+[1-9]\d{7,14}|[1-9]\d{7,14}|01[3-9]\d{8})$/.test(raw))return invalid;
  let to=raw.startsWith("+")?raw.slice(1):raw;
  if(/^01[3-9]\d{8}$/.test(to))to="88"+to;
  try{
    if(provider==="telegram_bot"||provider==="viber")return {success:false,error:"Verified recipient mapping required"};
    const value=await readSmsVaultValue(pinned,provider);
    if(!contextCurrent())return contextChanged;
    if(value===null)throw new Error("SMS gateway not configured");
    const credentials=await openSmsGatewayCredentials(pinned,provider,parseSmsVaultEnvelope(value));
    if(!contextCurrent())return contextChanged;
    const request=makeSmsGatewayRequest(pinned,provider,credentials,to,message);
    if(notificationId!==undefined && (provider==="android_sim_gateway"||provider==="whatsapp_qr_api")){
      request.init.headers.set("Idempotency-Key",notificationId);
    }
    // The final database snapshot must fence BOTH the persisted switch and
    // the entire original vault row (including its save receipt). Otherwise
    // rotation/removal during a subsequent switch read can use retired data.
    // No await after a successful final fence until provider I/O begins.
    if(!await isSmsModuleEnabled(pinned.db))return SMS_DISABLED_RESULT;
    if(!contextCurrent())return contextChanged;
    const current=await readSmsVaultValue(pinned,provider,true);
    if(!contextCurrent())return contextChanged;
    if(current===null){
      // Classify an OFF denial only. This branch never reaches fetch.
      const enabled=await isSmsModuleEnabled(pinned.db);
      if(!contextCurrent())return contextChanged;
      if(!enabled)return SMS_DISABLED_RESULT;
    }
    if(current!==value)return {success:false,error:"SMS gateway credentials changed"};
    const response=await fetch(request.url.href,request.init);
    if(!response.ok)return {success:false,error:"Gateway HTTP "+response.status};
    const data:unknown=await response.json();
    return smsProviderAccepted(provider,data)?{success:true}:{success:false,error:"Gateway acceptance unconfirmed"};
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
  // Keep the credential read, decryption and audit in the same authorized
  // installation. Endpoint configuration is not needed for a reveal.
  const pinned:SmsVaultContext={db:ctx.db,tenantId:ctx.tenantId,rootSecret:ctx.rootSecret,approvedEndpoints:{}};
  const requireCurrent=()=>{
    if(ctx.db!==pinned.db||ctx.tenantId!==pinned.tenantId||ctx.rootSecret!==pinned.rootSecret)
      throw new Error("SMS vault context changed");
  };
  const value=await readSmsVaultValue(pinned,provider);
  requireCurrent();
  if(value===null)throw new Error("SMS gateway not configured");
  const credentials=await openSmsGatewayCredentials(pinned,provider,parseSmsVaultEnvelope(value));
  requireCurrent();
  const audit=await pinned.db.prepare("INSERT INTO system_logs(level,category,message,staff_id) VALUES('info','sms-settings',?,?)")
    .bind(JSON.stringify({action:"gateway_vault_revealed",tenant:pinned.tenantId,provider}),staffId).run();
  requireCurrent();
  if(audit?.success!==true||audit.meta?.changes!==1)throw new Error("SMS reveal audit unavailable");
  // Compare the entire persisted revision, including its save receipt.
  // An audit of an earlier row cannot authorize disclosure of a new revision.
  const current=await readSmsVaultValue(pinned,provider);
  requireCurrent();
  if(current!==value)throw new Error("SMS gateway credentials changed");
  return credentials;
}

// Held storage is a development primitive, NOT a queued delivery. No HTTP or
// cron caller is connected. Future admission must pass trusted current RBAC,
// branch/POP, list permission and recipient review, and the consumer must
// independently reauthorize at execution, including revocation and consent.
// Never manufacture a staff session or store a session token for background use.
// Match the existing staff account control semantics at admission, review and
// CAS: disabled login or revocation at/after authorization denies the item.
// Missing account-control or notification-consent schema fails closed. Re-enabling
// login does not override an existing revocation timestamp. Custom scheduled SMS
// requires an explicit current opt-in in the canonical customer consent table;
// The canonical customer Branch/POP predicate also runs inside each SQL
// read/write, using the current database staff role (never caller role claims).
// Enforce the same two base permissions as the existing individual/bulk
// SMS endpoint in every SQL admission/read/transition. List-specific
// message grants and the final provider-time recheck are still required.
type HeldSmsEnv=Parameters<typeof allowsLegacySmsInstallation>[0]&{DB:D1Database;SMS_VAULT_ROOT_KEY?:string;SMS_VAULT_LIVE_ENABLED?:string};
// Bind every dormant operation to its original isolated installation. An async
// authorization callback, lookup or receipt must not redirect work to another DB
// or make a changed vault/tenant policy appear to authorize the original row.
function heldSmsBindingCurrent(env:HeldSmsEnv,db:D1Database,root:string|undefined):boolean{
  return allowsLegacySmsInstallation(env)&&env.DB===db&&env.SMS_VAULT_ROOT_KEY===root;
}
// SQL mirror of currentStaffPermissions/hasPermission for an atomic guard.
// A callback alone cannot close the race with a role assignment, role
// disable or staff-specific override change. Require the current role
// lifecycle schema: this dormant path must not fall back to legacy grants.
function scheduledSmsPermissionSql(keySql:string):string{
  return `EXISTS(SELECT 1 FROM permissions perm WHERE perm.permission_key IN (${keySql},'*') AND (
    EXISTS(SELECT 1 FROM hrm_staff_permission_overrides ov WHERE ov.staff_id=s.id AND ov.permission_id=perm.id AND ov.allowed=1)
    OR (NOT EXISTS(SELECT 1 FROM hrm_staff_permission_overrides ov WHERE ov.staff_id=s.id AND ov.permission_id=perm.id)
      AND EXISTS(SELECT 1 FROM staff_role_assignments sa JOIN roles r ON r.id=sa.role_id AND r.is_active=1
        JOIN role_permissions rp ON rp.role_id=r.id AND rp.permission_id=perm.id AND rp.allowed=1
        WHERE sa.staff_id=s.id))))`;
}
const SCHEDULED_SMS_BASE_PERMISSION_SQL = ["customers.view","billing.create_invoice"].map(key=>scheduledSmsPermissionSql("'"+key+"'")).join(" AND ");
export const SCHEDULED_SMS_ACTOR_PERMISSION_SQL = `(s.role IN ('admin','super_admin') OR (${SCHEDULED_SMS_BASE_PERMISSION_SQL}))`;
// A Bulk receipt reserves its child IDs even before individual audit rows exist.
// Use the same persisted, case-insensitive child namespace at each dormant
// scheduling boundary. The SQL operand is one of three internal constants.
function scheduledSmsUnreservedChildSql(requestIdSql:"?"|"q.request_id"|"scheduled_custom_sms.request_id"):string{
  return `NOT EXISTS(SELECT 1 FROM system_logs reserved,
    json_each(CASE WHEN json_valid(reserved.message) THEN reserved.message ELSE '{}' END,'$.child_request_ids') child
    WHERE reserved.category='sms-bulk' AND lower(child.value)=${requestIdSql})`;
}
type HeldSmsInput={
  requestId:string;customerId:number;staffId:number;dueAtMs:number;
  phone:string;storedPhone:string;message:string;provider?:SmsGatewayProvider;
};
export async function stageHeldCustomSms(env:HeldSmsEnv,input:HeldSmsInput,stillAuthorized:()=>Promise<boolean>):Promise<"held"|"conflict"|"unavailable">{
  const tenant="owner_standalone",now=Date.now(),root=env.SMS_VAULT_ROOT_KEY,db=env.DB;
  if(!allowsLegacySmsInstallation(env)||typeof root!=="string"||!/^[a-f0-9]{64}$/i.test(root)||root.length!==64)return "unavailable";
  const {requestId,customerId,staffId,dueAtMs,phone,storedPhone,message,provider}=input;
  if(typeof requestId!=="string"||requestId.length!==36||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(requestId)||
    !Number.isSafeInteger(customerId)||customerId<1||!Number.isSafeInteger(staffId)||staffId<1||
    !Number.isSafeInteger(dueAtMs)||dueAtMs-now<60000||dueAtMs-now>90*86400000||
    typeof phone!=="string"||normalizeSmsBangladeshMobile(phone)!==phone||
    typeof storedPhone!=="string"||normalizeSmsBangladeshMobile(storedPhone)!==phone||
    !isValidSmsMessage(message)||(provider!==undefined&&!smsProvider(provider)))return "conflict";
  try{
    // The trusted list authorization must be evaluated against the same policy
    // that is still published when the held row is written.
    const listPolicy=await readListPolicyGuard(db);
    if(!await isSmsModuleEnabled(db)||!heldSmsBindingCurrent(env,db,root)||(await stillAuthorized())!==true||!heldSmsBindingCurrent(env,db,root))return "unavailable";
    // Resolve list grants from current database identity, not the caller.
    // Bind both role and grant keys into the same insert as the policy snapshot.
    const actor=await db.prepare("SELECT role FROM staff WHERE id=?").bind(staffId).first<{role:string}>();
    if(!heldSmsBindingCurrent(env,db,root))return "unavailable";
    if(!actor||typeof actor.role!=="string"||!actor.role.trim())return "conflict";
    const listGrants=await currentScheduledSmsListGrants(db,{staff_id:staffId,staff_role:actor.role});
    if(!heldSmsBindingCurrent(env,db,root))return "unavailable";
    if(listGrants===null)return "conflict";
    // Domain-separate from gateway credentials. Authenticate immutable row
    // metadata with the existing AES-256-GCM/HKDF codec; no plaintext in logs.
    const scope=["sms:scheduled_payload",0,null,"held",JSON.stringify([tenant,requestId,customerId,staffId,dueAtMs,now])];
    const envelope=await encryptMerchant({phone,message,provider:provider??""},root,scope);
    if(!heldSmsBindingCurrent(env,db,root)||(await stillAuthorized())!==true||!heldSmsBindingCurrent(env,db,root)||dueAtMs-Date.now()<60000)return "unavailable";
    const receipt=await db.prepare(`INSERT INTO scheduled_custom_sms
      (tenant_id,request_id,customer_id,staff_id,due_at_ms,authorized_at_ms,encrypted_credentials,encryption_iv,status)
      SELECT ?,?,c.id,?,?,?, ?,?,'held' FROM customers c
      WHERE c.id=? AND c.archived_at IS NULL AND COALESCE(NULLIF(c.phone,''),c.mobile_number,'')=?
      AND EXISTS(SELECT 1 FROM customer_notification_consent consent WHERE consent.customer_id=c.id AND consent.sms_opt_in=1)
      AND EXISTS(SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id
        WHERE s.id=? AND s.role=? AND s.is_active=1 AND COALESCE(a.login_enabled,1)=1 AND COALESCE(a.revoked_after_ms,0)<?
        AND ${SCHEDULED_SMS_ACTOR_PERMISSION_SQL}
        AND (s.role IN ('admin','super_admin') OR ${STAFF_CUSTOMER_SCOPE_SQL})
        ${listGrants.map(()=>`AND (s.role IN ('admin','super_admin') OR ${scheduledSmsPermissionSql("?")})`).join(" ")})
      AND EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1')
      AND NOT EXISTS(SELECT 1 FROM scheduled_custom_sms WHERE tenant_id=? AND request_id=? COLLATE NOCASE)
      AND NOT EXISTS(SELECT 1 FROM system_logs WHERE category IN ('sms','sms-bulk')
        AND lower(json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.request_id'))=?)
      AND ${scheduledSmsUnreservedChildSql("?")}
      AND (SELECT COUNT(*) FROM scheduled_custom_sms WHERE tenant_id=? AND staff_id=? AND authorized_at_ms>=?)<30
      AND (SELECT COUNT(*) FROM scheduled_custom_sms WHERE tenant_id=? AND status IN ('held','queued','sending'))<500
      AND (${listPolicy.condition})`)
      .bind(tenant,requestId,staffId,dueAtMs,now,envelope.encrypted_credentials,envelope.encryption_iv,customerId,storedPhone,staffId,actor.role,now,staffId,...listGrants,tenant,requestId,requestId,requestId,tenant,staffId,now-60000,tenant,...listPolicy.values).run();
    if(!heldSmsBindingCurrent(env,db,root)||receipt?.success!==true||!Number.isInteger(receipt.meta?.changes)||![0,1].includes(receipt.meta.changes))return "unavailable";
    return receipt.meta.changes===1?"held":"conflict";
  }catch{return "unavailable";}
}

// Dormant worker-side review only. Never sends or claims a delivery. The
// caller must resolve current actor/list/branch/POP permissions and consent
// from trusted server state; this is not an HTTP/session impersonation API.
type HeldSmsRow=SmsVaultEnvelope&{tenant_id:string;request_id:string;customer_id:number;staff_id:number;due_at_ms:number;authorized_at_ms:number;stored_phone:string;staff_role:string;status:string};
type HeldSmsReview=Readonly<{requestId:string;customerId:number;staffId:number;dueAtMs:number;authorizedAtMs:number;phone:string;message:string;provider?:SmsGatewayProvider}>;
function matchesHeldSmsSnapshot(row:HeldSmsRow,expected:HeldSmsRow):boolean{
  return row.tenant_id===expected.tenant_id&&row.request_id===expected.request_id&&
    row.customer_id===expected.customer_id&&row.staff_id===expected.staff_id&&row.due_at_ms===expected.due_at_ms&&
    row.authorized_at_ms===expected.authorized_at_ms&&row.encrypted_credentials===expected.encrypted_credentials&&
    row.encryption_iv===expected.encryption_iv&&row.stored_phone===expected.stored_phone&&row.staff_role===expected.staff_role;
}
// Resolve the published individual-message grant with the canonical staff and
// list helpers. The surrounding read checks the actor's active account,
// customer scope, consent and switch. No session impersonation or caller-
// supplied grants: these keys are read from the current published layouts.
async function currentScheduledSmsListGrants(db:D1Database,row:Pick<HeldSmsRow,"staff_id"|"staff_role">):Promise<string[]|null>{
  const {currentStaffPermissions,hasPermission}=await import("./auth.server");
  const {readListLayout,listActionGranted,listFieldsGranted}=await import("./list-layout.server");
  const {columnNames}=await import("./list-layout");
  const {mergeTable,tableSettings}=await import("./ui-table.server");
  const actor={staffId:row.staff_id,role:row.staff_role,name:"",email:"",permissions:await currentStaffPermissions(db,row.staff_id,row.staff_role)};
  if(!hasPermission(actor,"customers.view")||!hasPermission(actor,"billing.create_invoice"))return null;
  const keys=new Set<string>();
  for(const list of ["clients","billing"] as const){
    const layout=await mergeTable(db,list,await readListLayout(db,list),await tableSettings(db,list));
    if(!listActionGranted(actor,layout,"message")||!listFieldsGranted(actor,list,layout,["Mobile Number"]))return null;
    // The interactive composer masks unreadable contacts via listForStaff.
    // Carry the same published field grants into every scheduled SQL fence.
    const items=layout.items.filter(item=>item.id==="message"||
      (item.place==="column"&&columnNames[list][Number(item.id.slice(1))]==="Mobile Number"));
    for(const item of items)for(const key of [item.permission,item.resourcePermission]){
      if(key===undefined||key==="")continue;
      if(typeof key!=="string"||!/^[a-zA-Z0-9._-]{1,100}$/.test(key)||key.length>100)return null;
      keys.add(key);
    }
  }
  return [...keys];
}
async function readDueHeldCustomSms(env:HeldSmsEnv,requestId:string,stillAuthorized:(review:HeldSmsReview)=>Promise<boolean>,expectedStatus:"held"|"queued"|"sending"="held",expectedReservation?:{row:HeldSmsRow;reservedAtMs:number},gatewayFence?:{key:string;value:string}):Promise<{row:HeldSmsRow;review:HeldSmsReview;listPolicy:Awaited<ReturnType<typeof readListPolicyGuard>>;listGrants:readonly string[]}|null>{
  const tenant="owner_standalone",root=env.SMS_VAULT_ROOT_KEY,db=env.DB;
  if(!allowsLegacySmsInstallation(env)||typeof root!=="string"||root.length!==64||!/^[a-f0-9]{64}$/i.test(root)||
    typeof requestId!=="string"||requestId.length!==36||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(requestId))return null;
  if((expectedStatus==="sending")!==Boolean(expectedReservation)||gatewayFence&&!expectedReservation)return null;
  const readCurrent=async(listPolicy:Awaited<ReturnType<typeof readListPolicyGuard>>,listGrants:readonly string[]=[])=>{
    if(!heldSmsBindingCurrent(env,db,root))return null;
    const receipt=await db.prepare(`SELECT q.*,s.role AS staff_role,COALESCE(NULLIF(c.phone,''),c.mobile_number,'') AS stored_phone
      FROM scheduled_custom_sms q JOIN customers c ON c.id=q.customer_id JOIN staff s ON s.id=q.staff_id
      LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id
      WHERE q.tenant_id=? AND q.request_id=? AND q.status=? AND q.due_at_ms<=?
      -- Receipt evidence is terminal for admission as well as dispatch.
      AND q.provider_receipt_fingerprint IS NULL
      ${expectedReservation?"AND q.reserved_at_ms=?":"AND q.reserved_at_ms IS NULL"}
      ${gatewayFence?"AND EXISTS(SELECT 1 FROM settings gateway WHERE gateway.key=? AND gateway.value=?)":""}
      -- Legacy/imported case aliases must not authorize a second reservation.
      AND NOT EXISTS(SELECT 1 FROM scheduled_custom_sms other WHERE other.tenant_id=q.tenant_id AND other.request_id=q.request_id COLLATE NOCASE AND other.request_id<>q.request_id)
      AND c.archived_at IS NULL AND s.is_active=1
      AND EXISTS(SELECT 1 FROM customer_notification_consent consent WHERE consent.customer_id=c.id AND consent.sms_opt_in=1)
      AND COALESCE(a.login_enabled,1)=1 AND COALESCE(a.revoked_after_ms,0)<q.authorized_at_ms
      AND ${SCHEDULED_SMS_ACTOR_PERMISSION_SQL}
      AND (s.role IN ('admin','super_admin') OR ${STAFF_CUSTOMER_SCOPE_SQL.replace("scoped_staff.staff_id=?", "scoped_staff.staff_id=q.staff_id")})
      AND EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1')
      AND NOT EXISTS(SELECT 1 FROM system_logs WHERE category IN ('sms','sms-bulk')
        AND lower(json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.request_id'))=q.request_id)
      AND ${scheduledSmsUnreservedChildSql("q.request_id")}
      ${listGrants.map(()=>`AND (s.role IN ('admin','super_admin') OR ${scheduledSmsPermissionSql("?")})`).join(" ")}
      AND (${listPolicy.condition}) LIMIT 2`)
      .bind(tenant,requestId,expectedStatus,Date.now(),...(expectedReservation?[expectedReservation.reservedAtMs]:[]),...(gatewayFence?[gatewayFence.key,gatewayFence.value]:[]),...listGrants,...listPolicy.values).all<HeldSmsRow>();
    if(!heldSmsBindingCurrent(env,db,root)||receipt?.success!==true||!Array.isArray(receipt.results)||receipt.results.length!==1)return null;
    return receipt.results[0]??null;
  };
  try{
    const listPolicy=await readListPolicyGuard(db);
    const row=await readCurrent(listPolicy);
    if(!row||(expectedReservation&&!matchesHeldSmsSnapshot(row,expectedReservation.row))||row.tenant_id!==tenant||row.request_id!==requestId||row.status!==expectedStatus||
      !Number.isSafeInteger(row.customer_id)||row.customer_id<1||!Number.isSafeInteger(row.staff_id)||row.staff_id<1||
      typeof row.staff_role!=="string"||!row.staff_role.trim()||
      !Number.isSafeInteger(row.authorized_at_ms)||row.authorized_at_ms<1||!Number.isSafeInteger(row.due_at_ms)||
      row.due_at_ms-row.authorized_at_ms<60000||row.due_at_ms-row.authorized_at_ms>90*86400000||row.due_at_ms>Date.now()||
      typeof row.encrypted_credentials!=="string"||typeof row.encryption_iv!=="string")return null;
    const payload=await decryptMerchant({provider:"sms:scheduled_payload",branch_id:0,pop_id:null,environment:"held",
      account_name:JSON.stringify([tenant,requestId,row.customer_id,row.staff_id,row.due_at_ms,row.authorized_at_ms]),
      encrypted_credentials:row.encrypted_credentials,encryption_iv:row.encryption_iv},root);
    if(!payload||Object.keys(payload).length!==3||typeof payload.phone!=="string"||
      normalizeSmsBangladeshMobile(payload.phone)!==payload.phone||normalizeSmsBangladeshMobile(row.stored_phone)!==payload.phone||
      !isValidSmsMessage(payload.message)||(payload.provider!==""&&!smsProvider(payload.provider)))return null;
    const review:HeldSmsReview=Object.freeze({requestId,customerId:row.customer_id,staffId:row.staff_id,
      dueAtMs:row.due_at_ms,authorizedAtMs:row.authorized_at_ms,phone:payload.phone,message:payload.message,
      ...(smsProvider(payload.provider)?{provider:payload.provider}:{})});
    if(!heldSmsBindingCurrent(env,db,root))return null;
    const listGrants=await currentScheduledSmsListGrants(db,row);
    if(listGrants===null||!heldSmsBindingCurrent(env,db,root)||(await stillAuthorized(review))!==true||!heldSmsBindingCurrent(env,db,root))return null;
    // A change during decryption or permission lookup invalidates the review.
    // Compare the exact persisted envelope, metadata, current contact and role.
    // A role transition invalidates a permission review even if Branch/POP scope still permits access.
    const fresh=await readCurrent(listPolicy,listGrants);
    if(!fresh||fresh.status!==row.status||!matchesHeldSmsSnapshot(fresh,row)||
      !heldSmsBindingCurrent(env,db,root))return null;
    // The review is not a send permit. A later consumer must atomically claim
    // and reauthorize again before any provider I/O; never serialize this payload.
    return {row,review,listPolicy,listGrants};
  }catch{return null;}
}

export async function reviewDueHeldCustomSms(env:HeldSmsEnv,requestId:string,stillAuthorized:(review:HeldSmsReview)=>Promise<boolean>):Promise<HeldSmsReview|null>{
  return (await readDueHeldCustomSms(env,requestId,stillAuthorized))?.review??null;
}

/** Dormant, one-shot admission of a reviewed due item into the local queue.
 * This does not authorize provider I/O. No HTTP route or cron calls it.
 * A later consumer must enforce current permission, consent, deduplication
 * and a separate atomic queued-to-sending transition. Never replay an
 * ambiguous receipt or infer delivery from the queued state.
 */
async function transitionDueCustomSms(env:HeldSmsEnv,requestId:string,stillAuthorized:(review:HeldSmsReview)=>Promise<boolean>,from:"held"|"queued",captureReservation?:(row:HeldSmsRow,review:HeldSmsReview,reservedAtMs:number)=>void):Promise<"changed"|"not_eligible"|"unknown">{
  const to=from==="held"?"queued":"sending";
  const root=env.SMS_VAULT_ROOT_KEY;
  const db=env.DB;
  // Reuse the final dispatcher’s canonical list-grant resolver before
  // admission/reservation, not only immediately before provider I/O.
  const candidate=await readDueHeldCustomSms(env,requestId,stillAuthorized,from);
  if(!candidate)return "not_eligible";
  const {row,listPolicy,listGrants}=candidate;
  if(!heldSmsBindingCurrent(env,db,root))return "not_eligible";
  try{
    // Exact compare-and-set; match the reviewed ciphertext, metadata and
    // contact, require the current switch and active staff/customer, and
    // refuse any already-recorded immediate/bulk request with this ID.
    const reservedAtMs=from==="queued"?Date.now():null;
    const result=await db.prepare(`UPDATE scheduled_custom_sms SET status=?,reserved_at_ms=?
      WHERE tenant_id=? AND request_id=? AND status=? AND reserved_at_ms IS NULL
      AND provider_receipt_fingerprint IS NULL
      AND NOT EXISTS(SELECT 1 FROM scheduled_custom_sms other WHERE other.tenant_id=scheduled_custom_sms.tenant_id AND other.request_id=scheduled_custom_sms.request_id COLLATE NOCASE AND other.request_id<>scheduled_custom_sms.request_id)
      AND customer_id=? AND staff_id=? AND due_at_ms=? AND authorized_at_ms=?
      AND encrypted_credentials=? AND encryption_iv=? AND due_at_ms<=?
      AND EXISTS(SELECT 1 FROM customers c JOIN staff scope_actor ON scope_actor.id=scheduled_custom_sms.staff_id
        WHERE c.id=scheduled_custom_sms.customer_id AND c.archived_at IS NULL
        AND COALESCE(NULLIF(c.phone,''),c.mobile_number,'')=?
        AND (scope_actor.role IN ('admin','super_admin') OR ${STAFF_CUSTOMER_SCOPE_SQL}))
      AND EXISTS(SELECT 1 FROM customer_notification_consent consent WHERE consent.customer_id=scheduled_custom_sms.customer_id AND consent.sms_opt_in=1)
      AND EXISTS(SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls a ON a.staff_id=s.id
        WHERE s.id=scheduled_custom_sms.staff_id AND s.is_active=1 AND s.role=?
        AND ${SCHEDULED_SMS_ACTOR_PERMISSION_SQL}
        ${listGrants.map(()=>`AND (s.role IN ('admin','super_admin') OR ${scheduledSmsPermissionSql("?")})`).join(" ")}
        AND COALESCE(a.login_enabled,1)=1 AND COALESCE(a.revoked_after_ms,0)<scheduled_custom_sms.authorized_at_ms)
      AND EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1')
      AND NOT EXISTS(SELECT 1 FROM system_logs WHERE category IN ('sms','sms-bulk')
        AND lower(json_extract(CASE WHEN json_valid(message) THEN message ELSE '{}' END,'$.request_id'))=?)
      AND ${scheduledSmsUnreservedChildSql("scheduled_custom_sms.request_id")}
      AND (${listPolicy.condition})`)
      .bind(to,reservedAtMs,row.tenant_id,row.request_id,from,row.customer_id,row.staff_id,row.due_at_ms,row.authorized_at_ms,
        row.encrypted_credentials,row.encryption_iv,Date.now(),row.stored_phone,row.staff_id,row.staff_role,...listGrants,row.request_id,...listPolicy.values).run();
    if(!heldSmsBindingCurrent(env,db,root)||result?.success!==true||!Number.isInteger(result.meta?.changes)||![0,1].includes(result.meta.changes))return "unknown";
    if(result.meta.changes!==1)return "not_eligible";
    if(reservedAtMs!==null&&captureReservation)captureReservation(row,candidate.review,reservedAtMs);
    return "changed";
  }catch{return "unknown";}
}

export async function queueDueHeldCustomSms(env:HeldSmsEnv,requestId:string,stillAuthorized:(review:HeldSmsReview)=>Promise<boolean>):Promise<"queued"|"not_eligible"|"unknown">{
  const result=await transitionDueCustomSms(env,requestId,stillAuthorized,"held");
  return result==="changed"?"queued":result;
}

/** Dormant one-shot reservation for a previously queued item. Re-decrypts
 * and re-reviews the current row, never returns its plaintext, never sends.
 * "reserved" only describes the persisted sending state, NOT permission to
 * call a provider. An uncertain reservation must not be retried or reset to
 * queued automatically. The integrated worker still needs trusted permission,
 * consent, cross-mode deduplication and terminal reconciliation before use.
 */
export async function reserveQueuedCustomSms(env:HeldSmsEnv,requestId:string,stillAuthorized:(review:HeldSmsReview)=>Promise<boolean>):Promise<"reserved"|"not_eligible"|"unknown">{
  const result=await transitionDueCustomSms(env,requestId,stillAuthorized,"queued");
  return result==="changed"?"reserved":result;
}

/** In-memory receipt ownership for a future trusted dispatcher. No HTTP/cron
 * caller is connected. A confirmed reservation is required to obtain a claim;
 * an uncertain reservation has no claim. A claim is never a send permit.
 * Do not persist, serialize or reconstruct it on restart.
 */
type ReservedSmsClaim=Readonly<{requestId:string}>;
// Share the restart-recovery boundary with the read-only preflight. Expired
// or future-dated reservations cannot start new provider work, even before
// the next recovery sweep. Late receipt reconciliation remains independent.
const SCHEDULED_SMS_RESERVATION_MAX_AGE_MS=24*60*60*1000;
function isCurrentSmsReservation(reservedAtMs:number):boolean{
  const now=Date.now();
  return Number.isSafeInteger(reservedAtMs)&&reservedAtMs>0&&reservedAtMs<=now&&now-reservedAtMs<SCHEDULED_SMS_RESERVATION_MAX_AGE_MS;
}
const reservedSmsClaims=new WeakMap<ReservedSmsClaim,{db:D1Database;root:string|undefined;row:HeldSmsRow;provider:SmsGatewayProvider|undefined;reservedAtMs:number}>();
export async function reserveQueuedCustomSmsForWorker(env:HeldSmsEnv,requestId:string,stillAuthorized:(review:HeldSmsReview)=>Promise<boolean>):Promise<
  {status:"reserved";claim:ReservedSmsClaim}|{status:"not_eligible"|"unknown"}
>{
  const db=env.DB,root=env.SMS_VAULT_ROOT_KEY;
  let claim:ReservedSmsClaim|undefined;
  const result=await transitionDueCustomSms(env,requestId,stillAuthorized,"queued",(row,review,reservedAtMs)=>{
    claim=Object.freeze({requestId:row.request_id});
    reservedSmsClaims.set(claim,{db,root,row,provider:review.provider,reservedAtMs});
  });
  if(result==="changed"&&claim)return {status:"reserved",claim};
  return {status:result==="changed"?"unknown":result};
}

/** Dormant read-only preflight for an owned reservation. Reuse the due review
 * and require its exact ciphertext, actor/contact, reservation timestamp and
 * current consent, switch, list policy, permissions and deduplication.
 * The caller must supply trusted authorization, not request input. The result
 * is a point-in-time observation, NOT a send permit; no provider I/O, receipt
 * consumption or queue transition occurs here. Never cache the result.
 */
export async function reviewReservedCustomSmsForWorker(env:HeldSmsEnv,claim:ReservedSmsClaim,stillAuthorized:(review:HeldSmsReview)=>Promise<boolean>):Promise<boolean>{
  const owned=reservedSmsClaims.get(claim);
  if(!owned||!heldSmsBindingCurrent(env,owned.db,owned.root)||!isCurrentSmsReservation(owned.reservedAtMs))return false;
  const candidate=await readDueHeldCustomSms(env,owned.row.request_id,async review=>{
    if(reservedSmsClaims.get(claim)!==owned||review.provider!==owned.provider||!isCurrentSmsReservation(owned.reservedAtMs))return false;
    return (await stillAuthorized(review))===true;
  },"sending",owned);
  return candidate!==null&&reservedSmsClaims.get(claim)===owned&&heldSmsBindingCurrent(env,owned.db,owned.root)&&isCurrentSmsReservation(owned.reservedAtMs);
}

// Single in-process dispatcher ownership. The persisted reservation remains
// one-shot across workers/restarts; an ambiguous result is never requeued.
const dispatchingSmsClaims=new WeakSet<ReservedSmsClaim>();
/** Dormant server-only integration of the owned reservation with the canonical
 * encrypted gateway adapter and receipt reconciler. No HTTP or cron caller.
 * Only a trusted execution-time authorization callback and server-configured
 * context are allowed. Require the same explicit deployment opt-in as the
 * interactive encrypted gateway; no legacy fallback or implicit activation.
 * The last SQL read checks the exact vault value together with recipient,
 * permission, consent and switch. No await between its final local fence and
 * fetch. A remote provider cannot participate in that database transaction:
 * a concurrent revocation after the last read or in flight cannot recall I/O.
 * Every outcome consumes the claim, including an ambiguous HTTP response.
 */
export async function dispatchReservedCustomSmsForWorker(env:HeldSmsEnv,claim:ReservedSmsClaim,ctx:SmsVaultContext,stillAuthorized:(review:HeldSmsReview)=>Promise<boolean>):Promise<
  "accepted"|"unknown_recorded"|"not_eligible"|"unknown"
>{
  const owned=reservedSmsClaims.get(claim);
  if(env.SMS_VAULT_LIVE_ENABLED!=="1"||!owned||dispatchingSmsClaims.has(claim)||!heldSmsBindingCurrent(env,owned.db,owned.root)||
    ctx.db!==owned.db||ctx.tenantId!==owned.row.tenant_id||ctx.rootSecret!==owned.root)return "not_eligible";
  dispatchingSmsClaims.add(claim);
  let receipt:{provider:unknown;httpOk:unknown;body:unknown}|null=null;
  try{
    const provider=owned.provider;
    if(provider!==undefined&&provider!=="telegram_bot"&&provider!=="viber"&&isCurrentSmsReservation(owned.reservedAtMs)){
      // Match the canonical interactive adapter: an inherited property is
      // not an explicitly approved endpoint. Pin both ownership and value.
      const endpoints=ctx.approvedEndpoints;
      const hasEndpoint=Boolean(endpoints&&Object.prototype.hasOwnProperty.call(endpoints,provider));
      const endpoint=hasEndpoint?endpoints![provider]:undefined;
      const pinned:SmsVaultContext={db:owned.db,tenantId:owned.row.tenant_id,rootSecret:ctx.rootSecret,approvedEndpoints:Object.freeze(hasEndpoint?{[provider]:endpoint}:{})};
      const localFence=()=>env.SMS_VAULT_LIVE_ENABLED==="1"&&reservedSmsClaims.get(claim)===owned&&heldSmsBindingCurrent(env,owned.db,owned.root)&&
        ctx.db===pinned.db&&ctx.tenantId===pinned.tenantId&&ctx.rootSecret===pinned.rootSecret&&hasEndpoint&&
        Boolean(ctx.approvedEndpoints&&Object.prototype.hasOwnProperty.call(ctx.approvedEndpoints,provider))&&
        ctx.approvedEndpoints?.[provider]===endpoint&&isCurrentSmsReservation(owned.reservedAtMs);
      const authorize=async(review:HeldSmsReview)=>localFence()&&review.provider===provider&&(await stillAuthorized(review))===true&&localFence();
      const candidate=localFence()?await readDueHeldCustomSms(env,owned.row.request_id,authorize,"sending",owned):null;
      if(candidate&&localFence()){
        const value=await readSmsVaultValue(pinned,provider);
        if(value!==null&&localFence()){
          const credentials=await openSmsGatewayCredentials(pinned,provider,parseSmsVaultEnvelope(value));
          const request=makeSmsGatewayRequest(pinned,provider,credentials,candidate.review.phone,candidate.review.message);
          if(provider==="android_sim_gateway"||provider==="whatsapp_qr_api")request.init.headers.set("Idempotency-Key",owned.row.request_id);
          const finalReview=await readDueHeldCustomSms(env,owned.row.request_id,authorize,"sending",owned,{key:smsVaultKey(pinned,provider),value});
          if(finalReview&&localFence()){
            const response=await fetch(request.url.href,request.init);
            if(response.ok)receipt={provider,httpOk:true,body:await response.json()};
          }
        }
      }
    }
  }catch{/* No retry or alternate provider after uncertain preparation or I/O. */}
  try{return await recordOwnedCustomSmsReceipt(env,claim,receipt);}
  finally{
    // A binding change during I/O or reconciliation must never allow the
    // same in-memory claim to submit again after the binding is restored.
    reservedSmsClaims.delete(claim);
    dispatchingSmsClaims.delete(claim);
  }
}

/** Persist only a bounded provider-scoped fingerprint, not the raw response
 * or message ID. A repeated provider ID within an installation is ambiguous
 * (including across credentials); fail closed rather than accept it twice.
 * This is correlation evidence only, not delivery or retry authorization.
 */
async function scheduledSmsReceiptFingerprint(provider:SmsGatewayProvider,value:unknown):Promise<string|null>{
  if(!smsProviderAccepted(provider,value))return null;
  const v=value as Record<string,unknown>;
  const first=Array.isArray(v.messages)&&v.messages.length===1?v.messages[0]:null;
  let id:unknown;
  switch(SMS_GATEWAY_PRESETS[provider]){
    case "twilio":id=v.sid;break;
    case "vonage":id=first?.["message-id"];break;
    case "infobip":id=first?.messageId;break;
    case "meta":id=first?.id;break;
    case "relay":id=v.message_id;break;
    default:return null;
  }
  if(!validSmsReceiptId(id))return null;
  const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([provider,id])));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
}

/** Candidate receipt reconciliation only. The trusted future provider caller
 * must supply the actual response of the single owned in-flight submission.
 * An accepted response is provider acceptance, never delivery confirmation.
 * Malformed, mismatched or absent receipts remain unknown; never retry them.
 * This is not a webhook or public endpoint. No provider I/O occurs here.
 * A receipt may be recorded after OFF or actor revocation: it describes an
 * already attempted operation, not authorization for a new one.
 */
export async function recordReservedCustomSmsReceipt(env:HeldSmsEnv,claim:ReservedSmsClaim,receipt:{provider:unknown;httpOk:unknown;body:unknown}|null):Promise<
  "accepted"|"unknown_recorded"|"not_eligible"|"unknown"
>{
  if(dispatchingSmsClaims.has(claim))return "not_eligible";
  return recordOwnedCustomSmsReceipt(env,claim,receipt);
}
async function recordOwnedCustomSmsReceipt(env:HeldSmsEnv,claim:ReservedSmsClaim,receipt:{provider:unknown;httpOk:unknown;body:unknown}|null):Promise<
  "accepted"|"unknown_recorded"|"not_eligible"|"unknown"
>{
  const owned=reservedSmsClaims.get(claim);
  if(!owned||!heldSmsBindingCurrent(env,owned.db,owned.root))return "not_eligible";
  // One shot even when the DB receipt is ambiguous. No automatic replay.
  reservedSmsClaims.delete(claim);
  const {db,root,row,provider,reservedAtMs}=owned;
  let fingerprint:string|null=null;
  try{
    if(provider!==undefined&&provider!=="telegram_bot"&&provider!=="viber"&&
      receipt!==null&&receipt.provider===provider&&receipt.httpOk===true){
      fingerprint=await scheduledSmsReceiptFingerprint(provider,receipt.body);
    }
  }catch{/* Ambiguous response must remain unknown. */}
  if(!heldSmsBindingCurrent(env,db,root))return "unknown";
  try{
    // The unique index remains the final duplicate guard. Check the same
    // tenant's fingerprint inside the CAS, so a known collision is not
    // mistaken for an ambiguous database write.
    const fingerprintExists="SELECT 1 FROM scheduled_custom_sms other WHERE other.tenant_id=scheduled_custom_sms.tenant_id AND other.provider_receipt_fingerprint=?";
    const write=(acceptedFingerprint:string|null,duplicateFingerprint?:string)=>{
      const checked=duplicateFingerprint??acceptedFingerprint;
      const guard=duplicateFingerprint!==undefined?` AND EXISTS(${fingerprintExists})`:acceptedFingerprint!==null?` AND NOT EXISTS(${fingerprintExists})`:"";
      return db.prepare(`UPDATE scheduled_custom_sms SET status=?,provider_receipt_fingerprint=?
      WHERE tenant_id=? AND request_id=? AND status='sending' AND provider_receipt_fingerprint IS NULL
      AND reserved_at_ms=?
      AND customer_id=? AND staff_id=? AND due_at_ms=? AND authorized_at_ms=?
      AND encrypted_credentials=? AND encryption_iv=?
      AND NOT EXISTS(SELECT 1 FROM scheduled_custom_sms other WHERE other.tenant_id=scheduled_custom_sms.tenant_id AND other.request_id=scheduled_custom_sms.request_id COLLATE NOCASE AND other.request_id<>scheduled_custom_sms.request_id)${guard}`)
      .bind(acceptedFingerprint!==null?"accepted":"unknown",acceptedFingerprint,row.tenant_id,row.request_id,reservedAtMs,row.customer_id,row.staff_id,row.due_at_ms,row.authorized_at_ms,row.encrypted_credentials,row.encryption_iv,...(checked!==null?[checked]:[])).run();
    };
    const saved=await write(fingerprint);
    if(!heldSmsBindingCurrent(env,db,root)||saved?.success!==true||!Number.isInteger(saved.meta?.changes)||![0,1].includes(saved.meta.changes))return "unknown";
    if(saved.meta.changes===1)return fingerprint!==null?"accepted":"unknown_recorded";
    if(fingerprint===null)return "not_eligible";
    // Only a confirmed zero-change receipt permits this separate quarantine
    // CAS. Recheck the collision and every immutable row field; never retry
    // an uncertain write, accept a duplicate, or perform provider I/O.
    const quarantined=await write(null,fingerprint);
    if(!heldSmsBindingCurrent(env,db,root)||quarantined?.success!==true||!Number.isInteger(quarantined.meta?.changes)||![0,1].includes(quarantined.meta.changes))return "unknown";
    return quarantined.meta.changes===1?"unknown_recorded":"not_eligible";
  }catch{return "unknown";}
}

/** Dormant restart recovery: an old in-flight reservation is ambiguous,
 * not retryable. Quarantine at most 25 dated reservations in one atomic
 * statement. Legacy undated rows remain untouched for manual review.
 * This is intentionally allowed with SMS OFF: it performs no provider I/O,
 * never decrypts payloads and never grants send permission. A late receipt
 * after quarantine cannot promote the row to accepted. No HTTP/cron wiring.
 */
export async function quarantineStaleScheduledSmsReservations(env:HeldSmsEnv,limit=25):Promise<
  {status:"recorded";count:number}|{status:"unknown"|"unavailable"}
>{
  const db=env.DB,root=env.SMS_VAULT_ROOT_KEY,tenant="owner_standalone";
  if(!allowsLegacySmsInstallation(env)||typeof root!=="string"||root.length!==64||!/^[a-f0-9]{64}$/i.test(root)||
    !Number.isSafeInteger(limit)||limit<1||limit>25)return {status:"unavailable"};
  // Conservative minimum age: never infer whether a recent submission
  // was attempted. A long-running/late response remains ambiguous.
  const cutoff=Date.now()-SCHEDULED_SMS_RESERVATION_MAX_AGE_MS;
  if(!heldSmsBindingCurrent(env,db,root))return {status:"unavailable"};
  try{
    const saved=await db.prepare(`UPDATE scheduled_custom_sms SET status='unknown'
      WHERE tenant_id=? AND status='sending' AND provider_receipt_fingerprint IS NULL
      AND reserved_at_ms>0 AND reserved_at_ms<=?
      AND request_id IN (SELECT request_id FROM scheduled_custom_sms
        WHERE tenant_id=? AND status='sending' AND provider_receipt_fingerprint IS NULL
        AND reserved_at_ms>0 AND reserved_at_ms<=?
        ORDER BY reserved_at_ms,request_id LIMIT ?)`)
      .bind(tenant,cutoff,tenant,cutoff,limit).run();
    if(!heldSmsBindingCurrent(env,db,root)||saved?.success!==true||!Number.isInteger(saved.meta?.changes)||
      saved.meta.changes<0||saved.meta.changes>limit)return {status:"unknown"};
    return {status:"recorded",count:saved.meta.changes};
  }catch{return {status:"unknown"};}
}

/** Dormant dispatcher discovery: use the existing due index, return only
 * bounded request identities, never decrypt, reserve or send. A discovered
 * identity is not a permit; the caller must independently reauthorize and
 * compare-and-set each item. Sending/terminal items are never discovered.
 * Null indicates unavailable/ambiguous state, not an empty queue.
 */
type DueSmsCursor=Readonly<{dueAtMs:number;requestId:string}>;
type DueSmsPage={ids:string[];nextCursor:DueSmsCursor|null};
function validDueSmsCursor(value:unknown,now:number):value is DueSmsCursor{
  if(!value||typeof value!=="object")return false;
  const c=value as Partial<DueSmsCursor>;
  return typeof c.dueAtMs==="number"&&Number.isSafeInteger(c.dueAtMs)&&c.dueAtMs>0&&c.dueAtMs<=now&&
    typeof c.requestId==="string"&&c.requestId.length===36&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(c.requestId);
}
async function discoverDueCustomSmsPage(env:HeldSmsEnv,status:"held"|"queued",limit:number,after:DueSmsCursor|null):Promise<DueSmsPage|null>{
  const tenant="owner_standalone",root=env.SMS_VAULT_ROOT_KEY,db=env.DB;
  if(!allowsLegacySmsInstallation(env)||typeof root!=="string"||root.length!==64||!/^[a-f0-9]{64}$/i.test(root)||
    (status!=="held"&&status!=="queued")||!Number.isSafeInteger(limit)||limit<1||limit>25)return null;
  try{
    const now=Date.now();
    // Snapshot and validate the caller's continuation before the first await,
    // including the switch read. A mutable cursor cannot redirect this scan
    // or turn an initially invalid boundary into an authorized continuation.
    const boundary=after===null?null:{dueAtMs:after.dueAtMs,requestId:after.requestId};
    if(boundary!==null&&!validDueSmsCursor(boundary,now))return null;
    if(!await isSmsModuleEnabled(db)||!heldSmsBindingCurrent(env,db,root))return null;
    const receipt=await db.prepare(`SELECT request_id,due_at_ms FROM scheduled_custom_sms
      WHERE tenant_id=? AND status=? AND due_at_ms<=?
      -- Inconsistent receipt/reservation rows require review, not queue admission.
      -- Exclude them before LIMIT so they cannot starve otherwise eligible work.
      AND provider_receipt_fingerprint IS NULL AND reserved_at_ms IS NULL
      AND EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1')
      ${boundary?"AND (due_at_ms,request_id)>(?,?)":""}
      ORDER BY due_at_ms,request_id LIMIT ?`).bind(tenant,status,now,...(boundary?[boundary.dueAtMs,boundary.requestId]:[]),limit).all<{request_id:string;due_at_ms:number}>();
    if(!heldSmsBindingCurrent(env,db,root)||receipt?.success!==true||!Array.isArray(receipt.results)||receipt.results.length>limit)return null;
    const ids:string[]=[];
    let last=boundary;
    for(const row of receipt.results){
      if(!row||typeof row.request_id!=="string"||row.request_id.length!==36||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(row.request_id)||
        !Number.isSafeInteger(row.due_at_ms)||row.due_at_ms<1||row.due_at_ms>now||ids.includes(row.request_id))return null;
      if(last&&(row.due_at_ms<last.dueAtMs||(row.due_at_ms===last.dueAtMs&&row.request_id<=last.requestId)))return null;
      ids.push(row.request_id);
      last={dueAtMs:row.due_at_ms,requestId:row.request_id};
    }
    if(!await isSmsModuleEnabled(db)||!heldSmsBindingCurrent(env,db,root))return null;
    return {ids,nextCursor:ids.length===limit?last:null};
  }catch{return null;}
}

export async function discoverDueCustomSms(env:HeldSmsEnv,status:"held"|"queued",limit:number):Promise<string[]|null>{
  return (await discoverDueCustomSmsPage(env,status,limit,null))?.ids??null;
}

/** Dormant bounded queued-delivery pass. Reuse the existing discovery,
 * reservation, canonical gateway and one-shot receipt contracts. A caller
 * must provide trusted execution-time authorization and a current vault
 * context. No HTTP or cron caller is connected. Stop on any uncertain
 * reservation or delivery; never advance a cursor for a partial pass.
 */
export async function dispatchDueCustomSmsBatch(
  env:HeldSmsEnv,ctx:SmsVaultContext,limit:number,stillAuthorized:(review:HeldSmsReview)=>Promise<boolean>,after:DueSmsCursor|null=null
):Promise<{status:"complete"|"unavailable"|"unknown";accepted:number;unknownRecorded:number;notEligible:number;nextCursor:DueSmsCursor|null}>{
  const db=env.DB,root=env.SMS_VAULT_ROOT_KEY;
  let accepted=0,unknownRecorded=0,notEligible=0;
  const result=(status:"complete"|"unavailable"|"unknown",nextCursor:DueSmsCursor|null=null)=>({status,accepted,unknownRecorded,notEligible,nextCursor});
  const current=()=>env.SMS_VAULT_LIVE_ENABLED==="1"&&heldSmsBindingCurrent(env,db,root)&&ctx.db===db&&ctx.tenantId==="owner_standalone"&&ctx.rootSecret===root;
  // Match the existing small interactive batch bound. Discovery alone grants
  // nothing, and missing/unsupported gateways remain queued for review.
  if(!current()||typeof stillAuthorized!=="function"||!Number.isSafeInteger(limit)||limit<1||limit>5)return result("unavailable");
  const page=await discoverDueCustomSmsPage(env,"queued",limit,after);
  if(!page||!current())return result("unavailable");
  const authorize=async(review:HeldSmsReview)=>current()&&(await stillAuthorized(review))===true&&current();
  for(const id of page.ids){
    if(!current()||!await isSmsModuleEnabled(db)||!current())return result("unavailable");
    try{
      const reservation=await reserveQueuedCustomSmsForWorker(env,id,async review=>{
        const provider=review.provider;
        return provider!==undefined&&provider!=="telegram_bot"&&provider!=="viber"&&
          await authorize(review)&&await smsGatewayConfigured(ctx,provider)&&current();
      });
      if(reservation.status!=="reserved"){
        if(reservation.status==="unknown")return result("unknown");
        notEligible++;
        if(!current())return result("unavailable");
        continue;
      }
      // A confirmed reservation without a completed receipt is not a retry.
      // If policy drifts here, leave it for the existing quarantine path.
      if(!current())return result("unknown");
      const outcome=await dispatchReservedCustomSmsForWorker(env,reservation.claim,ctx,authorize);
      if(outcome==="accepted")accepted++;
      else{
        if(outcome==="unknown_recorded")unknownRecorded++;
        return result("unknown");
      }
      if(!current())return result("unavailable");
    }catch{return result("unknown");}
  }
  if(!current()||!await isSmsModuleEnabled(db)||!current())return result("unavailable");
  return result("complete",page.nextCursor);
}

/** Dormant bounded held-to-queued admission pass. A future worker must supply
 * a trusted current list/actor authorization resolver; discovery alone grants
 * nothing. This pass never reserves a sending row or calls a provider. Stop
 * immediately on an uncertain write or changed installation; do not replay it.
 * Counts describe only observed receipts, not message delivery.
 */
export async function admitDueCustomSmsBatch(
  env:HeldSmsEnv,limit:number,stillAuthorized:(review:HeldSmsReview)=>Promise<boolean>,after:DueSmsCursor|null=null
):Promise<{status:"complete"|"unavailable"|"unknown";queued:number;notEligible:number;nextCursor:DueSmsCursor|null}>{
  const db=env.DB,root=env.SMS_VAULT_ROOT_KEY;
  let queued=0,notEligible=0;
  const result=(status:"complete"|"unavailable"|"unknown",nextCursor:DueSmsCursor|null=null)=>({status,queued,notEligible,nextCursor});
  if(typeof stillAuthorized!=="function"||!heldSmsBindingCurrent(env,db,root))return result("unavailable");
  const page=await discoverDueCustomSmsPage(env,"held",limit,after);
  if(!page||!heldSmsBindingCurrent(env,db,root))return result("unavailable");
  for(const id of page.ids){
    if(!heldSmsBindingCurrent(env,db,root)||!await isSmsModuleEnabled(db)||!heldSmsBindingCurrent(env,db,root))return result("unavailable");
    const outcome=await queueDueHeldCustomSms(env,id,async review=>
      heldSmsBindingCurrent(env,db,root)&&(await stillAuthorized(review))===true&&heldSmsBindingCurrent(env,db,root));
    if(outcome==="unknown")return result("unknown");
    if(outcome==="queued")queued++;else notEligible++;
    if(!heldSmsBindingCurrent(env,db,root))return result("unavailable");
  }
  if(!await isSmsModuleEnabled(db)||!heldSmsBindingCurrent(env,db,root))return result("unavailable");
  // Carry this in trusted worker state only after a complete pass; null
  // marks the end of a sweep. Restart at the beginning for the next sweep so
  // newly due/previously denied rows are reviewed again. Never advance a
  // continuation on an ambiguous write or changed installation.
  return result("complete",page.nextCursor);
}

/** Shared persisted scan continuation. The two fixed columns isolate admission
 * and delivery sweep order; neither cursor is authorization or a send receipt.
 * Never advance after an uncertain pass or overwrite a competing revision.
 */
async function persistDueSmsCursor<T extends object>(
  env:HeldSmsEnv,column:"state_json"|"delivery_state_json",current:()=>boolean,empty:T,
  runPass:(after:DueSmsCursor|null)=>Promise<T&{status:"complete"|"unavailable"|"unknown";nextCursor:DueSmsCursor|null}>
):Promise<T&{status:"complete"|"unavailable"|"unknown"|"contended"}>{
  const db=env.DB,tenant="owner_standalone";
  let counts=empty,passStarted=false;
  const result=(status:"complete"|"unavailable"|"unknown"|"contended")=>({...counts,status});
  try{
    if(!current()||!await isSmsModuleEnabled(db)||!current())return result("unavailable");
    const receipt=await db.prepare(`SELECT ${column} AS state_json FROM scheduled_custom_sms_admission_cursor WHERE tenant_id=?`).bind(tenant).all<{state_json:string|null}>();
    if(!current()||receipt?.success!==true||!Array.isArray(receipt.results)||receipt.results.length>1)return result("unavailable");
    let previous:string|null=null,after:DueSmsCursor|null=null;
    if(receipt.results.length===1){
      const raw=receipt.results[0]?.state_json;
      if(raw!==null||column==="state_json"){
        if(typeof raw!=="string"||raw.length>256)return result("unavailable");
        const parsed=JSON.parse(raw);
        if(!parsed||typeof parsed!=="object"||Object.keys(parsed).length!==2||
          typeof parsed.revision!=="string"||parsed.revision.length!==36||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(parsed.revision)||
          (parsed.cursor!==null&&!validDueSmsCursor(parsed.cursor,Date.now())))return result("unavailable");
        previous=raw;
        after=parsed.cursor===null?null:{dueAtMs:parsed.cursor.dueAtMs,requestId:parsed.cursor.requestId};
      }
    }
    if(!current())return result("unavailable");
    passStarted=true;
    const {status,nextCursor,...observed}=await runPass(after);
    counts=observed as unknown as T;
    if(status!=="complete")return result(status);
    if(!current()||!await isSmsModuleEnabled(db)||!current())return result("unavailable");
    if(after===null&&nextCursor===null)return result("complete");
    if(nextCursor!==null&&!validDueSmsCursor(nextCursor,Date.now()))return result("unknown");
    const next=JSON.stringify({revision:crypto.randomUUID(),cursor:nextCursor});
    const enabled="EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1')";
    const statement=previous!==null?
      db.prepare(`UPDATE scheduled_custom_sms_admission_cursor SET ${column}=? WHERE tenant_id=? AND ${column}=? AND ${enabled}`).bind(next,tenant,previous):
      column==="state_json"?
        db.prepare(`INSERT INTO scheduled_custom_sms_admission_cursor(tenant_id,state_json) SELECT ?,? WHERE ${enabled} ON CONFLICT(tenant_id) DO NOTHING`).bind(tenant,next):
        db.prepare(`INSERT INTO scheduled_custom_sms_admission_cursor(tenant_id,state_json,delivery_state_json) SELECT ?,?,? WHERE ${enabled} ON CONFLICT(tenant_id) DO UPDATE SET delivery_state_json=excluded.delivery_state_json WHERE scheduled_custom_sms_admission_cursor.delivery_state_json IS NULL`).bind(tenant,JSON.stringify({revision:crypto.randomUUID(),cursor:null}),next);
    const saved=await statement.run();
    if(!current()||saved?.success!==true||!Number.isInteger(saved.meta?.changes)||![0,1].includes(saved.meta.changes))return result("unknown");
    return result(saved.meta.changes===1?"complete":"contended");
  }catch{return result(passStarted?"unknown":"unavailable");}
}

/** Dormant persisted continuation for held admission, NOT a dispatcher. */
export async function admitDueCustomSmsPersisted(
  env:HeldSmsEnv,limit:number,stillAuthorized:(review:HeldSmsReview)=>Promise<boolean>
):Promise<{status:"complete"|"unavailable"|"unknown"|"contended";queued:number;notEligible:number}>{
  const db=env.DB,root=env.SMS_VAULT_ROOT_KEY,empty={queued:0,notEligible:0};
  const current=()=>heldSmsBindingCurrent(env,db,root);
  if(!current()||typeof root!=="string"||root.length!==64||!/^[a-f0-9]{64}$/i.test(root)||
    !Number.isSafeInteger(limit)||limit<1||limit>25||typeof stillAuthorized!=="function")return {...empty,status:"unavailable"};
  return persistDueSmsCursor(env,"state_json",current,empty,after=>admitDueCustomSmsBatch(env,limit,stillAuthorized,after));
}

// A persisted tenant-wide admission budget, not a provider delivery receipt.
// At most one bounded five-item delivery pass starts in a rolling minute.
// Consume the slot before discovery; uncertain claims are never retried.
const SCHEDULED_SMS_DELIVERY_PASS_INTERVAL_MS=60_000;
async function claimScheduledSmsDeliveryPass(env:HeldSmsEnv,current:()=>boolean):Promise<"claimed"|"rate_limited"|"unavailable"|"unknown">{
  const db=env.DB,tenant="owner_standalone",now=Date.now();
  try{
    if(!current()||!Number.isSafeInteger(now)||now<SCHEDULED_SMS_DELIVERY_PASS_INTERVAL_MS||!await isSmsModuleEnabled(db)||!current())return "unavailable";
  }catch{return "unavailable";}
  try{
    const saved=await db.prepare(`INSERT INTO scheduled_custom_sms_admission_cursor(tenant_id,state_json,delivery_last_pass_at_ms)
      SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1')
      ON CONFLICT(tenant_id) DO UPDATE SET delivery_last_pass_at_ms=excluded.delivery_last_pass_at_ms
      WHERE scheduled_custom_sms_admission_cursor.delivery_last_pass_at_ms IS NULL
      OR (typeof(scheduled_custom_sms_admission_cursor.delivery_last_pass_at_ms)='integer'
        AND scheduled_custom_sms_admission_cursor.delivery_last_pass_at_ms>0
        AND scheduled_custom_sms_admission_cursor.delivery_last_pass_at_ms<=?)`)
      .bind(tenant,JSON.stringify({revision:crypto.randomUUID(),cursor:null}),now,now-SCHEDULED_SMS_DELIVERY_PASS_INTERVAL_MS).run();
    if(!current()||saved?.success!==true||!Number.isInteger(saved.meta?.changes)||![0,1].includes(saved.meta.changes))return "unknown";
    return saved.meta.changes===1?"claimed":"rate_limited";
  }catch{return "unknown";}
}

/** Dormant delivery sweep continuation. No HTTP/cron caller is connected.
 * A denied first page cannot indefinitely hide later queued items. A partial
 * or uncertain pass never advances its cursor, and never authorizes replay.
 */
export async function dispatchDueCustomSmsPersisted(
  env:HeldSmsEnv,ctx:SmsVaultContext,limit:number,stillAuthorized:(review:HeldSmsReview)=>Promise<boolean>
):Promise<{status:"complete"|"unavailable"|"unknown"|"contended"|"rate_limited";accepted:number;unknownRecorded:number;notEligible:number}>{
  const db=env.DB,root=env.SMS_VAULT_ROOT_KEY,empty={accepted:0,unknownRecorded:0,notEligible:0};
  const current=()=>env.SMS_VAULT_LIVE_ENABLED==="1"&&heldSmsBindingCurrent(env,db,root)&&ctx.db===db&&ctx.tenantId==="owner_standalone"&&ctx.rootSecret===root;
  if(!current()||typeof root!=="string"||root.length!==64||!/^[a-f0-9]{64}$/i.test(root)||
    !Number.isSafeInteger(limit)||limit<1||limit>5||typeof stillAuthorized!=="function")return {...empty,status:"unavailable"};
  const slot=await claimScheduledSmsDeliveryPass(env,current);
  if(slot!=="claimed")return {...empty,status:slot};
  return persistDueSmsCursor(env,"delivery_state_json",current,empty,after=>dispatchDueCustomSmsBatch(env,ctx,limit,stillAuthorized,after));
}

/** Dormant trusted-worker recovery primitive for a known uncertain reservation.
 * Never call from HTTP or from a periodic timeout alone: an in-flight provider
 * call could still be running. This records uncertainty only, never acceptance,
 * and cannot return a row to the queue. Like restart recovery, leave rows
 * without a reliable reservation date or with receipt evidence for review.
 * The master switch must not prevent recording uncertainty after an earlier
 * reservation. No provider I/O.
 */
export async function quarantineReservedCustomSms(env:HeldSmsEnv,requestId:string):Promise<"recorded"|"not_eligible"|"unknown">{
  const tenant="owner_standalone",root=env.SMS_VAULT_ROOT_KEY,db=env.DB;
  if(!allowsLegacySmsInstallation(env)||typeof root!=="string"||root.length!==64||!/^[a-f0-9]{64}$/i.test(root)||
    typeof requestId!=="string"||requestId.length!==36||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(requestId))return "not_eligible";
  try{
    const now=Date.now();
    if(!heldSmsBindingCurrent(env,db,root))return "not_eligible";
    const receipt=await db.prepare(`UPDATE scheduled_custom_sms SET status='unknown'
      WHERE tenant_id=? AND request_id=? AND status='sending' AND due_at_ms<=?
      AND reserved_at_ms>0 AND reserved_at_ms<=? AND provider_receipt_fingerprint IS NULL`)
      .bind(tenant,requestId,now,now).run();
    if(!heldSmsBindingCurrent(env,db,root)||receipt?.success!==true||!Number.isInteger(receipt.meta?.changes)||![0,1].includes(receipt.meta.changes))return "unknown";
    return receipt.meta.changes===1?"recorded":"not_eligible";
  }catch{return "unknown";}
}

/** Dormant orchestration for a future trusted scheduled worker. No cron or
 * HTTP caller is connected. Quarantine uncertainty before advancing either
 * cursor; the existing delivery opt-in, SQL fences and provider budget remain
 * mandatory. Never log or return recipients, payloads or provider receipts.
 */
export async function runDormantScheduledSmsPass(env:HeldSmsEnv,ctx:SmsVaultContext,stillAuthorized:(review:HeldSmsReview)=>Promise<boolean>){
  const db=env.DB,root=env.SMS_VAULT_ROOT_KEY;
  let quarantined=0,queued=0,accepted=0,unknownRecorded=0;
  const result=(status:"complete"|"unavailable"|"unknown"|"contended"|"rate_limited")=>({status,quarantined,queued,accepted,unknownRecorded});
  const current=()=>env.SMS_VAULT_LIVE_ENABLED==="1"&&heldSmsBindingCurrent(env,db,root)&&ctx.db===db&&ctx.tenantId==="owner_standalone"&&ctx.rootSecret===root;
  if(!current()||typeof root!=="string"||root.length!==64||!/^[a-f0-9]{64}$/i.test(root)||typeof stillAuthorized!=="function")return result("unavailable");
  const authorize=async(review:HeldSmsReview)=>current()&&(await stillAuthorized(review))===true&&current();
  try{
    // Recovery is independent of the persisted master switch: an earlier
    // uncertain reservation must not be replayed when SMS is re-enabled.
    const recovery=await quarantineStaleScheduledSmsReservations(env,25);
    if(recovery.status!=="recorded")return result(recovery.status);
    quarantined=recovery.count;
    if(!current())return result("unknown");
    if(!await isSmsModuleEnabled(db)||!current())return result("unavailable");
    const admission=await admitDueCustomSmsPersisted(env,25,authorize);
    queued=admission.queued;
    if(admission.status!=="complete")return result(admission.status);
    if(!current())return result("unknown");
    if(!await isSmsModuleEnabled(db)||!current())return result("unavailable");
    const delivery=await dispatchDueCustomSmsPersisted(env,ctx,5,authorize);
    accepted=delivery.accepted;unknownRecorded=delivery.unknownRecorded;
    return result(current()?delivery.status:"unknown");
  }catch{return result("unknown");}
}

/** Candidate-only trusted scheduled entry. Separate scheduler opt-in is
 * intentionally unset; no Worker/Cron or HTTP caller is registered yet.
 * A trusted current actor/list authorization resolver remains mandatory.
 */
export async function runConfiguredScheduledSmsPass(env:HeldSmsEnv&SmsVaultBindingEnv&{SMS_SCHEDULED_DISPATCH_ENABLED?:string},stillAuthorized:(review:HeldSmsReview)=>Promise<boolean>){
  const unavailable={status:"unavailable" as const,quarantined:0,queued:0,accepted:0,unknownRecorded:0};
  if(env.SMS_SCHEDULED_DISPATCH_ENABLED!=="1"||env.SMS_VAULT_LIVE_ENABLED!=="1"||typeof stillAuthorized!=="function")return unavailable;
  const raw=env.SMS_APPROVED_ENDPOINTS_JSON;
  const selected=resolveSmsVaultContext(env);
  if(selected.status!=="ready")return unavailable;
  const ctx=selected.ctx;
  const current=()=>env.SMS_SCHEDULED_DISPATCH_ENABLED==="1"&&env.SMS_VAULT_LIVE_ENABLED==="1"&&
    heldSmsBindingCurrent(env,ctx.db,ctx.rootSecret)&&env.SMS_APPROVED_ENDPOINTS_JSON===raw;
  if(!current()||!Object.keys(ctx.approvedEndpoints).length)return unavailable;
  const result=await runDormantScheduledSmsPass(env,ctx,async review=>{
    if(!current()||review.provider===undefined||review.provider==="telegram_bot"||review.provider==="viber")return false;
    try{approvedSmsEndpoint(ctx,review.provider);}catch{return false;}
    return (await stillAuthorized(review))===true&&current();
  });
  return current()?result:{...result,status:"unknown" as const};
}
