/** Read-only live PPPoE presence summary. An enabled service or an online
 * Router Agent is not evidence of a customer's active PPPoE connection.
 * Count only independently verified customer_connection_state observations
 * received in the last five minutes. Unobserved/stale clients remain unknown.
 */
import { INACTIVE_PENDING_CLIENT_BILLING_SQL } from "./billing-status";
import type { StaffSession } from "./auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";

export type CustomerPresenceCounts = {
  online: number;
  offline: number;
  unknown: number;
  total: number;
  available: boolean;
};

export async function getCustomerPresenceCounts(db: D1Database, session?: StaffSession | null, excludeLeft = false, inactivePendingOnly = false): Promise<CustomerPresenceCounts> {
  try {
    const unrestricted = session === undefined || session?.role === "admin" || session?.role === "super_admin";
    const scope = (unrestricted ? "1=1" : STAFF_CUSTOMER_SCOPE_SQL) + (excludeLeft ? " AND lower(trim(COALESCE(c.status,'')))<>'left' AND lower(trim(COALESCE(c.billing_status,'')))<>'left'" : "") + (inactivePendingOnly ? " AND "+INACTIVE_PENDING_CLIENT_BILLING_SQL : "");
    const row = await db.prepare(`
      SELECT COUNT(*) AS total,
        COALESCE(SUM(CASE WHEN cs.connection_status='online'
          AND cs.last_checked_at IS NOT NULL
          AND datetime(cs.last_checked_at)>=datetime('now','-5 minutes')
          AND datetime(cs.last_checked_at)<=datetime('now','+1 minute')
          THEN 1 ELSE 0 END),0) AS online,
        COALESCE(SUM(CASE WHEN cs.connection_status='offline'
          AND cs.last_checked_at IS NOT NULL
          AND datetime(cs.last_checked_at)>=datetime('now','-5 minutes')
          AND datetime(cs.last_checked_at)<=datetime('now','+1 minute')
          THEN 1 ELSE 0 END),0) AS offline
      FROM customers c
      LEFT JOIN customer_connection_state cs ON cs.customer_id=c.id
      WHERE c.archived_at IS NULL
        AND ${scope}
    `).bind(...(unrestricted ? [] : [session?.staffId ?? 0])).first<{ total: number; online: number; offline: number }>();
    const total = Number(row?.total || 0);
    const online = Number(row?.online || 0);
    const offline = Number(row?.offline || 0);
    if (![total, online, offline].every(Number.isFinite) || online + offline > total)
      throw new Error("Invalid client presence aggregate");
    return { total, online, offline, unknown: total - online - offline, available: true };
  } catch (error) {
    console.error("Customer presence summary unavailable", error);
    // Never show a fake zero count on missing D1 tables or query errors.
    return { total: 0, online: 0, offline: 0, unknown: 0, available: false };
  }
}

