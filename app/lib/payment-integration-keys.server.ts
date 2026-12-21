// Scoped external credentials, distinct from all provider/merchant secrets.
// No payment, billing, proxy or credential mutation via an external key.
import {digestHex,hasPermission,safeSecretEqual,verifyPassword} from "./auth.server";
import {access,openSecret,randomToken,seal,jsonHeaders} from "./payments-suite-control.server";
import {paymentPortalTenant,permitsFeature,permitsGateway,readPaymentPolicy} from "./payment-tenant-policy.server";
import type {SuiteEnv} from "./payments-suite-policy.server";

type Kind="api"|"webhook";
export type IntegrationKeyMeta={id:string;label:string;kind:Kind;createdAt:number;expiresAt:number;revokedAt:number|null};
type Stored={meta:IntegrationKeyMeta;digest?:string;box?:{encrypted_credentials:string;encryption_iv:string}};
const prefix=(t:string)=>"payments:integration-key:v1:"+t+":";
const validId=(id:string)=>/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id);
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:jsonHeaders});
const active=(x:Stored|null,kind:Kind)=>!!x&&x.meta.kind===kind&&x.meta.revokedAt===null&&x.meta.expiresAt>Date.now()&&!!x.box&&!!x.digest;
const scrub=(x:Stored)=>x.meta;
const read=async(e:SuiteEnv,t:string,id:string)=>{
 if(!validId(id))return null;
 const row=await e.DB.prepare("SELECT value FROM settings WHERE key=?").bind(prefix(t)+id).first<{value:string}>();
 if(!row)return null;
 const item=JSON.parse(row.value) as Stored;
 if(item.meta?.id!==id)return null;
 return {item,raw:row.value};
};
const secret=async(e:SuiteEnv,t:string,x:Stored)=>openSecret(e,t,"integration:"+x.meta.id,x.box!.encrypted_credentials,x.box!.encryption_iv);
const webhookAllowed=async(e:SuiteEnv)=>{const p=await readPaymentPolicy(e);return permitsFeature(p,"paybill_webhook")&&permitsGateway(p,"merchant_webhook");};
const metadata=async(e:SuiteEnv,t:string)=>(await e.DB.prepare("SELECT value FROM settings WHERE substr(key,1,?)=? ORDER BY (json_extract(value,'$.meta.revokedAt') IS NULL AND CAST(json_extract(value,'$.meta.expiresAt') AS INTEGER)>?) DESC,updated_at DESC LIMIT 100").bind(prefix(t).length,prefix(t),Date.now()).all<{value:string}>()).results.map(x=>scrub(JSON.parse(x.value) as Stored));
const audit=(e:SuiteEnv,staffId:number,op:string,id:string,kind:Kind)=>e.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) VALUES(?,?,'payments','integration_key',?,?)").bind(staffId,"payments.integration_key."+op,id,JSON.stringify({kind}));
async function reauth(e:SuiteEnv,t:string,staffId:number,password:string){
 if(!password||password.length>256)return false;
 const now=Date.now(),key="payments:integration-key-reauth:v1:"+t+":"+staffId;
 const q=await e.DB.prepare("INSERT INTO settings(key,value) VALUES(?,json_object('attempts',1,'until',?)) ON CONFLICT(key) DO UPDATE SET value=CASE WHEN CAST(json_extract(value,'$.until') AS INTEGER)<=? THEN excluded.value ELSE json_set(value,'$.attempts',min(7,CAST(json_extract(value,'$.attempts') AS INTEGER)+1)) END RETURNING value").bind(key,now+900000,now).first<{value:string}>();
 if(!q||Number(JSON.parse(q.value).attempts)>6)return false;
 const row=await e.DB.prepare("SELECT a.password_hash,a.password_salt,a.iterations FROM staff_auth a JOIN staff s ON s.id=a.staff_id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE a.staff_id=? AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1").bind(staffId).first<{password_hash:string;password_salt:string;iterations:number}>();
 if(!row||!await verifyPassword(password,row.password_hash,row.password_salt,row.iterations))return false;
 await e.DB.prepare("DELETE FROM settings WHERE key=?").bind(key).run();
 return true;
}
async function boundedJson(r:Request){
 const reader=r.body?.getReader();if(!reader)throw Error("JSON required");
 let size=0,body="";const decoder=new TextDecoder("utf-8",{fatal:true});
 try{for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>4096){await reader.cancel();throw Error("Request too large");}body+=decoder.decode(value,{stream:true});}body+=decoder.decode();return JSON.parse(body);}
 finally{reader.releaseLock();}
}
export async function manageIntegrationKeys(e:SuiteEnv,r:Request){
 try{
  if(!["GET","POST"].includes(r.method))return reply({error:"Method not allowed"},405);
  const ctx=await access(e,r,r.method==="POST"),t=ctx.tenant;
  if(!ctx.manage||!ctx.edit||!hasPermission(ctx.a,"payment.reveal_secret"))return reply({error:"Payment administrator and reveal permission required"},403);
  if(r.method==="GET")return reply({keys:await metadata(e,t)});
  if(!r.headers.get("content-type")?.startsWith("application/json"))return reply({error:"JSON required"},400);
  const v=await boundedJson(r);if(!v||typeof v!=="object")return reply({error:"Invalid request"},400);
  const op=String(v.op??""),id=String(v.id??"");
  if(!["create","reveal","revoke"].includes(op))return reply({error:"Invalid operation"},400);
  if(!await reauth(e,t,ctx.a.staffId,typeof v.password==="string"?v.password:""))return reply({error:"Admin password verification failed or too many attempts"},401);
  if(op==="create"){
   const label=String(v.label??"").trim(),kind=v.kind as Kind,days=Number(v.days);
   if(!label||label.length>80||/[\x00-\x1f\x7f]/.test(label)||!["api","webhook"].includes(kind)||![30,90,365].includes(days))return reply({error:"Valid name, scope and expiry required"},400);
   if(kind==="webhook"&&!await webhookAllowed(e))return reply({error:"Webhook permission required"},403);
   // Bound active credentials, with no changes to existing merchant vaults.
   const count=await e.DB.prepare("SELECT COUNT(*) AS n FROM settings WHERE substr(key,1,?)=? AND json_extract(value,'$.meta.revokedAt') IS NULL AND CAST(json_extract(value,'$.meta.expiresAt') AS INTEGER)>?").bind(prefix(t).length,prefix(t),Date.now()).first<{n:number}>();
   if(Number(count?.n)>=25)return reply({error:"Revoke an unused key first (25 active keys maximum)"},409);
   const keyId=crypto.randomUUID(),now=Date.now(),token="jpay_"+keyId+"."+randomToken();
   const meta:IntegrationKeyMeta={id:keyId,label,kind,createdAt:now,expiresAt:now+days*86400000,revokedAt:null};
   const item:Stored={meta,digest:await digestHex(token),box:await seal(e,t,"integration:"+keyId,token)};
   await e.DB.batch([e.DB.prepare("INSERT INTO settings(key,value) VALUES(?,?)").bind(prefix(t)+keyId,JSON.stringify(item)),audit(e,ctx.a.staffId,"created",keyId,kind)]);
   return reply({key:meta,token});
  }
  const row=await read(e,t,id);if(!row)return reply({error:"Key not found"},404);
  if(op==="reveal"){
   if(!active(row.item,row.item.meta.kind))return reply({error:"Key expired or revoked"},409);
   const token=await secret(e,t,row.item);
   if(!safeSecretEqual(await digestHex(token),row.item.digest!))return reply({error:"Key unavailable"},409);
   await audit(e,ctx.a.staffId,"revealed",id,row.item.meta.kind).run();
   return reply({key:row.item.meta,token});
  }
  if(row.item.meta.revokedAt!==null)return reply({key:row.item.meta});
  const revoked:Stored={meta:{...row.item.meta,revokedAt:Date.now()}};
  const changed=await e.DB.prepare("UPDATE settings SET value=?,updated_at=datetime('now') WHERE key=? AND value=?").bind(JSON.stringify(revoked),prefix(t)+id,row.raw).run();
  if(changed.meta.changes!==1)return reply({error:"Key changed; refresh"},409);
  await audit(e,ctx.a.staffId,"revoked",id,row.item.meta.kind).run();
  return reply({key:revoked.meta});
 }catch(error){if(error instanceof Response)return reply({error:"Payment permission or vault unavailable"},error.status);return reply({error:"Integration key service unavailable"},503);}
}
// A webhook token supplies an alternative signing key only. The existing
// authenticated delivery, idempotency, provider proof and settlement gates still run.
export async function webhookIntegrationSecret(e:SuiteEnv,t:string,id:string){
 if(paymentPortalTenant(e)!==t||!await webhookAllowed(e))return null;
 const row=await read(e,t,id);if(!row||!active(row.item,"webhook"))return null;
 const token=await secret(e,t,row.item);
 return safeSecretEqual(await digestHex(token),row.item.digest!)?token:null;
}
export async function integrationPing(e:SuiteEnv,r:Request){
 if(r.method!=="GET")return reply({error:"GET required"},405);
 const token=r.headers.get("authorization")?.match(/^Bearer (jpay_([a-f0-9-]{36})\.[a-f0-9]{64})$/);
 if(!token)return reply({error:"Unauthorized"},401);
 try{
  const t=paymentPortalTenant(e);if(!t||!permitsFeature(await readPaymentPolicy(e),"configure_credentials"))return reply({error:"Unauthorized"},401);
  const row=await read(e,t,token[2]);if(!row||!active(row.item,"api")||!safeSecretEqual(await digestHex(token[1]),row.item.digest!))return reply({error:"Unauthorized"},401);
  return reply({connected:true,scope:"payment.integration.ping"});
 }catch{return reply({error:"Service unavailable"},503);}
}
