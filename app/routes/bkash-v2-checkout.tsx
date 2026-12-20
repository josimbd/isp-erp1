import {suiteChannelAllowed,suiteSettings} from "../lib/payments-suite-policy.server";
import {useState} from "react";
import {data,useLoaderData,type LoaderFunctionArgs} from "react-router";
import {getClientSession} from "../lib/client-auth.server";
import type {V2Env} from "../lib/bkash-v2-token.server";
export async function loader({request,context}:LoaderFunctionArgs){
 const e=context.cloudflare.env as V2Env,client=await getClientSession(e,request,{touch:false,throwOnError:true});
 if(!client)throw new Response("Forbidden",{status:403});
 const controls=await suiteSettings(e);
 const available=await suiteChannelAllowed(e,client.customerId,"checkout")&&e.BKASH_V2_ENVIRONMENT==="live"&&e.BKASH_V2_ENABLED==="true"&&e.BKASH_V2_LIVE_APPROVED==="explicit-v2";
 return data({customerCode:client.clientCode,available,partial:!!controls?.partial_enabled,min:controls?.min_minor??100,max:controls?.max_minor??10000000},{headers:{"Cache-Control":"private, no-store"}});
}
export default function V2CustomerCheckout(){
 const {customerCode,available,partial,min,max}=useLoaderData<typeof loader>(),[invoiceId,setInvoiceId]=useState(""),[amount,setAmount]=useState(""),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 return <main className="mx-auto max-w-lg p-4 space-y-4"><h1 className="text-xl font-semibold">bKash Checkout</h1><p>Customer: {customerCode}</p>{available&&partial&&<p>Partial payment: BDT {(min/100).toFixed(2)}–{(max/100).toFixed(2)}. Renewal occurs when the full bill is paid.</p>}
 {!available?<p>Online Checkout এখনো সক্রিয় নয়।</p>:<form className="space-y-3" onSubmit={async ev=>{ev.preventDefault();setBusy(true);setMessage("");try{const r=await fetch("/api/payments/bkash-v2/create",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({customerCode,invoiceId,amount})});const raw:unknown=await r.json();const d=raw!==null&&typeof raw==="object"?raw as Record<string,unknown>:{};if(r.ok&&typeof d.checkoutUrl==="string"&&d.checkoutUrl)location.assign(d.checkoutUrl);else setMessage(typeof d.errorMessageEn==="string"&&d.errorMessageEn||"Payment pending verification. Do not pay again.");}catch{setMessage("Check payment status before retrying.");}finally{setBusy(false);}}}>
 <label className="block">Invoice ID<input required className="block w-full rounded border p-2" value={invoiceId} onChange={e=>setInvoiceId(e.target.value)}/></label>
 <label className="block">Exact outstanding amount (BDT)<input required className="block w-full rounded border p-2" value={amount} onChange={e=>setAmount(e.target.value)}/></label>
 <button disabled={busy} className="rounded border p-3">{busy?"Please wait…":"Pay with bKash"}</button></form>}{message&&<p role="status">{message}</p>}</main>;
}
