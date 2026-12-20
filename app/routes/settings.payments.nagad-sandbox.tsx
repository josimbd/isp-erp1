import {useState} from "react";
import {data,useLoaderData,useRevalidator,Link,type LoaderFunctionArgs} from "react-router";
import {nagadSummary} from "../lib/nagad-sandbox.server";
import type {SuiteEnv} from "../lib/payments-suite-policy.server";
export async function loader({request,context}:LoaderFunctionArgs){return data(await nagadSummary(context.cloudflare.env as SuiteEnv,request),{headers:{"Cache-Control":"private, no-store"}});}
export default function NagadSandbox(){
 const cfg=useLoaderData<typeof loader>(),refresh=useRevalidator();
 const [busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[report,setReport]=useState(""),[order,setOrder]=useState(""),[checkout,setCheckout]=useState(""),[priv,setPriv]=useState(""),[pub,setPub]=useState("");
 async function call(operation:string,body:Record<string,unknown>={}){
  setBusy(true);setNotice("");
  try{
   const r=await fetch("/api/payments/nagad-sandbox/run",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({operation,...body})});
   const v=await r.json() as Record<string,unknown>;
   if(typeof v.orderId==="string")setOrder(v.orderId);
   if(!r.ok){setNotice(String(v.error??"Operation failed"));return;}
   if(operation==="save"){setPriv("");setPub("");setNotice("Sandbox credentials encrypted and saved.");}
   else if(operation==="history"){setReport(JSON.stringify(v,null,2));}
   else if(operation==="start"){setCheckout(String(v.checkoutUrl??""));setNotice("Authorize on the Nagad Sandbox checkout, then return and Verify Payment.");}
   else setNotice(JSON.stringify(v));
  }catch{setNotice("Request not confirmed. Check the saved order history before retrying.");}finally{setBusy(false);void refresh.revalidate();}
 }
 const btn="rounded border px-3 py-2 text-sm disabled:opacity-50";
 return <section className="pg-v2-workspace space-y-4 p-4">
  <header><h2>Nagad Online Payment — Sandbox</h2><p>Dedicated synthetic test; Live locked. Sandbox never marks ERP invoices paid.</p><Link to="/payments?provider=nagad" className="pg-sv-link">Existing merchant accounts &amp; portal access / Live credential draft</Link></header>
  <div className="pg-workspace grid gap-3 lg:grid-cols-2">
   <section className="pg-panel space-y-3 rounded border p-4">
    <h3>Gateway Information</h3><span className="pg-badge">Sandbox · {cfg.configured?"Configured":"Missing"}</span>
    {!cfg.ready&&<p role="alert">Isolated Sandbox migration is not installed. No credential or test writes available.</p>}
    <form className="pg-field-grid" autoComplete="off" onSubmit={e=>{e.preventDefault();void call("save",Object.fromEntries(new FormData(e.currentTarget)));}}>
     <label className="pg-full-field">Sandbox API Base URL<input className="rounded border" name="apiOrigin" required autoComplete="off" placeholder="Nagad-issued Sandbox URL (HTTP port 10080)"/></label>
     <label>Merchant ID<input name="merchantId" required pattern="[0-9]{15}" autoComplete="off" className="rounded border"/></label>
     <label>X-KM API version<input name="apiVersion" required defaultValue="v-0.2.0" className="rounded border" autoComplete="off"/></label>
     <label className="pg-full-field">Merchant Private Key<textarea className="rounded border" rows={4} name="merchantPrivateKey" required autoComplete="new-password" spellCheck={false} value={priv} onChange={e=>setPriv(e.target.value)}/><input type="file" accept=".txt,.pem,.key" onChange={async e=>{const f=e.target.files?.[0];if(f&&f.size<=8192)setPriv(await f.text());}}/></label>
     <label className="pg-full-field">Nagad Gateway Public Key<textarea className="rounded border" rows={4} name="gatewayPublicKey" required autoComplete="off" spellCheck={false} value={pub} onChange={e=>setPub(e.target.value)}/><input type="file" accept=".txt,.pem,.key" onChange={async e=>{const f=e.target.files?.[0];if(f&&f.size<=8192)setPub(await f.text());}}/></label>
     <div className="pg-full-field flex flex-wrap gap-2"><button className={btn+" pg-primary"} disabled={busy||!cfg.ready||!cfg.vaultReady}>Save encrypted credentials</button><button type="button" className={btn} disabled={busy||!cfg.configured} onClick={()=>void call("connection")}>Test Proxy Connection</button></div>
    </form>
   </section>
   <section className="pg-panel space-y-3 rounded border p-4">
    <h3>Sandbox API Tests</h3><p>Initialize → Complete → Nagad checkout → Verify. A registered Sandbox wallet is required. No Live payment or ERP settlement.</p>
    <form onSubmit={e=>{e.preventDefault();if(window.confirm("Create a new synthetic Sandbox order?"))void call("start",Object.fromEntries(new FormData(e.currentTarget)));}}>
     <label>Amount (BDT) <input name="amount" type="number" min="1" max="1000" step="0.01" defaultValue="10" required/></label>
     <button className={btn+" pg-primary"} disabled={busy||!cfg.configured}>Start Sandbox payment</button>
    </form>
    {checkout&&<a className="pg-sv-link underline" href={checkout} target="_blank" rel="noopener noreferrer">Open Nagad Sandbox checkout</a>}
    <label className="block">Order ID<input className="block w-full rounded border p-2" value={order} onChange={e=>setOrder(e.target.value)}/></label>
    <div className="flex flex-wrap gap-2"><button className={btn} disabled={busy||!order} onClick={()=>void call("verify",{orderId:order})}>Verify Payment</button><button className={btn} disabled={busy||!order} onClick={()=>void call("history",{orderId:order})}>View API Evidence</button><button className={btn} disabled={busy||!cfg.orders.some(o=>o.order_id===order&&["uncertain","checkout_ready"].includes(o.status))} onClick={()=>{if(window.confirm("Abandon this local synthetic record? This does not cancel any provider transaction."))void call("abandon",{orderId:order,confirmation:"ABANDON SYNTHETIC ORDER"});}}>Abandon test record</button><button className={btn} disabled={!report} onClick={()=>navigator.clipboard.writeText(report).catch(()=>setNotice("Copy failed; select JSON manually."))}>Copy Sandbox Report</button></div>
    {notice&&<p role="status" className="break-all">{notice}</p>}
   </section>
  </div>
  <section className="pg-panel rounded border p-4"><h3>Saved Sandbox History</h3><table className="w-full text-sm"><thead><tr><th>Order</th><th>Amount</th><th>Status</th><th>Evidence</th></tr></thead><tbody>{cfg.orders.map(o=><tr key={o.order_id}><td>{o.order_id}</td><td>{(o.amount_minor/100).toFixed(2)}</td><td>{o.status}</td><td><button className={btn} onClick={()=>{setOrder(o.order_id);setCheckout(o.checkout_url??"");void call("history",{orderId:o.order_id});}}>View</button></td></tr>)}</tbody></table>{!cfg.orders.length&&<p>No Sandbox tests yet.</p>}{report&&<pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded border p-3">{report}</pre>}</section>
 </section>;
}
