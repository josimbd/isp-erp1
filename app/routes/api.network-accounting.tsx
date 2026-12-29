import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  let session;
  try {
    session = await getStaffSession(env, request, false, {throwOnError:true});
  } catch {
    return Response.json({success:false,error:"Session verification temporarily unavailable; retry shortly",retryable:true},{status:503,headers:{"Cache-Control":"private, no-store"}});
  }
  if (!session) return Response.json({ success: false, error: "Authentication required" }, { status: 401 });
  if (!(session.role === "admin" || session.role === "super_admin" || hasPermission(session, "btrc.accounting.view"))) return Response.json({ success: false, error: "BTRC accounting view permission required" }, { status: 403 });
  const url = new URL(request.url);
  const view = url.searchParams.get("view") || "sessions";
  const q = (url.searchParams.get("q") || "").trim().slice(0, 100);
  const routerValue = url.searchParams.get("router_id");
  const routerId = routerValue ? Number(routerValue) : null;
  if (routerId !== null && (!Number.isSafeInteger(routerId) || routerId < 1)) return Response.json({ success: false, error: "Invalid router filter." }, { status: 400 });
  const limitValue = url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : 50;
  const pageValue = url.searchParams.has("page") ? Number(url.searchParams.get("page")) : 1;
  if (!Number.isSafeInteger(limitValue) || limitValue < 1 || limitValue > 100 || !Number.isSafeInteger(pageValue) || pageValue < 1 || pageValue > 10000) return Response.json({ success: false, error: "Invalid pagination values." }, { status: 400 });
  const limit = limitValue;
  const page = pageValue;
  const offset = (page - 1) * limit;
  const from = url.searchParams.get("from") || "";
  const to = url.searchParams.get("to") || "";
  const validDate = (value: string) => !value || (Number.isFinite(Date.parse(value)) && /^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(value));
  if (!["sessions", "usage", "flows", "nat", "dns"].includes(view) || !validDate(from) || !validDate(to)) {
    return Response.json({ success: false, error: "Invalid accounting query." }, { status: 400 });
  }

  const routerClause = routerId ? " AND x.router_id=?" : "";
  const isAdmin = session.role === "admin" || session.role === "super_admin";
  const scopeClause = isAdmin ? "" : " AND EXISTS(SELECT 1 FROM network_ingest_routers nr JOIN erp_mikrotik_routers mr ON mr.id=nr.mikrotik_router_id JOIN staff_branch_scopes sc ON sc.branch_id=mr.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=mr.pop_id) WHERE nr.id=x.router_id AND sc.staff_id=?)";
  const dateClause = (column: string) => (from ? " AND " + column + ">=?" : "") + (to ? " AND " + column + "<=?" : "");
  const base: (string | number)[] = [];
  if (routerId) base.push(routerId);
  if (!isAdmin) base.push(session.staffId);
  // Date-only filters are Bangladesh calendar dates; convert local day bounds to UTC.
  const dateBound = (value: string, endOfDay: boolean) => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return new Date(value + (endOfDay ? "T23:59:59.999+06:00" : "T00:00:00+06:00")).toISOString();
    }
    return new Date(value).toISOString();
  };
  const addDates = (params: (string | number)[]) => {
    if (from) params.push(dateBound(from, false));
    if (to) params.push(dateBound(to, true));
  };
  const like = "%" + q + "%";
  let result: any;

  if (view === "sessions") {
    const params = [...base];
    addDates(params);
    const search = q ? " AND (x.pppoe_username LIKE ? OR COALESCE(x.customer_code,c.client_code,'') LIKE ? OR COALESCE(x.remote_ip,'') LIKE ? OR COALESCE(c.name,'') LIKE ?)" : "";
    if (q) params.push(like, like, like, like);
    result = await env.DB.prepare(
      "SELECT x.id,x.router_id,r.name AS router_name,x.customer_id,COALESCE(x.customer_code,c.client_code) AS customer_code,x.pppoe_username,COALESCE(c.name,'Unmatched') AS customer_name,x.session_id,x.caller_id,x.local_ip,x.remote_ip,x.nas_ip,x.started_at,x.ended_at,x.last_seen_at,x.duration_seconds,x.upload_bytes,x.download_bytes,x.terminate_cause,x.status " +
      "FROM network_pppoe_sessions x JOIN network_ingest_routers r ON r.id=x.router_id LEFT JOIN customers c ON c.id=x.customer_id WHERE 1=1" + routerClause + scopeClause + dateClause("x.started_at") + search +
      " ORDER BY x.started_at DESC LIMIT ? OFFSET ?"
    ).bind(...params, limit, offset).all();
  } else if (view === "usage") {
    const period = url.searchParams.get("period") || "hour";
    const formats: Record<string, string> = {
      second: "%Y-%m-%d %H:%M:%S", minute: "%Y-%m-%d %H:%M", hour: "%Y-%m-%d %H",
      day: "%Y-%m-%d", month: "%Y-%m", year: "%Y"
    };
    if (!formats[period]) return Response.json({ success: false, error: "Invalid usage period." }, { status: 400 });
    const params = [...base];
    addDates(params);
    const search = q ? " AND (x.pppoe_username LIKE ? OR COALESCE(x.customer_code,c.client_code,'') LIKE ? OR COALESCE(x.remote_ip,'') LIKE ? OR COALESCE(c.name,'') LIKE ?)" : "";
    if (q) params.push(like, like, like, like);
    result = await env.DB.prepare(
      "SELECT x.router_id,r.name AS router_name,x.customer_id,COALESCE(x.customer_code,c.client_code) AS customer_code,x.pppoe_username,COALESCE(c.name,'Unmatched') AS customer_name,strftime('" + formats[period] + "',datetime(x.sampled_at,'+6 hours')) AS period,SUM(x.upload_bytes_delta) AS upload_bytes,SUM(x.download_bytes_delta) AS download_bytes,AVG(x.upload_bytes_delta*8.0/COALESCE(s.sampling_interval_seconds,60)) AS average_upload_bps,AVG(x.download_bytes_delta*8.0/COALESCE(s.sampling_interval_seconds,60)) AS average_download_bps,MAX(x.upload_bytes_delta*8.0/COALESCE(s.sampling_interval_seconds,60)) AS peak_upload_bps,MAX(x.download_bytes_delta*8.0/COALESCE(s.sampling_interval_seconds,60)) AS peak_download_bps,COUNT(*) AS sample_count,MIN(x.sampled_at) AS first_sample,MAX(x.sampled_at) AS last_sample " +
      "FROM network_pppoe_usage_samples x JOIN network_ingest_routers r ON r.id=x.router_id LEFT JOIN customers c ON c.id=x.customer_id LEFT JOIN btrc_accounting_router_settings s ON s.router_id=x.router_id WHERE 1=1" + routerClause + scopeClause + dateClause("x.sampled_at") + search +
      " GROUP BY x.router_id,x.customer_id,x.pppoe_username,period ORDER BY period DESC LIMIT ? OFFSET ?"
    ).bind(...params, limit, offset).all();
  } else if (view === "flows") {
    const params = [...base];
    addDates(params);
    const search = q ? " AND (x.pppoe_username LIKE ? OR COALESCE(x.customer_code,c.client_code,'') LIKE ? OR x.source_ip LIKE ? OR x.destination_ip LIKE ? OR x.translated_source_ip LIKE ? OR CAST(x.source_port AS TEXT) LIKE ? OR CAST(x.destination_port AS TEXT) LIKE ?)" : "";
    if (q) params.push(like, like, like, like, like, like, like);
    result = await env.DB.prepare(
      "SELECT x.*,r.name AS router_name,COALESCE(c.name,'Unmatched') AS customer_name FROM network_flow_records x JOIN network_ingest_routers r ON r.id=x.router_id LEFT JOIN customers c ON c.id=x.customer_id WHERE 1=1" +
      routerClause + scopeClause + dateClause("x.first_seen_at") + search + " ORDER BY x.first_seen_at DESC LIMIT ? OFFSET ?"
    ).bind(...params, limit, offset).all();
  } else if (view === "dns") {
    const params = [...base];
    addDates(params);
    const search = q ? " AND (x.pppoe_username LIKE ? OR COALESCE(x.customer_code,c.client_code,'') LIKE ? OR x.client_ip LIKE ? OR x.queried_domain LIKE ? OR x.response_ips LIKE ?)" : "";
    if (q) params.push(like, like, like, like, like);
    result = await env.DB.prepare(
      "SELECT x.*,r.name AS router_name,COALESCE(c.name,'Unmatched') AS customer_name FROM network_dns_activity_records x JOIN network_ingest_routers r ON r.id=x.router_id LEFT JOIN customers c ON c.id=x.customer_id WHERE 1=1" +
      routerClause + scopeClause + dateClause("x.queried_at") + search + " ORDER BY x.queried_at DESC LIMIT ? OFFSET ?"
    ).bind(...params, limit, offset).all();
  } else {
    const params = [...base];
    addDates(params);
    const search = q ? " AND (x.pppoe_username LIKE ? OR COALESCE(x.customer_code,c.client_code,'') LIKE ? OR x.private_ip LIKE ? OR x.public_ip LIKE ? OR x.destination_ip LIKE ? OR CAST(x.private_port AS TEXT) LIKE ? OR CAST(x.public_port AS TEXT) LIKE ? OR CAST(x.destination_port AS TEXT) LIKE ?)" : "";
    if (q) params.push(like, like, like, like, like, like, like, like);
    result = await env.DB.prepare(
      "SELECT x.*,r.name AS router_name,COALESCE(c.name,'Unmatched') AS customer_name FROM network_nat_mappings x JOIN network_ingest_routers r ON r.id=x.router_id LEFT JOIN customers c ON c.id=x.customer_id WHERE 1=1" +
      routerClause + scopeClause + dateClause("x.mapping_started_at") + search + " ORDER BY x.mapping_started_at DESC LIMIT ? OFFSET ?"
    ).bind(...params, limit, offset).all();
  }

  // Read-only source flags are returned with the existing branch/POP-scoped router list.
  // These settings do not verify that a router-side sender or external collector is running.
  const routerOptions = await env.DB.prepare(
    "SELECT r.id,r.name,COALESCE(s.accounting_enabled,0) AS accounting_enabled," +
    "COALESCE(s.session_enabled,0) AS session_enabled,COALESCE(s.usage_enabled,0) AS usage_enabled," +
    "COALESCE(s.flow_enabled,0) AS flow_enabled,COALESCE(s.nat_enabled,0) AS nat_enabled," +
    "COALESCE(s.dns_enabled,0) AS dns_enabled FROM network_ingest_routers r " +
    "LEFT JOIN erp_mikrotik_routers mr ON mr.id=r.mikrotik_router_id " +
    "LEFT JOIN btrc_accounting_router_settings s ON s.router_id=r.id " +
    "WHERE (?=1 OR EXISTS(SELECT 1 FROM staff_branch_scopes sc WHERE sc.staff_id=? " +
    "AND sc.branch_id=mr.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=mr.pop_id))) ORDER BY r.name"
  ).bind(isAdmin?1:0,session.staffId).all<{
    id:number;name:string;accounting_enabled:number;session_enabled:number;usage_enabled:number;
    flow_enabled:number;nat_enabled:number;dns_enabled:number
  }>();
  return Response.json(
    { success: true, view, page, limit, can_export: isAdmin || hasPermission(session, "btrc.accounting.export"), filters: { q, router_id: routerId, from, to }, routers: routerOptions.results || [], data: result.results || [] },
    { headers: { "Cache-Control": "no-store" } }
  );
}
