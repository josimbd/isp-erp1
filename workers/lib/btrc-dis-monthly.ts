import {confirmedSyntheticExclusionSql,validActivationSql,verifiedNetTariffSql,btrcMonthlyNetSql,btrcMonthlyGrossSql} from "../../app/lib/btrc-client-eligibility";
import type { CollectorTelemetryEnv } from "../../app/lib/collector-telemetry.server";
type BtrcDisStatement = {
  bind(...values: unknown[]): BtrcDisStatement;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<unknown>;
};
type BtrcDisDb = { prepare(sql: string): BtrcDisStatement };

const DIS_HEADERS = [
  "Sl","Month","Year","Client's Username","Client Type","Client Mobile No.",
  "Client Address","Bandwidth Allocation (Mbps)","Allocated IP","Activation Date",
  "Selling Price BDT (Excluding VAT)"
] as const;

function bdMonthWindow(month: string) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("Invalid BTRC report month.");
  const monthNumber = Number(month.slice(5, 7));
  if (monthNumber < 1 || monthNumber > 12) throw new Error("Invalid BTRC report month.");
  const [year, mon] = month.split("-").map(Number);
  const start = new Date(Date.UTC(year, mon - 1, 1) - 6 * 60 * 60 * 1000);
  const end = new Date(Date.UTC(year, mon, 1) - 6 * 60 * 60 * 1000);
  return { start: start.toISOString(), end: end.toISOString() };
}

/**
 * Creates one immutable monthly DIS snapshot from subscribers with at least one
 * recorded PPPoE session overlapping the Bangladesh-local calendar month.
 * Safe to retry: report_month is the idempotency key.
 */
export async function generateMonthlyBtrcDisReport(db: BtrcDisDb, month: string, env?:CollectorTelemetryEnv) {
  const { start, end } = bdMonthWindow(month);
  const local = env?.COLLECTOR_TELEMETRY_MODE
    ? await import("../../app/lib/collector-telemetry.server") : null;
  const exists = await db.prepare("SELECT report_month FROM btrc_dis_monthly_reports WHERE report_month=?")
    .bind(month).all<{ report_month: string }>();
  if (exists.results?.length) return { created: false, reason: "already_exists", month };
  if(local && env && (await local.readBtrcSnapshots(env,month)).some(row=>row.event_id===month))
    return { created:false,reason:"already_exists",month };

  const participants=local&&env?await local.readDisParticipants(env,start,end):null;
  const participationJoin=participants
    ? "JOIN json_each(?) participation ON json_extract(participation.value,'$.customer_id')=c.id"
    : "JOIN network_pppoe_sessions s ON s.customer_id=c.id";
  const sessionCountExpression=participants ? "json_extract(participation.value,'$.session_count')" : "COUNT(s.id)";
  // Preserve original snapshots. For newly generated evidence, require a
  // real activation on/before the selected month's final Bangladesh date;
  // apply only explicit installation-confirmed synthetic designations.
  const nextMonthLocal=new Date(Date.parse(end)+6*60*60*1000).toISOString().slice(0,10);
  const eligibility=validActivationSql+" AND c.connection_date<? AND "+confirmedSyntheticExclusionSql;
  const criteria=participants ? "WHERE "+eligibility : "WHERE s.started_at < ? AND COALESCE(s.ended_at, s.last_seen_at, s.started_at) >= ? AND "+eligibility+" GROUP BY c.id";
  const argumentsForQuery=participants ? [JSON.stringify(participants),nextMonthLocal] : [end,start,nextMonthLocal];
  const monthlyNetSql=await btrcMonthlyNetSql(db);
  const monthlyGrossSql=await btrcMonthlyGrossSql(db);
  const result = await db.prepare(`
    SELECT c.id AS customer_id,
      COALESCE(c.client_type,'') AS client_type,
      COALESCE(c.connection_type,'') AS connection_type,
      COALESCE(c.username,'') AS client_username,
      COALESCE(c.server_name,'') AS bandwidth_distribution_point,
      '' AS connectivity_type,
      c.connection_date AS activation_date,
      p.speed_mbps AS bandwidth_allocation,
      COALESCE((SELECT d.ip_address FROM customer_network_devices d
        WHERE d.customer_id=c.id AND d.status!='retired' AND d.ip_address IS NOT NULL AND d.ip_address!=''
        ORDER BY d.updated_at DESC,d.id DESC LIMIT 1),
        (SELECT a.ip_address FROM ip_address_allocations a
        WHERE a.customer_id=c.id AND a.status='allocated' ORDER BY a.id DESC LIMIT 1),'') AS allocated_ip,
      '' AS division, COALESCE(c.district,'') AS district, COALESCE(c.upazila,'') AS thana,
      COALESCE(c.address,c.present_address,'') AS address,
      COALESCE(c.mobile_number,c.phone,'') AS client_mobile,
      COALESCE(c.email,'') AS client_email,
      ${monthlyNetSql??verifiedNetTariffSql} AS selling_price_bdt_excluding_vat,
      ${monthlyGrossSql??"NULL"} AS verified_gross_price,
      ${sessionCountExpression} AS session_count
    FROM customers c
    ${participationJoin}
    LEFT JOIN packages p ON p.id=c.package_id
    ${criteria}
    ORDER BY c.id
  `).bind(...(monthlyNetSql?[month,month]:[]),...(monthlyGrossSql?[month,month]:[]),...argumentsForQuery).all<Record<string, unknown>>();

  const rows = (result.results || []).map((r) => ({
    client_username: String(r.client_username || ""),
    client_type: String(r.client_type || ""),
    client_mobile: String(r.client_mobile || ""),
    client_address: String(r.address || ""),
    bandwidth_allocation_mbps: r.bandwidth_allocation == null ? "" : Number(r.bandwidth_allocation),
    allocated_ip: String(r.allocated_ip || ""),
    activation_date: r.activation_date == null ? "" : String(r.activation_date).slice(0, 10),
    selling_price_bdt_excluding_vat: r.selling_price_bdt_excluding_vat == null ? "" : Number(r.selling_price_bdt_excluding_vat),
    ...(typeof r.verified_gross_price==="number"&&Number.isFinite(r.verified_gross_price)&&
      typeof r.selling_price_bdt_excluding_vat==="number"&&Number.isFinite(r.selling_price_bdt_excluding_vat)&&
      r.verified_gross_price>=r.selling_price_bdt_excluding_vat?{selling_price_bdt_including_vat:r.verified_gross_price,price_snapshot_source:"certified_invoice_vat_v1"}:{}),
    _session_count: Number(r.session_count || 0)
  }));
  if (!rows.length) return { created: false, reason: "no_session_data", month };
  const sessionCount = rows.reduce((sum, row) => sum + row._session_count, 0);
  const publicRows = rows.map(({ _session_count, ...row }) => row);
  const status = "generated";
  if(local && env){
    try {
      const receipt=await local.storeCollectorSample(env,"btrc","dis-monthly",month,
        {headers:DIS_HEADERS,rows:publicRows,subscriber_count:publicRows.length,session_count:sessionCount,status});
      if(!receipt.meta.changes)return {created:false,reason:"already_exists",month};
    } catch(error) {
      if(error instanceof local.CollectorTelemetryConflict) return {created:false,reason:"already_exists",month};
      throw error;
    }
    return {created:true,month,subscriberCount:publicRows.length,sessionCount,status};
  }
  await db.prepare(`
    INSERT OR IGNORE INTO btrc_dis_monthly_reports
      (report_month,period_start_utc,period_end_utc,subscriber_count,session_count,source,report_json,status)
    VALUES(?,?,?,?,?,?,?,?)
  `).bind(month, start, end, publicRows.length, sessionCount, "network_pppoe_sessions",
    JSON.stringify({ headers: DIS_HEADERS, rows: publicRows }), status).run();
  return { created: true, month, subscriberCount: publicRows.length, sessionCount, status };
}

/** On Bangladesh-local day 1, snapshot the complete preceding calendar month. */
export async function runMonthlyBtrcDisSchedule(db: BtrcDisDb, scheduledAt: Date, env?:CollectorTelemetryEnv) {
  const bd = new Date(scheduledAt.getTime() + 6 * 60 * 60 * 1000);
  if (bd.getUTCDate() !== 1) return null;
  const year = bd.getUTCFullYear();
  const month = bd.getUTCMonth(); // zero-based current month in Bangladesh
  const previous = new Date(Date.UTC(year, month - 1, 1));
  const reportMonth = `${previous.getUTCFullYear()}-${String(previous.getUTCMonth() + 1).padStart(2, "0")}`;
  return generateMonthlyBtrcDisReport(db, reportMonth, env);
}
