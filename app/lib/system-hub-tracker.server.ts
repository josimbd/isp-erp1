import type {HubContext,verifiedOverviewWriteFence} from "./system-hub-access.server";

export type TrackerSetting={enabled:boolean;url:string;revision:string|null};
const key=(c:HubContext)=>"system_hub.release_tracker.v1."+c.tenant;
type Fence=Awaited<ReturnType<typeof verifiedOverviewWriteFence>>;

function trackerUrl(value:unknown){
 if(typeof value!=="string"||value.length>2048||!/^https:\/\//i.test(value)||/[\s\\]/.test(value))return null;
 try{
  const url=new URL(value);
  if(url.protocol!=="https:"||!url.hostname||url.username||url.password||url.search||url.hash)return null;
  return url.href.length<=2048?url.href:null;
 }catch{return null;}
}

export async function readReleaseTracker(c:HubContext):Promise<TrackerSetting|null>{
 const row=await c.env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(key(c)).first<{value:string}>();
 if(!row)return {enabled:false,url:"",revision:null};
 try{
  const saved=JSON.parse(row.value);
  const url=trackerUrl(saved?.url);
  if(!url||typeof saved.enabled!=="boolean"||typeof saved.revision!=="string"||!saved.revision)return null;
  return {url,enabled:saved.enabled,revision:saved.revision};
 }catch{return null;}
}

export async function saveReleaseTracker(c:HubContext,body:Record<string,unknown>,fence:Fence){
 const url=trackerUrl(body.url),revision=body.revision;
 if(!url||typeof body.enabled!=="boolean"||(revision!==null&&(typeof revision!=="string"||!revision||revision.length>64)))return 400;
 const next=JSON.stringify({url,enabled:body.enabled,revision:crypto.randomUUID()});
 // Only create a missing setting or replace the exact revision the owner saw.
 const write=revision===null
  ?c.env.DB.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE "+fence.sql+" ON CONFLICT(key) DO NOTHING").bind(key(c),next,...fence.args)
  :c.env.DB.prepare("UPDATE settings SET value=?,updated_at=CURRENT_TIMESTAMP WHERE key=? AND json_extract(value,'$.revision')=? AND "+fence.sql).bind(next,key(c),revision,...fence.args);
 const log=c.env.DB.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id) SELECT ?,?,'system_hub','configuration',? WHERE changes()=1")
  .bind(c.actor.staffId,body.enabled?"system_hub.tracker.on":"system_hub.tracker.off",key(c));
 const [saved,audit]=await c.env.DB.batch([write,log]);
 return saved.meta.changes===1&&audit.meta.changes===1?200:409;
}
