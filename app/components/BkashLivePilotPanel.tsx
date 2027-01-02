import {useState} from "react";
// Live test-only mode for the provider's UAT. While ON, only the listed client
// codes can see or start a live bKash checkout; everyone else sees none.
export type LivePilotView={enabled:boolean;clientCodes:string[]}|null;
export function BkashLivePilotPanel({pilot,canEdit,maxCodes,onSaved}:{pilot:LivePilotView;canEdit:boolean;maxCodes:number;onSaved:()=>void}){
 const [text,setText]=useState((pilot?.clientCodes??[]).join("\n")),[busy,setBusy]=useState(false),[notice,setNotice]=useState(""),[bad,setBad]=useState(false);
 const on=pilot?.enabled===true;
 async function save(enabled:boolean){
  setBusy(true);setNotice("");setBad(false);
  const clientCodes=text.split(/[\s,]+/).map(x=>x.trim()).filter(Boolean);
  try{
   const res=await fetch("/api/payments/bkash-v2/live-pilot",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({enabled,clientCodes})});
   const result=await res.json().catch(()=>({})) as {errorMessageEn?:string;error?:string};
   if(!res.ok)throw Error(result.errorMessageEn||result.error||"Save failed");
   setNotice(enabled?"শুধু টেস্ট ক্লায়েন্ট: চালু। অন্য কোনো গ্রাহক live bKash দেখবে না।":"শুধু টেস্ট ক্লায়েন্ট: বন্ধ। Master চালু থাকলে সব যোগ্য গ্রাহক live bKash দেখবে।");
   onSaved();
  }catch(e){setBad(true);setNotice(e instanceof Error?e.message:"Save failed");}finally{setBusy(false);}
 }
 return <section className="pg-panel rounded border p-4 space-y-2" aria-label="Live test-only mode">
  <h2 className="font-semibold">Live test-only mode (bKash UAT)</h2>
  <p className="text-sm">bKash go-ahead না দেওয়া পর্যন্ত live checkout শুধু এই টেস্ট ক্লায়েন্টদের দেখাবে। অবস্থা: <strong>{pilot===null?"বন্ধ (কোনো সেটিং নেই)":on?"চালু":"বন্ধ"}</strong></p>
  <label className="block text-sm">Test client codes (প্রতি লাইনে একটা, সর্বোচ্চ {maxCodes})<textarea className="block w-full rounded border p-2" rows={3} value={text} disabled={!canEdit||busy} onChange={e=>setText(e.target.value)} spellCheck={false} autoCapitalize="none"/></label>
  <div className="flex flex-wrap gap-2">
   <button type="button" className="rounded border px-3 py-2 pg-primary" disabled={!canEdit||busy} onClick={()=>void save(true)}>{on?"Save test clients":"Turn ON test-only mode"}</button>
   {on&&<button type="button" className="rounded border px-3 py-2" disabled={!canEdit||busy} onClick={()=>void save(false)}>Turn OFF (open to all customers)</button>}
  </div>
  <p className="pg-muted text-sm">এটা শুধু কে checkout দেখবে তা ঠিক করে। আগে শুরু হওয়া পেমেন্ট আগের মতোই যাচাই ও settle হবে। bKash-এর অনুমতির আগে OFF করবেন না।</p>
  {notice&&<p role={bad?"alert":"status"} className={bad?"pg-sv-bad":"pg-sv-good"}>{notice}</p>}
 </section>;
}
