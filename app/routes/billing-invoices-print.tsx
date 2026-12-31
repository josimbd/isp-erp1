import {requirePrint} from "../lib/ui-settings.server";
import {useState} from "react";
import {Link,useLoaderData,useLocation,type LoaderFunctionArgs} from "react-router";
import {getStaffSession,hasPermission,type AuthEnv} from "../lib/auth.server";
import {STAFF_CUSTOMER_SCOPE_SQL} from "../lib/customer-branch-scope.server";
import {invoiceBrandPermission,printableInvoiceQueryFor,printedBrand,type PrintedInvoice} from "../lib/invoice-presentation";
import {defaultInvoicePaperMode,invoicePaperCss,isInvoicePaperMode,type InvoicePaperMode} from "../lib/invoice-paper";
import {popBrands} from "../lib/pop-brand.server";
import {InvoiceSheet} from "../components/InvoiceSheet";
import {useUiLanguage} from "../lib/use-ui-language";
import printStyle from "../styles/invoice-sheet.css?inline";

export async function loader({request,context}:LoaderFunctionArgs) {
  const env=context.cloudflare.env as AuthEnv, staff=await getStaffSession(env,request);
  if(!staff||!hasPermission(staff,"billing.view")) throw new Response("Billing view permission required",{status:staff?403:401});
  await requirePrint(env.DB,staff,"invoice");
  const params=new URL(request.url).searchParams;
  const invoiceRaw=params.get("invoice_id"),customerRaw=params.get("customer_id");
  const all=staff.role==="admin"||staff.role==="super_admin";
  const brandResponse=async(invoices:PrintedInvoice[],exactInvoice=false)=>{
    const brand=await printedBrand(env.DB);
    return Response.json({invoices,...(exactInvoice?{exactInvoice}:{}),brand,popBrands:await popBrands(env.DB,brand,"invoice",invoices.map(i=>i.id)),canEdit:hasPermission(staff,invoiceBrandPermission)},{headers:{"Cache-Control":"private,no-store"}});
  };
  if(invoiceRaw!==null||customerRaw!==null){
    const validId=(raw:string|null)=>raw!==null&&/^[1-9]\d*$/.test(raw)&&Number.isSafeInteger(Number(raw));
    if(!validId(invoiceRaw)||!validId(customerRaw))throw new Response("Select the exact invoice and customer.",{status:400});
    const invoice=await env.DB.prepare((await printableInvoiceQueryFor(env.DB))+
      " AND i.id=? AND c.id=? AND lower(i.status) NOT IN ('cancelled','canceled')"+(all?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL)+
      " LIMIT 1").bind(Number(invoiceRaw),Number(customerRaw),...(all?[]:[staff.staffId])).first<PrintedInvoice>();
    if(!invoice)throw new Response("Invoice unavailable",{status:404});
    return brandResponse([invoice],true);
  }
  const raw=params.get("customer_ids")||"";
  const ids=[...new Set(raw.split(",").map(Number).filter(id=>Number.isSafeInteger(id)&&id>0))].slice(0,100);
  if(!ids.length) throw new Response("Select at least one customer.",{status:400});
  const {results:invoices}=await env.DB.prepare((await printableInvoiceQueryFor(env.DB))+
    " AND c.id IN ("+ids.map(()=>"?").join(",")+")"+(all?"":" AND "+STAFF_CUSTOMER_SCOPE_SQL)+
    " ORDER BY c.name,i.created_at DESC,i.id DESC LIMIT 1000").bind(...ids,...(all?[]:[staff.staffId])).all<PrintedInvoice>();
  return brandResponse(invoices);
}
export default function BillingInvoicePrintPage(){
  const data=useLoaderData<typeof loader>() as InvoicePrintData;
  const location=useLocation();
  return <BillingInvoicePrintJob key={location.key+":"+data.brand.invoicePaperMode} data={data}/>;
}
type InvoicePrintData={invoices:PrintedInvoice[];exactInvoice?:boolean;brand:Awaited<ReturnType<typeof printedBrand>>;popBrands?:Awaited<ReturnType<typeof popBrands>>;canEdit:boolean};
function BillingInvoicePrintJob({data:{invoices,brand,popBrands:own={},canEdit,exactInvoice}}:{data:InvoicePrintData}){
  const [paper,setPaper]=useState<InvoicePaperMode>(brand.invoicePaperMode??defaultInvoicePaperMode);
  const {t,language}=useUiLanguage();
  const bn=language==="bn";
  return <main className="invoice-print"><style>{printStyle}</style><style>{invoicePaperCss(paper)}</style><style>{`
    .invoice-print{min-height:100%;padding:clamp(10px,2vw,24px);background:#edf3f7}.invoice-print-head{max-width:810px;margin:0 auto 14px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px}.invoice-print-head h1{font-size:20px;margin:0}.invoice-print-head button{background:#155778;color:white;border:0;border-radius:7px;padding:9px 14px;font-weight:700}.invoice-print-head nav{display:flex;align-items:center;flex-wrap:wrap;gap:10px}.invoice-print-head label{display:flex;align-items:center;gap:5px;font-size:13px}.invoice-print-head select{min-height:38px;padding-inline:7px}
    @media print{.j-shell:has(.invoice-print),.j-content:has(.invoice-print),[data-help-page]:has(.invoice-print){display:block!important;overflow:visible!important;height:auto!important;min-height:0!important;margin:0!important;padding:0!important}.j-shell:has(.invoice-print) :is(.j-topbar,.j-sidebar,.j-mobile-backdrop,[data-page-help]),.invoice-print-head{display:none!important}.invoice-print{position:static;min-height:0;padding:0;background:white}}
    @media print and (max-width:500px){.invoice-print .ji-head,.invoice-print .ji-party{flex-direction:column;gap:4px}.invoice-print .ji-number{text-align:left}.invoice-print .ji-payments table{font-size:10px}.invoice-print .ji-payments :is(th,td){padding:3px 2px}}
  `}</style><header className="invoice-print-head"><h1>{t("Invoice")}</h1><nav>{canEdit&&<Link to="/settings/invoice-brand">{t("Invoice settings")}</Link>}<label>{bn?"কাগজের সাইজ":"Paper size"} <select value={paper} onChange={e=>{const value=e.currentTarget.value;if(isInvoicePaperMode(value))setPaper(value);}}>
        <option value="auto">{bn?"অটো":"Auto"}</option><option value="a4">A4</option>
      </select></label><button type="button" onClick={()=>window.print()}>{t("Print / Save PDF")}</button></nav></header>
    {invoices.map(invoice=><InvoiceSheet key={invoice.id} invoice={invoice} brand={own[invoice.id]??brand} language={language} usePersistedStatus={exactInvoice}/>)}{!invoices.length&&<p>{t("No invoice records found.")}</p>}</main>;
}
