import {hasPermission,safeSecretEqual} from "./auth.server";
import {canManageFeatures,enterpriseFeatures} from "./enterprise-controls.server";
import {cascade} from "./cascade.server";
import {moduleAccess} from "./module-access.server";
import {unrestrictedDashboardScope} from "../../src/core/cacheLayer";
import {moduleHealthAllowed,runningModuleBuildSha} from "./module-health-review.server";
import {verifiedOverviewWriteFence,signOverviewSnapshot,type HubContext} from "./system-hub-access.server";
import {readOverviewSetting,overviewMode,overviewRevision,overviewChange,overviewAuditExists,commitOverviewSetting,type OverviewMode,type OverviewSetting} from "./overview-setting.server";

export type OverviewControl={mode:OverviewMode;revision:string|null;rollbackMode:OverviewMode|null};
const deny=(status:number):never=>{throw new Response(null,{status});};
async function qualifiedState(c:HubContext):Promise<{state:OverviewSetting;sha:string;rollbackMode:OverviewMode|null}|null>{
 const sha=runningModuleBuildSha();
 if(!sha||!moduleHealthAllowed(c)||!hasPermission(c.actor,"dashboard.view"))return null;
 const [access,manager,scope,flags,state,rights]=await Promise.all([moduleAccess(c.env),canManageFeatures(c.env,c.actor),unrestrictedDashboardScope(c.env.DB,c.actor),enterpriseFeatures(c.env),readOverviewSetting(c.env.DB),cascade(c.env,c.actor)]);
 const flag=flags.find(row=>row.id==="central_overview");
 if(!access.has("dashboard")||!access.pathAllowed("/")||!rights.owner||!rights.pathLevel("/")||!rights.cards("widget.central-overview")||!manager||!scope||!flag||flag.locked||!state||flag.enabled!==(state.mode==="on"))return null;
 let rollbackMode:OverviewMode|null=null;
 const record=state.history;
 if(record){
  if(!await overviewAuditExists(c.env.DB,state))return null;
  if(record.source==="hub"){
   if(!record.mac||!safeSecretEqual(record.mac,await signOverviewSnapshot(c,{...record,mac:null})))return null;
   if(record.releaseSha===sha&&record.operation==="set"&&record.previous!==record.mode)rollbackMode=record.previous;
  }else if(record.mac!==null||record.releaseSha!==null||record.operation!=="set")return null;
 }
 return {state,sha,rollbackMode};
}
export async function readOverviewControl(c:HubContext):Promise<OverviewControl|null>{
 const verified=await qualifiedState(c).catch(()=>null);
 return verified?{mode:verified.state.mode,revision:verified.state.revision,rollbackMode:verified.rollbackMode}:null;
}
export async function applyOverviewControl(c:HubContext,request:Request,body:Record<string,unknown>){
 const rollback=body.op==="overview-config-rollback";
 if(!rollback&&body.op!=="overview-feature")return deny(400);
 const keys=rollback?"confirm,expectedMode,expectedRevision,op,pin":"confirm,expectedMode,expectedRevision,mode,op,pin";
 if(Object.keys(body).sort().join(",")!==keys||body.confirm!==true||!overviewMode(body.expectedMode)||!overviewRevision(body.expectedRevision)||typeof body.pin!=="string")return deny(400);
 const verified=await qualifiedState(c);
 if(!verified)return deny(403);
 const {state,sha,rollbackMode}=verified;
 if(state.mode!==body.expectedMode||state.revision!==body.expectedRevision)return deny(409);
 let mode:OverviewMode;
 if(rollback){if(!rollbackMode)return deny(409);mode=rollbackMode;}
 else{
  if(body.mode!=="on"&&body.mode!=="off")return deny(400);
  if((state.mode==="on")===(body.mode==="on"))return deny(409);
  mode=body.mode;
 }
 const fence=await verifiedOverviewWriteFence(c,request,body.pin);
 const change=overviewChange(state,mode,c.actor,"hub",rollback?"rollback":"set",sha);
 change.mac=await signOverviewSnapshot(c,change);
 if(!await commitOverviewSetting(c.env.DB,state,change,fence))return deny(409);
 return {success:true};
}
