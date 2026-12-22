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
const probes: Record<ModuleName, string> = {
  AUTH: "SELECT id FROM staff LIMIT 1",
  CLIENT_POP: "SELECT id,pop_id FROM customers LIMIT 1",
  BILLING: "SELECT payment_id,status FROM payment_settlements LIMIT 1",
  MIKROTIK_API: "SELECT router_id,status FROM mikrotik_agent_commands LIMIT 1",
  OLT_SNMP: "SELECT device_id,status,rx_power_dbm,tx_power_dbm FROM olt_connector_samples LIMIT 1",
  SMS_SWITCH: "SELECT 1 FROM settings WHERE key='sms_module_enabled' LIMIT 1",
  ATTENDANCE: "SELECT 1 FROM hrm_attendance_events LIMIT 1",
  UI_PORTAL: "SELECT id,status FROM invoices LIMIT 1",
}
export function readHealth(env: AuthEnv, tenant: string) {
  return Promise.all(modules.map(async module => {
    const tag = "[" + module + "]"
    try {
      const [, last] = await Promise.all([
        env.DB.prepare(probes[module]).first(),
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
