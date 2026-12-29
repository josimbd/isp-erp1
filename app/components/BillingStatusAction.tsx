import {issuedVatTotal} from "../lib/billing-discount";
import {displayBdt} from "../lib/display-format";
import { useEffect, useRef, useState, type CSSProperties, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { useFetcher } from "react-router";
import { createPortal } from "react-dom";
import { useUiLanguage } from "../lib/use-ui-language";
import { ListActionDisclosure, restoreDisclosureFocus } from "./ListColumns";
import { useBillReceiveAppearance } from "./bill-receive-appearance";
import { InvoiceMonthTags } from "./InvoiceMonthTags";
import { ReferencedMonthsField } from "./ReferencedMonthsField";
import "../styles/billing-status-action.css";
import { publishCustomerUpdate } from "../lib/customer-updates";
import { useBeginUiAction } from "./GlobalLoadingProvider";
import { LoadingSubmitButton } from "./LoadingSubmitButton";

export type BillingStatusActionProps = {
  customerId: number;
  customerCode: string;
  customerName: string;
  phone?: string;
  due?: number;
  received?: number;
  expiry?: string;
  period?: string;
  billingStatus?: string | null;
  status: "paid" | "partial" | "unpaid" | "no-invoice";
  allowed: boolean;
  canViewPayments?: boolean;
  compactActions?: boolean;
  collectLabel?: string;
  canEditPayment?: boolean;
  pendingCount?: number;
  receiptPaymentId?: number | null;
  style?: CSSProperties;
  onUpdated?: () => void;
};

const money = (value: number) => displayBdt(value, { maximumFractionDigits: 2 });
const collectionUrl = (customerId: number) => "/billing/collections?customer_id=" + encodeURIComponent(String(customerId));
const ledgerKey = (props: BillingStatusActionProps) => JSON.stringify([props.customerId, props.period || null,
  props.status, props.due ?? null, props.received ?? null, props.receiptPaymentId ?? null, props.pendingCount ?? null]);

type ApprovedReceiptData = { customer_id: number; billing_period: string | null; receipt_payment_id: number | null };
export function ApprovedReceiptLink({ customerId, period }: { customerId: number; period?: string }) {
  const { language } = useUiLanguage();
  const bn = language === "bn";
  const fetcher = useFetcher<ApprovedReceiptData>();
  useEffect(() => {
    void fetcher.load(collectionUrl(customerId) + "&view=approved-receipt" + (period ? "&billing_period=" + encodeURIComponent(period) : ""));
  }, [customerId, period]);
  const data = fetcher.data;
  const ready = fetcher.state === "idle" && data?.customer_id === customerId && data?.billing_period === (period || null);
  if (!ready) return <span className="billing-unavailable" role="status">{bn ? "অনুমোদিত রসিদ খোঁজা হচ্ছে…" : "Checking approved receipt…"}</span>;
  if (!Number.isSafeInteger(data.receipt_payment_id) || Number(data.receipt_payment_id) < 1)
    return <span className="billing-unavailable">{bn ? "অনুমোদিত রসিদ পাওয়া যায়নি" : "Approved receipt unavailable"}</span>;
  return <a href={`/billing/payment-receipt?payment_id=${data.receipt_payment_id}`} target="_blank" rel="noopener noreferrer">
    {period ? (bn ? "রসিদ দেখুন / প্রিন্ট" : "View / Print Receipt") : (bn ? "সর্বশেষ অনুমোদিত রসিদ" : "Latest Approved Receipt")}
  </a>;
}

/** The bill status is the collection action; settlement still belongs to the existing payment API. */
export function BillingStatusAction(props: BillingStatusActionProps) {
  const { t, language } = useUiLanguage();
  const bn = language === "bn";
  const identity = `${props.customerId}:${props.period || "all"}`;
  const currentLedger = ledgerKey(props);
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [receiptOpenFor, setReceiptOpenFor] = useState<string | null>(null);
  const [submittedFor, setSubmittedFor] = useState<string | null>(null);
  // The list shortcut must not invite collection for Free/Personal clients.
  // Leave the existing authorized receipt/history menu available on paid rows.
  const excluded = ["free","personal"].includes(String(props.billingStatus??"").trim().toLowerCase());
  const open = openFor === identity && props.allowed && !excluded;
  const submitted = submittedFor === currentLedger && props.canViewPayments;
  // A local submission notice cannot assert the approval state after the ledger
  // changes, including a partial approval that leaves the status "partial".
  useEffect(() => { setSubmittedFor(null); }, [currentLedger]);
  useEffect(() => { setOpenFor(null); setReceiptOpenFor(null); }, [identity, props.allowed, excluded]);
  useEffect(() => { if (props.status === "paid") setOpenFor(null); }, [props.status]);
  const pending = props.canViewPayments && Number.isSafeInteger(props.pendingCount) && Number(props.pendingCount) > 0;
  const pendingLabel = bn ? `বিল এন্ট্রি হয়েছে · ${props.pendingCount}টি অনুমোদনের অপেক্ষায়` : `Bill entered · ${props.pendingCount} pending approval`;
  const pendingLink = pending && <a className="billing-entry-pending" data-menu-key="pending-bill-entries"
    href={`/billing/collections?period=custom&status=pending&filter_customer_id=${props.customerId}${props.period ? "&month=" + encodeURIComponent(props.period) : ""}`}
    aria-label={`${pendingLabel} · ${props.customerName} · ${bn ? "দৈনিক বিল আদায়" : "Daily Bill Collection"}`} title={pendingLabel}>
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><circle cx="8" cy="8" r="6.5"/><path d="M8 4.5V8l2.5 1.5"/></svg>
    <strong className="pending-count">{props.pendingCount}</strong> <span>{bn ? "পেন্ডিং" : "Pending"}</span>
  </a>;
  if (excluded && props.status !== "paid") return pendingLink || null;
  const amount = typeof props.due === "number" && Number.isFinite(props.due) ? " " + money(Math.max(0, props.due)) : "";
  const label = props.status === "paid" ? "✓ " + t("Paid") : props.status === "partial"
    ? t("Partial") + amount : props.status === "no-invoice" ? (bn ? "ইনভয়েস নেই" : "No invoice") : t("Due") + amount;
  const ledgerUrl = "/billing/collections?period=custom&filter_customer_id=" + props.customerId;
  const hasReceipt = props.canViewPayments && Number.isSafeInteger(props.receiptPaymentId) && Number(props.receiptPaymentId) > 0;
  const actionLabel = props.collectLabel || (props.status === "no-invoice" ? (bn ? "বিল আদায় খুলুন" : "Open Collection")
    : props.status === "partial" ? (bn ? "বাকি টাকা দিন" : "Pay Remaining") : (bn ? "এখন বিল দিন" : "Pay Now"));
  if (!props.allowed && (props.status !== "paid" || !props.canViewPayments)) return <>{pendingLink}{!props.collectLabel&&<span>{label}</span>}</>;
  const buttonStyle = { ...props.style, "--billing-status-custom-background": props.style?.background || props.style?.backgroundColor,
    "--billing-status-custom-color": props.style?.color } as CSSProperties;
  const paidSummaryProps = {className:"billing-status-button paid", style:buttonStyle, "data-menu-key":"billing-status-paid", "aria-label":`${label}: ${props.customerName}`};

  return <div className="billing-status-action" data-menu-key="billing-status">
    {pendingLink}
    {props.status === "paid" ? <ListActionDisclosure key={identity} className="billing-status-menu" panelClassName="billing-status-options"
      summaryProps={paidSummaryProps}
      summary={<><span>{props.compactActions?t("View"):label}</span><span aria-hidden="true">⌄</span></>}
      onToggle={isOpen => setReceiptOpenFor(isOpen ? identity : null)}>
        {props.allowed && !excluded && <button type="button" data-menu-key="collect-payment-advance" onClick={() => setOpenFor(identity)}>{bn ? "বিল / অগ্রিম আদায়" : "Collect Payment / Advance"}</button>}
        {hasReceipt ? <a href={`/billing/payment-receipt?payment_id=${props.receiptPaymentId}`} target="_blank" rel="noopener noreferrer">{bn ? "রসিদ দেখুন / প্রিন্ট" : "View / Print Receipt"}</a>
          : props.canViewPayments && receiptOpenFor === identity ? <ApprovedReceiptLink key={identity} customerId={props.customerId} period={props.period} />
          : <span className="billing-unavailable">{bn ? "অনুমোদিত রসিদ পাওয়া যায়নি" : "Approved receipt unavailable"}</span>}
        {props.canViewPayments && <a href={ledgerUrl}>{bn ? "আদায়ের ইতিহাস" : "Payment History"}</a>}
        {props.canViewPayments && props.canEditPayment && <a href={ledgerUrl}>{bn ? "আদায়ের মন্তব্য সম্পাদনা" : "Edit Payment Notes"}</a>}
    </ListActionDisclosure> : <button type="button" className={`billing-status-button ${props.status}`} style={buttonStyle}
      data-menu-key="receive-bill" disabled={!props.allowed}
      title={props.allowed ? actionLabel : (bn ? "বিল আদায়ের অনুমতি প্রয়োজন" : "Payment collection permission required")}
      aria-label={`${label}: ${props.customerName}${props.allowed ? "; " + actionLabel : ""}`}
      onClick={() => setOpenFor(identity)}><span className="staff-ledger-pay-label" hidden aria-hidden="true">{props.collectLabel||t("Pay Now")}</span><span className="billing-status-label" aria-hidden="true"><span>{props.compactActions?"":props.status === "no-invoice" ? "—" : "▣"}</span>{props.collectLabel|| (props.compactActions?t(props.status==="no-invoice"?"Collect":"Pay Now"):label)}</span>
      {props.allowed && <span className="billing-status-hover" aria-hidden="true">{actionLabel}</span>}</button>}
    {submitted && !pending && <small className="billing-pending-note" role="status">{bn ? "আদায় জমা হয়েছে · অনুমোদনের অবস্থা দেখুন" : "Payment submitted · Check approval"}</small>}
    {open && <QuickCollectDialog key={identity} {...props}
      onClose={() => setOpenFor(null)} onSubmitted={() => { setSubmittedFor(currentLedger); publishCustomerUpdate(props.customerId, "payment"); props.onUpdated?.(); }} />}
  </div>;
}

type Invoice = { id: number; customer_id: number; invoice_number: string; amount: number; received: number; status: string; billing_period?: string | null; vat_amount?:number|null };
const invoiceBalance = (invoice: Invoice) => Math.max(0, Math.round((Number(invoice.amount) - Number(invoice.received || 0)) * 100)) / 100;
type CollectionEntryData = {
  initialCustomer?: { id: number; client_code: string; name: string; phone?: string; expire_date?: string; username?: string; package_name?: string; monthly_bill?: number | null };
  invoices?: Invoice[];
  canCreate?: boolean;
  referencedMonthsAvailable?: boolean;
  canCreateInvoice?: boolean;
  canPrintInvoice?: boolean;
  canAssignReceiver?: boolean;
  entryByName?: string;
  staff?: {id:number;name:string}[];
  entry_period?: string | null;
  entry_request?: string | null;
  canDiscount?: boolean;
  canBackdate?: boolean;
  staffId?: number;
};
type Submission = { receipt_ids?:string[]; receipt_id: string | number; applied?: number; advance?: number; due?: number };

/** Reuses the existing scoped collection loader and audited manual-payment endpoint. */
export function QuickCollectDialog(props: BillingStatusActionProps & { onClose: () => void; onSubmitted: () => void }) {
  const beginLoading=useBeginUiAction();
  const { t, language } = useUiLanguage();
  const bn = language === "bn";
  const appearance=useBillReceiveAppearance();
  const copy=(key:Parameters<typeof appearance.text>[0],fallback:string)=>appearance.text(key)??fallback;
  const fact=(label:string,value:ReactNode)=><div className="quick-collect-fact"><span>{label}</span><div>{value??"—"}</div></div>;
  const fetcher = useFetcher<CollectionEntryData>();
  const dialog = useRef<HTMLDialogElement>(null);
  const [portalHost,setPortalHost]=useState<HTMLElement|null>(null);
  const noteInput = useRef<HTMLTextAreaElement>(null);
  const initialized = useRef<string | null>(null);
  const nextRequest = useRef(0);
  const [monthRequest, setMonthRequest] = useState({period: props.period || null, token: null as string | null});
  const posting = useRef(false);
  const submissionKey = useRef<{body:string;id:string}|null>(null);
  const mounted = useRef(true);
  const [invoiceId, setInvoiceId] = useState("");
  const [monthIds,setMonthIds]=useState<number[]>([]);
  const [amount, setAmount] = useState("");
  const [discount, setDiscount] = useState("");
  const [method, setMethod] = useState("cash");
  const [reference, setReference] = useState("");
  const [cashReceipt,setCashReceipt] = useState("");
  const [payer,setPayer] = useState<string|null>(null);
  const [notes, setNotes] = useState("");
  const [referencedMonths,setReferencedMonths]=useState<string[]>([]);
  const [previewNextDate,setPreviewNextDate]=useState(false);
  const [assignedReceiver, setAssignedReceiver] = useState("");
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dhaka" }).format(new Date());
  const [paymentDate, setPaymentDate] = useState(today);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState(false);
  const [submission, setSubmission] = useState<Submission | null>(null);
  const [showReceipt, setShowReceipt] = useState(false);
  const data = fetcher.data;
  const matchedCustomer = Number(data?.initialCustomer?.id) === props.customerId ? data?.initialCustomer : undefined;
  const ready = fetcher.state === "idle" && Boolean(matchedCustomer) &&
    data?.entry_period === monthRequest.period && data?.entry_request === monthRequest.token;
  const candidateInvoices = ready ? (data?.invoices || []).filter(invoice => Number(invoice.customer_id) === props.customerId && invoice.status !== "cancelled" &&
    typeof invoice.billing_period === "string" && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(invoice.billing_period) && (!monthRequest.period || invoice.billing_period === monthRequest.period)) : [];
  const preferredInvoice = candidateInvoices.find(item => invoiceBalance(item) > 0) || candidateInvoices[0];
  const billMonth = monthRequest.period || preferredInvoice?.billing_period || "";
  const invoices = candidateInvoices.filter(invoice => invoice.billing_period === billMonth);
  const loadMonthUrl = (period: string | null) => collectionUrl(props.customerId) + (period ? "&billing_period=" + encodeURIComponent(period) : "");
  const currentStaffId = data?.staffId ? String(data.staffId) : "";
  const scopedReceivers = (data?.staff || []).filter(member => Number.isSafeInteger(member.id) && member.id > 0 && String(member.id) !== currentStaffId);
  const receiver = data?.canAssignReceiver && scopedReceivers.some(member => String(member.id) === assignedReceiver) ? assignedReceiver : currentStaffId;
  const referencedMonthsUnavailable=referencedMonths.length>0&&!data?.referencedMonthsAvailable;
  const selected = candidateInvoices.find(invoice => String(invoice.id) === invoiceId);
  const multiInvoices=candidateInvoices.filter(i=>monthIds.includes(Number(i.id)));
  const multi=multiInvoices.length>1;
  // Use the same authorized invoice selection for every displayed amount.
  // Prior-month balances are a subset of the outstanding total, not a fee.
  const selectedInvoices = multi ? multiInvoices : selected ? [selected] : [];
  const invoiceDue = selectedInvoices.reduce((sum,i)=>sum+Math.round(invoiceBalance(i)*100),0)/100;
  const previousDueCents = selectedInvoices.filter(i=>typeof i.billing_period==="string"&&i.billing_period<today.slice(0,7))
    .reduce((sum,i)=>sum+Math.round(invoiceBalance(i)*100),0);
  const monthChoices=candidateInvoices.filter(i=>invoiceBalance(i)>0||i.id===selected?.id).map(i=>({id:Number(i.id),period:i.billing_period!,label:new Date(i.billing_period+"-01T12:00:00Z").toLocaleDateString(bn?"bn-BD":"en-GB",{month:"long",year:"numeric",timeZone:"UTC"})+(candidateInvoices.filter(x=>x.billing_period===i.billing_period).length>1?" · "+i.invoice_number:""),due:invoiceBalance(i)}));
  const changeMonths=(ids:number[])=>{
    const chosen=candidateInvoices.filter(i=>ids.includes(Number(i.id)));
    if(chosen.length!==ids.length)return;
    setMonthIds(ids);setInvoiceId(chosen[0]?String(chosen[0].id):"");setDiscount("");setReferencedMonths([]);setPreviewNextDate(false);setError("");
    if(chosen.length>1)setMethod("cash");
    setAmount(chosen.length?(chosen.reduce((sum,i)=>sum+Math.round(invoiceBalance(i)*100),0)/100).toFixed(2):"");
  };
  const requestedCash = Number(amount), requestedDiscount = data?.canDiscount ? Number(discount || 0) : 0;
  const cashCents = Math.round(requestedCash * 100), discountCents = Math.round(requestedDiscount * 100), dueCents = Math.round(invoiceDue * 100);
  const showAllocation = Boolean(selected) && Number.isFinite(requestedCash) && requestedCash > 0 && requestedCash <= 100000000 &&
    Number.isFinite(requestedDiscount) && requestedDiscount >= 0 && requestedDiscount <= invoiceDue &&
    Math.abs(requestedCash * 100 - cashCents) < 0.00001 && Math.abs(requestedDiscount * 100 - discountCents) < 0.00001;
  const payableCents = selected && Number.isSafeInteger(discountCents) && requestedDiscount>=0 && requestedDiscount<=invoiceDue
    ? dueCents-discountCents : null;
  const selectedVat=issuedVatTotal(selectedInvoices);
  const issuedCents = selectedInvoices.reduce((sum,i)=>sum+Math.round(Number(i.amount)*100),0);
  const remarkRequired = showAllocation && (cashCents !== issuedCents || discountCents > 0);
  const remarkHint = `quick-collect-remark-hint-${props.customerId}`;
  const appliedCents = showAllocation ? Math.min(cashCents, Math.max(0, dueCents - discountCents)) : 0;

  // Route tables and form rules must not apply to the dialog; keep the ERP theme ancestor.
  useEffect(() => { setPortalHost(document.querySelector<HTMLElement>(".j-shell") ?? document.body); }, []);
  useEffect(() => {
    if (!portalHost) return;
    mounted.current = true;
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    void fetcher.load(loadMonthUrl(props.period || null));
    return () => { mounted.current = false; restoreDisclosureFocus(previous); };
  }, [portalHost, props.customerId, props.period]);
  useEffect(() => {
    if (!ready) return;
    const key = monthRequest.token || "initial";
    if (initialized.current === key) return;
    initialized.current = key;
    const invoice = invoices.length === 1 ? invoices[0] : undefined;
    if (invoice) { setInvoiceId(String(invoice.id)); setMonthIds([Number(invoice.id)]); setAmount(invoiceBalance(invoice) > 0 ? invoiceBalance(invoice).toFixed(2) : ""); }
  }, [ready, data, monthRequest.token]);
  const chooseMonth = (period: string) => {
    if (posting.current || uncertain || submission || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(period) || period === billMonth) return;
    const token = String(++nextRequest.current);
    setMonthRequest({period,token}); setPreviewNextDate(false); setReferencedMonths([]); setMonthIds([]); setInvoiceId(""); setAmount(""); setDiscount(""); setShowReceipt(false); setError("");
    void fetcher.load(loadMonthUrl(period) + "&collection_request=" + token);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (posting.current || uncertain || submission || !props.allowed || !data?.canCreate || !ready || !matchedCustomer || !selected) return;
    if (referencedMonthsUnavailable) return;
    if(multi&&(method!=="cash"||Number(discount||0)!==0||Math.round(Number(amount)*100)!==dueCents)){setError("Multi-month collection requires cash for the full selected balance, without discounts.");return;}
    const cash = Number(amount), reduction = data.canDiscount ? Number(discount || 0) : 0;
    if (!Number.isFinite(cash) || cash <= 0 || cash > 100000000 || !Number.isFinite(reduction) || reduction < 0 || reduction > invoiceDue) {
      setError(bn ? "আদায় ও ছাড়ের পরিমাণ যাচাই করুন।" : "Check the payment amount and discount."); return;
    }
    if (Math.abs(cash * 100 - Math.round(cash * 100)) > 0.00001 || Math.abs(reduction * 100 - Math.round(reduction * 100)) > 0.00001) {
      setError(bn ? "সর্বোচ্চ দুই ঘর দশমিক ব্যবহার করুন।" : "Use at most two decimal places."); return;
    }
    const externalReference=(method==="cash" ? cashReceipt : reference).trim();
    if (externalReference && !/^[A-Za-z0-9._/-]{3,100}$/.test(externalReference)) {
      setError(bn ? "রেফারেন্সে ৩–১০০টি ইংরেজি অক্ষর, সংখ্যা অথবা . _ / - ব্যবহার করুন।" : "Reference must contain 3–100 letters, numbers or . _ / -."); return;
    }
    if (remarkRequired && !notes.trim()) {
      setError(bn ? "বিলের মূল পরিমাণের চেয়ে কম/বেশি আদায় বা ছাড়ের জন্য মন্তব্য দিন।" : "Enter a remark for a different amount or a discount.");
      noteInput.current?.focus();
      return;
    }
    posting.current = true;
    const endLoading=beginLoading();
    setSaving(true); setError("");
    try {
      const body = JSON.stringify({ ...(multi?{intent:"collect_months",invoice_allocations:multiInvoices.map(i=>({invoice_id:Number(i.id),expected_remaining_paisa:Math.round(invoiceBalance(i)*100)}))}:{}), ...(referencedMonths.length?{referenced_months:referencedMonths}:{}), linked_customer_id: props.customerId, invoice_id: Number(selected.id),
          customer_code: matchedCustomer.client_code, payer_name: payer?.trim() || matchedCustomer.name, payer_phone: matchedCustomer.phone || props.phone || "",
          collection_entry_context: "web_row_receive_bill", expected_remaining_paisa: dueCents, amount: cash, discount_amount: reduction, payment_method: method, reference: externalReference, notes: notes.trim(),
          payment_date: paymentDate, received_by: receiver ? Number(receiver) : null });
      if(submissionKey.current?.body!==body)submissionKey.current={body,id:crypto.randomUUID()};
      const response = await fetch("/api/payments", {
        method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json","Idempotency-Key":submissionKey.current.id},body
      });
      const result = await response.json() as Submission & { success?: boolean; error?: string; unmatched?: boolean };
      if (!mounted.current) return;
      if (!response.ok || !result.success || !result.receipt_id || result.unmatched) {
        // A server error can occur after a write. Do not blindly resubmit an uncertain financial request.
        if (response.status >= 500 || result.unmatched || (response.ok && !result.receipt_id)) setUncertain(true);
        setError(result.error ? t(result.error) : (bn ? "আদায়ের ফল নিশ্চিত করা যায়নি। আদায়ের ইতিহাস দেখুন।" : "Payment outcome could not be confirmed. Check payment history."));
        return;
      }
      setSubmission(result);
      props.onSubmitted();
    } catch {
      if (!mounted.current) return;
      setUncertain(true);
      setError(bn ? "আদায় নিশ্চিত করা যায়নি। আবার জমা দেওয়ার আগে আদায়ের ইতিহাস দেখুন।" : "Could not confirm the payment. Check payment history before submitting again.");
    } finally {
      endLoading();
      posting.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  if (!portalHost) return null;
  return createPortal(<dialog ref={dialog} style={appearance.style} className="quick-collect-dialog" aria-labelledby={`quick-collect-title-${props.customerId}`}
    onCancel={event => { if (posting.current) event.preventDefault(); else props.onClose(); }}
    onClose={() => { if (!posting.current) props.onClose(); }}>
    <div className="quick-collect-content" data-menu-key="quick-collect">
      <header><div><small>{copy("subtitle","")}</small><h2 id={`quick-collect-title-${props.customerId}`}>{copy("title",bn?"বিল গ্রহণ":"Bill Receive")}</h2></div>
        <button type="button" className="quick-collect-close" disabled={saving} aria-label={t("Close")} onClick={props.onClose}>×</button></header>
      {!submission && matchedCustomer && ready && props.canViewPayments && props.status === "paid" && billMonth && <details className="quick-collect-history">
        <summary>{bn ? "রসিদ ও আদায়ের ইতিহাস" : "Receipt and payment history"}</summary>
        <a href={"/billing/collections?period=custom&filter_customer_id=" + props.customerId}>{bn ? "আদায়ের ইতিহাস" : "Payment History"}</a>
        {props.period === billMonth && Number.isSafeInteger(props.receiptPaymentId) && Number(props.receiptPaymentId) > 0
          ? <a href={`/billing/payment-receipt?payment_id=${props.receiptPaymentId}`} target="_blank" rel="noopener noreferrer">{bn ? "রসিদ দেখুন / প্রিন্ট" : "View / Print Receipt"}</a>
          : showReceipt ? <ApprovedReceiptLink key={billMonth} customerId={props.customerId} period={billMonth} /> : <button type="button" onClick={() => setShowReceipt(true)}>{bn ? "অনুমোদিত রসিদ খুঁজুন" : "Find approved receipt"}</button>}
      </details>}
      {submission ? <section className="quick-collect-result" role="status">
        <h3>{bn ? "আদায় জমা হয়েছে" : "Payment submitted"}</h3>
        <p>{bn ? "অনুমোদনের জন্য জমা হয়েছে। বর্তমান অবস্থা আদায়ের ইতিহাসে দেখুন।" : "Submitted for approval. Check payment history for current status."}</p>
        <dl><div><dt>{t("Reference")}</dt><dd>{submission.receipt_ids?.length?submission.receipt_ids.join(", "):submission.receipt_id}</dd></div>
          {submission.applied !== undefined && <div><dt>{bn ? "বিলে জমা দেওয়া পরিমাণ" : "Submitted toward invoice"}</dt><dd>{money(submission.applied)}</dd></div>}
          {Number(submission.advance || 0) > 0 && <div><dt>{t("Advance")}</dt><dd>{money(Number(submission.advance))}</dd></div>}</dl>
        <div className="quick-collect-footer"><a href={"/billing/collections?period=custom&filter_customer_id=" + props.customerId + (submission.receipt_ids?.length?"":"&q=" + encodeURIComponent(String(submission.receipt_id)))}>{bn ? "আদায়ের তথ্য দেখুন" : "View Payment Entry"}</a>
          <button type="button" onClick={props.onClose}>{t("Done")}</button></div>
      </section> : <>
        {(!ready||!data?.canCreate||!invoices.length)&&<label className="quick-collect-month">{bn?"ইনভয়েসের মাস":"Invoice Month"}
          <input type="month" data-collection-invoice-month="" value={billMonth} disabled={saving || uncertain} onChange={event => chooseMonth(event.target.value)} />
        </label>}
        {!ready && <p role="status">{bn ? "ইনভয়েসের তথ্য আসছে…" : "Loading invoice details…"}</p>}
        {ready && (!props.allowed || !data?.canCreate) && <p role="alert">{bn ? "বিল আদায়ের অনুমতি প্রয়োজন।" : "Payment collection permission required."}</p>}
        {ready&&(!data?.canCreate||!invoices.length)&&<p><strong>{props.customerName}</strong> · {copy("clientCode",bn?"ক্লায়েন্ট কোড":"Client Code")}: {props.customerCode||"—"}</p>}
        {ready && invoices.length === 0 && <section className="quick-collect-empty" role="status">
          <p>{billMonth ? (bn ? "এই মাসে আদায়যোগ্য ইনভয়েস নেই। অন্য মাস বেছে নিন।" : "No eligible invoice for the selected month. Choose another month.") : (bn ? "এই গ্রাহকের আদায়ের জন্য কোনো ইনভয়েস নেই। আদায় জমা দেওয়ার আগে একটি বিল তৈরি করুন।" : "No existing invoice is available for this customer. Create a bill before submitting a collection.")}</p>
          {(props.status === "no-invoice" || !billMonth) && (data?.canCreateInvoice ? <a data-menu-key="create-customer-bill" href={"/billing?customer_id=" + encodeURIComponent(String(props.customerId))}>{bn ? "বিল তৈরি করুন" : "Create Bill"}</a>
            : <small>{bn ? "বিল তৈরি করতে ইনভয়েস তৈরির অনুমতি প্রয়োজন।" : "Invoice creation permission is required to create a bill."}</small>)}
        </section>}
        {ready && props.allowed && data?.canCreate && invoices.length > 0 && <form onSubmit={submit}>
          <fieldset disabled={saving || uncertain}>
            {!monthRequest.period?<><input type="hidden" data-collection-invoice="" value={invoiceId}/><InvoiceMonthTags choices={monthChoices} selected={monthIds} onChange={changeMonths} bn={bn}/></>:invoices.length === 1 ? <input type="hidden" data-collection-invoice="" value={invoiceId} /> : <label>{t("Invoice")}<select data-collection-invoice="" required value={invoiceId} onChange={event => {
              const invoice = invoices.find(item => String(item.id) === event.target.value);
              setInvoiceId(invoice ? String(invoice.id) : ""); setMonthIds(invoice?[Number(invoice.id)]:[]); setPreviewNextDate(false); setReferencedMonths([]); setDiscount(""); setError("");
              setAmount(invoice && invoiceBalance(invoice) > 0 ? invoiceBalance(invoice).toFixed(2) : "");
            }}><option value="">{t("Select invoice")}</option>{invoices.map(invoice => <option key={invoice.id} value={invoice.id}>{invoice.invoice_number} · {invoice.billing_period || (bn ? "মাস উল্লেখ নেই" : "Month not recorded")} · {invoiceBalance(invoice) > 0 ? t("Due") + " " + money(invoiceBalance(invoice)) : (bn ? "অগ্রিম আদায়" : "Advance only")}</option>)}</select></label>}
            {selected && !multi && invoices.length > 1 && <p className="quick-collect-invoice-note">
              {bn ? "নির্বাচিত ইনভয়েস" : "Selected invoice"}: <strong>{selected.invoice_number}</strong> · {selected.billing_period || (bn ? "মাস উল্লেখ নেই" : "Month not recorded")}<br />
              {t("Invoice total")}: {money(Number(selected.amount))} · {bn ? "আগের আদায় ও ছাড় (অপেক্ষমাণসহ)" : "Prior collection and discounts (incl. pending)"}: {money(Number(selected.received || 0))}
              {invoiceDue === 0 && <><br />{bn ? "এই ইনভয়েসে জমা ও অনুমোদনের অপেক্ষায় থাকা আদায়ের পর আর বকেয়া নেই। নতুন টাকা অগ্রিম হিসেবে জমা হবে।" : "This invoice has no remaining balance after approved and pending payments. New cash will be submitted as Advance."}</>}
            </p>}
            {selected&&!multi&&invoiceDue===0&&<small>{bn ? "এই ইনভয়েসে বকেয়া নেই। নতুন টাকা অগ্রিম হিসেবে জমা হবে।" : "This invoice has no remaining balance. New cash will be submitted as Advance."}</small>}
            <div className="quick-collect-extra quick-collect-customer" role="group" aria-label={copy("customerHeading",bn?"আদায়ের বিস্তারিত":"Collection details")}>
              <div className="quick-collect-facts">
                {fact(copy("receivedDate",bn?"গ্রহণের তারিখ":"Received Date"),<input aria-label={copy("receivedDate",bn?"গ্রহণের তারিখ":"Received Date")} type="date" required value={paymentDate} max={today} min={data.canBackdate ? undefined : today} onChange={event=>setPaymentDate(event.target.value)} />)}
                {fact(copy("userName",bn?"ইউজার নেম":"User Name"),matchedCustomer?.username||"—")}
                {fact(copy("clientCode",bn?"ক্লায়েন্ট কোড":"Client Code"),<span data-collection-client-code="">{props.customerCode || "—"}</span>)}
                {fact(copy("mobile",bn?"মোবাইল নম্বর":"Mobile No."),matchedCustomer?.phone||props.phone||"—")}
                {fact(copy("package",bn?"প্যাকেজ":"Package"),matchedCustomer?.package_name||"—")}
                {fact(copy("receiveFrom",bn?"যার কাছ থেকে গ্রহণ":"Receive From"),<input data-collection-payer="" maxLength={120}
                  aria-label={copy("receiveFrom",bn?"যার কাছ থেকে গ্রহণ":"Receive From")} value={payer??matchedCustomer?.name??props.customerName}
                  onChange={event=>setPayer(event.target.value)}/>)}
                {fact(copy("monthlyBill",bn?"মাসিক বিল":"Monthly Bill"),<span data-collection-monthly-bill="" title={bn?"নির্বাচিত ইনভয়েসগুলোর মূল পরিমাণ":"Issued total of selected invoices"}>{selected?money(issuedCents/100):"—"}</span>)}
                {fact(copy("dueAmount",bn?"বকেয়া":"Due Amount"),<><span data-collection-due="">{selected?money(invoiceDue):"—"}</span>{selected&&<><br /><small data-collection-previous-due="" title={bn?"চলতি মাসের আগে নির্বাচিত ইনভয়েসের বকেয়া; মোট বকেয়ার মধ্যে অন্তর্ভুক্ত।":"Outstanding balance of selected invoices before the current month; included in Due Amount."}>{bn?"পূর্বের বকেয়া (অন্তর্ভুক্ত)":"Previous Due (included)"}: {money(previousDueCents/100)}</small></>}</>)}
                {fact(copy("receivedBy",bn?"যিনি টাকা নিয়েছেন":"Received By"),data.canAssignReceiver?
                  <select aria-label={copy("receivedBy",t("Received By"))} data-collection-receiver="" value={receiver} onChange={event=>setAssignedReceiver(event.target.value)}>
                    <option value={currentStaffId}>{data.entryByName || (bn?"বর্তমান ব্যবহারকারী":"Signed-in staff")} · #{currentStaffId}</option>
                    {scopedReceivers.map(member=><option key={member.id} value={member.id}>{member.name} · #{member.id}</option>)}
                  </select>
                :<input aria-label={copy("receivedBy",t("Received By"))} readOnly value={data.entryByName || (bn?"বর্তমান ব্যবহারকারী":"Signed-in staff")} />)}
              <label className="quick-collect-method">
                <span>{copy("method",t("Payment Method"))}</span>
                <select data-collection-method="" value={method} disabled={multi} onChange={event=>setMethod(event.target.value)}>{[
                  ["cash",bn?"ক্যাশ (Cash)":"Cash"],["bkash","bKash"],["nagad",bn?"নগদ (Nagad)":"Nagad"],
                  ["rocket","Rocket"],["bank",t("Bank")],["bank_transfer",t("Bank Transfer")],
                  ["manual_send_money",t("Manual Send Money")],["other",t("Other")],
                ].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select>
              </label>
              </div>
              {selected&&monthRequest.period&&<ReferencedMonthsField key={invoiceId} label={copy("billingMonth",bn?"বিলের মাস (শুধু উল্লেখের জন্য)":"Bill Month (reference only)")}
                initialYear={Number(selected.billing_period?.slice(0,4))||Number(today.slice(0,4))||new Date().getFullYear()} months={referencedMonths} onChange={setReferencedMonths} bn={bn} available={data.referencedMonthsAvailable===true} />}
              <div className="quick-collect-month-print">
                {selected&&!multi&&<details className="quick-collect-invoice-period"><summary>{bn?"অন্য মাসের ইনভয়েস খুঁজুন":"Find another invoice month"}</summary>
                  <label className="quick-collect-month">{bn?"ইনভয়েসের মাস":"Invoice Month"}
                    <input type="month" data-collection-invoice-month="" value={billMonth} onChange={event=>chooseMonth(event.target.value)} />
                  </label>
                </details>}
                {selected&&!multi&&data.canPrintInvoice?<a data-collection-print-invoice="" href={`/billing/invoices/print?invoice_id=${selected.id}&customer_id=${props.customerId}`} target="_blank" rel="noopener noreferrer">{bn?"ইনভয়েস প্রিন্ট / PDF":"Print Invoice / Save as PDF"}</a>
                 : <small>{bn?"ইনভয়েস প্রিন্ট অনুপলব্ধ":"Invoice printing unavailable"}</small>}
              </div>
            </div>
            <div className="quick-collect-amount-table">
              <table><thead><tr><th scope="col">{bn?"বিবরণ":"Details"}</th><th scope="col">{bn?"পরিমাণ ও তথ্য":"Amount / Info"}</th></tr></thead>
                <tbody>
                  <tr><th scope="row">{copy("payableAmount",bn?"পরিশোধযোগ্য":"Payable Amount")}</th><td data-collection-payable="">{payableCents===null?"—":money(payableCents/100)}</td></tr>
                  <tr><th scope="row">{copy("discount",bn?"ছাড়":"Discount")}</th><td>{data.canDiscount&&invoiceDue>0&&!multi?<input aria-label={copy("discount",t("Discount"))} type="number" min="0" max={invoiceDue} step="0.01" placeholder="0" value={discount} onChange={event=>setDiscount(event.target.value)} />:<span>{money(0)}</span>}</td></tr>
                  <tr><th scope="row">{copy("amount",bn?"আদায়ের পরিমাণ":"Received Amount")}</th><td><input aria-label={copy("amount",bn?"আদায়ের পরিমাণ":"Received Amount")} data-collection-amount="" type="number" min="0.01" max="100000000" step="0.01" required readOnly={multi} value={amount} onFocus={event=>event.currentTarget.select()} onChange={event=>setAmount(event.target.value)} /></td></tr>
                  <tr><th scope="row">{copy("vat",bn?"VAT পরিমাণ":"VAT Amount")}</th><td>{selectedVat===null?<small>{bn?"এই আদায় লেজারে VAT হিসাব রাখা হয় না। নির্বাচিত ইনভয়েসের পরিমাণে নতুন VAT যোগ করা হয়নি।":"VAT is not tracked in this collection ledger. No additional VAT is added to the selected invoice totals."}</small>:<span title={t("Issued VAT (selected invoices)")}>{money(selectedVat)} · {t("Issued VAT (selected invoices)")}</span>}</td></tr>
                  <tr><th scope="row">{copy("totalReceived",bn?"মোট আদায়":"Total Received Amount")}</th><td data-collection-total-received="">{showAllocation?money(cashCents/100):"—"}</td></tr>
                  <tr><th scope="row">{copy("reference",bn?"রসিদ / লেনদেন নম্বর":"Receipt / Transaction No.")}</th><td>
                    {method==="cash"
                      ? <input data-collection-cash-receipt="" aria-label={bn?"নগদ রসিদ নম্বর":"Cash receipt number"} maxLength={100} minLength={3} placeholder={bn?"ঐচ্ছিক":"Optional"} value={cashReceipt} onChange={event=>setCashReceipt(event.target.value)}/>
                      : <input data-collection-reference="" aria-label={copy("reference",bn?"বাহ্যিক লেনদেনের রেফারেন্স":"External transaction reference")} value={reference} onChange={event=>setReference(event.target.value)} placeholder={bn?"ঐচ্ছিক":"Optional"} maxLength={100} minLength={3}/>}
                  </td></tr>
                  <tr><th scope="row">{copy("balanceDue",bn?"বাকি বকেয়া":"Balance Due")}</th><td data-allocation="due">{payableCents!==null && (showAllocation || !requestedCash) ? money((payableCents-appliedCents)/100) : "—"}</td></tr>
                  <tr><th scope="row">{copy("remarks",bn?"মন্তব্য / নোট":"Remarks / Note")}{remarkRequired&&<small className="quick-collect-note-required"> · {bn?"আবশ্যক":"Required"}</small>}</th>
                    <td className="quick-collect-note"><textarea aria-label={copy("remarks",bn?"মন্তব্য / নোট":"Remarks / Note")} ref={noteInput} rows={1} maxLength={500} value={notes} required={remarkRequired} aria-describedby={remarkRequired?remarkHint:undefined} onChange={event=>setNotes(event.target.value)} />
                    {remarkRequired&&<small id={remarkHint}>{copy("remarksHelp",bn?"বিলের মূল পরিমাণ থেকে পার্থক্য বা ছাড়ের কারণ লিখুন।":"Explain the difference from the issued bill or the reason for the discount.")}</small>}</td></tr>
                </tbody></table>
            </div>
            {showAllocation&&<section className="quick-collect-allocation" aria-live="polite" data-collection-allocation=""><dl>
                <div><dt>{bn?"বিলে জমা হবে":"Cash toward invoice"}</dt><dd data-allocation="applied">{money(appliedCents/100)}</dd></div>
                <div><dt>{t("Advance")}</dt><dd data-allocation="advance">{money((cashCents-appliedCents)/100)}</dd></div>
              </dl><small>{copy("amountHelp",bn?"অনুমোদনের অপেক্ষায় থাকা আদায় বকেয়ায় ধরা হয়েছে। অগ্রিমে নতুন বিল তৈরি হয় না।":"This preview includes pending collections. Advance is separate and does not create an invoice.")}</small>
            </section>}
            <div className="quick-collect-options quick-collect-preview-options">
              {[
                {id:"next-date",label:copy("nextBillingDate",bn?"পরবর্তী বিলিং তারিখ সেট":"Set Next Billing Date"),help:bn?"শুধু প্রিভিউ। বিলিং তারিখ সংরক্ষণ বা পরিবর্তন হবে না।":"Preview only. This does not save or change a billing date."},
                {id:"sms",label:copy("sms",bn?"SMS পাঠান":"Send SMS"),help:bn?"শুধু প্রিভিউ। কোনো SMS অপেক্ষমাণ তালিকায় যোগ হবে না বা পাঠানো হবে না।":"Preview only. No SMS will be queued or sent."},
              ].map(option=>{
                const id=`quick-collect-${props.customerId}-${option.id}`;
                const isDate=option.id==="next-date";
                return <div key={id+":"+invoiceId} className="quick-collect-preview-option">
                  <label><input type="checkbox" form="" {...(isDate?{checked:previewNextDate,onChange:(event:ChangeEvent<HTMLInputElement>)=>setPreviewNextDate(event.currentTarget.checked)}:{defaultChecked:false})}
                    aria-labelledby={id+"-label"} aria-describedby={id+"-help"} />
                    <span><strong id={id+"-label"}>{option.label}</strong><small id={id+"-help"}>{option.help}</small></span>
                  </label>
                  {isDate&&previewNextDate&&<label className="quick-collect-preview-date">{bn?"পরবর্তী ইনভয়েসের তারিখ (প্রিভিউ)":"Next invoice date (preview)"}
                    <input data-collection-preview-date="" type="date" form="" aria-describedby={id+"-help"} />
                  </label>}
                </div>;
              })}
            </div>
            {multi&&<p className="quick-collect-approval">{bn?"নির্বাচিত মাসগুলোর সম্পূর্ণ বকেয়া নগদে একসাথে জমা হবে; অনুমোদন আগের নিয়মেই।":"Selected months will be submitted together as full-balance cash entries; existing approval rules apply."}</p>}
            <p className="quick-collect-approval">{bn ? "বিল ও অগ্রিম আদায় অনুমোদনের জন্য জমা হবে।" : "Collections and advances will be pending until approved."}</p>
          </fieldset>
          <footer className="quick-collect-footer quick-collect-sticky"><button type="button" className="quick-collect-secondary" disabled={saving} onClick={props.onClose}>{copy("cancel",t("Cancel"))}</button>
            <LoadingSubmitButton type="submit" pending={saving} disabled={!selected || !amount || uncertain || referencedMonthsUnavailable}>{copy("submit",bn?"আদায় জমা দিন":"Submit")}</LoadingSubmitButton></footer>
        </form>}
        {error && <p className="quick-collect-error" role="alert">{error}</p>}
        {uncertain && <a href={collectionUrl(props.customerId)}>{bn ? "সম্পূর্ণ আদায় পেজ খুলুন" : "Open full collection page"}</a>}
      </>}
    </div>
  </dialog>,portalHost);
}
