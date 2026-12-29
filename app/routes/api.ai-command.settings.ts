import type {ActionFunctionArgs,LoaderFunctionArgs} from "react-router";
import {aiCommandScope,aiCommandJson,aiCommandFail,aiCommandInput,ensureAiSettings,type AiCommandEnv,type AiCommandScope} from "../lib/ai-command/identity.server";
const fields=["enabled","control_level","provider_dispatch_enabled","allow_paid","accept_global_solutions","smart_noc_sync_enabled","field_guide_enabled","quota_warn_percent"] as const;
function response(scope:AiCommandScope){
 return aiCommandJson({success:true,settings:{...scope.settings,installed:scope.installed,canConfigure:scope.canConfigure},canConfigure:scope.canConfigure});
}
export async function loader(args:LoaderFunctionArgs){
 try{
  const env=args.context.cloudflare.env as AiCommandEnv;
  // Owners can discover settings while off; operational users may read them only when enabled.
  let scope:AiCommandScope;
  try{scope=await aiCommandScope(env,args.request,"configure");}
  catch(error){if(!(error instanceof Response)||error.status!==403)throw error;scope=await aiCommandScope(env,args.request,"read");}
  return response(scope);
 }catch(error){return error instanceof Response?error:aiCommandFail(503,"AI settings unavailable");}
}
export async function action(args:ActionFunctionArgs){
 try{
  const input=await aiCommandInput(args.request);
  const env=args.context.cloudflare.env as AiCommandEnv;
  const scope=await aiCommandScope(env,args.request,"configure");
  if(!scope.installed)throw aiCommandFail(503,"AI Command Center schema not installed");
  if(input.revision!==scope.settings.revision)throw aiCommandFail(409,"Settings changed; reload");
  if(Object.keys(input).some(k=>k!=="revision"&&!fields.includes(k as typeof fields[number])))throw aiCommandFail(400,"Unsupported settings field");
  const next={...scope.settings};
  for(const key of fields){
   if(!Object.hasOwn(input,key))continue;
   const value=typeof input[key]==="boolean"?Number(input[key]):input[key];
   const valid=typeof value==="number"&&Number.isInteger(value)&&(key==="control_level"?value>=1&&value<=3:key==="quota_warn_percent"?value>=1&&value<=99:value===0||value===1);
   if(!valid)throw aiCommandFail(400,"Invalid AI setting");
   next[key]=value as number;
  }
  // The branch contains no verified external dispatcher, quota poller or global-rule importer.
  if(next.provider_dispatch_enabled!==0)throw aiCommandFail(409,"External dispatch is not verified");
  if(next.accept_global_solutions&&!scope.globalSolutionsGranted)throw aiCommandFail(403,"Global solutions not entitled");
  if(next.accept_global_solutions||next.smart_noc_sync_enabled)throw aiCommandFail(409,"Smart NOC/global solution synchronization is not verified");
  if(next.allow_paid)throw aiCommandFail(409,"Paid provider execution is not verified");
  await ensureAiSettings(scope);
  const result=await scope.db.prepare(`UPDATE ai_command_settings SET ${fields.map(field=>field+"=?").join(",")},updated_actor_ref=?,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE tenant_id=? AND revision=?`).bind(...fields.map(field=>next[field]),"staff:"+scope.actor.staffId,scope.tenant,scope.settings.revision).run();
  if(result.meta.changes!==1)throw aiCommandFail(409,"Settings changed; reload");
  return response({...scope,settings:{...next,revision:scope.settings.revision+1}});
 }catch(error){return error instanceof Response?error:aiCommandFail(503,"Unable to save AI settings");}
}
