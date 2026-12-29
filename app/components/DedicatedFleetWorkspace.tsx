import {useEffect,useState,type FormEvent} from "react";
import {fleetModules,fleetResourceNames,type FleetPlan,type FleetView} from "../lib/dedicated-fleet";
const endpoint="/api/system-hub/dedicated-fleet";
const words={
 en:{title:"Dedicated ISP Fleet",hold:"Review only · No cloud resources or deployments",intro:"Customer authorization, exact account and zone ownership, token permissions, release QA, migration and recovery must be independently verified before deployment.",company:"Company",domain:"Custom hostname",account:"Cloudflare account ID",zone:"Cloudflare zone ID",consent:"Authorization case reference",expiry:"Requested license expiry",token:"Scoped API token (write-only)",pin:"Security PIN",confirm:"I hold customer authorization for this specific account and hostname",auto:"Request future automatic updates (requires separate qualification)",save:"Save installation review",installs:"Registered installations",limits:"Requested module limits",plans:"Release plan review",sha:"Live source commit SHA",tree:"Exact source tree",manifest:"Reviewed commercial manifest SHA256",preview:"Preview deployment plan",approve:"Approve Provision & Deploy request (HOLD)",confirmPlan:"Approve this exact plan for review only; no deployment",events:"Review ledger",empty:"No registrations",saved:"Review saved. No provisioning or deployment performed.",failed:"Request failed or owner access changed.",unknown:"Version not verified",working:"Working…",show:"Details",refresh:"Refresh"},
 bn:{title:"ডেডিকেটেড ISP ফ্লিট",hold:"শুধু রিভিউ · কোনো ক্লাউড রিসোর্স বা ডিপ্লয় নয়",intro:"ডিপ্লয়ের আগে গ্রাহকের অনুমতি, নির্দিষ্ট অ্যাকাউন্ট ও জোনের মালিকানা, টোকেনের অনুমতি, রিলিজ QA, মাইগ্রেশন ও রিকভারি স্বাধীনভাবে যাচাই হবে।",company:"কোম্পানি",domain:"কাস্টম হোস্টনেম",account:"Cloudflare অ্যাকাউন্ট আইডি",zone:"Cloudflare জোন আইডি",consent:"অনুমতির রেফারেন্স",expiry:"প্রস্তাবিত লাইসেন্সের মেয়াদ",token:"সীমিত API টোকেন (শুধু সংরক্ষণ)",pin:"সিকিউরিটি পিন",confirm:"এই নির্দিষ্ট অ্যাকাউন্ট ও হোস্টনেমের জন্য গ্রাহকের অনুমতি আছে",auto:"ভবিষ্যতে অটো আপডেটের অনুরোধ (আলাদা যাচাই প্রয়োজন)",save:"ইনস্টলেশন রিভিউ সংরক্ষণ",installs:"নিবন্ধিত ইনস্টলেশন",limits:"প্রস্তাবিত মডিউল সীমা",plans:"রিলিজ প্ল্যান রিভিউ",sha:"লাইভ সোর্স কমিট SHA",tree:"সঠিক সোর্স ট্রি",manifest:"অনুমোদিত কমার্শিয়াল ম্যানিফেস্ট SHA256",preview:"ডিপ্লয় প্ল্যান প্রিভিউ",approve:"Provision & Deploy অনুরোধ অনুমোদন (বন্ধ)",confirmPlan:"শুধু এই প্ল্যান রিভিউয়ের জন্য অনুমোদন; ডিপ্লয় নয়",events:"রিভিউ লগ",empty:"কোনো নিবন্ধন নেই",saved:"রিভিউ সংরক্ষিত। কোনো প্রভিশনিং বা ডিপ্লয় হয়নি।",failed:"অনুরোধ ব্যর্থ বা মালিকের অনুমতি বদলেছে।",unknown:"ভার্সন যাচাই হয়নি",working:"অপেক্ষা করুন…",show:"বিস্তারিত",refresh:"রিফ্রেশ"}
};
export function DedicatedFleetWorkspace({english}:{english:boolean}){
 const t=words[english?"en":"bn"],[view,setView]=useState<FleetView|null>(null),[message,setMessage]=useState(""),[busy,setBusy]=useState(false);
 const [requestKey,setRequestKey]=useState(()=>crypto.randomUUID());
 const [selected,setSelected]=useState("");
 async function refresh(signal?:AbortSignal){
  try{const r=await fetch(endpoint,{credentials:"same-origin",cache:"no-store",signal});if(!r.ok)throw Error();const v=await r.json() as FleetView;if(v.enabled!==true)throw Error();setView(v);}
  catch{if(!signal?.aborted){setView(null);setMessage(t.failed);}}
 }
 useEffect(()=>{const c=new AbortController();void refresh(c.signal);return()=>c.abort();},[]);
 async function submit(event:FormEvent<HTMLFormElement>,op:string,plan?:FleetPlan){
  event.preventDefault();if(busy)return;
  const form=event.currentTarget,f=new FormData(form),value=(key:string)=>String(f.get(key)??"");
  let body:Record<string,unknown>={op,pin:value("pin")};
  if(op==="register"){
   const moduleLimits:Record<string,number>={};for(const m of fleetModules){const v=value("limit_"+m);if(v!=="")moduleLimits[m]=Number(v);}
   body={...body,requestKey,company:value("company"),domain:value("domain"),accountId:value("accountId"),zoneId:value("zoneId"),consentRef:value("consentRef"),expiresOn:value("expiresOn"),token:value("token"),autoUpdate:f.has("autoUpdate"),consentConfirmed:f.has("consentConfirmed"),moduleLimits};
  }else if(op==="preview")body={...body,installId:selected,sourceSha:value("sourceSha"),sourceTree:value("sourceTree"),manifestSha256:value("manifestSha256")};
  else if(plan)body={...body,installId:plan.installId,planId:plan.id,planDigest:plan.digest,confirm:f.has("confirm")};
  for(const name of ["pin","token"]){const input=form.elements.namedItem(name);if(input instanceof HTMLInputElement)input.value="";}
  setBusy(true);setMessage("");
  try{const r=await fetch(endpoint,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw Error();body={};form.reset();if(op==="register")setRequestKey(crypto.randomUUID());setMessage(t.saved);await refresh();}
  catch{setMessage(t.failed);}finally{body={};setBusy(false);}
 }
 const pin=<label>{t.pin}<input name="pin" type="password" autoComplete="off" inputMode="numeric" pattern="[0-9]{8,16}" minLength={8} maxLength={16} required/></label>;
 return <section className="fleet-workspace" aria-label={t.title}>
  <header><h2>{t.title}</h2><strong className="fleet-hold">{t.hold}</strong><p>{t.intro}</p><button type="button" className="hub-secondary" onClick={()=>void refresh()}>{t.refresh}</button></header>
  {message&&<p role="status">{message}</p>}
  {!view?<p>{t.working}</p>:<>
   <form className="fleet-grid hub-form" onSubmit={e=>void submit(e,"register")}>
    <label>{t.company}<input name="company" maxLength={120} required/></label>
    <label>{t.domain}<input name="domain" inputMode="url" maxLength={253} required/></label>
    <label>{t.account}<input name="accountId" pattern="[a-f0-9]{32}" required/></label>
    <label>{t.zone}<input name="zoneId" pattern="[a-f0-9]{32}" required/></label>
    <label>{t.consent}<input name="consentRef" maxLength={120} required/></label>
    <label>{t.expiry}<input name="expiresOn" type="date" required/></label>
    <label>{t.token}<input name="token" type="password" autoComplete="off" minLength={20} maxLength={256} required/></label>
    {pin}
    <fieldset><legend>{t.limits}</legend><div className="fleet-limit-grid">{fleetModules.map(m=><label key={m}>{m}<input name={"limit_"+m} type="number" min={0} max={1000000}/></label>)}</div></fieldset>
    <label className="hub-check"><input name="consentConfirmed" type="checkbox" required/>{t.confirm}</label>
    <label className="hub-check"><input name="autoUpdate" type="checkbox"/>{t.auto}</label>
    <button type="submit" disabled={busy}>{t.save}</button>
   </form>
   <h3>{t.installs}</h3>
   {!view.installations.length?<p>{t.empty}</p>:<div className="fleet-cards">{view.installations.map(i=><article key={i.id}><strong>{i.company}</strong><span>{i.domain}</span><span className="fleet-hold">{i.state}</span><span>{i.license} · {t.unknown}</span><details><summary>{t.show}</summary><p>{i.accountId}<br/>{i.zoneId}<br/>{i.expiresOn}<br/>Credential: •••••••• ({i.credential})</p><p>{Object.entries(i.moduleLimits).map(([m,n])=>m+": "+n).join(" · ")}</p><p>Auto update: {i.autoUpdate?"Requested (HOLD)":"OFF"}</p></details></article>)}</div>}
   {view.installations.length>0&&<><h3>{t.plans}</h3><form className="fleet-grid hub-form" onSubmit={e=>void submit(e,"preview")}>
    <label>{t.installs}<select value={selected} onChange={e=>setSelected(e.target.value)} required><option value="">—</option>{view.installations.map(i=><option key={i.id} value={i.id}>{i.company} · {i.domain}</option>)}</select></label>
    <label>{t.sha}<input name="sourceSha" pattern="[a-f0-9]{40}" required/></label><label>{t.tree}<input name="sourceTree" pattern="[a-f0-9]{40}" required/></label><label>{t.manifest}<input name="manifestSha256" pattern="[a-f0-9]{64}" required/></label>{pin}<button disabled={busy}>{t.preview}</button>
   </form></>}
   <div className="fleet-cards">{view.plans.map(p=><article key={p.id}><strong className="fleet-hold">{p.status}</strong><code>{p.sourceSha}</code><details><summary>{t.show}</summary><code>{p.sourceTree}</code><br/><code>{p.manifestSha256}</code><br/><code>{p.digest}</code><p>{english?"Planned names only (not allocated)":"প্রস্তাবিত নাম (তৈরি হয়নি)"}</p><code>{fleetResourceNames(p.installId).worker}</code><br/><code>{fleetResourceNames(p.installId).d1}</code><br/><code>{fleetResourceNames(p.installId).kv}</code><br/>{fleetResourceNames(p.installId).r2.map(x=><div key={x}><code>{x}</code></div>)}</details>{p.status==="PREVIEW_HOLD"&&<form className="hub-form" onSubmit={e=>void submit(e,"approve",p)}>{pin}<label className="hub-check"><input name="confirm" type="checkbox" required/>{t.confirmPlan}</label><button disabled={busy}>{t.approve}</button></form>}</article>)}</div>
   <h3>{t.events}</h3><ul>{view.events.map((e,i)=><li key={i}>{new Date(e.createdMs).toLocaleString()} · {e.stage} · {e.installId.slice(0,8)}</li>)}</ul>
  </>}
 </section>;
}
