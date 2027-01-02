import { billingEmailManaged, sendManagedInvoiceEmail, type BillingEmailEnv } from "./billing-email.server";

export interface InvoiceEmailInput {
  to: string;
  customerName: string;
  invoiceNumber: string;
  amount: number;
  dueDate: string | null;
  invoiceUrl: string;
}

type EmailEnv = Env & BillingEmailEnv & {
  RESEND_API_KEY?: string;
  INVOICE_FROM_EMAIL?: string;
  INVOICE_FROM_NAME?: string;
  PUBLIC_APP_URL?: string;
};

const escapeHtml = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, c =>
  ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"} as Record<string,string>)[c]
);

// The name goes into the From header: drop characters that could break or extend it.
const headerSafe = (value: string) => value.replace(/[\r\n"<>,;\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);

/** The tenant's own published name; never another installation's brand. */
async function brandName(env: EmailEnv): Promise<string> {
  try {
    const { published } = await import("./ui-settings.server");
    const name = (await published(env.DB))?.config?.branding?.companyName?.trim();
    if (name) return headerSafe(name);
  } catch { /* Appearance settings unavailable: fall back to the sender binding. */ }
  return headerSafe(env.INVOICE_FROM_NAME || "");
}

type Sender = { apiKey: string; address: string; name: string };
const addressOf = (value: string) => /^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}$/i.test(value) ? value : null;

/** Installation bindings first; otherwise this ISP's own saved email channel
 * (encrypted in its own database), so a hosted ISP never sends as another. */
async function invoiceSender(env: EmailEnv): Promise<Sender | null> {
  const apiKey = env.RESEND_API_KEY?.trim(), address = env.INVOICE_FROM_EMAIL?.trim();
  if (apiKey && address) return { apiKey, address, name: await brandName(env) };
  try {
    const { savedChannels } = await import("./otp-settings.server");
    const own = await savedChannels(env as EmailEnv & { SMS_VAULT_ROOT_KEY?: string });
    const from = own.EMAIL_FROM?.trim() ?? "", key = own.RESEND_API_KEY?.trim() ?? "";
    const named = /^(.*)<([^<>]+)>$/.exec(from);
    const saved = addressOf(named ? named[2].trim() : from);
    if (key && saved) return { apiKey: key, address: saved, name: headerSafe(named?.[1] ?? "") || await brandName(env) };
  } catch { /* Secure storage unavailable: no own channel. */ }
  return null;
}

/** Whether invoice email can be sent for this installation or ISP. */
export async function invoiceEmailReady(env: EmailEnv): Promise<boolean> {
  return billingEmailManaged(env) || !!await invoiceSender(env);
}

function originOf(url: string | undefined): string | null {
  try { const parsed = new URL(String(url || "").trim()); return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.origin : null; }
  catch { return null; }
}

/** Send a transactional invoice email through Resend with the installation's or ISP's own sender. */
export async function sendInvoiceEmail(
  env: EmailEnv,
  input: InvoiceEmailInput
): Promise<{ success: boolean; error?: string }> {
  if (billingEmailManaged(env)) return sendManagedInvoiceEmail(env, input.invoiceNumber, input.to);
  const sender = await invoiceSender(env);
  if (!sender) {
    return { success: false, error: "Email provider not configured (RESEND_API_KEY / INVOICE_FROM_EMAIL or the ISP's own email channel)" };
  }
  const { apiKey, address: fromEmail, name: fromName } = sender;
  const safeName = escapeHtml(input.customerName);
  const safeInvoice = escapeHtml(input.invoiceNumber);
  const safeDue = escapeHtml(input.dueDate || "Please check your invoice");
  const safeUrl = escapeHtml(input.invoiceUrl);
  const safeBrand = escapeHtml(fromName);
  const invoiceOrigin = originOf(input.invoiceUrl);
  const portalUrl = invoiceOrigin ? `${invoiceOrigin}/client/login` : "";
  const amount = new Intl.NumberFormat("en-BD", { style: "currency", currency: "BDT" }).format(input.amount);
  const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#172033;line-height:1.6"><div style="max-width:600px;margin:auto;padding:24px">${safeBrand ? `<h2 style="color:#087e9e">${safeBrand}</h2>` : ""}<p>Dear ${safeName},</p><p>Your internet service invoice has been generated.</p><p><b>Invoice:</b> ${safeInvoice}<br><b>Amount:</b> ${escapeHtml(amount)}<br><b>Due date:</b> ${safeDue}</p><p><a href="${safeUrl}" style="display:inline-block;padding:12px 18px;background:#164e63;color:white;text-decoration:none;border-radius:6px">View / Print Invoice</a></p><p>You can open the invoice link to print or save it as PDF.${portalUrl ? ` For payment, sign in at <a href="${escapeHtml(portalUrl)}">${escapeHtml(portalUrl)}</a>.` : ""}</p><p style="color:#64748b;font-size:12px">This is a private invoice link. Please do not share it.</p></div></body></html>`;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: fromName ? `${fromName} <${fromEmail}>` : fromEmail,
        to: [input.to],
        subject: `${fromName ? fromName + " " : ""}invoice ${input.invoiceNumber}`,
        html,
        text: `Dear ${input.customerName}, invoice ${input.invoiceNumber} for BDT ${input.amount.toFixed(2)} is ready. Due: ${input.dueDate || "Please check invoice"}. View/print: ${input.invoiceUrl}`
      })
    });
    if (!response.ok) {
      const detail = (await response.text()).slice(0, 500);
      return { success: false, error: `Email provider HTTP ${response.status}: ${detail}` };
    }
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Email request failed" };
  }
}

/** Send a monthly billing notice without exposing a bearer invoice token in the queue. */
export async function sendMonthlyBillingEmail(
  env: EmailEnv,
  input: Omit<InvoiceEmailInput, "invoiceUrl">
): Promise<{ success: boolean; error?: string }> {
  if (billingEmailManaged(env)) return { success: false, error: "Managed billing email requires its guarded queue" };
  const sender = await invoiceSender(env);
  if (!sender) return { success: false, error: "Email provider not configured (RESEND_API_KEY / INVOICE_FROM_EMAIL or the ISP's own email channel)" };
  const { apiKey, address: fromEmail, name: fromName } = sender;
  const safeName = escapeHtml(input.customerName);
  const safeInvoice = escapeHtml(input.invoiceNumber);
  const safeDue = escapeHtml(input.dueDate || "Please check your customer portal");
  const amount = new Intl.NumberFormat("en-BD", { style: "currency", currency: "BDT" }).format(input.amount);
  const publicOrigin = originOf(env.PUBLIC_APP_URL);
  const portalUrl = publicOrigin ? `${publicOrigin}/client/login` : "";
  const safeBrand = escapeHtml(fromName);
  const html = `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#172033;line-height:1.6"><div style="max-width:600px;margin:auto;padding:24px">${safeBrand ? `<h2 style="color:#087e9e">${safeBrand}</h2>` : ""}<p>Dear ${safeName},</p><p>Your monthly internet service invoice has been generated.</p><p><b>Invoice:</b> ${safeInvoice}<br><b>Amount:</b> ${escapeHtml(amount)}<br><b>Due date:</b> ${safeDue}</p><p>Sign in to the customer self-care portal to review your billing details and payment options${portalUrl ? `: <a href="${escapeHtml(portalUrl)}">${escapeHtml(portalUrl)}</a>` : "."}</p><p style="color:#64748b;font-size:12px">If this message reached you in error, please contact ${safeBrand || "your internet service provider"}.</p></div></body></html>`;
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: fromName ? `${fromName} <${fromEmail}>` : fromEmail,
        to: [input.to],
        subject: `${fromName ? fromName + " " : ""}monthly invoice ${input.invoiceNumber}`,
        html,
        text: `Dear ${input.customerName}, monthly invoice ${input.invoiceNumber} for BDT ${input.amount.toFixed(2)} has been generated. Due: ${input.dueDate || "Please check your customer portal"}.${portalUrl ? " Sign in: " + portalUrl : ""}`
      })
    });
    if (!response.ok) return { success: false, error: `Email provider HTTP ${response.status}: ${(await response.text()).slice(0, 500)}` };
    return { success: true };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Email request failed" };
  }
}

