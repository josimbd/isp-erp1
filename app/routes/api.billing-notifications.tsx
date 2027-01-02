import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { getSmsConfig, isSmsModuleEnabled } from "../lib/sms";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { invoiceEmailReady } from "../lib/email";

type OutstandingInvoiceRow = {
  customer_id: number;
  invoice_id: number | null;
  phone: string | null;
  email: string | null;
};

export async function action({ context, request }: ActionFunctionArgs) {
  if (request.method !== "POST") return Response.json({ success: false, error: "Method not allowed." }, { status: 405 });
  if (!isSameOrigin(request)) return Response.json({ success: false, error: "Invalid request origin." }, { status: 403 });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success: false, error: "JSON request body required." }, { status: 415 });
  }

  const env = context.cloudflare.env as Env & AuthEnv & { RESEND_API_KEY?: string; INVOICE_FROM_EMAIL?: string };
  const session = await getStaffSession(env, request);
  if (!session) return Response.json({ success: false, error: "Authentication required." }, { status: 401 });
  if (!hasPermission(session, "billing.create_invoice")) {
    return Response.json({ success: false, error: "Invoice notification permission required." }, { status: 403 });
  }

  let body: unknown;
  try { body = await request.json(); }
  catch { return Response.json({ success: false, error: "Malformed JSON." }, { status: 400 }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ success: false, error: "Invalid request body." }, { status: 400 });
  }

  const input = body as Record<string, unknown>;
  const channel = input.channel;
  if (channel !== "sms" && channel !== "email") {
    return Response.json({ success: false, error: "Channel must be sms or email." }, { status: 400 });
  }
  if (!Array.isArray(input.ids) || input.ids.length < 1 || input.ids.length > 100) {
    return Response.json({ success: false, error: "Select between 1 and 100 clients." }, { status: 400 });
  }
  const ids = input.ids.map(Number);
  if (new Set(ids).size !== ids.length || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
    return Response.json({ success: false, error: "Client IDs must be unique positive integers." }, { status: 400 });
  }

  if (channel === "sms") {
    if (!await isSmsModuleEnabled(env.DB)) return Response.json({ success: false, skipped: true, error: "SMS module is disabled." }, { status: 403 });
    const config = await getSmsConfig(env.DB);
    if (!config?.apiUrl) return Response.json({ success: false, error: "SMS gateway is not configured." }, { status: 503 });
  } else if (!await invoiceEmailReady(env)) {
    return Response.json({ success: false, error: "Email provider is not configured." }, { status: 503 });
  }

  const placeholders = ids.map(() => "?").join(",");
  const admin=session.role==="admin"||session.role==="super_admin";
  const { results } = await env.DB.prepare(
    "SELECT c.id AS customer_id,COALESCE(NULLIF(trim(c.phone),''),NULLIF(trim(c.mobile_number),'')) AS phone,NULLIF(trim(c.email),'') AS email,i.id AS invoice_id " +
    "FROM customers c LEFT JOIN invoices i ON i.id=(" +
      "SELECT oi.id FROM invoices oi WHERE oi.customer_id=c.id AND oi.archived_at IS NULL " +
      "AND oi.status IN ('unpaid','partial','overdue') " +
      "ORDER BY COALESCE(oi.billing_period,substr(oi.issue_date,1,7),'') DESC,oi.id DESC LIMIT 1" +
    ") WHERE c.id IN (" + placeholders + ") AND c.archived_at IS NULL"+(admin?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL)
  ).bind(...ids,...(admin?[]:[session.staffId])).all<OutstandingInvoiceRow>();

  const rows = results || [];
  if (rows.length !== ids.length) {
    return Response.json({ success: false, error: "One or more selected clients are unavailable." }, { status: 404 });
  }

  let noInvoice = 0;
  let noContact = 0;
  const eligible: OutstandingInvoiceRow[] = [];
  for (const row of rows) {
    if (!row.invoice_id) { noInvoice++; continue; }
    const contact = channel === "sms" ? row.phone : row.email;
    if (!contact?.trim()) { noContact++; continue; }
    eligible.push(row);
  }

  let queued = 0;
  let alreadyQueued = 0;
  let alreadySent = 0;
  let failed = 0;
  const statements: D1PreparedStatement[] = [];
  if (eligible.length) {
    const invoiceIds = eligible.map(row => Number(row.invoice_id));
    const invoicePlaceholders = invoiceIds.map(() => "?").join(",");
    const current = await env.DB.prepare(
      "SELECT invoice_id,status FROM invoice_notification_queue WHERE channel=? AND invoice_id IN (" + invoicePlaceholders + ")"
    ).bind(channel, ...invoiceIds).all<{ invoice_id: number; status: string }>();
    const logRows = await env.DB.prepare(
      "SELECT n.invoice_id,n.status FROM invoice_notifications n JOIN (" +
      "SELECT invoice_id,MAX(id) latest_id FROM invoice_notifications WHERE channel=? AND invoice_id IN (" + invoicePlaceholders + ") GROUP BY invoice_id" +
      ") latest ON latest.latest_id=n.id"
    ).bind(channel, ...invoiceIds).all<{ invoice_id: number; status: string }>();
    const statuses = new Map((current.results || []).map(row => [Number(row.invoice_id), row.status]));
    const lastLogStatus = new Map((logRows.results || []).map(row => [Number(row.invoice_id), row.status]));
    for (const row of eligible) {
      const invoiceId = Number(row.invoice_id);
      const status = statuses.get(invoiceId);
      if (!status) {
        if (lastLogStatus.get(invoiceId) === "sent") {
          alreadySent++;
          continue;
        }
        statements.push(env.DB.prepare(
          "INSERT OR IGNORE INTO invoice_notification_queue(invoice_id,channel,status,attempts,next_attempt_at,last_error) SELECT ?,?,'queued',0,datetime('now'),NULL WHERE ?<>'sms' OR EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1')"
        ).bind(invoiceId, channel, channel));
        queued++;
      } else if (status === "not_configured") {
        statements.push(env.DB.prepare(
          "UPDATE invoice_notification_queue SET status='queued',attempts=0,next_attempt_at=datetime('now'),last_error=NULL,updated_at=datetime('now') WHERE invoice_id=? AND channel=? AND status='not_configured' AND (channel<>'sms' OR EXISTS(SELECT 1 FROM settings WHERE key='sms_module_enabled' AND value='1'))"
        ).bind(invoiceId, channel));
        queued++;
      } else if (status === "sent") {
        alreadySent++;
      } else if (status === "queued" || status === "sending") {
        alreadyQueued++;
      } else {
        failed++;
      }
    }
  }

  if (statements.length) {
    const writes=await env.DB.batch(statements);
    queued=writes.reduce((count, write)=>count + Number(write.meta?.changes || 0), 0);
  }
  const summary = channel.toUpperCase() + " notices queued for " + queued + " selected client(s); " +
    alreadyQueued + " already queued, " + alreadySent + " already sent, " + noInvoice + " without an outstanding invoice, " +
    noContact + " missing contact, " + failed + " previously failed.";
  await env.DB.prepare(
    "INSERT INTO customer_bulk_audit (actor_staff_id,actor_name,actor_email,action,summary,target_ids_json,affected_count) VALUES (?,?,?,?,?,?,?)"
  ).bind(session.staffId, session.name, session.email, "billing-notification-" + channel, summary, JSON.stringify(ids), queued).run();

  return Response.json(
    { success: true, message: "Notification request recorded. The background worker will deliver queued notices.", queued, already_queued: alreadyQueued, already_sent: alreadySent, no_invoice: noInvoice, no_contact: noContact, failed },
    { status: 202, headers: { "Cache-Control": "no-store" } }
  );
}
