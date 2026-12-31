import type {LoaderFunctionArgs} from "react-router";
import {renderToStaticMarkup} from "react-dom/server";
import {popBrands} from "../lib/pop-brand.server";
import {InvoiceSheet} from "../components/InvoiceSheet";
import {printedBrand,printableInvoiceQueryFor,type PrintedInvoice} from "../lib/invoice-presentation";
import {invoicePaperCss} from "../lib/invoice-paper";
import printStyle from "../styles/invoice-sheet.css?inline";
export async function loader({context,params,request}:LoaderFunctionArgs){
  const token=String(params.token||"");
  const missing=()=>new Response("Invoice link is invalid or expired.",{status:404,headers:{"Cache-Control":"no-store"}});
  if(!/^[0-9a-f]{64}$/i.test(token))return missing();
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
  const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
  const db=(context.cloudflare.env as Env).DB;
  const invoice=await db.prepare((await printableInvoiceQueryFor(db))+" AND i.access_token_hash=? AND i.access_expires_at>datetime('now') LIMIT 1").bind(hash).first<PrintedInvoice>();
  if(!invoice)return missing();
  const company=await printedBrand(db),brand=(await popBrands(db,company,"invoice",[invoice.id]))[invoice.id]??company,lang=new URL(request.url).searchParams.get("lang")==="en"?"en":"bn",bn=lang==="bn";
  const html=renderToStaticMarkup(<html lang={lang}><head><meta charSet="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
    <title>{bn?"ইনভয়েস":"Invoice"} · {invoice.invoice_number}</title><style>{printStyle}</style><style>{invoicePaperCss("a4")}</style><style>{`
    body{margin:0;background:#eef4f7;padding:clamp(10px,3vw,32px);font:14px/1.5 Arial,sans-serif}nav,footer{max-width:810px;margin:10px auto}nav{display:flex;justify-content:flex-end;align-items:center;gap:14px}nav button{padding:8px 12px;background:#155778;color:white;border:0;border-radius:5px}footer{color:#425d71}@media print{body{padding:0;background:white}nav,footer{display:none}.jos-invoice{break-after:auto}}`}</style></head>
    <body><nav><a href={bn?"?lang=en":"?lang=bn"}>{bn?"English":"বাংলা"}</a><button id="print">{bn?"প্রিন্ট / PDF":"Print / Save PDF"}</button></nav>
    <InvoiceSheet invoice={invoice} brand={brand} language={lang} token={token}/><footer><a href="https://bill.jupiterbd.net">{bn?"বিল পেমেন্ট":"Bill payment"}</a> · {bn?"এটি আপনার ব্যক্তিগত ইনভয়েস লিংক।":"This is your private invoice link."}</footer>
    <script dangerouslySetInnerHTML={{__html:"document.getElementById('print').onclick=()=>window.print();try{const u=new URL(location.href);if(!u.searchParams.has('lang')&&localStorage.getItem('jupiter-ui-language')==='en'){u.searchParams.set('lang','en');location.replace(u.href)}}catch{}"}}/></body></html>);
  return new Response("<!doctype html>"+html,{headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","X-Robots-Tag":"noindex, nofollow"}});
}
