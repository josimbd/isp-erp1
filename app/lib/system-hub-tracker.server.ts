import type {HubContext,verifiedOverviewWriteFence} from "./system-hub-access.server";
import type {Capability} from "./security-audit-providers.server";

export type TrackerSetting={enabled:boolean;revision:string|null};
const key=(c:HubContext)=>"system_hub.release_tracker.v1."+c.tenant;
type Fence=Awaited<ReturnType<typeof verifiedOverviewWriteFence>>;

export async function readReleaseTracker(c:HubContext):Promise<TrackerSetting|null>{
 const row=await c.env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key(c)).first<{value:string}>();
 if(!row)return {enabled:false,revision:null};
 try{
  const saved=JSON.parse(row.value);
  if(typeof saved?.enabled!=="boolean"||typeof saved.revision!=="string"||!saved.revision)return null;
  // Legacy URL is inert; it must never be returned or followed.
  return {enabled:saved.enabled,revision:saved.revision};
 }catch{return null;}
}

export async function saveReleaseTracker(c:HubContext,body:Record<string,unknown>,fence:Fence){
 const revision=body.revision;
 if("url" in body||typeof body.enabled!=="boolean"||(revision!==null&&(typeof revision!=="string"||!revision||revision.length>64)))return 400;
 const next=crypto.randomUUID();
 const write=revision===null
  ?c.env.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE "+fence.sql+" ON CONFLICT(key) DO NOTHING").bind(key(c),JSON.stringify({enabled:body.enabled,revision:next}),...fence.args)
  :c.env.DB.prepare("UPDATE settings SET value=json_set(value,'$.enabled',json(?),'$.revision',?),updated_at=CURRENT_TIMESTAMP WHERE key=? AND json_extract(value,'$.revision')=? AND "+fence.sql).bind(JSON.stringify(body.enabled),next,key(c),revision,...fence.args);
 const log=c.env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) SELECT ?,?,'system_hub','configuration',? WHERE changes()=1")
  .bind(c.actor.staffId,body.enabled?"system_hub.tracker.on":"system_hub.tracker.off",key(c));
 const [saved,audit]=await c.env.DB.batch([write,log]);
 return saved.meta.changes===1&&audit.meta.changes===1?200:409;
}

type SourceState=Capability|"not_configured";
export type ReleaseTrackerReview={
 releaseSha:string|null;workerVersion:{id:string;createdAt:string|null}|null;checkedAt:string;repository:string|null;github:SourceState;
 prs:{state:SourceState;rows:{number:number;title:string;head:string;branch:string;state:"draft"|"open"|"merged"|"closed"}[]};
 runs:{state:SourceState;rows:{name:string;head:string;status:string;conclusion:string|null;updatedAt:string|null}[]};
 notes:{state:SourceState;rows:{name:string;tag:string;summary:string;publishedAt:string|null}[]};
};
const obj=(v:unknown):Record<string,unknown>|null=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;
const sha=(v:unknown)=>typeof v==="string"&&/^[a-f0-9]{40}$/.test(v)?v:null;
const safeText=(v:unknown,max:number)=>typeof v==="string"?v.replace(/[\u0000-\u001f\u007f]/g," ").slice(0,max):"";
const stamp=(v:unknown)=>typeof v==="string"&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(v)&&Number.isFinite(Date.parse(v))?v:null;
const statusSet=new Set(["queued","in_progress","completed","waiting","requested","pending"]);
const conclusionSet=new Set(["success","failure","cancelled","skipped","timed_out","neutral","action_required","stale","startup_failure"]);
type ProviderGet=(url:URL,token:string)=>Promise<{state:Capability;data?:unknown;next?:string}>;
function section<T>(state:SourceState,rows:T[]=[]){return {state,rows};}
/** Bounded read-only provider metadata. A workflow result is not release approval. */
export async function collectReleaseReview(target:string,token:string,releaseSha:string|null,get:ProviderGet):Promise<ReleaseTrackerReview>{
 const result:ReleaseTrackerReview={releaseSha,workerVersion:null,checkedAt:new Date().toISOString(),repository:null,github:"not_configured",prs:section("not_configured"),runs:section("not_configured"),notes:section("not_configured")};
 if(!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/.test(target)||target.split("/").some(s=>s==="."||s===".."))return result;
 const path="/repos/"+target,origin="https://api.github.com";
 const identity=await get(new URL(path,origin),token),repo=obj(identity.data);
 result.github=identity.state;
 if(identity.state!=="ok")return result;
 if(typeof repo?.full_name!=="string"||repo.full_name.toLowerCase()!==target.toLowerCase()||!Number.isSafeInteger(repo.id)||Number(repo.id)<=0){result.github="unavailable";return result;}
 result.repository=repo.full_name;
 const [pulls,runs,notes]=await Promise.all([
  get(new URL(path+"/pulls?state=all&sort=updated&direction=desc&per_page=10",origin),token),
  get(new URL(path+"/actions/runs?per_page=20",origin),token),
  get(new URL(path+"/releases?per_page=5",origin),token)
 ]);
 const parse=<T>(r:Awaited<ReturnType<ProviderGet>>,items:unknown,limit:number,parseRow:(x:Record<string,unknown>)=>T|null)=>{
  if(r.state!=="ok")return section<T>(r.state);
  if(!Array.isArray(items)||items.length>limit)return section<T>("unavailable");
  const rows:T[]=[];for(const item of items){const x=obj(item),row=x&&parseRow(x);if(!row)return section<T>("unavailable");rows.push(row);}
  return section(r.next?"limited":"ok",rows);
 };
 result.prs=parse(pulls,pulls.data,10,row=>{
  const head=obj(row.head),commit=sha(head?.sha),title=safeText(row.title,180),branch=safeText(head?.ref,100);
  const state=row.state==="open"?(row.draft===true?"draft":"open"):row.state==="closed"?(stamp(row.merged_at)?"merged":"closed"):null;
  return state&&Number.isSafeInteger(row.number)&&Number(row.number)>0&&commit&&title&&branch&&typeof row.draft==="boolean"?{number:Number(row.number),title,head:commit,branch,state}:null;
 });
 result.runs=parse(runs,obj(runs.data)?.workflow_runs,20,row=>{
  const head=sha(row.head_sha),name=safeText(row.name,100),status=typeof row.status==="string"&&statusSet.has(row.status)?row.status:null;
  const conclusion=row.conclusion===null?null:typeof row.conclusion==="string"&&conclusionSet.has(row.conclusion)?row.conclusion:undefined;
  return head&&name&&status&&conclusion!==undefined?{name,head,status,conclusion,updatedAt:stamp(row.updated_at)}:null;
 });
 result.notes=parse(notes,notes.data,5,row=>{
  const tag=safeText(row.tag_name,100),name=safeText(row.name,180)||tag;
  return tag&&row.draft===false?{name,tag,summary:safeText(row.body,500),publishedAt:stamp(row.published_at)}:null;
 });
 return result;
}

export async function readReleaseReview(c:HubContext):Promise<ReleaseTrackerReview>{
 const {runningModuleBuildSha}=await import("./module-health-review.server");
 const releaseSha=runningModuleBuildSha();
 const metadata=(c.env as {CF_VERSION_METADATA?:{id?:unknown;timestamp?:unknown}}).CF_VERSION_METADATA;
 const id=typeof metadata?.id==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(metadata.id)?metadata.id:null;
 const workerVersion=id?{id,createdAt:stamp(metadata?.timestamp)}:null;
 const empty:ReleaseTrackerReview={releaseSha,workerVersion,checkedAt:new Date().toISOString(),repository:null,github:"not_configured",prs:section("not_configured"),runs:section("not_configured"),notes:section("not_configured")};
 // Only the existing owner-scoped, explicitly enabled read-only provider is used.
 if(c.tenant!=="owner_standalone")return empty;
 try{
  const env=c.env as import("./security-audit-vault.server").SecurityAuditEnv;
  if(!env.SECURITY_AUDIT_ROOT_KEY)return empty;
  type Config={revision:number;config_cipher:string;config_iv:string};
  const row=await env.DB.prepare("SELECT revision,config_cipher,config_iv FROM platform_security_audit WHERE tenant_id=? AND provider='github' AND enabled=1").bind(c.tenant).first<Config>();
  if(!row)return empty;
  const {open}=await import("./security-audit-vault.server"),{officialGet,targetValid}=await import("./security-audit-providers.server");
  const config=await open(env,c.tenant,"github","config",{encrypted_credentials:row.config_cipher,encryption_iv:row.config_iv});
  if(!targetValid("github",config.target)||!config.token)return {...empty,github:"unavailable"};
  const active=async()=>!!await env.DB.prepare("SELECT 1 FROM platform_security_audit WHERE tenant_id=? AND provider='github' AND enabled=1 AND revision=?").bind(c.tenant,row.revision).first();
  const review=await collectReleaseReview(config.target,config.token,releaseSha,async(url,token)=>await active()?officialGet(url,token):{state:"unavailable"});
  return await active()?{...review,workerVersion}:{...empty,github:"unavailable"};
 }catch{return {...empty,github:"unavailable"};}
}
