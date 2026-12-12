import { requireLicensedAction } from "../lib/commercial-license.server";
import type { ActionFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { generateMonthlyInvoices } from "../lib/monthly-billing.server";
import { dhakaCalendarParts } from "../lib/invoice-generation-calendar";

function validPeriod(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  return year >= 2000 && year <= 2100;
}

function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export async function action({ context, request }: ActionFunctionArgs) {
  const licenseBlock = await requireLicensedAction(context.cloudflare.env,request);
  if (licenseBlock) return licenseBlock;
  if (request.method !== "POST") return Response.json({ success: false, error: "Method not allowed" }, { status: 405 });
  if (!isSameOrigin(request)) return Response.json({ success: false, error: "Invalid request origin" }, { status: 403 });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success: false, error: "JSON request body required" }, { status: 415 });
  }

  let input: unknown;
  try { input = await request.json(); }
  catch { return Response.json({ success: false, error: "Malformed JSON" }, { status: 400 }); }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return Response.json({ success: false, error: "Invalid request body" }, { status: 400 });
  }

  const body = input as Record<string, unknown>;
  if (!validPeriod(body.period)) return Response.json({ success: false, error: "Choose a valid billing month" }, { status: 400 });
  if (!validDate(body.due_date) || body.due_date < `${body.period}-01`) {
    return Response.json({ success: false, error: "Due date must be a valid date on or after the billing month starts" }, { status: 400 });
  }
  if ((body.notify_sms != null && typeof body.notify_sms !== "boolean") ||
      (body.notify_email != null && typeof body.notify_email !== "boolean")) {
    return Response.json({ success: false, error: "Notification options must be true or false" }, { status: 400 });
  }

  const env = context.cloudflare.env as Env;
  const session = await getStaffSession(env as AuthEnv, request);
  if (!session) return Response.json({ success: false, error: "Authentication required" }, { status: 401 });
  if (!hasPermission(session, "billing.create_invoice")) return Response.json({ success: false, error: "Invoice generation permission required" }, { status: 403 });

  try {
    const legacySettings = await env.DB.prepare("SELECT billing_day,due_day,notify_sms,notify_email FROM monthly_billing_settings WHERE id=1")
      .first<{billing_day:number;due_day:number;notify_sms:number;notify_email:number}>();
    let generationMode: "monthly_fixed_date" | "client_billing_date" = "monthly_fixed_date";
    let fixedBillingDay = Number(legacySettings?.billing_day || 1);
    let dueDay = Number(legacySettings?.due_day || 10);
    try {
      const settings = await env.DB.prepare("SELECT generation_mode,fixed_billing_day,invoice_due_day FROM monthly_billing_settings WHERE id=1")
        .first<{generation_mode:string;fixed_billing_day:number;invoice_due_day:number}>();
      if (settings?.generation_mode === "client_billing_date") generationMode = "client_billing_date";
      fixedBillingDay = Number(settings?.fixed_billing_day || fixedBillingDay);
      dueDay = Number(settings?.invoice_due_day || dueDay);
    } catch {
      // Before the additive migration is applied, preserve the legacy fixed-day mode.
    }
    // A manually chosen due date must not precede the actual fixed billing issue
    // date (including the 29–31 month-end clamp). Reject before any D1 writes.
    if (generationMode === "monthly_fixed_date") {
      const [year, month] = body.period.split("-").map(Number);
      const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      const issueDay = Math.min(Math.max(1, Math.trunc(fixedBillingDay)), lastDay);
      const fixedIssueDate = `${body.period}-${String(issueDay).padStart(2, "0")}`;
      if (body.due_date < fixedIssueDate) {
        return Response.json({ success: false, error: "Due date cannot be before the fixed billing issue date" }, { status: 400 });
      }
    }
    const today = dhakaCalendarParts(new Date());
    const result = await generateMonthlyInvoices(env.DB, {
      period: body.period,
      dueDate: body.due_date,
      initiatedBy: session.staffId,
      initiatedByRole: session.role,
      initiatedByName: session.name,
      initiatedByEmail: session.email,
      source: "manual",
      notifySms: body.notify_sms === true,
      notifyEmail: body.notify_email === true,
      generationMode,
      fixedBillingDay,
      dueDay,
      asOfDate: `${today.year}-${String(today.month).padStart(2,"0")}-${String(today.day).padStart(2,"0")}`
    });
    return Response.json({
      success: true,
      message: result.created ? "Monthly invoices generated" : "No eligible customers remained to bill for this month",
      period: result.period,
      created: result.created,
      total_amount: result.totalAmount,
      sms_queued: result.smsQueued,
      email_queued: result.emailQueued
    }, { status: result.created ? 201 : 200, headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ success: false, error: "Monthly bill run failed. No partial run was committed; retry after checking the billing period." }, { status: 500 });
  }
}

