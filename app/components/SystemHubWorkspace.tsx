import {useEffect,useRef,useState,type FormEvent} from "react";
import {Link,useNavigation,useRevalidator,useRouteLoaderData} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import {authenticateBrowserPasskey} from "../lib/passkey-browser";
import {LicenseManager} from "./LicenseManager";
import {ModuleHealth} from "./ModuleHealth";
import {CommercialLifecycleWorkspace} from "./CommercialLifecycleWorkspace";
import type {HubProjection,HubSection} from "../lib/system-hub-projections.server";
type Status={ready:boolean;pinConfigured:boolean;unlocked:boolean;passkeyReady:boolean;expiresAt?:number|null};
type HubData={status:Status;section:HubSection;projection:HubProjection|null;legacyLicenseAvailable?:boolean;moduleHealthAvailable?:boolean;releaseTrackerAvailable?:boolean};
type AuditRow=Record<string,string|number|null>;
type Answer={ok?:boolean;challenge?:string;rpId?:string;credentialId?:string;audit?:AuditRow[];status?:Status};
const sections:readonly HubSection[]=["overview","vault","sessions","audit","backup","storage","collector","constitution","security-monitor","licenses","module-health","release-tracker"];
const labels:Record<string,string>={overview:"Overview",vault:"Vault metadata",sessions:"Login & sessions",audit:"Operational audit",backup:"Backup & recovery",storage:"Storage governance",collector:"Collector & nodes",constitution:"AI & System Rules","security-monitor":"Platform Security Audit Monitor",licenses:"License & Expiry Manager","module-health":"Module health","release-tracker":"Release & QA Tracker"};
const bn:Record<string,string>={
 "Release & QA Tracker":"রিলিজ ও QA ট্র্যাকার","Open private Release Tracker":"ব্যক্তিগত রিলিজ ট্র্যাকার খুলুন",
 "The existing tracker opens separately and keeps its own sign-in. ERP does not send credentials or import tracker records.":"বিদ্যমান ট্র্যাকার আলাদা খুলবে এবং নিজস্ব লগইন ব্যবহার করবে। ERP কোনো ক্রেডেনশিয়াল পাঠায় না বা ট্র্যাকার ডাটা আনে না।",
 "Manual tracker records are not verified live status. Review PR, build, QA, migration, recovery and deployment evidence in the tracker.":"ট্র্যাকারে হাতে দেওয়া তথ্য যাচাইকৃত লাইভ অবস্থা নয়। ট্র্যাকারে PR, বিল্ড, QA, মাইগ্রেশন, রিকভারি ও ডিপ্লয়মেন্ট প্রমাণ দেখুন।",
 "Running Worker response SHA":"চলমান Worker-এর রেসপন্স SHA","Read Worker identity":"Worker পরিচয় যাচাই করুন",
 "Worker identity is not proof of CI, QA or deployment completion.":"Worker পরিচয় CI, QA বা ডিপ্লয়মেন্ট সম্পন্ন হওয়ার প্রমাণ নয়।",
 "Worker identity unavailable":"Worker পরিচয় পাওয়া যায়নি",

 "License & Expiry Manager":"লাইসেন্স ও মেয়াদ ব্যবস্থাপনা","Module health":"মডিউলের অবস্থা","Open software subscription preferences":"সফটওয়্যার সাবস্ক্রিপশন পছন্দ খুলুন","Open native Cache License Manager":"বিদ্যমান ক্যাশ লাইসেন্স ম্যানেজার খুলুন","Open native Cache Node Enrollment":"বিদ্যমান ক্যাশ নোড নিবন্ধন খুলুন",
 "Managed communication services":"পরিচালিত যোগাযোগ পরিষেবা","Central Email / WhatsApp / SMS and quota: OFF — separate commercial service not yet qualified.":"কেন্দ্রীয় ইমেইল / হোয়াটসঅ্যাপ / এসএমএস ও কোটা: বন্ধ — পৃথক বাণিজ্যিক পরিষেবা এখনো যাচাইকৃত নয়।",
 "AI & System Rules":"এআই ও সিস্টেম নিয়ম","Platform Security Audit Monitor":"প্ল্যাটফর্ম নিরাপত্তা অডিট","Open native AI & System Rules":"বিদ্যমান এআই ও সিস্টেম নিয়ম খুলুন","Open native Platform Security Audit Monitor":"বিদ্যমান প্ল্যাটফর্ম নিরাপত্তা অডিট খুলুন",
 "System Hub":"সিস্টেম হাব","Overview":"সংক্ষিপ্ত বিবরণ","Vault metadata":"ভল্টের তথ্য","Login & sessions":"লগইন ও সেশন","Operational audit":"অপারেশনাল অডিট",
 "Backup & recovery":"ব্যাকআপ ও পুনরুদ্ধার","Storage governance":"স্টোরেজ নিয়ন্ত্রণ","Collector & nodes":"কালেক্টর ও নোড",
 "Owner security workspace":"মালিকের নিরাপত্তা কর্মক্ষেত্র","Lock":"লক করুন","Unlock":"আনলক করুন","Security PIN":"সিকিউরিটি পিন","Current ERP password":"বর্তমান ইআরপি পাসওয়ার্ড",
 "New PIN":"নতুন পিন","Confirm PIN":"পিন নিশ্চিত করুন","Set PIN with passkey":"পাসকি দিয়ে পিন সেট করুন","Reset PIN with passkey":"পাসকি দিয়ে পিন রিসেট করুন",
 "Reset PIN":"পিন রিসেট","Cancel":"বাতিল","Working…":"অপেক্ষা করুন…","Unlock required":"আনলক করা প্রয়োজন","No authorized information is available.":"অনুমোদিত তথ্য পাওয়া যায়নি।",
 "8–16 digits. Avoid repeated or simple sequences.":"৮–১৬ সংখ্যা। সহজ বা পুনরাবৃত্ত সংখ্যা এড়িয়ে চলুন।",
 "PIN setup is required before opening System Hub.":"সিস্টেম হাব খোলার আগে পিন সেট করতে হবে।",
 "Security setup is unavailable.":"নিরাপত্তা সেটআপ এখন উপলব্ধ নয়।","The installation must have authoritative sessions, the System Hub security schema, a private pepper and an enrolled passkey.":"ইনস্টলেশনে অথরিটেটিভ সেশন, সিস্টেম হাব নিরাপত্তা স্কিমা, ব্যক্তিগত পেপার এবং নিবন্ধিত পাসকি থাকতে হবে।",
 "An enrolled passkey and current password are required.":"নিবন্ধিত পাসকি এবং বর্তমান পাসওয়ার্ড প্রয়োজন।",
 "PIN and passkey were verified. Unlock with the new PIN.":"পিন এবং পাসকি যাচাই হয়েছে। নতুন পিন দিয়ে আনলক করুন।",
 "Verification failed or access expired. Try again securely.":"যাচাই ব্যর্থ হয়েছে বা মেয়াদ শেষ। নিরাপদভাবে আবার চেষ্টা করুন।",
 "Too many attempts. Try again after the security hold.":"অনেকবার চেষ্টা হয়েছে। নিরাপত্তা বিরতির পর আবার চেষ্টা করুন।",
 "Passkey verification was cancelled or unsuccessful.":"পাসকি যাচাই বাতিল বা ব্যর্থ হয়েছে।",
 "Audit review requires a new one-use PIN confirmation.":"অডিট পর্যালোচনায় একবার ব্যবহারযোগ্য নতুন পিন নিশ্চিতকরণ প্রয়োজন।",
 "I confirm this read-only, redacted audit review.":"আমি শুধু-পঠন, সংবেদনশীল তথ্য বাদ দেওয়া অডিট পর্যালোচনাটি নিশ্চিত করছি।",
 "Review audit":"অডিট পর্যালোচনা করুন","No matching audit entries.":"মিল আছে এমন অডিট এন্ট্রি নেই।",
 "Native modules use their own access controls.":"বিদ্যমান মডিউলগুলো তাদের নিজস্ব অ্যাক্সেস নিয়ন্ত্রণ ব্যবহার করে।",
 "Owner-only session":"শুধু মালিকের সেশন","Verified":"যাচাইকৃত","Native modules":"বিদ্যমান মডিউল","Backup and storage":"ব্যাকআপ ও স্টোরেজ","Credential values":"গোপন তথ্যের মান","Never shown":"কখনো দেখানো হবে না",
 "Encrypted payment profiles":"এনক্রিপ্টেড পেমেন্ট প্রোফাইল","bKash V2 encrypted profiles":"বিকাশ V2 এনক্রিপ্টেড প্রোফাইল","SMS encrypted profile entries":"এসএমএস এনক্রিপ্টেড প্রোফাইল","Storage credential envelopes":"স্টোরেজ ক্রেডেনশিয়াল এনভেলপ","Encrypted SNMP device credentials":"এনক্রিপ্টেড SNMP ডিভাইস ক্রেডেনশিয়াল",
 "Active staff sessions":"সক্রিয় কর্মচারী সেশন","Existing backup run records":"বিদ্যমান ব্যাকআপ রেকর্ড","Recovery agent jobs":"রিকভারি এজেন্ট কাজ","Observed D1 bytes":"পর্যবেক্ষিত D1 বাইট","Observed D1 quota percent":"পর্যবেক্ষিত D1 কোটা শতাংশ","Saved routing profiles (draft)":"সংরক্ষিত রাউটিং প্রোফাইল (খসড়া)","Enabled enrolled collectors":"সক্রিয় নিবন্ধিত কালেক্টর",
 "Open native Payment Gateways":"বিদ্যমান পেমেন্ট গেটওয়ে খুলুন","Open native Storage Governance":"বিদ্যমান স্টোরেজ নিয়ন্ত্রণ খুলুন","Open native Backup & Recovery":"বিদ্যমান ব্যাকআপ ও পুনরুদ্ধার খুলুন","Open native Disaster Recovery":"বিদ্যমান ডিজাস্টার রিকভারি খুলুন","Open native Collector & Nodes":"বিদ্যমান কালেক্টর ও নোড খুলুন",
 "source":"উৎস","staff_id":"কর্মচারী আইডি","role":"ভূমিকা","status":"অবস্থা","login_at":"লগইনের সময়","last_active":"সর্বশেষ সক্রিয়","revoked_at":"বাতিলের সময়","ip":"মাস্ক করা IP","browser":"ব্রাউজার","created_at":"তৈরির সময়","actor":"কর্মী আইডি","module":"মডিউল","action":"কাজ","entity_type":"ধরন",
 "Session":"সেশন","Login event":"লগইন ঘটনা","Active":"সক্রিয়","Disabled":"নিষ্ক্রিয়","Revoked":"বাতিল","Expired":"মেয়াদোত্তীর্ণ",
};
function post(body:Record<string,unknown>){
 return fetch("/api/system-hub",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify(body)});
}
function ReleaseTrackerPanel({url,t}:{url:string; t:(value:string)=>string}){
 const [identity,setIdentity]=useState<string|null>(null),[busy,setBusy]=useState(false);
 const request=useRef<AbortController|null>(null);
 useEffect(()=>()=>request.current?.abort(),[]);
 async function readIdentity(){
  if(request.current)return;
  const controller=new AbortController();request.current=controller;setBusy(true);setIdentity(null);
  try{
   const response=await fetch("/api/system-hub?section=release-tracker",{credentials:"same-origin",cache:"no-store",redirect:"error",signal:controller.signal});
   const data=response.ok?await response.json() as {ok?:boolean}:null,sha=response.headers.get("X-Jupiter-Release-SHA");
   if(!controller.signal.aborted)setIdentity(data?.ok&&sha&&/^[a-f0-9]{40}$/i.test(sha)?sha:"");
  }catch{if(!controller.signal.aborted)setIdentity("");}
  finally{if(!controller.signal.aborted){request.current=null;setBusy(false);}}
 }
 return <div className="hub-native">
  <p>{t("The existing tracker opens separately and keeps its own sign-in. ERP does not send credentials or import tracker records.")}</p>
  <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{t("Open private Release Tracker")}</a>
  <p>{t("Manual tracker records are not verified live status. Review PR, build, QA, migration, recovery and deployment evidence in the tracker.")}</p>
  <div className="hub-metric"><span>{t("Running Worker response SHA")}</span><strong style={{overflowWrap:"anywhere"}} aria-live="polite">{identity===null?"—":identity||t("Worker identity unavailable")}</strong></div>
  <button className="hub-secondary" disabled={busy} onClick={readIdentity}>{t(busy?"Working…":"Read Worker identity")}</button>
  <p>{t("Worker identity is not proof of CI, QA or deployment completion.")}</p>
 </div>;
}
export function SystemHubWorkspace({data}:{data:HubData}){
 const {language}=useUiLanguage(),t=(s:string)=>language==="bn"?(bn[s]??s):s;
 const revalidator=useRevalidator(),navigation=useNavigation();
 const root=useRouteLoaderData("root") as {hiddenMenuPaths?:string[];platformOwner?:boolean}|undefined;
 const [busy,setBusy]=useState(false),[message,setMessage]=useState(""),[reset,setReset]=useState(false),[expired,setExpired]=useState(false);
 const [auditRows,setAuditRows]=useState<AuditRow[]|null>(null),[visibilityPending,setVisibilityPending]=useState(false);
 const inFlight=useRef(false),generation=useRef(0);
 const expiry=data.status.expiresAt??null;
 useEffect(()=>{if(navigation.state!=="idle"){generation.current++;setAuditRows(null);}},[navigation.state]);
 useEffect(()=>{
  generation.current++;setAuditRows(null);setReset(false);setMessage("");setExpired(!!expiry&&expiry<=Date.now());
 },[data.section,data.status.unlocked,expiry]);
 useEffect(()=>{
  if(!data.status.unlocked)return;
  const check=()=>{if(expiry!==null&&Date.now()>=expiry){generation.current++;setExpired(true);setAuditRows(null);void revalidator.revalidate();}};
  check();
  const timer=expiry===null?undefined:window.setTimeout(check,Math.min(Math.max(0,expiry-Date.now()+10),2147483647));
  const vis=()=>{if(document.visibilityState==="visible"){
    generation.current++;setAuditRows(null);check();setVisibilityPending(true);void Promise.resolve(revalidator.revalidate()).finally(()=>setVisibilityPending(false));
  }};
  document.addEventListener("visibilitychange",vis);
  return()=>{if(timer!==undefined)window.clearTimeout(timer);document.removeEventListener("visibilitychange",vis);};
 },[data.status.unlocked,expiry]);
 const unlocked=root?.platformOwner===true&&data.status.unlocked&&!expired&&!visibilityPending&&navigation.state==="idle";
 const licenseVisible=unlocked&&data.legacyLicenseAvailable===true&&!root?.hiddenMenuPaths?.includes("/settings/software-subscription");
 const healthVisible=unlocked&&data.moduleHealthAvailable===true;
 const trackerVisible=unlocked&&data.releaseTrackerAvailable===true;
 const activeSection=data.section==="release-tracker"&&!trackerVisible?"overview":data.section;
 const beginBusy=()=>{if(inFlight.current)return false;inFlight.current=true;setBusy(true);setMessage("");return true;};
 const endBusy=()=>{inFlight.current=false;setBusy(false);};
 const fail=(status:number)=>setMessage(status===429?"Too many attempts. Try again after the security hold.":"Verification failed or access expired. Try again securely.");
 async function unlock(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!beginBusy())return;
  const f=event.currentTarget,values=new FormData(f),pin=String(values.get("pin")??"");
  try{const r=await post({op:"unlock",pin});if(!r.ok){fail(r.status);return;}void revalidator.revalidate();}
  catch{fail(503);}finally{f.reset();endBusy();}
 }
 async function setup(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!beginBusy())return;
  const f=event.currentTarget,values=new FormData(f),password=String(values.get("password")??""),pin=String(values.get("pin")??""),confirmPin=String(values.get("confirmPin")??"");
  try{
   if(pin!==confirmPin){fail(400);return;}
   const r=await post({op:"setup-begin",password});
   if(!r.ok){fail(r.status);return;}
   const options=await r.json() as Answer;
   if(!options.challenge||!options.rpId||!options.credentialId){fail(503);return;}
   let assertion:Awaited<ReturnType<typeof authenticateBrowserPasskey>>;
   try{assertion=await authenticateBrowserPasskey({challenge:options.challenge,rpId:options.rpId,credentialId:options.credentialId});}
   catch{setMessage("Passkey verification was cancelled or unsuccessful.");return;}
   const result=await post({op:"setup-finish",password,pin,confirmPin,challenge:options.challenge,assertion});
   if(!result.ok){fail(result.status);return;}
   setReset(false);setExpired(true);setAuditRows(null);setMessage("PIN and passkey were verified. Unlock with the new PIN.");void revalidator.revalidate();
  }catch{fail(503);}finally{f.reset();endBusy();}
 }
 async function lock(){
  if(!beginBusy())return;
  generation.current++;setExpired(true);setAuditRows(null);
  try{const r=await post({op:"lock"});if(!r.ok){fail(r.status);return;}void revalidator.revalidate();}
  catch{fail(503);}finally{endBusy();}
 }
 async function review(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(!beginBusy())return;
  const f=event.currentTarget,values=new FormData(f),pin=String(values.get("pin")??""),g=generation.current;
  setAuditRows(null);
  try{
   const nonce=crypto.randomUUID();
   const r=await post({op:"audit-review",pin,confirm:values.get("confirm")==="on",nonce});
   if(!r.ok){fail(r.status);if(r.status===401||r.status===403)void revalidator.revalidate();return;}
   const data=await r.json() as Answer;
   if(generation.current===g&&(expiry===null||Date.now()<expiry)&&Array.isArray(data.audit))setAuditRows(data.audit);
  }catch{fail(503);}finally{f.reset();endBusy();}
 }
 const table=(rows:AuditRow[])=>{
  if(!rows.length)return <p>{t("No matching audit entries.")}</p>;
  const cols=Object.keys(rows[0]);
  return <div className="hub-table-wrap"><table className="hub-table"><thead><tr>{cols.map(col=><th key={col} scope="col">{t(col)}</th>)}</tr></thead><tbody>{rows.map((row,i)=><tr key={i}>{cols.map(col=><td key={col}>{row[col]===null||row[col]===undefined?"—":t(String(row[col]))}</td>)}</tr>)}</tbody></table></div>;
 };
 const pinInput=(name:string,label:string)=><label>{t(label)}<input name={name} type="password" autoComplete="off" inputMode="numeric" pattern="[0-9]{8,16}" minLength={8} maxLength={16} required/></label>;
 const setupForm=<form className="hub-form" onSubmit={setup}>
  <p>{t("An enrolled passkey and current password are required.")}</p>
  <label>{t("Current ERP password")}<input name="password" type="password" autoComplete="current-password" maxLength={256} required/></label>
  <p>{t("8–16 digits. Avoid repeated or simple sequences.")}</p>
  {pinInput("pin","New PIN")}{pinInput("confirmPin","Confirm PIN")}
  <button type="submit" disabled={busy}>{t(busy?"Working…":data.status.pinConfigured?"Reset PIN with passkey":"Set PIN with passkey")}</button>
  {reset&&<button className="hub-secondary" type="button" disabled={busy} onClick={()=>setReset(false)}>{t("Cancel")}</button>}
 </form>;
 return <main className="system-hub">
  <header className="hub-head"><div><h1>{t("System Hub")}</h1><p>{t("Owner security workspace")}</p></div>{unlocked&&<button className="hub-secondary" disabled={busy} onClick={lock}>{t("Lock")}</button>}</header>
  {message&&<p className="hub-notice" role="status">{t(message)}</p>}
  {(visibilityPending||navigation.state!=="idle")?<section className="hub-panel" aria-busy="true"><p>{t("Working…")}</p></section>:!data.status.ready?<section className="hub-panel"><h2>{t("Security setup is unavailable.")}</h2><p>{t("The installation must have authoritative sessions, the System Hub security schema, a private pepper and an enrolled passkey.")}</p></section>:
   !unlocked||reset?<section className="hub-panel hub-lock"><h2>{t("Unlock required")}</h2>
    {!data.status.pinConfigured||reset?<>{!data.status.pinConfigured&&<p>{t("PIN setup is required before opening System Hub.")}</p>}{setupForm}</>:<form className="hub-form" onSubmit={unlock}>{pinInput("pin","Security PIN")}<button type="submit" disabled={busy}>{t(busy?"Working…":"Unlock")}</button><button className="hub-secondary" type="button" disabled={busy} onClick={()=>setReset(true)}>{t("Reset PIN")}</button></form>}
   </section>:
   <div className="hub-layout">
    <nav className="hub-rail" aria-label={t("System Hub")}>{sections.filter(section=>section!=="licenses"||licenseVisible).filter(section=>section!=="module-health"||healthVisible).filter(section=>section!=="release-tracker"||trackerVisible).map(section=><Link key={section} to={"/system-hub?section="+section} aria-current={activeSection===section?"page":undefined} className={activeSection===section?"hub-current":""}>{t(labels[section])}</Link>)}</nav>
    <section className="hub-panel"><h2>{t(labels[activeSection])}</h2>
     {activeSection==="audit"?<><p>{t("Audit review requires a new one-use PIN confirmation.")}</p><form className="hub-form" onSubmit={review}>{pinInput("pin","Security PIN")}<label className="hub-check"><input name="confirm" type="checkbox" required/>{t("I confirm this read-only, redacted audit review.")}</label><button type="submit" disabled={busy}>{t(busy?"Working…":"Review audit")}</button></form>{auditRows!==null&&table(auditRows)}</>:
     data.projection?.section===activeSection?<><div className="hub-metrics">{data.projection.metrics.map(metric=><div className="hub-metric" key={metric.label}><span>{t(metric.label)}</span><strong>{metric.value===null?"—":t(String(metric.value))}</strong></div>)}</div>
      {data.projection.rows&&table(data.projection.rows)}
      {!!data.projection.links?.length&&<div className="hub-native"><p>{t("Native modules use their own access controls.")}</p>{data.projection.links.filter(link=>root?.platformOwner===true&&!root.hiddenMenuPaths?.includes(link.to)).map(link=><Link key={link.to} to={link.to}>{t(link.label)}</Link>)}</div>}
      {activeSection==="licenses"&&licenseVisible&&<><div className="license-workspace"><LicenseManager/></div><CommercialLifecycleWorkspace english={language!=="bn"} nativeLicenseVisible={false}/></>}
      {activeSection==="release-tracker"&&trackerVisible&&data.projection.externalTrackerUrl&&<ReleaseTrackerPanel url={data.projection.externalTrackerUrl} t={t}/>}
      {activeSection==="module-health"&&healthVisible&&<ModuleHealth bn={language==="bn"}/>}
      {activeSection==="overview"&&<><section aria-label={t("Managed communication services")}><h3>{t("Managed communication services")}</h3><p>{t("Central Email / WhatsApp / SMS and quota: OFF — separate commercial service not yet qualified.")}</p></section><button className="hub-secondary" type="button" disabled={busy} onClick={()=>{setAuditRows(null);setReset(true);}}>{t("Reset PIN")}</button></>}</>:<p>{t("No authorized information is available.")}</p>}
    </section>
   </div>}
 </main>;
}
