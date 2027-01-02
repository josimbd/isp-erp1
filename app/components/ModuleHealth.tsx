import {useEffect,useRef,useState,type FormEvent} from "react";
import type {ModuleHealthReview,ModuleHealthRow,FeatureHealthRow,HealthState} from "../lib/module-health-review.server";
import {displayCalendarDate} from "../lib/display-format";
import {moduleNames} from "../config/module-names";

type Words=readonly [string,string];
const names:Record<ModuleHealthRow["id"],Words>={auth:["Authentication","লগইন নিরাপত্তা"],...moduleNames};
const featureNames:Record<FeatureHealthRow["id"],string>={field_mobile_support:"মোবাইল ফিল্ড সাপোর্ট",monthly_audit_reports:"মাসিক কমপ্লায়েন্স ও আর্থিক অডিট",quick_setup_wizard:"আইএসপি দ্রুত সেটআপ",cache_server_module:"ক্যাশ সার্ভার ম্যানেজমেন্ট",ai_command_center:"এআই কমান্ড সেন্টার",ai_global_noc:"গ্লোবাল স্মার্ট NOC",optical_distribution:"অপটিক্যাল ডিস্ট্রিবিউশন",central_overview:"ড্যাশবোর্ডের সারাংশ",network_device_workspace:"নেটওয়ার্ক ও ডিভাইস ম্যানেজমেন্ট",mikrotik_workspace:"মাইক্রোটিক ম্যানেজমেন্ট ও সিঙ্ক",churn_optical:"গ্রাহক ও অপটিক্যাল সিগন্যাল পূর্বাভাস",receipt_bot:"হোয়াটসঅ্যাপ ও টেলিগ্রাম রসিদ বট",referral_cashback:"রেফারেল ক্যাশব্যাক",ipam_visual:"ভিজ্যুয়াল IP পুল",otdr:"OTDR ফাইবার লোকেটর",night_boost:"টার্বো বুস্ট",hrm_salary_advances:"বেতন অগ্রিম হিসাব",cash_handover:"আদায়কারী ক্যাশ হস্তান্তর",upstream_sla:"আপস্ট্রিম SLA ও ল্যাটেন্সি",client_timeline:"গ্রাহকের টাইমলাইন",migration_wizard:"এক্সেল ও মাইক্রোটিক মাইগ্রেশন",field_onu_barcode:"ফিল্ড ONU বারকোড",network_config_backup:"নেটওয়ার্ক কনফিগ ব্যাকআপ",inventory_public_verify:"POS ইনভয়েস যাচাই",sms_module:"এসএমএস মডিউল"};
const configLabels:Record<ModuleHealthRow["configuration"]|FeatureHealthRow["configuration"],Words>={core:["Core · always on","কোর · স্থায়ী"],entitled:["Access allowed · not verified","অনুমোদিত · যাচাই হয়নি"],denied:["Access denied","অ্যাক্সেস বন্ধ"],unknown:["Unknown","অজানা"],active:["ON · configured","ON · সেট করা আছে"],disabled:["OFF · configured","OFF · সেটিংসে বন্ধ"],locked:["Locked","লক করা"]};
const healthLabels:Record<HealthState,Words>={readable:["Metadata readable","মেটাডাটা পড়া যায়"],recent_error:["Recent error observed","সাম্প্রতিক ত্রুটি পাওয়া গেছে"],stale:["Stale error evidence","পুরোনো ত্রুটির তথ্য"],unavailable:["Check unavailable","যাচাই করা যায়নি"],unknown:["Unverified","যাচাই হয়নি"],not_checked:["Not checked · feature off or unknown","যাচাই হয়নি · ফিচার বন্ধ বা অজানা"]};
const probeNames:Record<NonNullable<ModuleHealthRow["probe"]>,Words>={AUTH:["Auth metadata","লগইন মেটাডাটা"],CLIENT_POP:["Client/POP metadata","গ্রাহক ও POP মেটাডাটা"],BILLING:["Settlement metadata","সেটেলমেন্ট মেটাডাটা"],MIKROTIK_API:["Router command metadata","রাউটার কমান্ড মেটাডাটা"],OLT_SNMP:["OLT sample metadata","OLT স্যাম্পল মেটাডাটা"],SMS_SWITCH:["SMS switch metadata","এসএমএস সুইচ মেটাডাটা"],ATTENDANCE:["Attendance metadata","হাজিরা মেটাডাটা"],UI_PORTAL:["Invoice metadata","ইনভয়েস মেটাডাটা"]};

function OverviewConfigControl({data,bn,onRefresh,busy}:{data:NonNullable<ModuleHealthReview["overviewControl"]>;bn:boolean;onRefresh:()=>void;busy:boolean}){
 const [pending,setPending]=useState(false),[message,setMessage]=useState("");
 const controller=useRef<AbortController|null>(null);
 useEffect(()=>()=>controller.current?.abort(),[]);
 const t=(en:string,local:string)=>bn?local:en,label=(mode:string)=>mode==="on"?"ON":mode==="off"?"OFF":t("Default (OFF)","ডিফল্ট (OFF)");
 async function submit(event:FormEvent<HTMLFormElement>){
  event.preventDefault();if(busy||controller.current)return;
  const form=event.currentTarget,fields=new FormData(form),pin=String(fields.get("pin")??""),confirmed=fields.has("confirm");
  const rollback=(event.nativeEvent as SubmitEvent).submitter?.getAttribute("value")==="rollback";
  if(!confirmed||!pin||rollback&&data.rollbackMode===null)return;
  const next=new AbortController();controller.current=next;setPending(true);setMessage("");form.reset();
  try{
   const response=await fetch("/api/system/module-health",{method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",signal:next.signal,headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify({op:rollback?"overview-config-rollback":"overview-feature",expectedMode:data.mode,expectedRevision:data.revision,confirm:true,pin,...(rollback?{}:{mode:data.mode==="on"?"off":"on"})})});
   if(next.signal.aborted)return;
   setMessage(response.ok?t("Configuration saved. Checking current status.","সেটিংস সংরক্ষিত। বর্তমান অবস্থা দেখা হচ্ছে।"):response.status===409?t("Settings changed. Refresh and review before saving.","সেটিংস বদলেছে। হালনাগাদ করে আবার দেখুন।"):t("Verification or save failed. Check the current status before retrying.","যাচাই বা সংরক্ষণ হয়নি। আবার চেষ্টা করার আগে বর্তমান অবস্থা দেখুন।"));onRefresh();
  }catch{if(!next.signal.aborted){setMessage(t("Result uncertain. Check current status before retrying.","ফলাফল নিশ্চিত নয়। আবার চেষ্টা করার আগে বর্তমান অবস্থা দেখুন।"));onRefresh();}}
  finally{if(!next.signal.aborted){controller.current=null;setPending(false);}}
 }
 return <section className="hub-metric hub-overview-control" aria-label={t("Qualified dashboard overview configuration","যাচাইকৃত ড্যাশবোর্ড সারাংশ সেটিংস")}>
  <h3>{t("Optional Dashboard Overview only","শুধু ঐচ্ছিক ড্যাশবোর্ড সারাংশ")}</h3><p>{t("Current setting","বর্তমান সেটিংস")}: <strong>{label(data.mode)}</strong></p>
  <p>{t("This setting changes only the optional summary and its diagnostic timestamps. Core Dashboard, billing, payments and devices are unchanged.","এটি শুধু ঐচ্ছিক সারাংশ ও তার ডায়াগনস্টিক সময়ের তথ্য নিয়ন্ত্রণ করে। মূল ড্যাশবোর্ড, বিলিং, পেমেন্ট ও ডিভাইস অপরিবর্তিত থাকবে।")}</p>
  {data.rollbackMode!==null&&<p>{t("Verified prior configuration from this same build","এই বিল্ডের যাচাইকৃত আগের সেটিংস")}: <strong>{label(data.rollbackMode)}</strong></p>}
  <form className="hub-form" onSubmit={submit}><label>{t("Current security PIN","বর্তমান সিকিউরিটি পিন")}<input name="pin" type="password" inputMode="numeric" autoComplete="off" pattern="[0-9]{8,16}" required maxLength={16}/></label>
   <label className="hub-check"><input type="checkbox" name="confirm" required/>{t("I confirm this optional configuration change.","আমি শুধু এই ঐচ্ছিক সেটিংসের পরিবর্তন নিশ্চিত করছি।")}</label>
   <button type="submit" value="toggle" disabled={pending||busy}>{data.mode==="on"?t("Turn optional overview OFF","ঐচ্ছিক সারাংশ OFF করুন"):t("Turn optional overview ON","ঐচ্ছিক সারাংশ ON করুন")}</button>
   {data.rollbackMode!==null&&<button type="submit" value="rollback" className="hub-secondary" disabled={pending||busy}>{t("Restore verified prior configuration","যাচাইকৃত আগের কনফিগারেশন ফেরান")}</button>}
  </form><small>{t("Configuration restore only — not a code or database rollback.","শুধু কনফিগারেশন ফেরত — কোড বা ডাটাবেজ রোলব্যাক নয়।")}</small>{message&&<p role="status">{message}</p>}
 </section>;
}

export function ModuleHealth({data,bn,busy,onRefresh}:{data:ModuleHealthReview;bn:boolean;busy:boolean;onRefresh:()=>void}){
 const [search,setSearch]=useState(""),[filter,setFilter]=useState("all");
 const t=(words:Words)=>words[bn?1:0],time=(value:string)=>displayCalendarDate(value,true)+" UTC";
 const query=search.trim().toLowerCase(),matches=(id:string,label:string)=>!query||id.toLowerCase().includes(query)||label.toLowerCase().includes(query);
 const modules=data.modules.filter(row=>matches(row.id,t(names[row.id]))&&(filter==="all"||filter==="core"&&row.configuration==="core"||filter==="errors"&&["recent_error","stale","unavailable"].includes(row.health)||filter==="unknown"&&["unknown","not_checked"].includes(row.health)));
 const features=data.features.filter(row=>matches(row.id,bn?featureNames[row.id]:row.label)&&(filter==="all"||filter==="on"&&row.configuration==="active"||filter==="off"&&["disabled","locked"].includes(row.configuration)||filter==="unknown"&&row.configuration==="unknown"));
 const counts=[{label:["Core workflows","কোর মডিউল"] as Words,value:data.modules.filter(m=>m.configuration==="core").length},{label:["Configured add-ons ON","চালু অ্যাড-অন"] as Words,value:data.features.every(m=>m.configuration==="unknown")?"—":data.features.filter(m=>m.configuration==="active").length},{label:["Configured add-ons OFF","বন্ধ অ্যাড-অন"] as Words,value:data.features.every(m=>m.configuration==="unknown")?"—":data.features.filter(m=>["disabled","locked"].includes(m.configuration)).length},{label:["Modules with recent error evidence","সাম্প্রতিক ত্রুটির মডিউল"] as Words,value:data.modules.filter(m=>m.health==="recent_error").length}];
 return <section className="hub-native module-health-review" aria-label={bn?"মডিউল স্বাস্থ্য ও নিরাপদ আপডেট":"Module Health & Safe Update Monitor"} aria-busy={busy}>
  <div className="hub-module-toolbar"><p>{bn?"শুধু সংরক্ষিত মেটাডাটা ও সাম্প্রতিক ত্রুটির প্রমাণ। কোনো লাইভ রাউটার, পেমেন্ট, বার্তা বা কালেক্টর পরীক্ষা হয় না।":"Only stored metadata and recent error evidence are checked. No live router, payment, message or collector tests run."}</p><button type="button" className="hub-secondary" disabled={busy} onClick={onRefresh}>{bn?"অবস্থা দেখুন":"Refresh health"}</button></div>
  <div className="hub-metrics">{counts.map(metric=><div className="hub-metric" key={metric.label[0]}><span>{t(metric.label)}</span><strong>{metric.value}</strong></div>)}</div>
  <div className="hub-metric"><span>{bn?"সর্বশেষ মেটাডাটা যাচাই":"Last metadata check"}: <time dateTime={data.checkedAt}>{time(data.checkedAt)}</time></span><span>{bn?"চলমান বিল্ডের সোর্স কমিট":"Running build source commit"}</span><code>{data.releaseSha??(bn?"যাচাইকৃত পরিচয় পাওয়া যায়নি":"Verified identity unavailable")}</code><small>{bn?"এটি পুরো বিল্ডের পরিচয়; আলাদা মডিউলের ভার্সন নয়।":"This is the build identity, not a separate module version."}</small></div>
  <div className="hub-module-toolbar"><label>{bn?"মডিউল খুঁজুন":"Find module"}<input type="search" value={search} onChange={event=>setSearch(event.target.value)}/></label><label>{bn?"ফিল্টার":"Filter"}<select value={filter} onChange={event=>setFilter(event.target.value)}>{([["all","All","সব"],["core","Core","কোর"],["on","Configured ON","চালু"],["off","Configured OFF / locked","বন্ধ / লক"],["errors","Errors & unavailable","ত্রুটি ও অনুপলব্ধ"],["unknown","Unverified","যাচাই হয়নি"]] as const).map(([value,en,local])=><option value={value} key={value}>{bn?local:en}</option>)}</select></label></div>
  {!!modules.length&&<><h3>{bn?"মডিউল অ্যাক্সেস ও স্বাস্থ্য":"Module access & health"}</h3><div className="hub-module-grid">{modules.map(row=><article key={row.id} className="hub-module-card" data-module-health={row.id}>
    <h4>{t(names[row.id])}</h4><span className="hub-module-badge" data-state={row.configuration}>{t(configLabels[row.configuration])}</span><strong className="hub-module-badge" data-state={row.health}>{t(healthLabels[row.health])}</strong>
    {row.probe&&<small>{t(probeNames[row.probe])}</small>}{row.lastErrorAt&&<small>{bn?"শেষ রেকর্ড করা ত্রুটি":"Last recorded error"}: <time dateTime={row.lastErrorAt}>{time(row.lastErrorAt)}</time></small>}
    {row.recentErrorMinimum&&<small>{bn?"গত ২৪ ঘণ্টায় অন্তত ১টি ত্রুটি; মোট সংখ্যা অজানা।":"At least one error in 24h; total count unknown."} {row.probe&&<code>[{row.probe}]</code>}</small>}
  </article>)}</div></>}
  {!!features.length&&<><h3>{bn?"নেটিভ অ্যাড-অন সেটিংস (শুধু অবস্থা)":"Native add-on settings (status only)"}</h3><div className="hub-module-grid">{features.map(row=><article key={row.id} className="hub-module-card" data-feature-health={row.id}><h4>{bn?featureNames[row.id]:row.label.split(" / ")[0]}</h4><span className="hub-module-badge" data-state={row.configuration}>{t(configLabels[row.configuration])}</span></article>)}</div></>}
  {!modules.length&&!features.length&&<p role="status">{bn?"কোনো মিল নেই":"No matching modules"}</p>}
  {data.overviewControl&&<OverviewConfigControl data={data.overviewControl} bn={bn} busy={busy} onRefresh={onRefresh}/>}
  <section className="hub-metric" aria-label={bn?"নিরাপদ আপডেট ও কোড রোলব্যাক":"Safe update & code rollback"}><strong>{bn?"অপেক্ষমাণ — রোলব্যাক যাচাই প্রয়োজন":"HOLD — rollback verification required"}</strong><p>{bn?"কোর মডিউল বন্ধ করা যাবে না। উপরের যাচাইকৃত ঐচ্ছিক সেটিংস ছাড়া অন্য কোনো টগল, আপডেট বা কোড রোলব্যাক এখন অনুমোদিত নয়।":"Core modules are not editable here. Other toggles, updates and code rollback remain unqualified. Only the verified optional configuration shown above, when available, may be changed."}</p><small>{bn?"সম্পূর্ণ Worker বা D1 রিস্টোরকে মডিউল রোলব্যাক বলা হয় না।":"Whole Worker or D1 restore is not a module rollback."}</small></section>
 </section>;
}
