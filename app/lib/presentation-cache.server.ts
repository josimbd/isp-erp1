import {appearanceKey, groups, hydrateConnectionAppearance, validAppearance, type Appearance} from "./erp-appearance";
import {installationTenant} from "./installation-identity.server";
import type {PaymentPolicyEnv} from "./payment-tenant-policy.server";

const revisionPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fields=new Set(["revision","light","dark","hiddenHelp","studio","connectionButton","connectionButtonOverrides"]);
const maxBytes=16_384;
const ttl=60;
const cacheBudgetMs=3000;
async function boundedCache<T>(operation:()=>Promise<T>,deadline:number):Promise<T>{
 let timer:ReturnType<typeof setTimeout>|undefined;
 try{const remaining=deadline-Date.now();if(remaining<=0)throw Error("Cache budget exhausted");
  return await Promise.race([operation(),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error("Cache unavailable")),remaining);})]);
 }finally{if(timer!==undefined)clearTimeout(timer);}
}
type Env=PaymentPolicyEnv&{CACHE?:KVNamespace};
export function globalAppearance(value:unknown,revision:string):value is Appearance{
 if(!revisionPattern.test(revision)||!validAppearance(value)||value.revision!==revision)return false;
 if(!Object.keys(value).every(k=>fields.has(k))||(value.hiddenHelp?.length??0)>0)return false;
 // Never put arbitrary field/item selectors, help paths, labels, branding,
 // visibility, staff data or financial/settings payloads into shared KV.
 if(![value.light,value.dark].every(p=>Object.keys(p).every(k=>Object.hasOwn(groups,k))))return false;
 return new TextEncoder().encode(JSON.stringify(value)).length<=maxBytes;
}
async function live(db:D1Database){
 const row=await db.prepare("SELECT value FROM settings WHERE key=?").bind(appearanceKey).first<{value:string}>();
 if(!row)return null;
 const value:unknown=JSON.parse(row.value);
 return validAppearance(value)?value:null;
}
/** Both existing Appearance Studio writers mint a new UUID on every save.
 * A strong D1 revision read fences KV; authorization and menu projection are
 * never cached. Unsupported or field-specific appearances use the live read.
 */
export async function readShellAppearanceSnapshot(env:Env):Promise<{canonical:Appearance;hydrated:Appearance}|null>{
 const snapshot=(value:Appearance|null)=>value?{canonical:value,hydrated:hydrateConnectionAppearance(value)}:null;
 try{
  if(!env.PAYMENT_POLICY_MODE||!env.CACHE)return await live(env.DB).then(snapshot);
  const tenant=await installationTenant(env),kv=env.CACHE;
  const row=await env.DB.prepare("SELECT CASE WHEN json_valid(value) THEN json_extract(value,'$.revision') ELSE NULL END AS revision FROM settings WHERE key=?")
   .bind(appearanceKey).first<{revision:string|null}>().catch(()=>null);
  const revision=row?.revision;
  if(!revision||!revisionPattern.test(revision))return await live(env.DB).then(snapshot);
  const key="erp:presentation:v1:"+encodeURIComponent(tenant)+":appearance:"+revision;
  const deadline=Date.now()+cacheBudgetMs;
  try{
   const stored=await boundedCache(()=>kv.get(key,"text"),deadline);
   if(stored&&stored.length<=maxBytes){
    const value:unknown=JSON.parse(stored);
    if(globalAppearance(value,revision))return snapshot(value);
   }
  }catch{/* KV is optional, never authority. */}
  const value=await live(env.DB);
  // A concurrent save can change the revision between the metadata and full
  // read; return the new live value but never poison the previous key.
  if(value&&globalAppearance(value,revision))try{
   await boundedCache(()=>kv.put(key,JSON.stringify(value),{expirationTtl:ttl}),deadline);
  }catch{/* A cache outage cannot fail the page. */}
  return snapshot(value);
 }catch{return null;}
}

export async function readShellAppearance(env:Env):Promise<Appearance|null>{return (await readShellAppearanceSnapshot(env))?.hydrated??null;}
