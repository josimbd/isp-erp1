import {useEffect,useState} from "react";

type Gateway="bkash"|"nagad"|"upay"|"sslcommerz";
type Choice="bkash"|"nagad"|"upay"|"sslcommerz"|"paybill";
export type PaybillContract={v14:{environment:string|null;intake:boolean;origins:string[];formats:string[];referenceFields:string[];operations:{op:string;path:string;requestFields:string[];replyFields:string[]}[]};legacy:{queryEnvironment:string|null;paymentEnvironment:string|null;endpoints:{name:string;url:string}[]}};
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

const mode=(v:string|null)=>v==="live"?"Live (production)":v==="sandbox"?"Sandbox":"Not set";
/** Plain English text to paste into a reply to the gateway team. Built only
 * from redacted evidence and ids; no credential, token or secret is included. */
export function uatEmailText(run:UatRun,host:string){
 const lines=["Dear "+gatewayLabel[run.gateway]+" team,","","Please find our UAT results below.","",
  "Merchant system: JupiterBD ERP ("+host+")","Gateway: "+gatewayLabel[run.gateway],"Environment: "+mode(run.environment),"Tested at: "+run.at,"Overall status: "+run.status,""];
 const ids=Object.entries(run.ids);
 if(ids.length){lines.push("References:");for(const [k,v] of ids)lines.push("- "+k+": "+v);lines.push("");}
 if(run.coverage.length){lines.push("Test cases:");run.coverage.forEach((c,i)=>lines.push((i+1)+". "+c.operation+": "+(c.httpSuccess?"Passed":c.recorded?"Failed":"Not run")));lines.push("");}
 if(run.steps.length){lines.push("API calls:");run.steps.forEach((s,i)=>lines.push((i+1)+". "+(s.at??"")+" "+s.name+" (HTTP "+(s.http??"-")+")"));lines.push("");}
 lines.push("The full request and response log is attached as the UAT report.","","Kind regards,");
 return lines.join("\n");
}
export function paybillEmailText(c:PaybillContract,host:string){
 const lines=["Dear bKash PayBill team,","","Please find our PayBill integration details below.","","Merchant system: JupiterBD ERP ("+host+")",""];
 const v=c.v14;
 if(v.origins.length){
  lines.push("PayBill v1.4 receiver · Environment: "+mode(v.environment)+(v.intake?"":" (intake currently off)"),"Request format: HTTP POST, "+v.formats.join(" or "),"Bill reference field: one of "+v.referenceFields.join(", "),"");
  for(const o of v.operations){
   lines.push(o.op+":");for(const origin of v.origins)lines.push("  URL: "+origin+o.path);
   lines.push("  Request fields: "+o.requestFields.join(", "),"  Response fields: "+o.replyFields.join(", "),"");
  }
  lines.push("UserName, Password and keyValue are shared separately through a secure channel.","");
 }
 if(c.legacy.endpoints.length){
  lines.push("Bill query and payment endpoints (query: "+mode(c.legacy.queryEnvironment)+", payment: "+mode(c.legacy.paymentEnvironment)+"):");
  for(const x of c.legacy.endpoints)lines.push("- "+x.name+": POST "+x.url);lines.push("");
 }
 if(!v.origins.length&&!c.legacy.endpoints.length)lines.push("PayBill receiver addresses are not set up yet on our side.","");
 lines.push("Kind regards,");
 return lines.join("\n");
}

/** Owner test bench for every payment gateway. Actions call each gateway
 * module's own test API, so its permission, licence, sandbox-only and
 * settlement checks apply unchanged. Live actions here only read. */
export function SystemHubGatewayUat({bn}:{bn:boolean}){
 const tr=(en:string,bangla:string)=>bn?bangla:en;
 const [pick,setPick]=useState<Choice>("bkash"),gateway:Gateway=pick==="paybill"?"bkash":pick,[paybill,setPaybill]=useState<PaybillContract|null>(null),[environment,setEnvironment]=useState<Environment>("sandbox");
 const [profiles,setProfiles]=useState<Profile[]>([]),[profileId,setProfileId]=useState(""),[amount,setAmount]=useState("10.00");
 const [run,setRun]=useState<UatRun|null>(null),[recent,setRecent]=useState<Json[]>([]),[report,setReport]=useState<UatRun[]>([]);
 const [lookup,setLookup]=useState(""),[busy,setBusy]=useState(false),[notice,setNotice]=useState<{text:string;bad:boolean}|null>(null);
 const live=environment==="live";
 const pp="/api/payments/provider-profile/",bk="/api/payments/bkash-v2/";
 const choices=profiles.filter(p=>p.environment==="sandbox"&&(gateway==="nagad"?p.provider==="nagad"||p.provider==="NAGAD_CHECKOUT":gateway==="sslcommerz"&&p.provider==="sslcommerz"));

 useEffect(()=>{void post(pp+"uat-profiles").then(v=>{setProfiles(Array.isArray(v.profiles)?v.profiles as Profile[]:[]);setPaybill(v.paybill&&typeof v.paybill==="object"?v.paybill as PaybillContract:null);}).catch(()=>setProfiles([]));},[]);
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

 async function copy(body:string){
  try{await navigator.clipboard.writeText(body);setNotice({text:tr("Copied. Paste it into your email reply.","কপি হয়েছে। ইমেইলের রিপ্লাইতে পেস্ট করুন।"),bad:false});}
  catch{setNotice({text:tr("This browser blocked copying. Use Download instead.","এই ব্রাউজারে কপি বন্ধ। Download ব্যবহার করুন।"),bad:true});}
 }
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
   <label>{tr("Gateway","গেটওয়ে")}<select value={pick} disabled={busy} onChange={e=>setPick(e.target.value as Choice)}>{(Object.keys(gatewayLabel) as Gateway[]).map(g=><option key={g} value={g}>{gatewayLabel[g]}</option>)}<option value="paybill">bKash PayBill</option></select></label>
   <label>{tr("Mode","মোড")}<select value={environment} disabled={busy||pick!=="bkash"} onChange={e=>setEnvironment(e.target.value as Environment)}><option value="sandbox">{tr("Sandbox","স্যান্ডবক্স")}</option><option value="live">{tr("Live","লাইভ")}</option></select></label>
   {pick==="bkash"&&!live&&<label>{tr("Amount (৳)","পরিমাণ (৳)")}<input inputMode="decimal" value={amount} onChange={e=>setAmount(e.target.value.trim())}/></label>}
   {(gateway==="nagad"||gateway==="sslcommerz")&&<label>{tr("Saved Sandbox profile","সেভ করা স্যান্ডবক্স প্রোফাইল")}<select value={profileId} onChange={e=>setProfileId(e.target.value)}>{choices.length?choices.map(p=><option key={p.id} value={p.id}>{p.name}</option>):<option value="">{tr("None saved","কোনোটা সেভ নেই")}</option>}</select></label>}
  </div>

  {pick==="paybill"?<div className="hub-uat-run">
   <h4>bKash PayBill</h4>
   <p className="hub-px-muted">{tr("bKash calls these addresses on this ERP. The details come from this installation's settings.","bKash এই ERP-র এই ঠিকানাগুলোতে কল করে। তথ্যগুলো এই ইনস্টলেশনের সেটিং থেকে নেওয়া।")}</p>
   {paybill?<pre className="hub-uat-pre">{paybillEmailText(paybill,location.host)}</pre>:<p>{tr("Loading…","লোড হচ্ছে…")}</p>}
   <div className="hub-gw-actions"><button type="button" className="hub-3d" disabled={!paybill} onClick={()=>paybill&&void copy(paybillEmailText(paybill,location.host))}>{tr("Copy for email","ইমেইলের জন্য কপি")}</button></div>
  </div>:<>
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
  </>}
  {notice&&<p className={"hub-notice"+(notice.bad?" hub-px-bad":"")} role={notice.bad?"alert":"status"}>{notice.text}</p>}

  {run&&pick!=="paybill"&&<div className="hub-uat-run">
   <h4>{gatewayLabel[run.gateway]} · {run.environment==="live"?tr("Live","লাইভ"):tr("Sandbox","স্যান্ডবক্স")} · <span className={/fail|error|review|reject/i.test(run.status)?"hub-px-bad":"hub-px-good"}>{run.status}</span></h4>
   {Object.keys(run.ids).length>0&&<dl className="hub-uat-ids">{Object.entries(run.ids).map(([k,v])=><div key={k}><dt>{k}</dt><dd><code>{v}</code></dd></div>)}</dl>}
   {run.coverage.length>0&&<ul className="hub-uat-cover">{run.coverage.map(c=><li key={c.operation} className={c.httpSuccess?"hub-px-good":c.recorded?"hub-px-bad":"hub-px-muted"}>{c.httpSuccess?"✓":c.recorded?"✗":"○"} {c.operation}</li>)}</ul>}
   <div className="hub-gw-actions"><button type="button" className="hub-3d" onClick={()=>void copy(uatEmailText(run,location.host))}>{tr("Copy for email","ইমেইলের জন্য কপি")}</button><button type="button" className="hub-secondary" onClick={()=>void copy(uatReportText([run],location.host))}>{tr("Copy full log","পুরো লগ কপি")}</button></div>
   {run.steps.map((s,i)=><details key={i} className="hub-metric"><summary>{s.name} · HTTP {s.http??"—"}{s.at?" · "+new Date(s.at).toLocaleTimeString(bn?"bn-BD":"en-GB"):""}</summary><pre className="hub-uat-pre">{"request: "+JSON.stringify(s.request,null,2)+"\n\nresponse: "+JSON.stringify(s.response,null,2)}</pre></details>)}
  </div>}

  {recent.length>0&&pick!=="paybill"&&<div className="hub-table-wrap"><table className="hub-table hub-gw-table"><caption>{tr("Recent tests","সাম্প্রতিক টেস্ট")}</caption>
   <thead><tr><th scope="col">{tr("Reference","রেফারেন্স")}</th><th scope="col">{tr("Status","অবস্থা")}</th><th scope="col">trxID</th><th scope="col"><span className="sr-only">{tr("Open","খুলুন")}</span></th></tr></thead>
   <tbody>{recent.slice(0,20).map((h,i)=>{const id=text(h.merchant_invoice_number)??text(h.orderId)??text(h.txnId)??"—";return <tr key={i}><th scope="row"><code>{id}</code></th><td>{text(h.status)??"—"}</td><td>{text(h.trx_id)??text(h.trxId)??"—"}</td>
    <td>{gateway==="bkash"?<button type="button" className="hub-secondary" disabled={busy||id==="—"} onClick={()=>void act(tr("Queried","Query হয়েছে"),()=>post(bk+"query",{merchantInvoiceNumber:id,environment}))}>{tr("Query","Query")}</button>:<button type="button" className="hub-secondary" onClick={()=>open(h)}>{tr("Open","খুলুন")}</button>}</td></tr>;})}</tbody></table></div>}
  {report.length>0&&<p className="hub-px-muted">{tr("In the report: ","রিপোর্টে আছে: ")}{report.map(r=>gatewayLabel[r.gateway]+" "+r.environment+" ("+r.status+")").join(", ")}</p>}
 </section>;
}
