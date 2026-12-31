import {importBelowBuyRate,mayOverridePrice} from "./price-lock.server";
import {
  getStaffSession,
  hasPermission,
  isSameOrigin,
  type AuthEnv,
} from "./auth.server";
import {
  canManageFeatures,
  featureEnabled,
  saveFeature,
} from "./enterprise-controls.server";
import { installationTenant } from "./installation-identity.server";
import { clientLimit, clientLimitFailure } from "./commercial-license-scope.server";
import { chunkSize, normalizeRow, type ImportRow } from "./client-import";

const headers = { "Cache-Control": "private, no-store" };
export function deny(status: number, error: string): never {
  throw Response.json({ error }, { status, headers });
}
export function importFailure(error: unknown) {
  if (error instanceof Response) return error;
  if (
    /client_import_state_changed|UNIQUE constraint|Legacy client code reserved/i.test(
      String(error),
    )
  )
    return Response.json(
      { error: "The data changed. Preview the file again before continuing." },
      { status: 409, headers },
    );
  console.warn(
    "Client import unavailable",
    error instanceof Error ? error.name : "storage",
  );
  return Response.json(
    {
      error:
        "Client import storage is unavailable. Check the import migration and retry.",
    },
    { status: 503, headers },
  );
}
export type Settings = {
  pdf_enabled: number;
  max_bulk_import_rows: number;
  duplicate_mode: "skip" | "update";
  revision: number;
};
const scopes =
  "(SELECT staff_id,branch_id,pop_id,access_level FROM staff_branch_scopes UNION ALL SELECT staff_id,NULL,pop_id,'write' FROM staff_direct_pop_scopes)";
const permittedRouter = (alias: string) =>
  `EXISTS(SELECT 1 FROM ${scopes} grant_scope WHERE grant_scope.staff_id=? AND grant_scope.access_level IN ('write','full') AND ((grant_scope.branch_id=${alias}.branch_id AND (grant_scope.pop_id IS NULL OR grant_scope.pop_id=${alias}.pop_id)) OR (grant_scope.branch_id IS NULL AND ${alias}.branch_id IS NULL AND grant_scope.pop_id=${alias}.pop_id)))`;
export async function importAccess(env: AuthEnv, request: Request, readOnly=false) {
  const staff = await getStaffSession(env, request, false, {
    throwOnError: true,
  });
  if (!staff) deny(401, "Staff sign-in required.");
  if (
    !hasPermission(staff, "customers.create") &&
    !hasPermission(staff, "customers.write")
  )
    deny(403, "Customer import permission required.");
  const tenant = await installationTenant(env),
    db = env.DB;
  const read = () =>
    db
      .prepare(
        "SELECT pdf_enabled,max_bulk_import_rows,duplicate_mode,revision FROM client_import_settings WHERE tenant_id=?",
      )
      .bind(tenant)
      .first<Settings>();
  let settings = await read();
  if (!settings) {
    if(readOnly)deny(409,"Open the client import workspace to initialize its settings first.");
    await db
      .prepare(
        "INSERT OR IGNORE INTO client_import_settings(tenant_id) VALUES(?)",
      )
      .bind(tenant)
      .run();
    settings = await read();
  }
  if (!settings) deny(403, "Installation identity mismatch.");
  const [head, wizard] = await Promise.all([
    canManageFeatures(env, staff),
    featureEnabled(env, "migration_wizard"),
  ]);
  const limit = {
    ...(await clientLimit(env)),
    reason: (error: unknown) => clientLimitFailure(env, error),
  };
  return { db, tenant, staff, settings, head, wizard, limit };
}
export type Access = Awaited<ReturnType<typeof importAccess>>;
export async function importRouters(a: Access) {
  const sql =
    "SELECT r.id,r.name,r.branch_id,r.pop_id FROM erp_mikrotik_routers r JOIN client_import_settings cfg ON cfg.tenant_id=? WHERE r.is_active=1 AND (?=1 OR " +
    permittedRouter("r") +
    ") ORDER BY r.name";
  return (
    await a.db
      .prepare(sql)
      .bind(a.tenant, Number(a.head), a.staff.staffId)
      .all<{
        id: number;
        name: string;
        branch_id: number | null;
        pop_id: number | null;
      }>()
  ).results;
}
export async function saveOptions(a: Access, data: Record<string, unknown>) {
  if (!a.head)
    deny(403, "Only the main ISP administrator can change import settings.");
  const n = Number(data.max_bulk_import_rows);
  if (
    !Number.isSafeInteger(n) ||
    n < 1 ||
    n > 100000 ||
    !["skip", "update"].includes(String(data.duplicate_mode)) ||
    typeof data.pdf_enabled !== "boolean"
  )
    deny(400, "Choose a valid row limit and duplicate mode.");
  const result = await a.db
    .prepare(
      "UPDATE client_import_settings SET pdf_enabled=?,max_bulk_import_rows=?,duplicate_mode=?,revision=revision+1 WHERE tenant_id=? AND revision=?",
    )
    .bind(
      Number(data.pdf_enabled),
      n,
      data.duplicate_mode,
      a.tenant,
      data.revision,
    )
    .run();
  if (!result.meta.changes)
    deny(409, "Settings changed. Reload before saving.");
  return { success: true };
}
const routerOf = `COALESCE(NULLIF(c.mikrotik_router_id,0),(SELECT NULLIF(p.mikrotik_router_id,0) FROM packages p WHERE p.id=c.package_id),
 (SELECT MIN(d.router_id) FROM customer_network_devices d WHERE d.customer_id=c.id AND d.status!='retired'))`;
type InputRow = { n: number; v: ImportRow; issue: string; expectedDecision?: "create"|"update"; expectedMatch?: number };
type Plan = {
  n: number;
  code: string;
  username: string;
  decision: string;
  reason: string;
  customer_id: number | null;
  package_id: number | null;
  payload: string;
};
function planStatementSql(
  a: Access,
  input: InputRow[],
  job: string,
  router: number | null,
  service?: "pppoe"|"hotspot",
) {
  const packageService=service?` AND p.mikrotik_router_id=ctx.router AND p.network_protocol='${service}'
    AND EXISTS(SELECT 1 FROM mikrotik_sync_objects o JOIN mikrotik_sync_snapshots generation USING(tenant_id,router_id,generation)
      JOIN mikrotik_sync_mappings m ON m.tenant_id=o.tenant_id AND m.router_id=o.router_id
      AND m.kind=CASE WHEN o.kind='hotspot' THEN 'hotspot_profile' ELSE 'profile' END AND m.name=o.profile AND m.package_id=p.id
      WHERE o.tenant_id=ctx.tenant_id AND o.router_id=ctx.router AND o.kind='${service}'
      AND o.name=json_extract(s.v,'$.username') AND o.profile=json_extract(s.v,'$.profile'))`:"";
  const sql = `WITH
 ctx AS (SELECT tenant_id,duplicate_mode,? AS job,? AS router,? AS head,? AS may_update FROM client_import_settings WHERE tenant_id=?),
 incoming AS (SELECT CAST(json_extract(value,'$.n') AS INTEGER) AS n,json_extract(value,'$.v') AS v,json_extract(value,'$.issue') AS issue,json_extract(value,'$.expectedDecision') AS expected_decision,json_extract(value,'$.expectedMatch') AS expected_match FROM json_each(?)),
 src AS (SELECT *,lower(trim(coalesce(json_extract(v,'$.client_code'),''))) AS code,lower(trim(coalesce(json_extract(v,'$.username'),''))) AS usr,lower(trim(coalesce(json_extract(v,'$.legacy_client_code'),''))) AS legacy FROM incoming),
 keys AS (SELECT n,code AS k FROM src WHERE code!='' UNION SELECT n,usr FROM src WHERE usr!='' UNION SELECT n,legacy FROM src WHERE legacy!=''),
 hits AS MATERIALIZED (SELECT k.n,c.id FROM keys k JOIN customers c ON lower(trim(c.client_code))=k.k
 UNION SELECT k.n,c.id FROM keys k JOIN customers c ON lower(trim(c.username))=k.k
 UNION SELECT k.n,c.id FROM keys k JOIN customers c ON lower(trim(c.pppoe_username))=k.k
 UNION SELECT k.n,l.customer_id FROM keys k JOIN legacy_client_codes l ON l.client_code=k.k COLLATE NOCASE),
 resolved AS (SELECT s.*,ctx.*, (SELECT COUNT(*) FROM hits h WHERE h.n=s.n) AS matches,(SELECT MIN(id) FROM hits h WHERE h.n=s.n) AS cid,
 (SELECT count(*) FROM packages p WHERE p.is_active=1 AND (ctx.router IS NULL OR p.mikrotik_router_id IS NULL OR p.mikrotik_router_id=ctx.router)${packageService}
 AND (json_extract(s.v,'$.package_id') IS NULL OR p.id=CAST(json_extract(s.v,'$.package_id') AS INTEGER)) AND (json_extract(s.v,'$.package_name') IS NULL OR trim(p.name)=trim(json_extract(s.v,'$.package_name')) COLLATE NOCASE) AND (json_extract(s.v,'$.package_id') IS NOT NULL OR json_extract(s.v,'$.package_name') IS NOT NULL)) AS pkg_count,
 (SELECT p.id FROM packages p WHERE p.is_active=1 AND (ctx.router IS NULL OR p.mikrotik_router_id IS NULL OR p.mikrotik_router_id=ctx.router)${packageService}
 AND (json_extract(s.v,'$.package_id') IS NULL OR p.id=CAST(json_extract(s.v,'$.package_id') AS INTEGER)) AND (json_extract(s.v,'$.package_name') IS NULL OR trim(p.name)=trim(json_extract(s.v,'$.package_name')) COLLATE NOCASE)
 AND (json_extract(s.v,'$.package_id') IS NOT NULL OR json_extract(s.v,'$.package_name') IS NOT NULL) LIMIT 1) AS pkg FROM src s CROSS JOIN ctx),
 base AS MATERIALIZED (SELECT x.*,CASE WHEN issue!='' THEN issue
 WHEN matches>1 THEN CASE WHEN legacy!='' THEN 'Identifier unavailable' ELSE 'Identifiers match different clients' END
 WHEN legacy!='' AND NOT EXISTS(SELECT 1 FROM legacy_client_codes l WHERE l.client_code=legacy COLLATE NOCASE AND l.customer_id=x.cid) THEN 'Identifier unavailable'
 WHEN matches=1 AND c.id IS NULL THEN 'Identifier unavailable'
 WHEN code='' AND usr='' AND legacy='' AND (
   EXISTS(SELECT 1 FROM customers c WHERE lower(trim(c.name))=lower(trim(json_extract(x.v,'$.name')))
     AND ((head=1 AND router IS NULL) OR ${routerOf}=router))
   OR EXISTS(SELECT 1 FROM src previous WHERE previous.n<x.n AND previous.issue='' AND
     lower(trim(json_extract(previous.v,'$.name')))=lower(trim(json_extract(x.v,'$.name'))))
 ) THEN CASE WHEN duplicate_mode='skip' THEN 'Matching client name' ELSE 'Provide a PPPoE ID or customer code to update a matching name' END
 WHEN matches=1 AND (c.archived_at IS NOT NULL OR NOT ((head=1 AND router IS NULL) OR (r.id IS NOT NULL AND (router IS NULL OR r.id=router) AND (c.branch_id IS NULL OR c.branch_id IS r.branch_id) AND (c.pop_id IS NULL OR c.pop_id IS r.pop_id) AND (head=1 OR ${permittedRouter("r")}) AND NOT EXISTS(SELECT 1 FROM customer_network_devices d WHERE d.customer_id=c.id AND d.status!='retired' AND d.router_id!=r.id)))) THEN 'Identifier unavailable'
 WHEN matches=1 AND ((code!='' AND code!=lower(trim(coalesce(c.client_code,'')))) OR (usr!='' AND usr NOT IN (lower(trim(coalesce(c.username,''))),lower(trim(coalesce(c.pppoe_username,'')))))) THEN 'Conflicting client identifiers'
 WHEN ${service?"1":"0"}=1 AND pkg_count!=1 THEN 'Select a verified package for the discovered service'
 WHEN (json_extract(v,'$.package_name') IS NOT NULL OR json_extract(v,'$.package_id') IS NOT NULL) AND pkg_count!=1 THEN 'Select a unique available package'
 WHEN matches=1 AND (duplicate_mode='skip' OR ${service?"1":"0"}=1) THEN 'Existing client'
 WHEN matches=1 AND may_update=0 THEN 'Customer update permission required'
 WHEN expected_decision='create' AND matches!=0 THEN 'Reviewed client changed; preview again'
 WHEN expected_decision='update' AND (matches!=1 OR cid IS NOT expected_match) THEN 'Reviewed client changed; preview again'
 ELSE '' END AS base_reason FROM resolved x LEFT JOIN customers c ON c.id=x.cid LEFT JOIN erp_mikrotik_routers r ON r.id=${routerOf} AND r.is_active=1),
 classified AS (SELECT x.*,CASE WHEN base_reason!='' THEN base_reason
 WHEN EXISTS(SELECT 1 FROM keys k JOIN keys prior ON prior.k=k.k AND prior.n<k.n JOIN base first ON first.n=prior.n AND first.base_reason='' WHERE k.n=x.n)
 OR EXISTS(SELECT 1 FROM base first WHERE first.n<x.n AND first.base_reason='' AND first.matches=1 AND x.matches=1 AND first.cid=x.cid)
 OR EXISTS(SELECT 1 FROM keys k JOIN client_import_results prior ON prior.tenant_id=x.tenant_id AND prior.job_id=x.job AND prior.row_no<x.n AND prior.decision IN ('create','update','skip') AND (prior.client_code=k.k OR prior.username=k.k) WHERE k.n=x.n)
 OR EXISTS(SELECT 1 FROM client_import_results prior WHERE prior.tenant_id=x.tenant_id AND prior.job_id=x.job AND prior.row_no<x.n AND prior.decision IN ('create','update') AND x.matches=1 AND prior.customer_id=x.cid)
 THEN 'Duplicate identifier in file' ELSE '' END AS reason FROM base x)
 SELECT n,code,usr AS username,CASE WHEN reason IN ('Existing client','Duplicate identifier in file','Matching client name') THEN 'skip' WHEN reason!='' THEN 'review' WHEN matches=1 THEN 'update' ELSE 'create' END AS decision,reason,
 CASE WHEN reason='' THEN cid END AS customer_id,pkg AS package_id,v AS payload FROM classified ORDER BY n`;
  return {
    sql,
    args: [
      job,
      router,
      Number(a.head),
      Number(hasPermission(a.staff, "customers.update")),
      a.tenant,
      JSON.stringify(input),
      a.staff.staffId,
    ],
  };
}
const value = (key: string) => "json_extract(s.payload,'$." + key + "')";
const codeFor =
  "coalesce(" + value("client_code") + ",'IMP-'||s.job_id||'-'||s.row_no)";
const existingFields = {
  zone: "zone",
  name: "name",
  phone: "phone",
  mobile_number: "phone",
  email: "email",
  address: "address",
  monthly_bill: "monthly_bill",
  mikrotik_profile: "profile",
  billing_status: "billing_status",
  expire_date: "expire_date",
  billing_day: "billing_day",
  connection_date: "connection_date",
};
export async function processChunk(a: Access, data: Record<string, unknown>, discoveryService?: "pppoe"|"hotspot") {
  if(discoveryService!==undefined&&!['pppoe','hotspot'].includes(discoveryService))deny(400,'Invalid discovered service.');
  const commit = data.operation === "commit",
    legacy = !data.operation;
  if (!legacy && !["commit", "preview"].includes(String(data.operation)))
    deny(400, "Unknown import operation.");
  if (data.revision !== undefined && data.revision !== a.settings.revision)
    deny(409, "Import settings changed. Reload the file before continuing.");
  const format = String(data.format ?? "csv"),
    router =
      data.router_id == null || data.router_id === ""
        ? null
        : Number(data.router_id);
  if (
    !["csv", "xlsx", "xls", "rsc", "pdf"].includes(format) ||
    (format === "pdf" && !a.settings.pdf_enabled) ||
    (format === "rsc" && !a.wizard)
  )
    deny(403, "File format unavailable.");
  if (commit && (!a.wizard || !hasPermission(a.staff, "customers.create")))
    deny(
      403,
      "Enable the migration wizard and grant customer creation before importing.",
    );
  if (
    router !== null &&
    (!Number.isSafeInteger(router) ||
      router < 1 ||
      !(await importRouters(a)).some((r) => r.id === router))
  )
    deny(403, "Import destination unavailable.");
  if(discoveryService&&(!router||format!=="rsc"))deny(400,"Select a verified router discovery destination.");
  if (!a.head && !router)
    deny(403, "Select an authorized service router for this branch or POP.");
  const rows = data.rows,
    total = Number(data.total ?? (Array.isArray(rows) ? rows.length : 0)),
    offset = Number(data.offset ?? 0),
    job = String(data.job_id ?? "");
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > (legacy ? a.settings.max_bulk_import_rows : chunkSize) ||
    !Number.isSafeInteger(total) ||
    total < 1 ||
    total > a.settings.max_bulk_import_rows ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset + rows.length > total
  )
    deny(400, "Invalid chunk or configured file row limit exceeded.");
  if (
    !legacy &&
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(
      job,
    )
  )
    deny(400, "Invalid import identifier.");
  const input = rows.map((raw, i):InputRow => {
    const { row, issues } = normalizeRow(raw);
    if(discoveryService && row.legacy_client_code)issues.push("Legacy client code is only available for reviewed file import.");
    const source=raw && typeof raw==="object" && !Array.isArray(raw) ? raw as Record<string,unknown> : {};
    const expectedDecision=source.expected_decision, expectedMatch=source.expected_match_ref;
    const hasReview=commit && !discoveryService && (expectedDecision!==undefined || expectedMatch!==undefined || !!row.legacy_client_code);
    const validReview=expectedDecision==="create" && expectedMatch===undefined || expectedDecision==="update" && typeof expectedMatch==="number" && Number.isSafeInteger(expectedMatch) && expectedMatch>0;
    if(hasReview && (!validReview || (row.legacy_client_code && expectedDecision!=="update")))issues.push("Preview the client again before importing.");
    return { n: offset + i + 1, v: row, issue: issues.join(" "), ...(hasReview && validReview?{expectedDecision:expectedDecision as "create"|"update",...(expectedDecision==="update"?{expectedMatch:expectedMatch as number}:{})}:{}) };
  });
  const response = (plans: Plan[]) => ({
    mode: commit ? "import" : "preview_only",
    total: plans.length,
    ready: plans.filter((r) => ["create", "update"].includes(r.decision))
      .length,
    review: plans.filter((r) => r.decision === "review").length,
    rows: plans.map((r, i) => ({
      row: r.n,
      ...input[i].v,
      decision: r.decision,
      ...(!commit && !legacy && r.decision === "update" && Number.isSafeInteger(r.customer_id) && Number(r.customer_id)>0 ? {match_ref:r.customer_id} : {}),
      issues: r.reason ? [r.reason] : [],
    })),
  });
  const plan = planStatementSql(a, input, job, router, discoveryService);
  if (!commit)
    return response(
      (
        await a.db
          .prepare(plan.sql)
          .bind(...plan.args)
          .all<Plan>()
      ).results,
    );
  const { db, tenant, staff, settings } = a,
    body = JSON.stringify([
      staff.staffId,
      total,
      router,
      format,
      settings.revision,
      input,
      ...(discoveryService?[discoveryService]:[]),
    ]);
  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  const saved = async () => {
    const receipt = await db
      .prepare(
        "SELECT ch.digest FROM client_import_chunks ch JOIN client_import_jobs j USING(tenant_id,job_id) WHERE ch.tenant_id=? AND ch.job_id=? AND ch.start_row=? AND j.staff_id=?",
      )
      .bind(tenant, job, offset, staff.staffId)
      .first<string>("digest");
    if (!receipt) return null;
    if (receipt !== digest)
      deny(409, "This chunk was already used for different rows.");
    return response(
      (
        await db
          .prepare(
            "SELECT row_no AS n,decision,reason FROM client_import_results WHERE tenant_id=? AND job_id=? AND row_no BETWEEN ? AND ? ORDER BY row_no",
          )
          .bind(tenant, job, offset + 1, offset + rows.length)
          .all<Plan>()
      ).results,
    );
  };
  const prior = await saved();
  if (prior) return prior;
  const end = offset + rows.length,
    part = "s.tenant_id=? AND s.job_id=? AND s.row_no BETWEEN ? AND ?",
    args = [tenant, job, offset + 1, end];
  const guard = `INSERT OR REPLACE INTO client_import_guard VALUES(?,EXISTS(SELECT 1 FROM client_import_jobs j JOIN client_import_settings cfg USING(tenant_id) WHERE j.tenant_id=? AND j.job_id=? AND j.staff_id=? AND j.total=? AND j.router_id IS ? AND j.format=? AND j.revision=cfg.revision AND j.revision=? AND j.next_offset=?
 AND (j.router_id IS NULL OR EXISTS(SELECT 1 FROM erp_mikrotik_routers active WHERE active.id=j.router_id AND active.is_active=1))
 AND ((?=1 AND NOT EXISTS(SELECT 1 FROM ${scopes} g WHERE g.staff_id=?)) OR EXISTS(SELECT 1 FROM erp_mikrotik_routers r WHERE r.id=j.router_id AND r.is_active=1 AND ${permittedRouter("r")}))))`;
  const statements = [
    db
      .prepare(
        "INSERT OR IGNORE INTO client_import_jobs(tenant_id,job_id,staff_id,total,router_id,format,revision) VALUES(?,?,?,?,?,?,?)",
      )
      .bind(
        tenant,
        job,
        staff.staffId,
        total,
        router,
        format,
        settings.revision,
      ),
    db
      .prepare(guard)
      .bind(
        tenant,
        tenant,
        job,
        staff.staffId,
        total,
        router,
        format,
        settings.revision,
        offset,
        Number(a.head),
        staff.staffId,
        staff.staffId,
      ),
    db
      .prepare("INSERT INTO client_import_chunks VALUES(?,?,?,?)")
      .bind(tenant, job, offset, digest),
  ];
  // Produce the decision and apply it inside one D1 transaction. Re-evaluate live
  // duplicates and scope here, regardless of the client's earlier preview.
  const insertPlan = plan;
  statements.push(
    db
      .prepare(
        "INSERT INTO client_import_results(tenant_id,job_id,row_no,client_code,username,decision,reason,customer_id,payload) SELECT ?,?,n,code,username,decision,reason,customer_id,json_set(payload,'$.resolved_package',package_id) FROM (" +
          insertPlan.sql +
          ")",
      )
      .bind(tenant, job, ...insertPlan.args),
  );
  if(await importBelowBuyRate(db,insertPlan,router)&&!await mayOverridePrice(db,staff))
    deny(409,"A monthly bill in this file is below the POP buy rate. Only the ISP Super Admin can import it.");
  if(discoveryService){
    // A discovery review covers the entire selected set. Re-evaluate it in
    // the same transaction and roll back if any mapping or duplicate changed.
    statements.push(db.prepare(`INSERT OR REPLACE INTO client_import_guard VALUES(?, (SELECT count(*) FROM client_import_results s WHERE ${part} AND s.decision='create')=?)`)
      .bind(tenant,...args,rows.length));
  }
  statements.push(
    db
      .prepare(
        `INSERT INTO customers(name,phone,mobile_number,username,client_code,mikrotik_router_id,package_id,monthly_bill,mikrotik_profile,billing_status,expire_date,billing_day,connection_date,address,email,zone,branch_id,pop_id,pppoe_username${discoveryService?",protocol_type":""})
 SELECT coalesce(${value("name")},${value("username")}),coalesce(${value("phone")},''),${value("phone")},${value("username")},${codeFor},?,${value("resolved_package")},coalesce(${value("monthly_bill")},(SELECT price FROM packages WHERE id=${value("resolved_package")}),0),${value("profile")},coalesce(${value("billing_status")},'pending'),${value("expire_date")},${value("billing_day")},${value("connection_date")},${value("address")},${value("email")},${value("zone")},(SELECT branch_id FROM erp_mikrotik_routers WHERE id=?),(SELECT pop_id FROM erp_mikrotik_routers WHERE id=? AND branch_id IS NOT NULL),${discoveryService==="hotspot"?"NULL":value("username")}${discoveryService?",'"+discoveryService+"'":""} FROM client_import_results s WHERE ${part} AND s.decision='create'`,
      )
      .bind(router, router, router, ...args),
    db
      .prepare(
        "UPDATE customers AS c SET " +
          [
            ...Object.entries(existingFields).map(
              ([col, key]) =>
                col + "=coalesce(" + value(key) + ",c." + col + ")",
            ),
            "package_id=coalesce(" +
              value("resolved_package") +
              ",c.package_id)",
            "updated_at=datetime('now')",
          ].join(",") +
          " FROM client_import_results s WHERE " +
          part +
          " AND s.decision='update' AND c.id=s.customer_id",
      )
      .bind(...args),
    db
      .prepare(
        "UPDATE client_import_results AS s SET customer_id=(SELECT c.id FROM customers c WHERE c.client_code=" +
          codeFor +
          ") WHERE " +
          part +
          " AND decision='create'",
      )
      .bind(...args),
    db
      .prepare(
        "INSERT INTO client_import_metadata(tenant_id,customer_id,zone,speed,balance_due) SELECT s.tenant_id,s.customer_id," +
          [value("zone"), value("speed"), value("balance_due")].join(",") +
          " FROM client_import_results s WHERE " +
          part +
          " AND s.decision IN ('create','update') AND (" +
          [value("zone"), value("speed"), value("balance_due")]
            .map((s) => s + " IS NOT NULL")
            .join(" OR ") +
          ") ON CONFLICT(tenant_id,customer_id) DO UPDATE SET zone=coalesce(excluded.zone,zone),speed=coalesce(excluded.speed,speed),balance_due=coalesce(excluded.balance_due,balance_due)",
      )
      .bind(...args),
    db
      .prepare(
        "UPDATE client_import_results AS s SET payload='{}' WHERE " + part,
      )
      .bind(...args),
    db
      .prepare(
        "UPDATE client_import_jobs SET next_offset=? WHERE tenant_id=? AND job_id=? AND staff_id=?",
      )
      .bind(end, tenant, job, staff.staffId),
    ...a.limit.guard,
  );
  try {
    await db.batch(statements);
  } catch (error) {
    const replay = await saved();
    if (replay) return replay;
    const overLimit = a.limit.reason(error);
    if (overLimit) deny(409, overLimit);
    if(discoveryService&&/client_import_state_changed/i.test(String(error)))deny(409,"Discovery changed. Review all selected accounts again.");
    throw error;
  }
  return (await saved())!;
}
export async function handleImport(request: Request, env: AuthEnv) {
  try {
    if (request.method !== "POST") deny(405, "POST required.");
    if (!isSameOrigin(request)) deny(403, "Invalid origin.");
    if (!request.headers.get("content-type")?.startsWith("application/json"))
      deny(415, "JSON required.");
    const a = await importAccess(env, request);
    const reader = request.body?.getReader();
    if (!reader) deny(400, "Empty request.");
    const decoder = new TextDecoder();
    let body = "",
      size = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > 2_000_000) deny(413, "Chunk is too large.");
        body += decoder.decode(chunk.value, { stream: true });
      }
      body += decoder.decode();
    } finally {
      await reader.cancel().catch(() => {});
    }
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      deny(400, "Invalid JSON.");
    }
    if (!data || typeof data !== "object" || Array.isArray(data))
      deny(400, "Invalid request.");
    if (data.operation === "wizard") {
      if (typeof data.enabled !== "boolean")
        deny(400, "Choose an import wizard setting.");
      await saveFeature(
        env,
        a.staff,
        "migration_wizard",
        data.enabled ? "on" : "off",
      );
      return Response.json({ success: true }, { headers });
    }
    return Response.json(
      data.operation === "settings"
        ? await saveOptions(a, data)
        : await processChunk(a, data),
      { headers },
    );
  } catch (error) {
    return importFailure(error);
  }
}
