import {withPopPrefix} from "./pop-username.server";
import type {VatOverride} from "./billing-discount";
import type {ClientAccountStatus} from "./client-lifecycle";
import {releaseTenantSql} from "./customer-release-fields";
import {assignmentIds,staffAssignmentGuard,staffAssignmentFields,type StaffAssignment,type StaffAssignmentField} from "./customer-onboarding-options.server";
import type {PermanentDiscount} from "./billing-discount";
import {customerPackageQuote} from "./customer-package-price.server";
import type {AppliedNetwork} from "./package-network";
import {ipType,ipv4,type IpObservation} from "./ipam";
import {entryValueTable} from "./customer-entry-storage";
import { CustomerFieldError } from "./customer-field-error";
import { encryptPppoeSecret } from "./pppoe-secret.server";
import { encryptNid } from "./nid-encryption.server";
import type { StaffSession } from "./auth.server";
import { INACTIVE_PENDING_CLIENT_BILLING_SQL } from "./billing-status";
import { STAFF_CUSTOMER_SCOPE_SQL } from "./customer-branch-scope.server";

// Legacy trusted callers may omit a session. Request handlers must pass the
// authenticated principal; an explicit null principal has no readable scope.
const customerReadScope = (session: StaffSession | null | undefined) => {
  const unrestricted = session === undefined || session?.role === "admin" || session?.role === "super_admin";
  return { sql: unrestricted ? "1=1" : STAFF_CUSTOMER_SCOPE_SQL, args: unrestricted ? [] : [session?.staffId ?? 0] };
};
export async function getCustomers(db: D1Database, search?: string) {
  const sql = `
    SELECT c.id, c.name, c.phone, c.email, c.address, c.package_id,
      c.status, c.monthly_bill, c.balance, c.connection_date, c.client_code, c.username,
      c.created_at, c.updated_at, p.name AS package_name, p.speed_mbps,
      b.name AS box_name, sz.name AS sub_zone_name, z.name AS zone_name
    FROM customers c
    LEFT JOIN packages p ON c.package_id = p.id
    LEFT JOIN config_options b ON b.id = c.box_id AND b.category = 'box'
    LEFT JOIN config_options sz ON sz.id = b.parent_id AND sz.category = 'sub-zone'
    LEFT JOIN config_options z ON z.id = sz.parent_id AND z.category = 'zone'
  `;
  if (search && search.trim()) {
    const term = `%${search.trim()}%`;
    const { results } = await db.prepare(sql + `
      WHERE c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ?
      ORDER BY c.created_at DESC LIMIT 500
    `).bind(term, term, term).all();
    return results;
  }
  const { results } = await db.prepare(sql + ` ORDER BY c.created_at DESC LIMIT 500 `).all();
  return results;
}

export type CustomerDirectoryFilters = {
  server?: string; protocol?: string; profile?: string; zone?: string; subZone?: string;
  box?: string; packageId?: string; clientType?: string; connectionType?: string;
  billingStatus?: string; connectionStatus?: string; internetState?: string; paymentStatus?: string; assignedTo?: string;
  expireFrom?: string; expireTo?: string; routerId?: string; branchId?: string; popId?: string;
  registered?: string; popLinked?: string; expiring?: string;
  attention?: "expired_due" | "disabled" | "";
  /** Server-resolved verified session matches; never accepted directly from a URL. */
  verifiedSessionIds?: number[];
  /** Ordinary staff roster only; historical/accounting callers retain their existing scope. */
  excludeLeft?: boolean;
  /** Trusted fixed destination scope; URL filters can only further narrow the result. */
  inactivePendingOnly?: boolean;
};

/** Shared read-only directory mapping. A name is never a router identifier;
 * customer, package and device evidence must resolve to one active router in
 * this installation. The outer query must still apply the staff scope. */
export const CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL = `directory_router.id=COALESCE(
  NULLIF(c.mikrotik_router_id,0),NULLIF(p.mikrotik_router_id,0),
  (SELECT device.router_id FROM customer_network_devices device
    WHERE device.customer_id=c.id AND device.router_id IS NOT NULL AND device.status!='retired' LIMIT 1))
  AND directory_router.is_active=1
  AND NOT EXISTS(SELECT 1 FROM customer_network_devices conflict
    WHERE conflict.customer_id=c.id AND conflict.router_id IS NOT NULL AND conflict.status!='retired'
      AND conflict.router_id<>directory_router.id)
  AND EXISTS(SELECT 1 FROM reseller_wallet_installation installation WHERE installation.singleton=1
    AND NOT EXISTS(SELECT 1 FROM mikrotik_managed_routers managed
      WHERE managed.router_id=directory_router.id AND managed.tenant_id<>installation.tenant_id))`;

export async function getCustomersPaginated(
  db: D1Database,
  search = "",
  page = 1,
  pageSize = 20,
  status = "",
  filters: CustomerDirectoryFilters = {},
  sortKey = "default",
  sortDirection = "desc",
  session?: StaffSession | null,
  includePhoto = false
) {
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  const safePageSize = Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, Math.floor(Number(pageSize) || 20)));
  const term = search.trim().slice(0, 100);
  const allowedStatuses = new Set(["active", "inactive", "left", "blocked", "deactivated", "waiver"]);
  const safeStatus = allowedStatuses.has(status) ? status : "";
  const conditions: string[] = ["c.archived_at IS NULL"];
  if (filters.excludeLeft) conditions.push("lower(trim(COALESCE(c.status,'')))<>'left' AND lower(trim(COALESCE(c.billing_status,'')))<>'left'");
  if (filters.inactivePendingOnly) conditions.push(INACTIVE_PENDING_CLIENT_BILLING_SQL);
  const searchParams: (string | number)[] = [];
  const scope = customerReadScope(session);
  conditions.push(scope.sql);
  searchParams.push(...scope.args);
  if (term) {
    const pattern = `%${term}%`;
    const verifiedIds = [...new Set(filters.verifiedSessionIds || [])].filter(id => Number.isSafeInteger(id) && id > 0);
    conditions.push(`(
      c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ? OR c.client_code LIKE ? OR
      c.username LIKE ? OR c.mobile_number LIKE ? OR c.address LIKE ? OR
      c.present_address LIKE ? OR c.permanent_address LIKE ? OR c.district LIKE ? OR
      c.upazila LIKE ? OR c.fiber_code LIKE ? OR c.device_serial LIKE ? OR
      c.registration_form_no LIKE ? OR c.nid_number LIKE ? OR c.server_name LIKE ? OR
      c.protocol_type LIKE ? OR c.connection_type LIKE ? OR c.client_type LIKE ? OR
      c.client_profile LIKE ? OR c.mikrotik_profile LIKE ? OR c.reference_by LIKE ? OR c.assigned_to LIKE ? OR
      EXISTS (SELECT 1 FROM packages sp WHERE sp.id = c.package_id AND sp.name LIKE ?) OR
      EXISTS (
        SELECT 1 FROM config_options sb
        LEFT JOIN config_options ssz ON ssz.id = sb.parent_id
        LEFT JOIN config_options sz ON sz.id = ssz.parent_id
        WHERE sb.id = c.box_id AND (sb.name LIKE ? OR ssz.name LIKE ? OR sz.name LIKE ?)
      ) ${verifiedIds.length ? "OR c.id IN (SELECT CAST(value AS INTEGER) FROM json_each(?))" : ""}
    )`);
    searchParams.push(...Array(27).fill(pattern));
    if (verifiedIds.length) searchParams.push(JSON.stringify(verifiedIds));
  }
  if (safeStatus) { conditions.push("lower(trim(COALESCE(c.status,''))) = ?"); searchParams.push(safeStatus); }

  const exactTextFilters: Array<[keyof CustomerDirectoryFilters, string]> = [
    ["server", "c.server_name"], ["protocol", "c.protocol_type"],
    ["profile", "c.mikrotik_profile"], ["clientType", "c.client_type"],
    ["connectionType", "c.connection_type"], ["billingStatus", "c.billing_status"],
  ];
  for (const [key, column] of exactTextFilters) {
    const value = String(filters[key] || "").trim().slice(0, 100);
    if (value) { conditions.push(key==="protocol"||key==="billingStatus"?`lower(trim(COALESCE(${column},''))) = lower(?)`:`${column} = ?`); searchParams.push(value); }
  }
  const idFilters: Array<[keyof CustomerDirectoryFilters, string]> = [
    ["zone", "z.id"], ["subZone", "sz.id"], ["box", "b.id"], ["packageId", "c.package_id"],
  ];
  for (const [key, column] of idFilters) {
    const value = String(filters[key] || "");
    if (/^\d+$/.test(value)) { conditions.push(`${column} = ?`); searchParams.push(Number(value)); }
  }
  const routerFilters: Array<[keyof CustomerDirectoryFilters, string]> = [
    ["routerId", "directory_router.id"], ["branchId", "directory_router.branch_id"], ["popId", "directory_router.pop_id"],
  ];
  const networkConditions: string[] = [];
  for (const [key, column] of routerFilters) {
    const value = String(filters[key] || "");
    if (/^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))) {
      networkConditions.push(`${column}=?`); searchParams.push(Number(value));
    }
  }
  if (filters.popLinked==="1") {
    networkConditions.push("EXISTS (SELECT 1 FROM pops pop WHERE pop.id=directory_router.pop_id AND pop.branch_id IS directory_router.branch_id)");
  }
  if (filters.registered) {
    conditions.push("strftime('%Y-%m',c.created_at,'+6 hours')=?");
    searchParams.push(filters.registered);
  }
  if (filters.expiring==="1") {
    conditions.push("lower(trim(coalesce(c.status,'')))='active' AND lower(trim(coalesce(c.protocol_type,'')))='pppoe' AND coalesce(c.is_vip,0)=0");
  }
  if (networkConditions.length) conditions.push(`EXISTS(SELECT 1 FROM erp_mikrotik_routers directory_router
    WHERE ${CUSTOMER_DIRECTORY_ROUTER_MATCH_SQL} AND ${networkConditions.join(" AND ")})`);
  if (filters.attention === "disabled") conditions.push("lower(trim(COALESCE(c.status,''))) IN ('blocked','deactivated')");
  if (filters.attention === "expired_due") conditions.push("(date(c.expire_date)<date('now','+6 hours') OR COALESCE(inv.due,0)>0)");
  const assignedTo = String(filters.assignedTo || "").trim().slice(0, 150);
  if (assignedTo) {
    conditions.push("instr(';' || replace(replace(COALESCE(c.assigned_to,''),'; ',';'),', ',';') || ';',';' || ? || ';') > 0");
    searchParams.push(assignedTo);
  }
  for (const [key, operator] of [["expireFrom", ">="], ["expireTo", "<="]] as const) {
    const value = String(filters[key] || "");
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) { conditions.push(`date(c.expire_date) ${operator} date(?)`); searchParams.push(value); }
  }
  if (["online", "offline", "unknown"].includes(filters.connectionStatus || "")) {
    conditions.push("CASE WHEN ccs.last_checked_at IS NOT NULL AND datetime(ccs.last_checked_at)>=datetime('now','-5 minutes') AND datetime(ccs.last_checked_at)<=datetime('now','+1 minute') THEN ccs.connection_status ELSE 'unknown' END = ?");
    searchParams.push(filters.connectionStatus!);
  }
  if (filters.internetState === "on" || filters.internetState === "off") {
    conditions.push("EXISTS (SELECT 1 FROM customer_connection_control ctl WHERE ctl.customer_id=c.id AND ctl.sync_state='synced' AND ctl.desired_state=?)");
    searchParams.push(filters.internetState);
  }
  const paymentState = `CASE WHEN inv.partial=1 THEN 'partial' WHEN inv.due>0 THEN 'unpaid'
    WHEN inv.billable_count>0 AND inv.due=0 THEN 'paid' ELSE NULL END`;
  if (filters.paymentStatus === "paid" || filters.paymentStatus === "unpaid" || filters.paymentStatus === "partial") {
    if(filters.paymentStatus==="unpaid") conditions.push("inv.due>0");
    else {conditions.push(paymentState+" = ?");searchParams.push(filters.paymentStatus);}
  }
  const where = conditions.length ? "WHERE " + conditions.join(" AND ") : "";
  const returnsInstalled=await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wallet_return_approvals'").first();
  const returnedAdvance=returnsInstalled?"coalesce((SELECT sum(r.customer_minor)/100.0 FROM wallet_unused_returns r JOIN wallet_return_approvals a ON a.return_id=r.id JOIN reseller_wallet_installation wi ON wi.tenant_id=r.tenant_id WHERE r.customer_id=c.id),0)":"0";
  const joins = `
    FROM customers c
    LEFT JOIN packages p ON p.id = c.package_id
    LEFT JOIN config_options b ON b.id = c.box_id AND b.category = 'box'
    LEFT JOIN config_options sz ON sz.id = b.parent_id AND sz.category = 'sub-zone'
    LEFT JOIN config_options z ON z.id = sz.parent_id AND z.category = 'zone'
    LEFT JOIN (
      SELECT i.customer_id,
        COUNT(CASE WHEN i.status='paid' OR (i.status IN ('unpaid','partial','overdue') AND i.amount>0) THEN 1 END) AS billable_count,
        SUM(CASE WHEN i.status IN ('unpaid','partial','overdue') THEN MAX(i.amount-COALESCE(settled.total,0),0) ELSE 0 END) AS due,
        MAX(CASE WHEN i.status IN ('unpaid','partial','overdue') AND settled.total>0 AND i.amount>settled.total THEN 1 ELSE 0 END) AS partial
      FROM invoices i LEFT JOIN (
        SELECT invoice_id,SUM(amount+COALESCE(discount_amount,0)) AS total FROM payments
        WHERE lower(payment_status)='completed' GROUP BY invoice_id
      ) settled ON settled.invoice_id=i.id WHERE i.archived_at IS NULL GROUP BY i.customer_id
    ) inv ON inv.customer_id=c.id
    LEFT JOIN (
      SELECT customer_id,SUM(amount+advance_amount) received,SUM(advance_amount) advance,MAX(payment_date) last_payment
      FROM payments WHERE lower(payment_status)='completed' GROUP BY customer_id
    ) pay ON pay.customer_id=c.id
    LEFT JOIN customer_connection_state ccs ON ccs.customer_id=c.id`;
  const count = await db.prepare(`SELECT COUNT(*) AS total ${joins} ${where}`).bind(...searchParams).first<{ total: number }>();
  const total = Number(count?.total || 0);
  const totalPages = Math.ceil(total / safePageSize);
  const currentPage = Math.min(safePage, Math.max(1, totalPages));
  const offset = (currentPage - 1) * safePageSize;
  const sortColumns: Record<string, string> = {
    code: "c.client_code", username: "c.username", zone: "z.name", expire: "c.expire_date", due: "COALESCE(inv.due,0)", name:"c.name COLLATE NOCASE", package:"p.name COLLATE NOCASE", amount:"c.monthly_bill",received:"COALESCE(pay.received,0)",state:"list_payment_status",presence:"connection_status",server:"c.server_name COLLATE NOCASE",monthly:"c.monthly_bill",phone:"c.phone",clientType:"c.client_type COLLATE NOCASE",connectionType:"c.connection_type COLLATE NOCASE",speed:"p.speed_mbps",advance:"advance",paymentDate:"pay.last_payment",
  };
  const orderColumn = sortColumns[sortKey] || "c.created_at";
  const direction = sortDirection === "asc" ? "ASC" : "DESC";
  const secondaryOrder = sortColumns[sortKey] ? `${orderColumn} ${direction},c.created_at DESC,c.id DESC` : "c.created_at DESC,c.id DESC";
  const orderBy = filters.inactivePendingOnly
    ? "CASE WHEN lower(trim(COALESCE(c.billing_status,''))) = 'pending' THEN 0 ELSE 1 END, " + secondaryOrder
    : secondaryOrder;
  const { results } = await db.prepare(`
    SELECT c.id, c.name, c.phone, c.email, c.address, ${includePhoto?"CASE WHEN substr(c.customer_photo_key,1,10)='customers/' AND length(c.customer_photo_key)>10 THEN 1 ELSE 0 END AS has_profile_photo,":""} c.present_address, c.permanent_address,
      c.package_id,c.status,c.billing_status,c.client_type,c.client_profile,c.mikrotik_profile,c.connection_type,
      c.device_serial,c.monthly_bill,c.balance,c.connection_date,c.expire_date,c.client_code,c.username,c.server_name,
      c.is_vip,c.created_at,c.updated_at,p.name AS package_name,p.speed_mbps,
      b.name AS box_name,sz.name AS sub_zone_name,z.name AS zone_name,
      COALESCE(inv.due,0) AS due,COALESCE(pay.advance,0)+${returnedAdvance} AS advance,COALESCE(pay.received,0) AS received,pay.last_payment,
      ${paymentState} AS list_payment_status,
      CASE WHEN ccs.last_checked_at IS NOT NULL AND datetime(ccs.last_checked_at)>=datetime('now','-5 minutes') AND datetime(ccs.last_checked_at)<=datetime('now','+1 minute') THEN ccs.connection_status ELSE 'unknown' END AS connection_status,
      ccs.connection_status AS observed_connection_status,
      ccs.last_online_at,ccs.last_checked_at,ccs.offline_since,ccs.online_since
    ${joins}
    ${where}
    ORDER BY ${orderBy} LIMIT ? OFFSET ?
  `).bind(...searchParams, safePageSize, offset).all();
  return { data: results, pagination: { page: currentPage, pageSize: safePageSize, total, totalPages, hasNext: currentPage < totalPages, hasPrevious: currentPage > 1 } };
}

/** Insert a customer from an allowlist of profile fields. Use the active package price unless the caller supplies a validated, authorized monthly charge. */
export async function createCustomer(db: D1Database, input: Record<string, unknown>, encryptionKey?: string, nidEncryptionKey?: string, monthlyBillOverride?:number, customValues?:Record<string,string>, layoutRevision?:number, extensions:D1PreparedStatement[] = [], binding?:AppliedNetwork, nameBn = "", metadata:D1PreparedStatement[] = [], receipt?:D1PreparedStatement, permanent?:{rule:PermanentDiscount;tenant:string;vat?:VatOverride},staffIdentity?:{actor:StaffSession;fields:Partial<Record<StaffAssignmentField,StaffAssignment>>},lifecycleAccountStatus?:ClientAccountStatus,lifecycleHistory?:D1PreparedStatement) {
  const name = typeof input.name === "string" ? input.name.trim().slice(0, 150) : "";
  const phone = typeof input.phone === "string" ? input.phone.trim().slice(0, 30) : "";
  const email = typeof input.email === "string" ? input.email.trim().slice(0, 254) : null;
  const addressSource = typeof input.address === "string" && input.address.trim() ? input.address : input.present_address;
  const address = typeof addressSource === "string" ? addressSource.trim().slice(0, 500) : null;
  const rawPackageId = input.package_id;
  const packageId = rawPackageId == null || rawPackageId === "" ? null : Number(rawPackageId);
  const rawBoxId = input.box_id;
  const boxId = rawBoxId == null || rawBoxId === "" ? null : Number(rawBoxId);
  const connectionDate = typeof input.connection_date === "string" ? input.connection_date.trim() : "";
  const expireDate = typeof input.expire_date === "string" ? input.expire_date.trim() : "";
  const billingStart=typeof input.billing_start_month==="string"?input.billing_start_month.trim():"";
  if(billingStart && !/^\d{4}-(0[1-9]|1[0-2])$/.test(billingStart)) throw new CustomerFieldError("billing_start_month","Enter a valid billing start month.");
  if(expireDate && !/^\d{4}-\d{2}-\d{2}$/.test(expireDate)) throw new CustomerFieldError("expire_date","Enter a valid expiry date.");
  const rawBillingDay = input.billing_day == null || input.billing_day === "" ? "" : Number(input.billing_day);
  const billingDay = rawBillingDay === "" ? (/^\d{4}-\d{2}-\d{2}$/.test(expireDate) ? Number(expireDate.slice(8,10)) : null) : rawBillingDay;
  if (!name || !phone) throw new CustomerFieldError(!name?"name":"phone","Customer name and phone are required");
  if (packageId !== null && (!Number.isSafeInteger(packageId) || packageId <= 0)) throw new CustomerFieldError("package_id","Invalid package");
  if (boxId !== null && (!Number.isSafeInteger(boxId) || boxId <= 0)) throw new CustomerFieldError("box_id","Invalid Box");
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new CustomerFieldError("email","Invalid email");
  if (connectionDate && !/^\d{4}-\d{2}-\d{2}$/.test(connectionDate)) throw new CustomerFieldError("connection_date","Invalid connection date");
  if (billingDay !== null && (!Number.isSafeInteger(billingDay) || billingDay < 1 || billingDay > 31)) throw new CustomerFieldError("billing_day","Billing day must be between 1 and 31");

  let monthlyBill = 0;
  if (packageId !== null) {
    const pkg = await customerPackageQuote(db,packageId,binding?.mikrotik_router_id??null);
    if (!pkg) throw new CustomerFieldError("package_id","Selected package is not available");
    monthlyBill = monthlyBillOverride ?? (Number(pkg.price) || 0);
  }
  if (boxId !== null) {
    const box = await db.prepare(`
      SELECT b.id FROM config_options b
      JOIN config_options sz ON sz.id = b.parent_id AND sz.category = 'sub-zone' AND sz.status = 'active'
      JOIN config_options z ON z.id = sz.parent_id AND z.category = 'zone' AND z.status = 'active'
      WHERE b.id = ? AND b.category = 'box' AND b.status = 'active'
    `).bind(boxId).first();
    if (!box) throw new CustomerFieldError("box_id","Selected Box is not active or its Zone/Sub Zone hierarchy is invalid");
  }
  const value = (key: string, max = 200) => typeof input[key] === "string" ? String(input[key]).trim().slice(0, max) || null : null;
  const latitude = input.latitude === "" || input.latitude == null ? null : Number(input.latitude);
  const longitude = input.longitude === "" || input.longitude == null ? null : Number(input.longitude);
  const cableMeters = input.cable_requirement_m === "" || input.cable_requirement_m == null ? null : Number(input.cable_requirement_m);
  if (latitude !== null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)) throw new CustomerFieldError("latitude","Invalid latitude");
  if (longitude !== null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180)) throw new CustomerFieldError("longitude","Invalid longitude");
  if (cableMeters !== null && (!Number.isFinite(cableMeters) || cableMeters < 0 || cableMeters > 100000)) throw new CustomerFieldError("cable_requirement_m","Invalid cable length");
  const gender = value("gender", 20);
  if (gender && !["male", "female", "other"].includes(gender.toLowerCase())) throw new CustomerFieldError("gender","Invalid gender");
  const isVip = input.is_vip === true || input.is_vip === "1" || input.is_vip === "on" ? 1 : 0;
  // Customer Code (legacy client_code) and PPPoE Username are separate identifiers.
  const clientCode = value("client_code", 60) || `JBD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const protocolType = (value("protocol_type", 40) || "").toLowerCase();
  const pppoeUsername = protocolType === "pppoe" ? await withPopPrefix(db,value("username",100),packageId,binding?.mikrotik_router_id??null) : value("username",100);
  if (pppoeUsername && pppoeUsername.length > 100) throw new CustomerFieldError("username","PPPoE Username is too long.");
  const pppoeSecret = value("pppoe_secret", 256);
  if (protocolType === "pppoe" && !pppoeUsername) throw new CustomerFieldError("username","PPPoE Username is required for PPPoE connections.");
  if (protocolType === "pppoe" && !pppoeSecret) throw new CustomerFieldError("pppoe_secret","PPPoE Secret is required for PPPoE connections.");
  const encryptedSecret = pppoeSecret ? await encryptPppoeSecret(pppoeSecret, encryptionKey) : null;
  const nidNumber = value("nid_number", 40);
  const encryptedNid = nidNumber ? await encryptNid(nidNumber, nidEncryptionKey) : null;
  const columns = [
    "name","phone","email","address","package_id","box_id","connection_date","status","monthly_bill","balance",
    "occupation","special_note","nid_number","nid_number_ciphertext","registration_form_no","gender","date_of_birth","father_name","mother_name",
    "latitude","longitude","mobile_number","district","upazila","present_address","permanent_address","road_number","house_number",
      "facebook_url","linkedin_url","twitter_url","server_name","protocol_type","mikrotik_profile","connection_type","cable_requirement_m","fiber_code",
    "core_number","core_color","device_type","device_serial","vendor","purchase_date","client_code","client_profile","client_type","username","billing_status",
    "billing_start_month","expire_date","billing_day","reference_by","is_vip","connected_by","assigned_to","affiliate_id","pppoe_secret_ciphertext","customer_photo_key","nid_photo_key","registration_form_photo_key"
  ];
  const values = [
    name,phone,email||null,address||null,packageId,boxId,connectionDate||null,lifecycleAccountStatus??"active",monthlyBill,0,
    value("occupation"),value("special_note",1000),null,encryptedNid,value("registration_form_no",60),gender,
    value("date_of_birth",10),value("father_name",150),value("mother_name",150),latitude,longitude,
    value("mobile_number",30),value("district",100),value("upazila",100),value("present_address",500),value("permanent_address",500),
    value("road_number",40),value("house_number",40),value("facebook_url",500),value("linkedin_url",500),value("twitter_url",500),
    value("server_name",100),value("protocol_type",40),value("mikrotik_profile",100),value("connection_type",60),cableMeters,value("fiber_code",80),
    value("core_number",40),value("core_color",40),value("device_type",80),value("device_serial",120),value("vendor",100),
    value("purchase_date",10),clientCode,value("client_profile",60),value("client_type",60),pppoeUsername,value("billing_status",30)||"pending",
    value("billing_start_month",10),value("expire_date",10),billingDay,value("reference_by",150),isVip,value("connected_by",150),
    value("assigned_to",150),value("affiliate_id",60),encryptedSecret,value("customer_photo_key",500),value("nid_photo_key",500),value("registration_form_photo_key",500)
  ];
  if(binding){columns.push("mikrotik_router_id");values.push(binding.mikrotik_router_id);}
  const activateAfterExtension=Boolean(permanent&&String(values[columns.indexOf("billing_status")]).toLowerCase()==="active");
  if(activateAfterExtension)values[columns.indexOf("billing_status")]="pending";
  const identifierPredicate = `lower(trim(client_code)) = lower(trim(?))
       OR (? IS NOT NULL AND lower(trim(username)) = lower(trim(?)))
       OR (? IS NOT NULL AND lower(trim(username)) = lower(trim(?)))
       OR (? IS NOT NULL AND lower(trim(client_code)) = lower(trim(?)))`;
  const identifierArgs=[clientCode,pppoeUsername,pppoeUsername,clientCode,clientCode,pppoeUsername,pppoeUsername];
  const findDuplicate=()=>db.prepare("SELECT id,client_code,username FROM customers WHERE "+identifierPredicate+" LIMIT 1")
    .bind(...identifierArgs).first<{id:number;client_code:string;username:string}>();
  const duplicate=await findDuplicate();
  if (duplicate) {
    const existingCode = String(duplicate.client_code || "").trim().toLowerCase();
    const existingUsername = String(duplicate.username || "").trim().toLowerCase();
    if (existingCode === clientCode.trim().toLowerCase()) throw new CustomerFieldError("client_code","Customer Code already exists.");
    if (pppoeUsername && existingUsername === pppoeUsername.trim().toLowerCase()) throw new CustomerFieldError("username","PPPoE Username already exists.");
    throw new CustomerFieldError(existingUsername===clientCode.trim().toLowerCase()?"client_code":"username","Customer Code and PPPoE Username must not match another customer's identifier.");
  }
  // Keep the optional Bangla name and configurable fields in one row.
  // Put this directly after the customer INSERT, before other extension writes.
  const banglaEntry = nameBn ? db.prepare("INSERT INTO customer_entry_values(id,name_bn,custom_form_data) SELECT last_insert_rowid(),?,? WHERE changes()=1")
    .bind(nameBn,JSON.stringify(customValues??{})) : null;
  if(!banglaEntry && customValues && Object.keys(customValues).length) {
    if(await entryValueTable(db)==="customers"){columns.push("custom_form_data");values.push(JSON.stringify(customValues));}
    else extensions=[db.prepare("INSERT INTO customer_entry_values(id,custom_form_data) SELECT last_insert_rowid(),? WHERE changes()=1").bind(JSON.stringify(customValues)),...extensions];
  }
  if(binding){
    const profile=db.prepare(`INSERT INTO customer_network_profiles(customer_id,pppoe_server,ip_pool)
      SELECT CAST(last_insert_rowid() AS TEXT),?,? WHERE changes()=1`).bind(binding.pppoe_server,binding.ip_pool);
    extensions=[profile,...extensions];
  }
  const valueSlots=columns.map(()=>"?");
  const extensionColumns=["customer_id","tenant_id"],extensionSlots=["last_insert_rowid()",releaseTenantSql],extensionArgs:(string|number|null)[]=[];
  if(permanent){extensionColumns.push("discount_type","discount_value","discount_note","vat_enabled");extensionSlots.push("?","?","?","?");extensionArgs.push(permanent.rule.discount_type,permanent.rule.discount_value,permanent.rule.discount_note,permanent.rule.vat_enabled);if(permanent.vat){extensionColumns.push("vat_rate_override","vat_mode_override");extensionSlots.push("?","?");extensionArgs.push(permanent.vat.rate,permanent.vat.mode);}}
  if(staffIdentity)for(const field of staffAssignmentFields){
    const assignment=staffIdentity.fields[field];
    if(!assignment)continue;
    const guard=staffAssignmentGuard(staffIdentity.actor,assignment);
    extensionColumns.push(field+"_staff_ids");
    extensionSlots.push(`CASE WHEN ${guard.sql} THEN ? ELSE json('invalid staff assignment') END`);
    extensionArgs.push(...guard.args,assignmentIds(assignment));
  }
  const placeholders=valueSlots.join(", ");
  // Race-safe across concurrent D1 Workers. A preliminary SELECT is useful
  // for field feedback but must not be the only unique identifier check.
  const fromValues = layoutRevision === undefined
    ? `SELECT ${placeholders} WHERE NOT EXISTS(SELECT 1 FROM customers WHERE ${identifierPredicate})`
    : `SELECT ${placeholders} FROM customer_entry_layout WHERE id=1 AND revision=? AND NOT EXISTS(SELECT 1 FROM customers WHERE ${identifierPredicate})`;
  const insert = db.prepare(`INSERT INTO customers (${columns.join(", ")}) ${fromValues}${permanent?" AND EXISTS(SELECT 1 FROM reseller_wallet_installation WHERE singleton=1 AND tenant_id=?)":""}`);
  const statement=insert.bind(...values,...(layoutRevision===undefined?[]:[layoutRevision]),...identifierArgs,...(permanent?[permanent.tenant]:[]));
  // The extension preserves the customer's rowid; activate only after the rule is present in the same transaction.
  const extraFields=extensionColumns.length>2?[db.prepare(`INSERT INTO customer_release_fields(${extensionColumns.join(",")}) SELECT ${extensionSlots.join(",")} WHERE changes()=1`).bind(...extensionArgs)]:[];
  const activate=activateAfterExtension?[db.prepare("UPDATE customers SET billing_status='active' WHERE id=last_insert_rowid() AND changes()=1")]:[];
  const extraWrites=[...extraFields,...activate,...(receipt?[receipt]:[]),...metadata,...(banglaEntry?[banglaEntry,...extensions]:extensions),...(lifecycleHistory?[lifecycleHistory]:[])];
  const result=await (extraWrites.length?db.batch([statement,...extraWrites]).then(r=>r[0]):statement.run()).catch(error=>{
    if(String(error).includes("wallet credit limit")||String(error).includes("wallet credit expired"))throw new CustomerFieldError("package_id","Wallet balance or available credit is insufficient. Recharge before activation.");
    if(String(error).includes("wallet service tariff or expiry"))throw new CustomerFieldError("package_id","Review the package buy tariff, service expiry and wallet assignment before saving.");
    throw error;
  });
  if (!result.meta.changes) {
    if(await findDuplicate())throw new CustomerFieldError("client_code","Customer Code or PPPoE Username already exists.");
    throw new CustomerFieldError("", "The form settings changed. Review the updated fields and save again.");
  }
  const customerId = Number(result.meta?.last_row_id || 0);
  if (encryptedSecret && customerId > 0) {
    await db.prepare("INSERT INTO customer_secret_audit_logs (customer_id,action) VALUES (?, 'secret_set')").bind(customerId).run();
  }
  return { success: result.success, meta: result.meta };
}

// Optional read flags only suppress queries; they never widen the existing
// authenticated Branch/POP scope. Omitted flags retain trusted legacy behavior.
export type DashboardReadOptions = Partial<Record<"customers" | "invoices" | "invoiceTotals" | "payments" | "support" | "network" | "staff", boolean>>;
export async function getDashboardStats(db: D1Database, session?: StaffSession | null, read: DashboardReadOptions = {}) {
  const scope = customerReadScope(session);
  const unrestricted = scope.args.length === 0;
  const networkScope = unrestricted ? "1=1" : `EXISTS(SELECT 1 FROM staff_branch_scopes viewer
    WHERE viewer.staff_id=? AND viewer.branch_id=d.branch_id
      AND (viewer.pop_id IS NULL OR viewer.pop_id=d.pop_id))`;
  const staffScope = unrestricted ? "1=1" : `s.role NOT IN ('admin','super_admin') AND EXISTS(
    SELECT 1 FROM staff_branch_scopes member JOIN staff_branch_scopes viewer
      ON viewer.branch_id=member.branch_id AND (viewer.pop_id IS NULL OR viewer.pop_id=member.pop_id)
    WHERE member.staff_id=s.id AND viewer.staff_id=?)`;
  const count = async (table: string, where = "", args: number[] = []): Promise<number | null> => {
    try {
      const row = await db.prepare(`SELECT COUNT(*) AS total FROM ${table} ${where}`)
        .bind(...args)
        .first<{ total: number }>();
      return Number(row?.total || 0);
    } catch {
      return null;
    }
  };

  const [
    customers, activeCustomers, invoices, unpaidInvoices,
    payments, openTickets, devices, onlineDevices, staff
  ] = await Promise.all([
    read.customers!==false?count("customers c", `WHERE c.archived_at IS NULL AND ${scope.sql}`, scope.args):Promise.resolve(0),
    read.customers!==false?count("customers c", `WHERE c.archived_at IS NULL AND c.status = 'active' AND ${scope.sql}`, scope.args):Promise.resolve(0),
    read.invoices!==false&&read.invoiceTotals!==false?count("invoices i LEFT JOIN customers c ON c.id=i.customer_id", `WHERE i.archived_at IS NULL AND ${scope.sql}`, scope.args):Promise.resolve(0),
    read.invoices!==false?count("invoices i LEFT JOIN customers c ON c.id=i.customer_id", `WHERE i.archived_at IS NULL AND i.status = 'unpaid' AND ${scope.sql}`, scope.args):Promise.resolve(0),
    read.payments!==false?count("payments p LEFT JOIN customers c ON c.id=p.customer_id", `WHERE ${scope.sql}`, scope.args):Promise.resolve(0),
    read.support!==false?count("tickets t LEFT JOIN customers c ON c.id=t.customer_id", `WHERE t.status IN ('open', 'in_progress', 'pending') AND ${scope.sql}`, scope.args):Promise.resolve(0),
    read.network!==false?count("network_devices d", `WHERE ${networkScope}`, scope.args):Promise.resolve(0),
    read.network!==false?count("network_devices d", `WHERE d.status = 'online' AND ${networkScope}`, scope.args):Promise.resolve(0),
    read.staff!==false?count("staff s", `WHERE s.is_active = 1 AND ${staffScope}`, scope.args):Promise.resolve(0)
  ]);

  return { customers, activeCustomers, invoices, unpaidInvoices, payments, openTickets, devices, onlineDevices, staff };
}

export async function getCustomerBandwidth(
  db: D1Database,
  customerId: number,
  days = 30
) {
  const safeCustomerId = Math.floor(Number(customerId));
  const safeDays = Math.min(365, Math.max(1, Math.floor(Number(days) || 30)));

  if (!Number.isSafeInteger(safeCustomerId) || safeCustomerId <= 0) return [];

  try {
    const { results } = await db.prepare(`
      SELECT
        date, download_bytes, upload_bytes, total_bytes,
        download_mbps, upload_mbps, peak_download_mbps,
        online_hours, ip_address
      FROM bandwidth_usage
      WHERE customer_id = ? AND date >= date('now', ?)
      ORDER BY date ASC
      LIMIT ?
    `).bind(safeCustomerId, `-${safeDays} days`, safeDays).all();

    return results;
  } catch {
    return [];
  }
}

/** Return invoice records with customer and package labels for billing views. */
export async function getInvoices(db: D1Database, session?: StaffSession | null) {
  const scope = customerReadScope(session);
  const { results } = await db.prepare(`
    SELECT i.id, i.invoice_number, i.customer_id, i.package_id, i.amount,
      i.status, i.issue_date, i.due_date, i.paid_date, i.payment_method,
      i.notes, i.created_at, c.name AS customer_name, c.phone AS customer_phone,
      p.name AS package_name
    FROM invoices i
    LEFT JOIN customers c ON c.id = i.customer_id
    LEFT JOIN packages p ON p.id = i.package_id
    WHERE i.archived_at IS NULL AND ${scope.sql}
    ORDER BY i.created_at DESC, i.id DESC
    LIMIT 500
  `).bind(...scope.args).all();
  return results;
}

/** Create an invoice using validated values and a collision-resistant invoice number. */
export async function createInvoice(db: D1Database, input: Record<string, unknown>) {
  const customerId = Number(input.customer_id);
  const amount = Number(input.amount);
  const packageId = input.package_id == null || input.package_id === "" ? null : Number(input.package_id);
  const dueDate = typeof input.due_date === "string" ? input.due_date.trim() : "";
  const notes = typeof input.notes === "string" ? input.notes.trim().slice(0, 1000) : null;

  if (!Number.isSafeInteger(customerId) || customerId <= 0) throw new Error("Valid customer is required");
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) throw new Error("Invalid invoice amount");
  if (packageId !== null && (!Number.isSafeInteger(packageId) || packageId <= 0)) throw new Error("Invalid package");
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) throw new Error("Invalid due date");

  const customer = await db.prepare("SELECT id FROM customers WHERE id = ?").bind(customerId).first();
  if (!customer) throw new Error("Customer not found");

  const invoiceNumber = `JBD-${new Date().getFullYear()}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  return db.prepare(`
    INSERT INTO invoices (invoice_number, customer_id, package_id, amount, status, due_date, notes)
    VALUES (?, ?, ?, ?, 'unpaid', ?, ?)
  `).bind(invoiceNumber, customerId, packageId, amount, dueDate || null, notes || null).run();
}

/**
 * Mark an invoice paid at most once. This is for verified/manual payments only;
 * gateway callbacks must verify with the provider before calling this helper.
 */
export async function markInvoicePaid(db: D1Database, invoiceId: number, method: string) {
  const id = Math.floor(Number(invoiceId));
  const paymentMethod = String(method || "manual").trim().slice(0, 40);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid invoice");
  const invoice = await db.prepare(
    "SELECT id, customer_id, amount, status FROM invoices WHERE id = ?"
  ).bind(id).first<{ id: number; customer_id: number; amount: number; status: string }>();
  if (!invoice) throw new Error("Invoice not found");
  if (invoice.status === "paid") return { success: true, alreadyPaid: true };

  const updated = await db.prepare(`
    UPDATE invoices SET status = 'paid', paid_date = datetime('now'), payment_method = ?
    WHERE id = ? AND status != 'paid'
  `).bind(paymentMethod, id).run();

  if (Number(updated.meta?.changes || 0) > 0) {
    await db.prepare(`
      INSERT INTO payments (invoice_id, customer_id, amount, payment_method)
      VALUES (?, ?, ?, ?)
    `).bind(id, invoice.customer_id, invoice.amount, paymentMethod).run();
  }
  return { success: true, alreadyPaid: Number(updated.meta?.changes || 0) === 0 };
}

/** Create a support ticket with bounded, validated customer input. */
export async function createTicket(db: D1Database, input: Record<string, unknown>) {
  const customerId = Number(input.customer_id);
  const subject = typeof input.subject === "string" ? input.subject.trim().slice(0, 200) : "";
  const description = typeof input.description === "string" ? input.description.trim().slice(0, 5000) : "";
  const priority = ["low", "medium", "high", "urgent"].includes(String(input.priority))
    ? String(input.priority) : "medium";

  if (!Number.isSafeInteger(customerId) || customerId <= 0) throw new Error("Valid customer is required");
  if (!subject || !description) throw new Error("Ticket subject and description are required");
  const customer = await db.prepare("SELECT id FROM customers WHERE id = ?")
    .bind(customerId).first();
  if (!customer) throw new Error("Customer not found");

  const ticketNumber = `JBD-TKT-${new Date().getFullYear()}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  return db.prepare(`
    INSERT INTO tickets (ticket_number, customer_id, subject, description, priority, status, created_at)
    VALUES (?, ?, ?, ?, ?, 'open', datetime('now'))
  `).bind(ticketNumber, customerId, subject, description, priority).run();
}

export async function getTickets(db: D1Database, session?: StaffSession | null, customerId?: number) {
  const scope = customerReadScope(session);
  const customerFilter = customerId === undefined ? "" : " AND c.id=?";
  const args = [...scope.args, ...(customerId === undefined ? [] : [Number.isSafeInteger(customerId) && customerId > 0 ? customerId : 0])];
  // Use verified customer geography and recorded assignment, never guessed
  // dashboard zone/assignee values. Both joins are optional (unassigned => NULL).
  const { results } = await db.prepare(`
    SELECT t.id, t.ticket_number, t.customer_id, t.subject, t.description,
      t.priority, t.status, t.assigned_to, t.created_at, t.updated_at,
      c.name AS customer_name, c.phone AS customer_phone,
      z.name AS zone_name, s.name AS assigned_name
    FROM tickets t
    LEFT JOIN customers c ON c.id = t.customer_id
    LEFT JOIN staff s ON s.id = t.assigned_to
    LEFT JOIN config_options bx ON bx.id = c.box_id AND bx.category = 'box'
    LEFT JOIN config_options sz ON sz.id = bx.parent_id AND sz.category = 'sub-zone'
    LEFT JOIN config_options z ON z.id = sz.parent_id AND z.category = 'zone'
    WHERE ${scope.sql}${customerFilter}
    ORDER BY
      CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
      t.created_at DESC
    LIMIT 100
  `).bind(...args).all();
  return results;
}



// Tables and indexes are installed by the additive 0159_ipam_observations migration.
export async function saveIpamObservations(db:D1Database,routerId:number,permitKey:string,at:number,rows:IpObservation[],eventId:string,heartbeatAt:string){
  const payload=rows.map(r=>({...r,number:ipv4(r.ip)!,type:ipType(ipv4(r.ip)!)}));
  const identity=["subnet","reach","macs","interfaces","vlans","users","dhcp","sources","conflict"];
  const rates=["rx_bps","tx_bps"], counters=["iig_bytes","bdix_bytes","ggc_bytes","fna_bytes","cdn_bytes"];
  const columns=["ip_address","ip_type",...identity,...rates,...counters];
  const paths=["ip","type",...identity,"rx","tx","bytes.IIG","bytes.BDIX","bytes.GGC","bytes.FNA","bytes.CDN"];
  const changed=[
    ...identity.map(k=>`old.${k} IS NOT excluded.${k}`),
    ...[...rates,...counters].map(k=>`(old.${k} IS NULL) <> (excluded.${k} IS NULL)`),
    ...rates.map(k=>`((old.${k}=0)<>(excluded.${k}=0) OR abs(old.${k}-excluded.${k})>=max(64000,old.${k}*0.1))`),
    ...counters.map(k=>`(excluded.${k}<old.${k} OR excluded.${k}-old.${k}>=1048576)`)
  ].join(" OR ");
  // Receipts share the heartbeat's existing INSERT. A repeated idle observation only confirms presence.
  const write=db.prepare(`WITH recent AS MATERIALIZED (
    SELECT ip.value AS n,max(json_extract(e.ipam_hosts,'$[0]')) AS stamp FROM network_ingest_events e,
    json_each(e.ipam_hosts,'$[1]') ip WHERE e.router_id=? AND e.received_at>=datetime('now','-6 minutes')
    AND e.ipam_hosts IS NOT NULL GROUP BY ip.value)
    INSERT INTO ipam_observations AS old(router_id,ip_number,observed_at,${columns.join(",")})
    SELECT ?,json_extract(j.value,'$.number'),?,${paths.map(path=>"json_extract(j.value,'$."+path+"')").join(",")}
    FROM json_each(?) j LEFT JOIN recent ON recent.n=json_extract(j.value,'$.number')
    WHERE (recent.stamp IS NULL OR recent.stamp<?) AND EXISTS(SELECT 1 FROM settings WHERE key=? AND value='1')
    AND NOT EXISTS(SELECT 1 FROM network_ingest_events WHERE router_id=? AND event_id=?)
    ON CONFLICT(router_id,ip_number) DO UPDATE SET observed_at=excluded.observed_at,${columns.map(col=>col+"=excluded."+col).join(",")}
    WHERE excluded.observed_at>old.observed_at AND (old.observed_at<unixepoch(\'now\',\'-90 days\')*1000 OR ${changed})`)
    .bind(routerId,routerId,at,JSON.stringify(payload),at,permitKey,routerId,eventId);
  const receipt=db.prepare(`INSERT OR IGNORE INTO network_ingest_events(router_id,event_id,event_type,source_timestamp,ipam_hosts)
    VALUES(?,?,'heartbeat',?,CASE WHEN EXISTS(SELECT 1 FROM settings WHERE key=? AND value='1') THEN ? END)`)
    .bind(routerId,eventId,heartbeatAt,permitKey,JSON.stringify([at,payload.map(r=>r.number)]));
  const [delta,heartbeat]=await db.batch([write,receipt]);
  return {changed:delta.meta.changes,meta:heartbeat.meta};
}
