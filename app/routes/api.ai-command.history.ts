import type {LoaderFunctionArgs} from "react-router";
import {hasPermission,type AuthEnv} from "../lib/auth.server";
import {cascade} from "../lib/cascade.server";
import {aiCommandScope} from "../lib/ai-command/identity.server";
import {localFailure,localJson,readLocalHistory} from "../lib/ai-command/local-brain.server";
export async function loader({request,context}:LoaderFunctionArgs) { try {
 const scope=await aiCommandScope(context.cloudflare.env as AuthEnv,request,"read");
 if(!hasPermission(scope.actor,"ai.command.history")||!(await cascade(scope.env,scope.actor)).permission("ai.command.history"))return localJson({success:false,error:"AI history permission required"},403);
 const events=await readLocalHistory(scope);
 if(!scope.canConfigure)return localJson({success:true,events});
 const config=await scope.db.prepare("SELECT event_id AS request_id, 0 AS event_no,event_type,'RECORDED' AS status,event_type AS reason_code,created_at FROM ai_config_events WHERE tenant_id=? ORDER BY created_at DESC LIMIT 100").bind(scope.tenant).all();
 const release=await scope.db.prepare("SELECT request_id,0 AS event_no,event_kind AS event_type,'RECORDED' AS status,event_kind AS reason_code,created_at FROM ai_release_config_events WHERE tenant_id=? ORDER BY created_at DESC LIMIT 100").bind(scope.tenant).all();
 return localJson({success:true,events:[...events,...config.results,...release.results].sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at))).slice(0,200)});
} catch(error) {return localFailure(error);} }
