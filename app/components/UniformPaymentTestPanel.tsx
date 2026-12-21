import {useEffect,useState} from "react";
export function ConfiguredField({configured}:{configured?:boolean}){
 return configured?<span className="pg-badge pg-sv-good" style={{marginInlineStart:6}}>Configured</span>:null;
}
export function providerStatus(configured: boolean|undefined,connected:boolean){
 return connected&&configured?"Connected":configured?"Configured · Pending Verify":"Not Configured";
}
export function UniformPaymentTestPanel({provider,profileId,environment,canEdit}:{provider:string;profileId?:string;environment:string;canEdit:boolean}){
 const [report,setReport]=useState<Record<string,unknown>|null>(null),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[checkout,setCheckout]=useState("");
 const request=async(op:string)=>{const r=await fetch("/api/payments/provider-profile/"+op,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({provider,global_id:profileId??"",environment:"sandbox"})});const d=await r.json() as {error?:string;report:Record<string,unknown>|null;checkoutUrl?:string};if(!r.ok)throw Error(d.error??"Request failed");return d;};
 useEffect(()=>{let current=true;setReport(null);setCheckout("");setNotice("");if(environment==="sandbox"&&canEdit)void request("uniform-history").then(d=>{if(current)setReport(d.report);}).catch(()=>{});return()=>{current=false;};},[provider,profileId,environment,canEdit]);
 const run=async(op:string)=>{setBusy(true);setNotice("");setCheckout("");try{const d=await request(op);setReport(d.report);if(typeof d.checkoutUrl==="string")setCheckout(d.checkoutUrl);}catch(e){setNotice(e instanceof Error?e.message:"Run failed");}finally{setBusy(false);}};
 if(environment!=="sandbox")return <p className="pg-muted">Select Sandbox to run a test. No live funds are used by this runner.</p>;
 const ssl=provider==="sslcommerz";
 return <section className="pg-panel pg-sv-stack" aria-label="Sandbox Test Runner"><h3>Sandbox Test Runner</h3><p className="pg-muted">{ssl?"Create a synthetic ৳10.00 checkout, authorize on SSLCOMMERZ Sandbox, then query the saved reference. No ERP invoice or settlement.":"Local synthetic readiness test only. Remote provider verification is pending."}</p>
 <div className="flex flex-wrap gap-2"><button type="button" disabled={!canEdit||busy||ssl&&!profileId} onClick={()=>void run("uniform-start")}>{ssl?"Create ৳10.00 test payment":"Run Sandbox Readiness Test"}</button>{ssl&&<button type="button" disabled={!canEdit||busy||!report?.reference} onClick={()=>void run("uniform-verify")}>Verify / Query Payment</button>}<button type="button" disabled={!report} onClick={()=>{if(report)void navigator.clipboard.writeText(JSON.stringify(report,null,2)).then(()=>setNotice("Copied JSON")).catch(()=>setNotice("Copy failed"));}}>Copy Report (JSON)</button></div>
 {checkout&&<a href={checkout} target="_blank" rel="noopener noreferrer" className="pg-sv-link">Open Sandbox Checkout →</a>}
 {notice&&<p role="status">{notice}</p>}{report&&<details open><summary>Saved Sandbox Test Report · {String(report.status??"")}</summary><pre className="overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(report,null,2)}</pre></details>}</section>;
}
