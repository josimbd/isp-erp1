import {recurringDiscountReady} from "./billing-discount";
import { ACTIVE_BILLING_CUSTOMER_SQL, FREE_TIER_CUSTOMER_SQL } from "./billing-eligibility";
import {prorateActivation,activationCycleSql,permanentAutoBilling,freeZeroInvoiceSetting} from "./billing-proration.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";

/** Evaluate installation-wide admin access and current assignments in the same query. */
export function billingRunCustomerScope(staffId: number, role: string) {
  if (role === "admin" || role === "super_admin") {
    return {
      sql: `AND (NOT EXISTS (SELECT 1 FROM enterprise_staff_scopes WHERE staff_id=?) OR ${STAFF_CUSTOMER_SCOPE_SQL})`,
      args: [staffId, staffId],
    };
  }
  return { sql: `AND ${STAFF_CUSTOMER_SCOPE_SQL}`, args: [staffId] };
}

type MonthlyBillingInput = {
  period: string;
  dueDate: string;
  initiatedByName: string;
  initiatedByEmail: string;
  notifySms: boolean;
  notifyEmail: boolean;
  generationMode: "monthly_fixed_date" | "client_billing_date";
  fixedBillingDay: number;
  dueDay: number;
  asOfDate: string;
  activationCatchUp?:boolean;
} & (
  | { source: "manual"; initiatedBy: number; initiatedByRole: string }
  | { source: "scheduled"; initiatedBy: null }
);

export async function generateMonthlyInvoices(db: D1Database, input: MonthlyBillingInput) {
  // The fixed-date mode must stamp the configured billing date, not the first
  // of the month. Clamp 29–31 to the actual last day (including leap years).
  const [billingYear, billingMonth] = input.period.split("-").map(Number);
  const monthLastDay = new Date(Date.UTC(billingYear, billingMonth, 0)).getUTCDate();
  const fixedIssueDay = Math.min(Math.max(1, Math.trunc(input.fixedBillingDay)), monthLastDay);
  const issueDate = `${input.period}-${String(fixedIssueDay).padStart(2, "0")}`;
  const runId = crypto.randomUUID();
  const scope = input.source === "manual"
    ? billingRunCustomerScope(input.initiatedBy, input.initiatedByRole)
    : { sql: "", args: [] };
  const effectiveCustomerBillingDay = "min(coalesce(c.billing_day, cycle.fixed_billing_day), CAST(strftime('%d', date(cycle.period || '-01', '+1 month', '-1 day')) AS INTEGER))";
  const clientIssueDate = `cycle.period || '-' || printf('%02d', ${effectiveCustomerBillingDay})`;
  const clientDuePeriod = `CASE WHEN cycle.due_day >= ${effectiveCustomerBillingDay} THEN cycle.period ELSE strftime('%Y-%m', date(cycle.period || '-01', '+1 month')) END`;
  const clientDueDate = `(${clientDuePeriod} || '-' || printf('%02d', min(cycle.due_day, CAST(strftime('%d', date(${clientDuePeriod} || '-01', '+1 month', '-1 day')) AS INTEGER))))`;
  const issueDateExpr = input.generationMode === "client_billing_date" ? clientIssueDate : "cycle.issue_date";
  const dueDateExpr = input.generationMode === "client_billing_date" ? clientDueDate : "cycle.due_date";
  const clientDueFilter = input.generationMode === "client_billing_date"
    ? `AND (c.billing_start_month IS NULL OR c.billing_start_month <= cycle.period) AND ${clientIssueDate} <= ?`
    : "";
  if(!/^\d{4}-\d{2}-\d{2}$/.test(input.asOfDate))throw Error("Invalid billing date");
  const enabled=await prorateActivation(db);
  const day=input.generationMode==="client_billing_date"?"coalesce(c.billing_day,cycle.fixed_billing_day)":"cycle.fixed_billing_day";
  const cycle=activationCycleSql(issueDateExpr,day,"'"+input.asOfDate+"'");
  const amount=enabled?cycle.amount:"round(c.monthly_bill, 2)";
  const startFilter = await permanentAutoBilling(db) ? "AND (nullif(c.billing_start_month,'') IS NULL OR c.billing_start_month <= cycle.period) AND (nullif(c.connection_date,'') IS NULL OR date(c.connection_date)<='"+input.asOfDate+"')" : "";
  const activationFilter=startFilter+" "+(enabled?"AND EXISTS(SELECT 1 FROM settings WHERE key='billing.prorate_activation_cycle' AND value='1') AND "+cycle.eligible+(input.activationCatchUp?" AND "+cycle.start+">"+issueDateExpr+" AND "+cycle.end+">'"+input.asOfDate+"'":""):input.activationCatchUp?"AND 0":"");
  const billedOn=enabled?"max("+issueDateExpr+",coalesce("+cycle.start+","+issueDateExpr+"))":issueDateExpr;
  const nextDueMonth="date("+dueDateExpr+",'start of month','+1 month')";
  const nextDue="date("+nextDueMonth+",printf('+%d days',min(cycle.due_day,cast(strftime('%d',date("+nextDueMonth+",'+1 month','-1 day')) as integer))-1))";
  const payableOn=enabled?"CASE WHEN "+dueDateExpr+"<"+billedOn+" THEN "+nextDue+" ELSE "+dueDateExpr+" END":dueDateExpr;
  const withDiscount=await recurringDiscountReady(db);
  const freeRecords=!input.activationCatchUp&&(await db.prepare("SELECT value FROM settings WHERE key=?").bind(freeZeroInvoiceSetting).first<{value:string}>())?.value==="1";
  const statements = [
    db.prepare(`
      INSERT OR IGNORE INTO invoices
        (invoice_number, customer_id, package_id, amount, status, issue_date, due_date, notes, billing_period, billing_run_id)
      SELECT
        'JBD-' || replace(cycle.period, '-', '') || '-' || upper(hex(randomblob(8))),
        c.id, c.package_id, ${amount}, 'unpaid', ${billedOn}, ${payableOn},
        'Monthly bill for ' || cycle.period, cycle.period, cycle.run_id
      FROM customers c
      CROSS JOIN (SELECT ? AS period, ? AS issue_date, ? AS due_date, ? AS run_id, ? AS due_day, ? AS fixed_billing_day) cycle
      WHERE ${ACTIVE_BILLING_CUSTOMER_SQL}
        AND round(coalesce(c.monthly_bill, 0), 2) > 0
        ${activationFilter}
        ${clientDueFilter}
        ${scope.sql}
        AND NOT EXISTS (
          SELECT 1 FROM invoices existing
          WHERE existing.customer_id = c.id
            AND (existing.billing_period = cycle.period
              OR (existing.billing_period IS NULL AND substr(existing.issue_date, 1, 7) = cycle.period))
        )
    `.replace("billing_period, billing_run_id)",withDiscount?"billing_period, billing_run_id, permanent_discount_pending)":"billing_period, billing_run_id)").replace("cycle.period, cycle.run_id",withDiscount?"cycle.period, cycle.run_id, 1":"cycle.period, cycle.run_id")).bind(input.period, issueDate, input.dueDate, runId, input.dueDay, input.fixedBillingDay,
      ...(input.generationMode === "client_billing_date" ? [input.asOfDate] : []), ...scope.args),
    // Free-tier ৳0 records use their own run marker, so they are never counted,
    // totalled or announced as a bill.
    ...(freeRecords?[db.prepare(`
      INSERT OR IGNORE INTO invoices
        (invoice_number, customer_id, package_id, amount, status, issue_date, due_date, paid_date, notes, billing_period, billing_run_id${withDiscount?", permanent_discount_pending":""})
      SELECT
        'JBD-' || replace(cycle.period, '-', '') || '-' || upper(hex(randomblob(8))),
        c.id, c.package_id, 0, 'paid', ${issueDateExpr}, ${dueDateExpr}, ${issueDateExpr},
        'Free service for ' || cycle.period, cycle.period, cycle.run_id || ':free'${withDiscount?", 1":""}
      FROM customers c
      CROSS JOIN (SELECT ? AS period, ? AS issue_date, ? AS due_date, ? AS run_id, ? AS due_day, ? AS fixed_billing_day) cycle
      WHERE ${FREE_TIER_CUSTOMER_SQL}
        ${startFilter}
        ${clientDueFilter}
        ${scope.sql}
        AND NOT EXISTS (
          SELECT 1 FROM invoices existing
          WHERE existing.customer_id = c.id
            AND (existing.billing_period = cycle.period
              OR (existing.billing_period IS NULL AND substr(existing.issue_date, 1, 7) = cycle.period))
        )
    `).bind(input.period, issueDate, input.dueDate, runId, input.dueDay, input.fixedBillingDay,
      ...(input.generationMode === "client_billing_date" ? [input.asOfDate] : []), ...scope.args)]:[]),
    db.prepare(`
      INSERT OR IGNORE INTO invoice_notification_queue (invoice_id, channel)
      SELECT i.id, 'sms' FROM invoices i JOIN customers c ON c.id=i.customer_id
      WHERE i.billing_run_id=? AND ?=1 AND trim(coalesce(c.phone,''))<>''
        AND EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1')
    `).bind(runId, input.notifySms ? 1 : 0),
    db.prepare(`
      INSERT OR IGNORE INTO invoice_notification_queue (invoice_id, channel)
      SELECT i.id, 'email' FROM invoices i JOIN customers c ON c.id=i.customer_id
      WHERE i.billing_run_id=? AND ?=1 AND trim(coalesce(c.email,''))<>''
    `).bind(runId, input.notifyEmail ? 1 : 0),
    db.prepare(`
      INSERT INTO invoice_generation_runs
        (run_id,billing_period,due_date,initiated_by,initiated_by_name,initiated_by_email,source,invoice_count,total_amount,sms_requested,email_requested)
      SELECT ?, ?, ?, ?, ?, ?, ?, COUNT(*), coalesce(SUM(amount),0), ?, ?
      FROM invoices WHERE billing_run_id=?
      ${input.activationCatchUp?"HAVING count(*)>0":""}
    `).bind(runId, input.period, input.dueDate, input.initiatedBy, input.initiatedByName,
      input.initiatedByEmail, input.source, input.notifySms ? 1 : 0, input.notifyEmail ? 1 : 0, runId)
  ];
  const results = await db.batch(statements);
  const created = Number(results[0]?.meta?.changes || 0);
  const freeCreated = freeRecords ? Number(results[1]?.meta?.changes || 0) : 0;
  const run = await db.prepare(`
    SELECT total_amount,
      (SELECT COUNT(*) FROM invoice_notification_queue q JOIN invoices i ON i.id=q.invoice_id WHERE i.billing_run_id=? AND q.channel='sms') AS sms_queued,
      (SELECT COUNT(*) FROM invoice_notification_queue q JOIN invoices i ON i.id=q.invoice_id WHERE i.billing_run_id=? AND q.channel='email') AS email_queued
    FROM invoice_generation_runs WHERE run_id=?
  `).bind(runId, runId, runId).first<{total_amount:number;sms_queued:number;email_queued:number}>();
  return {
    runId,
    period: input.period,
    created,
    freeCreated,
    totalAmount: Number(run?.total_amount || 0),
    smsQueued: Number(run?.sms_queued || 0),
    emailQueued: Number(run?.email_queued || 0)
  };
}

export async function runScheduledMonthlyBilling(db: D1Database, now: Date) {
  const settings = await db.prepare(`
    SELECT enabled,billing_day,billing_hour,billing_minute,due_day,notify_sms,notify_email,
      generation_mode,fixed_billing_day,invoice_due_day
    FROM monthly_billing_settings WHERE id=1
  `).first<{enabled:number;billing_day:number;billing_hour:number;billing_minute:number;due_day:number;notify_sms:number;notify_email:number;generation_mode:"monthly_fixed_date"|"client_billing_date";fixed_billing_day:number;invoice_due_day:number}>();
  if (!settings?.enabled) return null;

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(now).reduce<Record<string,string>>((out, part) => { out[part.type] = part.value; return out; }, {});
  const mode = settings.generation_mode === "client_billing_date" ? "client_billing_date" : "monthly_fixed_date";
  const fixedDay = Number(settings.fixed_billing_day || settings.billing_day || 1);
  if (Number(parts.hour) !== Number(settings.billing_hour) || Number(parts.minute) !== Number(settings.billing_minute)) return null;
  const actualDay=Math.min(fixedDay,new Date(Date.UTC(Number(parts.year), Number(parts.month),0)).getUTCDate());
  const activationCatchUp=mode==="monthly_fixed_date"&&Number(parts.day)!==actualDay;
  if(activationCatchUp&&!await prorateActivation(db))return null;
  const period = activationCatchUp&&Number(parts.day)<actualDay?new Date(Date.UTC(Number(parts.year),Number(parts.month)-2,1)).toISOString().slice(0,7): `${parts.year}-${parts.month}`;
  const dueDay = Number(settings.invoice_due_day || settings.due_day || 10);
  const lastDay = new Date(Date.UTC(Number(period.slice(0,4)), Number(period.slice(5)), 0)).getUTCDate();
  const effectiveFixedDay = Math.min(fixedDay,lastDay);
  const invoiceDuePeriod = dueDay < effectiveFixedDay
    ? new Date(Date.UTC(Number(period.slice(0,4)),Number(period.slice(5)),1)).toISOString().slice(0,7)
    : period;
  const [dueYear,dueMonth] = invoiceDuePeriod.split("-").map(Number);
  const dueDate = `${invoiceDuePeriod}-${String(Math.min(dueDay,new Date(Date.UTC(dueYear,dueMonth,0)).getUTCDate())).padStart(2,"0")}`;
  const details:MonthlyBillingInput={
    period, dueDate, initiatedBy: null, initiatedByName: "Monthly billing scheduler",
    initiatedByEmail: "", source: "scheduled", activationCatchUp,
    notifySms: Boolean(settings.notify_sms), notifyEmail: Boolean(settings.notify_email),
    generationMode: mode, fixedBillingDay: fixedDay, dueDay,
    asOfDate: `${parts.year}-${parts.month}-${parts.day}`
  };
  if(mode==="client_billing_date"&&await prorateActivation(db)){
    const previous=new Date(Date.UTC(Number(parts.year),Number(parts.month)-2,1)).toISOString().slice(0,7);
    await generateMonthlyInvoices(db,{...details,period:previous,activationCatchUp:true});
  }
  return generateMonthlyInvoices(db,details);
}

