import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import {projectPortal} from "../lib/expired-portal-view.server";
import {dueForPortal,portalPppoeName} from "../lib/billing-portal.server";
import { createTicket } from "../lib/db";
import { type AuthEnv, isSameOrigin } from "../lib/auth.server";
import { getClientSession } from "../lib/client-auth.server";

const noStore = { "Cache-Control": "no-store" };

export async function loader({ request, context }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env & AuthEnv;
  const session = await getClientSession(env, request);
  if (!session) return Response.json({ success: false, error: "Client login required." }, { status: 401, headers: noStore });

  const customer = await env.DB.prepare(`
    SELECT c.id,c.name,c.client_code,${await portalPppoeName(env.DB)} AS pppoe_username,c.status,c.billing_status,c.monthly_bill,
      c.expire_date,p.name AS package_name,p.speed_mbps,p.duration_days,
      CASE WHEN cs.last_checked_at>=datetime('now','-3 minutes') THEN cs.connection_status ELSE 'unknown' END AS connection_status,
      cs.status_source,cs.last_checked_at,cs.offline_since
    FROM customers c
    LEFT JOIN packages p ON p.id=c.package_id
    LEFT JOIN customer_connection_state cs ON cs.customer_id=c.id
    WHERE c.id=? LIMIT 1
  `).bind(session.customerId).first<Record<string, unknown>>();
  if (!customer) return Response.json({ success: false, error: "Customer record not found." }, { status: 404, headers: noStore });

  const [invoices, tickets, usage, sessions] = await Promise.allSettled([
    env.DB.prepare("SELECT id,invoice_number,amount,status,issue_date,due_date,paid_date FROM invoices WHERE customer_id=? ORDER BY issue_date DESC,id DESC LIMIT 12").bind(session.customerId).all(),
    env.DB.prepare("SELECT id,ticket_number,subject,priority,status,created_at,updated_at FROM tickets WHERE customer_id=? ORDER BY created_at DESC,id DESC LIMIT 20").bind(session.customerId).all(),
    env.DB.prepare("SELECT date,download_bytes,upload_bytes,total_bytes,peak_download_mbps,online_hours,ip_address FROM bandwidth_usage WHERE customer_id=? ORDER BY date DESC LIMIT 30").bind(session.customerId).all(),
    env.DB.prepare("SELECT pppoe_username,started_at,ended_at,duration_seconds,download_bytes,upload_bytes,remote_ip,status FROM network_pppoe_sessions WHERE customer_id=? ORDER BY started_at DESC LIMIT 10").bind(session.customerId).all(),
  ]);
  const optionalRows = (result: PromiseSettledResult<D1Result<Record<string, unknown>>>, label: string) => {
    if (result.status === "fulfilled") return result.value.results || [];
    console.error("Mobile client optional data unavailable:", label, result.reason instanceof Error ? result.reason.message : String(result.reason));
    return [];
  };
  const expired=await dueForPortal(env,session.customerId).catch(()=>false);
  const portal=expired?await projectPortal(env,session.customerId,true,true):null;
  return Response.json({
    success: true,billDue:portal,
    customer: {
      name: session.name,
      customerCode: session.clientCode,
      pppoeUsername: customer.pppoe_username,
      packageName: customer.package_name,
      speedMbps: customer.speed_mbps,
      monthlyBill: customer.monthly_bill,
      expiresAt: customer.expire_date,
      serviceStatus: customer.status,
      billingStatus: customer.billing_status,
      liveStatus: customer.connection_status || "unknown",
      liveStatusSource: customer.status_source || "unconfigured",
      statusCheckedAt: customer.last_checked_at,
      offlineSince: customer.offline_since,
    },
    invoices: optionalRows(invoices, "invoices"),
    tickets: optionalRows(tickets, "tickets"),
    usage: optionalRows(usage, "usage"),
    sessions: optionalRows(sessions, "sessions"),
  }, { headers: noStore });
}

export async function action({ request, context }: ActionFunctionArgs) {
  if (request.method !== "POST") return Response.json({ success: false, error: "Method not allowed." }, { status: 405, headers: noStore });
  if (!isSameOrigin(request)) return Response.json({ success: false, error: "Invalid request origin." }, { status: 403, headers: noStore });
  const env = context.cloudflare.env as Env & AuthEnv;
  const session = await getClientSession(env, request);
  if (!session) return Response.json({ success: false, error: "Client login required." }, { status: 401, headers: noStore });
  let input: unknown;
  try { input = await request.json(); } catch { return Response.json({ success: false, error: "Malformed JSON." }, { status: 400, headers: noStore }); }
  if (!input || typeof input !== "object" || Array.isArray(input)) return Response.json({ success: false, error: "Invalid request body." }, { status: 400, headers: noStore });
  const body = input as Record<string, unknown>;
  const subject = typeof body.subject === "string" ? body.subject.trim() : "";
  const description = typeof body.description === "string" ? body.description.trim() : "";
  if (!subject || subject.length > 200 || !description || description.length > 5000) {
    return Response.json({ success: false, error: "Enter a subject and description within the allowed length." }, { status: 400, headers: noStore });
  }
  try {
    const result = await createTicket(env.DB, { customer_id: session.customerId, subject, description, priority: "medium" });
    return Response.json({ success: true, ticketId: Number(result.meta?.last_row_id || 0) }, { status: 201, headers: noStore });
  } catch {
    return Response.json({ success: false, error: "Could not create support ticket." }, { status: 500, headers: noStore });
  }
}
