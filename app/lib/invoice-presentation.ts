import type {UiConfig, UiDocument} from "./ui-types";
import {defaultInvoicePaperMode,isInvoicePaperMode,type InvoicePaperMode} from "./invoice-paper";
export const invoiceBrandKey = "billing.invoice_brand.v1";
export const invoiceBrandPermission = "settings.invoice_brand.manage";
export const invoiceDefaults = { paperMode:defaultInvoicePaperMode as InvoicePaperMode, showLogo: true, showAddress: false, address: "", revision: "", logoAsset:"", customPresentation:false };
export type InvoiceBrand = typeof invoiceDefaults;
export async function readInvoiceBrandSnapshot(db: D1Database): Promise<{settings:InvoiceBrand;raw:string|null}> {
  const row = await db.prepare("SELECT value FROM settings WHERE key=?").bind(invoiceBrandKey).first<{value:string}>();
  if (!row) return {settings:{...invoiceDefaults},raw:null};
  const value = JSON.parse(row.value) as InvoiceBrand;
  return {raw:row.value,settings:{ showLogo:value.showLogo === true, showAddress:value.showAddress === true,
    address:String(value.address || ""), revision:String(value.revision || ""), logoAsset:/^a[a-f0-9-]{36}$/.test(String(value.logoAsset))?value.logoAsset:"", customPresentation:value.customPresentation===true,
    paperMode:isInvoicePaperMode(value.paperMode)?value.paperMode:defaultInvoicePaperMode }};
}
export async function readInvoiceBrand(db: D1Database): Promise<InvoiceBrand> {
  return (await readInvoiceBrandSnapshot(db)).settings;
}
export async function printedBrand(db:D1Database,kind:"invoice"|"receipt"="invoice") {
  let row:{config_json:string}|null=null;
  try{row=await db.prepare("SELECT config_json FROM erp_ui_publication p JOIN erp_ui_revisions r ON r.id=p.revision_id WHERE p.singleton=1").first<{config_json:string}>();}
  catch(error){if(!String(error).includes("no such table"))throw error;}
  const local=await readInvoiceBrand(db);
  const dedicated=kind==="invoice";
  const paper=dedicated?{invoicePaperMode:local.paperMode}:{};
  const invoiceLogo=dedicated&&local.logoAsset?"/ui-assets/"+local.logoAsset:"";
  if(row){const config=JSON.parse(row.config_json) as UiConfig,brand=config.branding,document=config.documents.find(d=>d.kind===kind)!;
    const own=dedicated&&local.customPresentation;
    return {...paper,showLogo:(own?local.showLogo:document.showLogo)&&(!!invoiceLogo||brand.logoMode!=="hidden"),logo:invoiceLogo||(brand.logoMode==="uploaded"?"/ui-assets/"+brand.logoAsset:"/jupiter-logo.svg"),
      companyName:brand.companyName,address:own?(local.showAddress?local.address:""):(document.showAddress?brand.address:""),document};}
  const brand=local;
  return {...paper,showLogo:brand.showLogo,address:brand.showAddress?brand.address:"",companyName:"Jupiter Online Services",logo:invoiceLogo||"/jupiter-logo.svg",document:null as UiDocument|null};
}

export type PrintedBrand = Awaited<ReturnType<typeof printedBrand>>;
export type InvoicePayment = {payment_date:string; method:string; amount:number; advance?:number; discount:number};
export type PrintedInvoice = {
  id:number; invoice_number:string; amount:number; status:string; issue_date:string; due_date:string;
  billing_period:string; customer_name:string; client_code:string; username:string; phone:string;
  address:string; package_name:string; speed_mbps:number; payments_json:string;
  base_amount?:number|null; discount_amount?:number; net_amount?:number|null; vat_amount?:number|null; vat_rate?:number|null;
};
export const printableInvoiceQuery = `SELECT i.id,i.invoice_number,i.amount,i.status,i.issue_date,i.due_date,i.billing_period,
  c.name AS customer_name,c.client_code,c.username,COALESCE(NULLIF(c.mobile_number,''),c.phone) AS phone,c.address,
  p.name AS package_name,p.speed_mbps,
  (SELECT json_group_array(json_object('payment_date',payment_date,'method',payment_method,
    'amount',amount,'advance',advance_amount,'discount',COALESCE(discount_amount,0))) FROM
      (SELECT py.payment_date,py.payment_method,py.amount,py.advance_amount,py.discount_amount FROM payments py
       WHERE py.invoice_id=i.id AND py.customer_id=i.customer_id AND lower(py.payment_status)='completed'
       ORDER BY py.payment_date,py.id)) AS payments_json
  FROM invoices i JOIN customers c ON c.id=i.customer_id
  LEFT JOIN packages p ON p.id=COALESCE(i.package_id,c.package_id)
  WHERE i.archived_at IS NULL AND c.archived_at IS NULL`;
export function invoiceTotals(invoice:PrintedInvoice) {
  const payments:InvoicePayment[]=JSON.parse(invoice.payments_json || "[]");
  const cents=(n:number)=>Math.round(Number(n || 0)*100);
  const paid=payments.reduce((sum,p)=>sum+cents(p.amount),0);
  const discount=payments.reduce((sum,p)=>sum+cents(p.discount),0);
  const total=cents(invoice.amount), stored=invoice.status.toLowerCase();
  const balance=stored==="paid" ? 0 : Math.max(0,total-paid-discount);
  const status= !["paid","partial","unpaid","overdue"].includes(stored) ? invoice.status :
    balance===0 ? "Paid" : paid+discount>0 ? "Partially paid" : "Unpaid";
  return {payments,paid:paid/100,discount:discount/100,due:balance/100,status};
}

export async function printableInvoiceQueryFor(db:D1Database){
 const row=await db.prepare("SELECT count(*) AS n FROM pragma_table_info('invoices') WHERE name IN ('base_amount','discount_amount','net_amount','vat_amount','vat_rate')").first<{n:number}>();
 return row?.n===5?printableInvoiceQuery.replace("SELECT i.id,","SELECT i.base_amount,i.discount_amount,i.net_amount,i.vat_amount,i.vat_rate,i.id,"):printableInvoiceQuery;
}
