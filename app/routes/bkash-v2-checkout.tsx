import {suiteChannelAllowed} from "../lib/payments-suite-policy.server";
import {checkoutInvoices} from "../lib/bkash-v2-live-uat.server";
import {useState} from "react";
import {data,useLoaderData,type LoaderFunctionArgs} from "react-router";
import {getClientSession} from "../lib/client-auth.server";
import {one,cfg as providerConfig,type V2Env} from "../lib/bkash-v2-token.server";
import {activeMode,profileEnv,type VaultEnv} from "../lib/bkash-v2-vault.server";
import {paymentPortalTenant} from "../lib/payment-tenant-policy.server";
export async function loader({request,context}:LoaderFunctionArgs){
 const e=context.cloudflare.env as V2Env,client=await getClientSession(e,request,{touch:false,throwOnError:true});
 if(!client)throw new Response("Forbidden",{status:403});
 let available=false;
 const tenant=paymentPortalTenant(e);
 const invoices=tenant?await checkoutInvoices(e,tenant,client.customerId,client.clientCode):[];
 if(!invoices.length)throw new Response("Not found",{status:404,headers:{"Cache-Control":"private, no-store"}});
 if(tenant&&await suiteChannelAllowed(e,client.customerId,"checkout")){try{const mode=await activeMode(e as VaultEnv,tenant);if(mode==="live"){const profile=await profileEnv(e as VaultEnv,tenant,mode);providerConfig(profile);available=!!await one(e,"SELECT 1 FROM bkash_v2_settings s JOIN bkash_v2_mode_control m ON m.tenant_id=s.tenant_id AND m.environment=s.environment JOIN payment_merchant_accounts a ON a.id=s.merchant_account_id WHERE s.tenant_id=? AND s.environment='live' AND s.enabled=1 AND s.auto_settle=1 AND m.enabled=1 AND a.provider='BKASH_TOKENIZED_CHECKOUT' AND a.environment='live' AND a.status='verified' AND a.activation_at_ms<=? AND (a.expiry_at_ms IS NULL OR a.expiry_at_ms>?)",tenant,Date.now(),Date.now());}}catch{/* Incomplete provider configuration is not an available checkout. */}}
 return data({customerCode:client.clientCode,available:available&&invoices.length>0,invoices},{headers:{"Cache-Control":"private, no-store"}});
}
export default function V2CustomerCheckout(){
 const {customerCode,available,invoices}=useLoaderData<typeof loader>(),[invoiceId,setInvoiceId]=useState(String(invoices[0]?.id??"")),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const selected=invoices.find(i=>String(i.id)===invoiceId),amount=selected?(selected.amountMinor/100).toFixed(2):"";
 return <main className="mx-auto max-w-lg p-4 space-y-4"><h1 className="text-xl font-semibold">bKash Checkout</h1><p>Customer: {customerCode}</p>
 {!available?<p>Online Checkout এখনো সক্রিয় নয়।</p>:<form className="space-y-3" onSubmit={async ev=>{ev.preventDefault();setBusy(true);setMessage("");try{const r=await fetch("/api/payments/bkash-v2/create",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({customerCode,invoiceId,amount})});const raw:unknown=await r.json();const d=raw!==null&&typeof raw==="object"?raw as Record<string,unknown>:{};if(r.ok&&typeof d.checkoutUrl==="string"&&d.checkoutUrl)location.assign(d.checkoutUrl);else setMessage(typeof d.errorMessageEn==="string"&&d.errorMessageEn||"Payment pending verification. Do not pay again.");}catch{setMessage("Check payment status before retrying.");}finally{setBusy(false);}}}>
 <label className="block">Outstanding invoice<select required className="block w-full rounded border p-2" value={invoiceId} onChange={e=>setInvoiceId(e.target.value)}>{invoices.map(i=><option key={i.id} value={i.id}>Invoice #{i.id} — BDT {(i.amountMinor/100).toFixed(2)}</option>)}</select></label>
 <label className="block">Exact outstanding amount (BDT)<input readOnly className="block w-full rounded border p-2" value={amount}/></label>
 <button disabled={busy||!selected} className="rounded border p-3">{busy?"Please wait…":"Pay with bKash"}</button></form>}{message&&<p role="status">{message}</p>}</main>;
}
