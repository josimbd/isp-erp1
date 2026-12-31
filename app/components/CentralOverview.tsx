import {ReferenceIcon,MetricTile,TrafficArea} from "./ReferenceDesign";
import {useEffect,useState} from "react";
import {Link} from "react-router";
import type {Counts,readCentralOverview} from "../lib/central-overview.server";
type Overview=NonNullable<Awaited<ReturnType<typeof readCentralOverview>>>;
export function CentralOverview({initial,bn,presence,covered,coveredPresence,traffic,billed}:{covered?:{customers:boolean;collected:boolean;due:boolean;today:boolean};initial:Overview;bn:boolean;presence?:{available:boolean;online:number;offline:number};coveredPresence?:{online:boolean;offline:boolean};traffic?:Parameters<typeof TrafficArea>[0]["samples"];billed?:number|null}){
 const [data,setData]=useState<Overview|null>(initial);
 useEffect(()=>{
  setData(initial);
  let active=true,pending=false,timer:number|undefined;
  const controller=new AbortController();
  async function refresh(){
   if(pending||document.hidden)return;pending=true;
   try{
    const r=await fetch("/api/dashboard?view=central-overview",{credentials:"same-origin",cache:"no-store",signal:controller.signal,headers:{Accept:"application/json"}});
    if([401,403,404].includes(r.status)){if(active)setData(null);stop();return;}
    const next:Overview|null=r.ok?await r.json():null;
    if(active)setData(next?.asOf?next:null);
   }catch{if(active)setData(null);}finally{pending=false;}
  }
  function stop(){if(timer!==undefined)window.clearInterval(timer);document.removeEventListener("visibilitychange",refresh);}
  timer=window.setInterval(refresh,60000);
  document.addEventListener("visibilitychange",refresh);
  return ()=>{active=false;controller.abort();stop();};
 },[initial]);
 if(!data)return null;
 const t=(en:string,bengali:string)=>bn?bengali:en;
 const n=(x:number|null|undefined)=>x==null?t("Unavailable","তথ্য পাওয়া যায়নি"):x.toLocaleString(bn?"bn-BD":"en-BD",{maximumFractionDigits:2});
 const money=(x:number|null|undefined)=>x==null?n(x):"৳ "+n(x);
 const clock=(x:number)=>new Intl.DateTimeFormat(bn?"bn-BD":"en-BD",{timeZone:"Asia/Dhaka",day:"numeric",month:"short",hour:"numeric",minute:"2-digit"}).format(x);
 const business=[
 ...(data.customers===undefined?[]:[[t("Total customers","মোট গ্রাহক"),n(data.customers?.total)],[t("Active accounts","সক্রিয় অ্যাকাউন্ট"),n(data.customers?.active)],[t("Expired accounts","মেয়াদোত্তীর্ণ অ্যাকাউন্ট"),n(data.customers?.expired)]]),
 ...(data.cash===undefined||covered?.today?[]:[[t("Collected today","আজকের কালেকশন"),money(data.cash?.today)],[t("Collected this month","চলতি মাসের কালেকশন"),money(data.cash?.month)]]),
 ...(data.debt===undefined?[]:[[t("Outstanding invoices","বকেয়া বিল"),money(data.debt?.amount)]])
 ];
 const health:([string,Counts|null|undefined])[]=[["MikroTik",data.routers],["OLT",data.olt],[t("VPN / Tunnel REST","VPN / টানেল REST"),data.tunnels],[t("Enrolled collectors","নিবন্ধিত কালেক্টর"),data.collector]];
 const alerts:[string,string][]=[];
 if(data.routers && data.routers.stale+data.routers.offline>0)alerts.push([t("Review MikroTik sync","MikroTik সিঙ্ক দেখুন")+" · "+n(data.routers.stale+data.routers.offline),"/modules/mikrotik"]);
 if(data.collector?.offline)alerts.push([t("Check collector heartbeats","কালেক্টরের হার্টবিট দেখুন")+" · "+n(data.collector.offline),data.canOpenCollector?"/network/collector":""]);
 if(data.spikes?.total)alerts.push([t("Open PON offline incidents","একসঙ্গে গ্রাহক অফলাইনের ঘটনা")+" · "+n(data.spikes.total),"/network/nms"]);
 const sources:[string,Overview["paybill"],string][]=[[t("Pay Bill verification or settlement","পে বিল যাচাই বা নিষ্পত্তি"),data.paybill,"/settings/payments"],[t("Daily billing preflight","দৈনিক বিলিং প্রাক্‌যাচাই"),data.preflight,"/billing/list"],[t("Monthly billing job","মাসিক বিল তৈরির কাজ"),data.monthly,"/billing/list"]];
 for(const [name,event,to] of sources)if(event?.stamp)alerts.push([name+" · "+clock(event.stamp),to]);
 const hasNetwork=health.some(([,v])=>v!==undefined);
 const hasAlerts=data.routers!==undefined||data.collector!==undefined||data.spikes!==undefined||sources.some(([,v])=>v!==undefined);
 const unavailable=data.spikes===null||data.routers===null||data.collector===null||sources.some(([,v])=>v===null);
 return <section id="overview-heading" className="jbd-panel central-overview" data-erp-style="dashboard-central-overview" aria-label={t("Dashboard overview","ড্যাশবোর্ডের সারাংশ")}>
  <style>{`.central-overview .ref-client-grid{grid-template-columns:repeat(auto-fit,minmax(min(100%,145px),1fr))}.central-overview .overview-groups{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,225px),1fr));gap:1rem}.central-overview dl{margin:0}.central-overview dl div{padding:.35rem 0;border-bottom:1px solid color-mix(in srgb,currentColor 18%,transparent)}.central-overview .overview-business dl div{display:flex;align-items:baseline;justify-content:space-between;gap:.5rem}.central-overview dd{margin:0;font-weight:600}.central-overview a{text-decoration:underline;color:inherit}.central-overview small{display:block}`}</style>
  <small>{t("Updated","সর্বশেষ হালনাগাদ")} {clock(data.asOf)} · {t("Dhaka time","ঢাকা সময়")}</small>
  {data.customers!==undefined&&(!covered?.customers||presence&&(!coveredPresence?.online||!coveredPresence?.offline))&&<div className="ref-client-grid">{!covered?.customers&&<><MetricTile icon="clients" tone="primary" label={t("Total Clients","মোট গ্রাহক")} value={n(data.customers?.total)}/><MetricTile icon="online" tone="accent" label={t("Active accounts","সক্রিয় অ্যাকাউন্ট")} value={n(data.customers?.active)}/></>}{presence&&<>{!coveredPresence?.online&&<MetricTile icon="online" tone="green" label={t("Online","অনলাইন")} value={presence.available?n(presence.online):"—"}/>}{!coveredPresence?.offline&&<MetricTile icon="offline" tone="red" label={t("Offline","অফলাইন")} value={presence.available?n(presence.offline):"—"}/>}</>}</div>}
  {(data.cash!==undefined||data.debt!==undefined||billed!==undefined)&&<section className="ref-bills">
   <h3><ReferenceIcon name="stack"/>{t("Billing Summary","বিলিং সারাংশ")}</h3>
   <dl>{([
    ["billed",t("Billed","বিল"),billed],
    ["collected",t("Collected","আদায়"),data.cash===undefined||covered?.collected?undefined:data.cash?.month??null],
    ["due",t("Due","বকেয়া"),data.debt===undefined||covered?.due?undefined:data.debt?.amount??null],
    ["advance",t("Advance","অগ্রিম"),data.cash===undefined?undefined:data.cash?.advance??null]
   ] as const).filter(([, ,value])=>value!==undefined).map(([key,label,value])=>
     <div key={key} data-erp-style={"dashboard."+key}
       title={key==="advance"?t("Advance included in this month’s collections","এ মাসের আদায়ের অন্তর্ভুক্ত অগ্রিম"):undefined}>
      <dt>{label}</dt><dd>{money(value)}</dd>
     </div>)}</dl>
  </section>}

  {hasAlerts&&<div className="overview-groups"><div aria-live="polite"><h3>{t("Actionable alerts","করণীয় সতর্কতা")}</h3>{alerts.length?<ul>{alerts.map(([s,to])=><li key={s}>{to?<Link to={to}>{s}</Link>:s}</li>)}</ul>:<p>{t("No alerts reported by the available sources.","যে উৎসগুলোর তথ্য পাওয়া গেছে, সেগুলোতে সতর্কতা নেই।")}</p>}{unavailable&&<small>{t("Some alert sources are unavailable.","কিছু সতর্কতার তথ্য পাওয়া যায়নি।")}</small>}{sources.some(([,v])=>v!==undefined)&&<details className="ref-alert-period"><summary>{t("Alert period","সতর্কতার সময়")}</summary><small>{t("Job and payment alerts cover recorded failures in the past 24 hours.","বিলিং কাজ ও পেমেন্টের সতর্কতায় গত ২৪ ঘণ্টার রেকর্ড করা ব্যর্থতা দেখায়।")}</small></details>}</div></div>}
  {traffic&&<TrafficArea samples={traffic} title={t("Network Traffic","নেটওয়ার্ক ট্রাফিক")} empty={t("No traffic history for this period.","এই সময়ে ট্রাফিকের ইতিহাস নেই।")} rxLabel={t("Download","ডাউনলোড")} txLabel={t("Upload","আপলোড")}/>}
  <div className="overview-groups ref-secondary">
   {business.length>0&&<details className="overview-business"><summary>{t("Business details","ব্যবসার বিস্তারিত")}</summary><h3>{t("Business summary","ব্যবসার সারাংশ")}</h3><dl>{business.filter(([k])=>[t("Expired accounts","মেয়াদোত্তীর্ণ অ্যাকাউন্ট"),t("Collected today","আজকের কালেকশন")].includes(k)).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></details>}
   {!!data.billingStatuses?.length&&<div data-erp-style="item:overview-billing-status"><h3>{t("Customer billing status","গ্রাহকের বিলিং স্ট্যাটাস")}</h3><dl>{data.billingStatuses.map(s=><div key={s.value}><dt><Link to={"/customers?billing_status="+encodeURIComponent(s.value)}>{s.label}</Link></dt><dd>{n(s.count)}</dd></div>)}</dl></div>}
   {hasNetwork&&<div><h3>{t("Network health","নেটওয়ার্কের অবস্থা")}</h3><dl>{health.filter(([,v])=>v!==undefined).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v?[[t("Online","অনলাইন"),n(v.online)],[t("Offline","অফলাইন"),n(v.offline)],[t("Stale","পুরোনো তথ্য"),n(v.stale)],[t("Unknown","অজানা"),n(v.unknown)]].map(x=>x.join(" ")).join(" · "):n(null)}</dd></div>)}</dl></div>}
  </div>
 </section>;
}
