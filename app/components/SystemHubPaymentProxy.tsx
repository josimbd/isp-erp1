import {useEffect,useMemo,useState} from "react";
import {Link} from "react-router";
import type {RelayProfile} from "../lib/payment-gateway-relay.server";
import type {RelayAdapter,RelayAudit,RelayProxy,RelaySupport} from "../lib/payment-relay-center.server";
import type {EgressRow} from "../lib/payment-egress-log.server";

type Health={reachable:boolean;checkedAt:number;ip?:string;http?:number;latencyMs?:number;error?:string};
type Approval={origin:string;challenge:string;verified:boolean};
type Overview={profiles:RelayProfile[];approvals:Approval[];health:(Health|null)[];adapters:RelayAdapter[];proxies:RelayProxy[];deployment:{proxyOrigins:string[];tunnelOrigins:string[]};nagadEgress:string[];audit:RelayAudit[];egress:EgressRow[]};
type Answer=Omit<Partial<Overview>,"health">&{ok?:boolean;error?:string;note?:string;health?:Health|(Health|null)[];approval?:Approval};
type Draft=RelayProfile&{label:string};
type Row={key:string;label:string;environment:RelayProfile["environment"];support:RelaySupport;expectedOrigin:string|null;profile:RelayProfile|null;health:Health|null};

async function call(op:string,payload:Record<string,unknown>={}):Promise<Answer>{
 const r=await fetch("/api/payments/provider-profile/relay-"+op,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),cache:"no-store"});
 const data=await r.json().catch(()=>null) as Answer|null;
 if(r.status===403)throw Error("PERMISSION");
 if(!r.ok||!data?.ok)throw Error(data?.error??"RELAY_REQUEST_FAILED");
 return data;
}

/** Owner control for every payment gateway's outbound route: relay on/off,
 * provider address, proxy nodes, expected public IPv4 and last health check.
 * Saving and switching use the payment module's own relay API, so its
 * permission, tenant and proxy-approval checks apply unchanged. */
export function SystemHubPaymentProxy({bn}:{bn:boolean}){
 const tr=(en:string,bangla:string)=>bn?bangla:en;
 const [data,setData]=useState<Overview|null>(null),[draft,setDraft]=useState<Draft|null>(null),[ipText,setIpText]=useState("");
 const [nodeOrigin,setNodeOrigin]=useState(""),[approval,setApproval]=useState<Approval|null>(null);
 const [busy,setBusy]=useState(false),[egressFilter,setEgressFilter]=useState(""),[notice,setNotice]=useState<{text:string;bad:boolean}|null>(null),[denied,setDenied]=useState(false);
 const when=(v:number|string|null|undefined)=>v?new Date(typeof v==="string"&&!/Z$|[+-]\d\d:\d\d$/.test(v)?v.replace(" ","T")+"Z":v).toLocaleString(bn?"bn-BD":"en-GB"):"—";
 const supportText:Record<RelaySupport,string>={relay:tr("Can use relay","রিলে ব্যবহার করতে পারে"),dedicated:tr("Own fixed connection","নিজস্ব নির্দিষ্ট সংযোগ"),inbound:tr("Gateway calls the ERP","গেটওয়ে ERP-কে কল করে"),"route-only":tr("Route saved only","শুধু রুট সেভ থাকে")};
 const error=(code:string)=>code==="PERMISSION"?tr("Payment configuration permission is needed for this section.","এই অংশের জন্য পেমেন্ট কনফিগারেশনের অনুমতি লাগবে।"):tr("Could not finish: ","সম্পন্ন করা যায়নি: ")+code;

 async function load(){
  try{const v=await call("overview");setData(v as unknown as Overview);setDenied(false);}
  catch(e){const code=e instanceof Error?e.message:"RELAY_REQUEST_FAILED";if(code==="PERMISSION")setDenied(true);else setNotice({text:error(code),bad:true});}
 }
 useEffect(()=>{void load();},[]);

 const rows=useMemo<Row[]>(()=>{
  if(!data)return [];
  const out:Row[]=data.adapters.map(a=>{const i=data.profiles.findIndex(p=>p.provider===a.provider&&p.environment===a.environment);return {key:a.provider+":"+a.environment,label:a.label,environment:a.environment,support:a.support,expectedOrigin:a.expectedOrigin,profile:i>=0?data.profiles[i]:null,health:i>=0?data.health[i]??null:null};});
  data.profiles.forEach((p,i)=>{if(!data.adapters.some(a=>a.provider===p.provider&&a.environment===p.environment))out.push({key:p.provider+":"+p.environment,label:p.provider,environment:p.environment,support:"route-only",expectedOrigin:null,profile:p,health:data.health[i]??null});});
  return out;
 },[data]);
 const nodeName=(id:string)=>data?.proxies.find(p=>p.node_id===id)?.name??tr("Removed proxy","সরানো proxy");
 const usable=data?.proxies.filter(p=>p.enabled&&p.approval!=="none")??[];

 async function perform(op:string,payload:Record<string,unknown>,after?:(v:Answer)=>void){
  setBusy(true);setNotice(null);
  try{
   const v=await call(op,payload);after?.(v);await load();
   const h=v.health&&!Array.isArray(v.health)?v.health:null;
   setNotice(h?{text:h.reachable?tr("Gateway reached through the proxy · ","proxy দিয়ে গেটওয়েতে পৌঁছানো গেছে · ")+h.ip+" · HTTP "+h.http:tr("Not reachable: ","পৌঁছানো যায়নি: ")+(h.error??""),bad:!h.reachable}:{text:v.note==="Relay switched ON"?tr("Relay switched ON","রিলে চালু হয়েছে"):v.note==="Relay switched OFF"?tr("Relay switched OFF","রিলে বন্ধ হয়েছে"):v.note==="Relay profile saved"?tr("Saved","সেভ হয়েছে"):v.note??tr("Done","সম্পন্ন"),bad:false});
  }catch(e){setNotice({text:error(e instanceof Error?e.message:"RELAY_REQUEST_FAILED"),bad:true});}
  finally{setBusy(false);}
 }
 function edit(r:Row|null){
  if(!r){setDraft({provider:"",label:tr("Other gateway","অন্য গেটওয়ে"),environment:"sandbox",origin:"",prefix:"/",healthPath:"/",ips:data?.nagadEgress??[],nodes:usable[0]?[usable[0].node_id]:[],enabled:false,methods:["POST"]});setIpText((data?.nagadEgress??[]).join("\n"));return;}
  const p=r.profile??{provider:r.key.split(":")[0],environment:r.environment,origin:r.expectedOrigin??"",prefix:"/",healthPath:"/",ips:data?.nagadEgress??[],nodes:usable[0]?[usable[0].node_id]:[],enabled:false,methods:["POST"] as RelayProfile["methods"]};
  setDraft({...p,label:r.label});setIpText(p.ips.join("\n"));setNotice(null);
 }
 const method=(m:"GET"|"POST",on:boolean)=>draft&&setDraft({...draft,methods:on?[...new Set([...draft.methods,m])]:draft.methods.filter(x=>x!==m)});

 if(denied)return <section className="hub-px" aria-label={tr("Payment proxy & relay","পেমেন্ট proxy ও রিলে")}><h3>{tr("Payment proxy & relay","পেমেন্ট proxy ও রিলে")}</h3><p>{error("PERMISSION")}</p></section>;
 return <section className="hub-px" aria-label={tr("Payment proxy & relay","পেমেন্ট proxy ও রিলে")} data-menu-key="system-hub.payment-proxy">
  <div className="hub-px-head"><div><h3>{tr("Payment proxy & relay","পেমেন্ট proxy ও রিলে")}</h3>
   <p>{tr("See and change how each payment gateway connects: relay on or off, the gateway address, the proxy server and the fixed IPv4 the gateway sees. Secrets are never shown here.","প্রতিটা পেমেন্ট গেটওয়ে কীভাবে সংযুক্ত হয় তা এখানে দেখুন ও বদলান: রিলে চালু বা বন্ধ, গেটওয়ের ঠিকানা, proxy সার্ভার আর গেটওয়ে যে নির্দিষ্ট IPv4 দেখে। কোনো গোপন তথ্য এখানে দেখানো হয় না।")}</p></div>
   <div className="hub-gw-actions"><button type="button" className="hub-3d" disabled={busy} onClick={()=>edit(null)}>{tr("Add another gateway","আরেকটা গেটওয়ে যোগ করুন")}</button><button type="button" className="hub-secondary" disabled={busy} onClick={()=>void load()}>{tr("Refresh","রিফ্রেশ")}</button></div></div>
  {notice&&<p className={"hub-notice"+(notice.bad?" hub-px-bad":"")} role={notice.bad?"alert":"status"}>{notice.text}</p>}
  {!data?<p role="status">{tr("Loading…","লোড হচ্ছে…")}</p>:<>
  <div className="hub-table-wrap"><table className="hub-table hub-gw-table"><caption>{tr("Gateways","গেটওয়ে")}</caption>
   <thead><tr><th scope="col">{tr("Gateway","গেটওয়ে")}</th><th scope="col">{tr("Mode","মোড")}</th><th scope="col">{tr("Connection","সংযোগ")}</th><th scope="col">{tr("Relay","রিলে")}</th><th scope="col">{tr("Gateway address","গেটওয়ের ঠিকানা")}</th><th scope="col">{tr("Proxy","Proxy")}</th><th scope="col">{tr("Expected IPv4","প্রত্যাশিত IPv4")}</th><th scope="col">{tr("Last check","শেষ যাচাই")}</th><th scope="col"><span className="sr-only">{tr("Actions","কাজ")}</span></th></tr></thead>
   <tbody>{rows.map(r=>{const on=r.profile?.enabled===true,switchable=!!r.profile&&r.support!=="inbound"&&!(r.support==="dedicated"&&!on);
    return <tr key={r.key}>
     <th scope="row">{r.label}</th>
     <td><span className={"hub-gw-mode "+(r.environment==="live"?"is-live":"is-test")}>{r.environment==="live"?tr("Live","লাইভ"):tr("Sandbox","স্যান্ডবক্স")}</span></td>
     <td>{supportText[r.support]}</td>
     <td>{switchable?<button type="button" role="switch" aria-checked={on} aria-label={r.label+" "+r.environment} className={"ai-train-switch"+(on?" is-on":"")} disabled={busy} onClick={()=>void perform("toggle",{provider:r.profile!.provider,environment:r.environment,enabled:!on})}><span aria-hidden="true"/>{on?tr("ON","চালু"):tr("OFF","বন্ধ")}</button>:<span className="hub-gw-mode is-off">{r.profile?(on?tr("ON","চালু"):tr("OFF","বন্ধ")):tr("Not set","সেট নেই")}</span>}</td>
     <td className="hub-px-wrap">{r.profile?r.profile.origin+(r.profile.prefix==="/"?"":r.profile.prefix):r.expectedOrigin?<span className="hub-px-muted">{r.expectedOrigin}</span>:"—"}</td>
     <td>{r.profile?.nodes.length?r.profile.nodes.map(nodeName).join(" → "):"—"}</td>
     <td>{r.profile?.ips.length?r.profile.ips.join(", "):"—"}</td>
     <td>{r.health?<span className={r.health.reachable?"hub-px-good":"hub-px-bad"}>{r.health.reachable?tr("Reachable","পৌঁছানো যায়")+" · "+r.health.ip:tr("Unreachable","পৌঁছানো যায় না")+" · "+(r.health.error??"")}<br/><small>{when(r.health.checkedAt)}</small></span>:"—"}</td>
     <td><div className="hub-gw-actions">{r.support!=="inbound"&&<button type="button" className="hub-secondary" disabled={busy} onClick={()=>edit(r)}>{r.profile?tr("Edit","বদলান"):tr("Set up","সেটআপ")}</button>}{r.profile&&<button type="button" className="hub-secondary" disabled={busy} onClick={()=>void perform("test",{provider:r.profile!.provider,environment:r.environment})}>{tr("Test","টেস্ট")}</button>}</div></td>
    </tr>;})}</tbody></table></div>
  <p className="hub-px-muted">{tr("A health test only checks the route through the proxy. It never creates a payment. Switching a relay ON checks the route and proxy again first.","হেলথ টেস্ট শুধু proxy দিয়ে রুট যাচাই করে, কোনো পেমেন্ট তৈরি করে না। রিলে চালু করার আগে রুট আর proxy আবার যাচাই করা হয়।")}</p>

  {draft&&<form className="ai-train-form hub-px-form" onSubmit={ev=>{ev.preventDefault();const {provider,environment,origin,prefix,healthPath,nodes,enabled,methods}=draft;void perform("save",{provider,environment,origin,prefix,healthPath,nodes,enabled,methods,ips:ipText},()=>setDraft(null));}}>
   <h4 className="ai-train-wide">{draft.label} · {draft.environment==="live"?tr("Live","লাইভ"):tr("Sandbox","স্যান্ডবক্স")}</h4>
   {!data.adapters.some(a=>a.provider===draft.provider)&&<><label>{tr("Gateway name (short id)","গেটওয়ের নাম (ছোট id)")}<input value={draft.provider} maxLength={40} pattern="[a-z0-9][a-z0-9_-]{0,39}" required onChange={e=>setDraft({...draft,provider:e.target.value.toLowerCase()})}/></label>
    <label>{tr("Mode","মোড")}<select value={draft.environment} onChange={e=>setDraft({...draft,environment:e.target.value as RelayProfile["environment"]})}><option value="sandbox">{tr("Sandbox","স্যান্ডবক্স")}</option><option value="live">{tr("Live","লাইভ")}</option></select></label></>}
   <label className="ai-train-wide">{tr("Gateway HTTPS address","গেটওয়ের HTTPS ঠিকানা")}<input type="url" required value={draft.origin} placeholder="https://" onChange={e=>setDraft({...draft,origin:e.target.value.trim().toLowerCase()})}/></label>
   <label>{tr("Allowed path","অনুমোদিত পাথ")}<input value={draft.prefix} required onChange={e=>setDraft({...draft,prefix:e.target.value})}/></label>
   <label>{tr("Health check path (GET)","হেলথ চেক পাথ (GET)")}<input value={draft.healthPath} required onChange={e=>setDraft({...draft,healthPath:e.target.value})}/></label>
   <label className="ai-train-wide">{tr("Fixed public IPv4 the gateway sees (one per line)","গেটওয়ে যে নির্দিষ্ট পাবলিক IPv4 দেখে (প্রতি লাইনে একটা)")}<textarea rows={3} value={ipText} onChange={e=>setIpText(e.target.value)}/></label>
   {[0,1,2].map(i=><label key={i}>{i===0?tr("Main proxy","প্রধান proxy"):tr("Backup proxy ","ব্যাকআপ proxy ")+i}<select value={draft.nodes[i]??""} onChange={e=>{const nodes=[...draft.nodes];nodes[i]=e.target.value;setDraft({...draft,nodes:nodes.filter(Boolean)});}}><option value="">{tr("None","নেই")}</option>{usable.map(p=><option key={p.node_id} value={p.node_id} disabled={draft.nodes.includes(p.node_id)&&draft.nodes[i]!==p.node_id}>{p.name}</option>)}</select></label>)}
   <label className="hub-check"><input type="checkbox" checked={draft.methods.includes("GET")} onChange={e=>method("GET",e.target.checked)}/>GET</label>
   <label className="hub-check"><input type="checkbox" checked={draft.methods.includes("POST")} onChange={e=>method("POST",e.target.checked)}/>POST</label>
   <label className="hub-check ai-train-wide"><input type="checkbox" checked={draft.enabled} onChange={e=>setDraft({...draft,enabled:e.target.checked})}/>{tr("Switch relay ON after saving","সেভের পর রিলে চালু করুন")}</label>
   <div className="hub-gw-actions ai-train-wide"><button type="submit" className="hub-3d" disabled={busy||!draft.methods.length||!draft.nodes.length}>{tr("Save","সেভ করুন")}</button><button type="button" className="hub-secondary" disabled={busy} onClick={()=>setDraft(null)}>{tr("Cancel","বাতিল")}</button></div>
   {!usable.length&&<p className="ai-train-wide hub-px-bad">{tr("No approved proxy is ON. Add or switch on a proxy in Payments first.","কোনো অনুমোদিত proxy চালু নেই। আগে Payments থেকে proxy যোগ বা চালু করুন।")}</p>}
  </form>}

  <div className="hub-table-wrap"><table className="hub-table hub-gw-table"><caption>{tr("Proxy servers","Proxy সার্ভার")}</caption>
   <thead><tr><th scope="col">{tr("Name","নাম")}</th><th scope="col">{tr("Address","ঠিকানা")}</th><th scope="col">{tr("Status","অবস্থা")}</th><th scope="col">{tr("Exit IPv4","বের হওয়ার IPv4")}</th><th scope="col">{tr("Last seen","শেষ দেখা")}</th><th scope="col">{tr("Approved by","অনুমোদন")}</th><th scope="col">{tr("Role","ভূমিকা")}</th></tr></thead>
   <tbody>{data.proxies.length?data.proxies.map(p=><tr key={p.node_id}><th scope="row">{p.name}</th><td className="hub-px-wrap">{p.origin}</td>
    <td><span className={"hub-gw-mode "+(!p.enabled?"is-off":p.online?"is-live":"hub-px-offline")}>{!p.enabled?tr("Off","বন্ধ"):p.online?tr("Online","অনলাইন"):tr("Offline","অফলাইন")}</span>{p.enabled&&!p.online&&<small> · {p.reason}</small>}</td>
    <td>{p.exitIp??"—"}{p.latencyMs!==null&&<small> · {p.latencyMs} ms</small>}</td><td>{when(p.lastSeen)}</td>
    <td>{p.approval==="deployment"?tr("Server settings","সার্ভার সেটিং"):p.approval==="dns"?tr("DNS check","DNS যাচাই"):<span className="hub-px-bad">{tr("Not approved","অনুমোদিত নয়")}</span>}</td>
    <td>{p.role==="primary"?tr("Main","প্রধান"):p.role==="backup"?tr("Backup","ব্যাকআপ"):"—"}</td></tr>):<tr><td colSpan={7}>{tr("No proxy server yet.","এখনো কোনো proxy সার্ভার নেই।")}</td></tr>}</tbody></table></div>
  <div className="hub-native"><Link to="/payments">{tr("Add, install or switch a proxy server in Payments","Payments থেকে proxy সার্ভার যোগ, ইনস্টল বা চালু-বন্ধ করুন")}</Link></div>

  <details className="hub-metric"><summary>{tr("Approve a new proxy hostname","নতুন proxy হোস্টনেম অনুমোদন")}</summary>
   <div className="hub-px-stack"><p>{tr("A new proxy address is approved by a DNS TXT record, so no server update is needed.","নতুন proxy ঠিকানা DNS TXT রেকর্ড দিয়ে অনুমোদন হয়, তাই সার্ভার আপডেট লাগে না।")}</p>
    <label>{tr("Proxy HTTPS address","Proxy-র HTTPS ঠিকানা")}<input type="url" value={nodeOrigin} placeholder="https://" onChange={e=>{setNodeOrigin(e.target.value.trim().toLowerCase());setApproval(null);}}/></label>
    <div className="hub-gw-actions"><button type="button" className="hub-3d" disabled={busy||!nodeOrigin} onClick={()=>void perform("node-challenge",{origin:nodeOrigin},v=>setApproval(v.approval??null))}>{tr("Create DNS record","DNS রেকর্ড তৈরি করুন")}</button><button type="button" className="hub-secondary" disabled={busy||!approval} onClick={()=>void perform("node-verify",{origin:nodeOrigin},v=>setApproval(v.approval??null))}>{tr("Verify DNS","DNS যাচাই করুন")}</button></div>
    {approval&&<div className="hub-notice"><strong>{approval.verified?tr("Hostname verified","হোস্টনেম যাচাই হয়েছে"):tr("Add this TXT record in DNS","DNS-এ এই TXT রেকর্ড যোগ করুন")}</strong><p className="hub-px-wrap"><code>_jupiter-payment-proxy.{new URL(approval.origin).hostname}</code></p><p className="hub-px-wrap"><code>jupiter-relay={approval.challenge}</code></p></div>}
    <p className="hub-px-muted">{tr("Approved in server settings: ","সার্ভার সেটিং-এ অনুমোদিত: ")}{data.deployment.proxyOrigins.join(", ")||"—"}</p>
    {data.approvals.some(a=>a.verified)&&<p className="hub-px-muted">{tr("Approved by DNS: ","DNS দিয়ে অনুমোদিত: ")}{data.approvals.filter(a=>a.verified).map(a=>a.origin).join(", ")}</p>}
   </div></details>

  {data.nagadEgress.length>0&&<p className="hub-px-muted">{tr("Nagad fixed IPv4 list: ","Nagad-এর নির্দিষ্ট IPv4 তালিকা: ")}{data.nagadEgress.join(", ")}</p>}

  <div className="hub-px-head"><h4>{tr("Which IP each gateway request used","প্রতিটা গেটওয়ে request কোন IP দিয়ে গেছে")}</h4>
   <label className="hub-gw-filter">{tr("Gateway","গেটওয়ে")}<select value={egressFilter} onChange={e=>setEgressFilter(e.target.value)}><option value="">{tr("All","সব")}</option>{[...new Set(data.egress.map(r=>r.provider))].sort().map(p=><option key={p} value={p}>{p}</option>)}</select></label></div>
  <div className="hub-table-wrap"><table className="hub-table hub-gw-table"><caption className="sr-only">{tr("Gateway request routes","গেটওয়ে request-এর রুট")}</caption>
   <thead><tr><th scope="col">{tr("When","কখন")}</th><th scope="col">{tr("Gateway","গেটওয়ে")}</th><th scope="col">{tr("Mode","মোড")}</th><th scope="col">{tr("API","API")}</th><th scope="col">{tr("Route","রুট")}</th><th scope="col">{tr("Outbound IPv4","বের হওয়ার IPv4")}</th><th scope="col">{tr("Result","ফলাফল")}</th></tr></thead>
   <tbody>{data.egress.filter(r=>!egressFilter||r.provider===egressFilter).map((r,i)=><tr key={i}><td>{when(r.at)}</td><th scope="row">{r.provider}</th><td>{r.environment==="live"?tr("Live","লাইভ"):tr("Sandbox","স্যান্ডবক্স")}</td><td className="hub-px-wrap"><code>{r.path}</code></td>
    <td>{r.route==="direct"?tr("Direct","সরাসরি"):r.route==="relay"?tr("Relay","রিলে"):tr("Proxy","Proxy")}{r.node&&<small> · {nodeName(r.node)}</small>}</td>
    <td>{r.ip??(r.route==="direct"?<span className="hub-px-muted">{tr("Server address (not fixed)","সার্ভারের ঠিকানা (নির্দিষ্ট নয়)")}</span>:"—")}</td>
    <td><span className={r.outcome==="ok"?"hub-px-good":"hub-px-bad"}>{r.http?"HTTP "+r.http:r.outcome}</span>{r.ms!==null&&<small> · {r.ms} ms</small>}</td></tr>)}
   {!data.egress.length&&<tr><td colSpan={7}>{tr("No gateway request recorded yet.","এখনো কোনো গেটওয়ে request রেকর্ড হয়নি।")}</td></tr>}</tbody></table></div>

  <div className="hub-table-wrap"><table className="hub-table hub-gw-table"><caption>{tr("Change log","পরিবর্তনের লগ")}</caption>
   <thead><tr><th scope="col">{tr("When","কখন")}</th><th scope="col">{tr("Who","কে")}</th><th scope="col">{tr("Gateway","গেটওয়ে")}</th><th scope="col">{tr("Change","পরিবর্তন")}</th></tr></thead>
   <tbody>{data.audit.length?data.audit.map((a,i)=><tr key={i}><td>{when(a.at)}</td><td>{a.actor??"—"}</td><td>{a.target}</td><td className="hub-px-wrap">{a.change}</td></tr>):<tr><td colSpan={4}>{tr("No changes yet.","এখনো কোনো পরিবর্তন নেই।")}</td></tr>}</tbody></table></div>
  </>}
 </section>;
}
