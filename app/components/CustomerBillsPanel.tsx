import {displayBdt} from "../lib/display-format";
import { UnifiedSearchBar } from "./UnifiedSearchBar";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router";
import { useUiLanguage } from "../lib/use-ui-language";
import { publishCustomerUpdate, subscribeCustomerUpdates } from "../lib/customer-updates";
import "../styles/customer-bills.css";

type ProfileInvoice = {
  id: number; invoice_number: string; package_id: number | null; package_name?: string | null;
  billing_period?: string | null; amount: number; notes?: string | null; status: string;
  issue_date?: string | null; due_date?: string | null; completed_amount: number;
  completed_discount: number; pending_amount: number; pending_discount: number;
  due: number; reserved_balance: number; edit_snapshot: string;
  can_cancel?: boolean; financial_editable: boolean; edit_restriction?: string | null;
};
type ProfilePackage = { id: number; name: string; price: number; speed_mbps?: number | null; can_update_current?: boolean };
type InvoiceProfile = {
  success: boolean; customer_id: number;
  customer: { id?: number; name?: string; client_code?: string; package_id: number | null; monthly_bill: number; customer_snapshot: string | null; due?: number };
  invoices: ProfileInvoice[]; packages: ProfilePackage[];
  canCreate: boolean; canEdit: boolean; canUpdateCurrentPackage: boolean;
  currentPackageRestriction?: string; message?: string; error?: string; limit?: number;
};
type Editor = { invoice: ProfileInvoice | null; customer: InvoiceProfile["customer"] };
const money = (value: unknown) => displayBdt(value || 0, { maximumFractionDigits: 2 });
const amountOf = (value: unknown) => Math.round(Number(value || 0) * 100) / 100;
const currentMonth = () => { const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka", year: "numeric", month: "2-digit" }).formatToParts(new Date()); return parts.find(item => item.type === "year")!.value + "-" + parts.find(item => item.type === "month")!.value; };
const monthOf = (row: ProfileInvoice) => String(row.billing_period || row.issue_date || "").slice(0, 7);

/** The same issued-bill editor is available in the Profile drawer and full Profile. */
export function CustomerBillsPanel({ customerId, compact = false, from, to, initialQuery = "", initialStatus = "all" }: {
  customerId: number; compact?: boolean; from?: string | null; to?: string | null; initialQuery?: string; initialStatus?: string;
}) {
  const { t, language } = useUiLanguage(), bn = language === "bn";
  const [profile, setProfile] = useState<InvoiceProfile | null>(null), [error, setError] = useState("");
  const [loading, setLoading] = useState(true), [revision, setRevision] = useState(0);
  const [query, setQuery] = useState(initialQuery), [status, setStatus] = useState(initialStatus);
  const [cancelling, setCancelling] = useState<ProfileInvoice | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null), [notice, setNotice] = useState("");
  const [page, setPage] = useState(1), [pageSize, setPageSize] = useState(compact ? 5 : 10);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError("");
    void fetch(`/api/invoices?view=profile&customer_id=${customerId}`, { credentials: "same-origin", cache: "no-store", signal: controller.signal })
      .then(async response => {
        const result = await response.json() as InvoiceProfile;
        if (!response.ok || !result.success || result.customer_id !== customerId || !Array.isArray(result.invoices))
          throw Error(result.message || result.error || (bn ? "বিলের তথ্য পাওয়া যায়নি।" : "Bill details are unavailable."));
        setProfile(result);
      }).catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "Bill details are unavailable."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [customerId, revision]);
  useEffect(() => subscribeCustomerUpdates(update => {
    if (update.customerId === customerId) setRevision(value => value + 1);
  }), [customerId]);
  useEffect(() => { setEditor(null); setCancelling(null); setProfile(null); setNotice(""); setPage(1); }, [customerId]);
  useEffect(() => { setQuery(initialQuery); setStatus(initialStatus); }, [customerId, initialQuery, initialStatus]);
  useEffect(() => setPage(1), [query, status, from, to, pageSize]);
  const rows = (profile?.invoices || []).filter(row => {
    const date = String(row.issue_date || row.billing_period || "").slice(0, 10);
    return (status === "all" || row.status === status) && (!from || date >= from) && (!to || date <= to)
      && (!query.trim() || `${row.invoice_number} ${row.package_name || ""} ${row.notes || ""} ${monthOf(row)}`.toLowerCase().includes(query.trim().toLowerCase()));
  });
  const pages = Math.max(1, Math.ceil(rows.length / pageSize)), currentPage = Math.min(page, pages);
  const visible = rows.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  const ready = profile?.customer_id === customerId;
  return <section className={`customer-bills-panel${compact ? " is-compact" : ""}`} data-menu-key="customer-generated-bills">
    <header className="customer-bills-heading"><div><h2>{bn ? "তৈরি ও সংশোধিত বিল" : "Generated & Updated Bills"}</h2>
      <p>{bn ? "মাসভিত্তিক বিল, প্যাকেজ, টাকা ও মন্তব্য" : "Invoice months, packages, amounts and remarks"}</p></div>
      {ready && profile.canCreate && <button type="button" className="cb-primary" data-menu-key="profile-generate-bill" onClick={() => setEditor({ invoice: null, customer: profile.customer })}>＋ {t("Generate Bill")}</button>}
    </header>
    {notice && <p role="status" className="cb-success">{notice}</p>}
    {error && <div role="alert" className="cb-error">{error}<button type="button" onClick={() => setRevision(value => value + 1)}>{t("Retry")}</button></div>}
    {loading && !ready && <p role="status">{t("Loading…")}</p>}
    {ready && <>
      <div className="cb-totals"><div><small>{bn ? "মোট বিল" : "Total Billed"}</small><strong>{money(rows.reduce((sum, row) => sum + (row.status === "cancelled" ? 0 : amountOf(row.amount)), 0))}</strong></div>
        <div><small>{bn ? "পরিশোধ ও ছাড়" : "Paid & Discounts"}</small><strong>{money(rows.reduce((sum, row) => sum + amountOf(row.completed_amount) + amountOf(row.completed_discount), 0))}</strong></div>
        <div><small>{t("Due")}</small><strong>{money(rows.reduce((sum, row) => sum + amountOf(row.due), 0))}</strong></div></div>
      <div className="cb-toolbar"><UnifiedSearchBar aria-label={bn ? "বিল খুঁজুন" : "Search generated bills"} placeholder={bn ? "বিল নম্বর, মাস, প্যাকেজ, মন্তব্য…" : "Invoice, month, package, remarks…"} value={query} onQuery={value => setQuery(value)} />
        <select aria-label={t("Invoice status")} value={status} onChange={event => setStatus(event.target.value)}><option value="all">{t("All statuses")}</option>
          {[...new Set(profile.invoices.map(row => row.status))].map(value => <option key={value} value={value}>{t(value === "paid" ? "Paid" : value === "partial" ? "Partial" : value === "unpaid" ? "Due" : value)}</option>)}</select>
        <button type="button" aria-label={t("Refresh List")} disabled={loading} onClick={() => setRevision(value => value + 1)}>↻</button></div>
      <table className="cb-table"><thead><tr>{["Invoice", "Billing Month", "Package", "Amount", "Due", "Remarks", "Action"].map(label => <th key={label}>{t(label)}</th>)}</tr></thead>
        <tbody>{visible.map(row => <tr key={row.id} data-invoice-id={row.id}>
          <td data-label={t("Invoice")}><strong>{row.invoice_number}</strong><small>{String(row.issue_date || "").slice(0, 10) || "—"}</small></td>
          <td data-label={t("Billing Month")}>{monthOf(row) || "—"}</td><td data-label={t("Package")}>{row.package_name || "—"}</td>
          <td data-label={t("Amount")}><strong>{money(row.amount)}</strong><small className={`cb-state is-${row.status}`}>{t(row.status === "paid" ? "Paid" : row.status === "partial" ? "Partial" : row.status === "unpaid" ? "Due" : row.status)}</small></td>
          <td data-label={t("Due")}><strong>{money(row.due)}</strong>{amountOf(row.pending_amount) + amountOf(row.pending_discount) > 0 && <small>{bn ? "অনুমোদনের অপেক্ষায়" : "Pending"}: {money(amountOf(row.pending_amount) + amountOf(row.pending_discount))}</small>}</td>
          <td data-label={t("Remarks")}><span className="cb-remarks" title={row.notes || undefined}>{row.notes || "—"}</span></td>
          <td data-label={t("Action")}><div className="cb-invoice-actions">{profile.canEdit && row.status!=="cancelled" && <button type="button" data-menu-key="profile-edit-generated-bill" onClick={() => setEditor({ invoice: { ...row }, customer: { ...profile.customer } })}>{t("Edit")} ↗</button>}
            {row.can_cancel && <button type="button" className="cb-cancel-bill" data-menu-key="profile-cancel-issued-bill"
              aria-label={(bn?"বিল বাতিল":"Cancel bill")+" "+row.invoice_number} onClick={()=>setCancelling({...row})}>{bn?"বাতিল":"Cancel bill"}</button>}
          </div></td>
        </tr>)}{!visible.length && <tr><td colSpan={7}>{bn ? "এই ফিল্টারে কোনো বিল নেই।" : "No bills match these filters."}</td></tr>}</tbody></table>
      <footer className="cb-pagination"><label>{t("Show")} <select aria-label={bn ? "প্রতি পাতায় বিল" : "Bills per page"} value={pageSize} onChange={event => setPageSize(Number(event.target.value))}>{[5, 10, 25, 50].map(value => <option key={value} value={value}>{value}</option>)}</select></label>
        <span>{rows.length ? (currentPage - 1) * pageSize + 1 : 0}–{Math.min(currentPage * pageSize, rows.length)} / {rows.length}</span>
        <button type="button" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)} aria-label={t("Previous")}>‹</button><span>{currentPage} / {pages}</span><button type="button" disabled={currentPage >= pages} onClick={() => setPage(currentPage + 1)} aria-label={t("Next")}>›</button></footer>
      <Link className="cb-history-link" to={`/customers/${customerId}?tab=payments`}>{bn ? "আদায়ের ইতিহাস ও রসিদ" : "Payment History & Receipts"} ↗</Link>
      {cancelling && <CancelBillDialog customerId={customerId} invoice={cancelling} name={profile.customer.name||profile.customer.client_code||""}
        onClose={()=>setCancelling(null)} onSaved={()=>{
          setCancelling(null); setNotice(bn?"বিল বাতিল হয়েছে।":"Bill cancelled."); publishCustomerUpdate(customerId,"invoice");
        }} />}
      {editor && <BillEditor key={`${customerId}:${editor.invoice?.id || "new"}`} customerId={customerId} data={profile} editor={editor} onClose={() => setEditor(null)} onSaved={(message, packageUpdated) => {
        setEditor(null); setNotice(message); publishCustomerUpdate(customerId, packageUpdated ? "package" : "invoice");
      }} />}
    </>}
  </section>;
}

function BillEditor({ customerId, data, editor, onClose, onSaved }: {
  customerId: number; data: InvoiceProfile; editor: Editor; onClose: () => void; onSaved: (message: string, packageUpdated: boolean) => void;
}) {
  const { t, language } = useUiLanguage(), bn = language === "bn", invoice = editor.invoice;
  const [packageId, setPackageId] = useState(String(invoice?.package_id ?? editor.customer.package_id ?? ""));
  const [amount, setAmount] = useState(String(invoice?.amount ?? editor.customer.monthly_bill ?? ""));
  const [period, setPeriod] = useState(invoice ? monthOf(invoice) : currentMonth());
  const [dueDate, setDueDate] = useState(String(invoice?.due_date || "").slice(0, 10));
  const [notes, setNotes] = useState(invoice?.notes || ""), [currentPackage, setCurrentPackage] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [stale, setStale] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null), anchor = useRef<HTMLSpanElement>(null), lock = useRef(false), mounted = useRef(true);
  const editable = !invoice || invoice.financial_editable;
  const allocation = invoice ? amountOf(invoice.completed_amount) + amountOf(invoice.completed_discount) + amountOf(invoice.pending_amount) + amountOf(invoice.pending_discount) : 0;
  const selectedPackage = data.packages.find(item => item.id === Number(packageId));
  const packageChanged = Number(packageId) !== Number(editor.customer.package_id);
  const canChangeCurrent = Boolean(data.canUpdateCurrentPackage && selectedPackage && selectedPackage.can_update_current !== false);
  useEffect(() => {
    mounted.current = true; const focused = document.activeElement as HTMLElement | null; dialog.current?.showModal();
    return () => { mounted.current = false; if (focused?.isConnected) focused.focus({ preventScroll: true }); };
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (lock.current || stale) return;
    const total = Number(amount);
    if (!Number.isFinite(total) || total <= 0 || total > 100_000_000 || amountOf(total) !== total) { setError(bn ? "সঠিক টাকার পরিমাণ দিন।" : "Enter a valid amount with at most two decimal places."); return; }
    if (invoice && editable && Math.round(total * 100) < Math.round(allocation * 100)) { setError(bn ? "পরিশোধ ও অনুমোদনের অপেক্ষায় থাকা টাকার চেয়ে বিল কমানো যাবে না।" : "The bill cannot be lower than approved and pending allocations."); return; }
    if (invoice && !notes.trim()) { setError(bn ? "পরিবর্তনের কারণ Remarks-এ লিখুন।" : "Add the reason for this revision in Remarks."); return; }
    lock.current = true; setBusy(true); setError("");
    const payload = invoice ? { customer_id: customerId, invoice_id: invoice.id, package_id: packageId ? Number(packageId) : null,
      amount: total, notes: notes.trim(), expected_snapshot: invoice.edit_snapshot, update_current_package: currentPackage && packageChanged,
      expected_customer_snapshot: editor.customer.customer_snapshot } : { customer_id: customerId, package_id: packageId ? Number(packageId) : null,
      amount: total, notes: notes.trim(), billing_period: period, due_date: dueDate || null, notify: false };
    try {
      const response = await fetch("/api/invoices", { method: invoice ? "PATCH" : "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const result = await response.json() as Record<string, any>; if (!mounted.current) return;
      if (!response.ok || !result.success) {
        if (response.status === 409 || response.status >= 500) setStale(true);
        throw Error(result.message || result.error || (bn ? "বিল সংরক্ষণ হয়নি।" : "The bill could not be saved."));
      }
      if (result.customer_id !== customerId || (invoice && result.invoice_id !== invoice.id)) throw new TypeError("Unverified bill response");
      const sync = result.current_package_updated ? (bn ? " বর্তমান প্যাকেজ আপডেট হয়েছে; রাউটারের সমন্বয় অবস্থা দেখুন।" : " Current package updated; check the router sync state.") : "";
      onSaved((invoice ? (bn ? "বিল সংশোধন হয়েছে।" : "Bill updated.") : (bn ? "বিল তৈরি হয়েছে।" : "Bill generated.")) + sync, Boolean(result.current_package_updated));
    } catch (error) {
      if (!mounted.current) return;
      const uncertain = error instanceof TypeError || error instanceof SyntaxError;
      if (uncertain) setStale(true);
      setError(!uncertain && error instanceof Error ? error.message : (bn ? "ফলাফল নিশ্চিত হয়নি। বিলের তালিকা রিফ্রেশ করে দেখুন।" : "Save outcome is unknown. Refresh the bill list before retrying."));
    } finally { lock.current = false; if (mounted.current) setBusy(false); }
  }
  return <><span ref={anchor} hidden />{createPortal(<dialog ref={dialog} className="customer-bill-dialog" data-roster-dialog="bill-editor" aria-label={invoice ? "Edit Package & Bill" : "Generate Bill"}
    onCancel={event => { if (busy) event.preventDefault(); else onClose(); }} onClose={() => { if (!busy) onClose(); }}>
    <form onSubmit={submit}>
      <header><div><h2>{invoice ? (bn ? "প্যাকেজ ও বিল সম্পাদনা" : "Edit Package & Bill") : t("Generate Bill")}</h2><p>{data.customer.name || data.customer.client_code} · {invoice?.invoice_number || data.customer.client_code}</p></div><button type="button" aria-label={t("Close")} disabled={busy} onClick={onClose}>×</button></header>
      <div className="cb-editor-body"><div className="cb-editor-grid">
        <label>{t("Billing Month")}<input type="month" value={period} required disabled={Boolean(invoice) || busy || stale} onChange={event => setPeriod(event.target.value)} data-menu-key="profile-bill-month" /></label>
        {!invoice && <label>{t("Due Date")}<input type="date" value={dueDate} disabled={busy || stale} onChange={event => setDueDate(event.target.value)} data-menu-key="profile-bill-due-date" /></label>}
        <label className="cb-wide">{t("Package")}<select value={packageId} disabled={!editable || busy || stale} onChange={event => { setPackageId(event.target.value); setCurrentPackage(false); }} data-menu-key="profile-bill-package">
          <option value="">{bn ? "প্যাকেজ ছাড়া বিল" : "No package"}</option>{data.packages.map(item => <option key={item.id} value={item.id}>{item.name} · {money(item.price)}</option>)}
          {packageId && !selectedPackage && <option value={packageId}>{invoice?.package_name || (bn ? "পুরোনো প্যাকেজ" : "Existing package")}</option>}</select></label>
        <label className="cb-wide">{t("Bill Amount")}<input type="number" min={Math.max(0.01, allocation)} max="100000000" step="0.01" value={amount} required disabled={!editable || busy || stale} onChange={event => setAmount(event.target.value)} data-menu-key="profile-bill-amount" /></label>
      </div>
      {invoice && <div className="cb-allocation"><span>{bn ? "পরিশোধ ও ছাড়" : "Paid & discounts"}<b>{money(amountOf(invoice.completed_amount) + amountOf(invoice.completed_discount))}</b></span><span>{bn ? "অনুমোদনের অপেক্ষায়" : "Pending approval"}<b>{money(amountOf(invoice.pending_amount) + amountOf(invoice.pending_discount))}</b></span><span>{bn ? "সংশোধনের পর বকেয়া" : "Due after revision"}<b>{money(Math.max(0, Number(amount || 0) - amountOf(invoice.completed_amount) - amountOf(invoice.completed_discount)))}</b></span></div>}
      {invoice && !editable && <p className="cb-note">{invoice.edit_restriction || (bn ? "এই পুরোনো বিলের আর্থিক তথ্য সম্পাদনা করা যাচ্ছে না। মন্তব্য পরিবর্তন করা যাবে।" : "Financial fields on this legacy bill are locked. Remarks can be updated.")}</p>}
      {invoice && editable && packageChanged && <div className="cb-current-package"><label><input type="checkbox" checked={currentPackage} disabled={busy || stale || !canChangeCurrent} onChange={event => setCurrentPackage(event.target.checked)} data-menu-key="profile-bill-update-service" />{bn ? "গ্রাহকের বর্তমান প্যাকেজও পরিবর্তন করুন" : "Also update the client's current package"}</label>
        <small>{currentPackage ? (bn ? `পরবর্তী মাসিক চার্জ ${money(selectedPackage?.price)}। রাউটারের সমন্বয় আলাদাভাবে হবে।` : `Future monthly charge: ${money(selectedPackage?.price)}. Router synchronization runs separately.`) : (bn ? "শুধু নির্বাচিত বিলের প্যাকেজ পরিবর্তন হবে।" : "The selected invoice's package will be updated.")}</small>
        {!canChangeCurrent && <Link to={`/customers/${customerId}/edit`}>{bn ? "বর্তমান সার্ভিস পরিবর্তনের ফর্ম খুলুন" : "Open current service settings"} ↗</Link>}</div>}
      <label className="cb-remarks-field">{t("Remarks")}<textarea rows={3} maxLength={1000} required={Boolean(invoice)} value={notes} disabled={busy || stale} onChange={event => setNotes(event.target.value)} placeholder={bn ? "বিল তৈরির বিবরণ বা পরিবর্তনের কারণ…" : "Bill details or reason for this revision…"} data-menu-key="profile-bill-remarks" /></label>
      {error && <p role="alert" className="cb-error">{error}</p>}
      {stale && <p className="cb-note">{bn ? "তালিকা রিফ্রেশ করে সর্বশেষ বিল খুলুন। একই অনুরোধ আবার পাঠানো হয়নি।" : "Refresh the list and reopen the latest bill before retrying."}</p>}
      </div>
      <footer><button type="button" disabled={busy} onClick={onClose}>{t("Cancel")}</button><button type="submit" className="cb-primary" disabled={busy || stale}>{busy ? t("Saving…") : t(invoice ? "Save Changes" : "Generate Bill")}</button></footer>
    </form>
  </dialog>, anchor.current?.closest(".j-shell") || document.querySelector(".j-shell") || document.body)}</>;
}

function CancelBillDialog({customerId, invoice, name, onClose, onSaved}:{
  customerId:number; invoice:ProfileInvoice; name:string; onClose:()=>void; onSaved:()=>void
}) {
  const bn = useUiLanguage().language === "bn";
  const dialog = useRef<HTMLDialogElement>(null), lock = useRef(false);
  const [reason,setReason]=useState(""), [busy,setBusy]=useState(false), [error,setError]=useState("");
  const title = bn ? "তৈরি করা বিল বাতিল করুন" : "Cancel issued bill";
  useEffect(() => {
    const focused = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    return () => { if (focused?.isConnected) focused.focus({preventScroll:true}); };
  },[]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lock.current || !reason.trim()) return;
    lock.current=true; setBusy(true);
    try {
      const response=await fetch("/api/invoices", {method:"DELETE",credentials:"same-origin",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({customer_id:customerId,invoice_id:invoice.id,reason:reason.trim(),expected_snapshot:invoice.edit_snapshot})});
      const data=await response.json() as {success:boolean;customer_id:number;invoice_id:number;status:string;message?:string};
      if (!response.ok && data.message) { setError(data.message); return; }
      if (!response.ok || !data.success || data.status!=="cancelled" || data.customer_id!==customerId || data.invoice_id!==invoice.id)
        throw new Error("Unconfirmed response");
      onSaved();
    } catch {
      setError(bn ? "ফলাফল নিশ্চিত হয়নি। বিলের তালিকা রিফ্রেশ করে দেখুন।" : "Cancellation could not be confirmed. Refresh the bill list to check its status.");
    } finally { setBusy(false); }
  }
  return createPortal(<dialog ref={dialog} className="customer-bill-dialog" aria-label={title} data-roster-dialog="cancel-bill"
    onCancel={event=>{event.preventDefault();if(!busy)onClose();}}>
    <form onSubmit={submit}>
      <header><div><h2>{title}</h2><p>{name} · {invoice.invoice_number}</p></div></header>
      <div className="cb-editor-body">
        <strong>{monthOf(invoice)} · {money(invoice.amount)}</strong>
        <p>{bn ? "বকেয়া থেকে এই বিল বাদ যাবে। বাতিলের রেকর্ড থাকবে এবং একই মাসের বিল আবার তৈরি হবে না।" :
          "This removes the bill from the balance due. Its history stays visible and the same month cannot be issued again."}</p>
        <label className="cb-remarks-field">{bn ? "বাতিলের কারণ" : "Reason for cancellation"}
          <textarea required maxLength={500} rows={3} disabled={busy||!!error} value={reason} onChange={event=>setReason(event.target.value)} />
        </label>
        {error && <p className="cb-error" role="alert">{error}</p>}
      </div>
      <footer><button type="button" disabled={busy} onClick={onClose}>{error ? (bn?"বন্ধ করুন":"Close") : (bn?"বিল রাখুন":"Keep bill")}</button>
        {!error && <button className="cb-confirm-cancel" type="submit" disabled={busy||!reason.trim()}>{busy ? (bn?"অপেক্ষা করুন…":"Saving…") : (bn?"বাতিল নিশ্চিত করুন":"Confirm cancellation")}</button>}
      </footer>
    </form>
  </dialog>,document.querySelector(".j-shell") || document.body);
}
