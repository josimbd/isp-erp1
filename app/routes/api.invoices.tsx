import {recurringDiscountReady} from "../lib/billing-discount";
import {studioWritesFor} from "../lib/ui-fields.server";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { getInvoices } from "../lib/db";
import { sendSms } from "../lib/sms";
import { sendInvoiceEmail } from "../lib/email";
import {captureFields,fieldWrites} from "../lib/ui-fields.server";
import { getStaffSession, hasPermission, isSameOrigin, type AuthEnv } from "../lib/auth.server";
import { STAFF_CUSTOMER_SCOPE_SQL } from "../lib/customer-branch-scope.server";
import { cancelIssuedInvoice, editIssuedInvoice, invoiceCreationGuard, invoiceEditorFailure, invoicePeriod, profileInvoices } from "../lib/invoice-editor.server";

/**
 * Permission-checked invoice list/create API.
 * Payment confirmation remains separate and disabled until provider verification
 * and reconciliation are implemented.
 */
export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as Env & AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session || !hasPermission(session, "billing.view")) return Response.json({ success: false, message: "Billing view permission required" }, { status: session ? 403 : 401 });
  const url = new URL(request.url);
  if (url.searchParams.get("view") === "profile") {
    try { return Response.json(await profileInvoices(env.DB, session, url.searchParams.get("customer_id")), { headers: { "Cache-Control": "no-store" } }); }
    catch (error) { return invoiceEditorFailure(error); }
  }
  const data = await getInvoices(env.DB, session);
  return Response.json(
    { success: true, data },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function action({ context, request }: ActionFunctionArgs) {
  const authorizationStartedAt = Date.now();
  if (request.method !== "POST" && request.method !== "PATCH" && request.method !== "DELETE") {
    return Response.json({ success: false, message: "Method not allowed" }, { status: 405 });
  }
  if (!isSameOrigin(request)) return Response.json({ success: false, message: "Invalid request origin" }, { status: 403 });
  const env = context.cloudflare.env as Env & AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) return Response.json({ success: false, message: "Authentication required" }, { status: 401 });
  const permission = request.method === "DELETE" ? "billing.delete_invoice" : request.method === "PATCH" ? "billing.update_invoice" : "billing.create_invoice";
  if (!hasPermission(session, permission)) return Response.json({ success: false, message: request.method === "DELETE" ? "Invoice cancellation permission required" : request.method === "PATCH" ? "Invoice update permission required" : "Invoice creation permission required" }, { status: 403 });
  if (!(request.headers.get("Content-Type") || "").toLowerCase().includes("application/json")) {
    return Response.json({ success: false, message: "JSON request body required" }, { status: 415 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ success: false, message: "Malformed JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ success: false, message: "Invalid request body" }, { status: 400 });
  }

  const input = body as Record<string, unknown>;
  if (request.method === "DELETE") {
    try { return Response.json(await cancelIssuedInvoice(env.DB, session, input, authorizationStartedAt), { headers: { "Cache-Control": "no-store" } }); }
    catch (error) { return invoiceEditorFailure(error); }
  }
  if (request.method === "PATCH") {
    try { return Response.json(await editIssuedInvoice(env.DB, session, input, authorizationStartedAt), { headers: { "Cache-Control": "no-store" } }); }
    catch (error) { return invoiceEditorFailure(error); }
  }
  const customerId = Number(input.customer_id);
  const amount = Number(input.amount);
  const packageId = input.package_id == null || input.package_id === "" ? null : Number(input.package_id);
  const dueDate = typeof input.due_date === "string" ? input.due_date.trim() : "";
  const notes = typeof input.notes === "string" ? input.notes.trim().slice(0, 1000) : null;
  const billingPeriod = input.billing_period == null ? null : invoicePeriod(input.billing_period);
  if (input.billing_period != null && !billingPeriod) return Response.json({ success: false, message: "Billing month must use YYYY-MM between 2000 and 2100" }, { status: 400 });
  if (input.notify !== undefined && typeof input.notify !== "boolean") return Response.json({ success: false, message: "Notification choice must be true or false" }, { status: 400 });
  const notify = input.notify !== false;

  if (!Number.isSafeInteger(customerId) || customerId <= 0) {
    return Response.json({ success: false, message: "Valid customer is required" }, { status: 400 });
  }
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) {
    return Response.json({ success: false, message: "Invalid invoice amount" }, { status: 400 });
  }
  if (Math.abs(amount * 100 - Math.round(amount * 100)) > 0.00001) return Response.json({ success: false, message: "Invoice amount must use at most two decimal places" }, { status: 400 });
  if (packageId !== null && (!Number.isSafeInteger(packageId) || packageId <= 0)) {
    return Response.json({ success: false, message: "Invalid package" }, { status: 400 });
  }
  if (dueDate && (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate) ||
    !Number.isFinite(Date.parse(`${dueDate}T00:00:00.000Z`)) ||
    new Date(`${dueDate}T00:00:00.000Z`).toISOString().slice(0, 10) !== dueDate)) {
    return Response.json({ success: false, message: "Due date must use YYYY-MM-DD" }, { status: 400 });
  }

  const adminScope = session.role === "admin" || session.role === "super_admin";
  const scopeSql = adminScope ? "" : " AND " + STAFF_CUSTOMER_SCOPE_SQL;
  const scopeArgs = adminScope ? [] : [session.staffId];
  const customer = await env.DB.prepare("SELECT c.id,c.name,c.phone,c.email,c.status,c.archived_at FROM customers c WHERE c.id = ?" + scopeSql)
    .bind(customerId, ...scopeArgs).first<{id:number;name:string;phone:string;email:string|null;status:string;archived_at:string|null}>();
  if (!customer) {
    return Response.json({ success: false, message: "Customer not found" }, { status: 404 });
  }
  // Lifecycle status controls new invoice eligibility. Internet ON/OFF remains independent.
  if (customer.archived_at || String(customer.status || "").trim().toLowerCase() !== "active") {
    return Response.json({ success: false, message: "Inactive or archived customers cannot receive new invoices; reactivate the customer first" }, { status: 409 });
  }
  if (packageId !== null) {
    const pkg = await env.DB.prepare(adminScope ? "SELECT id FROM packages WHERE id = ?" : `
      SELECT p.id FROM packages p JOIN erp_mikrotik_routers r ON r.id=p.mikrotik_router_id AND r.is_active=1
      WHERE p.id=? AND p.is_active=1 AND EXISTS(SELECT 1 FROM staff_branch_scopes sc
        WHERE sc.staff_id=? AND sc.branch_id=r.branch_id AND (sc.pop_id IS NULL OR sc.pop_id=r.pop_id))
    `).bind(packageId, ...scopeArgs).first();
    if (!pkg) return Response.json({ success: false, message: "Package not found" }, { status: 404 });
  }

  let extra,studioWrites;try{studioWrites=await studioWritesFor(env,"billing",session.staffId,input.studio_fields,{sql:"SELECT last_insert_rowid() WHERE changes()=1",args:[]});extra=await captureFields(env.DB,"billing",input.custom_fields);}catch(e){return Response.json({success:false,message:(e as Error).message},{status:400});}
  let createGuard;
  try { createGuard = await invoiceCreationGuard(env.DB, session, authorizationStartedAt, billingPeriod !== null); }
  catch (error) { return invoiceEditorFailure(error); }
  const invoiceNumber = `JBD-${new Date().getFullYear()}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  // Recheck lifecycle inside the transaction to close the preflight race.
  // Invoice and audit commit together; existing invoice/payment history is untouched.
  const auditDetails = JSON.stringify({
    source: "manual", customer_id: customerId, invoice_number: invoiceNumber,
    amount, package_id: packageId, due_date: dueDate || null, billing_period: billingPeriod, notifications_requested: notify
  });
  let result: D1Result;
  const withDiscount=billingPeriod!==null&&await recurringDiscountReady(env.DB);
  let billedAmount=amount;
  try {
    const statements = await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO invoices (invoice_number, customer_id, package_id, amount, status, due_date, notes, billing_period)
        SELECT ?, c.id, ?, ?, 'unpaid', ?, ?, ?
        FROM customers c
        WHERE c.id=? AND c.archived_at IS NULL AND lower(trim(c.status))='active' ${scopeSql} AND ${createGuard.sql}
        ${billingPeriod ? "AND NOT EXISTS(SELECT 1 FROM invoices previous WHERE previous.customer_id=c.id AND COALESCE(previous.billing_period,substr(previous.issue_date,1,7))=?)" : ""}
        ${packageId ? `AND EXISTS(SELECT 1 FROM packages selected LEFT JOIN erp_mikrotik_routers selected_router ON selected_router.id=selected.mikrotik_router_id
          WHERE selected.id=? ${billingPeriod ? "AND selected.is_active=1" : ""} AND (
            EXISTS(SELECT 1 FROM staff WHERE id=? AND role IN ('admin','super_admin')) OR selected.is_active=1 AND selected_router.is_active=1 AND EXISTS(
              SELECT 1 FROM staff_branch_scopes target_scope WHERE target_scope.staff_id=? AND target_scope.branch_id=selected_router.branch_id
                AND (target_scope.pop_id IS NULL OR target_scope.pop_id=selected_router.pop_id))))` : ""}
      `.replace("notes, billing_period)",withDiscount?"notes, billing_period, permanent_discount_pending)":"notes, billing_period)").replace("SELECT ?, c.id, ?, ?, 'unpaid', ?, ?, ?",withDiscount?"SELECT ?, c.id, ?, ?, 'unpaid', ?, ?, ?, 1":"SELECT ?, c.id, ?, ?, 'unpaid', ?, ?, ?")).bind(invoiceNumber, packageId, amount, dueDate || null, notes || null, billingPeriod, customerId, ...scopeArgs, ...createGuard.values, ...(billingPeriod ? [billingPeriod] : []), ...(packageId ? [packageId, session.staffId, session.staffId] : [])),
      ...studioWrites,
      ...fieldWrites(env.DB,"billing",session.staffId,extra),
      env.DB.prepare(`
        INSERT INTO erp_audit_logs(actor_staff_id,action,module,entity_type,entity_id,after_json)
        SELECT ?, 'invoice.manual.create', 'billing', 'invoice', CAST(i.id AS TEXT), json_set(?, '$.amount', i.amount)
        FROM invoices i WHERE i.invoice_number=?
      `).bind(session.staffId, auditDetails, invoiceNumber)
    ]);
    result = statements[0];
    if (Number(result.meta?.changes || 0) !== 1 || Number(statements.at(-1)?.meta?.changes || 0) !== 1) {
      return Response.json({ success: false, message: billingPeriod ? "A bill may already exist for this month, or customer permissions changed. Refresh the issued bills before retrying." : "Customer became inactive, permissions changed, or invoice was not created; refresh and retry" }, { status: 409 });
    }
  } catch (error) {
    if (billingPeriod && /unique constraint failed: invoices\.customer_id, invoices\.billing_period/i.test(String(error)))
      return Response.json({ success: false, message: "A bill already exists for this customer and month. Edit that bill instead of creating a duplicate.", customer_id: customerId }, { status: 409, headers: { "Cache-Control": "no-store" } });
    console.error("Manual invoice transaction failed", error);
    return Response.json({ success: false, message: "Invoice and audit could not be saved; no invoice was issued" }, { status: 503 });
  }
  const invoiceId = Number(result.meta?.last_row_id || 0);
  // The invoice and audit are already committed. A failure issuing the private
  // view token must not report creation as failed or encourage a duplicate retry.
  // Never send an email/SMS with a missing or unpersisted access token.
  let invoiceUrl: string | null = null;
  try {
    if (!Number.isSafeInteger(invoiceId) || invoiceId <= 0) throw new Error("Invoice ID unavailable");
    const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
    const accessToken = Array.from(tokenBytes, b => b.toString(16).padStart(2, "0")).join("");
    const tokenDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(accessToken));
    const tokenHash = Array.from(new Uint8Array(tokenDigest), b => b.toString(16).padStart(2, "0")).join("");
    const updated = await env.DB.prepare("UPDATE invoices SET access_token_hash=?, access_expires_at=datetime('now','+90 days') WHERE id=?")
      .bind(tokenHash, invoiceId).run();
    if (Number(updated.meta?.changes || 0) !== 1) throw new Error("Invoice link was not saved");
    invoiceUrl = new URL("/invoice/view/" + accessToken, request.url).toString();
  } catch {
    console.error("Manual invoice link unavailable after commit", { invoiceId });
  }
  if (!notify) return Response.json({
    success: true, message: "Invoice created", customer_id: customerId, invoice_id: invoiceId,
    invoice_number: invoiceNumber, billing_period: billingPeriod, invoice_url: invoiceUrl, invoice_link_ready: !!invoiceUrl,
    notifications_requested: false, sms_sent: false, email_sent: false, email_status: "not_requested", meta: result.meta
  }, { status: 201, headers: { "Cache-Control": "no-store" } });
  try{const persisted=await env.DB.prepare("SELECT amount FROM invoices WHERE id=? AND customer_id=?").bind(invoiceId,customerId).first<{amount:number}>();if(!persisted)throw Error("Invoice unavailable");billedAmount=Number(persisted.amount);}catch{invoiceUrl=null;}
  let smsBrand = "";
  try { const { published } = await import("../lib/ui-settings.server"); smsBrand = (await published(env.DB))?.config?.branding?.companyName?.trim().slice(0, 40) || ""; }
  catch { smsBrand = ""; }
  const smsMessage = invoiceUrl
    ? `${smsBrand ? smsBrand + ": " : ""}Invoice ${invoiceNumber} for BDT ${billedAmount.toFixed(2)} is generated. Due: ${dueDate || "Please check invoice"}. View/download: ${invoiceUrl}`
    : "";
  // Invoice creation has already committed. Notification/provider failures must
  // not turn the successful creation into a 500 (and prompt duplicate retries).
  const recordNotification = async (channel: string, recipient: string, status: string, detail: string | null) => {
    try {
      await env.DB.prepare("INSERT INTO invoice_notifications(invoice_id,channel,recipient,status,detail) VALUES(?,?,?,?,?)")
        .bind(invoiceId, channel, recipient, status, detail).run();
    } catch {
      console.error("Invoice notification audit persistence failed", { invoiceId, channel });
    }
  };
  let smsResult: {success:boolean;error?:string} = {success:false,error:"Customer phone missing"};
  if (!invoiceUrl) smsResult = {success:false,error:"Invoice link unavailable; SMS not sent"};
  if (customer.phone && invoiceUrl) {
    try { smsResult = await sendSms(env.DB, customer.phone, smsMessage, undefined, {deploymentLiveSetting:(env as Env & {SMS_VAULT_LIVE_ENABLED?:string}).SMS_VAULT_LIVE_ENABLED}); }
    catch { smsResult = {success:false,error:"SMS delivery unavailable"}; }
  }
  await recordNotification("sms", customer.phone || "missing",
    smsResult.success ? "sent" : (smsResult.error === "SMS gateway not configured" ? "not_configured" : "failed"),
    smsResult.error || null);
  let emailResult: {success:boolean;error?:string} = {success:false,error:"Customer email missing"};
  if (!invoiceUrl) emailResult = {success:false,error:"Invoice link unavailable; email not sent"};
  if (customer.email && invoiceUrl) {
    try {
      emailResult = await sendInvoiceEmail(env as Env & { RESEND_API_KEY?: string; INVOICE_FROM_EMAIL?: string; INVOICE_FROM_NAME?: string }, {
        to: customer.email, customerName: customer.name, invoiceNumber, amount:billedAmount,
        dueDate: dueDate || null, invoiceUrl
      });
    } catch { emailResult = {success:false,error:"Email delivery unavailable"}; }
  }
  await recordNotification("email", customer.email || "missing",
    emailResult.success ? "sent" : (emailResult.error?.startsWith("Email provider not configured") ? "not_configured" : "failed"),
    emailResult.error || null);

  return Response.json(
    { success: true, message: "Invoice created", customer_id: customerId, invoice_id: invoiceId, invoice_number: invoiceNumber, billing_period: billingPeriod, notifications_requested: true, invoice_url: invoiceUrl, invoice_link_ready: !!invoiceUrl, sms_sent: smsResult.success, email_sent: emailResult.success, email_status: emailResult.success ? "sent" : (emailResult.error?.startsWith("Email provider not configured") ? "not_configured" : "failed"), meta: result.meta },
    { status: 201, headers: { "Cache-Control": "no-store" } }
  );
}

