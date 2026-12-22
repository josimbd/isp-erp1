import { customerGraceSql } from "./customer-grace";
import { notifySuspension } from "./sms";

export interface SuspendResult {
  checked: number;
  suspended: number;
  notified: number;
  errors: number;
  ran_at: string;
}

export async function runAutoSuspend(db: D1Database, deploymentLiveSetting?:string): Promise<SuspendResult> {
  const result: SuspendResult = {
    checked: 0,
    suspended: 0,
    notified: 0,
    errors: 0,
    ran_at: new Date().toISOString(),
  };

  // Suspension affects real customer connectivity. It is opt-in and remains
  // disabled until an administrator explicitly sets this setting to "true".
  const enabled = await db.prepare(
    "SELECT value FROM settings WHERE key = 'auto_suspend_enabled'"
  ).first<{ value: string }>();
  if (enabled?.value !== "true") return result;

  const { results: overdue } = await db.prepare(
    "SELECT DISTINCT c.id, c.name, c.phone, COUNT(i.id) as oc, COALESCE(SUM(i.amount),0) as td " +
    "FROM customers c JOIN invoices i ON i.customer_id=c.id " +
    "WHERE c.status='active' AND COALESCE(c.is_vip,0)=0 AND i.status IN ('unpaid','overdue') AND i.due_date < date('now') " +
    "GROUP BY c.id"
  ).all<any>();
  result.checked = overdue.length;

  for (const customer of overdue) {
    try {
      await db.prepare(
        "UPDATE invoices SET status='overdue' WHERE customer_id=? AND status='unpaid' AND due_date < date('now')"
      ).bind(customer.id).run();

      const grace = await db.prepare(
        "SELECT value FROM settings WHERE key='suspend_grace_days'"
      ).first<{ value: string }>();
      const parsedGrace = Number.parseInt(grace?.value || "7", 10);
      const graceDays = Number.isFinite(parsedGrace) ? Math.min(90, Math.max(0, parsedGrace)) : 7;

      const { results: past } = await db.prepare(
        "SELECT id FROM invoices WHERE customer_id=? AND status='overdue' AND due_date < date('now',?) LIMIT 1"
      ).bind(customer.id, "-" + graceDays + " days").all();

      if (past.length > 0) {
        const changed=await db.prepare(
          `UPDATE customers AS c SET status='suspended',updated_at=datetime('now') WHERE c.id=? AND c.status='active'
           AND c.archived_at IS NULL AND COALESCE(c.is_vip,0)=0 AND COALESCE(${customerGraceSql},'')<date('now','+6 hours')`
        ).bind(customer.id).run();
        if(!changed.meta.changes)continue;
        result.suspended++;
        if (customer.phone) {
          const sent = await notifySuspension(db, customer.name, customer.phone, deploymentLiveSetting);
          if (sent.success) result.notified++;
        }
        await db.prepare(
          "INSERT INTO system_logs (level, category, message, entity_type, entity_id) VALUES ('warning','billing',?, 'customer', ?)"
        ).bind("Auto-suspended: " + customer.name, customer.id).run();
      }
    } catch {
      result.errors++;
    }
  }
  return result;
}

export async function restoreCustomer(db: D1Database, id: number) {
  // Fail closed: payment recovery must never reactivate an inactive, blocked,
  // terminated or otherwise manually managed customer.
  const restored = await db.prepare("UPDATE customers SET status='active', updated_at=datetime('now') WHERE id=? AND status='suspended'").bind(id).run();
  if (!restored.meta?.changes) return;
  await db.prepare(
    "INSERT INTO system_logs (level, category, message, entity_type, entity_id) VALUES ('info','billing',?, 'customer', ?)"
  ).bind("Customer restored: " + id, id).run();
}
