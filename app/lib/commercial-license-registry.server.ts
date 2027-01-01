import { digestHex, getStaffSession, isSameOrigin, readSessionToken, type AuthEnv, type StaffSession } from "./auth.server";
import { toBase64Url } from "./staff-webauthn.server";
import { validCalendarDate } from "./customer-grace";
import { paymentPortalTenant } from "./payment-tenant-policy.server";
import { isLicenseAuthority, normalizeLicenseDomain, readLicenseJSON, signingReady } from "./commercial-license-config.server";
import { isModuleKey } from "../config/modules.registry";
import { modulesFrom, tenantFormat, validClientLimit, type LicenseScope } from "./commercial-license-scope.server";

// null means every module, or any number of clients. tenantId is null only on
// a licence issued before these limits existed.
type Limits = Omit<LicenseScope, "expiryDate">;
const noLimits: Limits = {tenantId: null, modules: null, clientLimit: null};
export type LicenseSummary = Limits & {
  domain: string;
  customerName: string;
  expiryDate: string;
  status: "active" | "suspended";
  revision: string;
};
const pageSize = 500;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
};
const fail = (status: number, error: string) => Response.json({ success: false, error }, { status, headers });
const conflict = () => fail(409, "License already exists or changed. Reload and try again.");

// Wildcard permissions do not confer license ownership. Repeat the role,
// account and Branch/POP checks in the actual read or write statement.
const owner = `SELECT 1 FROM staff s LEFT JOIN hrm_staff_account_controls c ON c.staff_id=s.id
  WHERE s.id=? AND s.role='super_admin' AND s.is_active=1 AND COALESCE(c.login_enabled,1)=1
    AND NOT EXISTS (SELECT 1 FROM enterprise_staff_scopes e WHERE e.staff_id=s.id)`;

export async function canManageLicenses(env: AuthEnv, request: Request, session: StaffSession): Promise<boolean> {
  if (session.role !== "super_admin" || paymentPortalTenant(env) !== "owner_standalone" ||
      !isLicenseAuthority(env, request)) return false;
  return !!await env.DB.prepare(owner).bind(session.staffId).first();
}

async function accessFence(env: AuthEnv, request: Request, session: StaffSession) {
  if (env.STAFF_SESSION_D1_MODE !== "authoritative") {
    return { sql: "EXISTS (" + owner + ")", args: [session.staffId] };
  }
  // Also fence a D1 session revoked while a request body was being received.
  const token = readSessionToken(request);
  if (!token) throw Error("Session unavailable");
  return {
    sql: `EXISTS (${owner} AND EXISTS (SELECT 1 FROM staff_auth_session_records r
      WHERE r.tenant_id='owner_standalone' AND r.staff_id=s.id AND r.session_digest=?
        AND r.revoked_at_ms IS NULL AND r.created_at_ms>COALESCE(c.revoked_after_ms,0) AND r.expires_at_ms>?))`,
    args: [session.staffId, await digestHex(token), Date.now()],
  };
}

export async function hashLicenseKey(key: string): Promise<string> {
  return digestHex(key);
}

function summary({domain, customerName, expiryDate, status, revision, tenantId, modules, clientLimit}: LicenseSummary): LicenseSummary {
  return {domain, customerName, expiryDate, status, revision, tenantId, modules, clientLimit};
}

function details(input: Record<string, unknown>) {
  const {customerName, expiryDate, status} = input;
  if (typeof customerName !== "string" || !customerName.trim() || customerName.length > 160 ||
      /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]|JOS-[A-Za-z0-9_-]{43}/u.test(customerName) ||
      typeof expiryDate !== "string" || !validCalendarDate(expiryDate) || expiryDate < "2000-01-01" ||
      (status !== "active" && status !== "suspended")) return null;
  return {customerName: customerName.trim(), expiryDate, status} as const;
}

const limitKeys = ["tenantId", "modules", "clientLimit"] as const;
function limits(input: Record<string, unknown>): Limits | null {
  const {tenantId, modules, clientLimit} = input;
  const chosen = modules === null ? null : modulesFrom(modules);
  if (typeof tenantId !== "string" || !tenantFormat.test(tenantId) || (modules !== null && !chosen) ||
      (clientLimit !== null && !validClientLimit(clientLimit))) return null;
  return {tenantId, modules: chosen, clientLimit};
}

// Domain is the immutable primary key. Never serialize a verifier or issue
// public verification claims directly from an unvalidated storage record.
type Stored = Omit<LicenseSummary, "modules"> & { id: string; keyHash: string; modulesJson: string | null };
const fields = "l.id,l.domain,l.customer_name AS customerName,l.expiry_date AS expiryDate,l.status,l.revision,l.key_hash AS keyHash";
const scoped = `SELECT ${fields},b.tenant_id AS tenantId,b.modules_json AS modulesJson,b.client_limit AS clientLimit
  FROM commercial_licenses l LEFT JOIN commercial_license_scopes b ON b.domain=l.domain`;
const unscoped = `SELECT ${fields},NULL AS tenantId,NULL AS modulesJson,NULL AS clientLimit FROM commercial_licenses l`;

// The scope table is a separate additive migration. Until the owner applies it,
// existing licences keep working and only the new limits are unavailable.
async function select(env: AuthEnv, where: string, args: unknown[]): Promise<{rows: Stored[]; ready: boolean}> {
  const run = async (sql: string) => (await env.DB.prepare(sql + " " + where).bind(...args).all<Stored>()).results;
  try { return {rows: await run(scoped), ready: true}; }
  catch (error) {
    if (!/no such table: (?:main\.)?commercial_license_scopes/i.test(String(error))) throw error;
    return {rows: await run(unscoped), ready: false};
  }
}
// After a rollback this build may not know a newer module. Skip it instead of failing the licence.
function storedLimits({tenantId, modulesJson, clientLimit}: Stored): Limits {
  if (tenantId === null) return noLimits;
  const modules = modulesJson === null ? null : (JSON.parse(modulesJson) as unknown[]).filter(isModuleKey);
  const found = limits({tenantId, modules, clientLimit});
  if (!found) throw Error("Invalid license limits");
  return found;
}
function checkedSummary(row: Stored): LicenseSummary {
  if (!details(row) || normalizeLicenseDomain(row.domain) !== row.domain || !uuid.test(row.revision))
    throw Error("Invalid license record");
  return summary({...row, ...storedLimits(row)});
}

export async function readLicense(env: AuthEnv, domain: string) {
  if (!isLicenseAuthority(env) ||
      paymentPortalTenant(env) !== "owner_standalone" || normalizeLicenseDomain(domain) !== domain) return null;
  const [row] = (await select(env, "WHERE l.domain=?", [domain])).rows;
  if (!row || !/^[0-9a-f]{64}$/.test(row.keyHash) || !validCalendarDate(row.expiryDate) ||
      (row.status !== "active" && row.status !== "suspended")) return null;
  // Dhaka subscriptions include the entire selected calendar day (UTC+06).
  const expiresAt = Date.parse(row.expiryDate + "T00:00:00+06:00") + 86_400_000;
  return {keyHash: row.keyHash, expiresAt, status: row.status, scope: {...storedLimits(row), expiryDate: row.expiryDate}};
}

async function list(env: AuthEnv, request: Request, actor: StaffSession, query: URLSearchParams) {
  const raw = query.get("after");
  const cursor = raw === null ? "" : normalizeLicenseDomain(raw);
  if (cursor === null || [...query.keys()].some(k => k !== "after") || query.getAll("after").length > 1)
    return fail(400, "Invalid license cursor.");
  const fence = await accessFence(env, request, actor);
  const {rows, ready} = await select(env, `WHERE l.domain>? AND ${fence.sql} ORDER BY l.domain LIMIT ?`,
    [cursor, ...fence.args, pageSize + 1]);
  const licenses = rows.slice(0, pageSize).map(checkedSummary);
  const nextCursor = rows.length > pageSize ? licenses[pageSize-1].domain : null;
  return Response.json({success: true, licenses, nextCursor, limitsReady: ready}, {headers});
}

async function mutate(env: AuthEnv, request: Request, actor: StaffSession, url: URL) {
  if (url.search) return fail(400, "Use a JSON request body.");
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json")
    return fail(415, "Use application/json.");
  let body: Record<string, unknown>;
  try { body = await readLicenseJSON(request, 4096); }
  catch { return fail(400, "Invalid or oversized request."); }
  const { action, revision } = body;
  const domain = normalizeLicenseDomain(body.domain);
  if (!domain || domain === url.hostname) return fail(400, "Enter a valid customer domain.");
  if ((action !== "create" && action !== "rotate" && action !== "update") ||
      Object.keys(body).some(k => !["action", "domain", "revision", "customerName", "expiryDate", "status", ...limitKeys].includes(k)) ||
      (action === "create" ? Object.hasOwn(body, "revision") : typeof revision !== "string" || !uuid.test(revision)))
    return fail(400, "Invalid license request.");
  if (action !== "update" && !signingReady(env)) return fail(503, "License signing is unavailable.");
  const {rows: [stored], ready} = await select(env, "WHERE l.domain=?", [domain]);
  const old = action === "create" || !stored ? null : checkedSummary(stored);
  if (action === "create" ? stored : old?.revision !== revision) return conflict();

  // Key rotation must never also resume a suspended license or change the expiry.
  const compactRotation = action === "rotate" && Object.keys(body).length === 3;
  const input = compactRotation && old ? details(old) : details(body);
  if (!input) return fail(400, "Check the customer name, expiry date and license status.");
  // Rotation, and a page opened before this release, send no limits: keep the saved ones.
  const saved = old ? {tenantId: old.tenantId, modules: old.modules, clientLimit: old.clientLimit} : noLimits;
  const unsent = limitKeys.every(key => !Object.hasOwn(body, key));
  const unset = !saved.tenantId && limitKeys.every(key => body[key] === null);
  const scope = unsent || unset ? saved : limits(body);
  if (!scope || (ready && action === "create" && !scope.tenantId))
    return fail(400, "Check the tenant ID, modules and client limit.");
  if (scope.tenantId && !ready) return fail(503, "Tenant, module and client limits need the license database update first.");
  if (saved.tenantId && scope.tenantId !== saved.tenantId)
    return fail(400, "The tenant of a license cannot change. Suspend it and issue a new license.");
  if (action === "rotate" && old && (input.status !== old.status || input.customerName !== old.customerName ||
      input.expiryDate !== old.expiryDate || JSON.stringify(scope) !== JSON.stringify(saved)))
    return fail(400, "Save license changes before rotating the key.");

  const next: LicenseSummary = {domain, ...input, ...scope, revision: crypto.randomUUID()};
  const id = old ? stored.id : crypto.randomUUID();
  const licenseKey = action === "update" ? undefined : "JOS-" + toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = licenseKey ? await hashLicenseKey(licenseKey) : null;
  const fence = await accessFence(env, request, actor);
  const write = old
    ? env.DB.prepare(`UPDATE commercial_licenses SET customer_name=?,expiry_date=?,status=?,
        key_hash=COALESCE(?,key_hash),revision=?,updated_at=CURRENT_TIMESTAMP
        WHERE domain=? AND id=? AND revision=? AND ${fence.sql}`)
      .bind(next.customerName, next.expiryDate, next.status, digest, next.revision, domain, id, old.revision, ...fence.args)
    : env.DB.prepare(`INSERT INTO commercial_licenses(domain,id,customer_name,key_hash,expiry_date,status,revision)
        SELECT ?,?,?,?,?,?,? WHERE ${fence.sql} ON CONFLICT(domain) DO NOTHING`)
      .bind(domain, id, next.customerName, digest, next.expiryDate, next.status, next.revision, ...fence.args);
  // Audit reports expose entity_id to other staff. Use the opaque record ID and
  // keep customer details, key material and verifier digests out of those reports.
  const evidence = (r: LicenseSummary) => JSON.stringify({revision:r.revision, status:r.status, expiryDate:r.expiryDate,
    ...(r.tenantId ? {modules:r.modules ?? "all", clientLimit:r.clientLimit} : {})});
  const bind = scope.tenantId ? [env.DB.prepare(`INSERT INTO commercial_license_scopes(domain,tenant_id,modules_json,client_limit)
      SELECT ?,?,?,? WHERE changes()=1
      ON CONFLICT(domain) DO UPDATE SET modules_json=excluded.modules_json,client_limit=excluded.client_limit,updated_at=CURRENT_TIMESTAMP`)
    .bind(domain, scope.tenantId, scope.modules && JSON.stringify(scope.modules), scope.clientLimit)] : [];
  const results = await env.DB.batch([write, ...bind,
    env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json)
      SELECT ?,?,'security','commercial_license',?,?,? WHERE changes()=1`)
      .bind(actor.staffId, "license." + action, id, old ? evidence(old) : null, evidence(next)),
  ]);
  if (results[0].meta.changes !== 1) return conflict();
  if (results.at(-1)!.meta.changes !== 1) throw Error("License audit unavailable");
  return Response.json({success:true, license:summary(next), ...(licenseKey ? {licenseKey} : {})}, {headers});
}

export async function manageLicenses(env: AuthEnv, request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    if (url.pathname !== "/api/license/manage" || !isLicenseAuthority(env, request)) return fail(404, "Not found.");
    if (!["GET", "POST"].includes(request.method)) return fail(405, "Method not allowed.");
    if ((request.method === "POST" || request.headers.has("Origin")) && !isSameOrigin(request))
      return fail(403, "Same-origin access required.");
    if (request.headers.get("Sec-Fetch-Site") === "cross-site") return fail(403, "Same-origin access required.");
    const actor = await getStaffSession(env, request, false, {throwOnError:true});
    if (!actor) return fail(401, "Sign in required.");
    if (!await canManageLicenses(env, request, actor)) return fail(403, "Owner Super Admin required.");
    return request.method === "GET" ? await list(env, request, actor, url.searchParams) : await mutate(env, request, actor, url);
  } catch {
    return fail(503, "License management is temporarily unavailable.");
  }
}
