import {DocumentNotes} from "./DocumentNotes";
import {invoiceTotals,type PrintedBrand,type PrintedInvoice} from "../lib/invoice-presentation";
import {translateText,type UiLanguage} from "../locales";

export function InvoiceSheet({invoice,brand,language,token,usePersistedStatus}:{usePersistedStatus?:boolean;token?:string;invoice:PrintedInvoice;brand:PrintedBrand;language:UiLanguage}) {
  const t=(text:string)=>translateText(text,language);
  const money=(n:number)=>"৳ "+Number(n).toLocaleString(language==="bn"?"bn-BD":"en-BD",{minimumFractionDigits:2,maximumFractionDigits:2});
  const {payments,paid,discount,due,status:balanceStatus}=invoiceTotals(invoice);
  const persisted:Record<string,string>={paid:"Paid",partial:"Partially paid",unpaid:"Due",overdue:"Overdue"};
  const status=usePersistedStatus?(persisted[invoice.status.toLowerCase()]||invoice.status):balanceStatus;
  const date=(s:string)=>s?.slice(0,10)||"—";
  return <article className="jos-invoice">
    <header className="ji-head"><div className="ji-identity">{brand.showLogo&&<img src={brand.logo} alt={brand.companyName}/>}
      <div><strong>{brand.companyName}</strong>{brand.document?.headerNote[language]&&<p>{brand.document.headerNote[language]}</p>}{brand.address&&<address>{brand.address}</address>}</div></div>
      <div className="ji-number"><span>{t("Invoice number")}</span><h2>{invoice.invoice_number}</h2>
        <b className={"ji-status "+(status==="Paid"?"settled":status==="Partially paid"?"partial":"open")}>{t(status)}</b></div></header>
    <section className="ji-party"><div><small>{t("Bill to")}</small><h3>{invoice.customer_name}</h3><p>{[invoice.client_code,invoice.username].filter(Boolean).join(" · ")}</p>
      <p>{invoice.phone}</p><p>{invoice.address}</p></div>
      <dl>{[["Billing Period",invoice.billing_period||date(invoice.issue_date).slice(0,7)],["Issue Date",date(invoice.issue_date)],["Due date",date(invoice.due_date)]].map(([key,value])=><div key={key}><dt>{t(key)}</dt><dd>{value}</dd></div>)}</dl></section>
    <div className="ji-item"><span>{t("Service description")}</span><span>{t("Amount")}</span></div>
    <div className="ji-service"><div><strong>{invoice.package_name||t("Monthly Bill")}</strong><p>{t("Monthly Bill")}{invoice.speed_mbps?" · "+invoice.speed_mbps+" Mbps":""}</p></div><b>{money(invoice.amount)}</b></div>
    <dl className="ji-totals">{[...(invoice.base_amount!=null&&invoice.net_amount!=null?[["Package Price",invoice.base_amount],["Permanent Discount",invoice.discount_amount??0],["Net Monthly Bill",invoice.net_amount],["VAT",invoice.vat_amount??0]]:[]),["Total Amount",invoice.amount],["Amount Received",paid],["Discount",discount],["Balance Due",due]].map(([label,value])=><div key={label}><dt>{t(String(label))}</dt><dd>{money(Number(value))}</dd></div>)}</dl>
    {payments.length>0&&<section className="ji-payments"><h3>{t("Payment History")}</h3><table><thead><tr>{["Payment Date","Payment Method","Amount Received","Advance","Discount"].map(k=><th key={k}>{t(k)}</th>)}</tr></thead>
      <tbody>{payments.map((p,i)=><tr key={i}><td>{date(p.payment_date)}</td><td>{t(p.method)}</td><td>{money(p.amount+(p.advance||0))}</td><td>{money(p.advance||0)}</td><td>{money(p.discount)}</td></tr>)}</tbody></table></section>}
    <DocumentNotes brand={brand} lang={language} token={token}/>
  </article>;
}
