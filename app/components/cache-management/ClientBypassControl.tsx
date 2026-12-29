import {useEffect,useState,useRef} from "react";
import {useUiLanguage} from "../../lib/use-ui-language";
import type {BypassState} from "../../lib/cache-server/client-bypass.server";
import "./cache.css";

type Props={customerId:number;portal?:false}|{portal:true;customerId?:never};
function endpoint(props:Props){return props.portal?"/api/client/cache-bypass":"/api/cache/client-bypass?customerId="+encodeURIComponent(String(props.customerId));}
function validState(input:unknown):input is BypassState{
 if(!input||typeof input!=="object")return false;
 const s=input as BypassState;
 return typeof s.desired_enabled==="boolean"&&s.applied_enabled===null&&s.verified===false&&(s.state==="UNKNOWN"||s.state==="PENDING")&&Number.isSafeInteger(s.revision)&&s.revision>=0&&typeof s.can_request==="boolean"&&typeof s.emergency_paused==="boolean";
}
/** Independent request; never change the existing Client Edit form payload. */
export function ClientBypassControl(props:Props){
 const {language}=useUiLanguage();
 const tr=(en:string,bn:string)=>language==="bn"?bn:en;
 const url=endpoint(props),[data,setData]=useState<{url:string;bypass:BypassState}|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 const active=useRef<AbortController|null>(null);
 const bypass=data?.url===url?data.bypass:null;
 async function read(signal:AbortSignal){
  const response=await fetch(url,{credentials:"same-origin",cache:"no-store",signal});
  if(!response.ok)return null;
  const json:unknown=await response.json();
  if(!json||typeof json!=="object")return null;
  const payload=json as {success?:unknown;bypass?:unknown};return payload.success===true&&validState(payload.bypass)?payload.bypass:null;
 }
 useEffect(()=>{
  const controller=new AbortController();active.current=controller;setData(null);setBusy(false);setMessage("");
  void read(controller.signal).then(s=>{if(!controller.signal.aborted&&s)setData({url,bypass:s});}).catch(()=>{});
  return ()=>{controller.abort();active.current?.abort();};
 },[url]);
 if(!bypass)return null; // Module OFF, absent schema, or denied access hides the entire panel.
 async function submit(enabled:boolean){
  if(!bypass?.can_request||busy)return;
  const initial=bypass,controller=new AbortController();active.current?.abort();active.current=controller;
  setBusy(true);setMessage("");
  try{
   const response=await fetch(url,{method:"POST",credentials:"same-origin",cache:"no-store",signal:controller.signal,
    headers:{"Content-Type":"application/json"},body:JSON.stringify({enabled,revision:initial.revision})});
   if(controller.signal.aborted)return;
   if([401,403,404].includes(response.status)){setData(null);return;}
   if(response.status===409){const fresh=await read(controller.signal);if(!controller.signal.aborted){setData(fresh?{url,bypass:fresh}:null);setMessage(tr("Request changed; refresh reviewed state before retrying.","অনুরোধ পরিবর্তিত হয়েছে; আবার চেষ্টা করার আগে হালনাগাদ অবস্থা দেখুন।"));}return;}
   const json:unknown=await response.json();
   if(!json||typeof json!=="object")throw Error("request unavailable");
   const payload=json as {success?:unknown;bypass?:unknown};
   if(!response.ok||payload.success!==true||!validState(payload.bypass))throw Error("request unavailable");
   if(!controller.signal.aborted){setData({url,bypass:payload.bypass});setMessage(tr("Request saved. Router application is not verified.","অনুরোধ সংরক্ষিত। রাউটারে কার্যকর হয়েছে কি না যাচাই করা হয়নি।"));}
  }catch{if(!controller.signal.aborted)setMessage(tr("Could not confirm the request. Refresh before trying again.","অনুরোধ নিশ্চিত করা যায়নি। আবার চেষ্টা করার আগে রিফ্রেশ করুন।"));}
  finally{if(!controller.signal.aborted)setBusy(false);}
 }
 return <section aria-label={tr("Cache bypass request","ক্যাশ বাইপাস অনুরোধ")} className="cache-workspace" style={{marginBlock:12}}>
  <div className="cache-card cache-cyan">
   <div className="cache-card-header"><h2>{tr("Cache bypass","ক্যাশ বাইপাস")}</h2><span className="cache-badge cache-badge-warn">{bypass.state==="PENDING"?tr("Pending / unapplied","অপেক্ষমাণ / কার্যকর নয়"):tr("Unverified","যাচাইহীন")}</span></div>
   <div className="cache-banner"><p>{tr("Requested setting","অনুরোধিত সেটিং")}: <strong>{bypass.revision===0?tr("No saved request","সংরক্ষিত অনুরোধ নেই"):bypass.desired_enabled?"ON":"OFF"}</strong></p><p className="cache-muted">{tr("Actual router bypass: unverified. A saved request does not change the internet connection or confirm an active bypass.","বাস্তব রাউটার বাইপাস: যাচাইহীন। সংরক্ষিত অনুরোধ ইন্টারনেট সংযোগ বদলায় না বা বাইপাস চালু নিশ্চিত করে না।")}</p></div>
   {bypass.emergency_paused?<p className="cache-muted">{tr("New cache requests are paused.","নতুন ক্যাশ অনুরোধ স্থগিত।")}</p>:bypass.can_request?<div className="cache-row">
     <button type="button" className="cache-primary" disabled={busy} onClick={()=>void submit(true)}>{tr("Request bypass ON","বাইপাস ON অনুরোধ")}</button>
     <button type="button" disabled={busy} onClick={()=>void submit(false)}>{tr("Request bypass OFF","বাইপাস OFF অনুরোধ")}</button>
    </div>:null}
   {message&&<p role="status" className="cache-muted">{message}</p>}
  </div>
 </section>;
}
