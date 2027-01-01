import {useEffect,useState,type FormEvent} from "react";
import {Link} from "react-router";

type Entry={solution_id:string;version:number;category:string;title_bn:string;title_en:string;guidance_bn:string;guidance_en:string;status:string;content_digest:string;kind?:"QA"|"POLICY";enabled?:number;knowledge_revision?:number};
type Answer={success?:boolean;error?:string;solutions?:Entry[]};
const api="/api/ai-command/memory?surface=system-hub";
const send=(body:Record<string,unknown>)=>fetch(api,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify(body)});

/** Owner editor for the built-in AI. Uses the native AI Command Center API and its own permissions. */
export function SystemHubAiTraining({bn}:{bn:boolean}){
 const tr=(en:string,bangla:string)=>bn?bangla:en;
 const [entries,setEntries]=useState<Entry[]|null>(null),[notice,setNotice]=useState(""),[busy,setBusy]=useState(false),[unavailable,setUnavailable]=useState(false);
 const load=async()=>{
  try{
   const r=await fetch(api,{credentials:"same-origin",cache:"no-store",headers:{"Accept":"application/json"}});
   const data=await r.json() as Answer;
   if(!r.ok||!data.success||!Array.isArray(data.solutions)){setUnavailable(true);setEntries([]);return;}
   setUnavailable(false);
   // Show the newest version of each entry.
   const latest=new Map<string,Entry>();
   for(const row of data.solutions)if(!latest.has(row.solution_id)||latest.get(row.solution_id)!.version<row.version)latest.set(row.solution_id,row);
   setEntries([...latest.values()]);
  }catch{setUnavailable(true);setEntries([]);}
 };
 useEffect(()=>{void load();},[]);
 async function act(body:Record<string,unknown>,done:string){
  if(busy)return false;setBusy(true);setNotice("");
  try{const r=await send(body),data=await r.json() as Answer;const saved=r.ok&&data.success===true;setNotice(saved?done:tr("Not saved. Reload and try again.","সংরক্ষণ হয়নি। আবার লোড করে চেষ্টা করুন।"));await load();return saved;}
  catch{setNotice(tr("Not saved. Reload and try again.","সংরক্ষণ হয়নি। আবার লোড করে চেষ্টা করুন।"));return false;}
  finally{setBusy(false);}
 }
 async function add(event:FormEvent<HTMLFormElement>){
  event.preventDefault();
  const form=event.currentTarget,v=new FormData(form),field=(k:string)=>String(v.get(k)??"").trim();
  const saved=await act({operation:"draft",scope_kind:"TENANT",kind:field("kind")==="POLICY"?"POLICY":"QA",category:field("category"),title_bn:field("title_bn"),title_en:field("title_en"),guidance_bn:field("guidance_bn"),guidance_en:field("guidance_en")},tr("Saved as a draft. Approve it to start using it.","খসড়া হিসেবে সংরক্ষণ হয়েছে। ব্যবহার শুরু করতে অনুমোদন দিন।"));
  if(saved)form.reset();
 }
 if(entries===null)return <p role="status">{tr("Loading…","লোড হচ্ছে…")}</p>;
 if(unavailable)return <div className="hub-native"><p>{tr("Training is unavailable. Check that the System Hub is unlocked, the AI Command Center and approval permissions are enabled, and the training schema is installed.","প্রশিক্ষণ এখন ব্যবহারযোগ্য নয়। System Hub আনলক, AI কমান্ড সেন্টার ও অনুমোদনের অনুমতি চালু এবং প্রশিক্ষণ স্কিমা ইনস্টল আছে কিনা যাচাই করুন।")}</p><Link to="/settings/ai-command-center">{tr("Open AI Command Center","AI কমান্ড সেন্টার খুলুন")}</Link></div>;
 return <section className="ai-train" aria-label={tr("Built-in AI training","বিল্ট-ইন এআই প্রশিক্ষণ")}>
  <p>{tr("Questions, answers and ISP policies you add here are used by the zero-cost built-in AI. It answers when a staff question matches a saved question exactly. Nothing is sent to an outside AI. Do not save passwords, credentials, personal or customer information.","এখানে যোগ করা প্রশ্ন, উত্তর ও ISP নীতিমালা বিনা খরচের বিল্ট-ইন এআই ব্যবহার করে। স্টাফের প্রশ্ন সংরক্ষিত প্রশ্নের সাথে হুবহু মিললে উত্তর দেয়। বাইরের কোনো এআই-তে কিছু পাঠানো হয় না। পাসওয়ার্ড, গোপন তথ্য বা গ্রাহকের ব্যক্তিগত তথ্য সংরক্ষণ করবেন না।")}</p>
  {notice&&<p className="hub-notice" role="status">{notice}</p>}
  <form className="ai-train-form" onSubmit={add}>
   <label>{tr("Type","ধরন")}<select name="kind" defaultValue="QA"><option value="QA">{tr("Question & answer","প্রশ্ন ও উত্তর")}</option><option value="POLICY">{tr("ISP policy","ISP নীতিমালা")}</option></select></label>
   <label>{tr("Category","বিভাগ")}<input name="category" required maxLength={120} placeholder={tr("Billing, Network, Support…","বিলিং, নেটওয়ার্ক, সাপোর্ট…")}/></label>
   <label>{tr("Question (Bangla)","প্রশ্ন (বাংলা)")}<input name="title_bn" required maxLength={240}/></label>
   <label>{tr("Question (English)","প্রশ্ন (ইংরেজি)")}<input name="title_en" required maxLength={240}/></label>
   <label className="ai-train-wide">{tr("Answer (Bangla)","উত্তর (বাংলা)")}<textarea name="guidance_bn" required maxLength={4000} rows={3}/></label>
   <label className="ai-train-wide">{tr("Answer (English)","উত্তর (ইংরেজি)")}<textarea name="guidance_en" required maxLength={4000} rows={3}/></label>
   <button type="submit" className="hub-3d" disabled={busy} data-menu-key="system-hub-ai-training-add">{tr(busy?"Working…":"Save draft",busy?"অপেক্ষা করুন…":"খসড়া সংরক্ষণ")}</button>
  </form>
  {!entries.length?<p>{tr("No knowledge entries yet.","এখনো কোনো জ্ঞান-এন্ট্রি নেই।")}</p>:<ul className="ai-train-list">{entries.map(row=>{
   const on=row.enabled!==0,approved=row.status==="APPROVED";
   return <li key={row.solution_id} className={on?"":"is-off"}>
    <div><span className="ai-train-kind">{row.kind==="POLICY"?tr("Policy","নীতিমালা"):tr("Q&A","প্রশ্নোত্তর")}</span> <strong>{bn?row.title_bn:row.title_en}</strong> <small>{row.category} · {row.status==="APPROVED"?tr("Approved","অনুমোদিত"):row.status==="DRAFT"?tr("Draft","খসড়া"):tr("Retired","অবসর")}</small></div>
    <p>{bn?row.guidance_bn:row.guidance_en}</p>
    <div className="ai-train-actions">
     {row.status==="DRAFT"&&<button type="button" className="hub-3d" disabled={busy} onClick={()=>void act({operation:"approve",solution_id:row.solution_id,version:row.version,content_digest:row.content_digest},tr("Approved.","অনুমোদিত হয়েছে।"))}>{tr("Approve","অনুমোদন দিন")}</button>}
     {approved&&row.knowledge_revision!==undefined&&<button type="button" role="switch" aria-checked={on} className={"ai-train-switch"+(on?" is-on":"")} disabled={busy}
      data-menu-key={"system-hub-ai-training-switch"} onClick={()=>void act({operation:"toggle",solution_id:row.solution_id,enabled:!on,revision:row.knowledge_revision},on?tr("Switched OFF.","বন্ধ করা হয়েছে।"):tr("Switched ON.","চালু করা হয়েছে।"))}>
      <span aria-hidden="true"/>{on?tr("ON","চালু"):tr("OFF","বন্ধ")}</button>}
    </div>
   </li>;})}</ul>}
 </section>;
}
