import { hasPermission, type AuthEnv, type StaffSession } from "./auth.server";
import { installationTenant } from "./installation-identity.server";
import { hardwareAccess } from "./hardware-permissions.server";
import { hardwareAllowed } from "./hardware-permissions";
import { featureEnabled } from "./enterprise-controls.server";
import { deviceOverrides } from "./device-visibility.server";
import { permanentAutoBilling, prorateActivation } from "./billing-proration.server";
import { remainingBalance } from "./daily-billing-preflight";
import { readTrace, type EntryTools, type FirstServicePolicy, type Trace } from "./client-workflow";
import type { EntryLayout } from "./customer-entry";
const enabled = (layout: EntryLayout) =>
  layout.fields.some((f) => f.id === "fiber_code" && !f.hidden);
export async function latestInvoiceLabel(db: D1Database, id?: number) {
  const bill = id
    ? await db
        .prepare(
          `SELECT i.amount, i.status,${remainingBalance} AS due FROM invoices i WHERE i.customer_id=? AND i.archived_at IS NULL AND i.status IN ('paid','partial','unpaid','overdue') ORDER BY i.id DESC LIMIT 1`,
        )
        .bind(id)
        .first<{ amount: number; status: string; due: number }>()
    : null;
  return !bill
    ? "Pending"
    : bill.amount === 0
      ? "Free"
      : bill.status === "paid" || bill.due <= 0
        ? "Paid"
        : bill.due < bill.amount || bill.status === "partial"
          ? "Partial"
          : "Due";
}
// The form loaders have already authorized the installation and customer scope.
export async function firstServicePolicy(db: D1Database, canViewBill: boolean, id?: number): Promise<FirstServicePolicy | undefined> {
  if (!await permanentAutoBilling(db)) return undefined;
  const policy = await db.prepare("SELECT date('now','+6 hours') AS today,enabled FROM monthly_billing_settings WHERE id=1")
    .first<{today: string; enabled: number}>();
  const writer = await db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE (type='view' AND name='first_service_cycle') OR (type='trigger' AND name IN ('issue_first_service_bill','bill_on_client_creation','bill_on_first_activation'))").first<{count:number}>();
  const history = writer?.count !== 4 ? "unavailable" : !id ? "none" : !canViewBill ? "unavailable" :
    await db.prepare("SELECT 1 FROM invoices WHERE customer_id=? LIMIT 1").bind(id).first() ? "existing" : "none";
  return {today: policy?.today ?? "", enabled: policy?.enabled === 1, history, editing: Boolean(id)};
}
export async function entryTools(
  env: AuthEnv,
  actor: StaffSession,
  layout: EntryLayout,
  id?: number,
): Promise<EntryTools> {
  const db = env.DB;
  const [schedule, prorate, ready, firstService] = await Promise.all([
    db
      .prepare(
        "SELECT fixed_billing_day,generation_mode FROM monthly_billing_settings WHERE id=1",
      )
      .first<{ fixed_billing_day: number; generation_mode: string }>(),
    prorateActivation(db),
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='customer_fiber_traces'",
      )
      .first(),
    firstServicePolicy(db, hasPermission(actor, "billing.view"), id),
  ]);
  const tools: EntryTools = {
    day: schedule?.fixed_billing_day || 1,
    individual: schedule?.generation_mode === "client_billing_date",
    prorate,
    firstService,
    invoice: null,
    trace: null,
    sources: [],
    splitters: [],
  };
  if (
    hasPermission(actor, "billing.view") &&
    layout.fields.some((f) => f.id === "billing_status" && !f.hidden)
  ) {
    tools.invoice = await latestInvoiceLabel(db, id);
  }
  if (!ready || !enabled(layout)) return tools;
  const tenant = await installationTenant(env);
  tools.trace = (id
    ? await db
        .prepare(
          "SELECT source_label,upstream_cores,splitter_ratio,splitter_name,splitter_port,revision FROM customer_fiber_traces WHERE tenant_id=? AND customer_id=?",
        )
        .bind(tenant, id)
        .first<Trace>()
    : null) ?? {
    source_label: "",
    splitter_name: "",
    upstream_cores: null,
    splitter_ratio: null,
    splitter_port: null,
    revision: 0,
  };
  if (!hasPermission(actor, "network.nms.view")) return tools;
  const access = await hardwareAccess(db, actor);
  const all = access.head;
  const scope = all
    ? "1"
    : `EXISTS (SELECT 1 FROM enterprise_staff_scopes e WHERE e.staff_id=? AND e.branch_id=d.branch_id AND (e.pop_id IS NULL OR e.pop_id=d.pop_id)) AND EXISTS (SELECT 1 FROM staff_branch_scopes s WHERE s.staff_id=? AND s.branch_id=d.branch_id AND (s.pop_id IS NULL OR s.pop_id=d.pop_id))`;
  const args = all ? [] : [actor.staffId, actor.staffId];
  const links = await db
    .prepare(
      `SELECT d.id,d.name,d.parent_pon_key,j.joint_name FROM nms_splitters d LEFT JOIN nms_fiber_joint_feeds j ON j.splitter_id=d.id WHERE ${scope} ORDER BY d.name`,
    )
    .bind(...args)
    .all<{
      id: number;
      name: string;
      parent_pon_key: string | null;
      joint_name: string | null;
    }>();
  tools.splitters = links.results.map((l) => l.name + " #" + l.id);
  tools.sources = links.results.flatMap((l, i) => [
    tools.splitters[i],
    ...(l.joint_name ? ["TJ · " + l.joint_name] : []),
    ...(l.parent_pon_key ? ["PON · " + l.parent_pon_key] : []),
  ]);
  if (
    hasPermission(actor, "network.olt.view") &&
    hardwareAllowed(access, "olt.view") &&
    (await featureEnabled(env, "network_device_workspace")) &&
    !(await deviceOverrides(db, tenant, actor.role)).includes("family.olt")
  ) {
    // Keep the legacy inventory and its tenant-scoped collector overlays in the same place.
    const ports = await db
      .prepare(
        `
      SELECT d.branch_id,d.pop_id,d.name||' / '||coalesce(nullif(p.pon_name,''),p.pon_number) label
        FROM olt_pon_ports p JOIN network_devices d ON d.id=p.device_id
        JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?1
        LEFT JOIN network_workspace_devices w ON w.device_id=d.id
       WHERE coalesce(d.status,'') NOT IN ('inactive','archived') AND lower(coalesce(d.device_type,d.type))='olt'
         AND (w.tenant_id IS NULL OR w.tenant_id=?1)
      UNION ALL
      SELECT d.branch_id,d.pop_id,d.name||' / '||coalesce(nullif(p.name,''),p.port_key) label
        FROM network_olt_ports p JOIN network_olt_switches d ON d.tenant_id=p.tenant_id AND d.id=p.device_id
       WHERE d.tenant_id=?1 AND d.device_category='OLT' AND d.archived_at IS NULL AND p.kind='pon'
         AND (d.id NOT LIKE 'inventory:%' OR EXISTS (
           SELECT 1 FROM network_devices v JOIN reseller_wallet_installation i ON i.singleton=1 AND i.tenant_id=?1
           LEFT JOIN network_workspace_devices w ON w.device_id=v.id
           WHERE d.id='inventory:'||v.id AND v.branch_id IS d.branch_id AND v.pop_id IS d.pop_id
             AND coalesce(v.status,'') NOT IN ('inactive','archived') AND lower(coalesce(v.device_type,v.type))='olt'
             AND (w.tenant_id IS NULL OR w.tenant_id=?1)))`,
      )
      .bind(tenant)
      .all<{
        label: string;
        branch_id: number | null;
        pop_id: number | null;
      }>();
    tools.sources.push(
      ...ports.results
        .filter((p) =>
          hardwareAllowed(access, "olt.view", p.branch_id, p.pop_id),
        )
        .map((p) => p.label),
    );
  }
  tools.sources = [...new Set(tools.sources.filter(Boolean))];
  return tools;
}
export async function traceWrite(
  env: AuthEnv,
  layout: EntryLayout,
  form: FormData,
  id?: number,
) {
  if (!form.has("trace_revision")) return null;
  if (!enabled(layout)) throw Error("Fiber fields are hidden.");
  const t = readTrace(form);
  if (
    !t.revision &&
    !t.source_label &&
    !t.upstream_cores &&
    !t.splitter_ratio &&
    !t.splitter_name &&
    !t.splitter_port
  )
    return null;
  const tenant = await installationTenant(env),
    db = env.DB;
  const values = [
    t.source_label,
    t.upstream_cores,
    t.splitter_ratio,
    t.splitter_name,
    t.splitter_port,
  ];
  const columns =
    "customer_fiber_traces(tenant_id,customer_id,source_label,upstream_cores,splitter_ratio,splitter_name,splitter_port)";
  if (!id)
    return db
      .prepare(
        "INSERT INTO " +
          columns +
          " SELECT ?,last_insert_rowid(),?,?,?,?,? WHERE changes()=1",
      )
      .bind(tenant, ...values);
  const prev = await db
    .prepare(
      "SELECT * FROM customer_fiber_traces WHERE tenant_id=? AND customer_id=?",
    )
    .bind(tenant, id)
    .first<Trace>();
  if ((prev?.revision ?? 0) !== t.revision)
    throw Error("Fiber details changed. Reload this client before saving.");
  if (prev && Object.entries(t).every(([k, v]) => prev[k as keyof Trace] === v))
    return null;
  // A stale revision violates the CHECK and rolls back the entire customer batch.
  return db
    .prepare(
      "INSERT INTO " +
        columns +
        " VALUES(?,?,?,?,?,?,?) ON CONFLICT(tenant_id,customer_id) DO UPDATE SET source_label=excluded.source_label,upstream_cores=excluded.upstream_cores,splitter_ratio=excluded.splitter_ratio,splitter_name=excluded.splitter_name,splitter_port=excluded.splitter_port,revision=CASE WHEN revision=? THEN revision+1 ELSE 0 END",
    )
    .bind(tenant, id, ...values, t.revision);
}
