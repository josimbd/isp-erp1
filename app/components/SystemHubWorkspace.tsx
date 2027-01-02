import {lazy,Suspense,useEffect,useRef,useState,type FormEvent} from "react";
import {Link,useNavigation,useRevalidator,useRouteLoaderData} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";
import {displayCalendarDate} from "../lib/display-format";
import {authenticateBrowserPasskey} from "../lib/passkey-browser";
import {ModuleHealth} from "./ModuleHealth";
import {CommercialLifecycleWorkspace} from "./CommercialLifecycleWorkspace";
const IspPackages=lazy(()=>import("./IspPackages").then(m=>({default:m.IspPackages})));
const OtpChannels=lazy(()=>import("./OtpChannels").then(m=>({default:m.OtpChannels})));
import {SystemHubAiTraining} from "./SystemHubAiTraining";
import {SystemHubGatewayCenter} from "./SystemHubGatewayCenter";
import {SystemHubSmsResale} from "./SystemHubSmsResale";
import {hubTabs,hubTabOf} from "../lib/system-hub-tabs";
const LicenseManager=lazy(()=>import("./LicenseManager").then(m=>({default:m.LicenseManager})));
import type {SafetyBackupReview} from "../lib/platform-backup-review.server";
import type {TrackerSetting,ReleaseTrackerReview} from "../lib/system-hub-tracker.server";
import type {HubProjection,HubSection} from "../lib/system-hub-projections.server";
type Status={ready:boolean;pinConfigured:boolean;unlocked:boolean;passkeyReady:boolean;expiresAt?:number|null};
type HubData={status:Status;section:HubSection;projection:HubProjection|null;moduleHealthAvailable?:boolean;ispPackagesAvailable?:boolean;releaseTracker?:(Partial<TrackerSetting>&{enabled:boolean})|null};
type AuditRow=Record<string,string|number|null>;
type Answer={ok?:boolean;challenge?:string;rpId?:string;credentialId?:string;audit?:AuditRow[];status?:Status};
const labels:Record<string,string>={overview:"Overview",vault:"Vault metadata",sessions:"Login & sessions",audit:"Operational audit",backup:"Backup & recovery",storage:"Storage governance",collector:"Collector & nodes",constitution:"AI & System Rules","security-monitor":"Platform Security Audit Monitor","module-health":"Module Health & Safe Update Monitor",branding:"White-label Branding",billing:"Billing & VAT Defaults","pop-policy":"POP Global Policy",gateways:"Gateways, SMS & WhatsApp","gateway-center":"Gateway Center","sms-resale":"JOSLink SMS resale",hrm:"HRM & Kiosk Defaults","ai-training":"AI Training (Built-in AI)","isp-packages":"ISPs & packages","release-tracker":"Release Tracker"};
const bn:Record<string,string>={
 "Release Tracker":"রিলিজ ট্র্যাকার","Release Tracker settings":"রিলিজ ট্র্যাকার সেটিংস",
 "Show in System Hub":"সিস্টেম হাবে দেখান",
 "Save settings":"সেটিংস সংরক্ষণ করুন","Tracker settings saved.":"ট্র্যাকার সেটিংস সংরক্ষিত হয়েছে।",
 "Current ERP build":"বর্তমান ERP বিল্ড","Provider data":"প্রোভাইডারের তথ্য","Running commit":"চলমান কমিট","Worker version":"চলমান Worker ভার্সন","Unavailable":"পাওয়া যায়নি","Not configured":"সেটআপ হয়নি","Denied":"অনুমতি নেই","Limited":"সীমিত ফলাফল","Observed":"পর্যবেক্ষিত","Not supported":"সমর্থিত নয়","Recent pull requests":"সাম্প্রতিক পুল রিকোয়েস্ট","Recent workflow runs":"সাম্প্রতিক ওয়ার্কফ্লো রান","Published release notes":"প্রকাশিত রিলিজ নোট","No entries in the observed page.":"পর্যবেক্ষিত পাতায় কোনো তথ্য নেই।","Read-only evidence; workflow results do not authorize merge or deployment.":"শুধু যাচাইয়ের তথ্য; ওয়ার্কফ্লোর ফলাফল মার্জ বা ডিপ্লয়ের অনুমোদন নয়।","Configure the existing GitHub provider in Platform Security Audit Monitor.":"Platform Security Audit Monitor-এ বিদ্যমান GitHub প্রোভাইডার সেটআপ করুন।","Refresh release status":"রিলিজের অবস্থা দেখুন","Draft":"খসড়া","Open":"খোলা","Merged":"মার্জ হয়েছে","Closed":"বন্ধ","Running build match":"চলমান বিল্ডের মিল","Workflow status":"ওয়ার্কফ্লোর অবস্থা","Repository":"রিপোজিটরি","Checked at":"যাচাইয়ের সময়","Not verified":"যাচাই হয়নি","Deployment verification":"ডিপ্লয় যাচাই",
 "Settings changed. Reload before saving.":"সেটিংস বদলেছে। আবার লোড করে সংরক্ষণ করুন।",
 "Mandatory same-account D1 safety backup":"বাধ্যতামূলক একই অ্যাকাউন্টের D1 নিরাপত্তা ব্যাকআপ",
 "Review only — no backup, deletion or restore is executed here.":"শুধু যাচাই — এখান থেকে ব্যাকআপ, ডিলিট বা রিস্টোর চালানো হয় না।",
 "Optional ISP Multi-Storage copies do not replace or disable this protection.":"ISP-এর ঐচ্ছিক মাল্টি-স্টোরেজ কপি এই সুরক্ষা বাতিল বা প্রতিস্থাপন করে না।",
 "Signed provider evidence review ready":"স্বাক্ষরিত প্রোভাইডার প্রমাণ যাচাইয়ের জন্য প্রস্তুত","HOLD — verification required":"অপেক্ষমাণ — যাচাই প্রয়োজন",
 "Not configured or qualified":"সেটআপ বা যোগ্যতা যাচাই হয়নি","Evidence unavailable":"প্রমাণ পাওয়া যায়নি","Ownership or signature mismatch":"মালিকানা বা স্বাক্ষর মেলেনি","Stale or incomplete evidence":"তথ্য পুরোনো বা অসম্পূর্ণ",
 "Verified restore evidence unavailable":"যাচাইকৃত রিস্টোর প্রমাণ পাওয়া যায়নি","Retention and last-good protection prevent the target":"রিটেনশন ও শেষ ভালো ব্যাকআপ সুরক্ষার কারণে লক্ষ্য পূরণ সম্ভব নয়","Too many candidates for one safe review":"একবারের নিরাপদ পর্যালোচনার জন্য অনেক বেশি ব্যাকআপ",
 "Retention days":"রিটেনশন দিন","Configured capacity budget":"নির্ধারিত ধারণক্ষমতা","Capacity watermark":"ধারণক্ষমতার সতর্কতা সীমা","Observed usage":"পর্যবেক্ষিত ব্যবহার","Capacity checked":"ধারণক্ষমতা যাচাইয়ের সময়","days":"দিন",
 "Estimated after dry run":"ড্রাই রান শেষে আনুমানিক ব্যবহার","Time Travel window":"টাইম ট্রাভেল মেয়াদ","Signed verification time":"স্বাক্ষরিত যাচাইয়ের সময়","Verified archives":"যাচাইকৃত আর্কাইভ",
 "Oldest-first retention candidates (preview only)":"পুরোনো আর্কাইভ আগে (শুধু পূর্বরূপ)","No eligible retention candidates":"রিটেনশনের উপযোগী আর্কাইভ নেই",
 "Restore preview":"রিস্টোর পূর্বরূপ","Preview isolated restore":"আইসোলেটেড রিস্টোরের পূর্বরূপ","Archive":"আর্কাইভ","Created":"তৈরির সময়","Verified at":"যাচাইয়ের সময়",
 "The restore must use an isolated target in the same installation account. It requires fresh verified recovery evidence and explicit owner approval; this preview does not queue an action.":"রিস্টোর একই ইনস্টলেশন অ্যাকাউন্টের আলাদা টার্গেটে করতে হবে। নতুন যাচাইকৃত রিকভারি প্রমাণ ও মালিকের স্পষ্ট অনুমতি প্রয়োজন; এই পূর্বরূপ কোনো কাজ চালু করে না।",
 "No restore qualifies for preview":"পূর্বরূপের উপযোগী রিস্টোর নেই","The byte budget is operator-configured, not the R2 free-tier GB-month allowance.":"বাইট সীমা অপারেটরের নির্ধারিত; এটি R2 ফ্রি-টিয়ারের GB-month বরাদ্দ নয়।",

 "Module Health & Safe Update Monitor":"মডিউল স্বাস্থ্য ও নিরাপদ আপডেট",
 "White-label Branding":"হোয়াইট-লেবেল ব্র্যান্ডিং","Billing & VAT Defaults":"বিলিং ও ভ্যাট ডিফল্ট","MikroTik / SNMP / OLT Collectors":"MikroTik / SNMP / OLT কালেক্টর","POP Global Policy":"POP সাধারণ নীতি","Gateways, SMS & WhatsApp":"গেটওয়ে, SMS ও WhatsApp","HRM & Kiosk Defaults":"HRM ও কিয়স্ক ডিফল্ট","License & Audit Logs":"লাইসেন্স ও অডিট লগ","AI Training & Rules":"এআই প্রশিক্ষণ ও নিয়ম","AI Training (Built-in AI)":"এআই প্রশিক্ষণ (বিল্ট-ইন এআই)","Command center sections":"কমান্ড সেন্টারের বিভাগ",
 "Open native Appearance Studio":"বিদ্যমান অ্যাপিয়ারেন্স স্টুডিও খুলুন","Open native Invoice & Receipt Branding":"বিদ্যমান ইনভয়েস ও রসিদের ব্র্যান্ডিং খুলুন","Open native Mobile App Branding":"বিদ্যমান মোবাইল অ্যাপ ব্র্যান্ডিং খুলুন",
 "ISP VAT preset":"ISP ভ্যাট হার","Automatic Internet OFF":"স্বয়ংক্রিয় ইন্টারনেট বন্ধ","Internet OFF grace days":"ইন্টারনেট বন্ধের গ্রেস দিন","Billing suspension grace days":"বিলিং স্থগিতের গ্রেস দিন","Pro-rata first bill":"প্রথম বিল আনুপাতিক","Free clients ৳0 record":"ফ্রি গ্রাহকের ৳০ রেকর্ড","VIP clients (never auto OFF)":"VIP গ্রাহক (কখনো স্বয়ংক্রিয় বন্ধ নয়)","No VAT packages":"ভ্যাটমুক্ত প্যাকেজ","Not set":"সেট করা হয়নি","VAT Included":"ভ্যাটসহ","VAT Excluded":"ভ্যাট ছাড়া","On":"চালু","Off":"বন্ধ",
 "Open native Billing, Grace & Pro-rata":"বিদ্যমান বিলিং, গ্রেস ও আনুপাতিক সেটিং খুলুন","Open native VAT Preset":"বিদ্যমান ভ্যাট হার খুলুন","Open native Package VAT":"বিদ্যমান প্যাকেজ ভ্যাট খুলুন","Open native Billing Schedule":"বিদ্যমান বিলিং সময়সূচি খুলুন",
 "Branches":"ব্রাঞ্চ","POPs":"POP","Open native Branch & POP Policy":"বিদ্যমান ব্রাঞ্চ ও POP নীতি খুলুন","Open native Enterprise Control":"বিদ্যমান এন্টারপ্রাইজ কন্ট্রোল খুলুন",
 "SMS module":"SMS মডিউল","Open native SMS & WhatsApp":"বিদ্যমান SMS ও WhatsApp খুলুন",
 "Attendance devices":"হাজিরা ডিভাইস","Open native Attendance Shifts":"বিদ্যমান হাজিরা শিফট খুলুন","Open native Kiosk & Attendance Devices":"বিদ্যমান কিয়স্ক ও হাজিরা ডিভাইস খুলুন","Open native Kiosk Enrollment":"বিদ্যমান কিয়স্ক নিবন্ধন খুলুন","Open native Attendance Locations":"বিদ্যমান হাজিরার স্থান খুলুন",
 "Gateway Center":"গেটওয়ে সেন্টার","JOSLink SMS resale":"JOSLink SMS বিক্রি","Gateways set up":"সেটআপ হওয়া গেটওয়ে","Gateways live":"লাইভ গেটওয়ে","Errors (7 days)":"এরর (৭ দিন)",
 "Approved knowledge":"অনুমোদিত জ্ঞান-এন্ট্রি","Switched OFF":"বন্ধ রাখা","Open native AI Command Center":"বিদ্যমান AI কমান্ড সেন্টার খুলুন",
 "Active MikroTik routers":"সক্রিয় MikroTik রাউটার","Open native Network Collector":"বিদ্যমান নেটওয়ার্ক কালেক্টর খুলুন","Open native OLT SNMP Monitoring":"বিদ্যমান OLT SNMP মনিটরিং খুলুন","Open native Network Connectors":"বিদ্যমান নেটওয়ার্ক কানেক্টর খুলুন",
 "AI & System Rules":"এআই ও সিস্টেম নিয়ম","Platform Security Audit Monitor":"প্ল্যাটফর্ম নিরাপত্তা অডিট","Open native AI & System Rules":"বিদ্যমান এআই ও সিস্টেম নিয়ম খুলুন","Open native Platform Security Audit Monitor":"বিদ্যমান প্ল্যাটফর্ম নিরাপত্তা অডিট খুলুন",
 "ISPs & packages":"ISP ও প্যাকেজ",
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
function SafetyBackupPanel({data,t}:{data:SafetyBackupReview;t:(value:string)=>string}){
 const [selected,setSelected]=useState<string|null>(null);
 const archive=data.restores.find(x=>x.id===selected);
 const bytes=(v:number|null)=>v===null?"—":(v/2**30).toFixed(2)+" GiB";
 const time=(v:string|null)=>{const stamp=displayCalendarDate(v,true);return stamp==="—"?stamp:stamp+" UTC";};
 const reason:Record<SafetyBackupReview["reason"],string>={not_configured:"Not configured or qualified",evidence_unavailable:"Evidence unavailable",ownership_or_signature_invalid:"Ownership or signature mismatch",stale_or_incomplete:"Stale or incomplete evidence",restore_evidence_missing:"Verified restore evidence unavailable",retention_floor:"Retention and last-good protection prevent the target",bounded_review:"Too many candidates for one safe review",ready:"Signed provider evidence review ready"};
 const metric=(label:string,value:string|number|null)=><div key={label} className="hub-metric"><span>{t(label)}</span><strong>{value??"—"}</strong></div>;
 return <section className="hub-native" aria-label={t("Mandatory same-account D1 safety backup")}>
  <h3>{t("Mandatory same-account D1 safety backup")}</h3>
  <p>{t("Review only — no backup, deletion or restore is executed here.")}</p>
  <p>{t("Optional ISP Multi-Storage copies do not replace or disable this protection.")}</p>
  <p role="status"><strong>{t(data.status==="HOLD"?"HOLD — verification required":"Signed provider evidence review ready")}</strong>{data.status==="HOLD"&&<> · {t(reason[data.reason])}</>}</p>
  <div className="hub-metrics">
   {metric("Retention days",data.retentionDays)}
   {metric("Configured capacity budget",bytes(data.capacityBytes))}
   {metric("Capacity watermark",data.watermarkPercent===null?null:data.watermarkPercent+"%")}
   {metric("Observed usage",bytes(data.usedBytes))}
   {metric("Capacity checked",time(data.observedAt))}
   {metric("Estimated after dry run",bytes(data.afterBytes))}
   {metric("Time Travel window",data.timeTravelDays===null?null:data.timeTravelDays+" "+t("days"))}
   {metric("Signed verification time",time(data.timeTravelCheckedAt))}
   {metric("Verified archives",data.verifiedArchives)}
  </div>
  <p>{t("The byte budget is operator-configured, not the R2 free-tier GB-month allowance.")}</p>
  <h3>{t("Oldest-first retention candidates (preview only)")}</h3>
  {data.fifo.length?<ul>{data.fifo.map(a=><li key={a.id}>{time(a.createdAt)} · {bytes(a.bytes)}</li>)}</ul>:<p>{t("No eligible retention candidates")}</p>}
  <h3>{t("Restore preview")}</h3>
  {data.status==="review_ready"&&data.restores.length?data.restores.map(a=><button type="button" key={a.id} className="hub-secondary" onClick={()=>setSelected(a.id)}>{t("Preview isolated restore")} · {time(a.createdAt)}</button>):<p>{t("No restore qualifies for preview")}</p>}
  {archive&&data.status==="review_ready"&&<div className="hub-metric" role="status"><span>{t("Archive")}: {archive.id}</span><span>{t("Created")}: {time(archive.createdAt)}</span><span>{t("Verified at")}: {time(archive.verifiedAt)}</span>
   <p>{t("The restore must use an isolated target in the same installation account. It requires fresh verified recovery evidence and explicit owner approval; this preview does not queue an action.")}</p></div>}
 </section>;
}
function NativeReleaseReview({data,t,busy,onRefresh}:{data:ReleaseTrackerReview;t:(s:string)=>string;busy:boolean;onRefresh:()=>void}){
 const status=(s:string)=>t(({ok:"Observed",not_configured:"Not configured",denied:"Denied",limited:"Limited",unavailable:"Unavailable",unsupported:"Not supported"} as Record<string,string>)[s]??"Unavailable");
 return <div className="hub-release-review" data-hub-release-tracker>
  <div className="hub-module-toolbar"><p>{t("Read-only evidence; workflow results do not authorize merge or deployment.")}</p><button type="button" disabled={busy} onClick={onRefresh}>{t("Refresh release status")}</button></div>
  <div className="hub-metrics">
   <div className="hub-metric"><span>{t("Running commit")}</span><code>{data.releaseSha??t("Unavailable")}</code></div>
   <div className="hub-metric"><span>{t("Worker version")}</span><code>{data.workerVersion?.id??t("Not verified")}</code>{data.workerVersion?.createdAt&&<small>{data.workerVersion.createdAt}</small>}</div>
   <div className="hub-metric"><span>{t("Repository")}</span><strong>{data.repository??t("Unavailable")}</strong><small>{status(data.github)}</small></div>
  </div>
  <p>{t("Checked at")}: {data.checkedAt}</p>
  {data.github==="not_configured"&&<p>{t("Configure the existing GitHub provider in Platform Security Audit Monitor.")}</p>}
  <h3>{t("Recent pull requests")} · {status(data.prs.state)}</h3>
  {data.prs.rows.length?<div className="hub-module-grid">{data.prs.rows.map(pr=><article className="hub-module-card" key={pr.number}><h4>#{pr.number} · {pr.title}</h4><span className="hub-module-badge">{t(({draft:"Draft",open:"Open",merged:"Merged",closed:"Closed"} as const)[pr.state])}</span><small>{pr.branch}</small><code>{pr.head}</code></article>)}</div>:<p>{t(data.prs.state==="ok"?"No entries in the observed page.":"Unavailable")}</p>}
  <h3>{t("Recent workflow runs")} · {status(data.runs.state)}</h3>
  {data.runs.rows.length?<div className="hub-module-grid">{data.runs.rows.map((run,i)=><article className="hub-module-card" key={run.head+run.name+i}><h4>{run.name}</h4><span className="hub-module-badge" data-state={run.conclusion==="success"?"active":run.conclusion==="failure"?"recent_error":undefined}>{run.status}{run.conclusion?" · "+run.conclusion:""}</span><code>{run.head}</code>{data.releaseSha!==null&&run.head===data.releaseSha&&<small>{t("Running build match")}</small>}{run.updatedAt&&<small>{run.updatedAt}</small>}</article>)}</div>:<p>{t(data.runs.state==="ok"?"No entries in the observed page.":"Unavailable")}</p>}
  <h3>{t("Published release notes")} · {status(data.notes.state)}</h3>
  {data.notes.rows.length?<div className="hub-module-grid">{data.notes.rows.map(note=><article className="hub-module-card" key={note.tag}><h4>{note.name}</h4><small>{note.tag} {note.publishedAt??""}</small><p>{note.summary}</p></article>)}</div>:<p>{t(data.notes.state==="ok"?"No entries in the observed page.":"Unavailable")}</p>}
 </div>;
}
export function SystemHubWorkspace({data}:{data:HubData}){
 const {language}=useUiLanguage(),t=(s:string)=>language==="bn"?(bn[s]??s):s;
 const revalidator=useRevalidator(),navigation=useNavigation();
 const root=useRouteLoaderData("root") as {hiddenMenuPaths?:string[];platformOwner?:boolean;sessionPermissions?:string[];licenseManager?:boolean;cacheVisibility?:{license?:boolean}}|undefined;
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
 const unlocked=data.status.unlocked&&!expired&&!visibilityPending&&navigation.state==="idle";
 const tracker=root?.platformOwner===true&&unlocked?data.releaseTracker:null;
 const visibleSections=(list:readonly HubSection[])=>list.filter(section=>section!=="isp-packages"||(root?.platformOwner===true&&data.ispPackagesAvailable===true)).filter(section=>section!=="module-health"||(root?.platformOwner===true&&data.moduleHealthAvailable===true)).filter(section=>section!=="release-tracker"||tracker?.enabled===true);
 const currentTab=hubTabOf(data.section),railSections=visibleSections(currentTab.sections);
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
 async function saveTracker(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  if(!tracker||tracker.revision===undefined||!beginBusy())return;
  const form=event.currentTarget,values=new FormData(form),current=generation.current;
  try{
   const response=await post({op:"release-tracker",enabled:values.has("enabled"),revision:tracker.revision,pin:values.get("pin")});
   if(current!==generation.current)return;
   if(response.status===409){setMessage("Settings changed. Reload before saving.");void revalidator.revalidate();return;}
   if(!response.ok){fail(response.status);if(response.status===401||response.status===403)void revalidator.revalidate();return;}
   await revalidator.revalidate();
   if(current===generation.current)setMessage("Tracker settings saved.");
  }catch{fail(503);}finally{
   const pin=form.elements.namedItem("pin");
   if(pin instanceof HTMLInputElement)pin.value="";
   endBusy();
  }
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
   <><nav className="hub-tabs" aria-label={t("System Hub")}>{hubTabs.map(tab=>{const first=visibleSections(tab.sections)[0];return first&&<Link key={tab.id} to={"/system-hub?section="+first} data-menu-key={"system-hub-tab-"+tab.id} aria-current={currentTab.id===tab.id?"page":undefined} className={"hub-tab"+(currentTab.id===tab.id?" hub-current":"")}>{t(tab.label)}</Link>;})}</nav>
   <div className={"hub-layout"+(railSections.length<2?" is-single":"")}>
    {railSections.length>1&&<nav className="hub-rail" aria-label={t("Command center sections")}>{railSections.map(section=><Link key={section} data-menu-key={section==="release-tracker"?"system-hub.release-tracker":undefined} to={"/system-hub?section="+section} aria-current={data.section===section?"page":undefined} className={data.section===section?"hub-current":""}>{t(labels[section])}</Link>)}
    </nav>}
    <section className="hub-panel"><h2>{t(data.section==="module-health"&&!(root?.platformOwner===true&&data.moduleHealthAvailable===true)?"No authorized information is available.":labels[data.section])}</h2>
     {data.section==="audit"?<><p>{t("Audit review requires a new one-use PIN confirmation.")}</p><form className="hub-form" onSubmit={review}>{pinInput("pin","Security PIN")}<label className="hub-check"><input name="confirm" type="checkbox" required/>{t("I confirm this read-only, redacted audit review.")}</label><button type="submit" disabled={busy}>{t(busy?"Working…":"Review audit")}</button></form>{auditRows!==null&&table(auditRows)}</>:
     data.projection?.section===data.section?<><div className="hub-metrics">{data.projection.metrics.map(metric=><div className="hub-metric" key={metric.label}><span>{t(metric.label)}</span><strong>{metric.value===null?"—":t(String(metric.value))}</strong></div>)}</div>
      {data.projection.rows&&table(data.projection.rows)}
      {!!data.projection.links?.length&&<div className="hub-native"><p>{t("Native modules use their own access controls.")}</p>{data.projection.links.filter(link=>root?.platformOwner===true&&!root.hiddenMenuPaths?.includes(link.to)).map(link=><Link key={link.to} to={link.to}>{t(link.label)}</Link>)}</div>}
      {data.section==="ai-training"&&root?.platformOwner===true&&<SystemHubAiTraining bn={language==="bn"}/>}
      {data.section==="sms-resale"&&root?.platformOwner===true&&<SystemHubSmsResale bn={language==="bn"}/>}
      {data.section==="gateway-center"&&root?.platformOwner===true&&data.projection.gatewayCenter&&<SystemHubGatewayCenter data={data.projection.gatewayCenter} bn={language==="bn"} busy={revalidator.state!=="idle"} onRefresh={()=>void revalidator.revalidate()}/>}
      {data.section==="module-health"&&root?.platformOwner===true&&data.moduleHealthAvailable===true&&data.projection.moduleHealth&&<ModuleHealth data={data.projection.moduleHealth} bn={language==="bn"} busy={revalidator.state!=="idle"} onRefresh={()=>void revalidator.revalidate()}/>}
      {data.section==="backup"&&root?.platformOwner===true&&data.projection.safetyBackup&&<SafetyBackupPanel data={data.projection.safetyBackup} t={t}/>}
      {data.section==="gateways"&&root?.platformOwner===true&&<Suspense fallback={<p role="status">{t("Working…")}</p>}><OtpChannels bn={language==="bn"}/></Suspense>}
      {data.section==="isp-packages"&&root?.platformOwner===true&&data.ispPackagesAvailable===true&&<Suspense fallback={<p role="status">{t("Working…")}</p>}><IspPackages bn={language==="bn"}/></Suspense>}
      {data.section==="release-tracker"&&tracker?.enabled===true&&data.projection.releaseReview&&<NativeReleaseReview data={data.projection.releaseReview} t={t} busy={revalidator.state!=="idle"} onRefresh={()=>void revalidator.revalidate()}/>}
      {data.section==="overview"&&tracker&&tracker.revision!==undefined&&<details className="hub-metric" data-menu-key="system-hub.release-tracker.settings">
       <summary>{t("Release Tracker settings")}</summary>
       <form className="hub-form" onSubmit={saveTracker} key={tracker.revision??"new"}>
        <label className="hub-check"><input type="checkbox" name="enabled" defaultChecked={tracker.enabled}/>{t("Show in System Hub")}</label>
        {pinInput("pin","Security PIN")}
        <button type="submit" disabled={busy}>{t(busy?"Working…":"Save settings")}</button>
       </form>
      </details>}
      {data.section==="overview"&&<>{root?.platformOwner===true&&<CommercialLifecycleWorkspace english={language!=="bn"} nativeLicenseVisible={root.licenseManager===true&&!root.hiddenMenuPaths?.includes("/settings/software-subscription")}/>}{root?.platformOwner===true&&root.licenseManager===true&&!root.hiddenMenuPaths?.includes("/settings/software-subscription")&&<div className="license-workspace"><Suspense fallback={<p role="status">{t("Working…")}</p>}><LicenseManager/></Suspense></div>}{root?.platformOwner===true&&root.cacheVisibility?.license===true&&<div className="hub-native">{!root.hiddenMenuPaths?.includes("/settings/cache-licenses")&&<Link to="/settings/cache-licenses">{t("Cache Licenses")}</Link>}{!root.hiddenMenuPaths?.includes("/settings/cache-enrollment")&&<Link to="/settings/cache-enrollment">{t("Cache Node Enrollment")}</Link>}</div>}<button className="hub-secondary" type="button" disabled={busy} onClick={()=>{setAuditRows(null);setReset(true);}}>{t("Reset PIN")}</button></>}</>:<p>{t("No authorized information is available.")}</p>}
    </section>
   </div></>}
 </main>;
}
