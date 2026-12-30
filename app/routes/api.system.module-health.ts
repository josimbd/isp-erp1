import {dashboardCounters} from "../../src/core/cacheLayer"
import {openCircuits} from "../../src/core/circuitBreaker"
import {listJobs,retryOnce} from "../../src/core/retryQueue"
import type {LoaderFunctionArgs,ActionFunctionArgs} from "react-router"
import {isSameOrigin,getStaffSession, hasPermission, type AuthEnv} from "../lib/auth.server"
import {platformSettingsOwner} from "../lib/master-settings-access.server"
import {installationTenant} from "../lib/installation-identity.server"
import {readHealth} from "../../src/core/health.server"

export async function loader({context, request}: LoaderFunctionArgs) {
  const send = (body: object, status = 200) => Response.json(body, {
    status, headers: {"Cache-Control": "private, no-store", "Vary": "Cookie"},
  })
  if (request.method !== "GET") return send({success:false}, 405)
  const env = context.cloudflare.env as AuthEnv
  try {
    const actor = await getStaffSession(env, request, false, {throwOnError:true})
    if (!actor) return send({success:false}, 401)
    if (!hasPermission(actor, "roles.manage") || !await platformSettingsOwner(env, actor))
      return send({success:false}, 403)
    const tenant = await installationTenant(env)
    const aggregate=await dashboardCounters(env,true,actor,context.cloudflare.ctx)
    const [modules,circuits,failed_jobs,packages,settings,menu]=await Promise.all([
      readHealth(env,tenant),openCircuits(env.DB,tenant).catch(()=>null),listJobs(env.DB,tenant).catch(()=>null),
      aggregate("packageMetadata",()=>env.DB.prepare("SELECT COUNT(*) AS total,COALESCE(SUM(is_active=1),0) AS active FROM packages").first()).catch(()=>null),
      aggregate("settingsMetadata",()=>env.DB.prepare("SELECT COUNT(*) AS total,COALESCE(SUM(status='active'),0) AS active FROM config_options").first()).catch(()=>null),
      aggregate("menuMetadata",()=>env.DB.prepare("SELECT COALESCE(revision_id,0) AS publishedRevision FROM erp_ui_publication WHERE singleton=1").first()).catch(()=>null)
    ])
    return send({checkedAt:new Date().toISOString(),modules,circuits,failed_jobs,metadata:{packages,settings,menu}})
  } catch {
    return send({success:false, tag:"[AUTH]", timestamp:new Date().toISOString()}, 503)
  }
}

export async function action({context,request}:ActionFunctionArgs) {
  const send=(status:number)=>Response.json({success:status===202},{status,
    headers:{"Cache-Control":"private, no-store","Vary":"Cookie"}})
  if(request.method!=="POST")return send(405)
  if(!isSameOrigin(request))return send(403)
  if(request.headers.get("Content-Type")?.split(";")[0]!=="application/json")return send(415)
  try{
    const env=context.cloudflare.env as AuthEnv
    const actor=await getStaffSession(env,request,false,{throwOnError:true})
    if(!actor)return send(401)
    if(!hasPermission(actor,"roles.manage")||!await platformSettingsOwner(env,actor))return send(403)
    const {requireLicensedAction}=await import("../lib/commercial-license.server")
    const blocked=await requireLicensedAction(context.cloudflare.env,request)
    if(blocked)return blocked
    const body=await request.json().catch(()=>null) as {id?:unknown,ticket?:unknown}|null
    if(typeof body?.id!=="string"||!/^(receipt_sms|invoice_sms|renewal):[1-9]\d{0,15}$/.test(body.id)
        ||typeof body.ticket!=="string"||!/^[a-f0-9-]{32,36}$/.test(body.ticket))return send(400)
    if(!hasPermission(actor,"customers.view")||!hasPermission(actor,body.id.startsWith("renewal:")?"network.mikrotik.manage":"billing.create_invoice"))return send(403)
    const tenant=await installationTenant(env)
    return send(await retryOnce(env.DB,tenant,actor.staffId,body.id,body.ticket)?202:409)
  }catch{return send(503)}
}
