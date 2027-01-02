import {parseValidity,dateValue,emptyValidity,type PaymentValidity} from "./payment-validity.ts";
import {all,one,run,clock,digest,validCachedV2TokenInfo,V2Error,type Mode,type V2Env} from "./bkash-v2-token.server";
export type VaultEnv=V2Env & {BKASH_V2_CREDENTIAL_VAULT_KEY?:string;BKASH_V2_SANDBOX_BASE_URL?:string;BKASH_V2_SANDBOX_API_HOST?:string;BKASH_V2_SANDBOX_CHECKOUT_HOSTS?:string;BKASH_V2_LIVE_BASE_URL?:string;BKASH_V2_LIVE_API_HOST?:string;BKASH_V2_LIVE_CHECKOUT_HOSTS?:string;BKASH_V2_LIVE_AUTH_STYLE?:string;BKASH_V2_LIVE_QUERY_PATH?:string;BKASH_V2_STAGE_ONLY?:string};
type Credentials={username:string;password:string;appKey:string;appSecret:string};
const enc=new TextEncoder(),dec=new TextDecoder();
const b64=(x:ArrayBuffer|Uint8Array)=>btoa(String.fromCharCode(...new Uint8Array(x)));
const unb64=(x:string)=>Uint8Array.from(atob(x),c=>c.charCodeAt(0));
function key(e:VaultEnv){const k=e.BKASH_V2_CREDENTIAL_VAULT_KEY;if(!k||!/^[a-f0-9]{64}$/i.test(k))throw new V2Error("CREDENTIAL_VAULT_KEY_REQUIRED",503);return crypto.subtle.importKey("raw",Uint8Array.from(k.match(/../g)!,v=>parseInt(v,16)),"AES-GCM",false,["encrypt","decrypt"]);}
const aad=(t:string,m:Mode)=>enc.encode("bkash-v2-vault:"+t+":"+m);
async function readCredentialRecord(e:VaultEnv,t:string,m:Mode):Promise<{credentials:Credentials;updatedAt:number}|null>{
 const x=await one<{ciphertext:string;iv:string;updated_at_ms:number}>(e,"SELECT ciphertext,iv,updated_at_ms FROM bkash_v2_credential_vault WHERE tenant_id=? AND environment=?",t,m);
 if(!x)return null;
 try{return {credentials:JSON.parse(dec.decode(await crypto.subtle.decrypt({name:"AES-GCM",iv:unb64(x.iv),additionalData:aad(t,m)},await key(e),unb64(x.ciphertext)))),updatedAt:x.updated_at_ms};}
 catch{throw new V2Error("CREDENTIAL_VAULT_DECRYPT_FAILED",503);}
}
export async function readCredentials(e:VaultEnv,t:string,m:Mode){return (await readCredentialRecord(e,t,m))?.credentials??null;}
export async function pendingOrders(e:VaultEnv,t:string,mode?:Mode){return !!await one(e,"SELECT 1 FROM bkash_v2_transactions WHERE tenant_id=? AND (? IS NULL OR environment=?) AND status IN('creating','create_unknown','initiated','executing','query_pending','cancel_review','mismatch','verified') UNION ALL SELECT 1 FROM bkash_v2_refunds r JOIN bkash_v2_transactions p ON p.merchant_invoice_number=r.merchant_invoice_number WHERE p.tenant_id=? AND (? IS NULL OR p.environment=?) AND r.status IN('sending','unknown') LIMIT 1",t,mode??null,mode??null,t,mode??null,mode??null);}
// Non-secret, tenant-scoped configuration. The default is the owner's
// supplied V2 onboarding endpoint; it is not a claim of successful connectivity.
const defaultLiveBase="https://tokenized.pay.bka.sh/v2/tokenized-checkout";
const liveEndpointKey=(t:string)=>"payments:bkash-v2:live-endpoint:"+t;
export function validateLiveEndpoint(value:unknown){
 if(typeof value!=="string"||value.length>2048)throw new V2Error("INVALID_PRODUCTION_ENDPOINT");
 let u:URL;try{u=new URL(value.trim());}catch{throw new V2Error("INVALID_PRODUCTION_ENDPOINT");}
 if(u.protocol!=="https:"||u.username||u.password||u.port||u.search||u.hash||!/^(?:[a-z0-9-]+\.)+(?:bka\.sh|bkash\.com)$/.test(u.hostname)||u.hostname.includes("sandbox"))throw new V2Error("UNAPPROVED_PRODUCTION_ENDPOINT");
 const path=u.pathname.replace(/\/$/,"");if(path!=="/v2"&&path!=="/v2/tokenized-checkout")throw new V2Error("V2_API_PATH_REQUIRED");
 u.pathname="/v2/tokenized-checkout";return u.href;
}
export async function liveEndpoint(e:VaultEnv,t:string){
 const saved=await one<{value:string}>(e,"SELECT value FROM settings WHERE key=?",liveEndpointKey(t));
 if(saved){const baseUrl=validateLiveEndpoint(saved.value);return {baseUrl,apiHost:new URL(baseUrl).hostname,checkoutHosts:"*.bka.sh,*.bkash.com",authStyle:e.BKASH_V2_LIVE_AUTH_STYLE??(e.BKASH_V2_ENVIRONMENT==="live"?e.BKASH_V2_AUTH_STYLE:"bearer")};}
 // Trusted deployment variables support previously configured installations; the
 // owner-editable override above must always pass the strict bKash allowlist.
 const same=e.BKASH_V2_ENVIRONMENT==="live",baseUrl=(same?e.BKASH_V2_BASE_URL:e.BKASH_V2_LIVE_BASE_URL)??defaultLiveBase;
 return {baseUrl,apiHost:(same?e.BKASH_V2_API_HOST:e.BKASH_V2_LIVE_API_HOST)??new URL(baseUrl).hostname,checkoutHosts:(same?e.BKASH_V2_CHECKOUT_HOSTS:e.BKASH_V2_LIVE_CHECKOUT_HOSTS)??"*.bka.sh,*.bkash.com",authStyle:(same?e.BKASH_V2_AUTH_STYLE:e.BKASH_V2_LIVE_AUTH_STYLE)??"bearer"};
}
// Explicit form saves may pause the current gateway themselves rather than
// requiring the operator to toggle the Master switch separately. Use the same
// OFF mode-control write, never automatically re-enable, and do not pause if
// an unresolved order/refund or an active provider-token lease already exists.
async function pauseForConfigForm(e:VaultEnv,t:string,target:Mode){
 const m=await activeMode(e,t);
 if(m!==target)return false;
 const control=await one<{enabled:number}>(e,"SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id=?",t);
 const settings=await one<{enabled:number}>(e,"SELECT enabled FROM bkash_v2_settings WHERE tenant_id=? AND environment=?",t,m);
 if((control?.enabled??settings?.enabled??0)!==1)return false;
 const r=await run(e,"INSERT INTO bkash_v2_mode_control(tenant_id,environment,enabled,updated_at_ms) SELECT ?,?,0,? WHERE NOT EXISTS(SELECT 1 FROM bkash_v2_transactions WHERE tenant_id=? AND (? IS NULL OR environment=?) AND status IN('creating','create_unknown','initiated','executing','query_pending','cancel_review','mismatch','verified')) AND NOT EXISTS(SELECT 1 FROM bkash_v2_refunds r JOIN bkash_v2_transactions p ON p.merchant_invoice_number=r.merchant_invoice_number WHERE p.tenant_id=? AND (? IS NULL OR p.environment=?) AND r.status IN('sending','unknown')) AND NOT EXISTS(SELECT 1 FROM bkash_v2_token WHERE lease_until_ms>?) ON CONFLICT(tenant_id) DO UPDATE SET enabled=0,updated_at_ms=excluded.updated_at_ms WHERE bkash_v2_mode_control.environment=excluded.environment",t,m,clock(),t,m,m,t,m,m,clock());
 if(r.meta.changes!==1)throw new V2Error("PENDING_PAYMENT_OR_TOKEN_CHANGE_BLOCKED",409);
 return true;
}
export async function saveCredentialsFromForm(e:VaultEnv,t:string,m:Mode,input:Record<string,unknown>,staffId:number){
 if(e.BKASH_V2_STAGE_ONLY==="true"&&m!=="sandbox")throw new V2Error("PREVIEW_LIVE_LOCKED",403);
 for(const k of ["username","password","appKey","appSecret"] as const){const v=input[k];if(typeof v!=="string"||!v.trim()||v.length>1024)throw new V2Error("ALL_CREDENTIAL_FIELDS_REQUIRED");}
 await key(e);
 const previous=await readCredentials(e,t,m);
 if(previous&&Object.keys(previous).every(k=>previous[k as keyof Credentials]===input[k]))return {configured:true,unchanged:true,paused:false};
 if(await pendingOrders(e,t,m))throw new V2Error("PENDING_PAYMENT_CREDENTIAL_CHANGE_BLOCKED",409);
 if(await one(e,"SELECT 1 FROM bkash_v2_token WHERE lease_until_ms>? LIMIT 1",clock()))throw new V2Error("TOKEN_CALL_IN_PROGRESS",409);
 const paused=await pauseForConfigForm(e,t,m);
 // Existing vault writer still enforces pending-order, lease and readback
 // checks. If it fails after pausing, leave OFF and report the failure.
 const mode=await activeMode(e,t),master=await one<{enabled:number}>(e,"SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id=?",t);
 const current=await one<{enabled:number}>(e,"SELECT enabled FROM bkash_v2_settings WHERE tenant_id=? AND environment=?",t,mode);
 if(mode===m&&(master?.enabled??current?.enabled??0)===1)throw new V2Error("TURN_MASTER_OFF_BEFORE_CREDENTIAL_CHANGE",409);
 return {...await saveCredentials(e,t,m,input,staffId),paused};
}
const validityKey=(t:string,m:Mode)=>"payments:bkash-v2:profile-validity:"+t+":"+m;
export async function readV2Validity(e:VaultEnv,t:string,m:Mode):Promise<PaymentValidity>{
 const saved=await one<{value:string}>(e,"SELECT value FROM settings WHERE key=?",validityKey(t,m));
 if(!saved)return emptyValidity;
 try{const x=JSON.parse(saved.value) as PaymentValidity;return parseValidity(dateValue(x.activationAtMs),dateValue(x.expiryAtMs))??emptyValidity;}catch{return emptyValidity;}
}
export async function saveV2Validity(e:VaultEnv,t:string,m:Mode,activation:unknown,expiry:unknown,staffId:number){
 if(e.BKASH_V2_STAGE_ONLY==="true"&&m==="live")throw new V2Error("PREVIEW_LIVE_LOCKED",403);
 const value=parseValidity(activation,expiry);if(!value)throw new V2Error("INVALID_MERCHANT_VALIDITY_DATES",400);
 // Global dates are planning metadata only; branch merchant verification and
 // window checks remain the authoritative settlement gate.
 await e.DB.batch([e.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(validityKey(t,m),JSON.stringify(value)),e.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.bkash_v2.profile_validity_saved','payments','bkash_v2_profile',?,?)").bind(staffId,t+":"+m,JSON.stringify(value))]);
 return value;
}
export async function saveLiveEndpoint(e:VaultEnv,t:string,value:unknown,staffId:number,formPause=false){
 if(e.BKASH_V2_STAGE_ONLY==="true")throw new V2Error("PREVIEW_SANDBOX_ONLY",403);
 const baseUrl=validateLiveEndpoint(value),old=await liveEndpoint(e,t);
 if(baseUrl===old.baseUrl)return {baseUrl,unchanged:true};
 const control=await one<{enabled:number}>(e,"SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id=?",t);
 const oldSetting=await one<{enabled:number}>(e,"SELECT enabled FROM bkash_v2_settings WHERE tenant_id=? AND environment='live'",t);
 if(await pendingOrders(e,t,"live")||!formPause&&(control?.enabled??oldSetting?.enabled??0)===1)throw new V2Error("TURN_MASTER_OFF_AND_RESOLVE_PENDING_PAYMENTS",409);
 const previous=await readCredentials(e,t,"live")??(e.BKASH_V2_ENVIRONMENT==="live"&&e.BKASH_V2_USERNAME&&e.BKASH_V2_APP_KEY?{username:e.BKASH_V2_USERNAME,appKey:e.BKASH_V2_APP_KEY}:null);
 // The token budget (two requests per rolling hour) is kept per scope, and the
 // scope includes the endpoint. So a new endpoint inherits the old scope's
 // recent request times instead of blocking the save for an hour; only a token
 // request that is running right now makes the owner wait a minute.
 let carry:{older:number;newer:number;scope:string}|null=null;
 if(previous){
  const scopeOf=(url:string)=>digest(JSON.stringify(["live",new URL(url).href.replace(/\/$/,"").replace(/\/v2$/,"/v2/tokenized-checkout"),previous.username,previous.appKey]));
  const row=await one<{lease_until_ms:number;call_newer_ms:number;call_older_ms:number}>(e,"SELECT lease_until_ms,call_newer_ms,call_older_ms FROM bkash_v2_token WHERE scope=?",await scopeOf(old.baseUrl));
  if(row&&row.lease_until_ms>clock())throw new V2Error("TOKEN_BUSY_OR_RATE_LIMIT",409,{externalCode:"TOKEN_REQUEST_RUNNING",errorMessageEn:"A bKash token request is running now. Try saving again in about a minute."});
  if(row&&row.call_newer_ms>clock()-3600000)carry={older:row.call_older_ms,newer:row.call_newer_ms,scope:await scopeOf(baseUrl)};
 }
 const paused=formPause?await pauseForConfigForm(e,t,"live"):false;
 const again=await one<{enabled:number}>(e,"SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id=?",t);
 if(again?.enabled===1&&await activeMode(e,t)==="live"||await pendingOrders(e,t,"live"))throw new V2Error("TURN_MASTER_OFF_AND_RESOLVE_PENDING_PAYMENTS",409);
 await e.DB.batch([...(carry?[e.DB.prepare("INSERT INTO bkash_v2_token(scope,call_older_ms,call_newer_ms) VALUES(?,?,?) ON CONFLICT(scope) DO UPDATE SET call_older_ms=MAX(call_older_ms,excluded.call_older_ms),call_newer_ms=MAX(call_newer_ms,excluded.call_newer_ms)").bind(carry.scope,carry.older,carry.newer)]:[]),e.DB.prepare("INSERT INTO settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(liveEndpointKey(t),baseUrl),e.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.bkash_v2.endpoint_saved','payments','bkash_v2_profile',?,?)").bind(staffId,t+":live",JSON.stringify({baseUrl}))]);
 if((await liveEndpoint(e,t)).baseUrl!==baseUrl)throw new V2Error("PRODUCTION_ENDPOINT_SAVE_UNCONFIRMED",503);
 return {baseUrl,unchanged:false,paused};
}
export async function saveCredentials(e:VaultEnv,t:string,m:Mode,input:Record<string,unknown>,staffId?:number){
 if(e.BKASH_V2_STAGE_ONLY==="true"&&m!=="sandbox")throw new V2Error("PREVIEW_LIVE_LOCKED",403);
 const v={} as Credentials;
 for(const k of ["username","password","appKey","appSecret"] as const){const x=input[k];if(typeof x!=="string"||!x.trim()||x.length>1024)throw new V2Error("ALL_CREDENTIAL_FIELDS_REQUIRED");v[k]=x;}
 const prev=await readCredentials(e,t,m);
 if(prev&&Object.keys(v).every(k=>v[k as keyof Credentials]===prev[k as keyof Credentials]))return {configured:true,unchanged:true};
 if(await pendingOrders(e,t,m))throw new V2Error("PENDING_PAYMENT_CREDENTIAL_CHANGE_BLOCKED",409);
 const active=await one(e,"SELECT 1 FROM bkash_v2_token WHERE lease_until_ms>? LIMIT 1",clock());if(active)throw new V2Error("TOKEN_CALL_IN_PROGRESS",409);
 const iv=crypto.getRandomValues(new Uint8Array(12)),cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:aad(t,m)},await key(e),enc.encode(JSON.stringify(v)));
 // Clear encrypted cached token only when the effective credential identity is unchanged.
 // Retain the two-call rate-limit timestamps; never manufacture a fresh budget.
 let scope:string|null=null;

 // Saving credentials is independent of provider endpoint readiness. A configured
 // profile is not a verified connection; an absent endpoint must not prevent the
 // owner from storing credentials. The revision fence in getV2Token remains active.
 try{
  const endpoint=m==="live"?(await liveEndpoint(e,t)).baseUrl:e.BKASH_V2_ENVIRONMENT===m?e.BKASH_V2_BASE_URL:e.BKASH_V2_SANDBOX_BASE_URL;
  if(endpoint)scope=await digest(JSON.stringify([m,new URL(endpoint).href.replace(/\/$/,"").replace(/\/v2$/,"/v2/tokenized-checkout"),v.username,v.appKey]));
 }catch{/* invalid endpoint is reported by Connection, not Save */}
 const updatedAt=clock();
 const writes=[e.DB.prepare("INSERT INTO bkash_v2_credential_vault(tenant_id,environment,ciphertext,iv,updated_at_ms) VALUES(?,?,?,?,?) ON CONFLICT(tenant_id,environment) DO UPDATE SET ciphertext=excluded.ciphertext,iv=excluded.iv,updated_at_ms=excluded.updated_at_ms").bind(t,m,b64(cipher),b64(iv),updatedAt)];
 if(scope)writes.push(e.DB.prepare("UPDATE bkash_v2_token SET ciphertext=NULL,iv=NULL,expires_at_ms=0 WHERE scope=? AND lease_until_ms<=?").bind(scope,updatedAt));
 if(staffId!==undefined)writes.push(e.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,'payments.bkash_v2.credentials_saved','payments','bkash_v2_profile',?,?)").bind(staffId,t+":"+m,JSON.stringify({environment:m,configured:true,updatedAt})));
 const results=await e.DB.batch(writes);
 if(results.some(r=>(r as {success?:boolean}).success===false))throw new V2Error("CREDENTIAL_VAULT_WRITE_UNCONFIRMED",503);
 const saved=await readCredentialRecord(e,t,m);
 if(!saved||saved.updatedAt!==updatedAt||!Object.keys(v).every(k=>v[k as keyof Credentials]===saved.credentials[k as keyof Credentials]))throw new V2Error("CREDENTIAL_VAULT_READBACK_UNCONFIRMED",503);
 return {configured:true,unchanged:false,updatedAt};
}
export async function activeMode(e:VaultEnv,t:string):Promise<Mode>{
 const row=await one<{environment:Mode}>(e,"SELECT environment FROM bkash_v2_mode_control WHERE tenant_id=?",t);
 return row?.environment??(e.BKASH_V2_ENVIRONMENT==="live"?"live":"sandbox");
}
export async function profileEnv(e:VaultEnv,t:string,m:Mode,withCredentials=true):Promise<V2Env>{
 if(m==="live"&&e.BKASH_V2_STAGE_ONLY==="true")throw new V2Error("PREVIEW_SANDBOX_ONLY",403);
 const same=e.BKASH_V2_ENVIRONMENT===m,live=m==="live"?await liveEndpoint(e,t):null;
 const profile:V2Env={...e,BKASH_V2_ENVIRONMENT:m,
  BKASH_V2_BASE_URL:live?.baseUrl??(same?e.BKASH_V2_BASE_URL:e.BKASH_V2_SANDBOX_BASE_URL),
  BKASH_V2_API_HOST:live?.apiHost??(same?e.BKASH_V2_API_HOST:e.BKASH_V2_SANDBOX_API_HOST),
  BKASH_V2_CHECKOUT_HOSTS:live?.checkoutHosts??(same?e.BKASH_V2_CHECKOUT_HOSTS:e.BKASH_V2_SANDBOX_CHECKOUT_HOSTS),
  BKASH_V2_EVIDENCE:m==="sandbox"?e.BKASH_V2_EVIDENCE:"false",
  BKASH_V2_AUTH_STYLE:live?.authStyle??e.BKASH_V2_AUTH_STYLE,
  BKASH_V2_QUERY_PATH:!same&&m==="live"?e.BKASH_V2_LIVE_QUERY_PATH:e.BKASH_V2_QUERY_PATH,
  BKASH_V2_APP_KEY:same?e.BKASH_V2_APP_KEY:undefined,BKASH_V2_APP_SECRET:same?e.BKASH_V2_APP_SECRET:undefined,
  BKASH_V2_USERNAME:same?e.BKASH_V2_USERNAME:undefined,BKASH_V2_PASSWORD:same?e.BKASH_V2_PASSWORD:undefined};
 if(!profile.BKASH_V2_BASE_URL||!profile.BKASH_V2_API_HOST||!profile.BKASH_V2_CHECKOUT_HOSTS)throw new V2Error("ENVIRONMENT_ENDPOINT_CONFIG_REQUIRED",503);
 if(m==="live"){const setting=await one<{merchant_account_id:number|null}>(e,"SELECT merchant_account_id FROM bkash_v2_settings WHERE tenant_id=? AND environment='live'",t);profile.BKASH_V2_MERCHANT_ACCOUNT_ID=setting?.merchant_account_id?String(setting.merchant_account_id):e.BKASH_V2_MERCHANT_ACCOUNT_ID;}
 if(withCredentials){const record=await readCredentialRecord(e,t,m);if(record){const v=record.credentials;Object.assign(profile,{BKASH_V2_CREDENTIAL_UPDATED_AT_MS:record.updatedAt,BKASH_V2_USERNAME:v.username,BKASH_V2_PASSWORD:v.password,BKASH_V2_APP_KEY:v.appKey,BKASH_V2_APP_SECRET:v.appSecret});}}
 return profile;
}
export async function setMode(e:VaultEnv,t:string,m:Mode){
 if(m==="live"&&e.BKASH_V2_STAGE_ONLY==="true")throw new V2Error("PREVIEW_SANDBOX_ONLY",403);
 if(!(await configuredProfiles(e,t))[m].configured)throw new V2Error("V2_NOT_CONFIGURED",503);
 if(await activeMode(e,t)===m){const row=await one<{enabled:number}>(e,"SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id=?",t);return {environment:m,enabled:row?.enabled===1};}
 await e.DB.batch([e.DB.prepare("INSERT INTO bkash_v2_mode_control(tenant_id,environment,enabled,updated_at_ms) VALUES(?,?,0,?) ON CONFLICT(tenant_id) DO UPDATE SET environment=excluded.environment,enabled=0,updated_at_ms=excluded.updated_at_ms").bind(t,m,clock()),e.DB.prepare("UPDATE bkash_v2_erp_test_control SET enabled=0 WHERE tenant_id=?").bind(t)]);
 return {environment:m,enabled:false};
}
export async function configuredProfiles(e:VaultEnv,t:string){
 const rows=await all<{environment:Mode;updated_at_ms:number}>(e,"SELECT environment,updated_at_ms FROM bkash_v2_credential_vault WHERE tenant_id=?",t);
 return Object.fromEntries((["sandbox","live"] as const).map(m=>[m,{configured:rows.some(r=>r.environment===m)||(e.BKASH_V2_ENVIRONMENT===m&&!!(e.BKASH_V2_APP_KEY&&e.BKASH_V2_APP_SECRET&&e.BKASH_V2_USERNAME&&e.BKASH_V2_PASSWORD)),updatedAt:rows.find(r=>r.environment===m)?.updated_at_ms??null}]));
}

/** Connection status distinguishes a valid encrypted cache from a new remote check. */
export type V2ConnectionObservation={status:"connected"|"not_connected"|"cached";checkedAt:string;providerCheckedAt?:string;expiresAtMs?:number;detail:string;source:string;revision:number|null;endpoint?:string};
export async function v2ConnectionObservations(e:VaultEnv,t:string){
 const profiles=await configuredProfiles(e,t);
 const result:Record<Mode,V2ConnectionObservation|null>={sandbox:null,live:null};
 for(const m of ["sandbox","live"] as const){
  const rows=await all<{after_json:string}>(e,"SELECT after_json FROM erp_audit_logs WHERE action='payments.bkash_v2.connection_test' AND entity_type='bkash_v2_profile' AND entity_id=? AND json_valid(after_json) ORDER BY id DESC LIMIT 20",t+":"+m);
  const endpoint=m==="live"?(await liveEndpoint(e,t)).baseUrl:undefined;
  const valid=rows.map(row=>JSON.parse(row.after_json) as V2ConnectionObservation).filter(x=>x.revision===profiles[m].updatedAt&&(m!=="live"||x.endpoint===endpoint));
  const newest=valid[0];
  const cache=profiles[m].configured?await profileEnv(e,t,m).then(validCachedV2TokenInfo).catch(()=>null):null;
  const lastRemote=valid.find(x=>x.source==="provider"&&x.status==="connected");
  if(cache){
   const remote=newest?.source==="provider"&&newest.status==="connected";
   result[m]={status:"connected",source:remote?"provider":"cached",checkedAt:newest?.checkedAt??"",providerCheckedAt:lastRemote?.checkedAt,expiresAtMs:cache.expiresAtMs,detail:remote?"Provider token response verified":"Valid cached token — no new provider request",revision:profiles[m].updatedAt,endpoint};
  }else if(newest){
   result[m]=newest.status==="connected"||newest.status==="cached"?{...newest,status:"not_connected",detail:"Cached token expired or unavailable — Test Connection to renew",providerCheckedAt:lastRemote?.checkedAt}:newest;
  }
 }
 return result;
}

export type V2ProfilePreference={environment:Mode;desiredEnabled:boolean};
const preferenceKey=(t:string)=>"payments:bkash-v2:profile-preference:"+t;
export async function readV2Preference(e:VaultEnv,t:string):Promise<V2ProfilePreference|null>{
 const v=await e.CACHE.get<V2ProfilePreference>(preferenceKey(t),"json");
 return v&&(v.environment==="sandbox"||v.environment==="live")&&typeof v.desiredEnabled==="boolean"?v:null;
}
export async function saveV2Preference(e:VaultEnv,t:string,p:V2ProfilePreference){
 await e.CACHE.put(preferenceKey(t),JSON.stringify(p));
 return p;
}
