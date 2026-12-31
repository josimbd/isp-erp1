import { formatReferencedMonth, readReferencedMonths } from "../lib/payment-referenced-months";
import {requirePrint} from "../lib/ui-settings.server";
import {DocumentNotes} from "../components/DocumentNotes";
import {popBrands} from "../lib/pop-brand.server";
import {printedBrand} from "../lib/invoice-presentation";
import { useUiLanguage } from "../lib/use-ui-language";
import { useLoaderData } from "react-router";
import type { LoaderFunctionArgs } from "react-router";
import { getStaffSession, hasPermission, type AuthEnv } from "../lib/auth.server";
import { paymentReviewAllowed } from "../lib/payment-review-scope.server";

export async function loader({ context, request }: LoaderFunctionArgs) {
  const env = context.cloudflare.env as AuthEnv;
  const session = await getStaffSession(env, request);
  if (!session) throw new Response("Unauthorized", { status: 401 });
  if (!hasPermission(session, "payments.view")) throw new Response("Payment view permission required", { status: 403 });

  await requirePrint(env.DB,session,"receipt");
  const rawId = new URL(request.url).searchParams.get("payment_id");
  const paymentId = Number(rawId);
  if (!rawId || !/^\d+$/.test(rawId) || !Number.isSafeInteger(paymentId) || paymentId < 1)
    throw new Response("Valid payment id required", { status: 400 });

  const payment = await env.DB.prepare(`
    SELECT p.id,p.invoice_id,p.customer_id,p.amount,p.advance_amount,p.discount_amount,p.payment_method,
      p.transaction_id,p.reference,p.payment_date,p.approved_at,
      c.name AS customer_name,c.client_code,c.username,c.phone,c.mobile_number,c.address,
      i.invoice_number,i.amount AS invoice_amount,i.billing_period,
      se.name AS entry_by_name,sr.name AS received_by_name,sa.name AS approved_by_name,
      MAX(0,i.amount-COALESCE((SELECT SUM(px.amount+px.discount_amount) FROM payments px
        WHERE px.invoice_id=i.id AND lower(px.payment_status)='completed'),0)) AS balance_due
    FROM payments p
    JOIN invoices i ON i.id=p.invoice_id AND i.customer_id=p.customer_id AND i.archived_at IS NULL
    JOIN customers c ON c.id=p.customer_id AND c.archived_at IS NULL
    LEFT JOIN staff se ON se.id=p.entry_by
    LEFT JOIN staff sr ON sr.id=p.received_by
    LEFT JOIN staff sa ON sa.id=p.approved_by
    WHERE p.id=? AND lower(p.payment_status)='completed' AND p.approved_at IS NOT NULL
  `).bind(paymentId).first<any>();
  if (!payment) throw new Response("Approved payment receipt not found", { status: 404 });

  if (!await paymentReviewAllowed(env.DB, Number(payment.customer_id), session)) throw new Response("Payment outside assigned Branch / POP", { status: 403 });

  const hasReferencedMonths=(await env.DB.prepare("PRAGMA table_info(payments)").all<{name:string}>()).results.some(column=>column.name==="referenced_months_json");
  const metadata=hasReferencedMonths?await env.DB.prepare(`SELECT referenced_months_json FROM payments
    WHERE id=? AND customer_id=? AND invoice_id=? AND lower(payment_status)='completed' AND approved_at IS NOT NULL`)
    .bind(payment.id,payment.customer_id,payment.invoice_id).first<{referenced_months_json:string|null}>():null;
  const brand=await printedBrand(env.DB,"receipt"),customer=Number(payment.customer_id);
  return Response.json({ payment:{...payment,referenced_months:readReferencedMonths(metadata?.referenced_months_json)},brand:(await popBrands(env.DB,brand,"customer",[customer]))[customer]??brand }, { headers: { "Cache-Control": "no-store" } });
}

const money = (value: unknown) => "৳" + Number(value || 0).toLocaleString("en-BD", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const text = (value: unknown) => value == null || String(value).trim() === "" ? "—" : String(value);

export default function BillingPaymentReceiptPage() {
  const { t,language } = useUiLanguage();
  const { payment,brand } = useLoaderData<typeof loader>() as any;
  return <main className="payment-receipt">
    <style>{`
      .payment-receipt{font-family:Arial,sans-serif;color:#172b3a;background:#f1f5f9;min-height:100vh;padding:20px}
      .receipt-actions,.receipt-sheet{max-width:720px;margin:0 auto}
      .receipt-actions{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:14px}
      .receipt-actions a{color:#24465e;font-size:13px}
      .receipt-actions button{border:0;border-radius:8px;background:#24465e;color:white;font-weight:700;padding:10px 14px;min-height:42px;cursor:pointer}
      .receipt-sheet{background:#fff;border:1px solid #dbe4ec;border-radius:12px;padding:28px;box-shadow:0 4px 16px #0f172a12}
      .receipt-top{display:flex;justify-content:space-between;gap:20px;border-bottom:2px solid #24465e;padding-bottom:15px}
      .receipt-brand{font-size:20px;font-weight:800;color:#147a91}.receipt-muted{color:#64748b;font-size:12px;margin-top:5px}
      .receipt-grid{display:grid;grid-template-columns:1fr 1fr;gap:18px;margin:20px 0}.receipt-grid h2{font-size:16px;margin:6px 0}
      .receipt-line{display:flex;justify-content:space-between;gap:16px;border-bottom:1px solid #e2e8f0;padding:11px 0;font-size:14px}
      .receipt-total{font-size:17px;font-weight:800;border-top:2px solid #24465e;margin-top:8px;padding-top:14px}
      .receipt-stamp{display:inline-block;background:#dcfce7;color:#166534;padding:5px 9px;border-radius:20px;font-size:11px;font-weight:800}
      @media(max-width:600px){.payment-receipt{padding:10px}.receipt-sheet{padding:17px}.receipt-top{display:block}.receipt-grid{grid-template-columns:1fr}}
      @media print{@page{size:A5;margin:10mm}body *{visibility:hidden!important}.payment-receipt,.payment-receipt *{visibility:visible!important}.payment-receipt{position:absolute;inset:0;min-height:0;padding:0;background:#fff}.receipt-actions{display:none!important}.receipt-sheet{max-width:none;border:0;border-radius:0;box-shadow:none;padding:0}}
    `}</style>
    <header className="receipt-actions"><a href="/billing/collections">← {t("Back to collections")}</a><button type="button" onClick={() => window.print()}>{t("Print / Save PDF")}</button></header>
    <article className="receipt-sheet">
      <div className="receipt-top"><div>{brand.showLogo&&<img alt={brand.companyName} src={brand.logo} width="66" height="50" style={{objectFit:"contain"}}/>}<div className="receipt-brand">{brand.companyName}</div>{brand.document?.headerNote[language]&&<p>{brand.document.headerNote[language]}</p>}{brand.address&&<div className="receipt-muted" style={{whiteSpace:"pre-line"}}>{brand.address}</div>}<span className="receipt-stamp">{t("APPROVED PAYMENT")}</span></div>
        <div style={{ textAlign: "right" }}><b>{t("Payment Receipt")}</b><h2>JOS-RCPT-{payment.id}</h2><div className="receipt-muted">{t("Payment Date")}: {text(payment.payment_date)}</div></div></div>
      <div className="receipt-grid"><div><small>{t("Customer")}</small><h2>{text(payment.customer_name)}</h2><div>{text(payment.client_code)}{payment.username ? " · " + payment.username : ""}</div><div>{text(payment.mobile_number || payment.phone)}</div><div className="receipt-muted">{text(payment.address)}</div></div>
        <div><small>{t("Invoice")}</small><h2>{text(payment.invoice_number)}</h2><div>{t("Billing Period")}: {text(payment.billing_period)}</div>
        {payment.referenced_months?.length>0&&<div className="receipt-muted">
          {language==="bn"?"উল্লেখিত মাস (শুধু রসিদের নোট)":"Referenced months (receipt note only)"}:{" "}
          {payment.referenced_months.map((month:string)=>formatReferencedMonth(month,language)).join(", ")}
          <br />{language==="bn"?"এগুলো অন্য ইনভয়েস পরিশোধের প্রমাণ নয়।":"Not separate invoice payments."}
        </div>}<div className="receipt-muted">{t("Payment Method")}: {text(payment.payment_method)}</div><div className="receipt-muted">{t("Transaction / Reference")}: {text(payment.reference || payment.transaction_id)}</div></div></div>
      <div className="receipt-line"><span>{t("Amount Received")}</span><b>{money(payment.amount+payment.advance_amount)}</b></div>
      <div className="receipt-line"><span>{language==="bn"?"বিলে জমা":"Applied to bill"}</span><span>{money(payment.amount)}</span></div>
      <div className="receipt-line"><span>{t("Advance")}</span><span>{money(payment.advance_amount)}</span></div>
      <div className="receipt-line"><span>{t("Discount Applied")}</span><span>{money(payment.discount_amount)}</span></div>
      <div className="receipt-line receipt-total"><span>{t("Invoice Balance Due")}</span><span>{money(payment.balance_due)}</span></div>
      <div className="receipt-grid"><div className="receipt-muted">{t("Received By")}: {text(payment.received_by_name)}</div><div className="receipt-muted">{t("Approved By")}: {text(payment.approved_by_name)}</div></div>
      <p className="receipt-muted">{t("This receipt is available only for an approved and settled payment.")}</p>
      <DocumentNotes brand={brand} lang={language}/>
    </article>
  </main>;
}
