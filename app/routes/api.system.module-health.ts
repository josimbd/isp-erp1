import type {LoaderFunctionArgs} from "react-router"
import {getStaffSession, hasPermission, type AuthEnv} from "../lib/auth.server"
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
    return send({checkedAt:new Date().toISOString(), modules:await readHealth(env, tenant)})
  } catch {
    return send({success:false, tag:"[AUTH]", timestamp:new Date().toISOString()}, 503)
  }
}
