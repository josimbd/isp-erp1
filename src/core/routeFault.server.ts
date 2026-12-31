import {isRouteErrorResponse,type AppLoadContext} from "react-router";
import {getStaffSession,type AuthEnv} from "../../app/lib/auth.server";
import {installationTenant} from "../../app/lib/installation-identity.server";
import {moduleAccess} from "../../app/lib/module-access.server";
import {failure,report,type ModuleName} from "./eventBus";
import {recorder} from "./health.server";

// Exact optional UI pages only, never URLs supplied by users, webhooks,
// callbacks, credentials, protected billing/auth or RouterOS mutations.
const routeModules:Readonly<Record<string,ModuleName>>=Object.freeze({
 "/network/collector":"UI_PORTAL",
 "/network/collector/ubuntu":"UI_PORTAL",
 "/network/olt-switch":"OLT_SNMP",
 "/network/olt-dashboard":"OLT_SNMP",
 "/network/olt-snmp-monitoring":"OLT_SNMP",
 "/network/cache-server":"UI_PORTAL",
 "/settings/cache-server":"UI_PORTAL",
 "/settings/cache-licenses":"UI_PORTAL",
 "/settings/cache-enrollment":"UI_PORTAL",
 "/settings/ai-command-center":"UI_PORTAL",
 "/btrc/log-control":"UI_PORTAL",
 "/reports/btrc-ip-log":"UI_PORTAL",
 "/modules/hrm-attendance-report":"ATTENDANCE",
 "/modules/hrm-my-attendance":"ATTENDANCE",
 "/modules/hrm-attendance-history":"ATTENDANCE"
});
export function optionalRouteModule(path:string):ModuleName|null{
 const normalized=path.replace(/\.data$/,"").replace(/\/$/,"");
 return Object.hasOwn(routeModules,normalized)?routeModules[normalized]:null;
}
export function unexpectedRouteError(error:unknown):boolean{
 if(error instanceof Response||isRouteErrorResponse(error))return error.status>=500;
 return true;
}
const seen=new WeakSet<Request>();
const windowMs=60_000; // same safety cadence as the existing collector circuit
const nextConsole=new Map<ModuleName,number>();
function consoleFault(module:ModuleName){
 const now=Date.now();
 if((nextConsole.get(module)??0)>now)return;
 nextConsole.set(module,now+windowMs);report(failure(module));
}
/** Only server-observed read faults after live session and module checks.
 * Existing settings PK is a bounded atomic per-tenant/module write fence,
 * not a new health datastore. Existing recorder remains the sole projection.
 */
export async function recordReadFault(env:AuthEnv,request:Request,module:ModuleName,now=Date.now()){
 try{
  if(request.method!=="GET"||request.signal.aborted||optionalRouteModule(new URL(request.url).pathname)!==module)return false;
  if(!await getStaffSession(env,request,false,{throwOnError:true}))return false;
  const path=new URL(request.url).pathname;
  if(!(await moduleAccess(env)).pathAllowed(path))return false;
  const tenant=await installationTenant(env);
  const key="erp.reliability.route_fault.v1:"+encodeURIComponent(tenant)+":"+module;
  const result=await env.DB.prepare(`INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value
    WHERE settings.value NOT GLOB '*[^0-9]*' AND length(settings.value) BETWEEN 1 AND 16 AND CAST(settings.value AS INTEGER)<=?`)
    .bind(key,String(now),now-windowMs).run();
  if(Number(result.meta.changes)!==1)return false;
  await recorder(env,tenant)(failure(module));
  return true;
 }catch{return false;}
}
type FaultContext=AppLoadContext&{cloudflare?:{env:AuthEnv;ctx?:ExecutionContext};verificationRequest?:Request};
export function observeRouteError(error:unknown,request:Request,context:AppLoadContext){
 if(!unexpectedRouteError(error)||request.signal.aborted)return;
 const load=context as FaultContext,original=load.verificationRequest??request;
 if(seen.has(original))return;
 seen.add(original);
 const module=optionalRouteModule(new URL(request.url).pathname);
 // Public/core errors are sanitized but never persisted here. Payment and
 // other mutation outcomes preserve their existing authoritative audit paths.
 if(!module||request.method!=="GET"||!load.cloudflare?.ctx){consoleFault(module??"UI_PORTAL");return;}
 const env=load.cloudflare.env;
 try{load.cloudflare.ctx.waitUntil(recordReadFault(env,original,module).then(recorded=>{if(!recorded)consoleFault(module);}).catch(()=>consoleFault(module)));}catch{consoleFault(module);}
}
