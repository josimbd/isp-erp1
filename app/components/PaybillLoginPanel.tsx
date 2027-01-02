import {useEffect,useState} from "react";

/** The login this ISP gives to bKash for PayBill. bKash gives us nothing: ERP
 * makes the UserName, Password and keyValue for this installation and shows
 * them once, with the three addresses bKash must call. */
const api="/api/bkash-paybill-v14/settings";
type Endpoints={configured?:boolean;queryBill?:string;payBill?:string;searchTransaction?:string};
type Login={username:string;password:string;keyValue:string};
function Copy({label,value}:{label:string;value:string}){
 const [done,setDone]=useState(false);
 return <div className="flex flex-wrap items-center gap-2">
  <span className="w-40 font-semibold">{label}</span>
  <code className="rounded border px-2 py-1 break-all">{value}</code>
  <button type="button" className="rounded border px-2 py-1 text-sm pg-primary" onClick={()=>void navigator.clipboard?.writeText(value).then(()=>{setDone(true);setTimeout(()=>setDone(false),1500);})}>{done?"কপি হয়েছে":"কপি"}</button>
 </div>;
}
export function PaybillLoginPanel(){
 const [configured,setConfigured]=useState<boolean|null>(null),[endpoints,setEndpoints]=useState<Endpoints|null>(null),[login,setLogin]=useState<Login|null>(null),[msg,setMsg]=useState(""),[busy,setBusy]=useState(false);
 useEffect(()=>{void fetch(api,{cache:"no-store",credentials:"same-origin",headers:{Accept:"application/json"}}).then(r=>r.json() as Promise<{configured?:unknown;endpoints?:Endpoints}>).then(x=>{setConfigured(x.configured===true);setEndpoints(x.endpoints??null);}).catch(()=>setMsg("তথ্য পাওয়া যায়নি।"));},[]);
 async function generate(){
  let confirmation:string|undefined;
  if(configured){
   const typed=window.prompt("আগের লগইন বন্ধ হয়ে যাবে। নতুন লগইন bKash-কে না দেওয়া পর্যন্ত PayBill পেমেন্ট আসবে না। চালাতে REPLACE লিখুন:");
   if(typed!=="REPLACE"){setMsg("কিছু বদলানো হয়নি।");return;}
   confirmation="REPLACE";
  }else if(!window.confirm("এই ISP-এর জন্য নতুন PayBill লগইন তৈরি করবেন?"))return;
  setBusy(true);setMsg("");
  try{const r=await fetch(api,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json",Accept:"application/json"},body:JSON.stringify(confirmation?{generate:true,confirmation}:{generate:true})});
   const x=await r.json() as {success?:unknown;credential?:Login;endpoints?:Endpoints;error?:unknown};
   if(!r.ok||x.success!==true||!x.credential){setMsg("তৈরি হয়নি: "+String(x.error??r.status));return;}
   setLogin(x.credential);setEndpoints(x.endpoints??endpoints);setConfigured(true);setMsg("তৈরি হয়েছে। এখনই কপি করে bKash-কে দিন, এটা আর দেখা যাবে না।");}
  catch{setMsg("তৈরি হয়নি।");}finally{setBusy(false);}
 }
 return <section className="rounded border p-3 space-y-2" aria-label="bKash PayBill login for this ISP">
  <h3 className="font-semibold">bKash-কে যা দিতে হবে</h3>
  <p className="pg-muted">bKash আমাদের কোনো আইডি বা পাসওয়ার্ড দেয় না। ERP এই ISP-এর জন্য UserName, Password ও keyValue তৈরি করে, আর নিচের তিনটা ঠিকানা bKash-কে দিতে হয়। প্রতিটা ISP-এর লগইন আলাদা।</p>
  {endpoints?.queryBill&&endpoints.payBill&&endpoints.searchTransaction?<div className="space-y-1">
   <Copy label="Query Bill URL" value={endpoints.queryBill}/>
   <Copy label="Pay Bill URL" value={endpoints.payBill}/>
   <Copy label="Search Transaction URL" value={endpoints.searchTransaction}/>
   {!endpoints.configured&&<p className="pg-muted">এই ঠিকানা এখনো সার্ভার সেটিংসে চালু নয়। bKash-কে দেওয়ার আগে সার্ভার সেটিংস ঠিক করতে হবে।</p>}
  </div>:<p className="pg-muted">ঠিকানা পাওয়া যায়নি।</p>}
  {login&&<div className="space-y-1 rounded border p-2" role="group" aria-label="New PayBill login">
   <Copy label="UserName" value={login.username}/>
   <Copy label="Password" value={login.password}/>
   <Copy label="keyValue" value={login.keyValue}/>
  </div>}
  <p className="pg-muted">{configured===null?"":configured?"একটা লগইন সেভ আছে। নিরাপত্তার জন্য সেটা আর দেখানো হয় না।":"এখনো কোনো লগইন নেই।"}</p>
  <button type="button" className="rounded border px-3 py-2 text-sm disabled:opacity-50 pg-primary" disabled={busy||configured===null} onClick={()=>void generate()}>{configured?"নতুন লগইন তৈরি করুন":"লগইন তৈরি করুন"}</button>
  {msg&&<p role="status">{msg}</p>}
 </section>;
}
