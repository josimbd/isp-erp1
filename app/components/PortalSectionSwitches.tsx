import {useEffect,useState} from "react";
import {PORTAL_SECTIONS,type PortalSection} from "../lib/portal-sections";
import {useUiLanguage} from "../lib/use-ui-language";

export function PortalSectionSwitches(){
 const {language}=useUiLanguage(),bn=language==="bn";
 const [hidden,setHidden]=useState<PortalSection[]|null>(null),[busy,setBusy]=useState<PortalSection|null>(null),[error,setError]=useState("");
 const failed=bn?"সেভ হয়নি। আবার চেষ্টা করুন।":"Could not save. Try again.";
 useEffect(()=>{let live=true;fetch("/api/client-portal/sections",{cache:"no-store"}).then(async r=>{const d=await r.json() as {success?:boolean;hidden?:PortalSection[]};if(!r.ok||!d.success)throw Error();if(live)setHidden(d.hidden??[]);})
  .catch(()=>{if(live)setError(bn?"মেনু লোড হয়নি।":"Could not load the menus.");});return()=>{live=false;};},[]);
 async function toggle(section:PortalSection,visible:boolean){
  setBusy(section);setError("");
  try{
   const r=await fetch("/api/client-portal/sections",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({section,visible})}),d=await r.json() as {success?:boolean;hidden?:PortalSection[];error?:string};
   if(r.ok&&d.success)setHidden(d.hidden??[]);else setError(d.error||failed);
  }catch{setError(failed);}finally{setBusy(null);}
 }
 return <div>
  <p>{bn?"বন্ধ করলে সব গ্রাহকের পোর্টাল থেকে এই অংশটি সরে যাবে। সার্ভিসের তথ্য, বিল ও পেমেন্ট সবসময় থাকবে।":"Switching one off removes it from every client's portal. Service details, billing and payment always stay."}</p>
  {error&&<p role="alert">{error}</p>}
  {hidden&&<ul style={{listStyle:"none",padding:0,display:"grid",gap:8,maxWidth:560}}>{PORTAL_SECTIONS.map(s=>{const on=!hidden.includes(s.key);return <li key={s.key} style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:12,padding:12,border:"1px solid var(--border-color, #dbe3eb)",borderRadius:9}}>
   <span>{bn?s.bn:s.en}</span><label style={{display:"inline-flex",alignItems:"center",gap:8,minHeight:44}}><input type="checkbox" role="switch" checked={on} disabled={busy!==null} aria-label={bn?s.bn:s.en} onChange={e=>void toggle(s.key,e.target.checked)}/>{on?(bn?"চালু":"ON"):(bn?"বন্ধ":"OFF")}</label></li>;})}</ul>}
 </div>;
}
