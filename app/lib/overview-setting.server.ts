import type {StaffSession} from "./auth.server";
import {summaryRevisionStatement} from "../../src/core/cacheLayer";

export type OverviewMode="inherit"|"on"|"off";
export type OverviewHistory={id:"central_overview";version:1;source:"native"|"hub";operation:"set"|"rollback";revision:string;previousRevision:string|null;previous:OverviewMode;mode:OverviewMode;actor:number;at:number;releaseSha:string|null;mac:string|null};
export type OverviewSetting={mode:OverviewMode;revision:string|null;history:OverviewHistory|null;serialized:string|null};
export type SettingsFence={sql:string;args:(string|number|null)[]};
const key="enterprise.owner_standalone.central_overview",tenant="owner_standalone",eventKey="feature:central_overview";
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
export const overviewMode=(v:unknown):v is OverviewMode=>v==="inherit"||v==="on"||v==="off";
export const overviewRevision=(v:unknown):v is string|null=>v===null||typeof v==="string"&&uuid.test(v);
const validSha=(v:unknown)=>v===null||typeof v==="string"&&/^[a-f0-9]{40}$/.test(v);
const validMac=(v:unknown)=>v===null||typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);

export async function readOverviewSetting(db:D1Database):Promise<OverviewSetting|null>{
 const row=await db.prepare(`SELECT s.key AS present,s.value,r.revision,r.data FROM (SELECT 1) seed
  LEFT JOIN settings s ON s.key=? LEFT JOIN erp_reliability_state r ON r.tenant_id=? AND r.kind='summary' AND r.event_key=?`).bind(key,tenant,eventKey).first<{present:string|null;value:string|null;revision:string|null;data:string|null}>();
 const mode=row?.present===null?"inherit":row?.value;
 if(!row||!overviewMode(mode)||mode==="inherit"&&row.present!==null||!overviewRevision(row.revision))return null;
 if(row.revision===null)return row.data===null?{mode,revision:null,history:null,serialized:null}:null;
 if(typeof row.data!=="string"||row.data.length>1500)return null;
 let value:OverviewHistory;try{value=JSON.parse(row.data);}catch{return null;}
 if(!value||Object.keys(value).sort().join(",")!=="actor,at,id,mac,mode,operation,previous,previousRevision,releaseSha,revision,source,version"||value.id!=="central_overview"||value.version!==1||value.revision!==row.revision||!overviewRevision(value.previousRevision)||!overviewMode(value.previous)||value.mode!==mode||!["native","hub"].includes(value.source)||!["set","rollback"].includes(value.operation)||!Number.isSafeInteger(value.actor)||value.actor<=0||!Number.isSafeInteger(value.at)||value.at<=0||!validSha(value.releaseSha)||!validMac(value.mac))return null;
 return {mode,revision:row.revision,history:value,serialized:row.data};
}
export function overviewChange(before:OverviewSetting,mode:OverviewMode,actor:StaffSession,source:"native"|"hub",operation:"set"|"rollback",releaseSha:string|null):OverviewHistory{
 return {id:"central_overview",version:1,source,operation,revision:crypto.randomUUID(),previousRevision:before.revision,previous:before.mode,mode,actor:actor.staffId,at:Date.now(),releaseSha,mac:null};
}
export function nativeOverviewFence(actor:StaffSession):SettingsFence{
 return {sql:`EXISTS(SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id WHERE s.id=? AND s.role=? AND s.role IN ('admin','super_admin') AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1
  AND NOT EXISTS(SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=s.id) AND NOT EXISTS(SELECT 1 FROM staff_branch_scopes WHERE staff_id=s.id) AND NOT EXISTS(SELECT 1 FROM staff_direct_pop_scopes WHERE staff_id=s.id))`,args:[actor.staffId,actor.role]};
}
// The CAS is the first statement. Every later write requires its new revision;
// D1 batch failure rolls back the flag, history, audit and cache generation together.
export async function commitOverviewSetting(db:D1Database,before:OverviewSetting,change:OverviewHistory,fence:SettingsFence){
 if(change.previous!==before.mode||change.previousRevision!==before.revision||!overviewMode(change.mode)||!overviewRevision(change.revision)||change.revision===before.revision)throw new Response(null,{status:409});
 const data=JSON.stringify(change),match=`EXISTS(SELECT 1 FROM erp_reliability_state WHERE tenant_id=? AND kind='summary' AND event_key=? AND revision=?)`,matchArgs=[tenant,eventKey,change.revision];
 const claim=db.prepare(`INSERT INTO erp_reliability_state(tenant_id,kind,event_key,revision,data)
  SELECT ?,'summary',?,?,? WHERE (SELECT revision FROM erp_reliability_state WHERE tenant_id=? AND kind='summary' AND event_key=?) IS ?
  AND (SELECT data FROM erp_reliability_state WHERE tenant_id=? AND kind='summary' AND event_key=?) IS ?
  AND ((?='inherit' AND NOT EXISTS(SELECT 1 FROM settings WHERE key=?)) OR (?<>'inherit' AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value=?))) AND ${fence.sql}
  ON CONFLICT(tenant_id,kind,event_key) DO UPDATE SET revision=excluded.revision,data=excluded.data`).bind(tenant,eventKey,change.revision,data,tenant,eventKey,before.revision,tenant,eventKey,before.serialized,before.mode,key,before.mode,key,before.mode,...fence.args);
 const setting=change.mode==="inherit"?db.prepare("DELETE FROM settings WHERE key=? AND "+match).bind(key,...matchArgs):db.prepare("INSERT INTO settings(key,value) SELECT ?,? WHERE "+match+" ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(key,change.mode,...matchArgs);
 const history=db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'enterprise.feature.change','settings','tenant',?,? WHERE "+match).bind(change.actor,tenant,data,...matchArgs);
 const generation=summaryRevisionStatement(db,tenant,change.revision,{eventKey,revision:change.revision});
 const [cas,settingResult,audit,invalidate]=await db.batch([claim,setting,history,generation]);
 if(cas.meta.changes!==1){if([settingResult,audit,invalidate].some(row=>row.meta.changes!==0))throw new Response(null,{status:503});return false;}
 if(audit.meta.changes!==1||invalidate.meta.changes!==1||(change.mode!=="inherit"&&settingResult.meta.changes!==1))throw new Response(null,{status:503});
 return true;
}
export function overviewAuditExists(db:D1Database,state:OverviewSetting){
 if(!state.history||!state.serialized)return Promise.resolve(false);
 return db.prepare("SELECT 1 FROM erp_audit_logs WHERE entity_type='tenant' AND entity_id=? AND action='enterprise.feature.change' AND module='settings' AND actor_staff_id=? AND after_json=? LIMIT 1").bind(tenant,state.history.actor,state.serialized).first().then(Boolean);
}
