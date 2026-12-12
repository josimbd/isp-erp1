import { digestHex, getStaffSession, isSameOrigin, readSessionToken, type AuthEnv, type StaffSession } from "./auth.server";
import { toBase64Url } from "./staff-webauthn.server";
import { validCalendarDate } from "./customer-grace";
import { paymentPortalTenant } from "./payment-tenant-policy.server";
import { isLicenseAuthority, normalizeLicenseDomain, readLicenseJSON, signingReady } from "./commercial-license-config.server";

export type LicenseSummary = {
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

function summary({domain, customerName, expiryDate, status, revision}: LicenseSummary): LicenseSummary {
  return {domain, customerName, expiryDate, status, revision};
}

function details(input: Record<string, unknown>) {
  const {customerName, expiryDate, status} = input;
  if (typeof customerName !== "string" || !customerName.trim() || customerName.length > 160 ||
      /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]|JOS-[A-Za-z0-9_-]{43}/u.test(customerName) ||
      typeof expiryDate !== "string" || !validCalendarDate(expiryDate) || expiryDate < "2000-01-01" ||
      (status !== "active" && status !== "suspended")) return null;
  return {customerName: customerName.trim(), expiryDate, status} as const;
}

// Domain is the immutable primary key. Never serialize a verifier or issue
// public verification claims directly from an unvalidated storage record.
const fields = "id,domain,customer_name AS customerName,expiry_date AS expiryDate,status,revision";
function checkedSummary(row: LicenseSummary): LicenseSummary {
  if (!details(row) || normalizeLicenseDomain(row.domain) !== row.domain || !uuid.test(row.revision))
    throw Error("Invalid license record");
  return summary(row);
}

export async function readLicense(env: AuthEnv, domain: string) {
  if (!isLicenseAuthority(env) ||
      paymentPortalTenant(env) !== "owner_standalone" || normalizeLicenseDomain(domain) !== domain) return null;
  const row = await env.DB.prepare("SELECT key_hash,expiry_date,status FROM commercial_licenses WHERE domain=?")
    .bind(domain).first<{key_hash:string;expiry_date:string;status:"active"|"suspended"}>();
  if (!row || !/^[0-9a-f]{64}$/.test(row.key_hash) || !validCalendarDate(row.expiry_date) ||
      (row.status !== "active" && row.status !== "suspended")) return null;
  // Dhaka subscriptions include the entire selected calendar day (UTC+06).
  const expiresAt = Date.parse(row.expiry_date + "T00:00:00+06:00") + 86_400_000;
  return {keyHash: row.key_hash, expiresAt, status: row.status};
}

async function list(env: AuthEnv, request: Request, actor: StaffSession, query: URLSearchParams) {
  const raw = query.get("after");
  const cursor = raw === null ? "" : normalizeLicenseDomain(raw);
  if (cursor === null || [...query.keys()].some(k => k !== "after") || query.getAll("after").length > 1)
    return fail(400, "Invalid license cursor.");
  const fence = await accessFence(env, request, actor);
  const {results} = await env.DB.prepare(`SELECT ${fields} FROM commercial_licenses
    WHERE domain>? AND ${fence.sql} ORDER BY domain LIMIT ?`)
    .bind(cursor, ...fence.args, pageSize + 1).all<LicenseSummary>();
  const licenses = results.slice(0, pageSize).map(checkedSummary);
  const nextCursor = results.length > pageSize ? licenses[pageSize-1].domain : null;
  return Response.json({success: true, licenses, nextCursor}, {headers});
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
      Object.keys(body).some(k => !["action", "domain", "revision", "customerName", "expiryDate", "status"].includes(k)) ||
      (action === "create" ? Object.hasOwn(body, "revision") : typeof revision !== "string" || !uuid.test(revision)))
    return fail(400, "Invalid license request.");
  if (action !== "update" && !signingReady(env)) return fail(503, "License signing is unavailable.");
  const old = action === "create" ? null : await env.DB.prepare(
    `SELECT ${fields} FROM commercial_licenses WHERE domain=?`).bind(domain).first<LicenseSummary & {id:string}>();
  if (action !== "create" && (!old || old.revision !== revision)) return conflict();

  // Key rotation must never also resume a suspended license or change the expiry.
  const compactRotation = action === "rotate" && Object.keys(body).length === 3;
  const input = compactRotation && old ? details(old) : details(body);
  if (!input) return fail(400, "Check the customer name, expiry date and license status.");
  if (action === "rotate" && old && (input.status !== old.status || input.customerName !== old.customerName ||
      input.expiryDate !== old.expiryDate)) return fail(400, "Save license changes before rotating the key.");

  const next: LicenseSummary = {domain, ...input, revision: crypto.randomUUID()};
  const id = old?.id ?? crypto.randomUUID();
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
  const evidence = (r: LicenseSummary) => JSON.stringify({revision:r.revision, status:r.status, expiryDate:r.expiryDate});
  const [changed, logged] = await env.DB.batch([write,
    env.DB.prepare(`INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,before_json,after_json)
      SELECT ?,?,'security','commercial_license',?,?,? WHERE changes()=1`)
      .bind(actor.staffId, "license." + action, id, old ? evidence(old) : null, evidence(next)),
  ]);
  if (changed.meta.changes !== 1) return conflict();
  if (logged.meta.changes !== 1) throw Error("License audit unavailable");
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
