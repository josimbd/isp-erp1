import {failure, modules, report, type Failure, type ModuleName} from "./eventBus"
import type {AuthEnv} from "../../app/lib/auth.server"

const key = (tenant: string, name: ModuleName) => "module-health:v1:" + tenant + ":" + name
export function recorder(env: AuthEnv, tenant: string) {
  return async (entry: Failure) => {
    report(entry)
    // Keep only the UTC timestamp of the most recent observed error. No exception or payload.
    await env.CACHE.put(key(tenant, entry.module), entry.timestamp, {expirationTtl: 86400})
      .catch(() => report(failure(entry.module)))
  }
}
const smsSetting="sms_module_enabled";
export async function readSmsHealthSwitch(env:AuthEnv):Promise<"active"|"disabled"|"unknown"> {
  try {
    const row=await env.DB.prepare("SELECT value FROM settings WHERE key=?").bind(smsSetting).first<{value:string|null}>();
    return !row||row.value==="0"?"disabled":row.value==="1"?"active":"unknown";
  }catch{return "unknown";}
}
const probes: Record<ModuleName, string> = {
  AUTH: "SELECT 1 FROM staff LIMIT 1",
  CLIENT_POP: "SELECT 1 FROM customers LIMIT 1",
  BILLING: "SELECT 1 FROM payment_settlements LIMIT 1",
  MIKROTIK_API: "SELECT 1 FROM mikrotik_agent_commands LIMIT 1",
  OLT_SNMP: "SELECT 1 FROM olt_connector_samples LIMIT 1",
  SMS_SWITCH: "SELECT 1 FROM settings WHERE key=? LIMIT 1",
  ATTENDANCE: "SELECT 1 FROM hrm_attendance_events LIMIT 1",
  UI_PORTAL: "SELECT 1 FROM invoices LIMIT 1",
}
export function readHealth(env: AuthEnv, tenant: string, selected:readonly ModuleName[]=modules) {
  return Promise.all(selected.map(async module => {
    const tag = "[" + module + "]"
    try {
      const statement=env.DB.prepare(probes[module]);
      const [, last] = await Promise.all([
        (module==="SMS_SWITCH"?statement.bind(smsSetting):statement).first(),
        env.CACHE.get(key(tenant, module)),
      ])
      if (last && new Date(last).toISOString() !== last) throw Error()
      return {module, tag, status: last ? "recent-error" : "readable", timestamp: last || null}
    } catch {
      const issue = failure(module)
      report(issue)
      return {...issue, status: "unavailable"}
    }
  }))
}
