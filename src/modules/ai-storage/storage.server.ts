import type {AiStorageDependencies,AiCommandScope} from "../../../app/lib/ai-storage-contract";

export function createAiStorageModule({digestHex,encryptMerchant,canWriteD1Telemetry,aiCommandFail,ensureAiSettings}:AiStorageDependencies){
const KINDS=["D1_COMPACT","R2_NATIVE","S3_COMPATIBLE","CUSTOM_HTTPS","ORACLE_COLLECTOR"] as const;
type Adapter=(typeof KINDS)[number];
type Setting={enabled:number;retention_days:number|null;max_summary_rows:number|null;max_summary_mb:number|null;archive_profile_id:string|null;revision:number};
const defaults:Setting={enabled:0,retention_days:null,max_summary_rows:null,max_summary_mb:null,archive_profile_id:null,revision:1};
type Profile={profile_id:string;display_name:string;adapter_kind:Adapter;destination_ref:string|null;endpoint_url:string|null;bucket_name:string|null;region:string|null;enabled:number;verification_state:string;revision:number};
const fields="profile_id,display_name,adapter_kind,destination_ref,endpoint_url,bucket_name,region,enabled,verification_state,revision";
function fail(status:number,error:string):never {throw aiCommandFail(status,error);}
function text(value:unknown,max:number):string {if(typeof value!=="string"||!value.trim()||value.length>max||/[\u0000-\u001f\u007f]/.test(value))return fail(400,"Invalid storage field");return value.trim();}
function ref(value:unknown):string {const r=text(value,180);if(!/^[A-Za-z0-9][A-Za-z0-9_.:/@-]*$/.test(r)||r.includes("://"))fail(400,"Use an approved storage reference, not a URL.");return r;}
function optionalRef(value:unknown):string|null{return value===undefined||value===null||value===""?null:ref(value);}
function endpoint(value:unknown):string|null {
 if(value===undefined||value===null||value==="")return null;
 const raw=text(value,500);
 try{const u=new URL(raw);const host=u.hostname;
  if(u.protocol!=="https:"||u.username||u.password||u.port||u.search||u.hash||!/^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/i.test(host)||/\.(local|internal|localhost|test|invalid|home|lan)$/i.test(host))throw Error();
  return u.href;
 }catch{return fail(400,"Public HTTPS endpoint metadata only; no credentials, IP or query string.");}
}
function destination(kind:Adapter,input:Record<string,unknown>) {
 const opaque=kind==="D1_COMPACT"?null:optionalRef(input.destination_ref);
 const url=kind==="S3_COMPATIBLE"||kind==="CUSTOM_HTTPS"?endpoint(input.endpoint_url):null;
 const bucket=kind==="S3_COMPATIBLE"||kind==="R2_NATIVE"?optionalRef(input.bucket_name):null;
 const region=kind==="S3_COMPATIBLE"?optionalRef(input.region):null;
 if((kind==="R2_NATIVE"||kind==="ORACLE_COLLECTOR")&&!opaque)fail(400,"Approved destination reference required");
 if((kind==="S3_COMPATIBLE"||kind==="CUSTOM_HTTPS")&&!url)fail(400,"Endpoint URL required");
 if(kind==="S3_COMPATIBLE"&&(!bucket||! /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(bucket)))fail(400,"Bucket name required");
 if(region!==null&&!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(region))fail(400,"Invalid region");
 return {opaque,url,bucket,region};
}
function flag(value:unknown):number {if(value===true||value===1)return 1;if(value===false||value===0)return 0;return fail(400,"Invalid storage switch");}
function integer(value:unknown):number {if(!Number.isSafeInteger(value)||Number(value)<1)fail(400,"Positive integer required");return Number(value);}
function optionalInt(value:unknown):number|null {return value===undefined||value===null||value===""?null:integer(value);}
function only(input:Record<string,unknown>,keys:string[]) {if(Object.keys(input).some(k=>!keys.includes(k)))fail(400,"Unsupported storage field");}
async function schema(scope:AiCommandScope) {
 if(!scope.installed)return false;
 const names=["ai_storage_profiles","ai_storage_settings","ai_storage_credentials","ai_storage_summary_cache","ai_storage_archive_receipts"];
 const rows=(await scope.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN (?,?,?,?,?)").bind(...names).all<{name:string}>()).results;
 return names.every(n=>rows.some(r=>r.name===n));
}
async function getSettings(scope:AiCommandScope){return {...defaults,...await scope.db.prepare("SELECT enabled,retention_days,max_summary_rows,max_summary_mb,archive_profile_id,revision FROM ai_storage_settings WHERE tenant_id=?").bind(scope.tenant).first<Setting>()};}
type CacheRow={request_id:string;event_no:number;created_at:string;byte_count:number};
function eligibleFifo<T extends CacheRow>(rows:readonly T[],settings:Setting,now=Date.now()):T[] {
 if(!settings.enabled)return [];
 const sorted=[...rows].sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.request_id.localeCompare(b.request_id)||a.event_no-b.event_no);
 let remaining=sorted.length,bytes=sorted.reduce((n,r)=>n+r.byte_count,0);
 const result:T[]=[];
 for(const row of sorted){
  const at=Date.parse(row.created_at.endsWith("Z")?row.created_at:row.created_at.replace(" ","T")+"Z");
  const expired=settings.retention_days!==null&&Number.isFinite(at)&&now-at>settings.retention_days*86400000;
  const overRows=settings.max_summary_rows!==null&&remaining>settings.max_summary_rows;
  const overBytes=settings.max_summary_mb!==null&&bytes>settings.max_summary_mb*1048576;
  if(expired||overRows||overBytes){result.push(row);remaining--;bytes-=row.byte_count;}
 }
 return result;
}
async function profile(scope:AiCommandScope,input:Record<string,unknown>) {
 const id=ref(input.profile_id),revision=integer(input.revision);
 const p=await scope.db.prepare(`SELECT ${fields} FROM ai_storage_profiles WHERE tenant_id=? AND profile_id=? AND revision=? AND retired_at IS NULL`).bind(scope.tenant,id,revision).first<Profile>();
 if(!p)return fail(409,"Storage profile changed; reload"); return p;
}
const emptyRetention={summary_rows:0,canonical_events:0,summary_bytes:0,eligible_rows:0,verified_archives:0,prune_supported:false};
async function aiStorageState(scope:AiCommandScope) {
 if(!await schema(scope))return {success:true,supported:false,settings:defaults,profiles:[],retention:emptyRetention};
 const [settings,profiles,counts,archives,canonical]=await Promise.all([
  getSettings(scope),
  scope.db.prepare(`SELECT ${fields},EXISTS(SELECT 1 FROM ai_storage_credentials c WHERE c.tenant_id=p.tenant_id AND c.profile_id=p.profile_id AND c.revoked_at IS NULL) AS credential_configured FROM ai_storage_profiles p WHERE tenant_id=? AND retired_at IS NULL ORDER BY display_name,profile_id`).bind(scope.tenant).all<Profile&{credential_configured:number}>(),
  scope.db.prepare("SELECT COUNT(*) AS n,COALESCE(SUM(byte_count),0) AS bytes FROM ai_storage_summary_cache WHERE tenant_id=?").bind(scope.tenant).first<{n:number;bytes:number}>(),
  scope.db.prepare("SELECT COUNT(*) AS n FROM ai_storage_archive_receipts WHERE tenant_id=?").bind(scope.tenant).first<{n:number}>(),
  scope.db.prepare("SELECT COUNT(*) AS n FROM ai_execution_logs WHERE tenant_id=?").bind(scope.tenant).first<{n:number}>(),
 ]);
 // Bounded preview only: do not scan unbounded payloads or silently calculate a
 // misleading eligible count. Byte/count totals still come from SQLite.
 const count=counts?.n??0,rows=count<=5000?(await scope.db.prepare("SELECT request_id,event_no,created_at,byte_count FROM ai_storage_summary_cache WHERE tenant_id=? ORDER BY created_at,request_id,event_no").bind(scope.tenant).all<CacheRow>()).results:null;
 return {success:true,supported:true,settings,profiles:profiles.results,retention:{summary_rows:count,canonical_events:canonical?.n??0,summary_bytes:counts?.bytes??0,eligible_rows:rows?eligibleFifo(rows,settings).length:null,verified_archives:archives?.n??0,prune_supported:false}};
}
// Materialized copy is deliberately minimal: only whitelisted event metadata
// and measured cost. No prompt, answer, root cause, device or credential data.
async function refreshCompactPreview(scope:AiCommandScope) {
 const policy=await getSettings(scope);
 if(scope.settings.enabled!==1||policy.enabled!==1)fail(403,"AI and compact storage policies must both be enabled.");
 if(!await canWriteD1Telemetry(scope.db))fail(503,"Compact storage writes held by D1 capacity guard.");
 const rows=(await scope.db.prepare(`SELECT l.request_id,l.event_no,l.event_type,l.status,l.cost_usd_micros,l.cost_evidence,l.created_at FROM ai_execution_logs l
 WHERE l.tenant_id=? AND NOT EXISTS(SELECT 1 FROM ai_storage_summary_cache c WHERE c.tenant_id=l.tenant_id AND c.request_id=l.request_id AND c.event_no=l.event_no)
 AND NOT EXISTS(SELECT 1 FROM ai_storage_archive_receipts a WHERE a.tenant_id=l.tenant_id AND a.request_id=l.request_id AND a.event_no=l.event_no)
 ORDER BY l.created_at,l.request_id,l.event_no LIMIT 200`).bind(scope.tenant).all<{request_id:string;event_no:number;event_type:string;status:string;cost_usd_micros:number|null;cost_evidence:string|null;created_at:string}>()).results;
 const allowed=["ADMISSION","ATTEMPT","FALLBACK","RESULT","APPROVAL","ALERT","ERROR","RECONCILIATION"];
 const states=["QUEUED","RUNNING","REVIEW_REQUIRED","SUCCEEDED","FAILED","CANCELLED","UNKNOWN","COMPLETED","VERIFIED","BLOCKED"];
 const statements=await Promise.all(rows.map(async row=>{
  const summary=JSON.stringify({event_type:allowed.includes(row.event_type)?row.event_type:"UNKNOWN",status:states.includes(row.status)?row.status:"UNKNOWN",cost_usd_micros:row.cost_usd_micros,cost_evidence:row.cost_evidence,created_at:row.created_at});
  const digest=await digestHex(summary),bytes=new TextEncoder().encode(summary).byteLength;
  return scope.db.prepare(`INSERT INTO ai_storage_summary_cache(tenant_id,request_id,event_no,summary_json,content_digest,byte_count,created_at)
 SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM ai_storage_settings WHERE tenant_id=? AND enabled=1 AND revision=?) AND EXISTS(SELECT 1 FROM ai_command_settings WHERE tenant_id=? AND enabled=1 AND revision=?)
 AND (? IS NULL OR (SELECT COUNT(*) FROM ai_storage_summary_cache WHERE tenant_id=?)<?)
 AND (? IS NULL OR (SELECT COALESCE(SUM(byte_count),0) FROM ai_storage_summary_cache WHERE tenant_id=?)+?<=?)
 ON CONFLICT(tenant_id,request_id,event_no) DO NOTHING`).bind(scope.tenant,row.request_id,row.event_no,summary,digest,bytes,row.created_at,scope.tenant,policy.revision,scope.tenant,scope.settings.revision,policy.max_summary_rows,scope.tenant,policy.max_summary_rows,policy.max_summary_mb,scope.tenant,bytes,policy.max_summary_mb===null?null:policy.max_summary_mb*1048576);
 }));
 if(statements.length)await scope.db.batch(statements);
}
async function initialize(scope:AiCommandScope){if(!await schema(scope))fail(503,"AI storage migration is not installed");await ensureAiSettings(scope);await scope.db.prepare("INSERT INTO ai_storage_settings(tenant_id) VALUES(?) ON CONFLICT(tenant_id) DO NOTHING").bind(scope.tenant).run();}
function changed(r:D1Result){if(r.meta.changes!==1)fail(409,"Storage settings changed; reload");}
async function aiStorageWrite(scope:AiCommandScope,input:Record<string,unknown>) {
 if(!scope.canConfigure)fail(403,"Storage owner permission required");
 const op=input.operation,tenant=scope.tenant,db=scope.db;
 if(!["save_settings","create_profile","update_profile","store_credentials","retire_profile","refresh_preview"].includes(String(op)))fail(400,"Unsupported storage operation");
 await initialize(scope);
 if(op==="refresh_preview"){only(input,["operation"]);await refreshCompactPreview(scope);return;}
 if(op==="save_settings"){
  only(input,["operation","revision","enabled","retention_days","max_summary_rows","max_summary_mb","archive_profile_id"]);
  const revision=integer(input.revision),enabled=flag(input.enabled),days=optionalInt(input.retention_days),rows=optionalInt(input.max_summary_rows),mb=optionalInt(input.max_summary_mb),archive=input.archive_profile_id?ref(input.archive_profile_id):null;
  if(archive&&!await db.prepare("SELECT 1 FROM ai_storage_profiles WHERE tenant_id=? AND profile_id=? AND enabled=1 AND retired_at IS NULL AND adapter_kind<>'D1_COMPACT'").bind(tenant,archive).first())fail(400,"Select an enabled external archive profile");
  changed(await db.prepare(`UPDATE ai_storage_settings SET enabled=?,retention_days=?,max_summary_rows=?,max_summary_mb=?,archive_profile_id=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND revision=? AND (? IS NULL OR EXISTS(SELECT 1 FROM ai_storage_profiles WHERE tenant_id=? AND profile_id=? AND enabled=1 AND retired_at IS NULL AND adapter_kind<>'D1_COMPACT'))`).bind(enabled,days,rows,mb,archive,tenant,revision,archive,tenant,archive).run());return;
 }
 if(op==="create_profile"){
  only(input,["operation","display_name","adapter_kind","destination_ref","endpoint_url","bucket_name","region","enabled"]);
  const kind=input.adapter_kind as Adapter;if(!KINDS.includes(kind))fail(400,"Invalid storage adapter"); const d=destination(kind,input);
  await db.prepare("INSERT INTO ai_storage_profiles(tenant_id,profile_id,display_name,adapter_kind,destination_ref,endpoint_url,bucket_name,region,enabled) VALUES(?,?,?,?,?,?,?,?,?)").bind(tenant,crypto.randomUUID(),text(input.display_name,120),kind,d.opaque,d.url,d.bucket,d.region,flag(input.enabled)).run();return;
 }
 const p=await profile(scope,input);
 if(op==="update_profile"||op==="retire_profile"){
  only(input,op==="retire_profile"?["operation","profile_id","revision"]:["operation","profile_id","revision","display_name","destination_ref","endpoint_url","bucket_name","region","enabled"]);
  const retire=op==="retire_profile",enabled=retire?0:flag(input.enabled),d=retire?{opaque:p.destination_ref,url:p.endpoint_url,bucket:p.bucket_name,region:p.region}:destination(p.adapter_kind,input),name=retire?p.display_name:text(input.display_name,120);
  const identityChanged=d.opaque!==p.destination_ref||d.url!==p.endpoint_url||d.bucket!==p.bucket_name||d.region!==p.region||retire;
  if((!enabled||identityChanged)&&await db.prepare("SELECT 1 FROM ai_storage_settings WHERE tenant_id=? AND archive_profile_id=? AND enabled=1").bind(tenant,p.profile_id).first())fail(409,"Disable/archive policy or select another destination first");
  const results=await db.batch([
    ...(identityChanged?[db.prepare("UPDATE ai_storage_credentials SET revoked_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND profile_id=? AND revoked_at IS NULL AND EXISTS(SELECT 1 FROM ai_storage_profiles WHERE tenant_id=? AND profile_id=? AND revision=?)").bind(tenant,p.profile_id,tenant,p.profile_id,p.revision)]:[]),
    db.prepare("UPDATE ai_storage_profiles SET display_name=?,destination_ref=?,endpoint_url=?,bucket_name=?,region=?,enabled=?,retired_at=CASE WHEN ?=1 THEN CURRENT_TIMESTAMP ELSE retired_at END,verification_state='UNVERIFIED',revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND profile_id=? AND revision=? AND retired_at IS NULL").bind(name,d.opaque,d.url,d.bucket,d.region,enabled,retire?1:0,tenant,p.profile_id,p.revision)
  ]);changed(results[results.length-1]);return;
 }
 only(input,["operation","profile_id","revision","credentials"]);
 if(!["S3_COMPATIBLE","CUSTOM_HTTPS","ORACLE_COLLECTOR"].includes(p.adapter_kind))fail(400,"This adapter uses an approved local binding/reference, not credentials");
 const key=scope.env.AI_VAULT_ROOT_KEY;if(!key||!/^[a-f0-9]{64}$/i.test(key))return fail(503,"Dedicated AI credential vault not configured");
 const values=input.credentials;
 if(!values||typeof values!=="object"||Array.isArray(values))fail(400,"Invalid credential object");
 const entries=Object.entries(values as Record<string,unknown>);
 const accepted=p.adapter_kind==="S3_COMPATIBLE"?["access_key_id","secret_access_key","session_token"]:["api_key","token"];
 if(!entries.length||entries.some(([n,v])=>!accepted.includes(n)||typeof v!=="string"||!v.trim()||v.length>4096||/[\u0000-\u001f\u007f]/.test(v)))fail(400,"Invalid storage credentials");
 const version=(await db.prepare("SELECT COALESCE(MAX(credential_version),0)+1 AS n FROM ai_storage_credentials WHERE tenant_id=? AND profile_id=?").bind(tenant,p.profile_id).first<{n:number}>())?.n;
 if(!version)return fail(503,"Credential revision unavailable");
 const aad=["ai-storage-v1",tenant,p.profile_id,p.adapter_kind,p.destination_ref,p.endpoint_url,p.bucket_name,p.region,p.revision+1,version];
 const encrypted=await encryptMerchant(Object.fromEntries(entries),key,aad),digest=await digestHex(JSON.stringify(aad));
 const results=await db.batch([
  db.prepare("UPDATE ai_storage_credentials SET revoked_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND profile_id=? AND revoked_at IS NULL AND EXISTS(SELECT 1 FROM ai_storage_profiles WHERE tenant_id=? AND profile_id=? AND revision=?)").bind(tenant,p.profile_id,tenant,p.profile_id,p.revision),
  db.prepare("INSERT INTO ai_storage_credentials(tenant_id,profile_id,credential_version,encrypted_credentials,encryption_iv,scope_digest,profile_revision,stored_actor_ref) SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM ai_storage_profiles WHERE tenant_id=? AND profile_id=? AND revision=?)").bind(tenant,p.profile_id,version,encrypted.encrypted_credentials,encrypted.encryption_iv,digest,p.revision+1,String(scope.actor.staffId),tenant,p.profile_id,p.revision),
  db.prepare("UPDATE ai_storage_profiles SET verification_state='UNVERIFIED',revision=revision+1 WHERE tenant_id=? AND profile_id=? AND revision=?").bind(tenant,p.profile_id,p.revision)
 ]);changed(results[1]);changed(results[2]);
}

// Internal-only archive boundary for a future vetted storage worker. The same
// prepared encrypted envelope must persist in its outbox before dispatch, so
// a retry uses identical bytes. No HTTP handler invokes this boundary.
type PreparedCompactArchive={tenant:string;request_id:string;event_no:number;profile_id:string;profile_revision:number;object_ref:string;content_digest:string;wire_digest:string;wire:string};
type TrustedImmutableArchiveAdapter={
 putIfAbsent(objectRef:string,wire:string):Promise<"CREATED"|"EXISTS">;
 read(objectRef:string):Promise<{wire:string;immutable:boolean}|null>;
};
async function prepareCompactArchive(tenant:string,profile:Pick<Profile,"profile_id"|"revision">,row:{request_id:string;event_no:number;summary_json:string;content_digest:string},key:string):Promise<PreparedCompactArchive>{
 if(!/^[a-f0-9]{64}$/i.test(key)||await digestHex(row.summary_json)!==row.content_digest)throw Error("Archive source digest mismatch");
 const aad=["ai-storage-archive-v1",tenant,profile.profile_id,profile.revision,row.request_id,row.event_no,row.content_digest];
 const envelope=await encryptMerchant({summary:row.summary_json},key,aad);
 const wire=JSON.stringify({version:1,...envelope}),wire_digest=await digestHex(wire);
 const object_ref="ai-archive/"+await digestHex(JSON.stringify(aad))+".json";
 return {tenant,request_id:row.request_id,event_no:row.event_no,profile_id:profile.profile_id,profile_revision:profile.revision,object_ref,content_digest:row.content_digest,wire_digest,wire};
}
async function verifyCompactArchiveReadback(item:PreparedCompactArchive,adapter:TrustedImmutableArchiveAdapter){
 if(await digestHex(item.wire)!==item.wire_digest)throw Error("Archive envelope changed");
 const status=await adapter.putIfAbsent(item.object_ref,item.wire);
 if(status!=="CREATED"&&status!=="EXISTS")throw Error("Archive write not verified");
 const readback=await adapter.read(item.object_ref);
 if(!readback||!readback.immutable||readback.wire!==item.wire||await digestHex(readback.wire)!==item.wire_digest)throw Error("Immutable archive readback mismatch");
 // Exact readback is only a fixture-tested protocol; actual adapter must
 // independently prove immutability. Never accept these fields from a client.
 return {tenant_id:item.tenant,request_id:item.request_id,event_no:item.event_no,profile_id:item.profile_id,profile_revision:item.profile_revision,immutable_object_ref:item.object_ref,content_digest:item.content_digest,wire_digest:item.wire_digest};
}

return {aiStorageState,aiStorageWrite,eligibleFifo,prepareCompactArchive,verifyCompactArchiveReadback};
}
