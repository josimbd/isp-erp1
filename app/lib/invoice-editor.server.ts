import {belowBuyRate,priceLockMessage} from "./price-lock.server";
import { digestHex, hasPermission, type StaffSession } from "./auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";
import { listActionGranted, listFieldsGranted, readListLayout } from "./list-layout.server";
import { columnNames } from "./list-layout";
import { mergeTable, readListPolicyGuard, tableSettings } from "./ui-table.server";
import { schedulerCustomer, schedulerEligibility, schedulerPackages, schedulerSnapshotKey, schedulerSourceAccess } from "./customer-scheduler.server";

type Value = string | number | null;
const admin = (actor: StaffSession) => actor.role === "admin" || actor.role === "super_admin";
const financialFields = ["Customer Code", "Customer Name", "ID / PPPoE", "ID / PPPoE Username", "Package / Speed", "Package", "Monthly Bill", "Received", "Due", "B.Status"];
const noStore = { "Cache-Control": "no-store" };
export class InvoiceEditorError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}
export function invoiceEditorFailure(error: unknown): Response {
  if (error instanceof InvoiceEditorError) return Response.json({ success: false, message: error.message }, { status: error.status, headers: noStore });
  console.error("Issued invoice operation unavailable", error instanceof Error ? error.message : String(error));
  return Response.json({ success: false, message: "The invoice could not be confirmed. Reload the saved bill before retrying." }, { status: 503, headers: noStore });
}
export function invoicePeriod(value: unknown): string | null {
  return typeof value === "string" && /^(20\d{2}|2100)-(0[1-9]|1[0-2])$/.test(value) ? value : null;
}
const positiveId = (value: unknown) => (typeof value === "number" || typeof value === "string") && /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
const cents = (value: unknown) => Math.round(Number(value || 0) * 100);
function moneyValue(value: unknown): number | null {
  if (typeof value !== "number" && typeof value !== "string" || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 && number <= 100000000 && Math.abs(number * 100 - cents(number)) < 0.00001 ? cents(number) / 100 : null;
}

/** A roster field grant remains an authorization boundary in a deep-linked editor. */
export async function sourceAccess(db: D1Database, actor: StaffSession) {
  const before = await readListPolicyGuard(db), permissions = new Set(["customers.view", "billing.view"]);
  let allowed = [...permissions].every(permission => hasPermission(actor, permission));
  for (const list of ["clients", "billing"] as const) {
    const layout = await mergeTable(db, list, await readListLayout(db, list), await tableSettings(db, list));
    allowed = allowed && listActionGranted(actor, layout, "profile") && listActionGranted(actor, layout, "invoices") && listFieldsGranted(actor, list, layout, financialFields);
    for (const item of layout.items) {
      if (!["profile", "invoices"].includes(item.id) && !(item.place === "column" && financialFields.includes(columnNames[list][Number(item.id.slice(1))]))) continue;
      if (item.permission) permissions.add(item.permission);
      if (item.resourcePermission) permissions.add(item.resourcePermission);
    }
  }
  const after = await readListPolicyGuard(db);
  return { allowed: allowed && before.stamp === after.stamp, permissions: [...permissions], ...after };
}

type Customer = {
  id: number; name: string; client_code: string | null; username: string | null; package_id: number | null;
  monthly_bill: number | null; status: string; package_name: string | null; router_id: number | null;
};
async function scopedCustomer(db: D1Database, actor: StaffSession, customerId: number): Promise<Customer | null> {
  return db.prepare(`SELECT c.id,c.name,c.client_code,c.username,c.package_id,c.monthly_bill,c.status,p.name AS package_name,
    COALESCE(NULLIF(c.mikrotik_router_id,0),NULLIF(p.mikrotik_router_id,0)) AS router_id
    FROM customers c LEFT JOIN packages p ON p.id=c.package_id
    WHERE c.id=? AND c.archived_at IS NULL AND (?=1 OR ${STAFF_CUSTOMER_SCOPE_SQL})`)
    .bind(customerId, admin(actor) ? 1 : 0, actor.staffId).first<Customer>();
}

// Include the exact reserved ledger rows, not merely their sum: an approval,
// reassignment or equal-value replacement must invalidate the edit snapshot.
const ledgerSql = `(SELECT COALESCE(json_group_array(json_array(id,customer_id,amount,discount_amount,advance_amount,payment_status,approved_at)), '[]')
  FROM (SELECT py.id,py.customer_id,py.amount,COALESCE(py.discount_amount,0) AS discount_amount,COALESCE(py.advance_amount,0) AS advance_amount,
    lower(py.payment_status) AS payment_status,py.approved_at FROM payments py
    WHERE py.invoice_id=i.id AND lower(py.payment_status) IN ('completed','pending') ORDER BY py.id))`;
const invoiceColumns = ["id", "customer_id", "invoice_number", "package_id", "amount", "notes", "status", "issue_date", "due_date", "paid_date", "billing_period", "billing_run_id"] as const;
type InvoiceRow = Record<typeof invoiceColumns[number], Value> & { package_name: string | null; ledger_json: string };
const invoiceSelect = `SELECT ${invoiceColumns.map(column => "i." + column).join(",")},p.name AS package_name,${ledgerSql} AS ledger_json
  FROM invoices i LEFT JOIN packages p ON p.id=i.package_id`;
async function invoiceRows(db: D1Database, actor: StaffSession, customerId: number, invoiceId?: number): Promise<InvoiceRow[]> {
  return (await db.prepare(`${invoiceSelect} WHERE i.customer_id=? AND i.archived_at IS NULL${invoiceId ? " AND i.id=?" : ""}
    AND EXISTS(SELECT 1 FROM customers c WHERE c.id=i.customer_id AND c.archived_at IS NULL AND (?=1 OR ${STAFF_CUSTOMER_SCOPE_SQL})) ORDER BY i.id DESC LIMIT 200`)
    .bind(customerId, ...(invoiceId ? [invoiceId] : []), admin(actor) ? 1 : 0, actor.staffId).all<InvoiceRow>()).results || [];
}
async function editSnapshot(invoice: InvoiceRow): Promise<string> {
  return digestHex(JSON.stringify([invoiceColumns.map(column => invoice[column] ?? null), invoice.ledger_json]));
}
function financialState(invoice: InvoiceRow) {
  const entries = JSON.parse(invoice.ledger_json) as Array<[number, number, number, number, number, string, string | null]>;
  let completed = 0, discount = 0, pending = 0, pendingDiscount = 0, invalid = false;
  for (const entry of entries) {
    const valid = Number(entry[1]) === Number(invoice.customer_id) && [entry[2], entry[3], entry[4]].every(value => Number.isFinite(Number(value)) && Number(value) >= 0 && Math.abs(Number(value) * 100 - cents(value)) < 0.00001);
    if (!valid) { invalid = true; continue; }
    if (entry[5] === "completed") { completed += cents(entry[2]); discount += cents(entry[3]); }
    else { pending += cents(entry[2]); pendingDiscount += cents(entry[3]); }
  }
  const issued = cents(invoice.amount), settled = completed + discount, reserved = settled + pending + pendingDiscount;
  const stored = String(invoice.status || "").toLowerCase();
  const legacyPaid = stored === "paid" && settled < issued;
  const supported = ["unpaid", "partial", "overdue", "paid"].includes(stored);
  const restriction = invalid ? "Linked payment allocations need review before financial edits. Remarks can still be updated."
    : legacyPaid ? "This legacy paid bill has no matching settled allocation. Only remarks can be changed without an audited reconciliation."
    : !supported ? "Only remarks can be changed for this invoice status." : null;
  return { completed, discount, pending, pendingDiscount, issued, settled, reserved, legacyPaid, financialEditable: !restriction, restriction };
}
async function publicInvoice(invoice: InvoiceRow) {
  const state = financialState(invoice);
  return {
    id: Number(invoice.id), customer_id: Number(invoice.customer_id), invoice_number: invoice.invoice_number,
    package_id: invoice.package_id, package_name: invoice.package_name, amount: Number(invoice.amount), notes: invoice.notes || "",
    status: invoice.status, issue_date: invoice.issue_date, due_date: invoice.due_date, paid_date: invoice.paid_date,
    billing_period: invoice.billing_period || String(invoice.issue_date || "").slice(0, 7) || null,
    completed_amount: state.completed / 100, completed_discount: state.discount / 100,
    pending_amount: state.pending / 100, pending_discount: state.pendingDiscount / 100,
    due: invoice.status === "cancelled" || state.legacyPaid ? 0 : Math.max(0, state.issued - state.settled) / 100,
    reserved_balance: invoice.status === "cancelled" ? 0 : Math.max(0, state.issued - state.reserved) / 100,
    minimum_amount: state.reserved / 100, financial_editable: state.financialEditable, edit_restriction: state.restriction,
    edit_snapshot: await editSnapshot(invoice)
  };
}
type Package = { id: number; name: string; price: number; mikrotik_router_id: number | null; mikrotik_profile_name: string | null };
async function packageOptions(db: D1Database, actor: StaffSession, customer: Customer): Promise<Package[]> {
  return (await db.prepare(`SELECT p.id,p.name,p.price,p.mikrotik_router_id,p.mikrotik_profile_name FROM packages p
    LEFT JOIN erp_mikrotik_routers r ON r.id=p.mikrotik_router_id
    WHERE p.is_active=1 AND p.price>=0 AND (?=1 OR (r.is_active=1 AND EXISTS(SELECT 1 FROM staff_branch_scopes sc
      WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))))
    ORDER BY CASE WHEN p.mikrotik_router_id IS ? THEN 0 ELSE 1 END,p.name,p.id LIMIT 200`)
    .bind(admin(actor) ? 1 : 0, actor.staffId, customer.router_id).all<Package>()).results || [];
}
async function packageContext(db: D1Database, actor: StaffSession, customerId: number) {
  if (!["customers.update", "network.mikrotik.manage"].every(permission => hasPermission(actor, permission)))
    return { allowed: false, reason: "Current service package changes require customer and MikroTik permissions.", customer: null, access: null, packages: [] as Package[], snapshot: null as string | null };
  const access = await schedulerSourceAccess(db, actor, "package");
  if (!access.allowed) return { allowed: false, reason: "Current service package fields or actions are restricted.", customer: null, access, packages: [] as Package[], snapshot: null as string | null };
  try {
    const customer = await schedulerCustomer(db, actor, customerId);
    if (!customer) return { allowed: false, reason: "Current service mapping is unavailable.", customer: null, access, packages: [] as Package[], snapshot: null as string | null };
    const reason = schedulerEligibility(customer, "package"), packages = reason ? [] : await schedulerPackages(db, Number(customer.router_id));
    return { allowed: !reason, reason, customer, access, packages, snapshot: await schedulerSnapshotKey(customer) };
  } catch (error) {
    if (!/no such (?:table|column)/i.test(String(error))) throw error;
    return { allowed: false, reason: "Verified router synchronization is unavailable here. Use the current client edit flow for a service package change.", customer: null, access, packages: [] as Package[], snapshot: null as string | null };
  }
}

/** All issued balances, independently of the bounded history page. The actor
 * scope remains inside this query so callers cannot accidentally bypass it. */
async function scopedInvoiceDue(db: D1Database, actor: StaffSession, customerId: number): Promise<number> {
  const row = await db.prepare(`SELECT COALESCE(SUM(CASE WHEN lower(i.status)='paid' THEN 0 ELSE
    MAX(0,ROUND(i.amount*100)-COALESCE((SELECT SUM(ROUND((py.amount+COALESCE(py.discount_amount,0))*100)) FROM payments py
      WHERE py.invoice_id=i.id AND py.customer_id=i.customer_id AND lower(py.payment_status)='completed'
      AND typeof(py.amount) IN ('integer','real') AND py.amount>=0
      AND typeof(COALESCE(py.discount_amount,0)) IN ('integer','real') AND COALESCE(py.discount_amount,0)>=0
      AND typeof(COALESCE(py.advance_amount,0)) IN ('integer','real') AND COALESCE(py.advance_amount,0)>=0
      AND ABS(py.amount*100-ROUND(py.amount*100))<0.00001
      AND ABS(COALESCE(py.discount_amount,0)*100-ROUND(COALESCE(py.discount_amount,0)*100))<0.00001
      AND ABS(COALESCE(py.advance_amount,0)*100-ROUND(COALESCE(py.advance_amount,0)*100))<0.00001),0)) END),0) AS due_cents
    FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE c.id=? AND c.archived_at IS NULL AND i.archived_at IS NULL
    AND lower(i.status) IN ('unpaid','partial','overdue','paid') AND (?=1 OR ${STAFF_CUSTOMER_SCOPE_SQL})`)
    .bind(customerId, admin(actor) ? 1 : 0, actor.staffId).first<{due_cents:number}>();
  return Number(row?.due_cents || 0) / 100;
}
export async function invoiceCustomerDue(db: D1Database, actor: StaffSession, customerId: number): Promise<number> {
  if (!(await sourceAccess(db, actor)).allowed) throw new InvoiceEditorError("Invoice balance field or action permission required.", 403);
  return scopedInvoiceDue(db, actor, customerId);
}

export async function profileInvoices(db: D1Database, actor: StaffSession, rawId: unknown) {
  const customerId = positiveId(rawId);
  if (!customerId) throw new InvoiceEditorError("A valid customer is required.");
  const access = await sourceAccess(db, actor);
  if (!access.allowed) throw new InvoiceEditorError("Invoice history field or action permission required.", 403);
  const customer = await scopedCustomer(db, actor, customerId);
  if (!customer) throw new InvoiceEditorError("Customer unavailable in your assigned Branch/POP.", 404);
  const canEdit = hasPermission(actor, "billing.update_invoice");
  const [rows, packages, network, due] = await Promise.all([invoiceRows(db, actor, customerId), packageOptions(db, actor, customer), canEdit ? packageContext(db, actor, customerId) : Promise.resolve(null), scopedInvoiceDue(db, actor, customerId)]);
  const cancellable = await cancellableIds(db,actor,customerId,rows);
  const { router_id: _routerId, ...publicCustomer } = customer;
  return { success: true, customer_id: customerId,
    customer: { ...publicCustomer, customer_snapshot: network?.snapshot || null, due },
    invoices: await Promise.all(rows.map(async row => ({...await publicInvoice(row),can_cancel:cancellable.has(Number(row.id))}))),
    packages: packages.map(pkg => ({ id: pkg.id, name: pkg.name, price: Number(pkg.price), can_update_current: Boolean(network?.allowed && network.packages.some(target => target.id === pkg.id)) })),
    canCreate: hasPermission(actor, "billing.create_invoice") && String(customer.status || "").trim().toLowerCase() === "active", canEdit,
    canUpdateCurrentPackage: Boolean(canEdit && network?.allowed),
    current_package_update_reason: network?.reason || (canEdit ? null : "Invoice update permission required."),
    current_package_edit_url: `/customers/${customerId}/edit`, limit: 200
  };
}

/** Current role/overrides, account revocation and scope are checked by the same
 * SQLite statement as the mutation, including a change after preflight. */
export function actorGuard(actor: StaffSession, authorizationStartedAt: number, permissions: string[]) {
  return { sql: `EXISTS(SELECT 1 FROM staff actor LEFT JOIN hrm_staff_account_controls account ON account.staff_id=actor.id
    WHERE actor.id=? AND actor.is_active=1 AND COALESCE(account.login_enabled,1)=1 AND COALESCE(account.revoked_after_ms,0)<?
    AND (actor.role IN ('admin','super_admin') OR NOT EXISTS(SELECT 1 FROM json_each(?) required WHERE
      EXISTS(SELECT 1 FROM hrm_staff_permission_overrides denied JOIN permissions denied_perm ON denied_perm.id=denied.permission_id
        WHERE denied.staff_id=actor.id AND denied.allowed=0 AND denied_perm.permission_key=required.value)
      OR NOT EXISTS(
      SELECT 1 FROM permissions perm WHERE perm.permission_key IN (required.value,'*') AND (
        EXISTS(SELECT 1 FROM hrm_staff_permission_overrides ov WHERE ov.staff_id=actor.id AND ov.permission_id=perm.id AND ov.allowed=1)
        OR (NOT EXISTS(SELECT 1 FROM hrm_staff_permission_overrides ov WHERE ov.staff_id=actor.id AND ov.permission_id=perm.id)
          AND EXISTS(SELECT 1 FROM staff_role_assignments sa JOIN role_permissions rp ON rp.role_id=sa.role_id
            WHERE sa.staff_id=actor.id AND rp.permission_id=perm.id AND rp.allowed=1))))))
    AND (actor.role IN ('admin','super_admin') OR ${STAFF_CUSTOMER_SCOPE_SQL}))`, values: [actor.staffId, authorizationStartedAt, JSON.stringify([...new Set(permissions)]), actor.staffId] as Value[] };
}
/** Legacy create callers retain their existing capability contract. Explicit
 * month/Profile creation additionally honors the roster's financial grants. */
export async function invoiceCreationGuard(db: D1Database, actor: StaffSession, authorizationStartedAt: number, profile: boolean) {
  const access = profile ? await sourceAccess(db, actor) : null;
  if (access && !access.allowed) throw new InvoiceEditorError("Invoice creation field or action permission required.", 403);
  const guard = actorGuard(actor, authorizationStartedAt, ["billing.create_invoice", ...(access?.permissions || [])]);
  return { sql: guard.sql + (access ? " AND " + access.condition : ""), values: [...guard.values, ...(access?.values || [])] };
}
function currentPackageGuard(row: NonNullable<Awaited<ReturnType<typeof schedulerCustomer>>>, target: Package) {
  const columns = ["id", "username", "package_id", "monthly_bill", "status", "billing_status", "updated_at", "protocol_type", "mikrotik_router_id", "mikrotik_profile", "expire_date"];
  const values: Value[] = columns.map(column => row[column] ?? null);
  values.push(row.router_id, row.branch_id ?? null, row.pop_id ?? null, row.control_version, row.desired_state, row.control_username,
    target.id, target.name, target.price, target.mikrotik_router_id, target.mikrotik_profile_name);
  return { sql: `EXISTS(SELECT 1 FROM customers c LEFT JOIN packages p ON p.id=c.package_id
    JOIN erp_mikrotik_routers r ON r.id=COALESCE(NULLIF(c.mikrotik_router_id,0),NULLIF(p.mikrotik_router_id,0))
    JOIN mikrotik_router_agent_tokens token ON token.router_id=r.id AND token.is_active=1
    JOIN customer_connection_control ctrl ON ctrl.customer_id=c.id
    WHERE c.archived_at IS NULL AND ${columns.map(column => `c.${column} IS ?`).join(" AND ")}
    AND r.id=? AND r.branch_id IS ? AND r.pop_id IS ? AND r.is_active=1 AND r.connection_mode='router_agent'
    AND ctrl.version=? AND ctrl.desired_state=? AND ctrl.requested_pppoe_username=? AND ctrl.sync_state='synced'
    AND NOT EXISTS(SELECT 1 FROM customers duplicate WHERE duplicate.id<>c.id AND duplicate.archived_at IS NULL AND lower(trim(duplicate.username))=lower(trim(c.username)))
    AND NOT EXISTS(SELECT 1 FROM customer_network_devices device WHERE device.customer_id=c.id AND device.status<>'retired' AND device.router_id IS NOT NULL AND device.router_id<>r.id)
    AND NOT EXISTS(SELECT 1 FROM mikrotik_agent_commands command WHERE command.customer_id=c.id AND command.status IN ('pending','claimed'))
    AND (NOT EXISTS(SELECT 1 FROM mikrotik_router_connection_modes mode WHERE mode.router_id=r.id)
      OR EXISTS(SELECT 1 FROM mikrotik_router_connection_modes mode WHERE mode.router_id=r.id AND mode.mode_key='outbound_agent' AND mode.enabled=1))
    AND EXISTS(SELECT 1 FROM packages target JOIN mikrotik_ppp_profiles profile ON profile.router_id=target.mikrotik_router_id AND profile.profile_name=target.mikrotik_profile_name
      WHERE target.id=? AND target.name=? AND target.price=? AND target.mikrotik_router_id=? AND target.mikrotik_profile_name=? AND target.is_active=1))`, values };
}

export async function editIssuedInvoice(db: D1Database, actor: StaffSession, input: Record<string, unknown>, authorizationStartedAt: number) {
  if (!hasPermission(actor, "billing.update_invoice")) throw new InvoiceEditorError("Invoice update permission required.", 403);
  const customerId = positiveId(input.customer_id), invoiceId = positiveId(input.invoice_id), amount = moneyValue(input.amount);
  const packageId = input.package_id === null ? null : positiveId(input.package_id);
  if (!customerId || !invoiceId || amount === null || input.package_id !== null && !packageId || typeof input.notes !== "string" || input.notes.length > 1000)
    throw new InvoiceEditorError("Choose the exact customer, invoice, package, a valid amount with at most two decimals, and remarks up to 1,000 characters.");
  if (typeof input.expected_snapshot !== "string" || !/^[a-f0-9]{64}$/.test(input.expected_snapshot)) throw new InvoiceEditorError("Reload the issued bill before editing.", 409);
  if (input.update_current_package !== undefined && typeof input.update_current_package !== "boolean") throw new InvoiceEditorError("Choose whether to update the current service package.");
  const notes = input.notes.trim(), access = await sourceAccess(db, actor);
  if (!access.allowed) throw new InvoiceEditorError("Invoice field or action permission required.", 403);
  const customer = await scopedCustomer(db, actor, customerId);
  if (!customer) throw new InvoiceEditorError("Customer unavailable in your assigned Branch/POP.", 404);
  const old = (await invoiceRows(db, actor, customerId, invoiceId))[0];
  if (!old) throw new InvoiceEditorError("Issued invoice not found for the selected customer.", 404);
  if (old.status === "cancelled") throw new InvoiceEditorError("Cancelled bills are read-only.", 409);
  if (await editSnapshot(old) !== input.expected_snapshot) throw new InvoiceEditorError("The bill or its payments changed. Reload and review the latest balance.", 409);
  const financial = financialState(old), financialChange = cents(old.amount) !== cents(amount) || Number(old.package_id || 0) !== Number(packageId || 0);
  if (financialChange && !financial.financialEditable) throw new InvoiceEditorError(financial.restriction!, 409);
  if (financialChange && cents(amount) < financial.reserved) throw new InvoiceEditorError("The bill cannot be lower than completed and pending allocations, including discounts.", 409);
  const packages = await packageOptions(db, actor, customer);
  const target = packageId ? packages.find(pkg => pkg.id === packageId) : null;
  if (packageId && !target && Number(old.package_id) !== packageId) throw new InvoiceEditorError("Package unavailable in your assigned Branch/POP.", 404);

  const network = input.update_current_package ? await packageContext(db, actor, customerId) : null;
  if (network && !network.allowed) throw new InvoiceEditorError(network.reason || "Current package update unavailable.", 409);
  if (network && (!input.expected_customer_snapshot || network.snapshot !== input.expected_customer_snapshot)) throw new InvoiceEditorError("The current client or Internet settings changed. Reload before changing the service package.", 409);
  if (network && (!target || !network.packages.some(pkg => pkg.id === target.id))) throw new InvoiceEditorError("Choose an active, verified package on this client's current router.", 409);
  const current = network?.customer;
  const serviceChange = Boolean(current && target && (Number(current.package_id) !== target.id || Number(current.monthly_bill) !== Number(target.price) || current.mikrotik_profile !== target.mikrotik_profile_name));
  if (serviceChange && target) {
    const floor = await belowBuyRate(db, { packageId: target.id, routerId: Number(current!.router_id), amount: target.price });
    if (floor !== null) throw new InvoiceEditorError(priceLockMessage(floor, false), 409);
  }
  if (!financialChange && notes === String(old.notes || "") && !serviceChange)
    return { success: true, customer_id: customerId, invoice_id: invoiceId, invoice: await publicInvoice(old), current_package_updated: false, router_sync: "unchanged", message: "No changes to save." };

  const guards = [`i.customer_id=?`, "i.archived_at IS NULL", ...invoiceColumns.map(column => `i.${column} IS ?`), `${ledgerSql}=?`, access.condition];
  const values: Value[] = [customerId, ...invoiceColumns.map(column => old[column] ?? null), old.ledger_json, ...access.values];
  const permissions = [...access.permissions, "billing.update_invoice", ...(network?.access?.permissions || [])];
  const actorCheck = actorGuard(actor, authorizationStartedAt, permissions);
  guards.push(`EXISTS(SELECT 1 FROM customers c WHERE c.id=i.customer_id AND c.archived_at IS NULL AND ${actorCheck.sql})`); values.push(...actorCheck.values);
  if (target) {
    guards.push(`EXISTS(SELECT 1 FROM packages selected LEFT JOIN erp_mikrotik_routers selected_router ON selected_router.id=selected.mikrotik_router_id
      WHERE selected.id=? AND selected.name=? AND selected.price=? AND selected.mikrotik_router_id IS ? AND selected.mikrotik_profile_name IS ? AND selected.is_active=1
      AND (EXISTS(SELECT 1 FROM staff WHERE id=? AND role IN ('admin','super_admin')) OR selected_router.is_active=1 AND EXISTS(
        SELECT 1 FROM staff_branch_scopes target_scope WHERE target_scope.staff_id=? AND target_scope.branch_id=selected_router.branch_id
          AND (target_scope.pop_id IS NULL OR target_scope.pop_id=selected_router.pop_id))))`);
    values.push(target.id, target.name, target.price, target.mikrotik_router_id, target.mikrotik_profile_name, actor.staffId, actor.staffId);
  }
  if (network && current && target) {
    const guard = currentPackageGuard(current, target);
    guards.push(guard.sql, network.access!.condition); values.push(...guard.values, ...network.access!.values);
  }
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());
  const nextStatus = !financialChange ? String(old.status) : financial.settled >= cents(amount) ? "paid" : financial.settled > 0 ? "partial"
    : old.status === "overdue" || old.due_date && String(old.due_date).slice(0, 10) < today ? "overdue" : "unpaid";
  const detail = JSON.stringify({ customer_id: customerId, invoice_id: invoiceId,
    before: { package_id: old.package_id, amount: old.amount, notes: old.notes, status: old.status },
    after: { package_id: packageId, amount, notes, status: nextStatus }, completed_allocation: financial.settled / 100,
    pending_allocation: (financial.pending + financial.pendingDiscount) / 100, current_package_updated: serviceChange,
    current_monthly_bill: serviceChange ? target!.price : customer.monthly_bill,
    payments_changed: false, existing_receipt_ids_changed: false, router_sync: serviceChange ? "queued" : "unchanged" });
  const statements = [
    db.prepare(`UPDATE invoices AS i SET package_id=?,amount=?,notes=?,status=?,paid_date=${financialChange ? "CASE WHEN ?='paid' THEN COALESCE(paid_date,datetime('now')) ELSE NULL END" : "paid_date"}
      WHERE ${guards.join(" AND ")}`).bind(packageId, amount, notes || null, nextStatus, ...(financialChange ? [nextStatus] : []), ...values),
    db.prepare("INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json) SELECT ?,'invoice.issued.update','billing','invoice',?,? WHERE changes()=1")
      .bind(actor.staffId, String(invoiceId), detail)
  ];
  if (serviceChange && current && target) {
    statements.push(
      db.prepare("UPDATE customers SET package_id=?,monthly_bill=?,mikrotik_profile=?,updated_at=datetime('now') WHERE id=? AND changes()=1")
        .bind(target.id, target.price, target.mikrotik_profile_name, customerId),
      db.prepare(`INSERT INTO package_changes(customer_id,old_package_id,new_package_id,old_package_name,new_package_name,change_type,old_price,new_price,price_difference,requested_by,staff_id,notes)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE changes()=1`)
        .bind(customerId, current.package_id ?? null, target.id, current.package_name ?? null, target.name,
          !current.package_id ? "new" : target.price > Number(current.monthly_bill || 0) ? "upgrade" : target.price < Number(current.monthly_bill || 0) ? "downgrade" : "lateral",
          Number(current.monthly_bill || 0), target.price, target.price - Number(current.monthly_bill || 0), "staff_invoice_edit", actor.staffId, `Explicit current service change while editing invoice ${old.invoice_number}`),
      db.prepare("INSERT INTO mikrotik_agent_commands(router_id,customer_id,operation,status) SELECT ?,?,'sync','pending' WHERE changes()=1")
        .bind(current.router_id, customerId),
      db.prepare("INSERT INTO customer_audit_logs(customer_id,actor_staff_id,action,changes_json) SELECT ?,?,'invoice-current-package-updated',? WHERE changes()=1")
        .bind(customerId, actor.staffId, detail)
    );
  }
  const saved = await db.batch(statements);
  if (Number(saved[0].meta?.changes) !== 1) throw new InvoiceEditorError("The bill, payment allocations, client settings or permissions changed. Reload before trying again.", 409);
  const latest = (await invoiceRows(db, actor, customerId, invoiceId))[0];
  return { success: true, customer_id: customerId, invoice_id: invoiceId, invoice: latest ? await publicInvoice(latest) : null,
    current_package_updated: serviceChange, router_sync: serviceChange ? "queued" : "unchanged",
    ...(serviceChange ? { current_package: { id: target!.id, name: target!.name, monthly_bill: target!.price }, router_message: "Current package and tariff saved. Router profile synchronization is queued; the existing Internet ON/OFF setting is preserved." } : {}),
    message: "Issued bill updated. Existing payment and receipt records are unchanged." };
}

// Cancelling a generated bill is a retained status change. Do not unpick
// allocations, activation coverage, provider activity or delivery in flight.
const cancellableInvoice = `
  i.archived_at IS NULL AND i.status IN ('unpaid','overdue') AND i.paid_date IS NULL
  AND COALESCE(i.paid_amount,0)=0 AND COALESCE(i.advance_applied,0)=0 AND COALESCE(i.discount,0)=0
  AND NOT EXISTS(SELECT 1 FROM payments p WHERE p.invoice_id=i.id
    AND lower(COALESCE(p.payment_status,'')) NOT IN ('rejected','failed','reversed'))
  AND NOT EXISTS(SELECT 1 FROM payment_settlements WHERE invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM invoice_tariff_settlements WHERE invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM branch_pop_ledger_entries WHERE invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM wallet_unused_returns WHERE invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM activation_invoice_coverage WHERE invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM activation_invoice_combined WHERE invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM payment_checkout_attempts WHERE invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM gateway_transactions WHERE invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM client_pgw_payments WHERE invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM unmatched_payments WHERE assigned_invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM payment_reassignment_requests WHERE source_invoice_id=i.id OR target_invoice_id=i.id)
  AND NOT EXISTS(SELECT 1 FROM invoice_notification_queue WHERE invoice_id=i.id AND status NOT IN ('sent','failed','cancelled'))`;

async function cancellableIds(db: D1Database, actor: StaffSession, customerId: number, rows: InvoiceRow[]) {
  const ids = rows.filter(row => row.ledger_json === "[]" && ["unpaid","overdue"].includes(String(row.status))).map(row => row.id);
  if (!ids.length || !hasPermission(actor, "billing.delete_invoice")) return new Set<number>();
  try {
    const result = await db.prepare(`SELECT i.id FROM invoices i JOIN customers c ON c.id=i.customer_id
      WHERE i.id IN (SELECT value FROM json_each(?)) AND c.id=? AND c.archived_at IS NULL
      AND (?=1 OR ${STAFF_CUSTOMER_SCOPE_SQL}) AND ${cancellableInvoice}`)
      .bind(JSON.stringify(ids), customerId, admin(actor) ? 1 : 0, actor.staffId).all<{id:number}>();
    return new Set(result.results.map(row => row.id));
  } catch {
    // Partial installations can still read existing invoices, never cancel them.
    return new Set<number>();
  }
}

export async function cancelIssuedInvoice(db: D1Database, actor: StaffSession, input: Record<string, unknown>, authorizationStartedAt: number) {
  if (!hasPermission(actor,"billing.delete_invoice")) throw new InvoiceEditorError("Invoice cancellation permission required.",403);
  const customerId = positiveId(input.customer_id), invoiceId = positiveId(input.invoice_id);
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!customerId || !invoiceId || !reason || reason.length > 500)
    throw new InvoiceEditorError("Choose a client and issued invoice and give a cancellation reason of up to 500 characters.");
  const access = await sourceAccess(db,actor);
  if (!access.allowed) throw new InvoiceEditorError("Invoice field or action permission required.",403);
  const old = (await invoiceRows(db,actor,customerId,invoiceId))[0];
  if (!old) throw new InvoiceEditorError("Invoice unavailable for this client or Branch/POP.",404);
  if (old.ledger_json !== "[]" || !["unpaid","overdue"].includes(String(old.status)) || input.expected_snapshot !== await editSnapshot(old))
    throw new InvoiceEditorError("Only an unchanged, unpaid bill without pending collections can be cancelled. Reload the bill.",409);
  const current = actorGuard(actor,authorizationStartedAt,[...access.permissions,"billing.delete_invoice"]);
  const audit = JSON.stringify({ customer_id:customerId, invoice_id:invoiceId, invoice_number:old.invoice_number,
    amount:old.amount, previous_status:old.status, status:"cancelled", reason });
  const saved = await db.batch([
    db.prepare(`UPDATE invoices AS i SET status='cancelled',due_amount=0
      WHERE ${invoiceColumns.map(col => "i."+col+" IS ?").join(" AND ")}
        AND ${cancellableInvoice} AND ${access.condition}
        AND EXISTS(SELECT 1 FROM customers c WHERE c.id=i.customer_id AND c.archived_at IS NULL AND ${current.sql})`)
      .bind(...invoiceColumns.map(col => old[col] ?? null),...access.values,...current.values),
    db.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
      SELECT ?,'invoice.issued.cancel','billing','invoice',?,? WHERE changes()=1`)
      .bind(actor.staffId,String(invoiceId),audit)
  ]);
  if (Number(saved[0].meta?.changes)!==1) throw new InvoiceEditorError("A linked transaction, notification or permission change prevented cancellation. Reload to review.",409);
  return {success:true,customer_id:customerId,invoice_id:invoiceId,status:"cancelled"};
}
