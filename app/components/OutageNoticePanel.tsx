import {useState} from "react";
import {useRevalidator} from "react-router";
import {useUiLanguage} from "../lib/use-ui-language";

type Target={id:number;kind:string;name:string;pon:string};
type Review={selected:number;eligible:number;opted_out:number;contact_unavailable:number;duplicate:number;estimated_units:number;token:string|null;customer_ids:number[];example:string|null};
type NoticeLog={id:number;customer_id:number;created_at:string;phase:string;channel:string;status:string};
type Gateway={provider:string;configured:boolean;approved:boolean;enabled:boolean};
const endpoint="/api/sms-send";
export function OutageNoticePanel({enabled,providers,live}:{enabled:boolean;providers:Gateway[];live:boolean}){
 const {language}=useUiLanguage(),bn=language==="bn",tx=(en:string,b:string)=>bn?b:en;
 const revalidator=useRevalidator();
 const [busy,setBusy]=useState(false),[open,setOpen]=useState(false),[targets,setTargets]=useState<Target[]>([]),[target,setTarget]=useState(""),[incident,setIncident]=useState(""),[phase,setPhase]=useState<"outage"|"restored">("outage"),[provider,setProvider]=useState(""),[template,setTemplate]=useState(""),[review,setReview]=useState<Review|null>(null),[consent,setConsent]=useState(false),[restored,setRestored]=useState(false),[notice,setNotice]=useState(""),[progress,setProgress]=useState(0);
 const [logs,setLogs]=useState<NoticeLog[]|null>(null);
 const eligibleProviders=providers.filter(p=>p.configured&&p.approved&&p.enabled&&!["telegram_bot","viber"].includes(p.provider));
 const reset=()=>{setReview(null);setConsent(false);setRestored(false);setProgress(0);setNotice("");};
 const request=async<T extends {success?:boolean;error?:string}>(body:Record<string,unknown>):Promise<T>=>{
  const r=await fetch(endpoint,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const data=await r.json() as T;
  if(!r.ok||!data.success)throw Error(data.error||tx("Request unsuccessful; check message logs.","অনুরোধ সফল হয়নি; মেসেজ লগ দেখুন।"));
  return data;
 };
 const run=async(fn:()=>Promise<void>)=>{if(busy)return;setBusy(true);setNotice("");try{await fn();}catch(e){setNotice(e instanceof Error?e.message:tx("Request unavailable.","অনুরোধটি সম্পন্ন হয়নি।"));}finally{setBusy(false);}};
 const selected=targets.find(t=>JSON.stringify([t.kind,t.id,t.pon])===target);
 const spec=selected?{kind:selected.kind,id:selected.id,pon:selected.pon,incident,phase,provider,template}:null;
 const openPanel=()=>void run(async()=>{
  const r=await fetch(endpoint+"?outage_targets=1",{credentials:"same-origin",cache:"no-store"}),data=await r.json() as {success?:boolean;targets:Target[]};
  if(!r.ok||!data.success)throw Error(tx("Notice targets unavailable.","এলাকা বা OLT তালিকা পাওয়া যায়নি।"));
  setTargets(data.targets);setOpen(true);
 });
 return <section className="sms-card" style={{marginBottom:16}} data-menu-key="sms.outage-notices">
  <div className="sms-title-row"><div><strong>{tx("Outage notice settings","আউটেজ নোটিশ সেটিংস")}</strong><p>{tx("Enable reviewed area and OLT notifications.","যাচাই করা এলাকা ও OLT নোটিশ চালু করুন।")}</p></div><button type="button" role="switch" className="sms-switch" aria-checked={enabled} aria-label={tx("Enable outage notices","আউটেজ নোটিশ চালু করুন")} disabled={busy} onClick={()=>void run(async()=>{await request({action:"outage-toggle",enabled:!enabled});setOpen(false);reset();revalidator.revalidate();})}><span/></button></div>
  {enabled&&<><button type="button" className="sms-primary" disabled={busy} onClick={open?()=>{setOpen(false);reset();}:openPanel}>{open?tx("Close notices","নোটিশ বন্ধ করুন"):tx("Outage & service restored","আউটেজ ও সেবা স্বাভাবিক")}</button>
  {open&&<div className="sms-form-grid">
   <label>{tx("Area or OLT/PON","এলাকা বা OLT/PON")}<select value={target} disabled={busy} onChange={e=>{setTarget(e.target.value);reset();}}><option value="">{tx("Select target","নির্বাচন করুন")}</option>{targets.map(row=>{const id=JSON.stringify([row.kind,row.id,row.pon]);return <option key={id} value={id}>{row.kind.toUpperCase()} · {row.name}{row.pon?" / "+row.pon:""}</option>})}</select></label>
   <label>{tx("Incident reference (same for restoration)","ঘটনার রেফারেন্স (মেরামতের পর একইটি)")}<input maxLength={64} placeholder="INC-000001" value={incident} disabled={busy} onChange={e=>{setIncident(e.target.value);setLogs(null);reset();}}/></label>
   <button type="button" disabled={busy||!incident.trim()} onClick={()=>void run(async()=>{
    const r=await fetch(endpoint+"?"+new URLSearchParams({outage_history:"1",incident}),{credentials:"same-origin",cache:"no-store"}),data=await r.json() as {success?:boolean;rows:NoticeLog[]};
    if(!r.ok||!data.success)throw Error(tx("Incident logs unavailable.","ঘটনার লগ পাওয়া যায়নি।"));setLogs(data.rows);
   })}>{tx("Check incident logs","ঘটনার লগ দেখুন")}</button>
   {logs&&<div className="sms-table-scroll"><table><thead><tr><th>{tx("Client ID","গ্রাহক ID")}</th><th>{tx("Phase","পর্যায়")}</th><th>{tx("Channel","মাধ্যম")}</th><th>{tx("Status","অবস্থা")}</th><th>{tx("Time","সময়")}</th></tr></thead><tbody>{logs.map(row=><tr key={row.id}><td>{row.customer_id}</td><td>{row.phase}</td><td>{row.channel}</td><td>{row.status}</td><td>{row.created_at}</td></tr>)}</tbody></table>{!logs.length&&<p>{tx("No logs for this incident.","এই ঘটনার কোনো লগ নেই।")}</p>}</div>}
   <label>{tx("Notice type","নোটিশের ধরন")}<select value={phase} disabled={busy} onChange={e=>{setPhase(e.target.value as typeof phase);setTemplate("");reset();}}><option value="outage">{tx("Outage","সেবা বিঘ্ন")}</option><option value="restored">{tx("Service restored","সেবা স্বাভাবিক")}</option></select></label>
   <label>{tx("Gateway","গেটওয়ে")}<select value={provider} disabled={busy} onChange={e=>{setProvider(e.target.value);reset();}}><option value="">{tx("Select configured gateway","চালু গেটওয়ে নির্বাচন")}</option>{eligibleProviders.map(g=><option key={g.provider} value={g.provider}>{g.provider}</option>)}</select></label>
   <label>{tx("Message template","নোটিশ টেমপ্লেট")}<textarea rows={4} value={template} disabled={busy} maxLength={640} onChange={e=>{setTemplate(e.target.value);reset();}}/></label>
   <button type="button" disabled={busy} onClick={()=>{setTemplate(phase==="outage"?tx("Dear {{customer_name}}, service in {{area}} is disrupted. Our team is investigating. Ref: {{incident}}.","প্রিয় {{customer_name}}, {{area}} এলাকায় সেবা বিঘ্নিত হচ্ছে। আমাদের টিম বিষয়টি যাচাই করছে। রেফারেন্স: {{incident}}."):tx("Dear {{customer_name}}, service in {{area}} has been restored. Thank you for your patience. Ref: {{incident}}.","প্রিয় {{customer_name}}, {{area}} এলাকায় সেবা স্বাভাবিক হয়েছে। ধৈর্যের জন্য ধন্যবাদ। রেফারেন্স: {{incident}}."));reset();}}>{tx("Use editable template","সম্পাদনযোগ্য টেমপ্লেট ব্যবহার")}</button>
   <small>{tx("Variables: {{customer_name}}, {{customer_code}}, {{area}}, {{incident}}. Review up to 200. Existing live send limit: 5 per batch.","ভেরিয়েবল: {{customer_name}}, {{customer_code}}, {{area}}, {{incident}}। সর্বোচ্চ ২০০ জন যাচাই; প্রতি ব্যাচে ৫ জন।")}</small>
   <button type="button" className="sms-primary" disabled={busy||!spec||!incident.trim()||!provider||!template.trim()} onClick={()=>void run(async()=>{reset();setReview(await request<Review&{success:boolean}>({action:"outage-review",...spec}));})}>{tx("Review recipients (no send)","গ্রাহক যাচাই (পাঠানো হবে না)")}</button>
   {review&&<div aria-live="polite"><p>{tx("Active clients","সক্রিয় গ্রাহক")}: {review.selected} · {tx("Eligible","যোগ্য")}: {review.eligible} · {tx("No consent","সম্মতি নেই")}: {review.opted_out} · {tx("Invalid contacts","অকার্যকর নম্বর")}: {review.contact_unavailable} · {tx("Duplicates","ডুপ্লিকেট")}: {review.duplicate}</p><p>{tx("Estimated SMS units","আনুমানিক SMS ইউনিট")}: {review.estimated_units}</p>{review.example&&<p style={{overflowWrap:"anywhere"}}>{review.example}</p>}
   <label className="sms-inline"><input type="checkbox" checked={consent} disabled={busy} onChange={e=>setConsent(e.target.checked)}/>{tx("I authorize sending to the reviewed recipients.","আমি যাচাইকৃত গ্রাহকদের নোটিশ পাঠানোর অনুমতি দিচ্ছি।")}</label>
   {phase==="restored"&&<label className="sms-inline"><input type="checkbox" checked={restored} disabled={busy} onChange={e=>setRestored(e.target.checked)}/>{tx("I verified service is actually restored.","আমি সেবা স্বাভাবিক হওয়ার বিষয়টি যাচাই করেছি।")}</label>}
   <p role="status">{tx("Gateway accepted","গেটওয়ে গ্রহণ করেছে")}: {progress}/{review.eligible}. {tx("Delivery is not confirmed. A failed or unknown batch stops; inspect logs before continuing.","ডেলিভারি নিশ্চিত নয়। ব্যর্থ বা অজানা ফলাফলে থামবে; লগ যাচাই করুন।")}</p>
   <button type="button" className="sms-primary" disabled={busy||!live||!consent||!review.token||progress>=review.eligible||phase==="restored"&&!restored} onClick={()=>void run(async()=>{
     if(!spec||!review||!window.confirm(tx("Submit real notices to the next reviewed batch?","পরবর্তী যাচাইকৃত ব্যাচে নোটিশ পাঠাবেন?")))return;
     try{
      const r=await fetch(endpoint,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"outage-send",...spec,customer_ids:review.customer_ids.slice(progress,progress+5),review_token:review.token,consent_confirmed:consent,restoration_confirmed:restored})}),data=await r.json() as {success?:boolean;error?:string;results?:{success?:boolean}[]};
      const accepted=Array.isArray(data.results)?data.results.filter((row:{success?:boolean})=>row.success===true).length:0;
      setProgress(p=>p+accepted);
      if(!r.ok||!data.success){setConsent(false);setRestored(false);setReview(null);throw Error(data.error||tx("Batch stopped. Check the SMS logs before any further action.","ব্যাচ থেমেছে। পরবর্তী পদক্ষেপের আগে SMS লগ দেখুন।"));}
     }catch(e){setReview(null);setConsent(false);setRestored(false);throw e;}
   })}>{phase==="restored"?tx("Send Service Restored batch","সেবা স্বাভাবিকের নোটিশ পাঠান"):tx("Send reviewed outage batch","যাচাইকৃত নোটিশ পাঠান")}</button>
   </div>}</div>}</>}
  {notice&&<p role="status">{notice}</p>}
 </section>;
}
