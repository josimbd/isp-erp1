import {useEffect,useRef,useState,type FormEvent} from "react";
import {useFetchers} from "react-router";
import {isJoslinkActivation,joslinkActivationEvent} from "../lib/joslink-license-client";
import {useUiLanguage} from "../lib/use-ui-language";
type Payment={bkash_number:string;nagad_number:string;gateway_url:string;hello_email:string;support_email:string;support_phone:string};
export type State={ok?:boolean;active?:boolean;payment?:Payment|null;error?:string;status?:string};
export function JoslinkLicenseModal({initial,onClose}:{initial?:State;onClose?:()=>void}){
 const {language}=useUiLanguage(),bn=language==="bn",t=(en:string,bangla:string)=>bn?bangla:en;
 const [state,setState]=useState<State>(initial??{}),[key,setKey]=useState(""),[trx,setTrx]=useState(""),[contact,setContact]=useState(""),[method,setMethod]=useState(""),[busy,setBusy]=useState(false),[notice,setNotice]=useState("");
 useEffect(()=>{
  if(initial)return;
  const controller=new AbortController();
  void fetch("/api/joslink-license",{cache:"no-store",signal:controller.signal,redirect:"error"}).then(async response=>{if(!response.ok)throw Error();setState(await response.json() as State);}).catch(()=>{if(!controller.signal.aborted)setNotice(t("Contact your ISP administrator to activate.","অ্যাক্টিভেশনের জন্য ISP প্রশাসকের সঙ্গে যোগাযোগ করুন।"));});
  return()=>controller.abort();
 },[initial]);
 async function submit(event:FormEvent,operation:"activate"|"submit"){
  event.preventDefault();if(busy)return;setBusy(true);setNotice("");
  try{
   const response=await fetch("/api/joslink-license",{method:"POST",headers:{"Content-Type":"application/json"},cache:"no-store",redirect:"error",body:JSON.stringify(operation==="activate"?{operation,license_key:key}:{operation,trx_id:trx,method,contact})});
   const r=await response.json() as State;
   if(!response.ok||!r.ok){setNotice(operation==="submit"?t("Receipt not confirmed. Check with support before retrying.","রসিদ নিশ্চিত হয়নি। পুনরায় চেষ্টা করার আগে সাপোর্টে যাচাই করুন।"):t("Activation not verified. Check the key or contact support.","অ্যাক্টিভেশন যাচাই হয়নি। কী বা সাপোর্ট যাচাই করুন।"));return;}
   if(operation==="submit"){
    setNotice(r.status==="approved"?t("Receipt already approved. Enter the issued license key separately.","রসিদ আগে অনুমোদিত। ইস্যু করা লাইসেন্স কী আলাদাভাবে দিন।"):t("Payment proof pending manual verification. No license activated.","পেমেন্ট প্রমাণ ম্যানুয়াল যাচাইয়ের অপেক্ষায়। লাইসেন্স চালু হয়নি।"));setTrx("");setContact("");setMethod("");
   }else{setState(r);setKey("");setNotice(r.active?t("License verified. Return to your ERP and repeat the intended action.","লাইসেন্স যাচাইকৃত। ERP-তে ফিরে কাজটি আবার চালান।"):t("Key recognized. Payment approval is still required.","কী শনাক্ত হয়েছে। পেমেন্ট অনুমোদন প্রয়োজন।"));}
  }catch{setNotice(t("Outcome unavailable. Do not automatically retry a payment receipt.","ফল পাওয়া যায়নি। পেমেন্ট রসিদ স্বয়ংক্রিয়ভাবে আবার জমা দেবেন না।"));}
  finally{setBusy(false);}
 }
 const p=state.payment;
 return <main className="card" style={{maxWidth:640,margin:"24px auto",padding:16}}><dialog open aria-labelledby="joslink-title" style={{position:"relative",width:"100%",maxWidth:"100%",margin:0,border:"1px solid var(--border)",padding:20,borderRadius:12,color:"inherit",background:"var(--surface, Canvas)"}}>
 {onClose&&<button type="button" onClick={onClose} aria-label={t("Close","বন্ধ করুন")}>×</button>}<h1 id="joslink-title">{t("JOSLink license activation","JOSLink লাইসেন্স অ্যাক্টিভেশন")}</h1>
 {state.ok!==true?<p>{t("Activation access requires an authorized ISP administrator. If status is unavailable, contact them before retrying.","অ্যাক্টিভেশন করতে অনুমোদিত ISP প্রশাসক প্রয়োজন। স্ট্যাটাস না পাওয়া গেলে পুনরায় চেষ্টা করার আগে তাঁর সঙ্গে যোগাযোগ করুন।")}</p>:state.active?<p>{t("License verified.","লাইসেন্স যাচাইকৃত।")}</p>:<><p>{t("Existing ERP records are unchanged. New commercial provisioning requires a verified license.","বিদ্যমান ERP রেকর্ড অক্ষত। নতুন বাণিজ্যিক সেটআপের জন্য যাচাইকৃত লাইসেন্স প্রয়োজন।")}</p>
 <form onSubmit={e=>void submit(e,"activate")}><label>{t("License key","লাইসেন্স কী")}<input type="password" value={key} autoComplete="off" spellCheck={false} required minLength={43} maxLength={43} onChange={e=>setKey(e.target.value)}/></label><button type="submit" disabled={busy}>{t("Verify key","কী যাচাই")}</button></form>
 {p&&<section><h2>{t("Payment proof","পেমেন্ট প্রমাণ")}</h2>{p.bkash_number&&<p>bKash: {p.bkash_number}</p>}{p.nagad_number&&<p>Nagad: {p.nagad_number}</p>}{p.gateway_url&&<p><a href={p.gateway_url} rel="noreferrer">{t("Configured payment gateway","নির্ধারিত পেমেন্ট গেটওয়ে")}</a></p>}
 {(p.bkash_number||p.nagad_number||p.gateway_url)&&<form onSubmit={e=>void submit(e,"submit")}><label>{t("Payment method","পেমেন্ট পদ্ধতি")}<select value={method} required onChange={e=>setMethod(e.target.value)}><option value="">{t("Select","নির্বাচন করুন")}</option>{p.bkash_number&&<option value="bkash">bKash</option>}{p.nagad_number&&<option value="nagad">Nagad</option>}{p.gateway_url&&<option value="gateway">{t("Gateway","গেটওয়ে")}</option>}</select></label>
 <label>{t("Transaction ID","ট্রানজেকশন আইডি")}<input value={trx} minLength={5} maxLength={80} required pattern="[A-Za-z0-9_-]+" onChange={e=>setTrx(e.target.value)}/></label><label>{t("Contact email or phone","যোগাযোগের ইমেইল বা ফোন")}<input value={contact} maxLength={120} required onChange={e=>setContact(e.target.value)}/></label><button type="submit" disabled={busy}>{t("Submit payment proof for review","যাচাইয়ের জন্য পেমেন্ট প্রমাণ জমা দিন")}</button></form>}
 {p.hello_email&&<p>{p.hello_email}</p>}{p.support_email&&<p>{p.support_email}</p>}{p.support_phone&&<p>{p.support_phone}</p>}</section>}</>}
 <p role="status">{notice}</p><a href="/">{t("Return to ERP","ERP-তে ফিরে যান")}</a></dialog></main>;
}

export function JoslinkLicenseOverlay(){
 const [open,setOpen]=useState(false),fetchers=useFetchers(),seen=useRef(new WeakSet<object>());
 useEffect(()=>{const listener=()=>setOpen(true);window.addEventListener(joslinkActivationEvent,listener);return()=>window.removeEventListener(joslinkActivationEvent,listener);},[]);
 useEffect(()=>{for(const f of fetchers){if(isJoslinkActivation(f.data)&&typeof f.data==="object"&&f.data&&!seen.current.has(f.data)){seen.current.add(f.data);setOpen(true);}}},[fetchers]);
 return open?<div style={{position:"fixed",inset:0,zIndex:1000,background:"rgb(0 0 0 / .45)",overflow:"auto"}}><JoslinkLicenseModal onClose={()=>setOpen(false)}/></div>:null;
}
