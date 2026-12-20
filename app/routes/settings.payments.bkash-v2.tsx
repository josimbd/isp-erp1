import {testState,testRuntime,type TestEnv} from "../lib/bkash-v2-erp-test-policy.server";
import {activeMode,configuredProfiles,type VaultEnv} from "../lib/bkash-v2-vault.server";
import {useEffect,useRef,useState} from "react";
import {data,useLoaderData,type LoaderFunctionArgs} from "react-router";
import {getStaffSession} from "../lib/auth.server";
import {settingsTabAccess} from "../lib/payment-settings-access.server";
import {paymentPortalTenant} from "../lib/payment-tenant-policy.server";
import {one} from "../lib/bkash-v2-token.server";

export async function loader({request,context}:LoaderFunctionArgs){
 const e=context.cloudflare.env as (VaultEnv & {BKASH_V2_TEST001_URL?:string}),s=await getStaffSession(e,request);
 if(!s||!(await settingsTabAccess(e,s)).mfs)throw new Response("Forbidden",{status:403});
 const tenant=paymentPortalTenant(e);
 let environment:string=e.BKASH_V2_ENVIRONMENT??"unconfigured",enabled=false,migrated=false,profiles={sandbox:{configured:false,updatedAt:null as number|null},live:{configured:false,updatedAt:null as number|null}};
 try{if(!tenant)throw Error();environment=await activeMode(e,tenant);const row=await one<{enabled:number}>(e,"SELECT enabled FROM bkash_v2_settings WHERE tenant_id=? AND environment=?",tenant,environment);const master=await one<{enabled:number}>(e,"SELECT enabled FROM bkash_v2_mode_control WHERE tenant_id=?",tenant);enabled=(master?.enabled??row?.enabled)===1;const cfg=await configuredProfiles(e,tenant);profiles={sandbox:cfg.sandbox,live:cfg.live};migrated=true;}catch{/* no migration applied */}
 const scopeEnv={...e,BKASH_V2_ENVIRONMENT:environment} as TestEnv;
 const erpTestAllowed=!!tenant&&testRuntime(scopeEnv,tenant)&&(s.role==="admin"||s.role==="super_admin");
 const erpTest=erpTestAllowed?await testState(scopeEnv,tenant!).catch(()=>({enabled:false,count:0,approved:false})):{enabled:false,count:0,approved:false};
 return data({environment,enabled,migrated,profiles,erpTestAllowed,erpTest,liveApproved:e.BKASH_V2_ENVIRONMENT==="live"&&e.BKASH_V2_LIVE_APPROVED==="explicit-v2",runtimeEnabled:e.BKASH_V2_ENABLED==="true",vaultReady:!!e.BKASH_V2_CREDENTIAL_VAULT_KEY},{headers:{"Cache-Control":"private, no-store"}});
}
type Demo={invoiceId:string;customerCode:string;amount:string};
type InvoiceRow={id:number;invoice_number:string;due:number};
function invoiceRow(value:unknown):value is InvoiceRow{
 if(!value||typeof value!=="object")return false;
 const v=value as Record<string,unknown>;
 return typeof v.id==="number"&&typeof v.invoice_number==="string"&&typeof v.due==="number";
}
export default function BkashV2Settings(){
 const cfg=useLoaderData<typeof loader>(),[enabled,setEnabled]=useState(cfg.enabled),[busy,setBusy]=useState(false),[amount,setAmount]=useState("10.00"),[demo,setDemo]=useState<Demo|null>(null),[order,setOrder]=useState(""),[trx,setTrx]=useState(""),[refundAmount,setRefundAmount]=useState("1.00"),[approvalId,setApprovalId]=useState(""),[output,setOutput]=useState(""),[checkout,setCheckout]=useState(""),[error,setError]=useState("");
 const sandbox=cfg.environment==="sandbox";
 const [erpTest,setErpTest]=useState(cfg.erpTest),[customerCode,setCustomerCode]=useState(""),[invoiceRows,setInvoiceRows]=useState<InvoiceRow[]>([]),[invoiceId,setInvoiceId]=useState("");
 const selected=invoiceRows.find(i=>String(i.id)===invoiceId);
 const canTest=sandbox&&enabled&&erpTest.enabled&&cfg.erpTestAllowed;
 const [showSecrets,setShowSecrets]=useState(false);
 const [s3Order,setS3Order]=useState(""),[s3Status,setS3Status]=useState(""),[s3Report,setS3Report]=useState("");
 useEffect(()=>{try{const saved=sessionStorage.getItem("jupiter-bkash-s3-order");if(saved)setS3Order(saved);}catch{}},[]);
 const s3Popup=useRef<Window|null>(null);
 async function runS3(){
  if(!sandbox||!enabled||busy)return;
  setBusy(true);setError("");setS3Status("");
  if(!s3Order){try{s3Popup.current=window.open("about:blank","_blank");if(s3Popup.current)s3Popup.current.opener=null;}catch{}}

  try{
   const op=s3Order?"sandbox-evidence-finish":"sandbox-evidence-start";
   const res=await fetch("/api/payments/bkash-v2/"+op,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(s3Order?{merchantInvoiceNumber:s3Order}:{amount})});
   const result=await res.json() as Record<string,unknown>;
   if(!res.ok){s3Popup.current?.close();s3Popup.current=null;setError(String(result.errorMessageEn??"S-3 operation not confirmed; check history before retrying."));return;}
   if(op==="sandbox-evidence-start"){
    if(typeof result.merchantInvoiceNumber!=="string"||typeof result.checkoutUrl!=="string")throw Error("Invalid S-3 checkout");
    setS3Order(result.merchantInvoiceNumber);setOrder(result.merchantInvoiceNumber);setCheckout(result.checkoutUrl);
    try{const url=new URL(result.checkoutUrl);if(url.protocol==="https:"&&s3Popup.current)s3Popup.current.location.replace(url.href);else s3Popup.current?.close();}catch{s3Popup.current?.close();}finally{s3Popup.current=null;}
    try{sessionStorage.setItem("jupiter-bkash-s3-order",result.merchantInvoiceNumber);}catch{}
    setS3Status("Open the bKash Sandbox checkout and authorize with the test wallet. Then return here and continue.");
   }else{
    const json=JSON.stringify(result.report??result,null,2);
    setOutput(json);setS3Report(json);
    if(result.needsAuthorization){if(typeof result.checkoutUrl==="string")setCheckout(result.checkoutUrl);setS3Status("Sandbox payment is not yet verified. Complete checkout and continue; do not pay twice.");return;}
    setS3Status("S-3 evidence ready. Refund status: "+String(result.refundStatus??"unknown")+". Check operation coverage before emailing.");
    try{await navigator.clipboard.writeText(json);setS3Status(v=>v+" JSON copied.");}catch{setS3Status(v=>v+" Use Copy JSON below.");}
   }
  }catch{s3Popup.current?.close();s3Popup.current=null;setError("S-3 request not confirmed. Check transaction history; do not repeat an uncertain payment.");}finally{setBusy(false);}
 }
 async function call(op:string,body:Record<string,unknown>={}){
  setBusy(true);setError("");
  try{
   const res=await fetch("/api/payments/bkash-v2/"+op,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
   const raw:unknown=await res.json();setOutput(JSON.stringify(raw,null,2)??"");
   const result=raw!==null&&typeof raw==="object"?raw as Record<string,unknown>:{};
   if(!res.ok){setError(typeof result.errorMessageEn==="string"&&result.errorMessageEn||"Request failed");return;}
   if(op==="sandbox-evidence-export")setS3Report(JSON.stringify(raw,null,2));
   if(op==="settings"){if(typeof result.enabled!=="boolean")throw Error("Unexpected settings response");setEnabled(result.enabled);}
   if(op==="mode"||op==="credentials")location.reload();
   if(op==="erp-test-control"){
    if(typeof result.enabled!=="boolean"||typeof result.count!=="number"||typeof result.approved!=="boolean")throw Error("Unexpected test control response");
    setErpTest({enabled:result.enabled,count:result.count,approved:result.approved});setInvoiceRows([]);setInvoiceId("");
   }
   if(op==="erp-test-invoices"){
    if(!Array.isArray(result.invoices)||!result.invoices.every(invoiceRow))throw Error("Unexpected invoice response");
    setInvoiceRows(result.invoices);setInvoiceId(String(result.invoices[0]?.id??""));
   }
   if(op==="query"&&typeof result.trxId==="string"&&result.trxId)setTrx(result.trxId);
   if(op==="demo"){
    if(typeof result.invoiceId!=="string"||typeof result.customerCode!=="string"||typeof result.amount!=="string")throw Error("Unexpected demo response");
    setDemo({invoiceId:result.invoiceId,customerCode:result.customerCode,amount:result.amount});setCheckout("");setOrder("");
   }
   if(op==="create"){
    if(typeof result.merchantInvoiceNumber!=="string")throw Error("Unexpected create response");
    setOrder(result.merchantInvoiceNumber);setCheckout(typeof result.checkoutUrl==="string"?result.checkoutUrl:"");
   }
  }catch{setError("Request failed; check payment history before retrying.");}finally{setBusy(false);}
 }
 const button="rounded border px-3 py-2 text-sm disabled:opacity-50";
 return <main className="pg-v2-workspace mx-auto max-w-5xl space-y-4 p-4">
  <header><h1 className="text-xl font-semibold">bKash Tokenized Checkout V2</h1><p>Without Agreement · Separate from PayBill v1.4</p></header>
  <div className="pg-workspace grid gap-4 lg:grid-cols-2">
   <section className="pg-panel rounded border p-4 space-y-3">
    <h2 className="font-semibold">Gateway Information</h2>
    <fieldset className="pg-radio flex flex-wrap gap-2"><legend>Environment</legend>
     {(["sandbox","live"] as const).map(mode=><label key={mode}><input type="radio" name="bkash-v2-environment" checked={cfg.environment===mode} disabled={busy||!cfg.migrated||mode==="live"&&!cfg.liveApproved} onChange={()=>void call("mode",{environment:mode})}/>{mode==="sandbox"?"Sandbox":"Live / Production"+(!cfg.liveApproved?" (Locked)":"")}</label>)}
    </fieldset>
    <label className="block">Gateway Type<select className="block w-full rounded border p-2" defaultValue="without"><option value="without">bKash Tokenized API (Without Agreement)</option><option value="with" disabled>With Agreement (not enabled)</option></select></label>
    {(["sandbox","live"] as const).map(mode=><details key={mode} open={mode===cfg.environment} className="rounded border p-3"><summary className="font-semibold cursor-pointer">{mode==="sandbox"?"Sandbox credentials":"Production credentials"} · {cfg.profiles[mode].configured?"Configured":"Missing"}</summary><form className="pg-field-grid grid gap-2 mt-2" autoComplete="off" onSubmit={ev=>{ev.preventDefault();const data=Object.fromEntries(new FormData(ev.currentTarget));void call("credentials",{...data,environment:mode});}}>
     {([["appKey","App Key"],["appSecret","App Secret"],["username","Username"],["password","Password"]] as const).map(([k,label])=><label key={k} className="block text-sm">{label}<input required name={k} className="block w-full rounded border p-2" autoComplete="new-password" spellCheck={false} autoCapitalize="none" type={showSecrets?"text":"password"} disabled={mode==="live"&&!cfg.liveApproved}/></label>)}
     <div className="pg-full-field flex flex-wrap gap-2"><button type="button" className={button} onClick={()=>setShowSecrets(v=>!v)}>{showSecrets?"Hide":"Show"} typed values</button>
     <button type="submit" className={button+" pg-primary"} disabled={busy||enabled||!cfg.vaultReady||!cfg.migrated||mode==="live"&&!cfg.liveApproved}>Save encrypted credentials</button>
     <button type="button" className={button} disabled={busy||mode==="live"&&!cfg.liveApproved} onClick={()=>call("connection",{environment:mode})}>Test Connection</button></div>
    </form></details>)}
    {sandbox&&<div className="flex flex-wrap gap-2"><button className={button+" pg-primary"} disabled={busy||!enabled} onClick={()=>{if(s3Order||window.confirm("Create and refund a dedicated synthetic Sandbox payment?")){void runS3();document.getElementById("bkash-s3-evidence")?.scrollIntoView({block:"start"});}}}> {s3Order?"Continue S-3":"Run Sandbox S-3 Tests (6 APIs)"} </button><button className={button} disabled={!s3Report} onClick={()=>navigator.clipboard.writeText(s3Report).catch(()=>setError("Copy failed; select the report manually."))}>Copy S-3 Report</button></div>}
    <p className="pg-muted">Master OFF before changing credentials. Saved secrets are never returned to the browser.</p>
   </section>
   <div className="pg-right grid gap-3 content-start">
    <section className="pg-panel rounded border p-4 space-y-2">
     <h2 className="font-semibold">Payment Enabling/Disabling Status</h2>
     <fieldset className="pg-radio flex flex-wrap gap-2"><legend>Master switch</legend><label><input type="radio" checked={enabled} disabled={busy||!cfg.migrated||!cfg.runtimeEnabled||(!sandbox&&!cfg.liveApproved)} onChange={()=>{if(sandbox)void call("settings",{enabled:true});else if(window.prompt("Only after written owner approval, type APPROVE V2 LIVE")==="APPROVE V2 LIVE")void call("settings",{enabled:true,confirmation:"APPROVE V2 LIVE"});}}/>Payment Enabled</label><label><input type="radio" checked={!enabled} disabled={busy||!cfg.migrated||!cfg.runtimeEnabled} onChange={()=>void call("settings",{enabled:false})}/>Payment Disabled</label></fieldset>
     <p>Master OFF stops new checkout and ERP Sandbox settlement. Previously authorized Live transactions may still be verified.</p><p>Pending payments must be resolved before switching environments; the new mode starts OFF.</p>
    </section>
    <section className="pg-panel rounded border p-4 space-y-2"><h2 className="font-semibold">Activation and Expiry Date</h2><p>Global V2 credentials are not branch merchant accounts. Validity dates apply to branch-scoped merchant drafts only.</p><a className="pg-sv-link underline" href="/payments?provider=bkash">Manage branch merchant validity</a></section>
   </div>
  </div>
  {sandbox&&cfg.erpTestAllowed&&<section className="rounded border p-4 space-y-3">
   <h2 className="font-semibold">ERP Sandbox — বর্তমান টেস্ট ক্লায়েন্ট</h2>
   <p>প্রথমবার ON করলে এখনকার অনুমোদিত ক্লায়েন্টদের তালিকা সংরক্ষিত হবে; নতুন ক্লায়েন্ট স্বয়ংক্রিয়ভাবে যুক্ত হবে না। সফল পরীক্ষায় আসল ERP ইনভয়েস Paid এবং মেয়াদ আপডেট হবে। লেজারে Sandbox হিসেবে আলাদা রেকর্ড থাকবে।</p>
   <div className="flex flex-wrap gap-2 items-center"><button className={button} disabled={busy||!cfg.migrated} onClick={()=>{if(erpTest.enabled)void call("erp-test-control",{enabled:false});else if(window.confirm("বর্তমান ক্লায়েন্টগুলো শুধুই টেস্ট ক্লায়েন্ট? সফল Sandbox পেমেন্টে ERP বিল Paid হবে।"))void call("erp-test-control",{enabled:true,confirmation:"APPROVE EXISTING TEST CLIENTS"});}}>ERP Sandbox {erpTest.enabled?"ON":"OFF"}</button><span>{erpTest.count} অনুমোদিত ক্লায়েন্ট</span></div>
   <label className="block">Customer Code <input value={customerCode} onChange={ev=>{setCustomerCode(ev.target.value);setInvoiceRows([]);setInvoiceId("");}} className="rounded border p-2" /></label>
   <button disabled={busy||!canTest||!customerCode.trim()} className={button} onClick={()=>call("erp-test-invoices",{customerCode})}>Find unpaid invoices</button>
   {invoiceRows.length>0&&<label className="block">Invoice <select value={invoiceId} onChange={ev=>setInvoiceId(ev.target.value)} className="rounded border p-2"><option value="">Select</option>{invoiceRows.map(i=><option key={i.id} value={i.id}>{i.invoice_number} — ৳{(i.due/100).toFixed(2)}</option>)}</select></label>}
   <button className={button} disabled={busy||!canTest||!selected} onClick={()=>selected&&call("create",{erpTest:true,customerCode:customerCode.trim(),invoiceId:selected.id,amount:(selected.due/100).toFixed(2)})}>Start ERP Sandbox payment</button>
   {checkout&&<a className="block underline" href={checkout} target="_blank" rel="noreferrer">Open bKash Sandbox Checkout</a>}
   <p className="text-sm">Sandbox refund শুধু provider-এর টেস্ট টাকা ফেরত দেয়; ERP Paid রেকর্ড স্বয়ংক্রিয়ভাবে বাতিল করে না।</p>
  </section>}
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
  <section id="bkash-s3-evidence" className="rounded border p-4 space-y-3">
   <h2 className="font-semibold">History ও S-3 evidence</h2>
   {sandbox&&<div className="rounded border p-3 space-y-2"><h3 className="font-semibold">S-3 Sandbox test runner</h3><p>Dedicated synthetic invoice only. Runs token connection and Create; bKash checkout requires manual wallet authorization. Continue for Query, Search, Refund and Refund Status; Execute evidence comes from the verified callback. Never updates ERP customer bills and never forces a new Grant Token.</p>
    <label className="block">S-3 merchant invoice number (resume)<input className="rounded border p-2 w-full" value={s3Order} onChange={ev=>{setS3Order(ev.target.value);setS3Report("");try{sessionStorage.setItem("jupiter-bkash-s3-order",ev.target.value);}catch{}}}/></label>
    <div className="flex flex-wrap gap-2"><button className={button} disabled={busy||!enabled} onClick={()=>{if(s3Order||window.confirm("Create a synthetic Sandbox payment and refund only that test transaction?"))void runS3();}}>{s3Order?"Continue S-3 (Query, Search, Refund)":"Run Sandbox S-3 Tests (6 APIs)"}</button><button className={button} disabled={busy||!s3Order} onClick={()=>call("sandbox-evidence-export",{merchantInvoiceNumber:s3Order})}>Refresh S-3 Report</button></div>
    {checkout&&s3Order&&<a className="block underline" href={checkout} target="_blank" rel="noreferrer">Open bKash Sandbox Checkout</a>}
    {s3Status&&<p role="status">{s3Status}</p>}<button className={button} disabled={!s3Report} onClick={()=>navigator.clipboard.writeText(s3Report).catch(()=>setError("Copy failed; select the report manually."))}>Copy S-3 Report</button><button className={button} disabled={busy||!s3Order} onClick={()=>{if(window.confirm("Start a separate test run? Keep the previous invoice number for evidence; do not repeat an uncertain payment.")){setS3Order("");setS3Report("");setCheckout("");setS3Status("");try{sessionStorage.removeItem("jupiter-bkash-s3-order");}catch{}}}}>New S-3 Run</button>
   </div>}
   <div className="flex flex-wrap gap-2"><button className={button} disabled={busy} onClick={()=>call("history")}>Transaction history</button><button className={button} disabled={busy||!sandbox} onClick={()=>call("logs")}>Sandbox Request / Response JSON</button><button className={button} disabled={!output} onClick={()=>navigator.clipboard.writeText(output).catch(()=>setError("Copy failed; select the JSON manually."))}>Copy JSON</button></div>
   {error&&<p role="alert" className="text-red-600">{error}</p>}{busy&&<p role="status">Processing…</p>}
   {output&&<pre className="max-h-96 overflow-auto whitespace-pre-wrap break-all rounded border p-3 text-xs">{output}</pre>}
  </section>
 </main>;
}
