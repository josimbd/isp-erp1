import {platformSettingsOwner} from "./master-settings-access.server";
import {getStaffSession,isSameOrigin,verifyPassword,type StaffSession} from "./auth.server";
import {paymentPortalTenant} from "./payment-tenant-policy.server";
import {seal,open,fingerprint,type SecurityAuditEnv,type Provider} from "./security-audit-vault.server";
import {collectSecurityMetadata,officialGet,targetValid,type Snapshot} from "./security-audit-providers.server";
const defaultMinutes=60,minMinutes=15,maxMinutes=360,leaseMs=5*60000, cooldown=24*3600000;
const providers=["github","cloudflare"] as const;
type Row={tenant_id:string;provider:Provider;enabled:number;revision:number;config_cipher:string;config_iv:string;snapshot_cipher:string|null;snapshot_iv:string|null;baseline_cipher:string|null;baseline_iv:string|null;last_checked_ms:number;lease_until_ms:number;next_check_ms:number;baseline_at_ms:number;consecutive_failures:number;last_alert_ms:number;last_poll_alert_ms:number;last_alert_fingerprint:string|null;last_alert_kind:string|null};
const reply=(body:object,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"private, no-store","Vary":"Cookie"}});
const deny=(status:number):never=>{throw reply({ok:false},status);};
function tenant(env:SecurityAuditEnv){return paymentPortalTenant(env)==="owner_standalone"?"owner_standalone":null;}
async function owner(env:SecurityAuditEnv,request:Request){
 const s=await getStaffSession(env,request,false,{throwOnError:true});
 if(!s||!tenant(env)||!await platformSettingsOwner(env,s))return deny(s?403:401);
 return s;
}
const rowFor=(env:SecurityAuditEnv,t:string,p:Provider)=>env.DB.prepare("SELECT * FROM platform_security_audit WHERE tenant_id=? AND provider=?").bind(t,p).first<Row>();
async function readData(env:SecurityAuditEnv,row:Row,kind:"snapshot"|"baseline"){
 const cipher=row[kind+"_cipher" as "snapshot_cipher"|"baseline_cipher"],iv=row[kind+"_iv" as "snapshot_iv"|"baseline_iv"];
 if(!cipher||!iv)return null;
 return JSON.parse((await open(env,row.tenant_id,row.provider,kind,{encrypted_credentials:cipher,encryption_iv:iv})).data) as Snapshot;
}
function publicSnapshot(snapshot:Snapshot|null){
 return snapshot&&Object.fromEntries(Object.entries(snapshot).map(([name,v])=>[name,{status:v.status,count:v.count,unique:v.unique,daily:v.daily,details:v.details}]));
}
export function changedBaseline(base:Snapshot|null,snapshot:Snapshot){
 if(!base)return [];
 return ["forks","collaborators"].filter(name=>{
  const a=base[name],b=snapshot[name];return a?.status==="ok"&&b?.status==="ok"&&JSON.stringify(a.ids)!==JSON.stringify(b.ids);
 });
}
export async function securityAuditView(env:SecurityAuditEnv,request:Request){
 await owner(env,request);const t=tenant(env)!;
 return Promise.all(providers.map(async provider=>{
  const row=await rowFor(env,t,provider);
  if(!row)return {provider,enabled:false,revision:0,configured:false,lastChecked:0,baseline:false,alert:0,alertKind:null,threshold:0,intervalMinutes:defaultMinutes,nextCheck:0,webhookEnabled:false,webhookConfigured:false,webhookReady:false,webhookReceiptCount:0,target:"",snapshot:null};
  const config=await open(env,t,provider,"config",{encrypted_credentials:row.config_cipher,encryption_iv:row.config_iv});
  const snapshot=row.enabled&&Date.now()-row.last_checked_ms<=24*3600000?await readData(env,row,"snapshot"):null;
  const webhookReceiptCount=provider==="github"&&row.enabled&&config.webhookEnabled==="true"?Number((await env.DB.prepare("SELECT count(*) n FROM platform_security_audit_webhook_receipts WHERE tenant_id=? AND provider=?").bind(t,provider).first<{n:number}>())?.n??0):0;
  return {provider,enabled:row.enabled===1,revision:row.revision,configured:true,lastChecked:row.last_checked_ms,baseline:row.baseline_cipher!==null,alert:row.enabled?row.last_alert_ms:0,alertKind:row.enabled?row.last_alert_kind:null,threshold:Number(config.threshold??0),intervalMinutes:interval(config),nextCheck:row.next_check_ms,webhookEnabled:config.webhookEnabled==="true",webhookConfigured:!!config.webhookSecret,webhookReady:!!snapshot?.repository?.repositoryId&&webhookReceiptCount<2048,webhookReceiptCount,target:config.target,snapshot:publicSnapshot(snapshot)};
 }));
}
function interval(config:Record<string,string>){const n=Number(config.intervalMinutes??defaultMinutes);return Number.isInteger(n)&&n>=minMinutes&&n<=maxMinutes?n:defaultMinutes;}
async function reauthenticate(env:SecurityAuditEnv,request:Request,s:StaffSession,password:unknown){
 if(typeof password!=="string"||password.length>256||!password.length)return deny(400);
 const t=tenant(env)!,bucket="security-monitor-reauth:"+s.staffId,now=Date.now();
 const quota=await env.DB.prepare("INSERT INTO staff_auth_login_limits(tenant_id,bucket_key,attempts,expires_at_ms) VALUES(?,?,1,?) ON CONFLICT(tenant_id,bucket_key) DO UPDATE SET attempts=CASE WHEN expires_at_ms<=? THEN 1 ELSE min(attempts+1,6) END,expires_at_ms=CASE WHEN expires_at_ms<=? THEN excluded.expires_at_ms ELSE expires_at_ms END RETURNING attempts").bind(t,bucket,now+900000,now,now).first<{attempts:number}>();
 if(!quota||quota.attempts>5)return deny(429);
 const auth=await env.DB.prepare("SELECT password_hash,password_salt,iterations FROM staff_auth WHERE staff_id=?").bind(s.staffId).first<{password_hash:string;password_salt:string;iterations:number}>();
 if(!auth||!await verifyPassword(password,auth.password_hash,auth.password_salt,auth.iterations)|| (await owner(env,request)).staffId!==s.staffId)return deny(403);
 await env.DB.prepare("DELETE FROM staff_auth_login_limits WHERE tenant_id=? AND bucket_key=?").bind(t,bucket).run();
 return auth.password_hash;
}
const ownerCondition="EXISTS(SELECT 1 FROM staff s JOIN staff_auth a ON a.staff_id=s.id LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE s.id=? AND s.role='super_admin' AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1 AND a.password_hash=? AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=s.id) AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=s.id) AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=s.id))";
export async function securityAuditAction(env:SecurityAuditEnv,request:Request){
 if(request.method!=="POST")return deny(405);
 if(!isSameOrigin(request))return deny(403);
 if(request.headers.get("Content-Type")?.split(";")[0]!=="application/json")return deny(415);
 const s=await owner(env,request),t=tenant(env)!;
 // Independently bound body size, including chunked requests.
 if(!request.body)return deny(400);
 const reader=request.body.getReader(),decoder=new TextDecoder();let body="",bytes=0;
 while(true){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>8192){await reader.cancel();return deny(413);}body+=decoder.decode(part.value,{stream:true});}
 let v:Record<string,unknown>;try{v=JSON.parse(body+decoder.decode());}catch{return deny(400);}
 if(!v||!providers.includes(v.provider as Provider)||!Number.isSafeInteger(v.revision)||!["save","baseline","check"].includes(String(v.op)))return deny(400);
 const p=v.provider as Provider,rev=Number(v.revision),auth=await reauthenticate(env,request,s,v.password);
 const row=await rowFor(env,t,p),now=Date.now();
 const disabling=v.op==="save"&&v.enabled===false;
 if((row?.revision??0)!==rev||(!disabling&&(row?.lease_until_ms??0)>now))return deny(409);
 let write:D1PreparedStatement;
 if(v.op==="save"){
  if(typeof v.enabled!=="boolean")return deny(400);
  const old=row?await open(env,t,p,"config",{encrypted_credentials:row.config_cipher,encryption_iv:row.config_iv}):null;
  const target=String(v.target??"").trim(),token=typeof v.token==="string"&&v.token?v.token:old?.target===target?old.token:"";
  if(!targetValid(p,target)||!token||token.length>2048||!/^[!-~]+$/.test(token))return deny(400);
  const threshold=p==="github"?Number(v.threshold):0;
  if(!Number.isSafeInteger(threshold)||threshold<0||threshold>1000000)return deny(400);
  const intervalMinutes=Number(v.intervalMinutes??defaultMinutes);
  if(!Number.isInteger(intervalMinutes)||intervalMinutes<minMinutes||intervalMinutes>maxMinutes)return deny(400);
  const webhookEnabled=p==="github"&&v.webhookEnabled===true;
  const webhookSecret=p==="github"?(typeof v.webhookSecret==="string"&&v.webhookSecret?v.webhookSecret:old?.target===target?old.webhookSecret??"":""):"";
  if(webhookSecret&&(webhookSecret.length<32||webhookSecret.length>256||!/^[!-~]+$/.test(webhookSecret))||webhookEnabled&&!webhookSecret)return deny(400);
  const config=await seal(env,t,p,"config",{target,token,threshold:String(threshold),intervalMinutes:String(intervalMinutes),webhookEnabled:String(webhookEnabled),webhookSecret});
  const change=!old||old.target!==target||old.token!==token;
  if(!row)write=env.DB.prepare("INSERT OR IGNORE INTO platform_security_audit(tenant_id,provider,enabled,config_cipher,config_iv) SELECT ?,?,?,?,? WHERE "+ownerCondition).bind(t,p,Number(v.enabled),config.encrypted_credentials,config.encryption_iv,s.staffId,auth);
  else write=env.DB.prepare("UPDATE platform_security_audit SET revision=revision+1,enabled=?,lease_until_ms=CASE WHEN ? THEN 0 ELSE lease_until_ms END,config_cipher=?,config_iv=?,snapshot_cipher=CASE WHEN ? THEN NULL ELSE snapshot_cipher END,snapshot_iv=CASE WHEN ? THEN NULL ELSE snapshot_iv END,baseline_cipher=CASE WHEN ? THEN NULL ELSE baseline_cipher END,baseline_iv=CASE WHEN ? THEN NULL ELSE baseline_iv END,last_checked_ms=CASE WHEN ? THEN 0 ELSE last_checked_ms END,last_alert_ms=CASE WHEN ? THEN 0 ELSE last_alert_ms END,last_poll_alert_ms=CASE WHEN ? THEN 0 ELSE last_poll_alert_ms END,last_alert_fingerprint=CASE WHEN ? THEN NULL ELSE last_alert_fingerprint END,last_alert_kind=CASE WHEN ? THEN NULL ELSE last_alert_kind END,next_check_ms=CASE WHEN ? THEN 0 WHEN consecutive_failures=0 THEN max(?,last_checked_ms+?) ELSE next_check_ms END,consecutive_failures=CASE WHEN ? THEN 0 ELSE consecutive_failures END,baseline_at_ms=CASE WHEN ? THEN 0 ELSE baseline_at_ms END WHERE tenant_id=? AND provider=? AND revision=? AND (lease_until_ms<=? OR ?=1) AND "+ownerCondition).bind(Number(v.enabled),Number(disabling),config.encrypted_credentials,config.encryption_iv,Number(change||!v.enabled),Number(change||!v.enabled),Number(change),Number(change),Number(change||!v.enabled),Number(change),Number(change),Number(change),Number(change),Number(change||!row.enabled),now,intervalMinutes*60000,Number(change||!row.enabled),Number(change),t,p,rev,now,Number(disabling),s.staffId,auth);
 }else if(v.op==="baseline"){
  if(!row?.enabled||p!=="github"||v.confirm!==true||now-row.last_checked_ms>6*3600000)return deny(409);
  const snapshot=await readData(env,row,"snapshot");
  if(snapshot?.forks?.status!=="ok"||snapshot.collaborators?.status!=="ok")return deny(409);
  const baseline=await seal(env,t,p,"baseline",{data:JSON.stringify({forks:{status:"ok",ids:snapshot.forks.ids},collaborators:{status:"ok",ids:snapshot.collaborators.ids,subjects:snapshot.collaborators.subjects}})});
  write=env.DB.prepare("UPDATE platform_security_audit SET revision=revision+1,baseline_cipher=?,baseline_iv=?,baseline_at_ms=?,last_alert_ms=0,last_poll_alert_ms=0,last_alert_fingerprint=NULL,last_alert_kind=NULL WHERE tenant_id=? AND provider=? AND revision=? AND enabled=1 AND lease_until_ms<=? AND "+ownerCondition).bind(baseline.encrypted_credentials,baseline.encryption_iv,now,t,p,rev,now,s.staffId,auth);
 }else{
  if(!row?.enabled||now-row.last_checked_ms<minMinutes*60000||row.consecutive_failures>0&&row.next_check_ms>now)return deny(409);
  // Schedule only after a successful owner-confirmed CAS; no external call here.
  write=env.DB.prepare("UPDATE platform_security_audit SET revision=revision+1,next_check_ms=0 WHERE tenant_id=? AND provider=? AND revision=? AND enabled=1 AND lease_until_ms<=? AND "+ownerCondition).bind(t,p,rev,now,s.staffId,auth);
 }
 const [result]=await env.DB.batch([write,env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'security.monitor.'||?,'security','platform_monitor',?,? WHERE changes()=1").bind(s.staffId,String(v.op),p,JSON.stringify({tenant_id:t}))]);
 if(result.meta.changes!==1)return deny(409);
 return reply({ok:true});
}
export async function runSecurityAudit(env:SecurityAuditEnv,now=Date.now(),transport=officialGet){
 const t=tenant(env);if(!t||!env.SECURITY_AUDIT_ROOT_KEY)return;
 for(const provider of providers){
  const row=await rowFor(env,t,provider);
  if(!row?.enabled||row.next_check_ms>now||row.lease_until_ms>now)continue;
  const lease=now+leaseMs;
  const lock=await env.DB.prepare("UPDATE platform_security_audit SET lease_until_ms=? WHERE tenant_id=? AND provider=? AND revision=? AND enabled=1 AND lease_until_ms<=? AND next_check_ms<=?").bind(lease,t,provider,row.revision,now,now).run();
  if(lock.meta.changes!==1)continue;
  try{
   const config=await open(env,t,provider,"config",{encrypted_credentials:row.config_cipher,encryption_iv:row.config_iv});
   const snapshot=await collectSecurityMetadata(provider,config.target,config.token,(kind,id)=>fingerprint(env,t,provider,kind,id),async (url,token)=>{
    const active=await rowFor(env,t,provider);
    return active?.enabled&&active.revision===row.revision&&active.lease_until_ms===lease&&Date.now()<lease?transport(url,token):{state:"unavailable"};
   },now);
   const baseline=await readData(env,row,"baseline"),changes=changedBaseline(baseline,snapshot);
   if(provider==="github"&&baseline&&row.baseline_at_ms>0){
    const receipts=await env.DB.prepare("SELECT event_kind,subject_fingerprint FROM platform_security_audit_webhook_receipts WHERE tenant_id=? AND provider=? AND received_at_ms>=? AND alerted=1").bind(t,provider,row.baseline_at_ms).all<{event_kind:string;subject_fingerprint:string}>();
    for(let i=changes.length-1;i>=0;i--){
     const kind=changes[i],a=baseline[kind],b=snapshot[kind];
     const keys=kind==="forks"?[...new Set([...(a.ids??[]),...(b.ids??[])])].filter(k=>a.ids?.includes(k)!==b.ids?.includes(k)):a.subjects&&b.subjects?[...new Set([...Object.keys(a.subjects),...Object.keys(b.subjects)])].filter(k=>a.subjects?.[k]!==b.subjects?.[k]):[];
     if(keys.length&&keys.every(k=>receipts.results.some(x=>x.event_kind===kind&&x.subject_fingerprint===k)))changes.splice(i,1);
    }
   }
   const spike=provider==="github"&&Number(config.threshold)>0&&snapshot.clones?.status==="ok"&&snapshot.clones.daily?.some(day=>day.count>=Number(config.threshold));
   const alertKinds=[...changes,...(spike?["clone_spike"]:[])];
   const signature=alertKinds.length?await fingerprint(env,t,provider,"alert",JSON.stringify([changes.map(k=>[k,snapshot[k]?.ids]),spike?snapshot.clones.daily?.filter(d=>d.count>=Number(config.threshold)).map(d=>d.day):[]])):null;
   const alert=signature!==null&&signature!==row.last_alert_fingerprint&&now-row.last_poll_alert_ms>=cooldown;
   const encoded=await seal(env,t,provider,"snapshot",{data:JSON.stringify(snapshot)});
   const failed=snapshot.poll_health?.status!=="ok"||!Object.entries(snapshot).some(([name,value])=>name!=="poll_health"&&value.status==="ok");
   const failures=failed?Math.min(8,row.consecutive_failures+1):0;
   const delay=Math.min(24*3600000,interval(config)*60000*(failures?2**failures:1));
   const update=env.DB.prepare("UPDATE platform_security_audit SET revision=revision+1,snapshot_cipher=?,snapshot_iv=?,last_checked_ms=?,next_check_ms=?,consecutive_failures=?,lease_until_ms=0,last_alert_ms=CASE WHEN ? THEN ? ELSE last_alert_ms END,last_poll_alert_ms=CASE WHEN ? THEN ? ELSE last_poll_alert_ms END,last_alert_fingerprint=CASE WHEN ? THEN ? ELSE last_alert_fingerprint END,last_alert_kind=CASE WHEN ? THEN ? ELSE last_alert_kind END WHERE tenant_id=? AND provider=? AND revision=? AND enabled=1 AND lease_until_ms=?").bind(encoded.encrypted_credentials,encoded.encryption_iv,now,now+delay,failures,Number(alert),now,Number(alert),now,Number(alert),signature,Number(alert),alertKinds.join(","),t,provider,row.revision,lease);
   await env.DB.batch([update,...(alert?[env.DB.prepare("INSERT INTO erp_audit_logs(action,module,entity_type,entity_id,after_json) SELECT 'security.monitor.owner_alert','security','platform_monitor',?,? WHERE changes()=1").bind(provider,JSON.stringify({tenant_id:t,changes:alertKinds}))]:[])]);
  }catch{
   await env.DB.prepare("UPDATE platform_security_audit SET last_checked_ms=?,next_check_ms=?,consecutive_failures=min(8,consecutive_failures+1),snapshot_cipher=NULL,snapshot_iv=NULL,lease_until_ms=0 WHERE tenant_id=? AND provider=? AND revision=? AND lease_until_ms=?").bind(now,now+Math.min(24*3600000,defaultMinutes*60000*2**Math.min(8,row.consecutive_failures+1)),t,provider,row.revision,lease).run();
  }
 }
}

/** Optional exact repository signed ingress. No session/cookie or provider call
 * is accepted here. GitHub signs the body, not a timestamp or delivery header:
 * retain only scoped keyed replay fingerprints, fail closed at a bounded cap,
 * and require a separately approved key rotation/receipt lifecycle if full. */
export async function securityAuditGithubWebhook(env:SecurityAuditEnv,request:Request){
 if(request.method!=="POST")return reply({ok:false},405);
 if(request.headers.get("content-type")?.split(";")[0]!=="application/json")return reply({ok:false},415);
 const t=tenant(env);
 if(!t||!env.SECURITY_AUDIT_ROOT_KEY)return reply({ok:false},404);
 try{
  const row=await rowFor(env,t,"github");
  if(!row?.enabled)return reply({ok:false},404);
  const config=await open(env,t,"github","config",{encrypted_credentials:row.config_cipher,encryption_iv:row.config_iv});
  if(config.webhookEnabled!=="true"||!config.webhookSecret)return reply({ok:false},404);
  const signature=request.headers.get("x-hub-signature-256")??"",event=request.headers.get("x-github-event")??"";
  if(!/^sha256=[a-f0-9]{64}$/.test(signature)||!["fork","member","ping"].includes(event)||!request.body)return reply({ok:false},401);
  const max=256*1024,reader=request.body.getReader(),parts:Uint8Array[]=[];let size=0;
  let timedOut=false;const timeout=setTimeout(()=>{timedOut=true;void reader.cancel().catch(()=>{});},8000);
  try{while(true){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>max){await reader.cancel();return reply({ok:false},413);}parts.push(part.value);}}finally{clearTimeout(timeout);}
  if(timedOut)return reply({ok:false},408);
  const raw=new Uint8Array(size);let offset=0;for(const part of parts){raw.set(part,offset);offset+=part.length;}
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(config.webhookSecret),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
  const signed=Uint8Array.from(signature.slice(7).match(/../g)!,n=>parseInt(n,16));
  if(!await crypto.subtle.verify("HMAC",key,signed,raw))return reply({ok:false},401);
  const parsed=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(raw)) as {repository?:{id?:unknown;full_name?:unknown};forkee?:{id?:unknown};member?:{id?:unknown};action?:unknown;zen?:unknown;hook?:unknown};
  const snapshot=await readData(env,row,"snapshot"),repo=snapshot?.repository?.repositoryId;
  const now=Date.now();
  if(!repo||now-row.last_checked_ms>24*3600000||typeof parsed.repository?.id!=="number"||String(parsed.repository.id)!==repo||typeof parsed.repository.full_name!=="string"||parsed.repository.full_name.toLowerCase()!==config.target.toLowerCase())return reply({ok:false},403);
  if(event==="ping"&&typeof parsed.zen==="string"&&parsed.hook&&typeof parsed.hook==="object"&&!parsed.forkee&&!parsed.member)return reply({ok:true});
  const isFork=event==="fork"&&!!parsed.forkee&&!parsed.member, isMember=event==="member"&&!!parsed.member&&!parsed.forkee&&["added","removed","edited"].includes(String(parsed.action));
  const subject=isFork?parsed.forkee?.id:isMember?parsed.member?.id:null;
  if(typeof subject!=="number"||!Number.isSafeInteger(subject)||subject<=0)return reply({ok:false},400);
  const kind=isFork?"forks":"collaborators";
  // Signature is keyed to the body; changing X-GitHub-Delivery or event header
  // cannot create a new receipt for the same signed body.
  const bodyFingerprint=await fingerprint(env,t,"github","webhook-body",signature);
  const subjectFingerprint=await fingerprint(env,t,"github",isFork?"forks":"member-id",String(subject));
  const [written]=await env.DB.batch([
   env.DB.prepare("INSERT OR IGNORE INTO platform_security_audit_webhook_receipts(tenant_id,provider,body_fingerprint,subject_fingerprint,event_kind,received_at_ms,alerted) SELECT ?,'github',?,?,?,?,CASE WHEN EXISTS(SELECT 1 FROM platform_security_audit_webhook_receipts WHERE tenant_id=? AND provider='github' AND event_kind=? AND subject_fingerprint=? AND alerted=1 AND received_at_ms>?) THEN 0 ELSE 1 END WHERE EXISTS(SELECT 1 FROM platform_security_audit WHERE tenant_id=? AND provider='github' AND revision=? AND enabled=1) AND (SELECT count(*) FROM platform_security_audit_webhook_receipts WHERE tenant_id=? AND provider='github')<2048").bind(t,bodyFingerprint,subjectFingerprint,kind,now,t,kind,subjectFingerprint,now-minMinutes*60000,t,row.revision,t),
   env.DB.prepare("INSERT INTO erp_audit_logs(action,module,entity_type,entity_id,after_json) SELECT 'security.monitor.owner_alert','security','platform_monitor','github',? WHERE changes()=1 AND EXISTS(SELECT 1 FROM platform_security_audit_webhook_receipts WHERE tenant_id=? AND provider='github' AND body_fingerprint=? AND alerted=1)").bind(JSON.stringify({tenant_id:t,changes:[kind],source:"signed_webhook"}),t,bodyFingerprint),
   env.DB.prepare("UPDATE platform_security_audit SET last_alert_ms=?,last_alert_kind=?,revision=revision+1,lease_until_ms=0 WHERE tenant_id=? AND provider='github' AND revision=? AND enabled=1 AND changes()=1").bind(now,kind,t,row.revision)
  ]);
  if(written.meta.changes===1)return reply({ok:true},202);
  // Redelivery acknowledgement only for an existing authenticated fingerprint.
  if(await env.DB.prepare("SELECT 1 FROM platform_security_audit_webhook_receipts WHERE tenant_id=? AND provider='github' AND body_fingerprint=?").bind(t,bodyFingerprint).first())return reply({ok:true},200);
  return reply({ok:false},409);
 }catch{return reply({ok:false},503);}
}
