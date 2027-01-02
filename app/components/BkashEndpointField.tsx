import {useState} from "react";

/** Production Base URL for bKash Tokenized Checkout. Shows the address in use,
 * accepts .../v2 or .../v2/tokenized-checkout (the same endpoint), and always
 * says what a save did: saved, unchanged, or why it was refused. */
const OFFICIAL="https://tokenized.pay.bka.sh/v2/tokenized-checkout";
const reason:Record<string,string>={
 UNAPPROVED_PRODUCTION_ENDPOINT:"শুধু bKash-এর নিজের https ঠিকানা দেওয়া যায় (bka.sh বা bkash.com), sandbox ঠিকানা নয়।",
 V2_API_PATH_REQUIRED:"ঠিকানার শেষে /v2 বা /v2/tokenized-checkout থাকতে হবে।",
 INVALID_PRODUCTION_ENDPOINT:"ঠিকানাটা সঠিক URL নয়। যেমন: https://tokenized.pay.bka.sh/v2",
 TURN_MASTER_OFF_AND_RESOLVE_PENDING_PAYMENTS:"কিছু live পেমেন্ট এখনো শেষ হয়নি। সেগুলো শেষ বা বাতিল হলে আবার সেভ করুন।",
 TOKEN_BUSY_OR_RATE_LIMIT:"এই মুহূর্তে bKash token-এর একটা অনুরোধ চলছে। এক মিনিট পরে আবার সেভ করুন।",
 PRODUCTION_ENDPOINT_SAVE_UNCONFIRMED:"সেভ নিশ্চিত হয়নি। পাতা রিফ্রেশ করে দেখুন কোন ঠিকানা ব্যবহার হচ্ছে।",
 PREVIEW_SANDBOX_ONLY:"এই সার্ভারে শুধু sandbox চালু, live ঠিকানা সেভ করা যায় না।",
 PAYMENT_POLICY_DENIED:"আপনার এই সেটিং বদলানোর অনুমতি নেই।",
};
export function BkashEndpointField({current,enabled,onSaved}:{current:string;enabled:boolean;onSaved:(paused:boolean)=>void}){
 const [value,setValue]=useState(current),[busy,setBusy]=useState(false),[msg,setMsg]=useState<{ok:boolean;text:string}|null>(null);
 async function save(){
  if(enabled&&!window.confirm("ঠিকানা বদলালে live checkout বন্ধ (pause) হবে, পরে নিজে চালু করতে হবে। সেভ করবেন?"))return;
  setBusy(true);setMsg(null);
  try{
   const res=await fetch("/api/payments/bkash-v2/production-endpoint",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({baseUrl:value,formPause:true})});
   const x=await res.json() as {baseUrl?:unknown;unchanged?:unknown;paused?:unknown;error?:unknown;errorMessageEn?:unknown};
   if(!res.ok){const code=String(x.error??"");setMsg({ok:false,text:"সেভ হয়নি। "+(reason[code]??String(x.errorMessageEn??code??res.status))});return;}
   const saved=typeof x.baseUrl==="string"?x.baseUrl:value;setValue(saved);
   setMsg({ok:true,text:x.unchanged===true?"কিছু বদলায়নি: এই ঠিকানাই এখন ব্যবহার হচ্ছে ("+saved+")।":"সেভ হয়েছে। এখন ব্যবহার হচ্ছে: "+saved+(x.paused===true?"। Live checkout pause হয়েছে, চালু করতে Master switch অন করুন।":"")});
   onSaved(x.paused===true);
  }catch{setMsg({ok:false,text:"সেভ হয়নি। নেটওয়ার্ক সমস্যা, আবার চেষ্টা করুন।"});}
  finally{setBusy(false);}
 }
 return <div className="rounded border p-3 space-y-2">
  <label className="block text-sm">Production Base URL<input type="url" className="block w-full rounded border p-2" value={value} onChange={e=>{setValue(e.target.value);setMsg(null);}} autoComplete="off" spellCheck={false} placeholder="https://tokenized.pay.bka.sh/v2"/></label>
  <p className="pg-muted">এখন ব্যবহার হচ্ছে: <code>{current||OFFICIAL}</code></p>
  <p className="pg-muted">…/v2 আর …/v2/tokenized-checkout একই ঠিকানা; সেভ করলে পুরো রূপে দেখাবে। bKash-এর অফিসিয়াল live ঠিকানা: <code>{OFFICIAL}</code></p>
  <div className="flex flex-wrap gap-2">
   <button type="button" className="rounded border px-3 py-2 text-sm disabled:opacity-50 pg-primary" disabled={busy||!value.trim()} onClick={()=>void save()}>{enabled?"ঠিকানা সেভ করুন (checkout pause হবে)":"ঠিকানা সেভ করুন"}</button>
   {value.trim()!==OFFICIAL&&<button type="button" className="rounded border px-3 py-2 text-sm" disabled={busy} onClick={()=>{setValue(OFFICIAL);setMsg(null);}}>অফিসিয়াল ঠিকানা বসান</button>}
  </div>
  <p className="pg-muted">ঠিকানা সেভ করলে bKash-এ কোনো কল যায় না। token-এর ঘণ্টায় ২টা অনুরোধের হিসাব নতুন ঠিকানাতেও চলবে, তাই সেভের জন্য আর এক ঘণ্টা অপেক্ষা লাগে না।</p>
  {msg&&<p role="status" style={{color:msg.ok?"#15803d":"#b91c1c"}}>{msg.text}</p>}
 </div>;
}
