// Metadata-only standalone trial policy. Caller MUST supply the trusted master
// actor OR the existing verified clientPrincipal; never derive either from HTTP.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLUG=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const DIGEST=/^[a-f0-9]{64}$/;
const enc=new TextEncoder();
const hex=buf=>Array.from(new Uint8Array(buf),x=>x.toString(16).padStart(2,"0")).join("");
const sha=async v=>hex(await crypto.subtle.digest("SHA-256",enc.encode(v)));
export const TRIAL_MS=30*24*60*60*1000;
export const CLAIM_MS=24*60*60*1000;
const membership="EXISTS(SELECT 1 FROM saas_client_memberships m WHERE m.tenant_id=? AND m.email=? AND m.enabled=1)";
const safeJSON=(reply,obj,status=200)=>reply(JSON.stringify(obj),status,{"Content-Type":"application/json; charset=utf-8"});
const makeToken=()=>hex(crypto.getRandomValues(new Uint8Array(32)));
async function pseudonym(env,principal,fingerprint){
 // Required dedicated stable 256-bit secret, provisioned only by approved owner
 // workflow. Never reuse an API token, nor create/rotate secret automatically.
 const secret=env.CACHE_TRIAL_HMAC_KEY;
 if(typeof secret!=="string"||!DIGEST.test(secret))throw Error("Trial pseudonym binding unavailable");
 const bytes=Uint8Array.from(secret.match(/../g),v=>parseInt(v,16));
 const key=await crypto.subtle.importKey("raw",bytes,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 const sign=async s=>hex(await crypto.subtle.sign("HMAC",key,enc.encode(s)));
 const account=await sign("cache-trial-account-v1\n"+principal.email.toLowerCase());
 const device=fingerprint?await sign("cache-trial-fingerprint-v1\n"+account+"\n"+fingerprint):null;
 return {account,device};
}
function formFields(form,keys){
 if([...form.keys()].length!==keys.length||keys.some(k=>form.getAll(k).length!==1)||[...form.keys()].some(k=>!keys.includes(k)))throw Error("Invalid fields");
 return Object.fromEntries(keys.map(k=>[k,form.get(k)]));
}
function revision(v){if(!/^[1-9][0-9]{0,15}$/.test(v)||!Number.isSafeInteger(Number(v)))throw Error("Invalid revision");return Number(v)}
const visible="claim_id,tenant_id,node_id,state,revision,requested_at_ms,claim_expires_at_ms,trial_started_at_ms,trial_expires_at_ms";
async function client(request,env,principal,reply,readForm){
 const db=env.CONTROL_DB,now=Date.now(),p=await pseudonym(env,principal);
 if(request.method==="GET"){
  const rows=await db.prepare("SELECT "+visible+" FROM saas_cache_trial_claims WHERE tenant_id=? AND account_digest=? AND "+membership+" ORDER BY requested_at_ms DESC LIMIT 100").bind(principal.tenant_id,p.account,principal.tenant_id,principal.email).all();
  return safeJSON(reply,{claims:rows.results,provisioning:false});
 }
 const form=await readForm(request,4096),intent=form.get("intent");
 if(intent==="request"){
  const f=formFields(form,["intent","node_id","fingerprint_digest"]);
  if(!UUID.test(f.node_id)||!DIGEST.test(f.fingerprint_digest))throw Error("Invalid node or fingerprint digest");
  const {account,device}=await pseudonym(env,principal,f.fingerprint_digest),token="trial_"+makeToken(),digest=await sha(token),id=crypto.randomUUID();
  const result=await db.prepare("INSERT INTO saas_cache_trial_claims(claim_id,tenant_id,node_id,account_digest,fingerprint_digest,claim_digest,requested_at_ms,claim_expires_at_ms,updated_at_ms,change_id) SELECT ?,?,?,?,?,?,?,?,?,? WHERE "+membership).bind(id,principal.tenant_id,f.node_id,account,device,digest,now,now+CLAIM_MS,now,crypto.randomUUID(),principal.tenant_id,principal.email).run();
  if(Number(result?.meta?.changes)!==1)return reply("Claim unavailable",409);
  return safeJSON(reply,{claim_id:id,claim_token:token,claim_expires_at_ms:now+CLAIM_MS,state:"pending",revision:1,provisioning:false},201);
 }
 if(!["redeem","cancel"].includes(intent))throw Error("Unknown claim operation");
 const f=formFields(form,intent==="redeem"?["intent","claim_id","revision","claim_token"]:["intent","claim_id","revision"]);
 if(!UUID.test(f.claim_id))throw Error("Invalid claim ID");
 const rev=revision(f.revision);let result;
 if(intent==="redeem"){
  if(!/^trial_[a-f0-9]{64}$/.test(f.claim_token))throw Error("Invalid claim proof");
  result=await db.prepare("UPDATE saas_cache_trial_claims SET state='redeemed',revision=revision+1,updated_at_ms=?,trial_started_at_ms=?,trial_expires_at_ms=?,change_id=? WHERE claim_id=? AND tenant_id=? AND account_digest=? AND claim_digest=? AND state='approved' AND revision=? AND claim_expires_at_ms>? AND "+membership).bind(now,now,now+TRIAL_MS,crypto.randomUUID(),f.claim_id,principal.tenant_id,p.account,await sha(f.claim_token),rev,now,principal.tenant_id,principal.email).run();
 }else{
  result=await db.prepare("UPDATE saas_cache_trial_claims SET state='cancelled',revision=revision+1,updated_at_ms=?,change_id=? WHERE claim_id=? AND tenant_id=? AND account_digest=? AND state IN ('pending','approved') AND revision=? AND "+membership).bind(now,crypto.randomUUID(),f.claim_id,principal.tenant_id,p.account,rev,principal.tenant_id,principal.email).run();
 }
 if(Number(result?.meta?.changes)!==1)return reply("Claim unavailable or changed",409);
 return safeJSON(reply,{claim_id:f.claim_id,state:intent==="redeem"?"redeemed":"cancelled",revision:rev+1,...(intent==="redeem"?{trial_expires_at_ms:now+TRIAL_MS}:{}),provisioning:false});
}
async function master(request,env,actor,reply,readForm){
 const db=env.CONTROL_DB,url=new URL(request.url),tenant=url.searchParams.get("tenant_id");
 if(!SLUG.test(tenant??"")||url.searchParams.getAll("tenant_id").length!==1)return reply("Invalid tenant",400);
 if(request.method==="GET"){
  const rows=await db.prepare("SELECT "+visible+" FROM saas_cache_trial_claims WHERE tenant_id=? ORDER BY requested_at_ms DESC LIMIT 100").bind(tenant).all();
  return safeJSON(reply,{claims:rows.results,provisioning:false});
 }
 const f=formFields(await readForm(request,4096),["intent","claim_id","revision"]);
 if(f.intent!=="approve"||!UUID.test(f.claim_id))throw Error("Invalid approval");
 const now=Date.now(),rev=revision(f.revision);
 // Account membership rechecked at consumption; the approval can never transfer
 // a claim, tenant, node or trial slot and does not grant runtime access itself.
 const result=await db.prepare("UPDATE saas_cache_trial_claims SET state='approved',revision=revision+1,approved_by=?,updated_at_ms=?,change_id=? WHERE claim_id=? AND tenant_id=? AND state='pending' AND revision=? AND claim_expires_at_ms>?").bind("access-email:"+actor,now,crypto.randomUUID(),f.claim_id,tenant,rev,now).run();
 return Number(result?.meta?.changes)===1?safeJSON(reply,{claim_id:f.claim_id,state:"approved",revision:rev+1,provisioning:false}):reply("Claim unavailable or changed",409);
}
export async function cacheTrialClaims(request,env,origin,reply,readForm,{principal=null,actor=null}={}){
 if((!principal&&!actor)||(principal&&actor)||new URL(request.url).origin!==origin)return reply("Forbidden",403);
 if(!["GET","POST"].includes(request.method))return reply("Method not allowed",405);
 if(request.method==="POST"&&request.headers.get("Origin")!==origin)return reply("Forbidden",403);
 // Gate even registry reads until scoped stable pseudonym binding configured.
 if(!DIGEST.test(env.CACHE_TRIAL_HMAC_KEY??"")||!env.CONTROL_DB)return reply("Trial registry unavailable",503);
 try{return principal?await client(request,env,principal,reply,readForm):await master(request,env,actor,reply,readForm)}
 catch{return reply("Claim unavailable or invalid",409)}
}
