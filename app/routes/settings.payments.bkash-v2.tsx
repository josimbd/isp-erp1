import {activeMode,configuredProfiles,type VaultEnv} from "../lib/bkash-v2-vault.server";
import {useState} from "react";
import {useLoaderData,type LoaderFunctionArgs} from "react-router";
import {getStaffSession} from "../lib/auth.server";
import {settingsTabAccess} from "../lib/payment-settings-access.server";
import {paymentPortalTenant} from "../lib/payment-tenant-policy.server";
import {one} from "../lib/bkash-v2-token.server";

// Deployment-owned public URL, never a credential or a tenant-supplied URL.
function isolatedTestUrl(raw:string|undefined,erpOrigin:string):string|null {
 try {
  if(!raw)return null;
  const url=new URL(raw);
  if(url.protocol!=="https:"||url.username||url.password||url.port||url.search||url.hash||url.pathname!=="/"||url.origin===erpOrigin)return null;
  return url.href;
 }catch{return null;}
}

export async function loader({request,context}:LoaderFunctionArgs){
 const e=context.cloudflare.env as (VaultEnv & {BKASH_V2_TEST001_URL?:string}),s=await getStaffSession(e,request);
 if(!s||!(await settingsTabAccess(e,s)).mfs)throw new Response("Forbidden",{status:403});
 const tenant=paymentPortalTenant(e);
 let environment:string=e.BKASH_V2_ENVIRONMENT??"unconfigured",enabled=false,migrated=false,profiles={sandbox:{configured:false,updatedAt:null as number|null},live:{configured:false,updatedAt:null as number|null}};
 try{if(!tenant)throw Error();environment=await activeMode(e,tenant);const row=await one<{enabled:number}>(e,"SELECT enabled FROM bkash_v2_settings WHERE tenant_id=? AND environment=?",tenant,environment);const master=await one<{enabled:number}>(e,"SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id=?",tenant);enabled=(master?.enabled??row?.enabled)===1;const cfg=await configuredProfiles(e,tenant);profiles={sandbox:cfg.sandbox,live:cfg.live};migrated=true;}catch{/* no migration applied */}
 return Response.json({environment,enabled,migrated,profiles,previewTestUrl:tenant?isolatedTestUrl(e.BKASH_V2_TEST001_URL,new URL(request.url).origin):null,liveApproved:e.BKASH_V2_ENVIRONMENT==="live"&&e.BKASH_V2_LIVE_APPROVED==="explicit-v2",runtimeEnabled:e.BKASH_V2_ENABLED==="true",vaultReady:!!e.BKASH_V2_CREDENTIAL_VAULT_KEY},{headers:{"Cache-Control":"private, no-store"}});
}
type Demo={invoiceId:string;customerCode:string;amount:string};
export default function BkashV2Settings(){
 const cfg=useLoaderData<typeof loader>(),[enabled,setEnabled]=useState(cfg.enabled),[busy,setBusy]=useState(false),[amount,setAmount]=useState("10.00"),[demo,setDemo]=useState<Demo|null>(null),[order,setOrder]=useState(""),[trx,setTrx]=useState(""),[refundAmount,setRefundAmount]=useState("1.00"),[approvalId,setApprovalId]=useState(""),[output,setOutput]=useState(""),[checkout,setCheckout]=useState(""),[error,setError]=useState("");
 const sandbox=cfg.environment==="sandbox";
 const [showSecrets,setShowSecrets]=useState(false);
 async function call(op:string,body:Record<string,unknown>={}){
  setBusy(true);setError("");
  try{
   const res=await fetch("/api/payments/bkash-v2/"+op,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
   const result=await res.json();setOutput(JSON.stringify(result,null,2));
   if(!res.ok){setError(result.errorMessageEn||"Request failed");return;}
   if(op==="settings")setEnabled(result.enabled);
   if(op==="mode"||op==="credentials")location.reload();
   if(op==="demo"){setDemo(result);setCheckout("");setOrder("");}
   if(op==="create"){setOrder(result.merchantInvoiceNumber);setCheckout(result.checkoutUrl||"");}
  }catch{setError("Request failed; check payment history before retrying.");}finally{setBusy(false);}
 }
 const button="rounded border px-3 py-2 text-sm disabled:opacity-50";
 return <main className="mx-auto max-w-5xl space-y-4 p-4">
  <header><h1 className="text-xl font-semibold">bKash Tokenized Checkout V2</h1><p>PayBill v1.4 থেকে আলাদা। Without Agreement</p></header>
  <section className="rounded border p-4 space-y-3" aria-labelledby="test001-heading">
   <h2 id="test001-heading" className="font-semibold">TEST-001 Sandbox Test</h2>
   <p>আলাদা Preview ERP ডাটাবেজে TEST-001 সার্চ, টেস্ট ইনভয়েস, bKash checkout, Paid স্ট্যাটাস, রসিদ ও S-3 Request/Response JSON পরীক্ষা করুন। লাইভ গ্রাহক বা বিল পরিবর্তন হবে না।</p>
   {cfg.previewTestUrl?<a className="inline-flex rounded border px-3 py-2 text-sm font-medium" href={cfg.previewTestUrl} target="_blank" rel="noopener noreferrer">Open TEST-001 Sandbox Test ↗</a>:<p role="status" className="text-sm">Sandbox preview link is not configured. নির্ধারিত আলাদা Preview URL সেট করা হলে এখানে খুলতে পারবেন।</p>}
   <p className="text-sm">এই টেস্টে পৃথক Sandbox access key প্রয়োজন; ERP-এর লগইন বা Production payment credentials সেখানে পাঠানো হয় না।</p>
  </section>
  <section className="rounded border p-4 space-y-3">
   <h2 className="font-semibold">Master switch · Environment · Credentials</h2>
   <div className="flex flex-wrap gap-3 items-center">
    <button className={button} disabled={busy||!cfg.migrated||!cfg.runtimeEnabled} onClick={()=>{if(enabled||sandbox)void call("settings",{enabled:!enabled});else if(window.prompt("Only after written owner approval, type APPROVE V2 LIVE")==="APPROVE V2 LIVE")void call("settings",{enabled:true,confirmation:"APPROVE V2 LIVE"});}}>Master {enabled?"ON":"OFF"}</button>
    <label>Environment <select className="rounded border p-2" value={cfg.environment} disabled={busy||!cfg.migrated} onChange={ev=>{const environment=ev.target.value;if(environment==="sandbox"||cfg.liveApproved)void call("mode",{environment});}}><option value="sandbox">Sandbox</option><option value="live" disabled={!cfg.liveApproved}>Live / Production {!cfg.liveApproved?"(Locked)":""}</option></select></label>
    <button className={button} disabled={busy||!cfg.runtimeEnabled} onClick={()=>call("connection",{environment:cfg.environment})}>One-click Test Connection</button>
   </div>
   <p>Master OFF নতুন পেমেন্ট বন্ধ করে; আগের অনুমোদিত পেমেন্ট যাচাই ও settlement চলবে। মোড পরিবর্তনের আগে pending payment নিষ্পত্তি করতে হবে। নতুন মোড Master OFF থাকে।</p>
   <div className="grid gap-3 md:grid-cols-2">
    {(["sandbox","live"] as const).map(mode=><form key={mode} className="space-y-2 rounded border p-3" onSubmit={ev=>{ev.preventDefault();const data=Object.fromEntries(new FormData(ev.currentTarget));void call("credentials",{...data,environment:mode});}}>
     <h3 className="font-semibold">{mode==="sandbox"?"Sandbox credentials":"Production credentials"} · {cfg.profiles[mode].configured?"Configured":"Missing"}</h3>
     {(["username","password","appKey","appSecret"] as const).map(k=><label key={k} className="block text-sm">{k}<input required name={k} className="block w-full rounded border p-2" autoComplete="off" type={showSecrets?"text":"password"} disabled={mode==="live"&&!cfg.liveApproved}/></label>)}
     <button type="button" className={button} onClick={()=>setShowSecrets(v=>!v)}>{showSecrets?"Hide":"Show"} typed values</button>
     <button type="submit" className={button} disabled={busy||enabled||!cfg.vaultReady||!cfg.migrated||mode==="live"&&!cfg.liveApproved}>Save encrypted credentials</button>
     <button type="button" className={button} disabled={busy||mode==="live"&&!cfg.liveApproved} onClick={()=>call("connection",{environment:mode})}>Test connection</button>
    </form>)}
   </div>
   <p>নতুন credential save করার আগে Master OFF করুন। Saved secret কখনো browser-এ plaintext ফেরত আসে না। Production credentials আলাদা onboarding এবং release অনুমোদন ছাড়া ব্যবহার হবে না।</p>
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
