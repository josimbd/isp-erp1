import {useState} from "react";
import {useLoaderData,type LoaderFunctionArgs} from "react-router";
import {getStaffSession} from "../lib/auth.server";
import {settingsTabAccess} from "../lib/payment-settings-access.server";
import {paymentPortalTenant} from "../lib/payment-tenant-policy.server";
import {one,type V2Env} from "../lib/bkash-v2-token.server";

export async function loader({request,context}:LoaderFunctionArgs){
 const e=context.cloudflare.env as V2Env,s=await getStaffSession(e,request);
 if(!s||!(await settingsTabAccess(e,s)).mfs)throw new Response("Forbidden",{status:403});
 const tenant=paymentPortalTenant(e);
 const environment=e.BKASH_V2_ENVIRONMENT==="sandbox"?"sandbox":e.BKASH_V2_ENVIRONMENT==="live"?"live":"unconfigured";
 let enabled=false,migrated=false;
 try{const row=await one<{enabled:number}>(e,"SELECT enabled FROM bkash_v2_settings WHERE tenant_id=? AND environment=?",tenant,environment);enabled=row?.enabled===1;migrated=true;}catch{/* no migration applied */}
 return Response.json({environment,enabled,migrated,liveApproved:e.BKASH_V2_LIVE_APPROVED==="explicit-v2",runtimeEnabled:e.BKASH_V2_ENABLED==="true",configured:!!(e.BKASH_V2_BASE_URL&&e.BKASH_V2_APP_KEY&&e.BKASH_V2_APP_SECRET&&e.BKASH_V2_USERNAME&&e.BKASH_V2_PASSWORD&&e.BKASH_V2_TOKEN_ENCRYPTION_KEY)},{headers:{"Cache-Control":"private, no-store"}});
}
type Demo={invoiceId:string;customerCode:string;amount:string};
export default function BkashV2Settings(){
 const cfg=useLoaderData<typeof loader>(),[enabled,setEnabled]=useState(cfg.enabled),[busy,setBusy]=useState(false),[amount,setAmount]=useState("10.00"),[demo,setDemo]=useState<Demo|null>(null),[order,setOrder]=useState(""),[trx,setTrx]=useState(""),[refundAmount,setRefundAmount]=useState("1.00"),[approvalId,setApprovalId]=useState(""),[output,setOutput]=useState(""),[checkout,setCheckout]=useState(""),[error,setError]=useState("");
 const sandbox=cfg.environment==="sandbox";
 async function call(op:string,body:Record<string,unknown>={}){
  setBusy(true);setError("");
  try{
   const res=await fetch("/api/payments/bkash-v2/"+op,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
   const result=await res.json();setOutput(JSON.stringify(result,null,2));
   if(!res.ok){setError(result.errorMessageEn||"Request failed");return;}
   if(op==="settings")setEnabled(result.enabled);
   if(op==="demo"){setDemo(result);setCheckout("");setOrder("");}
   if(op==="create"){setOrder(result.merchantInvoiceNumber);setCheckout(result.checkoutUrl||"");}
  }catch{setError("Request failed; check payment history before retrying.");}finally{setBusy(false);}
 }
 const button="rounded border px-3 py-2 text-sm disabled:opacity-50";
 return <main className="mx-auto max-w-5xl space-y-4 p-4">
  <header><h1 className="text-xl font-semibold">bKash Tokenized Checkout V2</h1><p>PayBill v1.4 থেকে আলাদা। Without Agreement</p></header>
  <section className="rounded border p-4 space-y-3">
   <h2 className="font-semibold">Environment ও সংযোগ</h2>
   <div className="flex flex-wrap gap-3 items-center">
    <span className="rounded border px-3 py-2">Sandbox {sandbox?"●":"○"}</span>
    <span className="rounded border px-3 py-2">Production {cfg.environment==="live"?"●":"○"} {cfg.liveApproved?"":"(Locked)"}</span>
    <span>Runtime: {cfg.runtimeEnabled?"On":"Off"} · Credentials: {cfg.configured?"Configured":"Missing"} · Migration: {cfg.migrated?"Ready":"Missing"}</span>
   </div>
   <p>Environment Cloudflare binding দিয়ে বদলাতে হবে; Production activation আলাদা অনুমোদন ও bKash onboarding ছাড়া বন্ধ।</p>
   <div className="flex flex-wrap gap-2">
    <button className={button} disabled={busy||!sandbox||!cfg.migrated||!cfg.runtimeEnabled} onClick={()=>call("settings",{enabled:!enabled})}>{enabled?"Sandbox বন্ধ করুন":"Sandbox চালু করুন"}</button>
    <button className={button} disabled={busy||sandbox||cfg.environment!=="live"||!cfg.liveApproved||!cfg.migrated||!cfg.runtimeEnabled} onClick={()=>{if(enabled)void call("settings",{enabled:false});else if(window.prompt("Only after written owner approval and bKash production onboarding, type APPROVE V2 LIVE")==="APPROVE V2 LIVE")void call("settings",{enabled:true,confirmation:"APPROVE V2 LIVE"});}}>{!sandbox&&enabled?"Production বন্ধ করুন":"Production চালু করুন"}</button>
    <button className={button} disabled={busy||!cfg.runtimeEnabled} onClick={()=>call("connection")}>Test connection / cached token</button>
   </div>
  </section>
  {sandbox&&<section className="rounded border p-4 space-y-3">
   <h2 className="font-semibold">Synthetic Sandbox invoice</h2><p>এখানে কোনো প্রকৃত গ্রাহকের ইনভয়েস বা মেয়াদ পরিবর্তন হবে না।</p>
   <label className="block">Amount (BDT) <input className="rounded border p-2" value={amount} onChange={e=>setAmount(e.target.value)}/></label>
   <div className="flex flex-wrap gap-2"><button className={button} disabled={busy||!enabled} onClick={()=>call("demo",{amount})}>Create demo invoice</button><button className={button} disabled={busy||!enabled||!demo} onClick={()=>demo&&call("create",demo)}>Create payment</button></div>
   {demo&&<p className="break-all">Demo: {demo.customerCode} / {demo.invoiceId} / ৳{demo.amount}</p>}
   {checkout&&<a className="underline" href={checkout} target="_blank" rel="noreferrer">Open bKash Sandbox Checkout</a>}
  </section>}
  <section className="rounded border p-4 space-y-3">
   <h2 className="font-semibold">Transaction এবং refund</h2>
   <label className="block">Merchant invoice number <input className="rounded border p-2 w-full" value={order} onChange={e=>setOrder(e.target.value)}/></label>
   <label className="block">trxID <input className="rounded border p-2 w-full" value={trx} onChange={e=>setTrx(e.target.value)}/></label>
   <div className="flex flex-wrap gap-2"><button className={button} disabled={busy||!order} onClick={()=>call("query",{merchantInvoiceNumber:order})}>Query Payment</button><button className={button} disabled={busy||!trx} onClick={()=>call("search",{trxId:trx})}>Search Transaction</button></div>
   {sandbox&&<><label className="block">Refund amount (BDT) <input className="rounded border p-2" value={refundAmount} onChange={e=>setRefundAmount(e.target.value)}/></label>
    <label className="block">Unique approval ID <input className="rounded border p-2 w-full" value={approvalId} onChange={e=>setApprovalId(e.target.value)}/></label>
    <div className="flex flex-wrap gap-2"><button className={button} disabled={busy} onClick={()=>setApprovalId(crypto.randomUUID())}>New refund ID</button><button className={button} disabled={busy||!order||!approvalId} onClick={()=>{if(window.confirm("Sandbox refund নিশ্চিত করবেন?"))void call("refund",{merchantInvoiceNumber:order,approvalId,amount:refundAmount});}}>Sandbox refund</button><button className={button} disabled={busy||!order||!approvalId} onClick={()=>call("refund-status",{merchantInvoiceNumber:order,approvalId})}>Refund Status</button></div></>}
  </section>
  <section className="rounded border p-4 space-y-3">
   <h2 className="font-semibold">History ও S-3 evidence</h2>
   <div className="flex flex-wrap gap-2"><button className={button} disabled={busy} onClick={()=>call("history")}>Transaction history</button><button className={button} disabled={busy||!sandbox} onClick={()=>call("logs")}>Sandbox Request / Response JSON</button><button className={button} disabled={!output} onClick={()=>navigator.clipboard.writeText(output).catch(()=>setError("Copy failed; select the JSON manually."))}>Copy JSON</button></div>
   {error&&<p role="alert" className="text-red-600">{error}</p>}{busy&&<p role="status">Processing…</p>}
   {output&&<pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded border p-3 text-xs">{output}</pre>}
  </section>
 </main>;
}
