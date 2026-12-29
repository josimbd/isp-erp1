import {digestHex} from "../auth.server";
import {encryptMerchant} from "../payment-merchant-vault.server";
import {aiCommandFail,ensureAiSettings,requireAiSchema,type AiCommandScope} from "./identity.server";

import {aiProviderPresets,canonicalPublicHttps} from "./compatible-connector-policy";

const tiers={LOCAL_RULES:1,CLOUDFLARE_WORKERS_AI:2,GITHUB_COPILOT_SDK:3,GEMINI:4,OPENAI:4,ANTHROPIC:4,DEEPSEEK:4,GROQ:4,OPENROUTER:4,OPENAI_COMPATIBLE:4,CUSTOM_HTTPS:4,GOOGLE_ANTIGRAVITY:4} as const;
type Adapter=keyof typeof tiers;
type Provider={
 provider_id:string;display_name:string;tier:number;adapter_kind:Adapter;priority:number;
 enabled:number;billing_mode:string;model_ref:string|null;approved_endpoint_ref:string|null;
 endpoint_url:string|null;allowed_capabilities_json:string;quota_scope_ref:string|null;verification_state:string;revision:number;verified_at_ms:number|null;
};
const projection="provider_id,display_name,tier,adapter_kind,priority,enabled,billing_mode,model_ref,approved_endpoint_ref,endpoint_url,allowed_capabilities_json,quota_scope_ref,verification_state,revision,verified_at_ms";
const requireChange=(result:D1Result)=>{if(result.meta.changes!==1)throw aiCommandFail(409,"Provider changed; reload");};
const allowed=(input:Record<string,unknown>,keys:string[])=>{
 if(Object.keys(input).some(key=>!keys.includes(key)))throw aiCommandFail(400,"Unsupported provider field");
};
export async function aiCommandProviders(scope:AiCommandScope){
 if(!scope.installed)return [];
 const rows=await scope.db.prepare(`SELECT ${projection},EXISTS(SELECT 1 FROM ai_provider_credentials c WHERE c.tenant_id=p.tenant_id AND c.provider_id=p.provider_id AND c.revoked_at IS NULL) AS credential_configured FROM ai_provider_configs p WHERE tenant_id=? AND retired_at IS NULL ORDER BY priority`).bind(scope.tenant).all<Provider & {credential_configured:number}>();
 const now=Date.now();
 const quotas=await scope.db.prepare("SELECT provider_id,metric,window_start_ms,window_end_ms,local_cap,local_used,reserved_units,provider_limit,provider_used,meter_state,provider_observed_at_ms FROM ai_provider_quota_windows WHERE tenant_id=? AND window_start_ms<=? AND window_end_ms>? ORDER BY provider_id,metric").bind(scope.tenant,now,now).all<Record<string,unknown>>();
 return rows.results.map(provider=>({...provider,preset:aiProviderPresets.find(p=>p.adapter_kind===provider.adapter_kind),allowed_capabilities:JSON.parse(provider.allowed_capabilities_json??"[]"),quotas:quotas.results.filter(q=>q.provider_id===provider.provider_id)}));
}
function str(value:unknown,max:number,optional=false):string|null{
 if(value===undefined||value===null||value===""){if(optional)return null;throw aiCommandFail(400,"Required provider field");}
 if(typeof value!=="string"||!value.trim()||value.trim().length>max||/[\u0000-\u001f\u007f]/.test(value))throw aiCommandFail(400,"Invalid provider text");
 return value.trim();
}
function ref(value:unknown):string|null{
 const v=str(value,180,true);
 // References identify server-approved records; they are not arbitrary network URLs.
 if(v!==null&&!/^[A-Za-z0-9][A-Za-z0-9_.:/@-]*$/.test(v))throw aiCommandFail(400,"Invalid provider reference");
 if(v!==null&&v.includes("://"))throw aiCommandFail(400,"Use an approved reference, not a URL");
 return v;
}
const capabilityKeys=["READ_DIAGNOSTIC","DRAFT_SUPPORT","DRAFT_OUTAGE","DRAFT_GUIDE","DRAFT_RELEASE"] as const;
function endpoint(value:unknown):string|null{
 const v=str(value,500,true);if(!v)return null;
 try{return canonicalPublicHttps(v).href;
 }catch{throw aiCommandFail(400,"Public HTTPS endpoint metadata only; no credentials, query string or IP address");}
}
function capabilities(raw:unknown):string{
 if(!Array.isArray(raw)||raw.length>capabilityKeys.length||new Set(raw).size!==raw.length||raw.some(v=>!capabilityKeys.includes(v as typeof capabilityKeys[number])))throw aiCommandFail(400,"Invalid provider capability");
 return JSON.stringify(raw);
}
function flag(value:unknown,fallback=0){
 if(value===undefined)return fallback;
 if(value===true||value===1)return 1;
 if(value===false||value===0)return 0;
 throw aiCommandFail(400,"Invalid provider switch");
}
async function find(scope:AiCommandScope,input:Record<string,unknown>){
 const id=str(input.provider_id,80)!;
 if(!Number.isSafeInteger(input.revision)||Number(input.revision)<1)throw aiCommandFail(400,"Provider revision required");
 const provider=await scope.db.prepare(`SELECT ${projection} FROM ai_provider_configs WHERE tenant_id=? AND provider_id=? AND retired_at IS NULL`).bind(scope.tenant,id).first<Provider>();
 if(!provider)throw aiCommandFail(404,"Provider not found");
 if(provider.revision!==input.revision)throw aiCommandFail(409,"Provider changed; reload");
 return provider;
}
function profile(input:Record<string,unknown>,row?:Provider){
 const adapter=(input.adapter_kind??row?.adapter_kind);
 if(typeof adapter!=="string"||!Object.hasOwn(tiers,adapter))throw aiCommandFail(400,"Unsupported AI adapter");
 if(row&&adapter!==row.adapter_kind)throw aiCommandFail(409,"Create a separate provider to change adapter identity");
 const kind=adapter as Adapter,tier=tiers[kind];
 if(input.tier!==undefined&&input.tier!==tier)throw aiCommandFail(400,"Adapter tier mismatch");
 const local=kind==="LOCAL_RULES";
 const display_name=str(input.display_name??row?.display_name,120)!;
 const billing_mode=input.billing_mode??row?.billing_mode??(local?"LOCAL_ZERO_EXTERNAL_COST":"UNKNOWN");
 if(typeof billing_mode!=="string"||!(local?["LOCAL_ZERO_EXTERNAL_COST"]:["UNKNOWN","FREE_ONLY","PAID_ALLOWED"]).includes(billing_mode))throw aiCommandFail(400,"Invalid provider billing mode");
 const model_ref=Object.hasOwn(input,"model_ref")?ref(input.model_ref):row?.model_ref??null;
 const approved_endpoint_ref=Object.hasOwn(input,"approved_endpoint_ref")?ref(input.approved_endpoint_ref):row?.approved_endpoint_ref??null;
 const endpoint_url=Object.hasOwn(input,"endpoint_url")?endpoint(input.endpoint_url):row?.endpoint_url??null;
 const allowed_capabilities_json=Object.hasOwn(input,"allowed_capabilities")?capabilities(input.allowed_capabilities):row?.allowed_capabilities_json??"[]";
 if((local&&(approved_endpoint_ref||endpoint_url))||(kind==="GOOGLE_ANTIGRAVITY"&&(approved_endpoint_ref||endpoint_url||model_ref||allowed_capabilities_json!=="[]"))||(["CUSTOM_HTTPS","OPENAI_COMPATIBLE"].includes(kind)&&!approved_endpoint_ref&&!endpoint_url))throw aiCommandFail(400,"Invalid approved endpoint reference");
 const enabled=flag(input.enabled,row?.enabled??0);
 if(enabled&&!local)throw aiCommandFail(409,"External provider verification is unavailable");
 return {kind,tier,display_name,billing_mode,model_ref,approved_endpoint_ref,endpoint_url,allowed_capabilities_json,enabled,local};
}
const profileKeys=["display_name","tier","adapter_kind","billing_mode","model_ref","approved_endpoint_ref","endpoint_url","allowed_capabilities","enabled"];
export async function applyAiProviderOperation(scope:AiCommandScope,input:Record<string,unknown>){
 requireAiSchema(scope);
 const db=scope.db,tenant=scope.tenant,op=input.operation,actorRef="staff:"+scope.actor.staffId;
 if(op==="create"){
  allowed(input,["operation",...profileKeys]);const p=profile(input);
  await ensureAiSettings(scope);
  const result=await db.prepare(`INSERT INTO ai_provider_configs(tenant_id,provider_id,display_name,tier,adapter_kind,priority,enabled,billing_mode,model_ref,approved_endpoint_ref,endpoint_url,allowed_capabilities_json,verification_state,verified_at_ms,updated_actor_ref)
   SELECT ?,?,?,?,?,COALESCE(MAX(priority),0)+1,?,?,?,?,?,?,?,?,? FROM ai_provider_configs WHERE tenant_id=? AND retired_at IS NULL HAVING COUNT(*)<100`).bind(tenant,crypto.randomUUID(),p.display_name,p.tier,p.kind,p.enabled,p.billing_mode,p.model_ref,p.approved_endpoint_ref,p.endpoint_url,p.allowed_capabilities_json,p.local?"VERIFIED":"UNVERIFIED",p.local?Date.now():null,actorRef,tenant).run();
  requireChange(result);return;
 }
 if(op==="reorder"){
  allowed(input,["operation","revision","provider_ids"]);
  if(input.revision!==scope.settings.revision||!Array.isArray(input.provider_ids)||input.provider_ids.length>100||!input.provider_ids.every(id=>typeof id==="string"&&id.length>0&&id.length<=80)||new Set(input.provider_ids).size!==input.provider_ids.length)
   throw aiCommandFail(400,"Invalid provider order or stale settings");
  const order=input.provider_ids as string[];
  if(!order.length)return;
  const ids=JSON.stringify(order);
  // Two-stage renumbering is atomic in D1 batch and avoids the active priority unique index.
  // Match exact tenant active set and config revision before staging any row.
  const temp=1000000;
  const changes=await db.batch([
   db.prepare(`UPDATE ai_provider_configs SET priority=priority+? WHERE tenant_id=? AND retired_at IS NULL AND priority<?
     AND (SELECT COUNT(*) FROM ai_provider_configs WHERE tenant_id=? AND retired_at IS NULL)=?
     AND (SELECT COUNT(*) FROM ai_provider_configs WHERE tenant_id=? AND retired_at IS NULL AND provider_id IN(SELECT value FROM json_each(?)))=?
     AND EXISTS(SELECT 1 FROM ai_command_settings WHERE tenant_id=? AND revision=?)`)
    .bind(temp,tenant,temp,tenant,order.length,tenant,ids,order.length,tenant,scope.settings.revision),
   db.prepare("UPDATE ai_command_settings SET updated_actor_ref=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND revision=? AND (SELECT COUNT(*) FROM ai_provider_configs WHERE tenant_id=? AND retired_at IS NULL AND priority>?)=?").bind(actorRef,tenant,scope.settings.revision,tenant,temp,order.length),
   db.prepare(`UPDATE ai_provider_configs SET priority=1+(SELECT CAST(key AS INTEGER) FROM json_each(?) WHERE value=provider_id),updated_actor_ref=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND retired_at IS NULL AND priority>?`)
    .bind(ids,actorRef,tenant,temp),
  ]);
  if(changes[0].meta.changes!==order.length||changes[1].meta.changes!==1||changes[2].meta.changes!==order.length)throw aiCommandFail(409,"Provider list changed; reload");
  return;
 }
 if(!["update","retire","credential","quota"].includes(String(op)))throw aiCommandFail(400,"Unknown provider operation");
 const row=await find(scope,input);
 if(op==="quota"){
  allowed(input,["operation","provider_id","revision","metric","local_cap","window_start_ms","window_end_ms"]);
  const metric=String(input.metric),cap=input.local_cap,start=input.window_start_ms,end=input.window_end_ms;
  if(!["REQUEST","INPUT_TOKEN","OUTPUT_TOKEN","NEURON","USD_MICROS","LOCAL_REQUEST"].includes(metric)||typeof cap!=="number"||typeof start!=="number"||typeof end!=="number"||![cap,start,end].every(Number.isSafeInteger)||cap<0||start<0||end<=start||end-start>366*86400000||(row.adapter_kind==="LOCAL_RULES"&&metric!=="LOCAL_REQUEST"))throw aiCommandFail(400,"Invalid local quota cap or window");
  const writes=await db.batch([
   db.prepare(`INSERT INTO ai_provider_quota_windows(tenant_id,provider_id,metric,window_start_ms,window_end_ms,local_cap,meter_state)
    SELECT ?,?,?,?,?,?,'LOCAL_ONLY' WHERE EXISTS(SELECT 1 FROM ai_provider_configs WHERE tenant_id=? AND provider_id=? AND revision=? AND retired_at IS NULL)
    ON CONFLICT(tenant_id,provider_id,metric,window_start_ms) DO UPDATE SET local_cap=excluded.local_cap WHERE window_end_ms=excluded.window_end_ms AND local_used+reserved_units<=excluded.local_cap`).bind(tenant,row.provider_id,metric,start,end,cap,tenant,row.provider_id,row.revision),
   db.prepare("UPDATE ai_provider_configs SET updated_actor_ref=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND provider_id=? AND revision=? AND changes()=1").bind(actorRef,tenant,row.provider_id,row.revision),
   db.prepare("INSERT INTO ai_config_events(tenant_id,event_id,event_type,actor_ref,provider_id,revision) VALUES(CASE WHEN changes()=1 THEN ? ELSE NULL END,lower(hex(randomblob(16))),'QUOTA_CAP_CONFIGURED',?,?,?)").bind(tenant,actorRef,row.provider_id,row.revision+1)
  ]);requireChange(writes[1]);return;
 }
 if(op==="update"){
  allowed(input,["operation","provider_id","revision",...profileKeys]);const p=profile(input,row);
  const identityChanged=p.model_ref!==row.model_ref||p.approved_endpoint_ref!==row.approved_endpoint_ref||p.billing_mode!==row.billing_mode||p.endpoint_url!==row.endpoint_url;
  const result=await db.batch([
   ...(identityChanged?[db.prepare("UPDATE ai_provider_credentials SET enabled=0,revoked_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND provider_id=? AND revoked_at IS NULL AND EXISTS(SELECT 1 FROM ai_provider_configs WHERE tenant_id=? AND provider_id=? AND revision=? AND retired_at IS NULL)").bind(tenant,row.provider_id,tenant,row.provider_id,row.revision)]:[]),
   db.prepare(`UPDATE ai_provider_configs SET display_name=?,enabled=?,billing_mode=?,model_ref=?,approved_endpoint_ref=?,endpoint_url=?,allowed_capabilities_json=?,quota_scope_ref=?,verification_state=?,verified_at_ms=?,updated_actor_ref=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP
    WHERE tenant_id=? AND provider_id=? AND revision=? AND retired_at IS NULL`).bind(p.display_name,p.enabled,p.billing_mode,p.model_ref,p.approved_endpoint_ref,p.endpoint_url,p.allowed_capabilities_json,p.local||identityChanged?null:row.quota_scope_ref,p.local?"VERIFIED":"UNVERIFIED",p.local?Date.now():null,actorRef,tenant,row.provider_id,row.revision),
  ]);requireChange(result[result.length-1]);return;
 }
 if(op==="retire"){
  allowed(input,["operation","provider_id","revision"]);
  const result=await db.batch([
   db.prepare("UPDATE ai_provider_credentials SET enabled=0,revoked_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND provider_id=? AND revoked_at IS NULL AND EXISTS(SELECT 1 FROM ai_provider_configs WHERE tenant_id=? AND provider_id=? AND revision=? AND retired_at IS NULL)").bind(tenant,row.provider_id,tenant,row.provider_id,row.revision),
   db.prepare("UPDATE ai_provider_configs SET enabled=0,retired_at=CURRENT_TIMESTAMP,updated_actor_ref=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND provider_id=? AND revision=? AND retired_at IS NULL").bind(actorRef,tenant,row.provider_id,row.revision),
  ]);requireChange(result[1]);return;
 }
 allowed(input,["operation","provider_id","revision","credentials"]);
 if(row.adapter_kind==="LOCAL_RULES"||row.adapter_kind==="GOOGLE_ANTIGRAVITY")throw aiCommandFail(400,"This provider has no supported credential interface");
 const key=scope.env.AI_VAULT_ROOT_KEY;
 if(!key||!/^[a-f0-9]{64}$/i.test(key))throw aiCommandFail(503,"Dedicated AI credential vault not configured");
 const credentials=input.credentials;
 if(!credentials||typeof credentials!=="object"||Array.isArray(credentials))throw aiCommandFail(400,"Invalid credential object");
 const entries=Object.entries(credentials);
 if(!entries.length||entries.length>8||entries.some(([name,value])=>!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name)||!["api_key","token","user_id","account_id","project_id"].includes(name)||typeof value!=="string"||!value.trim()||value.length>4096||/[\u0000-\u001f\u007f]/.test(value)))throw aiCommandFail(400,"Invalid credential fields");
 const counter=await db.prepare("SELECT COALESCE(MAX(credential_version),0)+1 AS version FROM ai_provider_credentials WHERE tenant_id=? AND provider_id=?").bind(tenant,row.provider_id).first<{version:number}>();
 const version=counter?.version;
 if(!version||!Number.isSafeInteger(version))throw aiCommandFail(503,"Credential version unavailable");
 // Scope includes endpoint and model identities, their revision, credential version and the verified installation/tenant.
 const endpointRevision=await digestHex(JSON.stringify([row.adapter_kind,row.approved_endpoint_ref,row.endpoint_url,row.model_ref,row.billing_mode]));
 const aad=["ai-command-v1",tenant,row.provider_id,row.adapter_kind,endpointRevision,version];
 const [encrypted,scopeDigest]=await Promise.all([encryptMerchant(Object.fromEntries(entries),key,aad),digestHex(JSON.stringify(aad))]);
 const result=await db.batch([
  db.prepare("UPDATE ai_provider_credentials SET enabled=0,revoked_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND provider_id=? AND revoked_at IS NULL AND EXISTS(SELECT 1 FROM ai_provider_configs WHERE tenant_id=? AND provider_id=? AND revision=? AND retired_at IS NULL)").bind(tenant,row.provider_id,tenant,row.provider_id,row.revision),
  db.prepare(`INSERT INTO ai_provider_credentials(tenant_id,provider_id,credential_version,encrypted_credentials,encryption_iv,key_version,scope_digest,stored_actor_ref,enabled)
    SELECT ?,?,?,?,?,?,?,?,0 WHERE EXISTS(SELECT 1 FROM ai_provider_configs WHERE tenant_id=? AND provider_id=? AND revision=? AND retired_at IS NULL)`).bind(tenant,row.provider_id,version,encrypted.encrypted_credentials,encrypted.encryption_iv,"ai-v1",scopeDigest,actorRef,tenant,row.provider_id,row.revision),
  db.prepare("UPDATE ai_provider_configs SET enabled=0,verification_state='UNVERIFIED',verified_at_ms=NULL,quota_scope_ref=NULL,updated_actor_ref=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND provider_id=? AND revision=? AND retired_at IS NULL").bind(actorRef,tenant,row.provider_id,row.revision),
 ]);requireChange(result[1]);requireChange(result[2]);
}
