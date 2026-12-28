import {useEffect,useRef,useState,type FormEvent} from "react";
import {Link} from "react-router";
import {displayBdt,displayCalendarDate} from "../lib/display-format";

type ReviewStatus="PENDING"|"OWNER_REPORTED"|"FAILED";
type Step={key:string;status:ReviewStatus;reference:string|null;observedAt:string|null;revision:number;nativeVerified:boolean;nativeEvidence?:string|null};
type Tracker={revision:number;graceDays:number;reminderOffsets:number[];planReference:string|null;reviewGraceUntil?:string;graceReviewOnly:boolean};
type Tenant={domain:string;customerName:string;expiryDate:string;licenseStatus:string;accessStatus:string;setupUrl:string;setupReachability:string;
 tracker:Tracker;steps:Step[];plan:{nameEn:string;nameBn:string;priceMinor:number;currency:string;billingCycle:string}|null;
 renewalEvidence:{evidenceKind:string;receiptId:string;paidAt:string|null;validUntil:string|null;amountMinor:number|null;currency:string|null;accessEffect:string}|null;
 reminderDrafts:{daysBeforeExpiry:number;status:string;textEn:string;textBn:string}[];centralLicenseTerms:string|null;networkHealth:null;storageHealth:null};
type Reply={ok:boolean;installed:boolean;enabled:boolean;settings:{enabled:number;revision:number;expiringWithinDays:number|null};
 summary:Record<string,number|string|null>|null;tenants:Tenant[];next:string|null;events?:{eventType:string;domain:string|null;step:string|null;createdAt:string|null;revision:number}[];
 links:{nativeLicenseManager:string;centralCatalog:string|null}};
type Tr=(en:string,bn:string)=>string;
const endpoint="/api/system-hub/commercial-lifecycle";
const labels:Record<string,[string,string]>={BRANDING:["Branding","ব্র্যান্ডিং"],PACKAGE:["Package","প্যাকেজ"],MIKROTIK:["MikroTik","মাইক্রোটিক"],PPPOE:["PPPoE sync","পিপিপিওই সিঙ্ক"],PAYMENT:["Payment test","পেমেন্ট টেস্ট"],SMS:["SMS test","এসএমএস টেস্ট"],CREDENTIAL_HANDOVER:["Credential handover","ক্রেডেনশিয়াল হস্তান্তর"],SETUP_ACCESS:["Setup access","সেটআপ অ্যাক্সেস"]};
const statusLabels:Record<string,[string,string]>={PENDING:["Pending","বাকি"],OWNER_REPORTED:["Owner reported, not verified","মালিক জানিয়েছেন, যাচাই হয়নি"],FAILED:["Reported failed","ব্যর্থ হিসেবে রিপোর্ট"],ACTIVE:["Active registry record","রেজিস্ট্রিতে সক্রিয়"],EXPIRED:["Expired registry record","রেজিস্ট্রিতে মেয়াদোত্তীর্ণ"],SUSPENDED:["Suspended registry record","রেজিস্ট্রিতে স্থগিত"]};
const label=(t:Tr,code:string)=>statusLabels[code]?t(...statusLabels[code]):t("Unknown","অজানা");
function safeExternal(raw:string|null){if(!raw)return null;try{const u=new URL(raw);return u.protocol==="https:"&&!u.username&&!u.password?u.toString():null;}catch{return null;}}
const timeLabel=(raw:string|null)=>raw?displayCalendarDate(raw.slice(0,16),true)+" UTC":"—";
const localInput=(raw:string|null)=>{if(!raw)return "";const d=new Date(raw);return Number.isFinite(d.getTime())?new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16):"";};
function money(amount:number|null,currency:string|null){if(amount===null||!currency||!Number.isSafeInteger(amount))return "—";try{const f=new Intl.NumberFormat(undefined,{style:"currency",currency});const digits=f.resolvedOptions().maximumFractionDigits??2;const value=amount/10**digits;return currency==="BDT"?displayBdt(value,{minimumFractionDigits:digits,maximumFractionDigits:digits}):f.format(value);}catch{return amount+" "+currency+" minor units";}}
type Submit=(body:Record<string,unknown>)=>Promise<boolean>;
function EvidenceRow({domain,entry,t,save,busy}:{domain:string;entry:Step;t:Tr;save:Submit;busy:boolean}){
 const [state,S]=useState(entry.status);
 useEffect(()=>S(entry.status),[entry.revision,entry.status]);
 const name=labels[entry.key]?t(...labels[entry.key]):entry.key;
 return <details className="life-evidence">
  <summary><strong>{name}</strong><span>{label(t,entry.status)}</span>{entry.nativeEvidence&&<small>{t("Central catalog mapping only","শুধু কেন্দ্রীয় ক্যাটালগ ম্যাপিং")}</small>}</summary>
  {entry.reference&&<p className="life-meta">{t("Evidence reference","প্রমাণের রেফারেন্স")}: {entry.reference} · {timeLabel(entry.observedAt)}</p>}
  <form className="life-form" key={entry.revision} onSubmit={e=>{
   e.preventDefault();const v=new FormData(e.currentTarget),raw=String(v.get("observed")??"");
   const date=raw?new Date(raw):null;if(state!=="PENDING"&&(!date||!Number.isFinite(date.getTime())))return;
   void save({op:"evidence",domain,step:entry.key,revision:entry.revision,status:state,
    reference:state==="PENDING"?null:String(v.get("reference")??""),observedAt:state==="PENDING"?null:date!.toISOString()});
  }}>
   <label>{t("Review state","পর্যালোচনার অবস্থা")}<select value={state} onChange={e=>S(e.target.value as ReviewStatus)} disabled={busy}>
    {(["PENDING","OWNER_REPORTED","FAILED"] as const).map(s=><option key={s} value={s}>{label(t,s)}</option>)}
   </select></label>
   {state!=="PENDING"&&<><label>{t("Opaque case or test reference","কেস বা টেস্ট রেফারেন্স")}<input name="reference" defaultValue={entry.reference??""} maxLength={120} pattern="[A-Za-z0-9][A-Za-z0-9_.:-]*" required disabled={busy}/></label>
    <label>{t("Observation time (your local time)","পর্যবেক্ষণের সময় (স্থানীয়)")}<input type="datetime-local" name="observed" defaultValue={localInput(entry.observedAt??new Date().toISOString())} required disabled={busy}/></label></>}
   <p className="life-meta">{t("No passwords, tokens, payment details or customer data. Owner reports are not verified runtime tests.","পাসওয়ার্ড, টোকেন, পেমেন্ট বা গ্রাহকের তথ্য নয়। মালিকের রিপোর্ট যাচাইকৃত রানটাইম টেস্ট নয়।")}</p>
   <button type="submit" disabled={busy}>{t("Save evidence review","প্রমাণের পর্যালোচনা সংরক্ষণ")}</button>
  </form>
 </details>;
}
function TenantCard({row,t,save,busy,english}:{row:Tenant;t:Tr;save:Submit;busy:boolean;english:boolean}){
 const setup=safeExternal(row.setupUrl),terms=safeExternal(row.centralLicenseTerms),plan=row.plan,receipt=row.renewalEvidence;
 const reported=row.steps.filter(s=>s.status==="OWNER_REPORTED").length,failed=row.steps.filter(s=>s.status==="FAILED").length;
 return <details className="life-tenant">
  <summary><span><strong>{row.customerName}</strong><small>{row.domain}</small></span><span><strong>{label(t,row.accessStatus)}</strong><small>{t("Expiry","মেয়াদ")}: {displayCalendarDate(row.expiryDate)}</small></span><span className="life-count">{reported}/{row.steps.length} {t("reported","রিপোর্ট")} · {failed} {t("failed","ব্যর্থ")}</span></summary>
  <div className="life-tenant-body">
   <p className="life-meta">{t("Source: registered license authority. This is not a remote access or network probe.","উৎস: নিবন্ধিত লাইসেন্স অথরিটি। এটি রিমোট অ্যাক্সেস বা নেটওয়ার্ক পরীক্ষা নয়।")}</p>
   <div className="life-two"><section><h4>{t("Commercial plan","বাণিজ্যিক প্যাকেজ")}</h4>{plan?<><strong>{english?plan.nameEn:plan.nameBn}</strong><p>{money(plan.priceMinor,plan.currency)} · {plan.billingCycle}</p><small>{t("Existing central catalog mapping, not installation activation.","বিদ্যমান কেন্দ্রীয় ক্যাটালগ ম্যাপিং, ইনস্টলেশন চালুর প্রমাণ নয়।")}</small></>:<p>{t("Not verified in connected billing source","সংযুক্ত বিলিং উৎসে যাচাই হয়নি")}</p>}</section>
    <section><h4>{t("Renewal evidence","নবায়নের প্রমাণ")}</h4>{receipt?<><strong>{t("Verified existing receipt","বিদ্যমান যাচাইকৃত রসিদ")}</strong><small>{receipt.receiptId}</small><p>{money(receipt.amountMinor,receipt.currency)} · {timeLabel(receipt.paidAt)}</p><small>{t("Valid until","মেয়াদ")}: {timeLabel(receipt.validUntil)} · {t("Not applied by this review","এই পর্যালোচনায় প্রয়োগ হয়নি")}</small></>:<p>{t("Payment evidence unavailable; no paid status inferred.","পেমেন্ট প্রমাণ নেই; পরিশোধিত অবস্থা অনুমান করা হয়নি।")}</p>}</section></div>
   <div className="life-links">{setup&&<a href={setup} target="_blank" rel="noreferrer">{t("Registered setup URL (not probed)","নিবন্ধিত সেটআপ লিংক (পরীক্ষা হয়নি)")}</a>}{terms&&<a href={terms} target="_blank" rel="noreferrer">{t("Open native license terms","বিদ্যমান লাইসেন্স টার্ম খুলুন")}</a>}</div>
   <h4>{t("Review preferences","পর্যালোচনা পছন্দ")}</h4>
   <form className="life-form life-pref" key={row.tracker.revision} onSubmit={e=>{
    e.preventDefault();const v=new FormData(e.currentTarget),raw=String(v.get("reminders")??"").trim();
    if(raw&&!/^\d+(?:\s*,\s*\d+)*$/.test(raw))return;
    void save({op:"preferences",domain:row.domain,revision:row.tracker.revision,graceDays:Number(v.get("grace")),reminderOffsets:raw?raw.split(",").map(n=>Number(n.trim())):[],planReference:String(v.get("planRef")??"")||null});
   }}>
    <label>{t("Existing plan reference (optional)","বিদ্যমান প্যাকেজ রেফারেন্স (ঐচ্ছিক)")}<input name="planRef" defaultValue={row.tracker.planReference??""} maxLength={120} pattern="[A-Za-z0-9][A-Za-z0-9_.:-]*" disabled={busy}/></label>
    <label>{t("Grace days, review only","গ্রেস দিন, শুধু পর্যালোচনা")}<input name="grace" type="number" min="0" max="366" defaultValue={row.tracker.graceDays} required disabled={busy}/></label>
    <label>{t("Reminder days before expiry (comma-separated)","মেয়াদের আগে স্মরণ দিন (কমা দিয়ে)")}<input name="reminders" defaultValue={row.tracker.reminderOffsets.join(", ")} maxLength={100} disabled={busy}/></label>
    <button type="submit" disabled={busy}>{t("Save preferences","পছন্দ সংরক্ষণ")}</button>
   </form>
   <p className="life-meta">{t("Review grace date","পর্যালোচনার গ্রেস তারিখ")}: {displayCalendarDate(row.tracker.reviewGraceUntil)}. {t("Does not extend or restore access.","অ্যাক্সেস বাড়ায় বা পুনরুদ্ধার করে না।")}</p>
   {!!row.reminderDrafts.length&&<div className="life-draft"><strong>{t("Reminder draft, not sent","স্মরণ খসড়া, পাঠানো হয়নি")}</strong>{row.reminderDrafts.map(d=><p key={d.daysBeforeExpiry}>{english?d.textEn:d.textBn}</p>)}</div>}
   <h4>{t("Onboarding checklist","অনবোর্ডিং চেকলিস্ট")}</h4>
   <div className="life-evidence-list">{row.steps.map(entry=><EvidenceRow key={entry.key} domain={row.domain} entry={entry} t={t} save={save} busy={busy}/>)}</div>
  </div>
 </details>;
}
export function CommercialLifecycleWorkspace({english,nativeLicenseVisible=true}:{english:boolean;nativeLicenseVisible?:boolean}){
 const t:Tr=(en,bn)=>english?en:bn;
 const [data,D]=useState<Reply|null>(null),[error,E]=useState(""),[busy,B]=useState(false),[cursor,C]=useState("");
 const flight=useRef<AbortController|null>(null),mounted=useRef(false);
 async function load(nextCursor="",body?:Record<string,unknown>){
  if(flight.current)return false;const controller=new AbortController();flight.current=controller;B(true);E("");
  try{
   const response=await fetch(endpoint+(nextCursor?"?after="+encodeURIComponent(nextCursor):""),{method:body?"POST":"GET",credentials:"same-origin",redirect:"error",cache:"no-store",signal:controller.signal,headers:body?{"Content-Type":"application/json","Accept":"application/json"}:{"Accept":"application/json"},...(body?{body:JSON.stringify(body)}:{})});
   const result=await response.json() as Reply;
   if(!mounted.current)return false;
   if(!response.ok||result.ok!==true){if(response.status===401||response.status===403)D(null);E(response.status===409?t("Record changed; refresh before saving.","তথ্য বদলেছে; সংরক্ষণের আগে রিফ্রেশ করুন।"):t("Lifecycle review unavailable or access expired.","পর্যালোচনা অনুপলব্ধ বা অ্যাক্সেসের মেয়াদ শেষ।"));return false;}
   D(result);C(nextCursor);return true;
  }catch{if(mounted.current&&!controller.signal.aborted)E(t("Lifecycle review could not be loaded.","পর্যালোচনা লোড হয়নি।"));return false;}
  finally{if(flight.current===controller)flight.current=null;if(mounted.current)B(false);}
 }
 useEffect(()=>{mounted.current=true;void load();return()=>{mounted.current=false;flight.current?.abort();flight.current=null;};},[]);
 const save:Submit=body=>load(cursor,body);
 const central=safeExternal(data?.links.centralCatalog??null);
 return <section className="life-workspace" aria-label={t("Commercial lifecycle review","বাণিজ্যিক লাইফসাইকেল পর্যালোচনা")}>
  <header className="life-head"><div><h3>{t("Commercial lifecycle review","বাণিজ্যিক লাইফসাইকেল পর্যালোচনা")}</h3><p>{t("Master-only review; existing licensing and payments remain authoritative.","শুধু মাস্টার পর্যালোচনা; বিদ্যমান লাইসেন্স ও পেমেন্টই কর্তৃত্বপূর্ণ।")}</p></div><button type="button" className="hub-secondary" disabled={busy} onClick={()=>void load(cursor)}>{t("Refresh","রিফ্রেশ")}</button></header>
  {error&&<p className="hub-notice" role="alert">{error}</p>}
  {!data&&!error&&<p>{t("Checking authorized review access…","অনুমোদিত পর্যালোচনার অ্যাক্সেস যাচাই চলছে…")}</p>}
  {data&&!data.installed&&<p className="hub-notice">{t("Review schema not installed. No commercial records are exposed.","পর্যালোচনা স্কিমা ইনস্টল হয়নি। বাণিজ্যিক রেকর্ড দেখানো হয়নি।")}</p>}
  {data?.installed&&<form className="life-form life-settings" key={data.settings.revision} onSubmit={(e:FormEvent<HTMLFormElement>)=>{
   e.preventDefault();const v=new FormData(e.currentTarget),days=String(v.get("expiring")??"");void save({op:"settings",revision:data.settings.revision,enabled:v.get("enabled")==="on",expiringWithinDays:days===""?null:Number(days)});
  }}><label className="life-switch"><input type="checkbox" name="enabled" defaultChecked={data.enabled} disabled={busy}/> {t("Enable owner review","মালিকের পর্যালোচনা চালু করুন")}</label>
   <label>{t("Expiring within days (optional)","কত দিনে মেয়াদ শেষ (ঐচ্ছিক)")}<input type="number" name="expiring" min="0" max="366" defaultValue={data.settings.expiringWithinDays??""} disabled={busy}/></label>
   <button type="submit" disabled={busy}>{t("Save review setting","পর্যালোচনা সেটিং সংরক্ষণ")}</button></form>}
  {data?.enabled&&data.summary&&<>
   <div className="life-kpis">{([["registered","Registered licenses","নিবন্ধিত লাইসেন্স"],["active","Active records","সক্রিয় রেকর্ড"],["expiring","Expiring","মেয়াদ শেষ হচ্ছে"],["expired","Expired","মেয়াদোত্তীর্ণ"],["suspended","Suspended","স্থগিত"],["networkHealth","Network health","নেটওয়ার্ক স্বাস্থ্য"],["storageHealth","Storage health","স্টোরেজ স্বাস্থ্য"]] as const).map(([key,en,bn])=><div key={key} className="hub-metric"><span>{t(en,bn)}</span><strong>{data.summary?.[key]??t("Unknown","অজানা")}</strong></div>)}</div>
   <p className="life-meta">{t("Scope: registered local license domains. Cross-tenant network/storage telemetry has not been observed.","পরিধি: স্থানীয় নিবন্ধিত লাইসেন্স ডোমেইন। অন্য টেন্যান্টের নেটওয়ার্ক/স্টোরেজ টেলিমেট্রি পর্যবেক্ষিত নয়।")}</p>
   <div className="life-links">{nativeLicenseVisible&&<Link to="/settings/software-subscription#license-manager">{t("Open native License Manager","বিদ্যমান লাইসেন্স ম্যানেজার খুলুন")}</Link>}{central&&<a href={central} target="_blank" rel="noreferrer">{t("Open existing SaaS catalog & plans","বিদ্যমান SaaS ক্যাটালগ ও প্যাকেজ খুলুন")}</a>}</div>
   <div className="life-tenants">{data.tenants.map(row=><TenantCard key={row.domain} row={row} t={t} english={english} save={save} busy={busy}/>)}{!data.tenants.length&&<p>{t("No registered licenses in this page.","এই পাতায় নিবন্ধিত লাইসেন্স নেই।")}</p>}</div>
   <div className="life-links">{cursor&&<button type="button" className="hub-secondary" disabled={busy} onClick={()=>void load("")}>{t("First page","প্রথম পাতা")}</button>}{data.next&&<button type="button" className="hub-secondary" disabled={busy} onClick={()=>void load(data.next!)}>{t("Next page","পরবর্তী পাতা")}</button>}</div>
   {!!data.events?.length&&<details className="life-history"><summary>{t("Review history (metadata only)","পর্যালোচনা ইতিহাস (শুধু মেটাডেটা)")}</summary>{data.events.slice(0,20).map((e,i)=><p key={i}>{e.eventType} · {e.domain??"—"} · {timeLabel(e.createdAt)} · #{e.revision}</p>)}</details>}
  </>}
 </section>;
}
