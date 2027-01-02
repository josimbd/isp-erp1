import {useEffect,useState} from "react";

type Gateway="bkash"|"nagad"|"upay"|"sslcommerz";
type Environment="sandbox"|"live";
type Profile={id:string;provider:string;environment:string;name:string};
type Step={name:string;http:number|null;at:string|null;request:unknown;response:unknown};
type Coverage={operation:string;recorded:boolean;httpSuccess:boolean};
export type UatRun={gateway:Gateway;environment:Environment;status:string;ids:Record<string,string>;checkoutUrl:string|null;steps:Step[];coverage:Coverage[];at:string};
type Json=Record<string,unknown>;

const gatewayLabel:Record<Gateway,string>={bkash:"bKash Tokenized",nagad:"Nagad",upay:"UPay",sslcommerz:"SSLCOMMERZ"};
const idFields=["merchantInvoiceNumber","paymentId","trxId","orderId","paymentReferenceId","txnId","invoiceId","reference","refundStatus","amount"];
const text=(v:unknown)=>typeof v==="string"||typeof v==="number"?String(v):null;

async function post(path:string,body:Json={}):Promise<Json>{
 const r=await fetch(path,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
 const data=await r.json().catch(()=>null) as Json|null;
 if(!r.ok||!data||typeof data.error==="string")throw Error(typeof data?.error==="string"?data.error:"HTTP_"+r.status);
 return data;
}
/** Each gateway module already redacts its own request and response evidence;
 * this only reshapes it so every gateway reads the same in the report. */
export function normalizeRun(gateway:Gateway,environment:Environment,v:Json):UatRun{
 const r=(v.report??v.run??v) as Json;
 const ids:Record<string,string>={};
 for(const k of idFields){const x=text(r[k])??text(v[k]);if(x)ids[k]=x;}
 const rawSteps=Array.isArray(r.evidence)?r.evidence:Array.isArray(r.steps)?r.steps:[];
 const steps=rawSteps.filter((s):s is Json=>!!s&&typeof s==="object").map(s=>({name:text(s.operation)??text(s.step)??"step",http:typeof s.httpStatus==="number"?s.httpStatus:null,at:text(s.at),request:s.request??null,response:s.response??null}));
 const coverage=Array.isArray(r.coverage)?(r.coverage as Coverage[]).filter(c=>c&&typeof c.operation==="string"):[];
 const checkoutUrl=text(v.checkoutUrl)??text(r.checkoutUrl);
 return {gateway,environment,status:v.needsAuthorization===true?"waiting_for_payment":text(r.status)??"unknown",ids,checkoutUrl:checkoutUrl&&/^https:\/\//.test(checkoutUrl)?checkoutUrl:null,steps,coverage,at:new Date().toISOString()};
}
export function uatReportText(runs:UatRun[],host:string){
 const lines=["Payment gateway UAT report","Installation: "+host,"Generated: "+new Date().toISOString(),""];
 for(const run of runs){
  lines.push("== "+gatewayLabel[run.gateway]+" · "+run.environment+" · "+run.status+" · "+run.at);
  for(const [k,v] of Object.entries(run.ids))lines.push("  "+k+": "+v);
  for(const c of run.coverage)lines.push("  ["+(c.httpSuccess?"PASS":c.recorded?"FAIL":"NOT RUN")+"] "+c.operation);
  for(const s of run.steps)lines.push("  - "+(s.at??"")+" "+s.name+" HTTP "+(s.http??"-")+"\n    request: "+JSON.stringify(s.request)+"\n    response: "+JSON.stringify(s.response));
  lines.push("");
 }
 return lines.join("\n");
}

/** Owner test bench for every payment gateway. Actions call each gateway
 * module's own test API, so its permission, licence, sandbox-only and
 * settlement checks apply unchanged. Live actions here only read. */
export function SystemHubGatewayUat({bn}:{bn:boolean}){
 const tr=(en:string,bangla:string)=>bn?bangla:en;
 const [gateway,setGateway]=useState<Gateway>("bkash"),[environment,setEnvironment]=useState<Environment>("sandbox");
 const [profiles,setProfiles]=useState<Profile[]>([]),[profileId,setProfileId]=useState(""),[amount,setAmount]=useState("10.00");
 const [run,setRun]=useState<UatRun|null>(null),[recent,setRecent]=useState<Json[]>([]),[report,setReport]=useState<UatRun[]>([]);
 const [lookup,setLookup]=useState(""),[busy,setBusy]=useState(false),[notice,setNotice]=useState<{text:string;bad:boolean}|null>(null);
 const live=environment==="live";
 const pp="/api/payments/provider-profile/",bk="/api/payments/bkash-v2/";
 const choices=profiles.filter(p=>p.environment==="sandbox"&&(gateway==="nagad"?p.provider==="nagad"||p.provider==="NAGAD_CHECKOUT":gateway==="sslcommerz"&&p.provider==="sslcommerz"));

 useEffect(()=>{void post(pp+"uat-profiles").then(v=>setProfiles(Array.isArray(v.profiles)?v.profiles as Profile[]:[])).catch(()=>setProfiles([]));},[]);
 useEffect(()=>{setRun(null);setNotice(null);setLookup("");if(gateway!=="bkash")setEnvironment("sandbox");void loadHistory();},[gateway,environment]);
 useEffect(()=>{if(!choices.some(p=>p.id===profileId))setProfileId(choices[0]?.id??"");},[gateway,profiles]);

 async function loadHistory(){
  try{
   const v=gateway==="bkash"?await post(bk+"history",{environment}):gateway==="nagad"?await post(pp+"sandbox-history"):gateway==="upay"?await post(pp+"upay-history"):null;
   setRecent(Array.isArray(v)?v as Json[]:Array.isArray(v?.runs)?v!.runs as Json[]:[]);
  }catch{setRecent([]);}
 }
 const sameRun=(a:UatRun,b:UatRun)=>["merchantInvoiceNumber","orderId","txnId","reference"].some(k=>a.ids[k]&&a.ids[k]===b.ids[k]);
 async function act(label:string,call:()=>Promise<Json>){
  setBusy(true);setNotice(null);
  try{
   const result=normalizeRun(gateway,environment,await call());setRun(result);
   setReport(list=>[...list.filter(x=>!(x.gateway===result.gateway&&x.environment===result.environment&&sameRun(x,result))),result]);
   setNotice({text:label+" · "+result.status,bad:/fail|error|review|reject/i.test(result.status)});
   await loadHistory();
  }catch(e){setNotice({text:tr("Could not finish: ","সম্পন্ন করা যায়নি: ")+(e instanceof Error?e.message:"FAILED"),bad:true});}
  finally{setBusy(false);}
 }
 const ref=(k:string)=>run?.ids[k]??"";
 const sslBody={provider:"sslcommerz",global_id:profileId,environment:"sandbox"};

 const start=()=>act(tr("Test payment started","টেস্ট পেমেন্ট শুরু হয়েছে"),()=>gateway==="bkash"?post(bk+"sandbox-evidence-start",{amount}):gateway==="nagad"?post(pp+"sandbox-start",{profileId}):gateway==="upay"?post(pp+"upay-start",{kind:"synthetic"}):post(pp+"uniform-start",sslBody));
 const finish=()=>act(tr("Checked with the gateway","গেটওয়ের সাথে যাচাই হয়েছে"),()=>gateway==="bkash"?post(bk+"sandbox-evidence-finish",{merchantInvoiceNumber:ref("merchantInvoiceNumber")}):gateway==="nagad"?post(pp+"sandbox-verify",{orderId:ref("orderId")}):gateway==="upay"?post(pp+"upay-verify",{txnId:ref("txnId")}):post(pp+"uniform-verify",sslBody));
 const open=(row:Json)=>{const r=normalizeRun(gateway,environment,row);setRun(r);setNotice(null);};
 const startReady=!live&&(gateway==="bkash"?/^\d{1,4}(\.\d{1,2})?$/.test(amount):gateway==="upay"||!!profileId);
 const finishReady=!live&&!!run&&(gateway==="bkash"?!!ref("merchantInvoiceNumber"):gateway==="nagad"?!!ref("orderId"):gateway==="upay"?!!ref("txnId"):!!profileId&&!!ref("reference"));

 function download(kind:"txt"|"json"){
  const runs=report.length?report:run?[run]:[];
  const body=kind==="json"?JSON.stringify({title:"Payment gateway UAT report",installation:location.host,generatedAt:new Date().toISOString(),runs},null,2):uatReportText(runs,location.host);
  const url=URL.createObjectURL(new Blob([body],{type:kind==="json"?"application/json":"text/plain;charset=utf-8"}));
  const a=document.createElement("a");a.href=url;a.download="gateway-uat-"+new Date().toISOString().slice(0,10)+"."+kind;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
 }

 return <section className="hub-px hub-uat" aria-label={tr("Gateway tests & UAT","গেটওয়ে টেস্ট ও UAT")} data-menu-key="system-hub.gateway-uat">
  <div className="hub-px-head"><div><h3>{tr("Gateway tests & UAT","গেটওয়ে টেস্ট ও UAT")}</h3>
   <p>{tr("Run a test payment, check it with the gateway and download the report to send to the gateway team. Each step shows what was sent and received, with secrets hidden.","টেস্ট পেমেন্ট চালান, গেটওয়ের সাথে যাচাই করুন, তারপর রিপোর্ট ডাউনলোড করে গেটওয়ে টিমকে পাঠান। প্রতিটা ধাপে কী পাঠানো ও পাওয়া গেছে তা দেখা যায়, গোপন তথ্য লুকানো থাকে।")}</p></div>
   <div className="hub-gw-actions"><button type="button" className="hub-3d" disabled={!report.length&&!run} onClick={()=>download("txt")}>{tr("Download UAT report","UAT রিপোর্ট ডাউনলোড")}</button><button type="button" className="hub-secondary" disabled={!report.length&&!run} onClick={()=>download("json")}>JSON</button></div></div>

  <div className="hub-uat-bar">
   <label>{tr("Gateway","গেটওয়ে")}<select value={gateway} disabled={busy} onChange={e=>setGateway(e.target.value as Gateway)}>{(Object.keys(gatewayLabel) as Gateway[]).map(g=><option key={g} value={g}>{gatewayLabel[g]}</option>)}</select></label>
   <label>{tr("Mode","মোড")}<select value={environment} disabled={busy||gateway!=="bkash"} onChange={e=>setEnvironment(e.target.value as Environment)}><option value="sandbox">{tr("Sandbox","স্যান্ডবক্স")}</option><option value="live">{tr("Live","লাইভ")}</option></select></label>
   {gateway==="bkash"&&!live&&<label>{tr("Amount (৳)","পরিমাণ (৳)")}<input inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value.trim())}/></label>}
   {(gateway==="nagad"||gateway==="sslcommerz")&&<label>{tr("Saved Sandbox profile","সেভ করা স্যান্ডবক্স প্রোফাইল")}<select value={profileId} onChange={e=>setProfileId(e.target.value)}>{choices.length?choices.map(p=><option key={p.id} value={p.id}>{p.name}</option>):<option value="">{tr("None saved","কোনোটা সেভ নেই")}</option>}</select></label>}
  </div>

  {live?<div className="hub-notice hub-uat-live" role="note"><strong>{tr("Live mode: real accounts.","লাইভ মোড: আসল অ্যাকাউন্ট।")}</strong> {tr("Here you can only look up live payments; no money moves. Live test payments run from the bKash page with its own approval, and live refunds stay off in this installation.","এখানে শুধু লাইভ পেমেন্ট খোঁজা যায়, কোনো টাকা নড়ে না। লাইভ টেস্ট পেমেন্ট bKash পাতা থেকে তার নিজের অনুমোদন দিয়ে চলে, আর এই ইনস্টলেশনে লাইভ রিফান্ড বন্ধ আছে।")}</div>
   :<div className="hub-gw-actions">
    <button type="button" className="hub-3d" disabled={busy||!startReady} onClick={()=>void start()}>{tr("1. Start test payment","১. টেস্ট পেমেন্ট শুরু")}</button>
    {run?.checkoutUrl&&<a className="hub-secondary hub-uat-link" href={run.checkoutUrl} target="_blank" rel="noopener noreferrer">{tr("2. Pay in the gateway page ↗","২. গেটওয়ের পাতায় পেমেন্ট করুন ↗")}</a>}
    <button type="button" className="hub-3d" disabled={busy||!finishReady} onClick={()=>void finish()}>{gateway==="bkash"?tr("3. Query, search, refund & refund status","৩. Query, search, refund ও refund status"):tr("3. Query / verify","৩. Query / যাচাই")}</button>
   </div>}
  {!live&&gateway==="bkash"&&<p className="hub-px-muted">{tr("Step 3 runs the gateway's query, search, refund and refund-status checks on this sandbox payment, once each.","৩ নম্বর ধাপ এই স্যান্ডবক্স পেমেন্টে গেটওয়ের query, search, refund ও refund status একবার করে চালায়।")}</p>}
  {gateway==="bkash"&&<form className="hub-gw-actions" onSubmit={e=>{e.preventDefault();const v=lookup.trim();void act(tr("Looked up","খোঁজা হয়েছে"),()=>/^[A-Z0-9]{8,12}$/.test(v)?post(bk+"search",{trxId:v,environment}):post(bk+"query",{merchantInvoiceNumber:v,environment}));}}>
   <label className="hub-uat-lookup">{tr("Look up by order number or trxID","অর্ডার নম্বর বা trxID দিয়ে খুঁজুন")}<input value={lookup} maxLength={80} onChange={e=>setLookup(e.target.value)}/></label>
   <button type="submit" className="hub-secondary" disabled={busy||!lookup.trim()}>{tr("Query","Query")}</button></form>}
  {notice&&<p className={"hub-notice"+(notice.bad?" hub-px-bad":"")} role={notice.bad?"alert":"status"}>{notice.text}</p>}

  {run&&<div className="hub-uat-run">
   <h4>{gatewayLabel[run.gateway]} · {run.environment==="live"?tr("Live","লাইভ"):tr("Sandbox","স্যান্ডবক্স")} · <span className={/fail|error|review|reject/i.test(run.status)?"hub-px-bad":"hub-px-good"}>{run.status}</span></h4>
   {Object.keys(run.ids).length>0&&<dl className="hub-uat-ids">{Object.entries(run.ids).map(([k,v])=><div key={k}><dt>{k}</dt><dd><code>{v}</code></dd></div>)}</dl>}
   {run.coverage.length>0&&<ul className="hub-uat-cover">{run.coverage.map(c=><li key={c.operation} className={c.httpSuccess?"hub-px-good":c.recorded?"hub-px-bad":"hub-px-muted"}>{c.httpSuccess?"✓":c.recorded?"✗":"○"} {c.operation}</li>)}</ul>}
   {run.steps.map((s,i)=><details key={i} className="hub-metric"><summary>{s.name} · HTTP {s.http??"—"}{s.at?" · "+new Date(s.at).toLocaleTimeString(bn?"bn-BD":"en-GB"):""}</summary><pre className="hub-uat-pre">{"request: "+JSON.stringify(s.request,null,2)+"\n\nresponse: "+JSON.stringify(s.response,null,2)}</pre></details>)}
  </div>}

  {recent.length>0&&<div className="hub-table-wrap"><table className="hub-table hub-gw-table"><caption>{tr("Recent tests","সাম্প্রতিক টেস্ট")}</caption>
   <thead><tr><th scope="col">{tr("Reference","রেফারেন্স")}</th><th scope="col">{tr("Status","অবস্থা")}</th><th scope="col">trxID</th><th scope="col"><span className="sr-only">{tr("Open","খুলুন")}</span></th></tr></thead>
   <tbody>{recent.slice(0,20).map((h,i)=>{const id=text(h.merchant_invoice_number)??text(h.orderId)??text(h.txnId)??"—";return <tr key={i}><th scope="row"><code>{id}</code></th><td>{text(h.status)??"—"}</td><td>{text(h.trx_id)??text(h.trxId)??"—"}</td>
    <td>{gateway==="bkash"?<button type="button" className="hub-secondary" disabled={busy||id==="—"} onClick={()=>void act(tr("Queried","Query হয়েছে"),()=>post(bk+"query",{merchantInvoiceNumber:id,environment}))}>{tr("Query","Query")}</button>:<button type="button" className="hub-secondary" onClick={()=>open(h)}>{tr("Open","খুলুন")}</button>}</td></tr>;})}</tbody></table></div>}
  {report.length>0&&<p className="hub-px-muted">{tr("In the report: ","রিপোর্টে আছে: ")}{report.map(r=>gatewayLabel[r.gateway]+" "+r.environment+" ("+r.status+")").join(", ")}</p>}
 </section>;
}
